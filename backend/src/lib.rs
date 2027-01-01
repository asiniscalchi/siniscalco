mod asset_price_refresh;
mod config;
mod db;
mod format;
mod fx_refresh;
mod graphql;
mod logging;
pub mod mcp_server;
mod portfolio_snapshot_job;
mod request_guard;
pub mod storage;

// ── Configuration & startup ──────────────────────────────────────────────────

pub use config::Config;
pub use db::{connect_db, connect_db_file, init_db};
pub use logging::{default_log_filter, init_tracing};

// ── HTTP / GraphQL ───────────────────────────────────────────────────────────

pub use graphql::{AppState, build_router, build_router_with_state, schema_sdl};

// ── Formatting helpers ───────────────────────────────────────────────────────

pub use format::{
    compact_decimal_output, fmt_amount, fmt_opt_amount, format_decimal_amount,
    normalize_amount_output,
};

// ── FX refresh ───────────────────────────────────────────────────────────────

pub use fx_refresh::{
    FxRefreshAvailability, FxRefreshConfig, FxRefreshStatus, PRODUCT_BASE_CURRENCY,
    SharedFxRefreshStatus, fetch_frankfurter_rates, new_shared_fx_refresh_status, refresh_fx_rates,
    spawn_fx_refresh_task,
};

// ── Asset price refresh ──────────────────────────────────────────────────────

pub use asset_price_refresh::{
    AssetPriceRefreshConfig, fetch_alpha_vantage_quote, fetch_coingecko_quote, fetch_eodhd_quote,
    fetch_finnhub_quote, fetch_fmp_quote, fetch_marketstack_quote, fetch_openfigi_tickers,
    fetch_polygon_quote, fetch_tiingo_quote, fetch_twelve_data_quote, refresh_asset_prices,
    refresh_single_asset_price, spawn_asset_price_refresh_task,
};

// ── Portfolio snapshots ──────────────────────────────────────────────────────

pub use portfolio_snapshot_job::spawn_portfolio_snapshot_task;

// ── Storage: domain types ────────────────────────────────────────────────────

pub use storage::{
    AccountId, AccountName, AccountSummaryStatus, AccountType, Amount, AssetId, AssetName,
    AssetPosition, AssetQuantity, AssetSymbol, AssetTransactionType, AssetType, AssetUnitPrice,
    Currency, FxRate, SpendingMonth, TradeDate, TransferId,
};

// ── Storage: records ─────────────────────────────────────────────────────────

pub use storage::{
    AccountBalanceRecord, AccountRecord, AccountSummaryRecord, AccountValueSummaryRecord,
    AssetPositionRecord, AssetRecord, AssetTransactionRecord, CashMovementRecord, CashRunwayFigure,
    CashRunwayRecord, CashRunwayStatus, CurrencyRecord, FxRateDetailRecord, FxRateRecord,
    FxRateSummaryItemRecord, FxRateSummaryRecord, MonthlyIncomeMonthRecord,
    MonthlyIncomeSourceRecord, MonthlySpendingCategoryRecord, MonthlySpendingMonthRecord,
    PortfolioAccountTotalRecord, PortfolioAllocationSliceRecord, PortfolioCashByCurrencyRecord,
    PortfolioHoldingRecord, PortfolioSnapshotRecord, PortfolioSummaryRecord, TodoRecord,
    TransferRecord,
};

// ── Storage: input types ─────────────────────────────────────────────────────

pub use storage::{
    CreateAccountInput, CreateAssetInput, CreateAssetTransactionInput, CreateCashMovementInput,
    CreateTodoInput, CreateTransferInput, MonthlyIncomeSourceInput, MonthlySpendingCategoryInput,
    SetMonthlyIncomeInput, SetMonthlySpendingInput, UpsertAssetPriceInput,
    UpsertAssetQuoteSourceInput, UpsertFxRateInput, UpsertOutcome,
};

// ── Storage: operations ──────────────────────────────────────────────────────

pub use storage::{
    compute_portfolio_value_at, convert_asset_total_cost_basis_in_currency,
    convert_asset_total_value_in_currency, create_account, create_asset, create_asset_transaction,
    create_cash_movement, create_todo, create_transfer, current_utc_timestamp, delete_account,
    delete_asset, delete_asset_transaction, delete_todo, delete_transfer, format_runway_duration,
    get_account, get_account_value_summary, get_asset, get_cash_runway, get_cash_runway_as_of,
    get_latest_fx_rate, get_portfolio_summary, get_transaction,
    insert_portfolio_snapshot_if_missing, list_account_balances, list_account_positions,
    list_account_summaries, list_accounts, list_all_cash_movements, list_asset_transactions,
    list_assets, list_cash_movements, list_currencies, list_fx_rate_summary, list_fx_rates,
    list_monthly_income, list_monthly_spending, list_portfolio_snapshots, list_todos,
    list_transactions, list_transfers, list_transfers_by_account, replace_fx_rates,
    set_monthly_income, set_monthly_spending, update_account, update_asset,
    update_asset_transaction, update_todo_completed, upsert_asset_price, upsert_asset_quote_source,
    upsert_fx_rate,
};

pub fn new_http_client() -> reqwest::Client {
    use std::time::Duration;

    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .build()
        .expect("failed to build provider HTTP client")
}

#[cfg(test)]
mod http_tests {
    use std::time::Duration;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        time,
    };

    // Skip the wait only once the peer has received the request or TLS handshake.
    pub async fn stalled_peer(seconds: u64, partial_body: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            drop(listener);
            socket.read_exact(&mut [0; 1]).await.unwrap();
            if partial_body {
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{")
                    .await
                    .unwrap();
                time::sleep(Duration::from_millis(20)).await;
            }
            time::pause();
            time::advance(Duration::from_secs(seconds)).await;
            time::resume();
            time::sleep(Duration::from_secs(1)).await;
        });
        address.to_string()
    }

    #[tokio::test]
    async fn connect_timeout_bounds_tls_handshake() {
        let address = stalled_peer(6, false).await;
        let error = crate::new_http_client()
            .get(format!("https://{address}"))
            .send()
            .await
            .unwrap_err();
        assert!(error.is_timeout() && error.is_connect(), "{error:?}");
    }

    #[tokio::test]
    async fn request_timeout_covers_stalled_body() {
        let address = stalled_peer(16, true).await;
        let response = crate::new_http_client()
            .get(format!("http://{address}"))
            .send()
            .await
            .unwrap();
        let error = response.bytes().await.unwrap_err();
        assert!(error.is_timeout(), "{error:?}");
    }
}
