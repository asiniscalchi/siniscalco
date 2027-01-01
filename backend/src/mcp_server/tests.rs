use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::str::FromStr;

use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{ErrorCode, PromptMessage, PromptMessageRole, ResourceContents};

use super::resources::{
    RESOURCE_MIME_TYPE, ResourceRef, build_resource_templates, parse_resource_uri,
};
use super::*;
use crate::PRODUCT_BASE_CURRENCY;
use crate::storage::{
    AccountId, AccountName, AccountType, AssetId, AssetName, AssetSymbol, AssetType,
    AssetUnitPrice, CreateAccountInput, CreateAssetInput, Currency, UpsertAssetPriceInput,
    upsert_asset_price,
};
use crate::{init_db, storage::create_account, storage::create_asset};

async fn test_pool() -> SqlitePool {
    let opts = SqliteConnectOptions::from_str("sqlite::memory:")
        .unwrap()
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .unwrap();
    init_db(&pool).await.unwrap();
    pool
}

fn account_name(s: &str) -> AccountName {
    AccountName::try_from(s).unwrap()
}

fn text_of(result: &CallToolResult) -> &str {
    &result.content[0].as_text().expect("text content").text
}

async fn seed_account(pool: &SqlitePool, name: &str) -> i64 {
    let id = create_account(
        pool,
        CreateAccountInput {
            name: account_name(name),
            account_type: AccountType::Broker,
            base_currency: Currency::try_from("EUR").unwrap(),
        },
    )
    .await
    .unwrap();
    id.as_i64()
}

async fn seed_asset(pool: &SqlitePool, symbol: &str) -> i64 {
    let id = create_asset(
        pool,
        CreateAssetInput {
            symbol: AssetSymbol::try_from(symbol).unwrap(),
            name: AssetName::try_from("Vanguard FTSE All-World").unwrap(),
            asset_type: AssetType::Etf,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .unwrap();
    id.as_i64()
}

async fn seed_opening_transaction(pool: &SqlitePool, account_id: i64, asset_id: i64) -> i64 {
    let server = PortfolioServer::new(pool.clone());
    let result = server
        .create_transaction(Parameters(CreateTransactionArgs {
            account_id,
            asset_id,
            transaction_type: "OPENING".to_string(),
            trade_date: "2026-01-02".to_string(),
            quantity: "10".to_string(),
            unit_price: "100.00".to_string(),
            currency_code: "EUR".to_string(),
            notes: None,
        }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    // Parse the id out of "Transaction created with id N. ..."
    let text = text_of(&result);
    let after = text.split_once("id ").unwrap().1;
    let digits: String = after.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().unwrap()
}

#[tokio::test]
async fn list_tools_returns_remaining_tool_set() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let tools = server.tool_router.list_all();
    let delete = tools.iter().find(|t| t.name == "delete_transfer").unwrap();
    assert!(
        delete
            .description
            .as_deref()
            .unwrap()
            .contains("account://")
    );
    let mut names: Vec<&str> = tools.iter().map(|t| t.name.as_ref()).collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            "create_account",
            "create_asset",
            "create_cash_movement",
            "create_transaction",
            "create_transfer",
            "delete_account",
            "delete_asset",
            "delete_transaction",
            "delete_transfer",
            "get_cash_runway",
            "list_accounts",
            "list_assets",
            "list_monthly_income",
            "list_monthly_spending",
            "list_transactions",
            "set_monthly_income",
            "set_monthly_spending",
            "update_transaction",
        ]
    );
}

#[tokio::test]
async fn list_accounts_empty_db() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server.list_accounts().await;
    assert!(!result.is_error.unwrap_or(false));
    let text = &result.content[0].as_text().expect("text content").text;
    assert_eq!(text, "No accounts found.");
}

#[tokio::test]
async fn list_accounts_with_data() {
    let pool = test_pool().await;
    create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Test Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::try_from("EUR").unwrap(),
        },
    )
    .await
    .unwrap();
    let server = PortfolioServer::new(pool);
    let result = server.list_accounts().await;
    assert!(!result.is_error.unwrap_or(false));
    let text = &result.content[0].as_text().expect("text content").text;
    assert!(text.contains("Test Broker"), "{text}");
}

#[tokio::test]
async fn list_transactions_empty_db() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server
        .list_transactions(Parameters(LimitArgs { limit: None }))
        .await;
    assert!(!result.is_error.unwrap_or(false));
    let text = &result.content[0].as_text().expect("text content").text;
    assert_eq!(text, "No transactions found.");
}

#[test]
fn parse_resource_uri_recognises_supported_schemes() {
    assert_eq!(
        parse_resource_uri("account://1"),
        Some(ResourceRef::Account(AccountId::try_from(1).unwrap()))
    );
    assert_eq!(
        parse_resource_uri("asset://7"),
        Some(ResourceRef::Asset(AssetId::try_from(7).unwrap()))
    );
    assert_eq!(
        parse_resource_uri("portfolio://summary"),
        Some(ResourceRef::PortfolioSummary)
    );
    assert_eq!(
        parse_resource_uri("portfolio://snapshots"),
        Some(ResourceRef::PortfolioSnapshots)
    );
    assert_eq!(
        parse_resource_uri("portfolio://allocation"),
        Some(ResourceRef::PortfolioAllocation)
    );
    assert_eq!(
        parse_resource_uri("portfolio://spending"),
        Some(ResourceRef::PortfolioSpending)
    );
    assert_eq!(
        parse_resource_uri("portfolio://income"),
        Some(ResourceRef::PortfolioIncome)
    );
    assert_eq!(
        parse_resource_uri("portfolio://cash-runway"),
        Some(ResourceRef::PortfolioCashRunway)
    );
}

#[test]
fn parse_resource_uri_rejects_unknown_or_malformed_uris() {
    assert!(parse_resource_uri("account://not-a-number").is_none());
    assert!(parse_resource_uri("account://0").is_none()); // AccountId rejects 0
    assert!(parse_resource_uri("asset://-1").is_none());
    assert!(parse_resource_uri("portfolio://unknown").is_none());
    assert!(parse_resource_uri("file:///etc/passwd").is_none());
}

