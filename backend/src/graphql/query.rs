use async_graphql::{Context, Object};
use sqlx::SqlitePool;

use crate::{
    AccountId, AssetId, PRODUCT_BASE_CURRENCY, SharedFxRefreshStatus, compact_decimal_output,
    convert_asset_total_cost_basis_in_currency, convert_asset_total_value_in_currency, fmt_amount,
    fmt_opt_amount, get_account, get_account_value_summary, get_asset, get_cash_runway,
    get_portfolio_summary, get_transaction, list_account_balances, list_account_positions,
    list_account_summaries, list_all_cash_movements, list_asset_transactions, list_assets,
    list_cash_movements, list_currencies, list_fx_rate_summary, list_monthly_income,
    list_monthly_spending, list_portfolio_snapshots, list_todos, list_transactions, list_transfers,
    list_transfers_by_account, storage::StorageError,
};

use super::types::*;

pub struct QueryRoot;

pub(crate) fn storage_to_gql(err: StorageError) -> async_graphql::Error {
    match err {
        StorageError::Database(sqlx::Error::RowNotFound) => async_graphql::Error::new("Not found"),
        StorageError::Validation(msg) => async_graphql::Error::new(msg),
        _ => async_graphql::Error::new("Internal server error"),
    }
}

pub(crate) fn not_found_or(
    err: StorageError,
    msg: &'static str,
    fallback: impl Fn(StorageError) -> async_graphql::Error,
) -> async_graphql::Error {
    match err {
        StorageError::Database(sqlx::Error::RowNotFound) => async_graphql::Error::new(msg),
        other => fallback(other),
    }
}

pub(crate) async fn read_fx_refresh_status(
    status: &SharedFxRefreshStatus,
) -> (RefreshAvailability, Option<String>) {
    let status = status.read().await;
    (status.availability.into(), status.last_error.clone())
}

pub(crate) fn to_account_detail(
    account: crate::AccountRecord,
    balances: Vec<crate::AccountBalanceRecord>,
    value_summary: crate::AccountValueSummaryRecord,
) -> AccountDetail {
    AccountDetail {
        id: account.id.as_i64(),
        name: account.name.to_string(),
        account_type: account.account_type.into(),
        base_currency: account.base_currency.as_str().to_string(),
        summary_status: value_summary.summary_status.into(),
        cash_total_amount: fmt_opt_amount(value_summary.cash_total_amount.as_ref()),
        asset_total_amount: fmt_opt_amount(value_summary.asset_total_amount.as_ref()),
        total_amount: fmt_opt_amount(value_summary.total_amount.as_ref()),
        total_currency: value_summary.total_currency.map(|c| c.as_str().to_string()),
        created_at: account.created_at,
        balances: balances.into_iter().map(to_balance).collect(),
    }
}

pub(crate) fn to_balance(balance: crate::AccountBalanceRecord) -> Balance {
    Balance {
        currency: balance.currency.as_str().to_string(),
        amount: fmt_amount(&balance.amount),
        updated_at: balance.updated_at,
    }
}

pub(crate) fn to_asset(
    asset: crate::AssetRecord,
    converted_total_value: Option<crate::Amount>,
    converted_total_value_currency: Option<crate::Currency>,
    converted_total_cost_basis: Option<crate::Amount>,
    converted_total_cost_basis_currency: Option<crate::Currency>,
) -> Asset {
    Asset {
        id: asset.id.as_i64(),
        symbol: asset.symbol.to_string(),
        name: asset.name.to_string(),
        asset_type: asset.asset_type.into(),
        quote_symbol: asset.quote_symbol,
        isin: asset.isin,
        quote_source_symbol: asset.quote_source_symbol,
        quote_source_provider: asset.quote_source_provider,
        quote_source_last_success_at: asset.quote_source_last_success_at,
        current_price: fmt_opt_amount(asset.current_price.as_ref()),
        current_price_currency: asset.current_price_currency.map(|c| c.as_str().to_string()),
        current_price_as_of: asset.current_price_as_of,
        total_quantity: fmt_opt_amount(asset.total_quantity.as_ref()),
        avg_cost_basis: fmt_opt_amount(asset.avg_cost_basis.as_ref()),
        avg_cost_basis_currency: asset
            .avg_cost_basis_currency
            .map(|c| c.as_str().to_string()),
        previous_close: fmt_opt_amount(asset.previous_close.as_ref()),
        previous_close_currency: asset
            .previous_close_currency
            .map(|c| c.as_str().to_string()),
        converted_total_value: fmt_opt_amount(converted_total_value.as_ref()),
        converted_total_value_currency: converted_total_value_currency
            .map(|currency| currency.as_str().to_string()),
        converted_total_cost_basis: fmt_opt_amount(converted_total_cost_basis.as_ref()),
        converted_total_cost_basis_currency: converted_total_cost_basis_currency
            .map(|currency| currency.as_str().to_string()),
        created_at: asset.created_at,
        updated_at: asset.updated_at,
    }
}

