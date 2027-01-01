mod account_id;
mod account_name;
mod account_summary_status;
mod account_type;
mod accounts;
mod amount;
mod asset_id;
mod asset_name;
mod asset_position;
mod asset_prices;
mod asset_quantity;
mod asset_quote_sources;
mod asset_symbol;
mod asset_transaction_type;
mod asset_transactions;
mod asset_type;
mod asset_unit_price;
mod assets;
mod balances;
mod cash_runway;
mod cost_basis;
mod currency;
mod fx;
mod fx_rate;
#[cfg(test)]
mod history_dedupe_tests;
#[cfg(test)]
mod integration_tests;
mod monthly_income;
mod monthly_spending;
mod portfolio;
mod portfolio_account_summaries;
mod portfolio_allocation;
mod portfolio_holdings;
mod portfolio_snapshots;
mod records;
mod spending_month;
mod storage_error;
mod todos;
mod trade_date;
mod transaction_cash;
mod transfer_id;
mod transfers;
mod write;

pub use account_id::AccountId;
pub use account_name::AccountName;
pub use account_summary_status::AccountSummaryStatus;
pub use account_type::AccountType;
pub use accounts::{create_account, delete_account, get_account, list_accounts, update_account};
pub use amount::Amount;
pub use asset_id::AssetId;
pub use asset_name::AssetName;
pub use asset_position::AssetPosition;
pub use asset_prices::upsert_asset_price;
pub use asset_quantity::AssetQuantity;
pub use asset_quote_sources::upsert_asset_quote_source;
pub use asset_symbol::AssetSymbol;
pub use asset_transaction_type::AssetTransactionType;
pub use asset_transactions::{
    create_asset_transaction, delete_asset_transaction, get_transaction, list_account_positions,
    list_asset_transactions, list_transactions, update_asset_transaction,
};
pub use asset_type::AssetType;
pub use asset_unit_price::AssetUnitPrice;
pub use assets::{create_asset, delete_asset, get_asset, list_assets, update_asset};
pub use balances::{
    create_cash_movement, list_account_balances, list_all_cash_movements, list_cash_movements,
};
pub use cash_runway::{
    CashRunwayFigure, CashRunwayRecord, CashRunwayStatus, format_runway_duration, get_cash_runway,
    get_cash_runway_as_of,
};
pub use currency::Currency;
pub use fx::{
    get_latest_fx_rate, list_currencies, list_fx_rate_summary, list_fx_rates, replace_fx_rates,
    upsert_fx_rate,
};
pub use fx_rate::FxRate;
pub use monthly_income::{list_monthly_income, set_monthly_income};
pub use monthly_spending::{list_monthly_spending, set_monthly_spending};
pub use portfolio::{
    compute_portfolio_value_at, convert_asset_total_cost_basis_in_currency,
    convert_asset_total_value_in_currency, get_portfolio_summary,
};
pub use portfolio_account_summaries::{get_account_value_summary, list_account_summaries};
pub use portfolio_snapshots::{
    insert_portfolio_snapshot_if_missing, list_portfolio_snapshots, recalculate_snapshots_from_date,
};
pub use records::{
    AccountBalanceRecord, AccountRecord, AccountSummaryRecord, AccountValueSummaryRecord,
    AssetPositionRecord, AssetRecord, AssetTransactionRecord, CashMovementRecord,
    CreateAccountInput, CreateAssetInput, CreateAssetTransactionInput, CreateCashMovementInput,
    CreateTodoInput, CreateTransferInput, CurrencyRecord, FxRateDetailRecord, FxRateRecord,
    FxRateSummaryItemRecord, FxRateSummaryRecord, MonthlyIncomeMonthRecord,
    MonthlyIncomeSourceInput, MonthlyIncomeSourceRecord, MonthlySpendingCategoryInput,
    MonthlySpendingCategoryRecord, MonthlySpendingMonthRecord, PortfolioAccountTotalRecord,
    PortfolioAllocationSliceRecord, PortfolioCashByCurrencyRecord, PortfolioHoldingRecord,
    PortfolioSnapshotRecord, PortfolioSummaryRecord, SetMonthlyIncomeInput,
    SetMonthlySpendingInput, TodoRecord, TransferRecord, UpsertAssetPriceInput,
    UpsertAssetQuoteSourceInput, UpsertFxRateInput, UpsertOutcome, current_utc_timestamp,
};
pub use spending_month::SpendingMonth;
pub use storage_error::StorageError;
pub use todos::{create_todo, delete_todo, list_todos, update_todo_completed};
pub use trade_date::TradeDate;
pub use transfer_id::TransferId;
pub use transfers::{create_transfer, delete_transfer, list_transfers, list_transfers_by_account};

pub async fn list_portfolio_allocation(
    pool: &sqlx::SqlitePool,
    display_currency: Currency,
) -> Result<(Vec<records::PortfolioAllocationSliceRecord>, bool), StorageError> {
    let accounts = accounts::list_accounts(pool).await?;
    let all_assets = assets::list_assets(pool).await?;
    let assets_by_id: std::collections::BTreeMap<AssetId, records::AssetRecord> =
        all_assets.into_iter().map(|a| (a.id, a)).collect();
    portfolio_allocation::compute_allocation_totals(
        pool,
        &accounts,
        &assets_by_id,
        display_currency,
    )
    .await
}
