use async_graphql::{Enum, InputObject, SimpleObject};

// ── Enums ─────────────────────────────────────────────────────────────────────

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum AccountType {
    #[graphql(name = "BANK")]
    Bank,
    #[graphql(name = "BROKER")]
    Broker,
    #[graphql(name = "CRYPTO")]
    Crypto,
}

impl From<crate::AccountType> for AccountType {
    fn from(t: crate::AccountType) -> Self {
        match t {
            crate::AccountType::Bank => Self::Bank,
            crate::AccountType::Broker => Self::Broker,
            crate::AccountType::Crypto => Self::Crypto,
        }
    }
}

impl From<AccountType> for crate::AccountType {
    fn from(t: AccountType) -> Self {
        match t {
            AccountType::Bank => Self::Bank,
            AccountType::Broker => Self::Broker,
            AccountType::Crypto => Self::Crypto,
        }
    }
}

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum AssetType {
    #[graphql(name = "STOCK")]
    Stock,
    #[graphql(name = "ETF")]
    Etf,
    #[graphql(name = "BOND")]
    Bond,
    #[graphql(name = "CRYPTO")]
    Crypto,
    #[graphql(name = "CASH_EQUIVALENT")]
    CashEquivalent,
    #[graphql(name = "OTHER")]
    Other,
}

impl From<crate::AssetType> for AssetType {
    fn from(t: crate::AssetType) -> Self {
        match t {
            crate::AssetType::Stock => Self::Stock,
            crate::AssetType::Etf => Self::Etf,
            crate::AssetType::Bond => Self::Bond,
            crate::AssetType::Crypto => Self::Crypto,
            crate::AssetType::CashEquivalent => Self::CashEquivalent,
            crate::AssetType::Other => Self::Other,
        }
    }
}

impl From<AssetType> for crate::AssetType {
    fn from(t: AssetType) -> Self {
        match t {
            AssetType::Stock => Self::Stock,
            AssetType::Etf => Self::Etf,
            AssetType::Bond => Self::Bond,
            AssetType::Crypto => Self::Crypto,
            AssetType::CashEquivalent => Self::CashEquivalent,
            AssetType::Other => Self::Other,
        }
    }
}

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum TransactionType {
    #[graphql(name = "BUY")]
    Buy,
    #[graphql(name = "SELL")]
    Sell,
    #[graphql(name = "OPENING")]
    Opening,
}

impl From<crate::AssetTransactionType> for TransactionType {
    fn from(t: crate::AssetTransactionType) -> Self {
        match t {
            crate::AssetTransactionType::Buy => Self::Buy,
            crate::AssetTransactionType::Sell => Self::Sell,
            crate::AssetTransactionType::Opening => Self::Opening,
        }
    }
}

impl From<TransactionType> for crate::AssetTransactionType {
    fn from(t: TransactionType) -> Self {
        match t {
            TransactionType::Buy => Self::Buy,
            TransactionType::Sell => Self::Sell,
            TransactionType::Opening => Self::Opening,
        }
    }
}

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum SummaryStatus {
    #[graphql(name = "OK")]
    Ok,
    #[graphql(name = "CONVERSION_UNAVAILABLE")]
    ConversionUnavailable,
}

impl From<crate::AccountSummaryStatus> for SummaryStatus {
    fn from(s: crate::AccountSummaryStatus) -> Self {
        match s {
            crate::AccountSummaryStatus::Ok => Self::Ok,
            crate::AccountSummaryStatus::ConversionUnavailable => Self::ConversionUnavailable,
        }
    }
}

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum RefreshAvailability {
    #[graphql(name = "AVAILABLE")]
    Available,
    #[graphql(name = "UNAVAILABLE")]
    Unavailable,
}

impl From<crate::FxRefreshAvailability> for RefreshAvailability {
    fn from(a: crate::FxRefreshAvailability) -> Self {
        match a {
            crate::FxRefreshAvailability::Available => Self::Available,
            crate::FxRefreshAvailability::Unavailable => Self::Unavailable,
        }
    }
}

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum CashRunwayStatus {
    #[graphql(name = "OK")]
    Ok,
    #[graphql(name = "NO_SPENDING_DATA")]
    NoSpendingData,
    #[graphql(name = "NO_USABLE_MONTHS")]
    NoUsableMonths,
    #[graphql(name = "NON_POSITIVE_SPENDING")]
    NonPositiveSpending,
    #[graphql(name = "CASH_CONVERSION_UNAVAILABLE")]
    CashConversionUnavailable,
    #[graphql(name = "SPENDING_CONVERSION_UNAVAILABLE")]
    SpendingConversionUnavailable,
}