#[tokio::test]
async fn list_resources_includes_accounts_assets_and_portfolio_singletons() {
    let pool = test_pool().await;
    create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Broker A"),
            account_type: AccountType::Broker,
            base_currency: Currency::try_from("EUR").unwrap(),
        },
    )
    .await
    .unwrap();
    create_asset(
        &pool,
        CreateAssetInput {
            symbol: AssetSymbol::try_from("AAPL").unwrap(),
            name: AssetName::try_from("Apple Inc.").unwrap(),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .unwrap();

    let server = PortfolioServer::new(pool);
    let resources = server.list_resources_inner().await.unwrap();
    let uris: Vec<&str> = resources.iter().map(|r| r.uri.as_str()).collect();

    assert!(uris.contains(&"account://1"), "{uris:?}");
    assert!(uris.contains(&"asset://1"), "{uris:?}");
    assert!(uris.contains(&"portfolio://summary"), "{uris:?}");
    assert!(uris.contains(&"portfolio://snapshots"), "{uris:?}");
    assert!(uris.contains(&"portfolio://allocation"), "{uris:?}");
    assert!(uris.contains(&"portfolio://spending"), "{uris:?}");
    assert!(uris.contains(&"portfolio://income"), "{uris:?}");
    assert!(uris.contains(&"portfolio://cash-runway"), "{uris:?}");
}

#[tokio::test]
async fn read_resource_returns_account_json() {
    let pool = test_pool().await;
    create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Broker A"),
            account_type: AccountType::Broker,
            base_currency: Currency::try_from("EUR").unwrap(),
        },
    )
    .await
    .unwrap();
    let server = PortfolioServer::new(pool);
    let result = server.read_resource_by_uri("account://1").await.unwrap();
    let ResourceContents::TextResourceContents {
        text, mime_type, ..
    } = &result.contents[0]
    else {
        panic!("expected text contents");
    };
    assert_eq!(mime_type.as_deref(), Some(RESOURCE_MIME_TYPE));
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["id"], 1);
    assert_eq!(parsed["name"], "Broker A");
    assert_eq!(parsed["account_type"], "broker");
    assert_eq!(parsed["base_currency"], "EUR");
    assert!(parsed["balances"].is_array());
    assert!(parsed["positions"].is_array());
    assert!(parsed["transfers"].is_array());
}

#[tokio::test]
async fn read_resource_returns_asset_json() {
    let pool = test_pool().await;
    create_asset(
        &pool,
        CreateAssetInput {
            symbol: AssetSymbol::try_from("AAPL").unwrap(),
            name: AssetName::try_from("Apple Inc.").unwrap(),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: Some("US0378331005".to_string()),
        },
    )
    .await
    .unwrap();
    let server = PortfolioServer::new(pool);
    let result = server.read_resource_by_uri("asset://1").await.unwrap();
    let ResourceContents::TextResourceContents { text, .. } = &result.contents[0] else {
        panic!("expected text contents");
    };
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["id"], 1);
    assert_eq!(parsed["symbol"], "AAPL");
    assert_eq!(parsed["name"], "Apple Inc.");
    assert_eq!(parsed["isin"], "US0378331005");
}

#[tokio::test]
async fn resources_report_the_average_cost_of_shares_still_held() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    upsert_asset_price(
        &pool,
        UpsertAssetPriceInput {
            asset_id: AssetId::try_from(asset_id).unwrap(),
            price: AssetUnitPrice::try_from("100").unwrap(),
            currency: Currency::Eur,
            as_of: "2026-01-05T00:00:00Z".to_string(),
        },
    )
    .await
    .unwrap();

    // 10 @ 100, sold in full, then 10 @ 200
    seed_opening_transaction(&pool, account_id, asset_id).await;
    let server = PortfolioServer::new(pool);
    for (transaction_type, trade_date, unit_price) in
        [("SELL", "2026-01-03", "100"), ("BUY", "2026-01-04", "200")]
    {
        let result = server
            .create_transaction(Parameters(CreateTransactionArgs {
                account_id,
                asset_id,
                transaction_type: transaction_type.to_string(),
                trade_date: trade_date.to_string(),
                quantity: "10".to_string(),
                unit_price: unit_price.to_string(),
                currency_code: "EUR".to_string(),
                notes: None,
            }))
            .await;
        assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    }

    let mut payloads = Vec::new();
    for uri in [
        format!("asset://{asset_id}"),
        "portfolio://summary".to_string(),
    ] {
        let result = server.read_resource_by_uri(&uri).await.unwrap();
        let ResourceContents::TextResourceContents { text, .. } = &result.contents[0] else {
            panic!("expected text contents");
        };
        payloads.push(serde_json::from_str::<serde_json::Value>(text).unwrap());
    }
    assert_eq!(payloads[0]["avg_cost_basis"], "200");
    assert_eq!(payloads[0]["avg_cost_basis_currency"], "EUR");
    assert_eq!(payloads[1]["total_gain_amount"], "-1000");
}

#[tokio::test]
async fn read_resource_portfolio_summary_returns_json_with_currency() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server
        .read_resource_by_uri("portfolio://summary")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents { text, .. } = &result.contents[0] else {
        panic!("expected text contents");
    };
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["display_currency"], PRODUCT_BASE_CURRENCY.as_str());
    assert!(parsed["account_totals"].is_array());
}

#[tokio::test]
async fn read_resource_portfolio_snapshots_returns_empty_array_when_no_data() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server
        .read_resource_by_uri("portfolio://snapshots")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents { text, .. } = &result.contents[0] else {
        panic!("expected text contents");
    };
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["currency"], PRODUCT_BASE_CURRENCY.as_str());
    assert_eq!(parsed["snapshots"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn read_resource_portfolio_allocation_returns_json() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server
        .read_resource_by_uri("portfolio://allocation")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents { text, .. } = &result.contents[0] else {
        panic!("expected text contents");
    };
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["currency"], PRODUCT_BASE_CURRENCY.as_str());
    assert!(parsed["slices"].is_array());
}

#[tokio::test]
async fn read_resource_missing_account_returns_invalid_params() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let err = server
        .read_resource_by_uri("account://999")
        .await
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::INVALID_PARAMS);
}

#[tokio::test]
async fn read_resource_unknown_uri_returns_invalid_params() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let err = server
        .read_resource_by_uri("nope://thing")
        .await
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::INVALID_PARAMS);
    assert!(err.message.contains("nope://thing"));
}

#[test]
fn resource_templates_cover_account_and_asset() {
    let templates = build_resource_templates();
    let names: Vec<&str> = templates.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names.len(), 2);
    assert!(names.contains(&"account"));
    assert!(names.contains(&"asset"));
    let uris: Vec<&str> = templates.iter().map(|t| t.uri_template.as_str()).collect();
    assert!(uris.contains(&"account://{id}"));
    assert!(uris.contains(&"asset://{id}"));
}

#[tokio::test]
async fn get_info_advertises_resources_and_prompts_capability() {
    let server = PortfolioServer::new(test_pool().await);
    let info = server.get_info();
    assert!(info.capabilities.resources.is_some());
    assert!(info.capabilities.tools.is_some());
    assert!(info.capabilities.prompts.is_some());
}

#[tokio::test]
async fn prompt_router_lists_expected_prompts() {
    let server = PortfolioServer::new(test_pool().await);
    let prompts = server.prompt_router.list_all();
    let mut names: Vec<&str> = prompts.iter().map(|p| p.name.as_str()).collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            "account_review",
            "allocation_drift_check",
            "portfolio_recap"
        ]
    );
}

