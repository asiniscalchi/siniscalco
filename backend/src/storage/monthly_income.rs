use std::collections::HashSet;

use sqlx::{Row, SqlitePool};

use super::amount::Amount;
use super::currency::Currency;
use super::records::{
    MonthlyIncomeMonthRecord, MonthlyIncomeSourceRecord, SetMonthlyIncomeInput,
    current_utc_timestamp,
};
use super::spending_month::SpendingMonth;
use super::storage_error::StorageError;
use super::write::{History, Write};

fn sum_source_amounts(amounts: impl IntoIterator<Item = Amount>) -> Option<Amount> {
    let mut total: i128 = 0;
    for amount in amounts {
        total = total.checked_add(i128::from(amount.as_scaled_i64()))?;
    }
    i64::try_from(total).ok().map(Amount::from_scaled_i64)
}

pub async fn set_monthly_income(
    pool: &SqlitePool,
    input: SetMonthlyIncomeInput,
) -> Result<MonthlyIncomeMonthRecord, StorageError> {
    let mut seen = HashSet::with_capacity(input.sources.len());
    let mut normalized = Vec::with_capacity(input.sources.len());

    for item in input.sources {
        let name = item.source.trim();
        if name.is_empty() {
            return Err(StorageError::Validation("source must not be empty"));
        }

        if !seen.insert(name.to_lowercase()) {
            return Err(StorageError::Validation(
                "sources must not contain duplicates",
            ));
        }

        normalized.push(MonthlyIncomeSourceRecord {
            source: name.to_string(),
            amount: item.amount,
            is_occasional: item.is_occasional,
        });
    }

    let total = sum_source_amounts(normalized.iter().map(|item| item.amount)).ok_or(
        StorageError::Validation("monthly income total exceeds supported range"),
    )?;

    let updated_at = current_utc_timestamp()?;
    let mut tx = Write::begin(pool).await?;

    sqlx::query(
        r#"
        INSERT INTO monthly_income (month, currency_code, is_complete, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(month) DO UPDATE SET
            currency_code = excluded.currency_code,
            is_complete = excluded.is_complete,
            updated_at = excluded.updated_at
        "#,
    )
    .bind(input.month.as_str())
    .bind(input.currency.as_str())
    .bind(i64::from(input.is_complete))
    .bind(&updated_at)
    .execute(tx.connection())
    .await?;

    sqlx::query("DELETE FROM monthly_income_sources WHERE month = ?")
        .bind(input.month.as_str())
        .execute(tx.connection())
        .await?;

    for item in &normalized {
        sqlx::query(
            r#"
            INSERT INTO monthly_income_sources (month, source, amount, is_occasional)
            VALUES (?, ?, ?, ?)
            "#,
        )
        .bind(input.month.as_str())
        .bind(&item.source)
        .bind(item.amount.as_scaled_i64())
        .bind(i64::from(item.is_occasional))
        .execute(tx.connection())
        .await?;
    }

    tx.commit(History::Unchanged).await?;

    normalized.sort_by(|a, b| {
        b.amount
            .as_scaled_i64()
            .cmp(&a.amount.as_scaled_i64())
            .then_with(|| a.source.cmp(&b.source))
    });

    Ok(MonthlyIncomeMonthRecord {
        month: input.month,
        currency: input.currency,
        is_complete: input.is_complete,
        total,
        updated_at,
        sources: normalized,
    })
}

pub async fn list_monthly_income(
    pool: &SqlitePool,
    limit: Option<usize>,
) -> Result<Vec<MonthlyIncomeMonthRecord>, StorageError> {
    if let Some(0) = limit {
        return Ok(Vec::new());
    }

    let rows = match limit {
        Some(n) => {
            let limit_i64 = i64::try_from(n).unwrap_or(i64::MAX);
            sqlx::query(
                r#"
                WITH selected_months AS (
                    SELECT month, currency_code, is_complete, updated_at
                    FROM monthly_income
                    ORDER BY month DESC
                    LIMIT ?
                )
                SELECT
                    m.month,
                    m.currency_code,
                    m.is_complete,
                    m.updated_at,
                    s.source,
                    s.amount,
                    s.is_occasional
                FROM selected_months m
                LEFT JOIN monthly_income_sources s ON s.month = m.month
                ORDER BY m.month DESC, s.amount DESC, s.source ASC
                "#,
            )
            .bind(limit_i64)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query(
                r#"
                SELECT
                    m.month,
                    m.currency_code,
                    m.is_complete,
                    m.updated_at,
                    s.source,
                    s.amount,
                    s.is_occasional
                FROM monthly_income m
                LEFT JOIN monthly_income_sources s ON s.month = m.month
                ORDER BY m.month DESC, s.amount DESC, s.source ASC
                "#,
            )
            .fetch_all(pool)
            .await?
        }
    };

    let mut result: Vec<MonthlyIncomeMonthRecord> = Vec::new();
    for row in rows {
        let month_str: String = row.get("month");
        let is_new_month = result
            .last()
            .is_none_or(|current| current.month.as_str() != month_str);

        if is_new_month {
            let month = SpendingMonth::try_from(month_str.as_str())?;
            let currency_str: String = row.get("currency_code");
            let currency = Currency::try_from(currency_str.as_str())?;
            let is_complete = row.get::<i64, _>("is_complete") == 1;
            let updated_at: String = row.get("updated_at");

            result.push(MonthlyIncomeMonthRecord {
                month,
                currency,
                is_complete,
                total: Amount::from_scaled_i64(0),
                updated_at,
                sources: Vec::new(),
            });
        }

        if let (Some(source), Some(amount_scaled), Some(is_occasional)) = (
            row.get::<Option<String>, _>("source"),
            row.get::<Option<i64>, _>("amount"),
            row.get::<Option<i64>, _>("is_occasional"),
        ) {
            let current = result
                .last_mut()
                .expect("month record should exist for joined source row");
            current.sources.push(MonthlyIncomeSourceRecord {
                source,
                amount: Amount::from_scaled_i64(amount_scaled),
                is_occasional: is_occasional == 1,
            });
        }
    }

    for month in &mut result {
        month.total = sum_source_amounts(month.sources.iter().map(|source| source.amount)).ok_or(
            StorageError::Internal("stored monthly income total exceeds supported range"),
        )?;
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    use super::{list_monthly_income, set_monthly_income};
    use crate::db::init_db;
    use crate::storage::{
        AccountName, AccountType, Amount, CreateAccountInput, CreateCashMovementInput, Currency,
        MonthlyIncomeSourceInput, MonthlyIncomeSourceRecord, MonthlySpendingCategoryInput,
        SetMonthlyIncomeInput, SetMonthlySpendingInput, SpendingMonth, TradeDate, create_account,
        create_cash_movement, get_cash_runway_as_of, get_portfolio_summary,
        insert_portfolio_snapshot_if_missing, list_account_balances, list_accounts,
        list_all_cash_movements, list_monthly_spending, list_portfolio_snapshots,
        list_transactions, set_monthly_spending,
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

    fn reg(source: &str, amount: &str) -> MonthlyIncomeSourceInput {
        MonthlyIncomeSourceInput {
            source: source.to_string(),
            amount: amt(amount),
            is_occasional: false,
        }
    }

    fn occ(source: &str, amount: &str) -> MonthlyIncomeSourceInput {
        MonthlyIncomeSourceInput {
            source: source.to_string(),
            amount: amt(amount),
            is_occasional: true,
        }
    }

    #[tokio::test]
    async fn lists_empty_when_no_income_stored() {
        let pool = test_pool().await;
        let months = list_monthly_income(&pool, None).await.unwrap();
        assert!(months.is_empty());
    }

    #[tokio::test]
    async fn sets_and_reads_back_months_ordered_newest_first_and_sources_largest_first() {
        let pool = test_pool().await;

        let jan = set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-01"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![
                    reg("Dividends", "180.50"),
                    reg("Unemployment benefit", "1120.00"),
                    occ("Family", "300.00"),
                ],
            },
        )
        .await
        .unwrap();

        assert_eq!(jan.month, month("2026-01"));
        assert_eq!(jan.currency, Currency::Eur);
        assert!(jan.is_complete);
        assert_eq!(jan.total, amt("1600.50"));
        assert_eq!(
            jan.sources,
            vec![
                MonthlyIncomeSourceRecord {
                    source: "Unemployment benefit".to_string(),
                    amount: amt("1120.00"),
                    is_occasional: false,
                },
                MonthlyIncomeSourceRecord {
                    source: "Family".to_string(),
                    amount: amt("300.00"),
                    is_occasional: true,
                },
                MonthlyIncomeSourceRecord {
                    source: "Dividends".to_string(),
                    amount: amt("180.50"),
                    is_occasional: false,
                },
            ]
        );

        set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-03"),
                currency: Currency::Chf,
                is_complete: false,
                sources: vec![
                    reg("Pension", "1450.123456"),
                    occ("Tax adjustment", "-50.123456"),
                ],
            },
        )
        .await
        .unwrap();

        let listed = list_monthly_income(&pool, None).await.unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].month, month("2026-03"));
        assert_eq!(listed[0].currency, Currency::Chf);
        assert!(!listed[0].is_complete);
        assert_eq!(listed[0].total, amt("1400"));
        assert_eq!(listed[0].sources[0].amount, amt("1450.123456"));
        assert_eq!(listed[0].sources[1].amount, amt("-50.123456"));

        assert_eq!(listed[1].month, month("2026-01"));
        assert_eq!(listed[1].total, amt("1600.50"));
        assert_eq!(listed[1].sources, jan.sources);

        let limited = list_monthly_income(&pool, Some(1)).await.unwrap();
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0].month, month("2026-03"));

        let zero_limit = list_monthly_income(&pool, Some(0)).await.unwrap();
        assert!(zero_limit.is_empty());
    }

    #[tokio::test]
    async fn saves_complete_month_with_no_income_distinct_from_unloaded_month() {
        let pool = test_pool().await;

        let saved = set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![],
            },
        )
        .await
        .unwrap();

        assert_eq!(saved.month, month("2026-02"));
        assert_eq!(saved.currency, Currency::Eur);
        assert!(saved.is_complete);
        assert_eq!(saved.total, amt("0"));
        assert!(saved.sources.is_empty());

        let listed = list_monthly_income(&pool, None).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].month, month("2026-02"));
        assert!(listed[0].is_complete);
        assert_eq!(listed[0].total, amt("0"));
        assert!(listed[0].sources.is_empty());
    }

    #[tokio::test]
    async fn replacing_month_removes_omitted_sources_and_preserves_other_months() {
        let pool = test_pool().await;

        set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-01"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![reg("Unemployment benefit", "1100")],
            },
        )
        .await
        .unwrap();

        set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: false,
                sources: vec![
                    reg("Unemployment benefit", "1100"),
                    reg("Dividends", "200"),
                    occ("Family", "500"),
                ],
            },
        )
        .await
        .unwrap();

        // Replace with fewer sources and changed currency/completeness/occasional flags
        let replaced = set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Usd,
                is_complete: true,
                sources: vec![occ("Dividends", "220"), reg("Consulting", "800")],
            },
        )
        .await
        .unwrap();

        assert_eq!(replaced.currency, Currency::Usd);
        assert!(replaced.is_complete);
        assert_eq!(replaced.total, amt("1020"));
        assert_eq!(
            replaced.sources,
            vec![
                MonthlyIncomeSourceRecord {
                    source: "Consulting".to_string(),
                    amount: amt("800"),
                    is_occasional: false,
                },
                MonthlyIncomeSourceRecord {
                    source: "Dividends".to_string(),
                    amount: amt("220"),
                    is_occasional: true,
                },
            ]
        );

        // Replace with empty sources (zero income) removes previous sources
        let cleared = set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![],
            },
        )
        .await
        .unwrap();
        assert_eq!(cleared.total, amt("0"));
        assert!(cleared.sources.is_empty());

        let all = list_monthly_income(&pool, None).await.unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].month, month("2026-02"));
        assert!(all[0].sources.is_empty());
        assert_eq!(all[1].month, month("2026-01"));
        assert_eq!(all[1].total, amt("1100"));
    }

    #[tokio::test]
    async fn rejects_blank_and_duplicate_sources_without_modifying_existing_month() {
        let pool = test_pool().await;

        set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![reg("Unemployment benefit", "1100")],
            },
        )
        .await
        .unwrap();

        let err = set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: false,
                sources: vec![reg("Dividends", "100"), reg("   ", "50")],
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.to_string(), "source must not be empty");

        for duplicate in [
            vec![reg("Dividends", "10"), reg("Dividends", "20")],
            vec![reg(" Dividends ", "10"), reg("Dividends", "20")],
            vec![reg("Dividends", "10"), occ("dividends", "20")],
        ] {
            let err = set_monthly_income(
                &pool,
                SetMonthlyIncomeInput {
                    month: month("2026-02"),
                    currency: Currency::Eur,
                    is_complete: false,
                    sources: duplicate,
                },
            )
            .await
            .unwrap_err();
            assert_eq!(err.to_string(), "sources must not contain duplicates");
        }

        let stored = list_monthly_income(&pool, None).await.unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].month, month("2026-02"));
        assert!(stored[0].is_complete);
        assert_eq!(stored[0].total, amt("1100"));
        assert_eq!(stored[0].sources.len(), 1);
        assert_eq!(stored[0].sources[0].source, "Unemployment benefit");
    }

    #[tokio::test]
    async fn totals_near_i64_bounds_are_order_independent_on_write_and_read() {
        let pool = test_pool().await;

        let max_cases = [
            vec![
                reg("Big", "9223372036854.775807"),
                occ("Adjust", "-1"),
                reg("Small", "1"),
            ],
            vec![
                reg("Big", "9223372036854.775807"),
                reg("Small", "1"),
                occ("Adjust", "-1"),
            ],
            vec![
                reg("Small", "1"),
                reg("Big", "9223372036854.775807"),
                occ("Adjust", "-1"),
            ],
        ];

        for sources in max_cases {
            let saved = set_monthly_income(
                &pool,
                SetMonthlyIncomeInput {
                    month: month("2026-05"),
                    currency: Currency::Eur,
                    is_complete: true,
                    sources,
                },
            )
            .await
            .expect("order should not cause false overflow when final total fits i64");
            assert_eq!(saved.total, amt("9223372036854.775807"));

            let listed = list_monthly_income(&pool, None)
                .await
                .expect("accepted month must always be readable back");
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].total, amt("9223372036854.775807"));
        }

        for overflow_sources in [
            vec![reg("Big", "9223372036854.775807"), reg("Small", "1")],
            vec![
                occ("BigNeg", "-9223372036854.775808"),
                occ("SmallNeg", "-1"),
            ],
        ] {
            let err = set_monthly_income(
                &pool,
                SetMonthlyIncomeInput {
                    month: month("2026-06"),
                    currency: Currency::Eur,
                    is_complete: true,
                    sources: overflow_sources,
                },
            )
            .await
            .expect_err("true out-of-range total must be rejected");
            assert_eq!(
                err.to_string(),
                "monthly income total exceeds supported range"
            );
        }
    }

    #[tokio::test]
    async fn halfway_write_failure_rolls_back_and_leaves_old_month_intact() {
        let pool = test_pool().await;

        let original = set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![
                    reg("Unemployment benefit", "1100.00"),
                    reg("Dividends", "200.00"),
                ],
            },
        )
        .await
        .unwrap();

        sqlx::query(
            r#"
            CREATE TRIGGER fail_second_income_source_insert
            BEFORE INSERT ON monthly_income_sources
            WHEN NEW.source = 'Boom'
            BEGIN
                SELECT RAISE(ABORT, 'simulated halfway income write failure');
            END
            "#,
        )
        .execute(&pool)
        .await
        .unwrap();

        let err = set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Usd,
                is_complete: false,
                sources: vec![reg("NewFirst", "100.00"), reg("Boom", "200.00")],
            },
        )
        .await
        .expect_err("halfway source insert failure must abort the write");
        assert!(
            err.to_string()
                .contains("simulated halfway income write failure"),
            "unexpected error: {err}"
        );

        let stored = list_monthly_income(&pool, None).await.unwrap();
        assert_eq!(stored, vec![original]);
    }

    #[tokio::test]
    async fn income_and_spending_are_independent_and_income_does_not_affect_runway_or_portfolio() {
        let pool = test_pool().await;

        let account_id = create_account(
            &pool,
            CreateAccountInput {
                name: AccountName::try_from("Main Bank").unwrap(),
                account_type: AccountType::Bank,
                base_currency: Currency::Eur,
            },
        )
        .await
        .unwrap();

        create_cash_movement(
            &pool,
            CreateCashMovementInput {
                account_id,
                currency: Currency::Eur,
                amount: amt("24000.00"),
                date: TradeDate::try_from("2026-01-01").unwrap(),
                notes: None,
            },
        )
        .await
        .unwrap();

        insert_portfolio_snapshot_if_missing(
            &pool,
            amt("24000.00"),
            Currency::Eur,
            "2026-01-01T00:00:00Z",
        )
        .await
        .unwrap();

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-01"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![MonthlySpendingCategoryInput {
                    category: "Housing".to_string(),
                    amount: amt("2000.00"),
                    is_exceptional: false,
                }],
            },
        )
        .await
        .unwrap();

        let spending_before = list_monthly_spending(&pool, None).await.unwrap();
        let runway_before = get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
            .await
            .unwrap();
        let accounts_before = list_accounts(&pool).await.unwrap();
        let balances_before = list_account_balances(&pool, account_id).await.unwrap();
        let cash_before = list_all_cash_movements(&pool).await.unwrap();
        let tx_before = list_transactions(&pool).await.unwrap();
        let summary_before = get_portfolio_summary(&pool, Currency::Eur).await.unwrap();
        let snapshots_before = list_portfolio_snapshots(&pool, Currency::Eur)
            .await
            .unwrap();

        // Save income for a month with spending (2026-01) and a month without spending (2026-02)
        set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-01"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![
                    reg("Unemployment benefit", "1200.00"),
                    occ("Family", "500.00"),
                ],
            },
        )
        .await
        .unwrap();
        set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![reg("Dividends", "250.00")],
            },
        )
        .await
        .unwrap();

        assert_eq!(
            list_monthly_spending(&pool, None).await.unwrap(),
            spending_before
        );
        assert_eq!(
            get_cash_runway_as_of(&pool, Currency::Eur, &month("2026-04"))
                .await
                .unwrap(),
            runway_before
        );
        assert_eq!(list_accounts(&pool).await.unwrap(), accounts_before);
        assert_eq!(
            list_account_balances(&pool, account_id).await.unwrap(),
            balances_before
        );
        assert_eq!(list_all_cash_movements(&pool).await.unwrap(), cash_before);
        assert_eq!(list_transactions(&pool).await.unwrap(), tx_before);
        assert_eq!(
            get_portfolio_summary(&pool, Currency::Eur).await.unwrap(),
            summary_before
        );
        assert_eq!(
            list_portfolio_snapshots(&pool, Currency::Eur)
                .await
                .unwrap(),
            snapshots_before
        );

        // Saving spending for another month (2026-03) leaves income unchanged
        let income_before = list_monthly_income(&pool, None).await.unwrap();
        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![MonthlySpendingCategoryInput {
                    category: "Groceries".to_string(),
                    amount: amt("400.00"),
                    is_exceptional: false,
                }],
            },
        )
        .await
        .unwrap();
        assert_eq!(
            list_monthly_income(&pool, None).await.unwrap(),
            income_before
        );
    }

    #[tokio::test]
    async fn list_monthly_income_sees_consistent_month_during_concurrent_replacements() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };

        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("income-consistent.sqlite");
        let pool = crate::db::connect_db_file(&db_path).await.unwrap();

        set_monthly_income(
            &pool,
            SetMonthlyIncomeInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                sources: vec![
                    reg("Unemployment benefit", "1000.00"),
                    occ("Family", "200.00"),
                ],
            },
        )
        .await
        .unwrap();

        let done = Arc::new(AtomicBool::new(false));
        let writer_pool = pool.clone();
        let writer_done = Arc::clone(&done);
        let writer = tokio::spawn(async move {
            for i in 0..200 {
                let input = if i % 2 == 0 {
                    SetMonthlyIncomeInput {
                        month: month("2026-02"),
                        currency: Currency::Usd,
                        is_complete: false,
                        sources: vec![],
                    }
                } else {
                    SetMonthlyIncomeInput {
                        month: month("2026-02"),
                        currency: Currency::Eur,
                        is_complete: true,
                        sources: vec![
                            reg("Unemployment benefit", "1000.00"),
                            occ("Family", "200.00"),
                        ],
                    }
                };
                set_monthly_income(&writer_pool, input).await.unwrap();
            }
            writer_done.store(true, Ordering::Release);
        });

        let expected_a = vec![
            MonthlyIncomeSourceRecord {
                source: "Unemployment benefit".to_string(),
                amount: amt("1000.00"),
                is_occasional: false,
            },
            MonthlyIncomeSourceRecord {
                source: "Family".to_string(),
                amount: amt("200.00"),
                is_occasional: true,
            },
        ];

        let mut reads = 0usize;
        while !done.load(Ordering::Acquire) || reads < 50 {
            let limit = if reads % 2 == 0 { None } else { Some(1) };
            let months = list_monthly_income(&pool, limit).await.unwrap();
            assert_eq!(months.len(), 1);
            let m = &months[0];
            assert_eq!(m.month, month("2026-02"));

            let matches_a = m.currency == Currency::Eur
                && m.is_complete
                && m.total == amt("1200.00")
                && m.sources == expected_a;
            let matches_b = m.currency == Currency::Usd
                && !m.is_complete
                && m.total == amt("0")
                && m.sources.is_empty();

            assert!(
                matches_a || matches_b,
                "observed torn monthly income read (limit={limit:?}): {m:?}"
            );
            reads += 1;
        }

        writer.await.unwrap();
    }
}