async fn to_asset_with_display_total(
    pool: &SqlitePool,
    asset: crate::AssetRecord,
) -> Result<Asset, StorageError> {
    let converted_total_value =
        convert_asset_total_value_in_currency(pool, &asset, PRODUCT_BASE_CURRENCY).await?;
    let converted_total_cost_basis =
        convert_asset_total_cost_basis_in_currency(pool, &asset, PRODUCT_BASE_CURRENCY).await?;

    Ok(to_asset(
        asset,
        converted_total_value,
        converted_total_value.map(|_| PRODUCT_BASE_CURRENCY),
        converted_total_cost_basis,
        converted_total_cost_basis.map(|_| PRODUCT_BASE_CURRENCY),
    ))
}

pub(crate) fn to_cash_movement(record: crate::CashMovementRecord) -> CashMovement {
    CashMovement {
        id: record.id,
        account_id: record.account_id.as_i64(),
        currency: record.currency.as_str().to_string(),
        amount: fmt_amount(&record.amount),
        date: record.date.to_string(),
        notes: record.notes,
        created_at: record.created_at,
    }
}

pub(crate) fn to_transaction(tx: crate::AssetTransactionRecord) -> Transaction {
    Transaction {
        id: tx.id,
        account_id: tx.account_id.as_i64(),
        asset_id: tx.asset_id.as_i64(),
        transaction_type: tx.transaction_type.into(),
        trade_date: tx.trade_date.to_string(),
        quantity: fmt_amount(&tx.quantity),
        unit_price: fmt_amount(&tx.unit_price),
        currency_code: tx.currency_code.as_str().to_string(),
        notes: tx.notes,
        created_at: tx.created_at,
        updated_at: tx.updated_at,
    }
}

pub(crate) fn to_todo(todo: crate::TodoRecord) -> Todo {
    Todo {
        id: todo.id,
        title: todo.title,
        completed: todo.completed,
        created_at: todo.created_at,
        updated_at: todo.updated_at,
    }
}

#[Object]
impl QueryRoot {
    async fn portfolio_history(
        &self,
        ctx: &Context<'_>,
    ) -> async_graphql::Result<Vec<PortfolioSnapshot>> {
        let pool = ctx.data::<SqlitePool>()?;
        let snapshots = list_portfolio_snapshots(pool, PRODUCT_BASE_CURRENCY)
            .await
            .map_err(storage_to_gql)?;
        Ok(snapshots
            .into_iter()
            .map(|s| PortfolioSnapshot {
                total_value: fmt_amount(&s.total_value),
                currency: s.currency.as_str().to_string(),
                recorded_at: s.recorded_at,
            })
            .collect())
    }

    async fn portfolio(&self, ctx: &Context<'_>) -> async_graphql::Result<PortfolioSummary> {
        let pool = ctx.data::<SqlitePool>()?;
        let fx_status = ctx.data::<SharedFxRefreshStatus>()?;
        let summary = get_portfolio_summary(pool, PRODUCT_BASE_CURRENCY)
            .await
            .map_err(storage_to_gql)?;
        let (refresh_status, refresh_error) = read_fx_refresh_status(fx_status).await;
        Ok(to_portfolio_summary(summary, refresh_status, refresh_error))
    }

    async fn accounts(&self, ctx: &Context<'_>) -> async_graphql::Result<Vec<AccountSummary>> {
        let pool = ctx.data::<SqlitePool>()?;
        let accounts = list_account_summaries(pool).await.map_err(storage_to_gql)?;
        Ok(accounts.into_iter().map(to_account_summary).collect())
    }