#[tokio::test]
async fn portfolio_recap_prompt_emits_user_message_referencing_resources() {
    let server = PortfolioServer::new(test_pool().await);
    let messages = server.portfolio_recap_prompt().await;
    assert_eq!(messages.len(), 1);
    let PromptMessage {
        role,
        content: rmcp::model::PromptMessageContent::Text { text },
        ..
    } = &messages[0]
    else {
        panic!("expected text content");
    };
    assert!(matches!(role, PromptMessageRole::User));
    assert!(text.contains("portfolio://summary"));
    assert!(text.contains("portfolio://allocation"));
}

#[tokio::test]
async fn account_review_prompt_substitutes_account_id() {
    let server = PortfolioServer::new(test_pool().await);
    let messages = server
        .account_review_prompt(Parameters(AccountReviewArgs { account_id: 42 }))
        .await;
    let PromptMessage {
        content: rmcp::model::PromptMessageContent::Text { text },
        ..
    } = &messages[0]
    else {
        panic!("expected text content");
    };
    assert!(text.contains("account://42"));
    assert!(text.contains("account=42"));
}

#[tokio::test]
async fn allocation_drift_check_prompt_references_allocation_resource() {
    let server = PortfolioServer::new(test_pool().await);
    let messages = server.allocation_drift_check_prompt().await;
    let PromptMessage {
        content: rmcp::model::PromptMessageContent::Text { text },
        ..
    } = &messages[0]
    else {
        panic!("expected text content");
    };
    assert!(text.contains("portfolio://allocation"));
}

// ── Write tool tests ──────────────────────────────────────────────────────────

#[tokio::test]
async fn create_account_tool_creates_and_lists() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool.clone());

    let result = server
        .create_account(Parameters(CreateAccountArgs {
            name: "Interactive Brokers".to_string(),
            account_type: "Broker".to_string(),
            base_currency: "EUR".to_string(),
        }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains("Account created with id"));

    let listing = server.list_accounts().await;
    let text = text_of(&listing);
    assert!(text.contains("Interactive Brokers"), "{text}");
}

#[tokio::test]
async fn create_account_tool_rejects_invalid_type() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server
        .create_account(Parameters(CreateAccountArgs {
            name: "Bad".to_string(),
            account_type: "savings".to_string(),
            base_currency: "EUR".to_string(),
        }))
        .await;
    assert!(result.is_error.unwrap_or(false));
    assert!(text_of(&result).contains("invalid account_type"));
}

#[tokio::test]
async fn create_asset_tool_uppercases_symbol() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server
        .create_asset(Parameters(CreateAssetArgs {
            symbol: "vwce".to_string(),
            name: "Vanguard FTSE All-World".to_string(),
            asset_type: "ETF".to_string(),
            quote_symbol: None,
            isin: Some("IE00BK5BQT80".to_string()),
        }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains("Asset created with id"));

    let listing = server.list_assets().await;
    let text = text_of(&listing);
    assert!(text.contains("VWCE"), "{text}");
}

#[tokio::test]
async fn create_asset_tool_rejects_invalid_type() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);
    let result = server
        .create_asset(Parameters(CreateAssetArgs {
            symbol: "VWCE".to_string(),
            name: "X".to_string(),
            asset_type: "COMMODITY".to_string(),
            quote_symbol: None,
            isin: None,
        }))
        .await;
    assert!(result.is_error.unwrap_or(false));
    assert!(text_of(&result).contains("invalid asset_type"));
}

#[tokio::test]
async fn create_transaction_tool_roundtrip() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    let server = PortfolioServer::new(pool.clone());

    let result = server
        .create_transaction(Parameters(CreateTransactionArgs {
            account_id,
            asset_id,
            transaction_type: "BUY".to_string(),
            trade_date: "2026-01-05".to_string(),
            quantity: "12.5".to_string(),
            unit_price: "128.43".to_string(),
            currency_code: "EUR".to_string(),
            notes: Some("monthly buy".to_string()),
        }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains("Transaction created with id"));

    let listing = server
        .list_transactions(Parameters(LimitArgs { limit: None }))
        .await;
    let text = text_of(&listing);
    assert!(text.contains("BUY"), "{text}");
    assert!(text.contains("qty=12.5"), "{text}");
}

#[tokio::test]
async fn create_transaction_tool_rejects_invalid_type_and_date() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    let server = PortfolioServer::new(pool);

    let result = server
        .create_transaction(Parameters(CreateTransactionArgs {
            account_id,
            asset_id,
            transaction_type: "DIVIDEND".to_string(),
            trade_date: "2026-01-05".to_string(),
            quantity: "1".to_string(),
            unit_price: "1".to_string(),
            currency_code: "EUR".to_string(),
            notes: None,
        }))
        .await;
    assert!(result.is_error.unwrap_or(false));
    assert!(text_of(&result).contains("invalid transaction_type"));

    let result = server
        .create_transaction(Parameters(CreateTransactionArgs {
            account_id,
            asset_id,
            transaction_type: "BUY".to_string(),
            trade_date: "05/01/2026".to_string(),
            quantity: "1".to_string(),
            unit_price: "1".to_string(),
            currency_code: "EUR".to_string(),
            notes: None,
        }))
        .await;
    assert!(result.is_error.unwrap_or(false));
}

#[tokio::test]
async fn update_transaction_tool_replaces_fields() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    let tx_id = seed_opening_transaction(&pool, account_id, asset_id).await;
    let server = PortfolioServer::new(pool);

    let result = server
        .update_transaction(Parameters(UpdateTransactionArgs {
            transaction_id: tx_id,
            account_id,
            asset_id,
            transaction_type: "OPENING".to_string(),
            trade_date: "2026-01-03".to_string(),
            quantity: "20".to_string(),
            unit_price: "95.50".to_string(),
            currency_code: "EUR".to_string(),
            notes: Some("corrected".to_string()),
        }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    let text = text_of(&result);
    assert!(
        text.contains(&format!("Transaction {tx_id} updated.")),
        "{text}"
    );
    assert!(text.contains("qty=20"), "{text}");
}

#[tokio::test]
async fn update_transaction_tool_rejects_update_violating_position() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    let tx_id = seed_opening_transaction(&pool, account_id, asset_id).await;
    let server = PortfolioServer::new(pool);

    // Quantity above the current position should be rejected on SELL.
    let result = server
        .update_transaction(Parameters(UpdateTransactionArgs {
            transaction_id: tx_id,
            account_id,
            asset_id,
            transaction_type: "SELL".to_string(),
            trade_date: "2026-01-03".to_string(),
            quantity: "999".to_string(),
            unit_price: "100.00".to_string(),
            currency_code: "EUR".to_string(),
            notes: None,
        }))
        .await;
    assert!(result.is_error.unwrap_or(false), "{}", text_of(&result));
}

