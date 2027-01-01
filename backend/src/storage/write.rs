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
        // In sqlx 0.8.6, `begin_with` runs the custom `BEGIN` and then awaits
        // `lock_handle()` before constructing `Transaction`; cancelling there
        // returns the connection to the pool still holding the write lock.
        // Spawning lets `begin_with` finish and drop (rolling back) the
        // `Transaction` even if the caller is cancelled.
        let pool_owned = pool.clone();
        let transaction =
            tokio::spawn(async move { pool_owned.begin_with("BEGIN IMMEDIATE").await })
                .await
                .map_err(|error| {
                    sqlx::Error::Protocol(format!("write begin task failed: {error}"))
                })??;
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

#[cfg(test)]
mod tests {
    use std::{
        future::Future,
        sync::Arc,
        task::{Context, Poll, Wake, Waker},
        time::Duration,
    };

    use sqlx::SqlitePool;

    use super::{History, Write};

    const POOL_CONNECTIONS: usize = 5;

    struct NotifyWaker(tokio::sync::Notify);

    impl Wake for NotifyWaker {
        fn wake(self: Arc<Self>) {
            self.0.notify_one();
        }

        fn wake_by_ref(self: &Arc<Self>) {
            self.0.notify_one();
        }
    }

    async fn poll_and_cancel(
        pool: &SqlitePool,
        pending_polls_before_drop: usize,
        wait_for_wake_before_drop: bool,
    ) -> bool {
        let waker_state = Arc::new(NotifyWaker(tokio::sync::Notify::new()));
        let waker = Waker::from(Arc::clone(&waker_state));
        let mut cx = Context::from_waker(&waker);
        let mut future = Box::pin(Write::begin(pool));

        for poll_index in 1..=pending_polls_before_drop {
            match future.as_mut().poll(&mut cx) {
                Poll::Ready(result) => {
                    let tx = result.expect("Write::begin should succeed when not cancelled");
                    drop(tx);
                    return true;
                }
                Poll::Pending => {
                    if poll_index < pending_polls_before_drop || wait_for_wake_before_drop {
                        tokio::time::timeout(Duration::from_secs(1), waker_state.0.notified())
                            .await
                            .expect("Write::begin waker should fire promptly");
                    }
                }
            }
        }

        drop(future);
        false
    }

    async fn assert_all_connections_can_write(
        pool: &SqlitePool,
        other_pool: &SqlitePool,
        context: &str,
    ) {
        let mut other_tx = tokio::time::timeout(Duration::from_secs(1), Write::begin(other_pool))
            .await
            .unwrap_or_else(|_| panic!("other connection waited for busy timeout ({context})"))
            .unwrap_or_else(|error| {
                panic!("other connection Write::begin failed ({context}): {error}")
            });
        sqlx::query("UPDATE fx_rates SET rate = rate")
            .execute(other_tx.connection())
            .await
            .expect("other connection write statement should succeed");
        other_tx
            .commit(History::Unchanged)
            .await
            .expect("other connection commit should succeed");

        // Hold all pooled connections and release one at a time so Write::begin
        // must exercise every single connection in the pool.
        let mut held = Vec::with_capacity(POOL_CONNECTIONS);
        for _ in 0..POOL_CONNECTIONS {
            held.push(
                tokio::time::timeout(Duration::from_secs(1), pool.acquire())
                    .await
                    .unwrap_or_else(|_| panic!("pool acquire timed out ({context})"))
                    .unwrap_or_else(|error| panic!("pool acquire failed ({context}): {error}")),
            );
        }

        let mut checked = Vec::with_capacity(POOL_CONNECTIONS);
        for index in 0..POOL_CONNECTIONS {
            let conn = held.pop().expect("held connection should exist");
            drop(conn);

            let mut tx = tokio::time::timeout(Duration::from_secs(1), Write::begin(pool))
                .await
                .unwrap_or_else(|_| {
                    panic!("pooled connection {index} waited for busy timeout ({context})")
                })
                .unwrap_or_else(|error| {
                    panic!("pooled connection {index} Write::begin failed ({context}): {error}")
                });
            sqlx::query("UPDATE fx_rates SET rate = rate")
                .execute(tx.connection())
                .await
                .expect("pooled connection write statement should succeed");
            tx.commit(History::Unchanged)
                .await
                .expect("pooled connection commit should succeed");

            checked.push(
                tokio::time::timeout(Duration::from_secs(1), pool.acquire())
                    .await
                    .unwrap_or_else(|_| panic!("re-acquire timed out ({context})"))
                    .unwrap_or_else(|error| panic!("re-acquire failed ({context}): {error}")),
            );
        }
        drop(checked);
    }