impl From<crate::CashRunwayStatus> for CashRunwayStatus {
    fn from(status: crate::CashRunwayStatus) -> Self {
        match status {
            crate::CashRunwayStatus::Ok => Self::Ok,
            crate::CashRunwayStatus::NoSpendingData => Self::NoSpendingData,
            crate::CashRunwayStatus::NoUsableMonths => Self::NoUsableMonths,
            crate::CashRunwayStatus::NonPositiveSpending => Self::NonPositiveSpending,
            crate::CashRunwayStatus::CashConversionUnavailable => Self::CashConversionUnavailable,
            crate::CashRunwayStatus::SpendingConversionUnavailable => {
                Self::SpendingConversionUnavailable
            }
        }
    }
}

// ── Input types ───────────────────────────────────────────────────────────────

#[derive(InputObject)]
pub struct AccountInput {
    pub name: String,
    pub account_type: AccountType,
    pub base_currency: String,
}

#[derive(InputObject)]
pub struct CashMovementInput {
    pub currency: String,
    pub amount: String,
    pub date: String,
    pub notes: Option<String>,
}

#[derive(InputObject)]
pub struct AssetInput {
    pub symbol: String,
    pub name: String,
    pub asset_type: AssetType,
    pub quote_symbol: Option<String>,
    pub isin: Option<String>,
}

#[derive(InputObject)]
pub struct TransactionInput {
    pub account_id: i64,
    pub asset_id: i64,
    pub transaction_type: TransactionType,
    pub trade_date: String,
    pub quantity: String,
    pub unit_price: String,
    pub currency_code: String,
    pub notes: Option<String>,
}

#[derive(InputObject)]
pub struct TransferInput {
    pub from_account_id: i64,
    pub to_account_id: i64,
    pub from_currency: String,
    pub from_amount: String,
    pub to_currency: String,
    pub to_amount: String,
    pub transfer_date: String,
    pub notes: Option<String>,
}

#[derive(InputObject)]
pub struct TodoInput {
    pub title: String,
}

// ── Output types ──────────────────────────────────────────────────────────────

#[derive(SimpleObject)]
pub struct AccountSummary {
    pub id: i64,
    pub name: String,
    pub account_type: AccountType,
    pub base_currency: String,
    pub summary_status: SummaryStatus,
    pub cash_total_amount: Option<String>,
    pub asset_total_amount: Option<String>,
    pub total_amount: Option<String>,
    pub total_currency: Option<String>,
}

#[derive(SimpleObject)]
pub struct AccountDetail {
    pub id: i64,
    pub name: String,
    pub account_type: AccountType,
    pub base_currency: String,
    pub summary_status: SummaryStatus,
    pub cash_total_amount: Option<String>,
    pub asset_total_amount: Option<String>,
    pub total_amount: Option<String>,
    pub total_currency: Option<String>,
    pub created_at: String,
    pub balances: Vec<Balance>,
}

#[derive(SimpleObject)]
pub struct Balance {
    pub currency: String,
    pub amount: String,
    pub updated_at: String,
}

#[derive(SimpleObject)]
pub struct CashMovement {
    pub id: i64,
    pub account_id: i64,
    pub currency: String,
    pub amount: String,
    pub date: String,
    pub notes: Option<String>,
    pub created_at: String,
}

#[derive(SimpleObject)]
pub struct AssetPosition {
    pub account_id: i64,
    pub asset_id: i64,
    pub quantity: String,
}

#[derive(SimpleObject)]
pub struct Asset {
    pub id: i64,
    pub symbol: String,
    pub name: String,
    pub asset_type: AssetType,
    pub quote_symbol: Option<String>,
    pub isin: Option<String>,
    pub quote_source_symbol: Option<String>,
    pub quote_source_provider: Option<String>,
    pub quote_source_last_success_at: Option<String>,
    pub current_price: Option<String>,
    pub current_price_currency: Option<String>,
    pub current_price_as_of: Option<String>,
    pub total_quantity: Option<String>,
    pub avg_cost_basis: Option<String>,
    pub avg_cost_basis_currency: Option<String>,
    pub previous_close: Option<String>,
    pub previous_close_currency: Option<String>,
    pub converted_total_value: Option<String>,
    pub converted_total_value_currency: Option<String>,
    pub converted_total_cost_basis: Option<String>,
    pub converted_total_cost_basis_currency: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(SimpleObject)]