#[tokio::test]
async fn delete_transaction_tool_removes_transaction() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    let tx_id = seed_opening_transaction(&pool, account_id, asset_id).await;
    let server = PortfolioServer::new(pool.clone());

    let result = server
        .delete_transaction(Parameters(DeleteByIdArgs { id: tx_id }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains(&format!("Transaction {tx_id} deleted.")));

    let listing = server
        .list_transactions(Parameters(LimitArgs { limit: None }))
        .await;
    assert_eq!(text_of(&listing), "No transactions found.");

    // Deleting again should fail (already gone).
    let result = server
        .delete_transaction(Parameters(DeleteByIdArgs { id: tx_id }))
        .await;
    assert!(result.is_error.unwrap_or(false));
}

#[tokio::test]
async fn create_transfer_tool_moves_cash_between_accounts() {
    let pool = test_pool().await;
    let from = seed_account(&pool, "Bank").await;
    let to = seed_account(&pool, "Broker").await;
    let server = PortfolioServer::new(pool.clone());

    let result = server
        .create_transfer(Parameters(CreateTransferArgs {
            from_account_id: from,
            to_account_id: to,
            from_currency: "EUR".to_string(),
            from_amount: "1000.00".to_string(),
            to_currency: "USD".to_string(),
            to_amount: "1080.50".to_string(),
            transfer_date: "2026-01-05".to_string(),
            notes: None,
        }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains("Transfer created with id"));

    let id = crate::storage::list_transfers(&pool).await.unwrap()[0]
        .id
        .as_i64();
    let result = server
        .delete_transfer(Parameters(DeleteByIdArgs { id }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(
        crate::storage::list_transfers(&pool)
            .await
            .unwrap()
            .is_empty()
    );

    for (account, currency) in [(from, Currency::Eur), (to, Currency::Usd)] {
        let balances = crate::list_account_balances(&pool, AccountId::try_from(account).unwrap())
            .await
            .unwrap();
        assert_eq!(balances.len(), 1);
        assert_eq!(balances[0].currency, currency);
        assert_eq!(balances[0].amount, Amount::try_from("0").unwrap());
    }
    let result = server
        .delete_transfer(Parameters(DeleteByIdArgs { id }))
        .await;
    assert!(result.is_error.unwrap_or(false));

    // Same-account transfer should be rejected.
    let result = server
        .create_transfer(Parameters(CreateTransferArgs {
            from_account_id: from,
            to_account_id: from,
            from_currency: "EUR".to_string(),
            from_amount: "10".to_string(),
            to_currency: "EUR".to_string(),
            to_amount: "10".to_string(),
            transfer_date: "2026-01-05".to_string(),
            notes: None,
        }))
        .await;
    assert!(result.is_error.unwrap_or(false));
}

#[tokio::test]
async fn create_cash_movement_tool_records_deposit() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Bank").await;
    crate::insert_portfolio_snapshot_if_missing(
        &pool,
        Amount::try_from("0").unwrap(),
        Currency::Eur,
        "2026-01-06T10:00:00Z",
    )
    .await
    .unwrap();
    let server = PortfolioServer::new(pool.clone());

    let result = server
        .create_cash_movement(Parameters(CreateCashMovementArgs {
            account_id,
            currency: "EUR".to_string(),
            amount: "500.00".to_string(),
            date: "2026-01-05".to_string(),
            notes: Some("salary".to_string()),
        }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains("Cash movement recorded"));
    let snapshots = crate::list_portfolio_snapshots(&pool, Currency::Eur)
        .await
        .unwrap();
    assert_eq!(snapshots[0].total_value, Amount::try_from("500").unwrap());
}

#[tokio::test]
async fn create_cash_movement_tool_rejects_bad_date() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Bank").await;
    let server = PortfolioServer::new(pool);
    let result = server
        .create_cash_movement(Parameters(CreateCashMovementArgs {
            account_id,
            currency: "EUR".to_string(),
            amount: "100".to_string(),
            date: "yesterday".to_string(),
            notes: None,
        }))
        .await;
    assert!(result.is_error.unwrap_or(false));
}

#[tokio::test]
async fn delete_account_tool_removes_empty_account_only() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool.clone());
    let account_id = seed_account(&pool, "Temp").await;

    let result = server
        .delete_account(Parameters(DeleteByIdArgs { id: account_id }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains(&format!("Account {account_id} deleted.")));

    let listing = server.list_accounts().await;
    assert_eq!(text_of(&listing), "No accounts found.");
}

#[tokio::test]
async fn delete_account_tool_fails_when_transactions_exist() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    seed_opening_transaction(&pool, account_id, asset_id).await;
    let server = PortfolioServer::new(pool);

    let result = server
        .delete_account(Parameters(DeleteByIdArgs { id: account_id }))
        .await;
    assert!(result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains("cannot delete an account that has transactions"));
}

#[tokio::test]
async fn delete_account_tool_fails_when_transfers_exist() {
    let pool = test_pool().await;
    let from = seed_account(&pool, "Bank").await;
    let to = seed_account(&pool, "Broker").await;
    let server = PortfolioServer::new(pool.clone());
    // Insert a bare transfer row (no cash entries) to exercise the transfer guard.
    sqlx::query(
        "INSERT INTO account_transfers (from_account_id, to_account_id, from_currency, from_amount, \
         to_currency, to_amount, transfer_date) VALUES (?, ?, 'EUR', 10000, 'EUR', 10000, '2026-01-05')",
    )
    .bind(from)
    .bind(to)
    .execute(&pool)
    .await
    .unwrap();

    let result = server
        .delete_account(Parameters(DeleteByIdArgs { id: to }))
        .await;
    assert!(result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains("cannot delete an account that has transfers"));
}

#[tokio::test]
async fn delete_asset_tool_removes_unused_asset_only() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool.clone());
    let asset_id = seed_asset(&pool, "VWCE").await;

    let result = server
        .delete_asset(Parameters(DeleteByIdArgs { id: asset_id }))
        .await;
    assert!(!result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert!(text_of(&result).contains(&format!("Asset {asset_id} deleted.")));

    let listing = server.list_assets().await;
    assert_eq!(text_of(&listing), "No assets found.");

    // Deleting an unknown asset should error, not silently succeed.
    let result = server
        .delete_asset(Parameters(DeleteByIdArgs { id: 999_999 }))
        .await;
    assert!(result.is_error.unwrap_or(false));
}

#[tokio::test]
async fn delete_asset_tool_fails_when_transactions_exist() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Broker").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    seed_opening_transaction(&pool, account_id, asset_id).await;
    let server = PortfolioServer::new(pool);

    let result = server
        .delete_asset(Parameters(DeleteByIdArgs { id: asset_id }))
        .await;
    assert!(result.is_error.unwrap_or(false), "{}", text_of(&result));
}

