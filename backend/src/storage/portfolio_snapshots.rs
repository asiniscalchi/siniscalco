use sqlx::{Row, SqlitePool};
use tracing::warn;

use crate::storage::portfolio::compute_portfolio_value_at;
use crate::storage::records::PortfolioSnapshotRecord;
use crate::storage::{Amount, Currency, StorageError};

pub async fn insert_portfolio_snapshot_if_missing(
    pool: &SqlitePool,
    total_value: Amount,
    currency: Currency,
    recorded_at: &str,
) -> Result<(), StorageError> {
    let mut tx = pool.begin().await?;

    sqlx::query(
        r#"
        INSERT OR IGNORE INTO portfolio_snapshots (total_value, currency_code, recorded_at)
        VALUES (?, ?, ?)
        "#,
    )
    .bind(total_value.as_scaled_i64())
    .bind(currency.as_str())
    .bind(recorded_at)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(())
}

pub async fn list_portfolio_snapshots(
    pool: &SqlitePool,
    currency: Currency,
) -> Result<Vec<PortfolioSnapshotRecord>, StorageError> {
    let rows = sqlx::query(
        r#"
        SELECT total_value, currency_code, recorded_at
        FROM portfolio_snapshots
        WHERE currency_code = ?
        ORDER BY recorded_at ASC
        "#,
    )
    .bind(currency.as_str())
    .fetch_all(pool)
    .await?;

    rows.into_iter()
        .map(|row| {
            Ok(PortfolioSnapshotRecord {
                total_value: Amount::from_scaled_i64(row.get::<i64, _>("total_value")),
                currency: Currency::try_from(row.get::<&str, _>("currency_code"))?,
                recorded_at: row.get("recorded_at"),
            })
        })
        .collect()
}

pub(super) async fn refresh_cash_history(pool: &SqlitePool, date: &str) {
    if let Err(error) =
        recalculate_snapshots_from_date(pool, date, crate::fx_refresh::PRODUCT_BASE_CURRENCY).await
    {
        warn!(%error, date, "snapshot recalculation failed after cash change");
    }
}

pub async fn recalculate_snapshots_from_date(
    pool: &SqlitePool,
    from_date: &str,
    currency: Currency,
) -> Result<(), StorageError> {
    let dates: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT DISTINCT date(recorded_at) AS snap_date
        FROM portfolio_snapshots
        WHERE date(recorded_at) >= date(?) AND currency_code = ?
        ORDER BY snap_date
        "#,
    )
    .bind(from_date)
    .bind(currency.as_str())
    .fetch_all(pool)
    .await?;

    if dates.is_empty() {
        return Ok(());
    }

    let mut updates = Vec::new();

    for date in &dates {
        match compute_portfolio_value_at(pool, date, currency).await {
            Ok(Some(value)) if value.as_scaled_i64() < 0 => {
                warn!(date, value = %value, "keeping existing snapshot: negative recalculated portfolio value");
            }
            Ok(Some(value)) => {
                updates.push((date, value));
            }
            Ok(None) => {
                warn!(
                    date,
                    "keeping existing snapshot: missing price or FX data for recalculation"
                );
            }
            Err(error) => {
                warn!(error = %error, date, "failed to compute historical portfolio value");
                return Err(error);
            }
        }
    }

    let mut tx = pool.begin().await?;
    for (date, value) in updates {
        sqlx::query(
            r#"
            UPDATE portfolio_snapshots
            SET total_value = ?
            WHERE currency_code = ? AND date(recorded_at) = ?
            "#,
        )
        .bind(value.as_scaled_i64())
        .bind(currency.as_str())
        .bind(date)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(())
}
