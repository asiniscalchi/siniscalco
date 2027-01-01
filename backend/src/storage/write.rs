use sqlx::{Sqlite, SqliteConnection, SqlitePool, Transaction};

use super::{StorageError, recalculate_snapshots_from_date};
use crate::fx_refresh::PRODUCT_BASE_CURRENCY;

pub(super) enum History<'a> {
    Unchanged,
    From(&'a str),
}

pub(super) struct Write<'a> {
    pool: &'a SqlitePool,
    transaction: Transaction<'static, Sqlite>,
}

impl<'a> Write<'a> {
    pub(super) async fn begin(pool: &'a SqlitePool) -> Result<Self, StorageError> {
        // Wait for the writer before taking a read snapshot that could go stale.
        let transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
        Ok(Self { pool, transaction })
    }

    pub(super) fn connection(&mut self) -> &mut SqliteConnection {
        &mut self.transaction
    }

    pub(super) async fn commit(self, history: History<'_>) -> Result<(), StorageError> {
        self.transaction.commit().await?;

        if let History::From(date) = history {
            // Snapshot updates also use Write, with History::Unchanged. Box the
            // recursive future so its size is finite.
            if let Err(error) = Box::pin(recalculate_snapshots_from_date(
                self.pool,
                date,
                PRODUCT_BASE_CURRENCY,
            ))
            .await
            {
                tracing::warn!(%error, date, "snapshot recalculation failed after ledger change");
            }
        }
        Ok(())
    }
}