#[tokio::test]
async fn opening_update_tool_surfaces_position_validation_error() {
    let pool = test_pool().await;
    let account_id = seed_account(&pool, "Source").await;
    let target_account = seed_account(&pool, "Target").await;
    let asset_id = seed_asset(&pool, "VWCE").await;
    let tx_id = seed_opening_transaction(&pool, account_id, asset_id).await;
    seed_opening_transaction(&pool, target_account, asset_id).await;
    let server = PortfolioServer::new(pool);
    let result = server
        .update_transaction(Parameters(UpdateTransactionArgs {
            transaction_id: tx_id,
            account_id: target_account,
            asset_id,
            transaction_type: "OPENING".into(),
            trade_date: "2026-01-03".into(),
            quantity: "10".into(),
            unit_price: "100".into(),
            currency_code: "EUR".into(),
            notes: None,
        }))
        .await;
    assert!(result.is_error.unwrap_or(false), "{}", text_of(&result));
    assert_eq!(
        text_of(&result),
        "Error: opening position can only be recorded when there is no existing position"
    );
}

// ── Monthly spending tests ────────────────────────────────────────────────────

#[tokio::test]
async fn set_and_read_back_monthly_spending_via_tool_and_resource() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);

    let empty = server
        .list_monthly_spending(Parameters(ListMonthlySpendingArgs { limit: None }))
        .await;
    assert!(!empty.is_error.unwrap_or(false));
    assert_eq!(text_of(&empty), "No monthly spending recorded.");

    let set_feb = server
        .set_monthly_spending(Parameters(SetMonthlySpendingArgs {
            month: "2026-02".to_string(),
            currency: "EUR".to_string(),
            is_complete: true,
            categories: vec![
                MonthlySpendingCategoryArg {
                    category: "Housing".to_string(),
                    amount: "950.00".to_string(),
                    is_exceptional: None,
                },
                MonthlySpendingCategoryArg {
                    category: "Groceries".to_string(),
                    amount: "320.45".to_string(),
                    is_exceptional: None,
                },
            ],
        }))
        .await;
    assert!(!set_feb.is_error.unwrap_or(false), "{}", text_of(&set_feb));
    assert!(
        text_of(&set_feb).contains("2026-02")
            && text_of(&set_feb).contains("1270.450000 EUR")
            && text_of(&set_feb).contains("complete"),
        "{}",
        text_of(&set_feb)
    );

    let set_mar = server
        .set_monthly_spending(Parameters(SetMonthlySpendingArgs {
            month: "2026-03".to_string(),
            currency: "CHF".to_string(),
            is_complete: false,
            categories: vec![
                MonthlySpendingCategoryArg {
                    category: "Transport".to_string(),
                    amount: "180.50".to_string(),
                    is_exceptional: None,
                },
                MonthlySpendingCategoryArg {
                    category: "Travel".to_string(),
                    amount: "-45.25".to_string(),
                    is_exceptional: None,
                },
            ],
        }))
        .await;
    assert!(!set_mar.is_error.unwrap_or(false), "{}", text_of(&set_mar));
    assert!(
        text_of(&set_mar).contains("partial"),
        "{}",
        text_of(&set_mar)
    );

    let listed = server
        .list_monthly_spending(Parameters(ListMonthlySpendingArgs { limit: None }))
        .await;
    assert!(!listed.is_error.unwrap_or(false));
    let listed_text = text_of(&listed);
    assert!(
        listed_text.contains("2026-03 (CHF, partial) total=135.250000 CHF"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("- Transport: 180.500000 CHF"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("- Travel: -45.250000 CHF"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("2026-02 (EUR, complete) total=1270.450000 EUR"),
        "{listed_text}"
    );

    let limited = server
        .list_monthly_spending(Parameters(ListMonthlySpendingArgs { limit: Some(1) }))
        .await;
    assert!(text_of(&limited).contains("2026-03"));
    assert!(!text_of(&limited).contains("2026-02"));

    let resource = server
        .read_resource_by_uri("portfolio://spending")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents {
        text, mime_type, ..
    } = &resource.contents[0]
    else {
        panic!("expected text contents");
    };
    assert_eq!(mime_type.as_deref(), Some(RESOURCE_MIME_TYPE));
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    let months = parsed["months"].as_array().unwrap();
    assert_eq!(months.len(), 2);
    assert_eq!(months[0]["month"], "2026-03");
    assert_eq!(months[0]["currency"], "CHF");
    assert_eq!(months[0]["is_complete"], false);
    assert_eq!(months[0]["total"], "135.25");
    assert_eq!(months[0]["categories"][0]["category"], "Transport");
    assert_eq!(months[0]["categories"][0]["amount"], "180.5");
    assert_eq!(months[0]["categories"][1]["category"], "Travel");
    assert_eq!(months[0]["categories"][1]["amount"], "-45.25");
    assert_eq!(months[1]["month"], "2026-02");
    assert_eq!(months[1]["is_complete"], true);
    assert_eq!(months[1]["total"], "1270.45");
}

#[tokio::test]
async fn set_monthly_spending_replaces_month_and_keeps_other_months_on_invalid_update() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);

    server
        .set_monthly_spending(Parameters(SetMonthlySpendingArgs {
            month: "2026-01".to_string(),
            currency: "EUR".to_string(),
            is_complete: true,
            categories: vec![
                MonthlySpendingCategoryArg {
                    category: "Housing".to_string(),
                    amount: "1000".to_string(),
                    is_exceptional: None,
                },
                MonthlySpendingCategoryArg {
                    category: "Dining".to_string(),
                    amount: "200".to_string(),
                    is_exceptional: None,
                },
            ],
        }))
        .await;

    // Replace 2026-01: Dining disappears.
    let replaced = server
        .set_monthly_spending(Parameters(SetMonthlySpendingArgs {
            month: "2026-01".to_string(),
            currency: "EUR".to_string(),
            is_complete: true,
            categories: vec![MonthlySpendingCategoryArg {
                category: "Housing".to_string(),
                amount: "1050".to_string(),
                is_exceptional: None,
            }],
        }))
        .await;
    assert!(
        !replaced.is_error.unwrap_or(false),
        "{}",
        text_of(&replaced)
    );

    // Invalid attempt on 2026-01 (malformed amount) must leave 2026-01 intact.
    let invalid = server
        .set_monthly_spending(Parameters(SetMonthlySpendingArgs {
            month: "2026-01".to_string(),
            currency: "EUR".to_string(),
            is_complete: false,
            categories: vec![
                MonthlySpendingCategoryArg {
                    category: "Housing".to_string(),
                    amount: "999".to_string(),
                    is_exceptional: None,
                },
                MonthlySpendingCategoryArg {
                    category: "Bad".to_string(),
                    amount: "not-a-number".to_string(),
                    is_exceptional: None,
                },
            ],
        }))
        .await;
    assert!(invalid.is_error.unwrap_or(false));
    assert!(text_of(&invalid).contains("amount must match a signed 6-decimal value"));

    let listed = server
        .list_monthly_spending(Parameters(ListMonthlySpendingArgs { limit: None }))
        .await;
    let text = text_of(&listed);
    assert!(text.contains("Housing: 1050.000000 EUR"), "{text}");
    assert!(!text.contains("Dining"), "{text}");
    assert!(!text.contains("999"), "{text}");
}

