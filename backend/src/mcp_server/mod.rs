mod resources;

use rmcp::{
    ErrorData as McpError, RoleServer, ServerHandler,
    handler::server::{
        prompt::PromptContext,
        router::{prompt::PromptRouter, tool::ToolRouter},
        wrapper::Parameters,
    },
    model::{
        CallToolResult, Content, GetPromptRequestParams, GetPromptResult, Implementation,
        InitializeResult, ListPromptsResult, ListResourceTemplatesResult, ListResourcesResult,
        PaginatedRequestParams, PromptMessage, PromptMessageRole, ReadResourceRequestParams,
        ReadResourceResult, ServerCapabilities, ServerInfo,
    },
    prompt, prompt_router,
    service::RequestContext,
    tool, tool_handler, tool_router,
};
use schemars::JsonSchema;
use serde::Deserialize;
use sqlx::SqlitePool;

use crate::{
    AccountId, AccountName, AccountType, Amount, AssetId, AssetName, AssetQuantity, AssetSymbol,
    AssetTransactionType, AssetType, AssetUnitPrice, CashRunwayStatus, Currency,
    PRODUCT_BASE_CURRENCY, SpendingMonth, TradeDate, fmt_amount, fmt_opt_amount,
    format_runway_duration,
    storage::{
        CreateAccountInput, CreateAssetInput, CreateAssetTransactionInput, CreateCashMovementInput,
        CreateTransferInput, MonthlyIncomeSourceInput, MonthlySpendingCategoryInput,
        SetMonthlyIncomeInput, SetMonthlySpendingInput, StorageError, TransferId, create_account,
        create_asset, create_asset_transaction, create_cash_movement, create_transfer,
        delete_account, delete_asset, delete_asset_transaction, delete_transfer, get_cash_runway,
        list_account_summaries, list_assets, list_monthly_income, list_monthly_spending,
        list_transactions, set_monthly_income, set_monthly_spending, update_asset_transaction,
    },
};

pub use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};

