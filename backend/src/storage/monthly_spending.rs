use std::collections::HashSet;

use sqlx::{Row, SqlitePool};

use super::amount::Amount;
use super::currency::Currency;
use super::records::{
    MonthlySpendingCategoryRecord, MonthlySpendingMonthRecord, SetMonthlySpendingInput,
    current_utc_timestamp,
};
use super::spending_month::SpendingMonth;
use super::storage_error::StorageError;
use super::write::{History, Write};

fn sum_category_amounts(amounts: impl IntoIterator<Item = Amount>) -> Option<Amount> {
    let mut total: i128 = 0;
    for amount in amounts {
        total = total.checked_add(i128::from(amount.as_scaled_i64()))?;
    }
    i64::try_from(total).ok().map(Amount::from_scaled_i64)
}

pub async fn set_monthly_spending(
    pool: &SqlitePool,
    input: SetMonthlySpendingInput,
) -> Result<MonthlySpendingMonthRecord, StorageError> {
    if input.categories.is_empty() {
        return Err(StorageError::Validation("categories must not be empty"));
    }

    let mut seen = HashSet::with_capacity(input.categories.len());
    let mut normalized = Vec::with_capacity(input.categories.len());

    for item in input.categories {
        let name = item.category.trim();
        if name.is_empty() {
            return Err(StorageError::Validation("category must not be empty"));
        }

        if !seen.insert(name.to_lowercase()) {
            return Err(StorageError::Validation(
                "categories must not contain duplicates",
            ));
        }

        normalized.push(MonthlySpendingCategoryRecord {
            category: name.to_string(),
            amount: item.amount,
            is_exceptional: item.is_exceptional,
        });
    }

    let total = sum_category_amounts(normalized.iter().map(|item| item.amount)).ok_or(
        StorageError::Validation("monthly spending total exceeds supported range"),
    )?;

    let updated_at = current_utc_timestamp()?;
    let mut tx = Write::begin(pool).await?;

    sqlx::query(
        r#"
        INSERT INTO monthly_spending (month, currency_code, is_complete, updated_at)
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

    sqlx::query("DELETE FROM monthly_spending_categories WHERE month = ?")
        .bind(input.month.as_str())
        .execute(tx.connection())
        .await?;

    for item in &normalized {
        sqlx::query(
            r#"
            INSERT INTO monthly_spending_categories (month, category, amount, is_exceptional)
            VALUES (?, ?, ?, ?)
            "#,
        )
        .bind(input.month.as_str())
        .bind(&item.category)
        .bind(item.amount.as_scaled_i64())
        .bind(i64::from(item.is_exceptional))
        .execute(tx.connection())
        .await?;
    }

    tx.commit(History::Unchanged).await?;

    normalized.sort_by(|a, b| {
        b.amount
            .as_scaled_i64()
            .cmp(&a.amount.as_scaled_i64())
            .then_with(|| a.category.cmp(&b.category))
    });

    Ok(MonthlySpendingMonthRecord {
        month: input.month,
        currency: input.currency,
        is_complete: input.is_complete,
        total,
        updated_at,
        categories: normalized,
    })
}

pub async fn list_monthly_spending(
    pool: &SqlitePool,
    limit: Option<usize>,
) -> Result<Vec<MonthlySpendingMonthRecord>, StorageError> {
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
                    FROM monthly_spending
                    ORDER BY month DESC
                    LIMIT ?
                )
                SELECT
                    m.month,
                    m.currency_code,
                    m.is_complete,
                    m.updated_at,
                    c.category,
                    c.amount,
                    c.is_exceptional
                FROM selected_months m
                LEFT JOIN monthly_spending_categories c ON c.month = m.month
                ORDER BY m.month DESC, c.amount DESC, c.category ASC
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
                    c.category,
                    c.amount,
                    c.is_exceptional
                FROM monthly_spending m
                LEFT JOIN monthly_spending_categories c ON c.month = m.month
                ORDER BY m.month DESC, c.amount DESC, c.category ASC
                "#,
            )
            .fetch_all(pool)
            .await?
        }
    };

    let mut result: Vec<MonthlySpendingMonthRecord> = Vec::new();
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

            result.push(MonthlySpendingMonthRecord {
                month,
                currency,
                is_complete,
                total: Amount::from_scaled_i64(0),
                updated_at,
                categories: Vec::new(),
            });
        }

        if let (Some(category), Some(amount_scaled), Some(is_exceptional)) = (
            row.get::<Option<String>, _>("category"),
            row.get::<Option<i64>, _>("amount"),
            row.get::<Option<i64>, _>("is_exceptional"),
        ) {
            let current = result
                .last_mut()
                .expect("month record should exist for joined category row");
            current.categories.push(MonthlySpendingCategoryRecord {
                category,
                amount: Amount::from_scaled_i64(amount_scaled),
                is_exceptional: is_exceptional == 1,
            });
        }
    }

    for month in &mut result {
        month.total = sum_category_amounts(month.categories.iter().map(|category| category.amount))
            .ok_or(StorageError::Internal(
                "stored monthly spending total exceeds supported range",
            ))?;
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    use super::{list_monthly_spending, set_monthly_spending};
    use crate::db::init_db;
    use crate::storage::{
        AccountName, AccountType, Amount, CreateAccountInput, CreateCashMovementInput, Currency,
        MonthlySpendingCategoryInput, MonthlySpendingCategoryRecord, SetMonthlySpendingInput,
        SpendingMonth, TradeDate, create_account, create_cash_movement, get_portfolio_summary,
        insert_portfolio_snapshot_if_missing, list_account_balances, list_accounts,
        list_all_cash_movements, list_portfolio_snapshots, list_transactions,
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

    fn cat(category: &str, amount: &str) -> MonthlySpendingCategoryInput {
        MonthlySpendingCategoryInput {
            category: category.to_string(),
            amount: amt(amount),
            is_exceptional: false,
        }
    }

    fn exceptional_cat(category: &str, amount: &str) -> MonthlySpendingCategoryInput {
        MonthlySpendingCategoryInput {
            category: category.to_string(),
            amount: amt(amount),
            is_exceptional: true,
        }
    }

    #[tokio::test]
    async fn lists_empty_when_no_spending_stored() {
        let pool = test_pool().await;
        let months = list_monthly_spending(&pool, None).await.unwrap();
        assert!(months.is_empty());
    }

    #[tokio::test]
    async fn sets_and_reads_back_months_ordered_newest_first() {
        let pool = test_pool().await;

        let jan = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-01"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Groceries", "320.45"), cat("Housing", "950.00")],
            },
        )
        .await
        .unwrap();

        assert_eq!(jan.month, month("2026-01"));
        assert_eq!(jan.currency, Currency::Eur);
        assert!(jan.is_complete);
        assert_eq!(jan.total, amt("1270.45"));
        assert_eq!(
            jan.categories,
            vec![
                MonthlySpendingCategoryRecord {
                    category: "Housing".to_string(),
                    amount: amt("950.00"),
                    is_exceptional: false,
                },
                MonthlySpendingCategoryRecord {
                    category: "Groceries".to_string(),
                    amount: amt("320.45"),
                    is_exceptional: false,
                },
            ]
        );

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Chf,
                is_complete: false,
                categories: vec![cat("Dining", "180.123456"), cat("Refunds", "-45.123456")],
            },
        )
        .await
        .unwrap();

        let listed = list_monthly_spending(&pool, None).await.unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].month, month("2026-03"));
        assert_eq!(listed[0].currency, Currency::Chf);
        assert!(!listed[0].is_complete);
        assert_eq!(listed[0].total, amt("135"));
        assert_eq!(listed[0].categories[0].amount, amt("180.123456"));
        assert_eq!(listed[0].categories[1].amount, amt("-45.123456"));

        assert_eq!(listed[1].month, month("2026-01"));
        assert_eq!(listed[1].total, amt("1270.45"));

        let limited = list_monthly_spending(&pool, Some(1)).await.unwrap();
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0].month, month("2026-03"));
    }

    #[tokio::test]
    async fn replacing_month_removes_omitted_categories_and_preserves_other_months() {
        let pool = test_pool().await;

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-01"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Housing", "900")],
            },
        )
        .await
        .unwrap();

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: false,
                categories: vec![
                    cat("Housing", "900"),
                    cat("Groceries", "300"),
                    cat("Travel", "200"),
                ],
            },
        )
        .await
        .unwrap();

        let replaced = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Usd,
                is_complete: true,
                categories: vec![cat("Housing", "920"), cat("Health", "80")],
            },
        )
        .await
        .unwrap();

        assert_eq!(replaced.currency, Currency::Usd);
        assert!(replaced.is_complete);
        assert_eq!(replaced.total, amt("1000"));
        assert_eq!(
            replaced.categories,
            vec![
                MonthlySpendingCategoryRecord {
                    category: "Housing".to_string(),
                    amount: amt("920"),
                    is_exceptional: false,
                },
                MonthlySpendingCategoryRecord {
                    category: "Health".to_string(),
                    amount: amt("80"),
                    is_exceptional: false,
                },
            ]
        );

        let all = list_monthly_spending(&pool, None).await.unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].month, month("2026-02"));
        assert_eq!(all[0].categories.len(), 2);
        assert_eq!(all[1].month, month("2026-01"));
        assert_eq!(all[1].currency, Currency::Eur);
        assert_eq!(all[1].total, amt("900"));
    }

    #[tokio::test]
    async fn rejects_empty_blank_and_duplicate_categories_without_modifying_existing_month() {
        let pool = test_pool().await;

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Housing", "1000")],
            },
        )
        .await
        .unwrap();

        // Empty list
        let err = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: false,
                categories: vec![],
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.to_string(), "categories must not be empty");

        // Blank category
        let err = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: false,
                categories: vec![cat("Housing", "500"), cat("   ", "10")],
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.to_string(), "category must not be empty");

        // Exact and case-insensitive duplicates (after trimming)
        for duplicate in [
            vec![cat("Food", "10"), cat("Food", "20")],
            vec![cat(" Food ", "10"), cat("Food", "20")],
            vec![cat("Food", "10"), cat("food", "20")],
        ] {
            let err = set_monthly_spending(
                &pool,
                SetMonthlySpendingInput {
                    month: month("2026-02"),
                    currency: Currency::Eur,
                    is_complete: false,
                    categories: duplicate,
                },
            )
            .await
            .unwrap_err();
            assert_eq!(err.to_string(), "categories must not contain duplicates");
        }

        // Existing month must be completely untouched
        let stored = list_monthly_spending(&pool, None).await.unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].month, month("2026-02"));
        assert!(stored[0].is_complete);
        assert_eq!(stored[0].total, amt("1000"));
        assert_eq!(stored[0].categories.len(), 1);
        assert_eq!(stored[0].categories[0].category, "Housing");
    }

    #[tokio::test]
    async fn accepts_net_negative_month_and_preserves_exact_decimals() {
        let pool = test_pool().await;

        let saved = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-04"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Travel", "-450.75"), cat("Groceries", "120.25")],
            },
        )
        .await
        .unwrap();

        assert_eq!(saved.total, amt("-330.50"));

        let listed = list_monthly_spending(&pool, None).await.unwrap();
        assert_eq!(listed[0].total, amt("-330.50"));
        assert_eq!(listed[0].categories[0].category, "Groceries");
        assert_eq!(listed[0].categories[1].category, "Travel");
        assert_eq!(listed[0].categories[1].amount, amt("-450.75"));
    }

    #[tokio::test]
    async fn setting_spending_does_not_change_accounts_cash_transactions_portfolio_or_snapshots() {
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
                amount: amt("5000.00"),
                date: TradeDate::try_from("2026-01-01").unwrap(),
                notes: None,
            },
        )
        .await
        .unwrap();

        insert_portfolio_snapshot_if_missing(
            &pool,
            amt("5000.00"),
            Currency::Eur,
            "2026-01-01T00:00:00Z",
        )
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

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-01"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Housing", "1200.00"), cat("Food", "450.00")],
            },
        )
        .await
        .unwrap();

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
    }

    #[tokio::test]
    async fn list_monthly_spending_sees_consistent_month_during_concurrent_replacements() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };

        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("spending-consistent.sqlite");
        let pool = crate::db::connect_db_file(&db_path).await.unwrap();

        let state_a = SetMonthlySpendingInput {
            month: month("2026-02"),
            currency: Currency::Eur,
            is_complete: true,
            categories: vec![cat("Housing", "100.00"), cat("Food", "50.00")],
        };
        set_monthly_spending(&pool, state_a).await.unwrap();

        let done = Arc::new(AtomicBool::new(false));
        let writer_pool = pool.clone();
        let writer_done = Arc::clone(&done);
        let writer = tokio::spawn(async move {
            for i in 0..250 {
                let input = if i % 2 == 0 {
                    SetMonthlySpendingInput {
                        month: month("2026-02"),
                        currency: Currency::Usd,
                        is_complete: false,
                        categories: vec![cat("Travel", "300.00")],
                    }
                } else {
                    SetMonthlySpendingInput {
                        month: month("2026-02"),
                        currency: Currency::Eur,
                        is_complete: true,
                        categories: vec![cat("Housing", "100.00"), cat("Food", "50.00")],
                    }
                };
                set_monthly_spending(&writer_pool, input).await.unwrap();
            }
            writer_done.store(true, Ordering::Release);
        });

        let expected_a = vec![
            MonthlySpendingCategoryRecord {
                category: "Housing".to_string(),
                amount: amt("100.00"),
                is_exceptional: false,
            },
            MonthlySpendingCategoryRecord {
                category: "Food".to_string(),
                amount: amt("50.00"),
                is_exceptional: false,
            },
        ];
        let expected_b = vec![MonthlySpendingCategoryRecord {
            category: "Travel".to_string(),
            amount: amt("300.00"),
            is_exceptional: false,
        }];

        let mut reads = 0usize;
        while !done.load(Ordering::Acquire) || reads < 50 {
            let limit = if reads % 2 == 0 { None } else { Some(1) };
            let months = list_monthly_spending(&pool, limit).await.unwrap();
            assert_eq!(months.len(), 1);
            let m = &months[0];
            assert_eq!(m.month, month("2026-02"));

            let matches_a = m.currency == Currency::Eur
                && m.is_complete
                && m.total == amt("150.00")
                && m.categories == expected_a;
            let matches_b = m.currency == Currency::Usd
                && !m.is_complete
                && m.total == amt("300.00")
                && m.categories == expected_b;

            assert!(
                matches_a || matches_b,
                "observed torn monthly spending read (limit={limit:?}): {m:?}"
            );
            reads += 1;
        }

        writer.await.unwrap();
    }

    #[tokio::test]
    async fn list_monthly_spending_with_limit_never_returns_month_without_categories() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };

        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("spending-limit.sqlite");
        let pool = crate::db::connect_db_file(&db_path).await.unwrap();

        set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2000-01"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Housing", "100.00")],
            },
        )
        .await
        .unwrap();

        let done = Arc::new(AtomicBool::new(false));
        let writer_pool = pool.clone();
        let writer_done = Arc::clone(&done);
        let writer = tokio::spawn(async move {
            for offset in 1..=200 {
                let year = 2000 + (offset / 12);
                let m = (offset % 12) + 1;
                let month_str = format!("{year:04}-{m:02}");
                set_monthly_spending(
                    &writer_pool,
                    SetMonthlySpendingInput {
                        month: month(&month_str),
                        currency: Currency::Eur,
                        is_complete: true,
                        categories: vec![cat("Housing", "100.00")],
                    },
                )
                .await
                .unwrap();
            }
            writer_done.store(true, Ordering::Release);
        });

        let mut reads = 0usize;
        while !done.load(Ordering::Acquire) || reads < 50 {
            let limit = if reads % 2 == 0 { Some(1) } else { Some(3) };
            let months = list_monthly_spending(&pool, limit).await.unwrap();
            assert!(!months.is_empty());
            for m in &months {
                assert!(
                    !m.categories.is_empty(),
                    "observed month with no categories under limit={limit:?}: {m:?}"
                );
                assert_eq!(m.total, amt("100.00"));
            }
            reads += 1;
        }

        writer.await.unwrap();
    }

    #[tokio::test]
    async fn totals_near_i64_bounds_are_order_independent_on_write_and_read() {
        let pool = test_pool().await;

        let max_cases = [
            vec![
                cat("Big", "9223372036854.775807"),
                cat("Refund", "-1"),
                cat("Small", "1"),
            ],
            vec![
                cat("Big", "9223372036854.775807"),
                cat("Small", "1"),
                cat("Refund", "-1"),
            ],
            vec![
                cat("Small", "1"),
                cat("Big", "9223372036854.775807"),
                cat("Refund", "-1"),
            ],
        ];

        for categories in max_cases {
            let saved = set_monthly_spending(
                &pool,
                SetMonthlySpendingInput {
                    month: month("2026-05"),
                    currency: Currency::Eur,
                    is_complete: true,
                    categories,
                },
            )
            .await
            .expect("order should not cause false overflow when final total fits i64");
            assert_eq!(saved.total, amt("9223372036854.775807"));

            let listed = list_monthly_spending(&pool, None)
                .await
                .expect("accepted month must always be readable back");
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].total, amt("9223372036854.775807"));
        }

        let min_cases = [
            vec![
                cat("BigNeg", "-9223372036854.775808"),
                cat("SmallPos", "1"),
                cat("SmallNeg", "-1"),
            ],
            vec![
                cat("BigNeg", "-9223372036854.775808"),
                cat("SmallNeg", "-1"),
                cat("SmallPos", "1"),
            ],
        ];

        for categories in min_cases {
            let saved = set_monthly_spending(
                &pool,
                SetMonthlySpendingInput {
                    month: month("2026-05"),
                    currency: Currency::Eur,
                    is_complete: true,
                    categories,
                },
            )
            .await
            .expect("order should not cause false underflow when final total fits i64");
            assert_eq!(saved.total, amt("-9223372036854.775808"));

            let listed = list_monthly_spending(&pool, None)
                .await
                .expect("accepted min-boundary month must always be readable back");
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].total, amt("-9223372036854.775808"));
        }

        for overflow_categories in [
            vec![cat("Big", "9223372036854.775807"), cat("Small", "1")],
            vec![
                cat("BigNeg", "-9223372036854.775808"),
                cat("SmallNeg", "-1"),
            ],
        ] {
            let err = set_monthly_spending(
                &pool,
                SetMonthlySpendingInput {
                    month: month("2026-06"),
                    currency: Currency::Eur,
                    is_complete: true,
                    categories: overflow_categories,
                },
            )
            .await
            .expect_err("true out-of-range total must be rejected");
            assert_eq!(
                err.to_string(),
                "monthly spending total exceeds supported range"
            );
        }
    }

    #[tokio::test]
    async fn halfway_write_failure_rolls_back_and_leaves_old_month_intact() {
        let pool = test_pool().await;

        let original = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![cat("Housing", "900.00"), cat("Groceries", "300.00")],
            },
        )
        .await
        .unwrap();

        sqlx::query(
            r#"
            CREATE TRIGGER fail_second_category_insert
            BEFORE INSERT ON monthly_spending_categories
            WHEN NEW.category = 'Boom'
            BEGIN
                SELECT RAISE(ABORT, 'simulated halfway write failure');
            END
            "#,
        )
        .execute(&pool)
        .await
        .unwrap();

        let err = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Usd,
                is_complete: false,
                categories: vec![cat("NewFirst", "100.00"), cat("Boom", "200.00")],
            },
        )
        .await
        .expect_err("halfway category insert failure must abort the write");
        assert!(
            err.to_string().contains("simulated halfway write failure"),
            "unexpected error: {err}"
        );

        let stored = list_monthly_spending(&pool, None).await.unwrap();
        assert_eq!(stored, vec![original]);

        sqlx::query("DROP TRIGGER fail_second_category_insert")
            .execute(&pool)
            .await
            .unwrap();

        let updated = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-02"),
                currency: Currency::Usd,
                is_complete: false,
                categories: vec![cat("NewFirst", "100.00")],
            },
        )
        .await
        .expect("subsequent write should succeed after rolled-back failure");
        assert_eq!(updated.currency, Currency::Usd);
        assert!(!updated.is_complete);
        assert_eq!(updated.total, amt("100.00"));
    }

    #[tokio::test]
    async fn persists_and_reads_back_exceptional_category_flag() {
        let pool = test_pool().await;

        let saved = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![
                    cat("Housing", "1500.00"),
                    exceptional_cat("Taxes", "1200.00"),
                    exceptional_cat("Travel", "300.00"),
                ],
            },
        )
        .await
        .unwrap();

        assert_eq!(
            saved.categories,
            vec![
                MonthlySpendingCategoryRecord {
                    category: "Housing".to_string(),
                    amount: amt("1500.00"),
                    is_exceptional: false,
                },
                MonthlySpendingCategoryRecord {
                    category: "Taxes".to_string(),
                    amount: amt("1200.00"),
                    is_exceptional: true,
                },
                MonthlySpendingCategoryRecord {
                    category: "Travel".to_string(),
                    amount: amt("300.00"),
                    is_exceptional: true,
                },
            ]
        );

        let listed = list_monthly_spending(&pool, None).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].categories, saved.categories);

        // Replacing the month updates the exceptional flag.
        let replaced = set_monthly_spending(
            &pool,
            SetMonthlySpendingInput {
                month: month("2026-03"),
                currency: Currency::Eur,
                is_complete: true,
                categories: vec![
                    cat("Taxes", "1200.00"),
                    exceptional_cat("Housing", "1500.00"),
                ],
            },
        )
        .await
        .unwrap();
        assert!(replaced.categories[0].is_exceptional);
        assert!(!replaced.categories[1].is_exceptional);

        let listed_after = list_monthly_spending(&pool, None).await.unwrap();
        assert_eq!(listed_after[0].categories, replaced.categories);
    }
}