#[tokio::test]
async fn set_monthly_spending_rejects_all_invalid_inputs_with_clear_messages() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);

    let cases: Vec<(SetMonthlySpendingArgs, &str)> = vec![
        (
            SetMonthlySpendingArgs {
                month: "2026-13".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                categories: vec![MonthlySpendingCategoryArg {
                    category: "Food".to_string(),
                    amount: "10".to_string(),
                    is_exceptional: None,
                }],
            },
            "month must use YYYY-MM",
        ),
        (
            SetMonthlySpendingArgs {
                month: "2026-03".to_string(),
                currency: "JPY".to_string(),
                is_complete: true,
                categories: vec![MonthlySpendingCategoryArg {
                    category: "Food".to_string(),
                    amount: "10".to_string(),
                    is_exceptional: None,
                }],
            },
            "currency must be one of: EUR, USD, GBP, CHF",
        ),
        (
            SetMonthlySpendingArgs {
                month: "2026-03".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                categories: vec![],
            },
            "categories must not be empty",
        ),
        (
            SetMonthlySpendingArgs {
                month: "2026-03".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                categories: vec![MonthlySpendingCategoryArg {
                    category: "  ".to_string(),
                    amount: "10".to_string(),
                    is_exceptional: None,
                }],
            },
            "category must not be empty",
        ),
        (
            SetMonthlySpendingArgs {
                month: "2026-03".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                categories: vec![
                    MonthlySpendingCategoryArg {
                        category: "Food".to_string(),
                        amount: "10".to_string(),
                        is_exceptional: None,
                    },
                    MonthlySpendingCategoryArg {
                        category: "food".to_string(),
                        amount: "20".to_string(),
                        is_exceptional: None,
                    },
                ],
            },
            "categories must not contain duplicates",
        ),
        (
            SetMonthlySpendingArgs {
                month: "2026-03".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                categories: vec![MonthlySpendingCategoryArg {
                    category: "Food".to_string(),
                    amount: "12.1234567".to_string(),
                    is_exceptional: None,
                }],
            },
            "amount must match a signed 6-decimal value",
        ),
    ];

    for (args, expected_error) in cases {
        let result = server.set_monthly_spending(Parameters(args)).await;
        assert!(
            result.is_error.unwrap_or(false),
            "expected error: {expected_error}"
        );
        assert!(
            text_of(&result).contains(expected_error),
            "got: {}, expected substring: {expected_error}",
            text_of(&result)
        );
    }

    // Reject float JSON amounts at deserialization level (amounts must be strings).
    let float_json = r#"{
        "month": "2026-03",
        "currency": "EUR",
        "is_complete": true,
        "categories": [{"category": "Food", "amount": 12.34}]
    }"#;
    assert!(serde_json::from_str::<SetMonthlySpendingArgs>(float_json).is_err());
}

#[tokio::test]
async fn set_monthly_spending_supports_optional_exceptional_flag_and_reads_it_back() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);

    // Senders that omit is_exceptional keep working as ordinary.
    let legacy_json = r#"{
        "month": "2026-02",
        "currency": "EUR",
        "is_complete": true,
        "categories": [
            {"category": "Housing", "amount": "1500"},
            {"category": "Taxes", "amount": "1200", "is_exceptional": true},
            {"category": "Groceries", "amount": "500", "is_exceptional": false}
        ]
    }"#;
    let args: SetMonthlySpendingArgs = serde_json::from_str(legacy_json).unwrap();
    let res = server.set_monthly_spending(Parameters(args)).await;
    assert!(!res.is_error.unwrap_or(false), "{}", text_of(&res));

    let listed = server
        .list_monthly_spending(Parameters(ListMonthlySpendingArgs { limit: None }))
        .await;
    let listed_text = text_of(&listed);
    assert!(
        listed_text.contains("- Taxes: 1200.000000 EUR [exceptional]"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("- Housing: 1500.000000 EUR\n")
            || listed_text.ends_with("- Housing: 1500.000000 EUR"),
        "{listed_text}"
    );
    assert!(!listed_text.contains("Housing: 1500.000000 EUR [exceptional]"));

    let resource = server
        .read_resource_by_uri("portfolio://spending")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents { text, .. } = &resource.contents[0] else {
        panic!("expected text contents");
    };
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    let cats = parsed["months"][0]["categories"].as_array().unwrap();
    assert_eq!(cats[0]["category"], "Housing");
    assert_eq!(cats[0]["is_exceptional"], false);
    assert_eq!(cats[1]["category"], "Taxes");
    assert_eq!(cats[1]["is_exceptional"], true);
    assert_eq!(cats[2]["category"], "Groceries");
    assert_eq!(cats[2]["is_exceptional"], false);
}

#[tokio::test]
async fn cash_runway_tool_and_resource_return_exact_decimal_results() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool.clone());

    let account_id = seed_account(&pool, "Main Bank").await;
    server
        .create_cash_movement(Parameters(CreateCashMovementArgs {
            account_id,
            currency: "EUR".to_string(),
            amount: "60000".to_string(),
            date: "2025-01-01".to_string(),
            notes: None,
        }))
        .await;

    // Empty spending -> no_spending_data
    let empty_res = server
        .read_resource_by_uri("portfolio://cash-runway")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents { text, .. } = &empty_res.contents[0] else {
        panic!("expected text contents");
    };
    let empty_json: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(empty_json["status"], "no_spending_data");
    assert_eq!(empty_json["cash_amount"], "60000");
    assert!(empty_json["all_spending"].is_null());

    // Populate the 3 complete months strictly before current UTC month (matching story example).
    let m3 = crate::SpendingMonth::current_utc().previous().unwrap();
    let m2 = m3.previous().unwrap();
    let m1 = m2.previous().unwrap();

    for (m, cats) in [
        (
            m1.as_str(),
            vec![MonthlySpendingCategoryArg {
                category: "Living".to_string(),
                amount: "2000".to_string(),
                is_exceptional: None,
            }],
        ),
        (
            m2.as_str(),
            vec![MonthlySpendingCategoryArg {
                category: "Living".to_string(),
                amount: "3000".to_string(),
                is_exceptional: None,
            }],
        ),
        (
            m3.as_str(),
            vec![
                MonthlySpendingCategoryArg {
                    category: "Living".to_string(),
                    amount: "2500".to_string(),
                    is_exceptional: Some(false),
                },
                MonthlySpendingCategoryArg {
                    category: "Taxes".to_string(),
                    amount: "1500".to_string(),
                    is_exceptional: Some(true),
                },
            ],
        ),
    ] {
        let r = server
            .set_monthly_spending(Parameters(SetMonthlySpendingArgs {
                month: m.to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                categories: cats,
            }))
            .await;
        assert!(!r.is_error.unwrap_or(false), "{}", text_of(&r));
    }

    let resource = server
        .read_resource_by_uri("portfolio://cash-runway")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents {
        text, mime_type, ..
    } = &resource.contents[0]
    else {
        panic!("expected text contents");
    };
    assert_eq!(mime_type.as_deref(), Some(RESOURCE_MIME_TYPE));
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["status"], "ok");
    assert_eq!(parsed["display_currency"], "EUR");
    assert_eq!(parsed["cash_amount"], "60000");
    assert_eq!(
        parsed["months_used"],
        serde_json::json!([m1.as_str(), m2.as_str(), m3.as_str()])
    );
    assert_eq!(parsed["is_stale"], false);
    assert_eq!(parsed["all_spending"]["average_monthly_spending"], "3000");
    assert_eq!(parsed["all_spending"]["runway_months"], 20);
    assert_eq!(parsed["all_spending"]["runway_years"], 1);
    assert_eq!(parsed["all_spending"]["runway_remaining_months"], 8);
    assert_eq!(parsed["all_spending"]["exact_months"], "20");
    assert_eq!(parsed["all_spending"]["duration"], "1 year 8 months");
    assert_eq!(
        parsed["without_exceptional"]["average_monthly_spending"],
        "2500"
    );
    assert_eq!(parsed["without_exceptional"]["runway_months"], 24);
    assert_eq!(parsed["without_exceptional"]["runway_years"], 2);
    assert_eq!(parsed["without_exceptional"]["runway_remaining_months"], 0);
    assert_eq!(parsed["without_exceptional"]["exact_months"], "24");
    assert_eq!(parsed["without_exceptional"]["duration"], "2 years");

    let tool_res = server.get_cash_runway().await;
    assert!(!tool_res.is_error.unwrap_or(false));
    let tool_text = text_of(&tool_res);
    assert!(tool_text.contains("60000.000000 EUR"), "{tool_text}");
    assert!(tool_text.contains("1 year 8 months"), "{tool_text}");
    assert!(tool_text.contains("3000.000000 EUR"), "{tool_text}");
    assert!(tool_text.contains("2 years"), "{tool_text}");
    assert!(tool_text.contains("2500.000000 EUR"), "{tool_text}");
}