    #[tokio::test]
    async fn cancelling_write_begin_at_each_suspension_point_never_leaks_the_write_lock() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");
        let pool = crate::db::connect_db_file(&db_path).await.unwrap();
        let other_pool = crate::db::connect_db_file(&db_path).await.unwrap();

        // Warm all connections in the pool so multiple connections exist on the file DB.
        let mut warmed = Vec::with_capacity(POOL_CONNECTIONS);
        for _ in 0..POOL_CONNECTIONS {
            warmed.push(pool.acquire().await.unwrap());
        }
        assert_eq!(pool.size(), POOL_CONNECTIONS as u32);
        drop(warmed);

        for wait_for_wake in [false, true] {
            let mut cancelled_points = 0usize;
            let mut reached_ready = false;

            for pending_polls in 1..=20 {
                let completed = poll_and_cancel(&pool, pending_polls, wait_for_wake).await;
                let context = format!(
                    "cancel after {pending_polls} pending poll(s), wait_for_wake={wait_for_wake}"
                );
                assert_all_connections_can_write(&pool, &other_pool, &context).await;

                if completed {
                    reached_ready = true;
                    break;
                }
                cancelled_points += 1;
            }

            assert!(
                cancelled_points > 0,
                "Write::begin should suspend at least once (wait_for_wake={wait_for_wake})"
            );
            assert!(
                reached_ready,
                "Write::begin should complete within 20 polls (wait_for_wake={wait_for_wake})"
            );
        }
    }

    #[tokio::test]
    async fn dropping_write_after_changing_a_row_rolls_back_and_releases_the_lock() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");
        let pool = crate::db::connect_db_file(&db_path).await.unwrap();
        let other_pool = crate::db::connect_db_file(&db_path).await.unwrap();

        let mut warmed = Vec::with_capacity(POOL_CONNECTIONS);
        for _ in 0..POOL_CONNECTIONS {
            warmed.push(pool.acquire().await.unwrap());
        }
        assert_eq!(pool.size(), POOL_CONNECTIONS as u32);
        drop(warmed);

        let mut seed_tx = Write::begin(&pool).await.unwrap();
        let account_id = sqlx::query(
            "INSERT INTO accounts (name, account_type, base_currency) VALUES (?, ?, ?)",
        )
        .bind("Original")
        .bind("broker")
        .bind("EUR")
        .execute(seed_tx.connection())
        .await
        .unwrap()
        .last_insert_rowid();
        seed_tx.commit(History::Unchanged).await.unwrap();

        let mut dropped_tx = Write::begin(&pool).await.unwrap();
        let changed = sqlx::query("UPDATE accounts SET name = ? WHERE id = ?")
            .bind("Uncommitted")
            .bind(account_id)
            .execute(dropped_tx.connection())
            .await
            .unwrap()
            .rows_affected();
        assert_eq!(changed, 1);
        drop(dropped_tx);

        // Another connection on the file database must see the rolled-back row
        // and acquire the write lock immediately without waiting for busy_timeout.
        let mut other_tx = tokio::time::timeout(Duration::from_secs(1), Write::begin(&other_pool))
            .await
            .expect("other connection should not wait for busy timeout after Write drop")
            .expect("other connection Write::begin should succeed after Write drop");
        let name_after_rollback: String =
            sqlx::query_scalar("SELECT name FROM accounts WHERE id = ?")
                .bind(account_id)
                .fetch_one(other_tx.connection())
                .await
                .unwrap();
        assert_eq!(name_after_rollback, "Original");

        sqlx::query("UPDATE accounts SET name = ? WHERE id = ?")
            .bind("UpdatedByOther")
            .bind(account_id)
            .execute(other_tx.connection())
            .await
            .unwrap();
        other_tx.commit(History::Unchanged).await.unwrap();

        let final_name: String = sqlx::query_scalar("SELECT name FROM accounts WHERE id = ?")
            .bind(account_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(final_name, "UpdatedByOther");

        assert_all_connections_can_write(&pool, &other_pool, "after dropping modified Write").await;
    }
}