pub struct Transaction {
    pub id: i64,
    pub account_id: i64,
    pub asset_id: i64,
    pub transaction_type: TransactionType,
    pub trade_date: String,
    pub quantity: String,
    pub unit_price: String,
    pub currency_code: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(SimpleObject)]
pub struct FxRateSummary {
    pub target_currency: String,
    pub rates: Vec<FxRateSummaryItem>,
    pub last_updated: Option<String>,
    pub refresh_status: RefreshAvailability,
    pub refresh_error: Option<String>,
}

#[derive(SimpleObject)]
pub struct FxRateSummaryItem {
    pub currency: String,
    pub rate: String,
}

#[derive(SimpleObject)]
pub struct PortfolioSummary {
    pub display_currency: String,
    pub total_value_status: SummaryStatus,
    pub total_value_amount: Option<String>,
    #[graphql(name = "gain24hAmount")]
    pub gain_24h_amount: Option<String>,
    pub total_gain_amount: Option<String>,
    pub account_totals: Vec<PortfolioAccountTotal>,
    pub cash_by_currency: Vec<PortfolioCashByCurrency>,
    pub fx_last_updated: Option<String>,
    pub fx_refresh_status: RefreshAvailability,
    pub fx_refresh_error: Option<String>,
    pub allocation_totals: Vec<PortfolioAllocationSlice>,
    pub allocation_is_partial: bool,
    pub holdings: Vec<PortfolioHolding>,
    pub holdings_is_partial: bool,
}

#[derive(SimpleObject)]
pub struct PortfolioAccountTotal {
    pub id: i64,
    pub name: String,
    pub account_type: AccountType,
    pub summary_status: SummaryStatus,
    pub cash_total_amount: Option<String>,
    pub asset_total_amount: Option<String>,
    pub total_amount: Option<String>,
    pub total_currency: String,
}

#[derive(SimpleObject)]
pub struct PortfolioCashByCurrency {
    pub currency: String,
    pub amount: String,
    pub converted_amount: Option<String>,
}

#[derive(SimpleObject)]
pub struct PortfolioAllocationSlice {
    pub label: String,
    pub amount: String,
}

#[derive(SimpleObject)]
pub struct PortfolioHolding {
    pub asset_id: Option<i64>,
    pub symbol: String,
    pub name: String,
    pub value: String,
    #[graphql(name = "gain24hAmount")]
    pub gain_24h_amount: Option<String>,
}

#[derive(SimpleObject)]
pub struct Transfer {
    pub id: i64,
    pub from_account_id: i64,
    pub to_account_id: i64,
    pub from_currency: String,
    pub from_amount: String,
    pub to_currency: String,
    pub to_amount: String,
    pub transfer_date: String,
    pub notes: Option<String>,
    pub created_at: String,
}

#[derive(SimpleObject)]
pub struct Todo {
    pub id: i64,
    pub title: String,
    pub completed: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(SimpleObject)]
pub struct PortfolioSnapshot {
    pub total_value: String,
    pub currency: String,
    pub recorded_at: String,
}

#[derive(SimpleObject)]
pub struct MonthlySpendingCategory {
    pub category: String,
    pub amount: String,
    pub is_exceptional: bool,
}

#[derive(SimpleObject)]
pub struct MonthlySpendingMonth {
    pub month: String,
    pub currency: String,
    pub is_complete: bool,
    pub total: String,
    pub updated_at: String,
    pub categories: Vec<MonthlySpendingCategory>,
}

#[derive(SimpleObject)]
pub struct MonthlyIncomeSource {
    pub source: String,
    pub amount: String,
    pub is_occasional: bool,
}

#[derive(SimpleObject)]
pub struct MonthlyIncomeMonth {
    pub month: String,
    pub currency: String,
    pub is_complete: bool,
    pub total: String,
    pub updated_at: String,
    pub sources: Vec<MonthlyIncomeSource>,
}

#[derive(SimpleObject)]
pub struct CashRunwayFigure {
    pub average_monthly_spending: String,
    pub runway_months: i64,
    pub runway_years: i64,
    pub runway_remaining_months: i64,
    pub exact_months: String,
}

#[derive(SimpleObject)]
pub struct CashRunway {
    pub status: CashRunwayStatus,
    pub display_currency: String,
    pub cash_amount: Option<String>,
    pub months_used: Vec<String>,
    pub is_stale: bool,
    pub all_spending: Option<CashRunwayFigure>,
    pub without_exceptional: Option<CashRunwayFigure>,
}