// ── Monthly income tests ──────────────────────────────────────────────────────

#[tokio::test]
async fn set_and_read_back_monthly_income_via_tool_and_resource() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);

    let empty = server
        .list_monthly_income(Parameters(ListMonthlyIncomeArgs { limit: None }))
        .await;
    assert!(!empty.is_error.unwrap_or(false));
    assert_eq!(text_of(&empty), "No monthly income recorded.");

    let jan_res = server
        .set_monthly_income(Parameters(SetMonthlyIncomeArgs {
            month: "2026-01".to_string(),
            currency: "EUR".to_string(),
            is_complete: true,
            sources: vec![
                MonthlyIncomeSourceArg {
                    source: "Dividends".to_string(),
                    amount: "220.45".to_string(),
                    is_occasional: Some(false),
                },
                MonthlyIncomeSourceArg {
                    source: "Unemployment benefit".to_string(),
                    amount: "1150.00".to_string(),
                    is_occasional: None,
                },
                MonthlyIncomeSourceArg {
                    source: "Family".to_string(),
                    amount: "300.00".to_string(),
                    is_occasional: Some(true),
                },
            ],
        }))
        .await;
    assert!(!jan_res.is_error.unwrap_or(false), "{}", text_of(&jan_res));
    assert!(
        text_of(&jan_res).contains("2026-01") && text_of(&jan_res).contains("1670.450000 EUR"),
        "{}",
        text_of(&jan_res)
    );

    let feb_res = server
        .set_monthly_income(Parameters(SetMonthlyIncomeArgs {
            month: "2026-02".to_string(),
            currency: "CHF".to_string(),
            is_complete: false,
            sources: vec![MonthlyIncomeSourceArg {
                source: "Consulting".to_string(),
                amount: "850.123456".to_string(),
                is_occasional: Some(true),
            }],
        }))
        .await;
    assert!(!feb_res.is_error.unwrap_or(false), "{}", text_of(&feb_res));

    let listed = server
        .list_monthly_income(Parameters(ListMonthlyIncomeArgs { limit: None }))
        .await;
    assert!(!listed.is_error.unwrap_or(false));
    let listed_text = text_of(&listed);
    assert!(
        listed_text.contains("Monthly income (2 months):"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("2026-02 (CHF, partial) total=850.123456 CHF"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("- Consulting: 850.123456 CHF [occasional]"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("2026-01 (EUR, complete) total=1670.450000 EUR"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("- Unemployment benefit: 1150.000000 EUR"),
        "{listed_text}"
    );
    assert!(!listed_text.contains("Unemployment benefit: 1150.000000 EUR [occasional]"));
    assert!(
        listed_text.contains("- Family: 300.000000 EUR [occasional]"),
        "{listed_text}"
    );
    assert!(
        listed_text.contains("- Dividends: 220.450000 EUR"),
        "{listed_text}"
    );

    let limited = server
        .list_monthly_income(Parameters(ListMonthlyIncomeArgs { limit: Some(1) }))
        .await;
    let limited_text = text_of(&limited);
    assert!(limited_text.contains("2026-02"), "{limited_text}");
    assert!(!limited_text.contains("2026-01"), "{limited_text}");

    let resource = server
        .read_resource_by_uri("portfolio://income")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents {
        text, mime_type, ..
    } = &resource.contents[0]
    else {
        panic!("expected text contents");
    };
    assert_eq!(mime_type.as_deref(), Some(RESOURCE_MIME_TYPE));
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    let months = parsed["months"].as_array().unwrap();
    assert_eq!(months.len(), 2);
    assert_eq!(months[0]["month"], "2026-02");
    assert_eq!(months[0]["currency"], "CHF");
    assert_eq!(months[0]["is_complete"], false);
    assert_eq!(months[0]["total"], "850.123456");
    assert_eq!(months[0]["sources"][0]["source"], "Consulting");
    assert_eq!(months[0]["sources"][0]["is_occasional"], true);

    assert_eq!(months[1]["month"], "2026-01");
    assert_eq!(months[1]["total"], "1670.45");
    assert_eq!(months[1]["sources"][0]["source"], "Unemployment benefit");
    assert_eq!(months[1]["sources"][0]["is_occasional"], false);
    assert_eq!(months[1]["sources"][1]["source"], "Family");
    assert_eq!(months[1]["sources"][1]["is_occasional"], true);
    assert_eq!(months[1]["sources"][2]["source"], "Dividends");
    assert_eq!(months[1]["sources"][2]["is_occasional"], false);
}

#[tokio::test]
async fn set_monthly_income_supports_complete_zero_income_month_and_replaces_atomically() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);

    let zero_res = server
        .set_monthly_income(Parameters(SetMonthlyIncomeArgs {
            month: "2026-02".to_string(),
            currency: "EUR".to_string(),
            is_complete: true,
            sources: vec![],
        }))
        .await;
    assert!(
        !zero_res.is_error.unwrap_or(false),
        "{}",
        text_of(&zero_res)
    );
    assert!(
        text_of(&zero_res).contains("0.000000 EUR"),
        "{}",
        text_of(&zero_res)
    );

    let resource = server
        .read_resource_by_uri("portfolio://income")
        .await
        .unwrap();
    let ResourceContents::TextResourceContents { text, .. } = &resource.contents[0] else {
        panic!("expected text contents");
    };
    let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["months"].as_array().unwrap().len(), 1);
    assert_eq!(parsed["months"][0]["month"], "2026-02");
    assert_eq!(parsed["months"][0]["is_complete"], true);
    assert_eq!(parsed["months"][0]["total"], "0");
    assert_eq!(parsed["months"][0]["sources"], serde_json::json!([]));

    // Replacing 2026-02 with sources works, and an invalid update leaves it intact
    let ok_replace = server
        .set_monthly_income(Parameters(SetMonthlyIncomeArgs {
            month: "2026-02".to_string(),
            currency: "EUR".to_string(),
            is_complete: true,
            sources: vec![MonthlyIncomeSourceArg {
                source: "Dividends".to_string(),
                amount: "150".to_string(),
                is_occasional: Some(false),
            }],
        }))
        .await;
    assert!(!ok_replace.is_error.unwrap_or(false));

    let bad_replace = server
        .set_monthly_income(Parameters(SetMonthlyIncomeArgs {
            month: "2026-02".to_string(),
            currency: "EUR".to_string(),
            is_complete: false,
            sources: vec![
                MonthlyIncomeSourceArg {
                    source: "Dividends".to_string(),
                    amount: "100".to_string(),
                    is_occasional: Some(false),
                },
                MonthlyIncomeSourceArg {
                    source: "dividends".to_string(),
                    amount: "200".to_string(),
                    is_occasional: Some(true),
                },
            ],
        }))
        .await;
    assert!(bad_replace.is_error.unwrap_or(false));

    let listed = server
        .list_monthly_income(Parameters(ListMonthlyIncomeArgs { limit: None }))
        .await;
    assert!(text_of(&listed).contains("total=150.000000 EUR"));
}