// ── Tool argument types ───────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(Debug, Deserialize, JsonSchema)]
pub struct NoArgs {}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LimitArgs {
    /// Maximum number of rows to return (default 50, max 200).
    limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateAccountArgs {
    /// Unique account name.
    pub name: String,
    /// Account type: bank, broker, or crypto.
    pub account_type: String,
    /// Base currency code, e.g. EUR or USD.
    pub base_currency: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateAssetArgs {
    /// Ticker symbol, e.g. VWCE. Uppercased automatically.
    pub symbol: String,
    /// Human-readable asset name.
    pub name: String,
    /// Asset class: STOCK, ETF, BOND, CRYPTO, CASH_EQUIVALENT, or OTHER.
    pub asset_type: String,
    /// Optional quote currency (defaults to the asset symbol for quotes).
    pub quote_symbol: Option<String>,
    /// Optional ISIN.
    pub isin: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateTransactionArgs {
    /// Account ID as returned by list_accounts.
    pub account_id: i64,
    /// Asset ID as returned by list_assets.
    pub asset_id: i64,
    /// Transaction type: BUY, SELL, or OPENING (initial position, empty account only).
    pub transaction_type: String,
    /// Trade date in YYYY-MM-DD format.
    pub trade_date: String,
    /// Quantity as a decimal string, e.g. "12.5".
    pub quantity: String,
    /// Unit price as a decimal string, e.g. "128.43".
    pub unit_price: String,
    /// Currency code of the unit price, e.g. EUR.
    pub currency_code: String,
    /// Optional free-text note.
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct UpdateTransactionArgs {
    /// Transaction ID as returned by list_transactions.
    pub transaction_id: i64,
    /// Account ID as returned by list_accounts.
    pub account_id: i64,
    /// Asset ID as returned by list_assets.
    pub asset_id: i64,
    /// Transaction type: BUY, SELL, or OPENING.
    pub transaction_type: String,
    /// Trade date in YYYY-MM-DD format.
    pub trade_date: String,
    /// Quantity as a decimal string, e.g. "12.5".
    pub quantity: String,
    /// Unit price as a decimal string, e.g. "128.43".
    pub unit_price: String,
    /// Currency code of the unit price, e.g. EUR.
    pub currency_code: String,
    /// Optional free-text note.
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct DeleteByIdArgs {
    /// ID of the record to delete.
    pub id: i64,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateTransferArgs {
    /// Source account ID.
    pub from_account_id: i64,
    /// Destination account ID.
    pub to_account_id: i64,
    /// Currency debited from the source account, e.g. EUR.
    pub from_currency: String,
    /// Amount debited as a decimal string, e.g. "1000.00".
    pub from_amount: String,
    /// Currency credited to the destination account, e.g. USD.
    pub to_currency: String,
    /// Amount credited as a decimal string, e.g. "1080.50".
    pub to_amount: String,
    /// Transfer date in YYYY-MM-DD format.
    pub transfer_date: String,
    /// Optional free-text note.
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateCashMovementArgs {
    /// Account ID as returned by list_accounts.
    pub account_id: i64,
    /// Currency code, e.g. EUR.
    pub currency: String,
    /// Amount as a decimal string. Negative for withdrawals, positive for deposits.
    pub amount: String,
    /// Movement date in YYYY-MM-DD format.
    pub date: String,
    /// Optional free-text note.
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct MonthlySpendingCategoryArg {
    /// Free-text macro category name, e.g. "Housing" or "Groceries".
    pub category: String,
    /// Exact decimal amount string, e.g. "450.25" (negative allowed for net refunds).
    pub amount: String,
    /// Optional flag marking this category as exceptional (e.g. taxes or travel).
    /// Omit or set false for ordinary spending.
    #[serde(default)]
    pub is_exceptional: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SetMonthlySpendingArgs {
    /// Calendar month in YYYY-MM format, e.g. "2026-03".
    pub month: String,
    /// Currency code, e.g. EUR, USD, GBP, or CHF.
    pub currency: String,
    /// Whether the data cover the whole month (false marks the month as partial).
    pub is_complete: bool,
    /// Non-empty list of macro category totals for the month.
    pub categories: Vec<MonthlySpendingCategoryArg>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ListMonthlySpendingArgs {
    /// Optional maximum number of recent months to return (max 200; omit for all).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct MonthlyIncomeSourceArg {
    /// Free-text income source name, e.g. "Unemployment benefit", "Dividends", or "Family".
    pub source: String,
    /// Exact decimal amount string, e.g. "1200.50".
    pub amount: String,
    /// Optional flag marking this source as occasional (e.g. a one-off gift).
    /// Omit or set false for regular income.
    #[serde(default)]
    pub is_occasional: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SetMonthlyIncomeArgs {
    /// Calendar month in YYYY-MM format, e.g. "2026-03".
    pub month: String,
    /// Currency code, e.g. EUR, USD, GBP, or CHF.
    pub currency: String,
    /// Whether the data cover the whole month (false marks the month as partial).
    pub is_complete: bool,
    /// List of income source totals for the month (may be empty for a month with no income).
    pub sources: Vec<MonthlyIncomeSourceArg>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ListMonthlyIncomeArgs {
    /// Optional maximum number of recent months to return (max 200; omit for all).
    pub limit: Option<u32>,
}

// ── Prompt argument types ─────────────────────────────────────────────────────

#[derive(Debug, Deserialize, JsonSchema)]
pub struct AccountReviewArgs {
    /// Numeric account ID as returned by list_accounts.
    pub account_id: i64,
}

// ── Server ────────────────────────────────────────────────────────────────────

#[derive(Clone)]
pub struct PortfolioServer {
    pool: SqlitePool,
    #[allow(dead_code)]
    tool_router: ToolRouter<PortfolioServer>,
    #[allow(dead_code)]
    prompt_router: PromptRouter<PortfolioServer>,
}

#[tool_router]
impl PortfolioServer {
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            pool,
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    #[tool(
        description = "List all tracked assets with symbol, name, current price, quantity, and total value in EUR."
    )]
    async fn list_assets(&self) -> CallToolResult {
        match list_assets(&self.pool).await {
            Ok(assets) => {
                if assets.is_empty() {
                    return CallToolResult::success(vec![Content::text("No assets found.")]);
                }

                let mut lines = vec![format!("Assets ({} total):", assets.len())];
                for asset in &assets {
                    let price = fmt_opt_amount(asset.current_price.as_ref())
                        .map(|p| {
                            let ccy = asset
                                .current_price_currency
                                .as_ref()
                                .map(|c| c.as_str().to_string())
                                .unwrap_or_default();
                            format!("{p} {ccy}")
                        })
                        .unwrap_or_else(|| "price n/a".to_string());
                    let qty = fmt_opt_amount(asset.total_quantity.as_ref())
                        .unwrap_or_else(|| "qty n/a".to_string());
                    lines.push(format!(
                        "  [{}] {} ({}) qty={qty} price={price}",
                        asset.id.as_i64(),
                        asset.name,
                        asset.symbol,
                    ));
                }

                CallToolResult::success(vec![Content::text(lines.join("\n"))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "List all investment accounts with their type, base currency, cash total, and asset total."
    )]
    async fn list_accounts(&self) -> CallToolResult {
        match list_account_summaries(&self.pool).await {
            Ok(accounts) => {
                if accounts.is_empty() {
                    return CallToolResult::success(vec![Content::text("No accounts found.")]);
                }

                let mut lines = vec![format!("Accounts ({} total):", accounts.len())];
                for acc in &accounts {
                    let cash = fmt_opt_amount(acc.cash_total_amount.as_ref())
                        .unwrap_or_else(|| "n/a".to_string());
                    let assets_total = fmt_opt_amount(acc.asset_total_amount.as_ref())
                        .unwrap_or_else(|| "n/a".to_string());
                    let total = fmt_opt_amount(acc.total_amount.as_ref())
                        .unwrap_or_else(|| "n/a".to_string());
                    let ccy = acc
                        .total_currency
                        .as_ref()
                        .map(|c| c.as_str().to_string())
                        .unwrap_or_default();
                    lines.push(format!(
                        "  [{}] {} ({:?}, base={}) cash={cash} assets={assets_total} total={total} {ccy}",
                        acc.id.as_i64(),
                        acc.name,
                        acc.account_type,
                        acc.base_currency.as_str(),
                    ));
                }

                CallToolResult::success(vec![Content::text(lines.join("\n"))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "List recent asset transactions (buys, sells, dividends) across all accounts, newest first. Accepts an optional limit (default 50, max 200)."
    )]
    async fn list_transactions(&self, Parameters(args): Parameters<LimitArgs>) -> CallToolResult {
        let limit = args.limit.unwrap_or(50).min(200) as usize;

        match list_transactions(&self.pool).await {
            Ok(transactions) => {
                if transactions.is_empty() {
                    return CallToolResult::success(vec![Content::text("No transactions found.")]);
                }

                let shown = transactions.iter().take(limit);
                let mut lines = vec![format!(
                    "Transactions (showing up to {limit} of {}):",
                    transactions.len()
                )];
                for t in shown {
                    lines.push(format!(
                        "  [{}] {} {} qty={} price={} {} (account={} asset={})",
                        t.id,
                        t.trade_date.as_str(),
                        t.transaction_type.as_str(),
                        fmt_amount(&t.quantity),
                        fmt_amount(&t.unit_price),
                        t.currency_code.as_str(),
                        t.account_id.as_i64(),
                        t.asset_id.as_i64(),
                    ));
                }

                CallToolResult::success(vec![Content::text(lines.join("\n"))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Create a new investment account. account_type must be bank, broker, or crypto. base_currency is a currency code like EUR."
    )]
    async fn create_account(
        &self,
        Parameters(args): Parameters<CreateAccountArgs>,
    ) -> CallToolResult {
        let name = match AccountName::try_from(args.name.as_str()) {
            Ok(n) => n,
            Err(e) => return tool_error(e),
        };
        let account_type = match parse_account_type(&args.account_type) {
            Ok(t) => t,
            Err(e) => return tool_error(e),
        };
        let base_currency = match Currency::try_from(args.base_currency.as_str()) {
            Ok(c) => c,
            Err(e) => return tool_error(e),
        };

        match create_account(
            &self.pool,
            CreateAccountInput {
                name,
                account_type,
                base_currency,
            },
        )
        .await
        {
            Ok(id) => CallToolResult::success(vec![Content::text(format!(
                "Account created with id {}.",
                id.as_i64()
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Create a new tracked asset. asset_type must be STOCK, ETF, BOND, CRYPTO, CASH_EQUIVALENT, or OTHER. Symbol is uppercased automatically."
    )]
    async fn create_asset(&self, Parameters(args): Parameters<CreateAssetArgs>) -> CallToolResult {
        let symbol = match AssetSymbol::try_from(args.symbol.trim().to_uppercase().as_str()) {
            Ok(s) => s,
            Err(e) => return tool_error(e),
        };
        let name = match AssetName::try_from(args.name.as_str()) {
            Ok(n) => n,
            Err(e) => return tool_error(e),
        };
        let asset_type = match parse_asset_type(&args.asset_type) {
            Ok(t) => t,
            Err(e) => return tool_error(e),
        };
        let quote_symbol = match &args.quote_symbol {
            Some(q) => match AssetSymbol::try_from(q.trim().to_uppercase().as_str()) {
                Ok(s) => Some(s.as_str().to_string()),
                Err(e) => return tool_error(e),
            },
            None => None,
        };
        let isin = args
            .isin
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        match create_asset(
            &self.pool,
            CreateAssetInput {
                symbol,
                name,
                asset_type,
                quote_symbol,
                isin: isin.map(str::to_string),
            },
        )
        .await
        {
            Ok(id) => CallToolResult::success(vec![Content::text(format!(
                "Asset created with id {}.",
                id.as_i64()
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Record a transaction (BUY, SELL, or OPENING) for an asset in an account. OPENING records an initial position and only works when the account has no existing position for that asset. Dates are YYYY-MM-DD. Quantities and prices are decimal strings."
    )]
    async fn create_transaction(
        &self,
        Parameters(args): Parameters<CreateTransactionArgs>,
    ) -> CallToolResult {
        let input = match parse_transaction_args(
            args.account_id,
            args.asset_id,
            &args.transaction_type,
            &args.trade_date,
            &args.quantity,
            &args.unit_price,
            &args.currency_code,
            args.notes,
        ) {
            Ok(i) => i,
            Err(e) => return tool_error(e),
        };

        match create_asset_transaction(&self.pool, input).await {
            Ok(tx) => CallToolResult::success(vec![Content::text(format!(
                "Transaction created with id {}. {} {} qty={} price={} {} (account={} asset={})",
                tx.id,
                tx.trade_date.as_str(),
                tx.transaction_type.as_str(),
                fmt_amount(&tx.quantity),
                fmt_amount(&tx.unit_price),
                tx.currency_code.as_str(),
                tx.account_id.as_i64(),
                tx.asset_id.as_i64(),
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Update an existing transaction by id. All fields are replaced; position constraints (no negative position, OPENING only from empty) are revalidated."
    )]
    async fn update_transaction(
        &self,
        Parameters(args): Parameters<UpdateTransactionArgs>,
    ) -> CallToolResult {
        let input = match parse_transaction_args(
            args.account_id,
            args.asset_id,
            &args.transaction_type,
            &args.trade_date,
            &args.quantity,
            &args.unit_price,
            &args.currency_code,
            args.notes,
        ) {
            Ok(i) => i,
            Err(e) => return tool_error(e),
        };

        match update_asset_transaction(&self.pool, args.transaction_id, input).await {
            Ok(tx) => CallToolResult::success(vec![Content::text(format!(
                "Transaction {} updated. {} {} qty={} price={} {} (account={} asset={})",
                tx.id,
                tx.trade_date.as_str(),
                tx.transaction_type.as_str(),
                fmt_amount(&tx.quantity),
                fmt_amount(&tx.unit_price),
                tx.currency_code.as_str(),
                tx.account_id.as_i64(),
                tx.asset_id.as_i64(),
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Delete a transaction by id (as returned by list_transactions). Deleting a SELL/BUY reverts its effect on the position."
    )]
    async fn delete_transaction(
        &self,
        Parameters(args): Parameters<DeleteByIdArgs>,
    ) -> CallToolResult {
        match delete_asset_transaction(&self.pool, args.id).await {
            Ok(()) => CallToolResult::success(vec![Content::text(format!(
                "Transaction {} deleted.",
                args.id
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Transfer cash between two accounts. Supports currency conversion by specifying different from/to currency and amount (the FX rate is derived). Dates are YYYY-MM-DD."
    )]
    async fn create_transfer(
        &self,
        Parameters(args): Parameters<CreateTransferArgs>,
    ) -> CallToolResult {
        let from_account_id = match AccountId::try_from(args.from_account_id) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let to_account_id = match AccountId::try_from(args.to_account_id) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let from_currency = match Currency::try_from(args.from_currency.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let to_currency = match Currency::try_from(args.to_currency.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let from_amount = match Amount::try_from(args.from_amount.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let to_amount = match Amount::try_from(args.to_amount.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let transfer_date = match TradeDate::try_from(args.transfer_date.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };

        match create_transfer(
            &self.pool,
            CreateTransferInput {
                from_account_id,
                to_account_id,
                from_currency,
                from_amount,
                to_currency,
                to_amount,
                transfer_date,
                notes: args.notes,
            },
        )
        .await
        {
            Ok(t) => CallToolResult::success(vec![Content::text(format!(
                "Transfer created with id {}. {} {} {} -> {} {} {}.",
                t.id.as_i64(),
                t.transfer_date.as_str(),
                fmt_amount(&t.from_amount),
                t.from_currency.as_str(),
                fmt_amount(&t.to_amount),
                t.to_currency.as_str(),
                "",
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Delete a transfer by id and reverse both cash entries. Find the id in the transfers list of either account resource (account://{id})."
    )]
    async fn delete_transfer(
        &self,
        Parameters(args): Parameters<DeleteByIdArgs>,
    ) -> CallToolResult {
        let transfer_id = match TransferId::try_from(args.id) {
            Ok(id) => id,
            Err(e) => return tool_error(e),
        };
        match delete_transfer(&self.pool, transfer_id).await {
            Ok(()) => CallToolResult::success(vec![Content::text(format!(
                "Transfer {} deleted.",
                args.id
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Record a cash deposit (positive amount) or withdrawal (negative amount) on an account. Dates are YYYY-MM-DD."
    )]
    async fn create_cash_movement(
        &self,
        Parameters(args): Parameters<CreateCashMovementArgs>,
    ) -> CallToolResult {
        let account_id = match AccountId::try_from(args.account_id) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let currency = match Currency::try_from(args.currency.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let amount = match Amount::try_from(args.amount.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        let date = match TradeDate::try_from(args.date.as_str()) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };

        match create_cash_movement(
            &self.pool,
            CreateCashMovementInput {
                account_id,
                currency,
                amount,
                date,
                notes: args.notes,
            },
        )
        .await
        {
            Ok(m) => CallToolResult::success(vec![Content::text(format!(
                "Cash movement recorded ({} {} on account {}).",
                fmt_amount(&m.amount),
                m.currency.as_str(),
                m.account_id.as_i64(),
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Delete an account by id. Fails if the account still has transactions, transfers, or cash entries."
    )]
    async fn delete_account(&self, Parameters(args): Parameters<DeleteByIdArgs>) -> CallToolResult {
        let account_id = match AccountId::try_from(args.id) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        match delete_account(&self.pool, account_id).await {
            Ok(()) => CallToolResult::success(vec![Content::text(format!(
                "Account {} deleted.",
                args.id
            ))]),
            Err(e) => tool_error(e),
        }
    }

    #[tool(description = "Delete an asset by id. Fails if the asset still has transactions.")]
    async fn delete_asset(&self, Parameters(args): Parameters<DeleteByIdArgs>) -> CallToolResult {
        let asset_id = match AssetId::try_from(args.id) {
            Ok(v) => v,
            Err(e) => return tool_error(e),
        };
        match delete_asset(&self.pool, asset_id).await {
            Ok(()) => {
                CallToolResult::success(vec![Content::text(format!("Asset {} deleted.", args.id))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Set or replace the informational monthly spending totals by macro category for one month (YYYY-MM). Replaces the entire month atomically and never changes accounts, cash, transactions, or portfolio snapshots. Amounts must be exact decimal strings (negative allowed). Categories may optionally set is_exceptional=true (defaults to false/ordinary)."
    )]
    async fn set_monthly_spending(
        &self,
        Parameters(args): Parameters<SetMonthlySpendingArgs>,
    ) -> CallToolResult {
        let month = match SpendingMonth::try_from(args.month.as_str()) {
            Ok(m) => m,
            Err(e) => return tool_error(e),
        };
        let currency = match Currency::try_from(args.currency.as_str()) {
            Ok(c) => c,
            Err(e) => return tool_error(e),
        };

        let mut categories = Vec::with_capacity(args.categories.len());
        for item in args.categories {
            let amount = match Amount::try_from(item.amount.as_str()) {
                Ok(a) => a,
                Err(e) => return tool_error(e),
            };
            categories.push(MonthlySpendingCategoryInput {
                category: item.category,
                amount,
                is_exceptional: item.is_exceptional.unwrap_or(false),
            });
        }

        match set_monthly_spending(
            &self.pool,
            SetMonthlySpendingInput {
                month,
                currency,
                is_complete: args.is_complete,
                categories,
            },
        )
        .await
        {
            Ok(saved) => {
                let coverage = if saved.is_complete {
                    "complete"
                } else {
                    "partial"
                };
                CallToolResult::success(vec![Content::text(format!(
                    "Monthly spending saved for {}: total={} {} ({coverage}, {} categories).",
                    saved.month.as_str(),
                    fmt_amount(&saved.total),
                    saved.currency.as_str(),
                    saved.categories.len(),
                ))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "List stored monthly spending totals by macro category, newest month first, including currency, coverage (complete or partial), total, and category amounts. Accepts an optional limit (max 200)."
    )]
    async fn list_monthly_spending(
        &self,
        Parameters(args): Parameters<ListMonthlySpendingArgs>,
    ) -> CallToolResult {
        let limit = args.limit.map(|l| l.min(200) as usize);

        match list_monthly_spending(&self.pool, limit).await {
            Ok(months) => {
                if months.is_empty() {
                    return CallToolResult::success(vec![Content::text(
                        "No monthly spending recorded.",
                    )]);
                }

                let mut lines = vec![format!("Monthly spending ({} months):", months.len())];
                for month in &months {
                    let coverage = if month.is_complete {
                        "complete"
                    } else {
                        "partial"
                    };
                    lines.push(format!(
                        "  {} ({}, {coverage}) total={} {}",
                        month.month.as_str(),
                        month.currency.as_str(),
                        fmt_amount(&month.total),
                        month.currency.as_str(),
                    ));
                    for item in &month.categories {
                        let tag = if item.is_exceptional {
                            " [exceptional]"
                        } else {
                            ""
                        };
                        lines.push(format!(
                            "    - {}: {} {}{tag}",
                            item.category,
                            fmt_amount(&item.amount),
                            month.currency.as_str(),
                        ));
                    }
                }

                CallToolResult::success(vec![Content::text(lines.join("\n"))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Set or replace the informational monthly income totals by source for one month (YYYY-MM). Replaces the entire month atomically and never changes accounts, cash, transactions, portfolio snapshots, spending, or cash runway. Amounts must be exact decimal strings. Sources may be empty to record a month with no income, and each source may optionally set is_occasional=true (defaults to false/regular)."
    )]
    async fn set_monthly_income(
        &self,
        Parameters(args): Parameters<SetMonthlyIncomeArgs>,
    ) -> CallToolResult {
        let month = match SpendingMonth::try_from(args.month.as_str()) {
            Ok(m) => m,
            Err(e) => return tool_error(e),
        };
        let currency = match Currency::try_from(args.currency.as_str()) {
            Ok(c) => c,
            Err(e) => return tool_error(e),
        };

        let mut sources = Vec::with_capacity(args.sources.len());
        for item in args.sources {
            let amount = match Amount::try_from(item.amount.as_str()) {
                Ok(a) => a,
                Err(e) => return tool_error(e),
            };
            sources.push(MonthlyIncomeSourceInput {
                source: item.source,
                amount,
                is_occasional: item.is_occasional.unwrap_or(false),
            });
        }

        match set_monthly_income(
            &self.pool,
            SetMonthlyIncomeInput {
                month,
                currency,
                is_complete: args.is_complete,
                sources,
            },
        )
        .await
        {
            Ok(saved) => {
                let coverage = if saved.is_complete {
                    "complete"
                } else {
                    "partial"
                };
                CallToolResult::success(vec![Content::text(format!(
                    "Monthly income saved for {}: total={} {} ({coverage}, {} sources).",
                    saved.month.as_str(),
                    fmt_amount(&saved.total),
                    saved.currency.as_str(),
                    saved.sources.len(),
                ))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "List stored monthly income totals by source, newest month first, including currency, coverage (complete or partial), total, and source amounts with occasional flags. Accepts an optional limit (max 200)."
    )]
    async fn list_monthly_income(
        &self,
        Parameters(args): Parameters<ListMonthlyIncomeArgs>,
    ) -> CallToolResult {
        let limit = args.limit.map(|l| l.min(200) as usize);

        match list_monthly_income(&self.pool, limit).await {
            Ok(months) => {
                if months.is_empty() {
                    return CallToolResult::success(vec![Content::text(
                        "No monthly income recorded.",
                    )]);
                }

                let mut lines = vec![format!("Monthly income ({} months):", months.len())];
                for month in &months {
                    let coverage = if month.is_complete {
                        "complete"
                    } else {
                        "partial"
                    };
                    lines.push(format!(
                        "  {} ({}, {coverage}) total={} {}",
                        month.month.as_str(),
                        month.currency.as_str(),
                        fmt_amount(&month.total),
                        month.currency.as_str(),
                    ));
                    for item in &month.sources {
                        let tag = if item.is_occasional {
                            " [occasional]"
                        } else {
                            ""
                        };
                        lines.push(format!(
                            "    - {}: {} {}{tag}",
                            item.source,
                            fmt_amount(&item.amount),
                            month.currency.as_str(),
                        ));
                    }
                }

                CallToolResult::success(vec![Content::text(lines.join("\n"))])
            }
            Err(e) => tool_error(e),
        }
    }

    #[tool(
        description = "Calculate how long total cash across all accounts lasts based on the average of the last 3 complete past months of spending (excluding investments, income, and future taxes), both including all spending and excluding categories marked as exceptional."
    )]
    async fn get_cash_runway(&self) -> CallToolResult {
        match get_cash_runway(&self.pool, PRODUCT_BASE_CURRENCY).await {
            Ok(runway) => {
                let ccy = runway.display_currency.as_str();
                match runway.status {
                    CashRunwayStatus::NoSpendingData => {
                        CallToolResult::success(vec![Content::text(
                            "Cash runway unavailable: no monthly spending recorded.",
                        )])
                    }
                    CashRunwayStatus::NoUsableMonths => {
                        CallToolResult::success(vec![Content::text(
                            "Cash runway unavailable: no complete past months of spending available.",
                        )])
                    }
                    CashRunwayStatus::NonPositiveSpending => {
                        CallToolResult::success(vec![Content::text(
                            "Cash runway unavailable: average monthly spending is zero or negative.",
                        )])
                    }
                    CashRunwayStatus::CashConversionUnavailable => {
                        CallToolResult::success(vec![Content::text(format!(
                            "Cash runway unavailable: cash balances could not be fully converted to {ccy}."
                        ))])
                    }
                    CashRunwayStatus::SpendingConversionUnavailable => {
                        CallToolResult::success(vec![Content::text(format!(
                            "Cash runway unavailable: monthly spending could not be fully converted to {ccy}."
                        ))])
                    }
                    CashRunwayStatus::Ok => {
                        let cash = runway
                            .cash_amount
                            .expect("cash_amount must be present when runway status is Ok");
                        let all = runway
                            .all_spending
                            .as_ref()
                            .expect("all_spending must be present when runway status is Ok");
                        let months_list = runway
                            .months_used
                            .iter()
                            .map(SpendingMonth::as_str)
                            .collect::<Vec<_>>()
                            .join(", ");
                        let stale_note = if runway.is_stale { " (stale)" } else { "" };

                        let mut lines = vec![
                            format!("Cash: {} {ccy}", fmt_amount(&cash)),
                            format!(
                                "Months used ({}): {months_list}{stale_note}",
                                runway.months_used.len()
                            ),
                            format!(
                                "All spending: {} ({} months; exact {} months; average {} {ccy}/month)",
                                format_runway_duration(all, cash),
                                all.runway_months,
                                all.exact_months,
                                fmt_amount(&all.average_monthly_spending),
                            ),
                        ];

                        if let Some(without) = runway.without_exceptional.as_ref() {
                            lines.push(format!(
                                "Without exceptional: {} ({} months; exact {} months; average {} {ccy}/month)",
                                format_runway_duration(without, cash),
                                without.runway_months,
                                without.exact_months,
                                fmt_amount(&without.average_monthly_spending),
                            ));
                        }

                        lines.push(
                            "Note: income, investments and future taxes are not counted."
                                .to_string(),
                        );

                        CallToolResult::success(vec![Content::text(lines.join("\n"))])
                    }
                }
            }
            Err(e) => tool_error(e),
        }
    }
}

#[prompt_router]
impl PortfolioServer {
    #[prompt(
        name = "portfolio_recap",
        description = "Write a concise recap of the user's portfolio anchored on the current summary and allocation."
    )]
    async fn portfolio_recap_prompt(&self) -> Vec<PromptMessage> {
        let text = "Write a concise recap of the user's portfolio.\n\
                    \n\
                    1. Read `portfolio://summary` to get the total value, 24h gain, and top \
                    holdings.\n\
                    2. Read `portfolio://allocation` to get the breakdown by asset class.\n\
                    3. Produce 4-6 sentences covering total value, biggest holdings, dominant \
                    allocation, and any 24h movement worth flagging."
            .to_string();
        vec![PromptMessage::new_text(PromptMessageRole::User, text)]
    }

    #[prompt(
        name = "account_review",
        description = "Review a single investment account: cash balances, positions, and recent activity."
    )]
    async fn account_review_prompt(
        &self,
        Parameters(args): Parameters<AccountReviewArgs>,
    ) -> Vec<PromptMessage> {
        let id = args.account_id;
        let text = format!(
            "Review account [{id}].\n\
             \n\
             1. Read `account://{id}` for the account's cash balances, current positions, and \
             transfer history.\n\
             2. Call `list_transactions` (default limit) and filter to entries with \
             account={id}.\n\
             3. Produce a short report: cash by currency, the largest positions, and anything \
             unusual in recent transactions or transfers."
        );
        vec![PromptMessage::new_text(PromptMessageRole::User, text)]
    }

    #[prompt(
        name = "allocation_drift_check",
        description = "Surface concentration risk or imbalances in the current asset-class allocation."
    )]
    async fn allocation_drift_check_prompt(&self) -> Vec<PromptMessage> {
        let text = "Inspect the user's current asset-class allocation for concentration risk.\n\
                    \n\
                    1. Read `portfolio://allocation` for the breakdown by asset class with \
                    weights.\n\
                    2. Flag any single class above 70% or below 5% relative to a typical \
                    diversified portfolio, and note whether the allocation is marked partial.\n\
                    3. Suggest one or two concrete rebalance moves if drift is significant; \
                    otherwise confirm the allocation looks reasonable."
            .to_string();
        vec![PromptMessage::new_text(PromptMessageRole::User, text)]
    }
}

#[tool_handler]
impl ServerHandler for PortfolioServer {
    fn get_info(&self) -> ServerInfo {
        InitializeResult::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .enable_prompts()
                .build(),
        )
        .with_server_info(Implementation::new(
            "siniscalco-portfolio",
            option_env!("GIT_VERSION").unwrap_or("unknown"),
        ))
        .with_instructions(
            "Portfolio server tools, resources, and prompts. \
             Read tools (formatted text): list_accounts — all accounts with totals; \
             list_assets — all tracked assets with price and quantity; \
             list_transactions(limit?) — recent buy/sell/dividend records; \
             list_monthly_spending(limit?) — stored monthly spending totals by macro category; \
             list_monthly_income(limit?) — stored monthly income totals by source. \
             Write tools: create_account — new account; \
             create_asset — new tracked asset; \
             create_transaction — record BUY/SELL/OPENING; \
             update_transaction — replace an existing transaction; \
             delete_transaction — remove a transaction; \
             create_transfer — cash between accounts with optional FX conversion; \
             delete_transfer — reverse a transfer; \
             create_cash_movement — deposit/withdrawal; \
             delete_account, delete_asset — remove records; \
             set_monthly_spending — replace one month's informational spending totals by category; \
             set_monthly_income — replace one month's informational income totals by source. \
             Resources (JSON): account://{id} — account cash/positions/transfers; \
             asset://{id} — single asset with price, cost basis, ISIN; \
             portfolio://summary — overall value, 24h gain, holdings; \
             portfolio://snapshots — daily portfolio value time series; \
             portfolio://allocation — breakdown by asset class with weights; \
             portfolio://spending — stored monthly spending totals by category; \
             portfolio://income — stored monthly income totals by source. \
             Prompts: portfolio_recap, account_review(account_id), allocation_drift_check.",
        )
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, McpError> {
        let resources = self.list_resources_inner().await?;
        Ok(ListResourcesResult::with_all_items(resources))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourceTemplatesResult, McpError> {
        Ok(ListResourceTemplatesResult::with_all_items(
            resources::build_resource_templates(),
        ))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResult, McpError> {
        self.read_resource_by_uri(&request.uri).await
    }

    async fn list_prompts(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListPromptsResult, McpError> {
        Ok(ListPromptsResult {
            prompts: self.prompt_router.list_all(),
            meta: None,
            next_cursor: None,
        })
    }

    async fn get_prompt(
        &self,
        request: GetPromptRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<GetPromptResult, McpError> {
        let prompt_context = PromptContext::new(self, request.name, request.arguments, context);
        self.prompt_router.get_prompt(prompt_context).await
    }
}

// ── Service factory ───────────────────────────────────────────────────────────

pub fn build_mcp_service(
    pool: SqlitePool,
) -> StreamableHttpService<PortfolioServer, LocalSessionManager> {
    StreamableHttpService::new(
        move || Ok(PortfolioServer::new(pool.clone())),
        LocalSessionManager::default().into(),
        // Host and Origin are checked for the whole app by `request_guard`.
        StreamableHttpServerConfig::default()
            .disable_allowed_hosts()
            .with_stateful_mode(false),
    )
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn tool_error(err: StorageError) -> CallToolResult {
    tracing::error!(error = %err, "MCP tool error");
    CallToolResult::error(vec![Content::text(format!("Error: {err}"))])
}

fn parse_account_type(value: &str) -> Result<AccountType, StorageError> {
    let normalized = value.trim().to_lowercase();
    match normalized.as_str() {
        "bank" => Ok(AccountType::Bank),
        "broker" => Ok(AccountType::Broker),
        "crypto" => Ok(AccountType::Crypto),
        _ => Err(StorageError::Validation(
            "invalid account_type: expected bank, broker, or crypto",
        )),
    }
}

fn parse_asset_type(value: &str) -> Result<AssetType, StorageError> {
    let normalized = value.trim().to_uppercase();
    match normalized.as_str() {
        "STOCK" => Ok(AssetType::Stock),
        "ETF" => Ok(AssetType::Etf),
        "BOND" => Ok(AssetType::Bond),
        "CRYPTO" => Ok(AssetType::Crypto),
        "CASH_EQUIVALENT" => Ok(AssetType::CashEquivalent),
        "OTHER" => Ok(AssetType::Other),
        _ => Err(StorageError::Validation(
            "invalid asset_type: expected STOCK, ETF, BOND, CRYPTO, CASH_EQUIVALENT, or OTHER",
        )),
    }
}

#[allow(clippy::too_many_arguments)]
fn parse_transaction_args(
    account_id: i64,
    asset_id: i64,
    transaction_type: &str,
    trade_date: &str,
    quantity: &str,
    unit_price: &str,
    currency_code: &str,
    notes: Option<String>,
) -> Result<CreateAssetTransactionInput, StorageError> {
    let account_id = AccountId::try_from(account_id)?;
    let asset_id = AssetId::try_from(asset_id)?;
    let transaction_type = {
        let normalized = transaction_type.trim().to_uppercase();
        match normalized.as_str() {
            "BUY" => AssetTransactionType::Buy,
            "SELL" => AssetTransactionType::Sell,
            "OPENING" => AssetTransactionType::Opening,
            _ => {
                return Err(StorageError::Validation(
                    "invalid transaction_type: expected BUY, SELL, or OPENING",
                ));
            }
        }
    };
    let trade_date = TradeDate::try_from(trade_date)?;
    let quantity = AssetQuantity::try_from(quantity)?;
    let unit_price = AssetUnitPrice::try_from(unit_price)?;
    let currency_code = Currency::try_from(currency_code)?;

    Ok(CreateAssetTransactionInput {
        account_id,
        asset_id,
        transaction_type,
        trade_date,
        quantity,
        unit_price,
        currency_code,
        notes,
    })
}

#[cfg(test)]
mod tests;