    async fn account(&self, ctx: &Context<'_>, id: i64) -> async_graphql::Result<AccountDetail> {
        let pool = ctx.data::<SqlitePool>()?;
        let account_id = AccountId::try_from(id).map_err(storage_to_gql)?;
        let account = get_account(pool, account_id)
            .await
            .map_err(|e| not_found_or(e, "Account not found", storage_to_gql))?;
        let balances = list_account_balances(pool, account_id)
            .await
            .map_err(storage_to_gql)?;
        let value_summary = get_account_value_summary(pool, &account)
            .await
            .map_err(storage_to_gql)?;
        Ok(to_account_detail(account, balances, value_summary))
    }

    async fn account_positions(
        &self,
        ctx: &Context<'_>,
        account_id: i64,
    ) -> async_graphql::Result<Vec<AssetPosition>> {
        let pool = ctx.data::<SqlitePool>()?;
        let account_id = AccountId::try_from(account_id).map_err(storage_to_gql)?;
        let positions = list_account_positions(pool, account_id)
            .await
            .map_err(storage_to_gql)?;
        Ok(positions
            .into_iter()
            .map(|p| AssetPosition {
                account_id: p.account_id.as_i64(),
                asset_id: p.asset_id.as_i64(),
                quantity: fmt_amount(&p.quantity),
            })
            .collect())
    }

    async fn assets(&self, ctx: &Context<'_>) -> async_graphql::Result<Vec<Asset>> {
        let pool = ctx.data::<SqlitePool>()?;
        let assets = list_assets(pool).await.map_err(storage_to_gql)?;
        let mut gql_assets = Vec::with_capacity(assets.len());
        for asset in assets {
            gql_assets.push(
                to_asset_with_display_total(pool, asset)
                    .await
                    .map_err(storage_to_gql)?,
            );
        }
        Ok(gql_assets)
    }

    async fn asset(&self, ctx: &Context<'_>, id: i64) -> async_graphql::Result<Asset> {
        let pool = ctx.data::<SqlitePool>()?;
        let asset_id = AssetId::try_from(id).map_err(storage_to_gql)?;
        let asset = get_asset(pool, asset_id)
            .await
            .map_err(|e| not_found_or(e, "Asset not found", storage_to_gql))?;
        to_asset_with_display_total(pool, asset)
            .await
            .map_err(storage_to_gql)
    }

    async fn transactions(
        &self,
        ctx: &Context<'_>,
        account_id: Option<i64>,
    ) -> async_graphql::Result<Vec<Transaction>> {
        let pool = ctx.data::<SqlitePool>()?;
        let transactions = if let Some(id) = account_id {
            let account_id = AccountId::try_from(id).map_err(storage_to_gql)?;
            list_asset_transactions(pool, account_id)
                .await
                .map_err(storage_to_gql)?
        } else {
            list_transactions(pool).await.map_err(storage_to_gql)?
        };
        Ok(transactions.into_iter().map(to_transaction).collect())
    }

    async fn transaction(&self, ctx: &Context<'_>, id: i64) -> async_graphql::Result<Transaction> {
        let pool = ctx.data::<SqlitePool>()?;
        let transaction = get_transaction(pool, id)
            .await
            .map_err(|e| not_found_or(e, "Transaction not found", storage_to_gql))?;
        Ok(to_transaction(transaction))
    }

    async fn cash_movements(
        &self,
        ctx: &Context<'_>,
        account_id: Option<i64>,
    ) -> async_graphql::Result<Vec<CashMovement>> {
        let pool = ctx.data::<SqlitePool>()?;
        let movements = if let Some(id) = account_id {
            let account_id = AccountId::try_from(id).map_err(storage_to_gql)?;
            list_cash_movements(pool, account_id)
                .await
                .map_err(storage_to_gql)?
        } else {
            list_all_cash_movements(pool)
                .await
                .map_err(storage_to_gql)?
        };
        Ok(movements.into_iter().map(to_cash_movement).collect())
    }

    async fn transfers(
        &self,
        ctx: &Context<'_>,
        account_id: Option<i64>,
    ) -> async_graphql::Result<Vec<Transfer>> {
        let pool = ctx.data::<SqlitePool>()?;
        let transfers = if let Some(id) = account_id {
            let account_id = AccountId::try_from(id).map_err(storage_to_gql)?;
            list_transfers_by_account(pool, account_id)
                .await
                .map_err(storage_to_gql)?
        } else {
            list_transfers(pool).await.map_err(storage_to_gql)?
        };
        Ok(transfers
            .into_iter()
            .map(super::mutation::to_transfer)
            .collect())
    }

