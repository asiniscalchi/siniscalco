use rust_decimal::Decimal;
use sqlx::SqlitePool;

use super::accounts::list_accounts;
use super::amount::Amount;
use super::currency::Currency;
use super::fx::get_fx_rate_or_one;
use super::monthly_spending::list_monthly_spending;
use super::portfolio::aggregate_cash_by_currency;
use super::spending_month::SpendingMonth;
use super::storage_error::StorageError;
use crate::format_decimal_amount;

const MAX_USABLE_MONTHS: usize = 3;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CashRunwayStatus {
    Ok,
    NoSpendingData,
    NoUsableMonths,
    NonPositiveSpending,
    CashConversionUnavailable,
    SpendingConversionUnavailable,
}

impl CashRunwayStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::NoSpendingData => "no_spending_data",
            Self::NoUsableMonths => "no_usable_months",
            Self::NonPositiveSpending => "non_positive_spending",
            Self::CashConversionUnavailable => "cash_conversion_unavailable",
            Self::SpendingConversionUnavailable => "spending_conversion_unavailable",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CashRunwayFigure {
    pub average_monthly_spending: Amount,
    pub runway_months: i64,
    pub runway_years: i64,
    pub runway_remaining_months: i64,
    pub exact_months: Decimal,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CashRunwayRecord {
    pub status: CashRunwayStatus,
    pub display_currency: Currency,
    pub cash_amount: Option<Amount>,
    pub months_used: Vec<SpendingMonth>,
    pub is_stale: bool,
    pub all_spending: Option<CashRunwayFigure>,
    pub without_exceptional: Option<CashRunwayFigure>,
}

pub fn format_runway_duration(figure: &CashRunwayFigure, cash_amount: Amount) -> String {
    if figure.runway_months <= 0 {
        return if cash_amount.is_positive() {
            "Less than 1 month".to_string()
        } else {
            "0 months".to_string()
        };
    }

    let years = figure.runway_years;
    let months = figure.runway_remaining_months;
    let years_part = match years {
        0 => None,
        1 => Some("1 year".to_string()),
        n => Some(format!("{n} years")),
    };
    let months_part = match months {
        0 => None,
        1 => Some("1 month".to_string()),
        n => Some(format!("{n} months")),
    };

    match (years_part, months_part) {
        (Some(y), Some(m)) => format!("{y} {m}"),
        (Some(y), None) => y,
        (None, Some(m)) => m,
        (None, None) => "0 months".to_string(),
    }
}

pub async fn get_cash_runway(
    pool: &SqlitePool,
    display_currency: Currency,
) -> Result<CashRunwayRecord, StorageError> {
    get_cash_runway_as_of(pool, display_currency, &SpendingMonth::current_utc()).await
}

pub async fn get_cash_runway_as_of(
    pool: &SqlitePool,
    display_currency: Currency,
    current_month: &SpendingMonth,
) -> Result<CashRunwayRecord, StorageError> {
    let accounts = list_accounts(pool).await?;
    let (_, total_cash_decimal, all_cash_converted) =
        aggregate_cash_by_currency(pool, &accounts, display_currency).await?;
    let cash_amount = if all_cash_converted {
        Some(parse_decimal_amount_checked(total_cash_decimal)?)
    } else {
        None
    };

    let all_months = list_monthly_spending(pool, None).await?;
    if all_months.is_empty() {
        return Ok(CashRunwayRecord {
            status: CashRunwayStatus::NoSpendingData,
            display_currency,
            cash_amount,
            months_used: Vec::new(),
            is_stale: false,
            all_spending: None,
            without_exceptional: None,
        });
    }

    let usable: Vec<_> = all_months
        .into_iter()
        .filter(|m| m.is_complete && &m.month < current_month)
        .take(MAX_USABLE_MONTHS)
        .collect();

    if usable.is_empty() {
        return Ok(CashRunwayRecord {
            status: CashRunwayStatus::NoUsableMonths,
            display_currency,
            cash_amount,
            months_used: Vec::new(),
            is_stale: false,
            all_spending: None,
            without_exceptional: None,
        });
    }

    let newest_usable = usable[0].month.clone();
    let is_stale = current_month
        .previous()
        .is_some_and(|prev| newest_usable < prev);

    let mut months_used: Vec<SpendingMonth> = usable.iter().map(|m| m.month.clone()).collect();
    months_used.reverse();

    let Some(cash) = cash_amount else {
        return Ok(CashRunwayRecord {
            status: CashRunwayStatus::CashConversionUnavailable,
            display_currency,
            cash_amount: None,
            months_used,
            is_stale,
            all_spending: None,
            without_exceptional: None,
        });
    };

    let mut sum_total = Decimal::ZERO;
    let mut sum_ordinary = Decimal::ZERO;
    let mut sum_exceptional = Decimal::ZERO;

    for month in &usable {
        let Some(rate) = get_fx_rate_or_one(pool, month.currency, display_currency).await? else {
            return Ok(CashRunwayRecord {
                status: CashRunwayStatus::SpendingConversionUnavailable,
                display_currency,
                cash_amount: Some(cash),
                months_used,
                is_stale,
                all_spending: None,
                without_exceptional: None,
            });
        };

        let mut month_total = Decimal::ZERO;
        let mut month_ordinary = Decimal::ZERO;
        let mut month_exceptional = Decimal::ZERO;
        for category in &month.categories {
            let amount = category.amount.as_decimal();
            month_total += amount;
            if category.is_exceptional {
                month_exceptional += amount;
            } else {
                month_ordinary += amount;
            }
        }

        sum_total += month_total * rate;
        sum_ordinary += month_ordinary * rate;
        sum_exceptional += month_exceptional * rate;
    }

    let Some(all_spending) = compute_runway_figure(cash.as_decimal(), sum_total, usable.len())?
    else {
        return Ok(CashRunwayRecord {
            status: CashRunwayStatus::NonPositiveSpending,
            display_currency,
            cash_amount: Some(cash),
            months_used,
            is_stale,
            all_spending: None,
            without_exceptional: None,
        });
    };

    let without_exceptional = if sum_exceptional.is_zero() {
        None
    } else {
        compute_runway_figure(cash.as_decimal(), sum_ordinary, usable.len())?
    };

    Ok(CashRunwayRecord {
        status: CashRunwayStatus::Ok,
        display_currency,
        cash_amount: Some(cash),
        months_used,
        is_stale,
        all_spending: Some(all_spending),
        without_exceptional,
    })
}

fn compute_runway_figure(
    cash: Decimal,
    sum_spending: Decimal,
    month_count: usize,
) -> Result<Option<CashRunwayFigure>, StorageError> {
    if sum_spending <= Decimal::ZERO {
        return Ok(None);
    }

    let n = Decimal::from(month_count);
    let average_monthly_spending = parse_decimal_amount_checked(sum_spending / n)?;

    if cash <= Decimal::ZERO {
        return Ok(Some(CashRunwayFigure {
            average_monthly_spending,
            runway_months: 0,
            runway_years: 0,
            runway_remaining_months: 0,
            exact_months: Decimal::ZERO,
        }));
    }

    let numerator = cash.checked_mul(n).ok_or(StorageError::Validation(
        "cash runway exceeds supported range",
    ))?;
    let whole = exact_floor_div(numerator, sum_spending);

    let remainder = numerator - whole * sum_spending;
    let frac_scale = Decimal::from(1_000_000_i64);
    let exact_months = match remainder.checked_mul(frac_scale) {
        Some(scaled_rem) => {
            let frac = exact_floor_div(scaled_rem, sum_spending);
            (whole + frac / frac_scale).normalize()
        }
        None => {
            let approx = (numerator / sum_spending)
                .round_dp_with_strategy(6, rust_decimal::RoundingStrategy::ToZero);
            approx.normalize()
        }
    };

    let runway_months = i64::try_from(whole)
        .map_err(|_| StorageError::Validation("cash runway exceeds supported range"))?;

    Ok(Some(CashRunwayFigure {
        average_monthly_spending,
        runway_months,
        runway_years: runway_months / 12,
        runway_remaining_months: runway_months % 12,
        exact_months,
    }))
}

fn exact_floor_div(numerator: Decimal, denominator: Decimal) -> Decimal {
    let mut quotient = (numerator / denominator).trunc();
    while quotient
        .checked_mul(denominator)
        .is_some_and(|product| product > numerator)
    {
        quotient -= Decimal::ONE;
    }
    while (quotient + Decimal::ONE)
        .checked_mul(denominator)
        .is_some_and(|product| product <= numerator)
    {
        quotient += Decimal::ONE;
    }
    quotient
}

fn parse_decimal_amount_checked(amount: Decimal) -> Result<Amount, StorageError> {
    Amount::try_from(format_decimal_amount(amount).as_str())
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use rust_decimal::Decimal;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    use super::{CashRunwayStatus, format_runway_duration, get_cash_runway_as_of};
    use crate::db::init_db;
    use crate::storage::{
        AccountName, AccountType, Amount, AssetName, AssetQuantity, AssetSymbol,
        AssetTransactionType, AssetType, AssetUnitPrice, CreateAccountInput, CreateAssetInput,
        CreateAssetTransactionInput, CreateCashMovementInput, Currency, FxRate,
        MonthlySpendingCategoryInput, SetMonthlySpendingInput, SpendingMonth, TradeDate,
        UpsertFxRateInput, create_account, create_asset, create_asset_transaction,
        create_cash_movement, set_monthly_spending, upsert_fx_rate,
    };

    async fn test_pool() -> sqlx::SqlitePool {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")
            .unwrap()
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        init_db(&pool).await.unwrap();
        pool
    }

    fn month(value: &str) -> SpendingMonth {
        SpendingMonth::try_from(value).unwrap()
    }

    fn amt(value: &str) -> Amount {
        Amount::try_from(value).unwrap()
    }

    fn dec(value: &str) -> Decimal {
        Decimal::from_str(value).unwrap()
    }

    fn cat(category: &str, amount: &str, is_exceptional: bool) -> MonthlySpendingCategoryInput {
        MonthlySpendingCategoryInput {
            category: category.to_string(),
            amount: amt(amount),
            is_exceptional,
        }
    }

    async fn seed_bank_cash(pool: &sqlx::SqlitePool, name: &str, currency: Currency, amount: &str) {
        let account_id = create_account(
            pool,
            CreateAccountInput {
                name: AccountName::try_from(name).unwrap(),
                account_type: AccountType::Bank,
                base_currency: currency,
            },
        )
        .await
        .unwrap();
        create_cash_movement(
            pool,
            CreateCashMovementInput {
                account_id,
                currency,
                amount: amt(amount),
                date: TradeDate::try_from("2026-01-01").unwrap(),
                notes: None,
            },
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn computes_story_example_exact_main_and_without_exceptional_figures() {
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Main Bank", Currency::Eur, "60000").await;

        for (m, cats) in [
            ("2026-01", vec![cat("Living", "2000", false)]),
            ("2026-02", vec![cat("Living", "3000", false)]),
            (
                "2026-03",
                vec![cat("Living", "2500", false), cat("Taxes", "1500", true)],
            ),
        ] {
            set_monthly_spending(
                &pool,
                SetMonthlySpendingInput {
                    month: month(m),
                    currency: Currency::Eur,
                    is_complete: true,
                    categories: cats,
                },
            )
            .await
            .unwrap();
        }

        let runway = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();

        assert_eq!(runway.status, CashRunwayStatus::Ok);
        assert_eq!(runway.display_currency, Currency::Eur);
        assert_eq!(runway.cash_amount, Some(amt("60000")));
        assert_eq!(
            runway.months_used,
            vec![month("2026-01"), month("2026-02"), month("2026-03")]
        );
        assert!(!runway.is_stale);

        let all = runway.all_spending.expect("main figure should exist");
        assert_eq!(all.average_monthly_spending, amt("3000"));
        assert_eq!(all.runway_months, 20);
        assert_eq!(all.runway_years, 1);
        assert_eq!(all.runway_remaining_months, 8);
        assert_eq!(all.exact_months, dec("20"));
        assert_eq!(
            format_runway_duration(&all, amt("60000")),
            "1 year 8 months"
        );

        let without = runway
            .without_exceptional
            .expect("secondary figure should exist");
        assert_eq!(without.average_monthly_spending, amt("2500"));
        assert_eq!(without.runway_months, 24);
        assert_eq!(without.runway_years, 2);
        assert_eq!(without.runway_remaining_months, 0);
        assert_eq!(without.exact_months, dec("24"));
        assert_eq!(format_runway_duration(&without, amt("60000")), "2 years");
    }

    #[tokio::test]
    async fn counts_only_cash_across_all_accounts_and_ignores_investments() {
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Bank A", Currency::Eur, "20000").await;
        seed_bank_cash(&pool, "Bank B", Currency::Usd, "10000").await;

        upsert_fx_rate(
            &pool,
            UpsertFxRateInput {
                from_currency: Currency::Usd,
                to_currency: Currency::Eur,
                rate: FxRate::try_from("0.900000").unwrap(),
            },
        )
        .await
        .unwrap();

        // Add a broker account with investments (and no price) + cash:
        // investments must be ignored and missing asset price must NOT break runway.
        let broker_id = create_account(
            &pool,
            CreateAccountInput {
                name: AccountName::try_from("Broker").unwrap(),
                account_type: AccountType::Broker,
                base_currency: Currency::Eur,
            },
        )
        .await
        .unwrap();
        create_cash_movement(
            &pool,
            CreateCashMovementInput {
                account_id: broker_id,
                currency: Currency::Eur,
                amount: amt("1000"),
                date: TradeDate::try_from("2026-01-01").unwrap(),
                notes: None,
            },
        )
        .await
        .unwrap();
        let asset_id = create_asset(
            &pool,
            CreateAssetInput {
                symbol: AssetSymbol::try_from("VWCE").unwrap(),
                name: AssetName::try_from("All World ETF").unwrap(),
                asset_type: AssetType::Etf,
                quote_symbol: None,
                isin: None,
            },
        )
        .await
        .unwrap();
        create_asset_transaction(
            &pool,
            CreateAssetTransactionInput {
                account_id: broker_id,
                asset_id,
                transaction_type: AssetTransactionType::Opening,
                trade_date: TradeDate::try_from("2026-01-01").unwrap(),
                quantity: AssetQuantity::try_from("500").unwrap(),
                unit_price: AssetUnitPrice::try_from("120").unwrap(),
                currency_code: Currency::Eur,
                notes: None,
            },
        )
        .await
        .unwrap();

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Living", "3000", false)],
            },
        )
        .await
        .unwrap();

        // Total cash = 20000 + 10000*0.9 + 1000 = 30000 EUR (investments 60000 ignored).
        let runway = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(runway.status, CashRunwayStatus::Ok);
        assert_eq!(runway.cash_amount, Some(amt("30000")));
        let all = runway.all_spending.unwrap();
        assert_eq!(all.runway_months, 10);
        assert!(runway.without_exceptional.is_none());
    }

    #[tokio::test]
    async fn excludes_current_future_and_partial_months_and_uses_up_to_last_3() {
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Main Bank", Currency::Eur, "30000").await;

        for (m, complete, amount) in [
            ("2026-05", true, "9999"),  // future
            ("2026-04", true, "8888"),  // current month (never used)
            ("2026-03", false, "7777"), // partial (never used)
            ("2026-02", true, "3000"),  // usable #1 (newest)
            ("2026-01", true, "2000"),  // usable #2
            ("2025-12", true, "1000"),  // usable #3
            ("2025-11", true, "5000"),  // 4th oldest (outside last 3)
        ] {
            set_monthly_spending(
                &pool,
                SetMonthlySpendingInput {
                    month: month(m),
                    currency: Currency::Eur,
                    is_complete: complete,
                    categories: vec![cat("Living", amount, false)],
                },
            )
            .await
            .unwrap();
        }

        let runway = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();

        assert_eq!(runway.status, CashRunwayStatus::Ok);
        assert_eq!(
            runway.months_used,
            vec![month("2025-12"), month("2026-01"), month("2026-02")]
        );
        // Newest usable is 2026-02 < previous month 2026-03 -> stale!
        assert!(runway.is_stale);

        let all = runway.all_spending.unwrap();
        // (1000 + 2000 + 3000) / 3 = 2000; 30000 / 2000 = 15 months
        assert_eq!(all.average_monthly_spending, amt("2000"));
        assert_eq!(all.runway_months, 15);
        assert_eq!(all.runway_years, 1);
        assert_eq!(all.runway_remaining_months, 3);
    }

    #[tokio::test]
    async fn uses_1_or_2_usable_months_and_detects_staleness_across_year_boundary() {
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Main Bank", Currency::Eur, "20000").await;

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-12"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Living", "2000", false)],
            },
        )
        .await
        .unwrap();

        // Reference month 2027-01 -> previous month is 2026-12 -> NOT stale!
        let fresh = get_cash_runway_as_of(&pool, Currency::Eur, &month("2027-01"))
            .await
            .unwrap();
        assert_eq!(fresh.months_used, vec![month("2026-12")]);
        assert!(!fresh.is_stale);
        assert_eq!(fresh.all_spending.unwrap().runway_months, 10);

        // Reference month 2027-02 -> previous month is 2027-01; newest usable 2026-12 < 2027-01 -> stale!
        let stale = get_cash_runway_as_of(&pool, Currency::Eur, &month("2027-02"))
            .await
            .unwrap();
        assert_eq!(stale.months_used, vec![month("2026-12")]);
        assert!(stale.is_stale);

        // Add a second usable month (2026-11)
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-11"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Living", "3000", false)],
            },
        )
        .await
        .unwrap();

        let two_months = get_cash_runway_as_of(&pool, Currency::Eur, &month("2027-01"))
            .await
            .unwrap();
        assert_eq!(
            two_months.months_used,
            vec![month("2026-11"), month("2026-12")]
        );
        assert!(!two_months.is_stale);
        let all = two_months.all_spending.unwrap();
        assert_eq!(all.average_monthly_spending, amt("2500"));
        assert_eq!(all.runway_months, 8);
    }

    #[tokio::test]
    async fn rounds_down_never_up_and_preserves_exact_division_for_repeating_averages() {
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Main Bank", Currency::Eur, "62999.999999").await;

        for (m, amount) in [
            ("2026-01", "2000"),
            ("2026-02", "3000"),
            ("2026-03", "4000"),
        ] {
            set_monthly_spending(
                &pool,
                SetMonthlySpendingInput {
                    month: month(m),
                    currency: Currency::Eur,
                    is_complete: true,
                    categories: vec![cat("Living", amount, false)],
                },
            )
            .await
            .unwrap();
        }

        // 62999.999999 / 3000 = 20.999999999666... -> MUST floor to 20, NEVER round up to 21.
        let runway = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        let all = runway.all_spending.unwrap();
        assert_eq!(all.runway_months, 20);
        assert_eq!(all.exact_months, dec("20.999999"));

        // Repeating average: 3 months summing to 2000 (avg 666.666666...) with cash 2000 -> EXACTLY 3 months!
        let pool2 = test_pool().await;
        seed_bank_cash(&pool2, "Main Bank", Currency::Eur, "2000").await;
        for (m, amount) in [("2026-01", "2000"), ("2026-02", "0"), ("2026-03", "0")] {
            set_monthly_spending(
                &pool2,
                SetMonthlySpendingInput {
                    month: month(m),
                    currency: Currency::Eur,
                    is_complete: true,
                    categories: vec![cat("Living", amount, false)],
                },
            )
            .await
            .unwrap();
        }
        let exact_three = get_cash_runway_as_of(&pool2, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        let fig = exact_three.all_spending.unwrap();
        assert_eq!(fig.runway_months, 3);
        assert_eq!(fig.exact_months, dec("3"));
    }

    #[tokio::test]
    async fn handles_unavailable_states_and_zero_cash_without_misleading_numbers() {
        // 1. No spending stored at all -> NoSpendingData
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Main Bank", Currency::Eur, "10000").await;
        let none = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(none.status, CashRunwayStatus::NoSpendingData);
        assert_eq!(none.cash_amount, Some(amt("10000")));
        assert!(none.all_spending.is_none());

        // 2. Only partial and current months -> NoUsableMonths
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-04"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Living", "2000", false)],
            },
        )
        .await
        .unwrap();
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: false,
                categories: vec![cat("Living", "2000", false)],
            },
        )
        .await
        .unwrap();
        let no_usable = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(no_usable.status, CashRunwayStatus::NoUsableMonths);
        assert!(no_usable.all_spending.is_none());

        // 3. Zero or negative average spending -> NonPositiveSpending
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Refund", "-100", false)],
            },
        )
        .await
        .unwrap();
        let non_pos = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(non_pos.status, CashRunwayStatus::NonPositiveSpending);
        assert!(non_pos.all_spending.is_none());

        // 4. Cash cannot be converted -> CashConversionUnavailable
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Living", "2000", false)],
            },
        )
        .await
        .unwrap();
        seed_bank_cash(&pool, "Swiss Bank", Currency::Chf, "5000").await;
        let cash_unavail = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(
            cash_unavail.status,
            CashRunwayStatus::CashConversionUnavailable
        );
        assert!(cash_unavail.cash_amount.is_none());
        assert!(cash_unavail.all_spending.is_none());

        // 5. Spending currency cannot be converted -> SpendingConversionUnavailable
        let pool_sp = test_pool().await;
        seed_bank_cash(&pool_sp, "Main Bank", Currency::Eur, "10000").await;
        set_monthly_spending(
            &pool_sp,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Chf,
                is_complete: true,
                categories: vec![cat("Living", "2000", false)],
            },
        )
        .await
        .unwrap();
        let sp_unavail = get_cash_runway_as_of(&pool_sp, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(
            sp_unavail.status,
            CashRunwayStatus::SpendingConversionUnavailable
        );
        assert_eq!(sp_unavail.cash_amount, Some(amt("10000")));
        assert!(sp_unavail.all_spending.is_none());
    }

    #[tokio::test]
    async fn omits_secondary_figure_when_no_exceptional_or_ordinary_spending_is_non_positive() {
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Main Bank", Currency::Eur, "12000").await;

        // Only exceptional spending (ordinary = 0)
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Taxes", "2000", true)],
            },
        )
        .await
        .unwrap();

        let all_exceptional = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(all_exceptional.status, CashRunwayStatus::Ok);
        assert_eq!(all_exceptional.all_spending.unwrap().runway_months, 6);
        assert!(all_exceptional.without_exceptional.is_none());

        // Zero cash -> 0 months
        let pool_zero = test_pool().await;
        set_monthly_spending(
            &pool_zero,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Living", "2000", false)],
            },
        )
        .await
        .unwrap();
        let zero_cash = get_cash_runway_as_of(&pool_zero, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(zero_cash.status, CashRunwayStatus::Ok);
        assert_eq!(zero_cash.cash_amount, Some(amt("0")));
        let fig = zero_cash.all_spending.unwrap();
        assert_eq!(fig.runway_months, 0);
        assert_eq!(format_runway_duration(&fig, amt("0")), "0 months");
    }

    #[tokio::test]
    async fn converts_non_eur_spending_months_into_display_currency() {
        let pool = test_pool().await;
        seed_bank_cash(&pool, "Main Bank", Currency::Eur, "27600").await;
        upsert_fx_rate(
            &pool,
            UpsertFxRateInput {
                from_currency: Currency::Chf,
                to_currency: Currency::Eur,
                rate: FxRate::try_from("1.050000").unwrap(),
            },
        )
        .await
        .unwrap();

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Living", "1500", false)],
            },
        )
        .await
        .unwrap();
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Chf,
                is_complete: true,
                categories: vec![cat("Living", "1000", false), cat("Travel", "200", true)],
            },
        )
        .await
        .unwrap();

        // 2026-02: 1500 EUR
        // 2026-03: 1200 CHF * 1.05 = 1260 EUR (ordinary 1050 EUR, exceptional 210 EUR)
        // Average all: (1500 + 1260) / 2 = 1380 EUR -> 27600 / 1380 = 20 months
        // Average ordinary: (1500 + 1050) / 2 = 1275 EUR -> 27600 / 1275 = 21.647058... -> 21 months
        let runway = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        assert_eq!(runway.status, CashRunwayStatus::Ok);
        let all = runway.all_spending.unwrap();
        assert_eq!(all.average_monthly_spending, amt("1380"));
        assert_eq!(all.runway_months, 20);
        let without = runway.without_exceptional.unwrap();
        assert_eq!(without.average_monthly_spending, amt("1275"));
        assert_eq!(without.runway_months, 21);
        assert_eq!(without.exact_months, dec("21.647058"));
    }

    #[test]
    fn formats_runway_durations_clearly() {
        let mk = |months: i64| super::CashRunwayFigure {
            average_monthly_spending: amt("1000"),
            runway_months: months,
            runway_years: months / 12,
            runway_remaining_months: months % 12,
            exact_months: Decimal::from(months),
        };
        assert_eq!(format_runway_duration(&mk(0), amt("0")), "0 months");
        assert_eq!(format_runway_duration(&mk(0), amt("-100")), "0 months");
        assert_eq!(
            format_runway_duration(&mk(0), amt("500")),
            "Less than 1 month"
        );
        assert_eq!(format_runway_duration(&mk(1), amt("1000")), "1 month");
        assert_eq!(format_runway_duration(&mk(5), amt("5000")), "5 months");
        assert_eq!(format_runway_duration(&mk(12), amt("12000")), "1 year");
        assert_eq!(
            format_runway_duration(&mk(13), amt("13000")),
            "1 year 1 month"
        );
        assert_eq!(
            format_runway_duration(&mk(20), amt("20000")),
            "1 year 8 months"
        );
        assert_eq!(format_runway_duration(&mk(24), amt("24000")), "2 years");
        assert_eq!(
            format_runway_duration(&mk(30), amt("30000")),
            "2 years 6 months"
        );
    }
}