#[tokio::test]
async fn set_monthly_income_rejects_all_invalid_inputs_with_clear_messages() {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool);

    let cases: Vec<(SetMonthlyIncomeArgs, &str)> = vec![
        (
            SetMonthlyIncomeArgs {
                month: "2026-13".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                sources: vec![MonthlyIncomeSourceArg {
                    source: "Dividends".to_string(),
                    amount: "100".to_string(),
                    is_occasional: None,
                }],
            },
            "month must use YYYY-MM",
        ),
        (
            SetMonthlyIncomeArgs {
                month: "2026-03".to_string(),
                currency: "JPY".to_string(),
                is_complete: true,
                sources: vec![MonthlyIncomeSourceArg {
                    source: "Dividends".to_string(),
                    amount: "100".to_string(),
                    is_occasional: None,
                }],
            },
            "currency must be one of: EUR, USD, GBP, CHF",
        ),
        (
            SetMonthlyIncomeArgs {
                month: "2026-03".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                sources: vec![MonthlyIncomeSourceArg {
                    source: "   ".to_string(),
                    amount: "100".to_string(),
                    is_occasional: None,
                }],
            },
            "source must not be empty",
        ),
        (
            SetMonthlyIncomeArgs {
                month: "2026-03".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                sources: vec![
                    MonthlyIncomeSourceArg {
                        source: "Family".to_string(),
                        amount: "100".to_string(),
                        is_occasional: Some(true),
                    },
                    MonthlyIncomeSourceArg {
                        source: " family ".to_string(),
                        amount: "50".to_string(),
                        is_occasional: Some(false),
                    },
                ],
            },
            "sources must not contain duplicates",
        ),
        (
            SetMonthlyIncomeArgs {
                month: "2026-03".to_string(),
                currency: "EUR".to_string(),
                is_complete: true,
                sources: vec![MonthlyIncomeSourceArg {
                    source: "Dividends".to_string(),
                    amount: "12.1234567".to_string(),
                    is_occasional: None,
                }],
            },
            "amount must match a signed 6-decimal value",
        ),
    ];

    for (args, expected) in cases {
        let result = server.set_monthly_income(Parameters(args)).await;
        assert!(
            result.is_error.unwrap_or(false),
            "expected error for {expected}"
        );
        assert!(
            text_of(&result).contains(expected),
            "expected {expected:?} in {:?}",
            text_of(&result)
        );
    }

    // Float JSON numbers must be rejected (amounts must be exact decimal strings)
    let float_json = r#"{
        "month": "2026-03",
        "currency": "EUR",
        "is_complete": true,
        "sources": [{"source": "Dividends", "amount": 123.45}]
    }"#;
    assert!(serde_json::from_str::<SetMonthlyIncomeArgs>(float_json).is_err());
}

#[tokio::test]
async fn set_monthly_income_supports_optional_occasional_flag_and_leaves_spending_and_runway_unchanged()
 {
    let pool = test_pool().await;
    let server = PortfolioServer::new(pool.clone());

    let account_id = seed_account(&pool, "Cash Bank").await;
    server
        .create_cash_movement(Parameters(CreateCashMovementArgs {
            account_id,
            currency: "EUR".to_string(),
            amount: "24000".to_string(),
            date: "2025-01-01".to_string(),
            notes: None,
        }))
        .await;

    let m1 = crate::SpendingMonth::current_utc().previous().unwrap();
    let spend_res = server
        .set_monthly_spending(Parameters(SetMonthlySpendingArgs {
            month: m1.as_str().to_string(),
            currency: "EUR".to_string(),
            is_complete: true,
            categories: vec![MonthlySpendingCategoryArg {
                category: "Housing".to_string(),
                amount: "2000".to_string(),
                is_exceptional: Some(false),
            }],
        }))
        .await;
    assert!(!spend_res.is_error.unwrap_or(false));

    let spending_before = server
        .read_resource_by_uri("portfolio://spending")
        .await
        .unwrap();
    let runway_before = server
        .read_resource_by_uri("portfolio://cash-runway")
        .await
        .unwrap();

    let json_payload = format!(
        r#"{{
            "month": "{}",
            "currency": "EUR",
            "is_complete": true,
            "sources": [
                {{"source": "Unemployment benefit", "amount": "1200"}},
                {{"source": "Family", "amount": "600", "is_occasional": true}}
            ]
        }}"#,
        m1.as_str()
    );
    let args: SetMonthlyIncomeArgs = serde_json::from_str(&json_payload).unwrap();
    let inc_res = server.set_monthly_income(Parameters(args)).await;
    assert!(!inc_res.is_error.unwrap_or(false), "{}", text_of(&inc_res));

    let spending_after = server
        .read_resource_by_uri("portfolio://spending")
        .await
        .unwrap();
    let runway_after = server
        .read_resource_by_uri("portfolio://cash-runway")
        .await
        .unwrap();
    assert_eq!(spending_after, spending_before);
    assert_eq!(runway_after, runway_before);
}