    async fn todos(&self, ctx: &Context<'_>) -> async_graphql::Result<Vec<Todo>> {
        let pool = ctx.data::<SqlitePool>()?;
        let todos = list_todos(pool).await.map_err(storage_to_gql)?;
        Ok(todos.into_iter().map(to_todo).collect())
    }

    async fn currencies(&self, ctx: &Context<'_>) -> async_graphql::Result<Vec<String>> {
        let pool = ctx.data::<SqlitePool>()?;
        let currencies = list_currencies(pool).await.map_err(storage_to_gql)?;
        Ok(currencies
            .into_iter()
            .map(|c| c.code.as_str().to_string())
            .collect())
    }

    async fn fx_rates(&self, ctx: &Context<'_>) -> async_graphql::Result<FxRateSummary> {
        let pool = ctx.data::<SqlitePool>()?;
        let fx_status = ctx.data::<SharedFxRefreshStatus>()?;
        let summary = list_fx_rate_summary(pool, PRODUCT_BASE_CURRENCY)
            .await
            .map_err(storage_to_gql)?;
        let (refresh_status, refresh_error) = read_fx_refresh_status(fx_status).await;
        Ok(to_fx_rate_summary(summary, refresh_status, refresh_error))
    }

    async fn monthly_spending(
        &self,
        ctx: &Context<'_>,
        limit: Option<i32>,
    ) -> async_graphql::Result<Vec<MonthlySpendingMonth>> {
        let pool = ctx.data::<SqlitePool>()?;
        let limit = match limit {
            Some(n) if n <= 0 => {
                return Err(async_graphql::Error::new("limit must be positive"));
            }
            Some(n) => Some(n as usize),
            None => None,
        };
        let months = list_monthly_spending(pool, limit)
            .await
            .map_err(storage_to_gql)?;
        Ok(months.into_iter().map(to_monthly_spending_month).collect())
    }

    async fn monthly_income(
        &self,
        ctx: &Context<'_>,
        limit: Option<i32>,
    ) -> async_graphql::Result<Vec<MonthlyIncomeMonth>> {
        let pool = ctx.data::<SqlitePool>()?;
        let limit = match limit {
            Some(n) if n <= 0 => {
                return Err(async_graphql::Error::new("limit must be positive"));
            }
            Some(n) => Some(n as usize),
            None => None,
        };
        let months = list_monthly_income(pool, limit)
            .await
            .map_err(storage_to_gql)?;
        Ok(months.into_iter().map(to_monthly_income_month).collect())
    }

    async fn cash_runway(&self, ctx: &Context<'_>) -> async_graphql::Result<CashRunway> {
        let pool = ctx.data::<SqlitePool>()?;
        let runway = get_cash_runway(pool, PRODUCT_BASE_CURRENCY)
            .await
            .map_err(storage_to_gql)?;
        Ok(to_cash_runway(runway))
    }
}

fn to_cash_runway_figure(figure: crate::CashRunwayFigure) -> CashRunwayFigure {
    CashRunwayFigure {
        average_monthly_spending: fmt_amount(&figure.average_monthly_spending),
        runway_months: figure.runway_months,
        runway_years: figure.runway_years,
        runway_remaining_months: figure.runway_remaining_months,
        exact_months: fmt_amount(&figure.exact_months),
    }
}

fn to_cash_runway(runway: crate::CashRunwayRecord) -> CashRunway {
    CashRunway {
        status: runway.status.into(),
        display_currency: runway.display_currency.as_str().to_string(),
        cash_amount: fmt_opt_amount(runway.cash_amount.as_ref()),
        months_used: runway
            .months_used
            .into_iter()
            .map(|m| m.to_string())
            .collect(),
        is_stale: runway.is_stale,
        all_spending: runway.all_spending.map(to_cash_runway_figure),
        without_exceptional: runway.without_exceptional.map(to_cash_runway_figure),
    }
}

fn to_monthly_spending_month(month: crate::MonthlySpendingMonthRecord) -> MonthlySpendingMonth {
    MonthlySpendingMonth {
        month: month.month.to_string(),
        currency: month.currency.as_str().to_string(),
        is_complete: month.is_complete,
        total: fmt_amount(&month.total),
        updated_at: month.updated_at,
        categories: month
            .categories
            .into_iter()
            .map(|c| MonthlySpendingCategory {
                category: c.category,
                amount: fmt_amount(&c.amount),
                is_exceptional: c.is_exceptional,
            })
            .collect(),
    }
}

fn to_monthly_income_month(month: crate::MonthlyIncomeMonthRecord) -> MonthlyIncomeMonth {
    MonthlyIncomeMonth {
        month: month.month.to_string(),
        currency: month.currency.as_str().to_string(),
        is_complete: month.is_complete,
        total: fmt_amount(&month.total),
        updated_at: month.updated_at,
        sources: month
            .sources
            .into_iter()
            .map(|s| MonthlyIncomeSource {
                source: s.source,
                amount: fmt_amount(&s.amount),
                is_occasional: s.is_occasional,
            })
            .collect(),
    }
}

fn to_account_summary(account: crate::AccountSummaryRecord) -> AccountSummary {
    AccountSummary {
        id: account.id.as_i64(),
        name: account.name.to_string(),
        account_type: account.account_type.into(),
        base_currency: account.base_currency.as_str().to_string(),
        summary_status: account.summary_status.into(),
        cash_total_amount: fmt_opt_amount(account.cash_total_amount.as_ref()),
        asset_total_amount: fmt_opt_amount(account.asset_total_amount.as_ref()),
        total_amount: fmt_opt_amount(account.total_amount.as_ref()),
        total_currency: account.total_currency.map(|c| c.as_str().to_string()),
    }
}

fn to_fx_rate_summary(
    summary: crate::FxRateSummaryRecord,
    refresh_status: RefreshAvailability,
    refresh_error: Option<String>,
) -> FxRateSummary {
    FxRateSummary {
        target_currency: summary.target_currency.as_str().to_string(),
        rates: summary
            .rates
            .into_iter()
            .map(|r| FxRateSummaryItem {
                currency: r.from_currency.as_str().to_string(),
                rate: compact_decimal_output(&r.rate.to_string()),
            })
            .collect(),
        last_updated: summary.last_updated,
        refresh_status,
        refresh_error,
    }
}

fn to_portfolio_summary(
    summary: crate::PortfolioSummaryRecord,
    refresh_status: RefreshAvailability,
    refresh_error: Option<String>,
) -> PortfolioSummary {
    PortfolioSummary {
        display_currency: summary.display_currency.as_str().to_string(),
        total_value_status: summary.total_value_status.into(),
        total_value_amount: fmt_opt_amount(summary.total_value_amount.as_ref()),
        gain_24h_amount: fmt_opt_amount(summary.gain_24h_amount.as_ref()),
        total_gain_amount: fmt_opt_amount(summary.total_gain_amount.as_ref()),
        account_totals: summary
            .account_totals
            .into_iter()
            .map(|a| PortfolioAccountTotal {
                id: a.id.as_i64(),
                name: a.name.to_string(),
                account_type: a.account_type.into(),
                summary_status: a.summary_status.into(),
                cash_total_amount: fmt_opt_amount(a.cash_total_amount.as_ref()),
                asset_total_amount: fmt_opt_amount(a.asset_total_amount.as_ref()),
                total_amount: fmt_opt_amount(a.total_amount.as_ref()),
                total_currency: a.total_currency.as_str().to_string(),
            })
            .collect(),
        cash_by_currency: summary
            .cash_by_currency
            .into_iter()
            .map(|c| PortfolioCashByCurrency {
                currency: c.currency.as_str().to_string(),
                amount: fmt_amount(&c.amount),
                converted_amount: fmt_opt_amount(c.converted_amount.as_ref()),
            })
            .collect(),
        fx_last_updated: summary.fx_last_updated,
        fx_refresh_status: refresh_status,
        fx_refresh_error: refresh_error,
        allocation_totals: summary
            .allocation_totals
            .into_iter()
            .map(|s| PortfolioAllocationSlice {
                label: s.label,
                amount: fmt_amount(&s.amount),
            })
            .collect(),
        allocation_is_partial: summary.allocation_is_partial,
        holdings: summary
            .holdings
            .into_iter()
            .map(|h| PortfolioHolding {
                asset_id: h.asset_id.map(|id| id.as_i64()),
                symbol: h.symbol,
                name: h.name,
                value: fmt_amount(&h.value),
                gain_24h_amount: fmt_opt_amount(h.gain_24h_amount.as_ref()),
            })
            .collect(),
        holdings_is_partial: summary.holdings_is_partial,
    }
}
