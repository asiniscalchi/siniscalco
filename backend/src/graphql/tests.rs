use std::str::FromStr;

use axum::{
    Json, Router,
    body::Body,
    http::{Request, StatusCode},
    routing::get,
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tokio::net::TcpListener;
use tokio::sync::RwLock;
use tower::ServiceExt;

use super::{AppState, build_router, build_router_with_state};
use crate::{
    AccountName, AccountType, Amount, AssetName, AssetPriceRefreshConfig, AssetQuantity,
    AssetSymbol, AssetTransactionType, AssetType, AssetUnitPrice, CreateAccountInput,
    CreateAssetInput, CreateAssetTransactionInput, CreateCashMovementInput, Currency, FxRate,
    FxRefreshAvailability, FxRefreshStatus, TradeDate, UpsertAssetPriceInput, UpsertFxRateInput,
    create_account, create_asset, create_asset_transaction, create_cash_movement, init_db,
    upsert_asset_price, upsert_fx_rate,
};

// ── helpers ──────────────────────────────────────────────────────────────────

fn amt(value: &str) -> Amount {
    Amount::try_from(value).expect("amount should parse")
}

fn fx_rate(value: &str) -> FxRate {
    FxRate::try_from(value).expect("rate should parse")
}

fn account_name(value: &str) -> AccountName {
    AccountName::try_from(value).expect("account name should parse")
}

fn asset_symbol(value: &str) -> AssetSymbol {
    AssetSymbol::try_from(value).expect("asset symbol should parse")
}

fn asset_name(value: &str) -> AssetName {
    AssetName::try_from(value).expect("asset name should parse")
}

fn trade_date(value: &str) -> TradeDate {
    TradeDate::try_from(value).expect("trade date should parse")
}

async fn seed_balance(
    pool: &sqlx::SqlitePool,
    account_id: crate::AccountId,
    currency: crate::Currency,
    amount: crate::Amount,
) {
    create_cash_movement(
        pool,
        CreateCashMovementInput {
            account_id,
            currency,
            amount,
            date: trade_date("2024-01-01"),
            notes: None,
        },
    )
    .await
    .expect("balance seed should succeed");
}

async fn test_pool() -> sqlx::SqlitePool {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")
        .expect("in-memory sqlite connect options should parse")
        .foreign_keys(true);

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .expect("in-memory sqlite pool should connect");

    init_db(&pool).await.expect("schema should initialize");
    pool
}

fn no_price_config() -> AssetPriceRefreshConfig {
    AssetPriceRefreshConfig {
        refresh_interval: std::time::Duration::from_secs(60),
        coingecko_base_url: "http://127.0.0.1:1".to_string(),
        coincap_base_url: "http://127.0.0.1:1".to_string(),
        coincap_api_key: None,
        openfigi_base_url: "http://127.0.0.1:1".to_string(),
        openfigi_api_key: None,
        yahoo_finance_base_url: "http://127.0.0.1:1".to_string(),
        yahoo_finance_enabled: false,
        twelve_data_base_url: "http://127.0.0.1:1".to_string(),
        twelve_data_api_key: None,
        finnhub_base_url: "http://127.0.0.1:1".to_string(),
        finnhub_api_key: None,
        alpha_vantage_base_url: "http://127.0.0.1:1".to_string(),
        alpha_vantage_api_key: None,
        polygon_base_url: "http://127.0.0.1:1".to_string(),
        polygon_api_key: None,
        fmp_base_url: "http://127.0.0.1:1".to_string(),
        fmp_api_key: None,
        eodhd_base_url: "http://127.0.0.1:1".to_string(),
        eodhd_api_key: None,
        tiingo_base_url: "http://127.0.0.1:1".to_string(),
        tiingo_api_key: None,
        marketstack_base_url: "http://127.0.0.1:1".to_string(),
        marketstack_api_key: None,
        fcsapi_base_url: "http://127.0.0.1:1".to_string(),
        fcsapi_api_key: None,
        itick_base_url: "http://127.0.0.1:1".to_string(),
        itick_api_key: None,
    }
}

fn build_app_with_fx_status(
    pool: sqlx::SqlitePool,
    availability: FxRefreshAvailability,
    last_error: Option<&str>,
) -> Router {
    build_router_with_state(AppState {
        pool,
        fx_refresh_status: std::sync::Arc::new(RwLock::new(FxRefreshStatus {
            availability,
            last_error: last_error.map(str::to_string),
        })),
        asset_price_refresh_config: no_price_config(),
        http_client: reqwest::Client::new(),
        config_markdown: String::new(),
        web_dir: None,
        allowed_hosts: Vec::new(),
    })
}

fn build_app_with_price_config(pool: sqlx::SqlitePool, config: AssetPriceRefreshConfig) -> Router {
    build_router_with_state(AppState {
        pool,
        fx_refresh_status: std::sync::Arc::new(RwLock::new(FxRefreshStatus::available())),
        asset_price_refresh_config: config,
        http_client: reqwest::Client::new(),
        config_markdown: String::new(),
        web_dir: None,
        allowed_hosts: Vec::new(),
    })
}

async fn gql(app: Router, query: &str) -> Value {
    let body = json!({ "query": query });
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/graphql")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);

    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

async fn start_test_quote_server(payload: Value) -> String {
    let app = Router::new().route(
        "/quote",
        get(move || {
            let payload = payload.clone();
            async move { Json(payload) }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener should bind");
    let address = listener.local_addr().expect("listener should expose addr");
    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("server should run");
    });
    format!("http://{address}")
}

// ── health ────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn serves_health_route() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
}

// ── SPA static fallback ──────────────────────────────────────────────────────

fn build_app_with_web_dir(pool: sqlx::SqlitePool, web_dir: std::path::PathBuf) -> Router {
    build_router_with_state(AppState {
        pool,
        fx_refresh_status: std::sync::Arc::new(RwLock::new(FxRefreshStatus::available())),
        asset_price_refresh_config: no_price_config(),
        http_client: reqwest::Client::new(),
        config_markdown: String::new(),
        web_dir: Some(web_dir),
        allowed_hosts: Vec::new(),
    })
}

#[tokio::test]
async fn serves_spa_index_at_root() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").unwrap();

    let pool = test_pool().await;
    let app = build_app_with_web_dir(pool, dir.path().to_path_buf());

    let response = app
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], b"<html>spa</html>");
}

#[tokio::test]
async fn falls_back_to_index_for_unknown_spa_route() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").unwrap();

    let pool = test_pool().await;
    let app = build_app_with_web_dir(pool, dir.path().to_path_buf());

    let response = app
        .oneshot(
            Request::builder()
                .uri("/some/client-route")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], b"<html>spa</html>");
}

#[tokio::test]
async fn api_routes_take_precedence_over_spa() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").unwrap();

    let pool = test_pool().await;
    let app = build_app_with_web_dir(pool, dir.path().to_path_buf());

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], b"ok");
}

#[tokio::test]
async fn serves_root_level_static_assets() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").unwrap();
    std::fs::write(dir.path().join("favicon.svg"), "<svg/>").unwrap();

    let pool = test_pool().await;
    let app = build_app_with_web_dir(pool, dir.path().to_path_buf());

    let response = app
        .oneshot(
            Request::builder()
                .uri("/favicon.svg")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], b"<svg/>");
}

#[tokio::test]
async fn root_returns_404_when_web_dir_not_configured() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let response = app
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

// ── currencies ────────────────────────────────────────────────────────────────

#[tokio::test]
async fn lists_allowed_currencies() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let json = gql(app, "{ currencies }").await;

    assert_eq!(
        json["data"]["currencies"],
        json!(["CHF", "EUR", "GBP", "USD"])
    );
}

// ── assets ────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn lists_assets() {
    let pool = test_pool().await;

    create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        "{ assets { id symbol name assetType quoteSymbol isin currentPrice currentPriceCurrency currentPriceAsOf totalQuantity } }",
    )
    .await;

    let assets = &json["data"]["assets"];
    assert_eq!(assets[0]["symbol"], "AAPL");
    assert_eq!(assets[0]["name"], "Apple Inc.");
    assert_eq!(assets[0]["assetType"], "STOCK");
    assert!(assets[0]["quoteSymbol"].is_null());
    assert!(assets[0]["currentPrice"].is_null());
    assert!(assets[0]["totalQuantity"].is_null());
    assert!(assets[0]["avgCostBasis"].is_null());
    assert!(assets[0]["avgCostBasisCurrency"].is_null());
    assert!(assets[0]["convertedTotalValue"].is_null());
    assert!(assets[0]["convertedTotalValueCurrency"].is_null());
}

#[tokio::test]
async fn asset_avg_cost_basis_computed_from_buy_transactions() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::try_from("USD").unwrap(),
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(
        &pool,
        account_id,
        Currency::try_from("USD").unwrap(),
        amt("3000.000000"),
    )
    .await;

    // Buy 10 @ 100 and 10 @ 200 → avg = 150
    for (qty, price) in [("10", "100"), ("10", "200")] {
        create_asset_transaction(
            &pool,
            CreateAssetTransactionInput {
                account_id,
                asset_id,
                transaction_type: AssetTransactionType::Buy,
                trade_date: trade_date("2024-01-01"),
                quantity: AssetQuantity::try_from(qty).unwrap(),
                unit_price: AssetUnitPrice::try_from(price).unwrap(),
                currency_code: Currency::try_from("USD").unwrap(),
                notes: None,
            },
        )
        .await
        .expect("transaction insert should succeed");
    }

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "{ assets { avgCostBasis avgCostBasisCurrency } }").await;

    let asset = &json["data"]["assets"][0];
    assert_eq!(asset["avgCostBasis"], "150.000000");
    assert_eq!(asset["avgCostBasisCurrency"], "USD");
}

#[tokio::test]
async fn asset_avg_cost_basis_is_null_when_bought_in_multiple_currencies() {
    let pool = test_pool().await;

    // EUR-base account: buys AAPL once in USD and once in EUR → mixed currencies
    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Eur, amt("10000.000000")).await;

    // USD→EUR rate needed for the first buy (transaction currency USD, account base EUR)
    upsert_fx_rate(
        &pool,
        UpsertFxRateInput {
            from_currency: Currency::try_from("USD").unwrap(),
            to_currency: Currency::Eur,
            rate: FxRate::try_from("0.900000").unwrap(),
        },
    )
    .await
    .unwrap();

    // First buy in USD
    create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2024-01-01"),
            quantity: AssetQuantity::try_from("10").unwrap(),
            unit_price: AssetUnitPrice::try_from("100").unwrap(),
            currency_code: Currency::try_from("USD").unwrap(),
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    // Second buy in EUR — mixed currencies: avg_cost_basis must be null
    create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2024-06-01"),
            quantity: AssetQuantity::try_from("5").unwrap(),
            unit_price: AssetUnitPrice::try_from("95").unwrap(),
            currency_code: Currency::Eur,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "{ assets { avgCostBasis avgCostBasisCurrency } }").await;

    let asset = &json["data"]["assets"][0];
    assert!(asset["avgCostBasis"].is_null());
    assert!(asset["avgCostBasisCurrency"].is_null());
}

#[tokio::test]
async fn asset_list_single_asset_and_portfolio_agree_after_rebuying() {
    let pool = test_pool().await;
    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account insert should succeed");
    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");
    seed_balance(&pool, account_id, Currency::Eur, amt("10000")).await;
    upsert_asset_price(
        &pool,
        UpsertAssetPriceInput {
            asset_id,
            price: AssetUnitPrice::try_from("100").unwrap(),
            currency: Currency::Eur,
            as_of: "2024-12-31T00:00:00Z".to_string(),
        },
    )
    .await
    .expect("price insert should succeed");
    for (transaction_type, date, price) in [
        (AssetTransactionType::Buy, "2024-01-01", "100"),
        (AssetTransactionType::Sell, "2024-02-01", "100"),
        (AssetTransactionType::Buy, "2024-03-01", "200"),
    ] {
        create_asset_transaction(
            &pool,
            CreateAssetTransactionInput {
                account_id,
                asset_id,
                transaction_type,
                trade_date: trade_date(date),
                quantity: AssetQuantity::try_from("10").unwrap(),
                unit_price: AssetUnitPrice::try_from(price).unwrap(),
                currency_code: Currency::Eur,
                notes: None,
            },
        )
        .await
        .expect("transaction insert should succeed");
    }

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        "{ assets { avgCostBasis convertedTotalValue convertedTotalCostBasis } \
         asset(id: 1) { avgCostBasis convertedTotalValue convertedTotalCostBasis } \
         portfolio { totalGainAmount } }",
    )
    .await;

    let expected = json!({
        "avgCostBasis": "200.000000",
        "convertedTotalValue": "1000.000000",
        "convertedTotalCostBasis": "2000.000000",
    });
    assert_eq!(json["data"]["assets"][0], expected);
    assert_eq!(json["data"]["asset"], expected);
    assert_eq!(json["data"]["portfolio"]["totalGainAmount"], "-1000.000000");
}

#[tokio::test]
async fn asset_query_returns_converted_total_value_in_eur() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Eur, amt("1000.000000")).await;

    upsert_asset_price(
        &pool,
        UpsertAssetPriceInput {
            asset_id,
            price: AssetUnitPrice::try_from("120").unwrap(),
            currency: Currency::Usd,
            as_of: "2024-01-02T00:00:00Z".to_string(),
        },
    )
    .await
    .expect("price insert should succeed");

    upsert_fx_rate(
        &pool,
        UpsertFxRateInput {
            from_currency: Currency::Usd,
            to_currency: Currency::Eur,
            rate: fx_rate("0.900000"),
        },
    )
    .await
    .expect("fx rate insert should succeed");

    create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2024-01-01"),
            quantity: AssetQuantity::try_from("10").unwrap(),
            unit_price: AssetUnitPrice::try_from("100").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        "{ assets { symbol convertedTotalValue convertedTotalValueCurrency convertedTotalCostBasis convertedTotalCostBasisCurrency } }",
    )
    .await;

    let asset = &json["data"]["assets"][0];
    assert_eq!(asset["symbol"], "AAPL");
    assert_eq!(asset["convertedTotalValue"], "1080.000000");
    assert_eq!(asset["convertedTotalValueCurrency"], "EUR");
    // 10 units @ avg cost 100 USD = 1000 USD; 1000 * 0.9 = 900 EUR.
    assert_eq!(asset["convertedTotalCostBasis"], "900.000000");
    assert_eq!(asset["convertedTotalCostBasisCurrency"], "EUR");
}

#[tokio::test]
async fn creates_asset_with_normalized_fields() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let json = gql(
        app,
        r#"mutation {
            createAsset(input: {
                symbol: "  aapl  "
                name: "  Apple Inc.  "
                assetType: STOCK
                quoteSymbol: "  aapl  "
            }) { id symbol name assetType quoteSymbol }
        }"#,
    )
    .await;

    let asset = &json["data"]["createAsset"];
    assert_eq!(asset["symbol"], "AAPL");
    assert_eq!(asset["name"], "Apple Inc.");
    assert_eq!(asset["assetType"], "STOCK");
    assert_eq!(asset["quoteSymbol"], "AAPL");
}

#[tokio::test]
async fn creates_asset_and_fetches_price_immediately() {
    let server_url = start_test_quote_server(json!({
        "symbol": "AAPL",
        "price": "42.5",
        "currency": "USD"
    }))
    .await;

    let pool = test_pool().await;
    let config = AssetPriceRefreshConfig {
        coingecko_base_url: format!("{server_url}/quote"),
        ..no_price_config()
    };
    let app = build_app_with_price_config(pool, config);

    // Asset creation triggers a price refresh — we just verify the asset is created
    let json = gql(
        app,
        r#"mutation {
            createAsset(input: { symbol: "AAPL", name: "Apple Inc.", assetType: CRYPTO }) {
                id symbol
            }
        }"#,
    )
    .await;

    assert_eq!(json["data"]["createAsset"]["symbol"], "AAPL");
    assert!(json["errors"].is_null());
}

#[tokio::test]
async fn rejects_invalid_asset_creation_with_field_errors() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let json = gql(
        app,
        r#"mutation { createAsset(input: { symbol: "   ", name: "   ", assetType: STOCK }) { id } }"#,
    )
    .await;

    assert!(json["data"]["createAsset"].is_null());
    let err = &json["errors"][0];
    assert_eq!(err["message"], "Asset validation failed");
    let field_errors = &err["extensions"]["field_errors"];
    assert!(field_errors["symbol"].is_array());
    assert!(field_errors["name"].is_array());
}

#[tokio::test]
async fn rejects_duplicate_asset_symbol() {
    let pool = test_pool().await;

    create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: Some("US0378331005".to_string()),
        },
    )
    .await
    .expect("first asset insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        r#"mutation {
            createAsset(input: { symbol: "AAPL", name: "Apple Common Stock", assetType: STOCK, isin: "US0378331006" }) { id }
        }"#,
    )
    .await;

    let err = &json["errors"][0];
    assert_eq!(err["message"], "Asset validation failed");
    assert!(err["extensions"]["field_errors"]["symbol"].is_array());
}

#[tokio::test]
async fn rejects_duplicate_asset_isin() {
    let pool = test_pool().await;

    create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("VTI"),
            name: asset_name("Vanguard Total Stock Market ETF"),
            asset_type: AssetType::Etf,
            quote_symbol: None,
            isin: Some("US9229087690".to_string()),
        },
    )
    .await
    .expect("first asset insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        r#"mutation {
            createAsset(input: { symbol: "VWCE", name: "Vanguard FTSE All-World UCITS ETF", assetType: ETF, isin: "US9229087690" }) { id }
        }"#,
    )
    .await;

    let err = &json["errors"][0];
    assert_eq!(err["message"], "Asset validation failed");
    assert!(err["extensions"]["field_errors"]["isin"].is_array());
}

#[tokio::test]
async fn gets_asset_detail() {
    let pool = test_pool().await;

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ asset(id: {}) {{ id symbol name assetType createdAt updatedAt }} }}",
            asset_id.as_i64()
        ),
    )
    .await;

    let asset = &json["data"]["asset"];
    assert_eq!(asset["symbol"], "AAPL");
    assert_eq!(asset["name"], "Apple Inc.");
    assert_eq!(asset["assetType"], "STOCK");
    assert!(asset["createdAt"].is_string());
}

#[tokio::test]
async fn updates_asset() {
    let pool = test_pool().await;

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{ updateAsset(id: {}, input: {{ symbol: "AAPL", name: "Apple Inc. Updated", assetType: STOCK }}) {{ symbol name }} }}"#,
            asset_id.as_i64()
        ),
    )
    .await;

    assert_eq!(json["data"]["updateAsset"]["name"], "Apple Inc. Updated");
}

#[tokio::test]
async fn deletes_asset() {
    let pool = test_pool().await;

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!("mutation {{ deleteAsset(id: {}) }}", asset_id.as_i64()),
    )
    .await;

    assert_eq!(json["data"]["deleteAsset"], asset_id.as_i64());
}

#[tokio::test]
async fn rejects_deleting_asset_with_transactions() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("100.000000")).await;

    create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2026-03-20"),
            quantity: AssetQuantity::try_from("1").unwrap(),
            unit_price: AssetUnitPrice::try_from("100").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!("mutation {{ deleteAsset(id: {}) }}", asset_id.as_i64()),
    )
    .await;

    assert!(json["data"]["deleteAsset"].is_null());
    assert_eq!(
        json["errors"][0]["message"],
        "Asset has transactions and cannot be deleted"
    );
}

// ── fx rates ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn lists_fx_rates_for_eur() {
    let pool = test_pool().await;

    for (from_currency, rate) in [(Currency::Usd, "0.920000"), (Currency::Gbp, "1.170000")] {
        upsert_fx_rate(
            &pool,
            UpsertFxRateInput {
                from_currency,
                to_currency: Currency::Eur,
                rate: fx_rate(rate),
            },
        )
        .await
        .expect("fx rate insert should succeed");
    }

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        "{ fxRates { targetCurrency rates { currency rate } lastUpdated refreshStatus refreshError } }",
    )
    .await;

    let fx = &json["data"]["fxRates"];
    assert_eq!(fx["targetCurrency"], "EUR");
    assert_eq!(fx["refreshStatus"], "AVAILABLE");
    assert!(fx["refreshError"].is_null());
    let rates = fx["rates"].as_array().unwrap();
    assert!(
        rates
            .iter()
            .any(|r| r["currency"] == "USD" && r["rate"] == "0.92")
    );
    assert!(
        rates
            .iter()
            .any(|r| r["currency"] == "GBP" && r["rate"] == "1.17")
    );
}

#[tokio::test]
async fn returns_empty_fx_rates_when_no_eur_rates_exist() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "{ fxRates { rates { currency } } }").await;
    assert_eq!(json["data"]["fxRates"]["rates"], json!([]));
}

// ── portfolio ─────────────────────────────────────────────────────────────────

#[tokio::test]
async fn returns_portfolio_summary() {
    let pool = test_pool().await;

    let ibkr_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    for (from_currency, rate) in [(Currency::Usd, "0.920000"), (Currency::Gbp, "1.170000")] {
        upsert_fx_rate(
            &pool,
            UpsertFxRateInput {
                from_currency,
                to_currency: Currency::Eur,
                rate: fx_rate(rate),
            },
        )
        .await
        .expect("fx rate insert should succeed");
    }

    seed_balance(&pool, ibkr_id, Currency::Usd, amt("100.00")).await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        "{ portfolio { displayCurrency totalValueStatus totalValueAmount fxRefreshStatus } }",
    )
    .await;

    let p = &json["data"]["portfolio"];
    assert_eq!(p["displayCurrency"], "EUR");
    assert_eq!(p["totalValueStatus"], "OK");
    assert_eq!(p["totalValueAmount"], "92.000000");
    assert_eq!(p["fxRefreshStatus"], "AVAILABLE");
}

#[tokio::test]
async fn returns_portfolio_gain_amounts() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("1000.000000")).await;

    upsert_fx_rate(
        &pool,
        UpsertFxRateInput {
            from_currency: Currency::Usd,
            to_currency: Currency::Eur,
            rate: fx_rate("0.900000"),
        },
    )
    .await
    .expect("fx rate insert should succeed");

    upsert_asset_price(
        &pool,
        UpsertAssetPriceInput {
            asset_id,
            price: AssetUnitPrice::try_from("100.000000").unwrap(),
            currency: Currency::Usd,
            as_of: "2020-01-01T00:00:00Z".to_string(),
        },
    )
    .await
    .expect("previous price insert should succeed");

    upsert_asset_price(
        &pool,
        UpsertAssetPriceInput {
            asset_id,
            price: AssetUnitPrice::try_from("120.000000").unwrap(),
            currency: Currency::Usd,
            as_of: "2999-01-01T00:00:00Z".to_string(),
        },
    )
    .await
    .expect("current price insert should succeed");

    create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2024-01-01"),
            quantity: AssetQuantity::try_from("10.000000").unwrap(),
            unit_price: AssetUnitPrice::try_from("90.000000").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "{ portfolio { gain24hAmount totalGainAmount } }").await;

    let p = &json["data"]["portfolio"];
    assert_eq!(p["gain24hAmount"], "180.000000");
    assert_eq!(p["totalGainAmount"], "270.000000");
}

#[tokio::test]
async fn returns_empty_portfolio_summary_when_no_cash_exists() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        "{ portfolio { totalValueStatus totalValueAmount accountTotals { id } } }",
    )
    .await;

    let p = &json["data"]["portfolio"];
    assert_eq!(p["totalValueStatus"], "OK");
    assert_eq!(p["accountTotals"], json!([]));
}

#[tokio::test]
async fn returns_conversion_unavailable_portfolio_when_fx_is_missing() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("100.00")).await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "{ portfolio { totalValueStatus totalValueAmount } }").await;

    let p = &json["data"]["portfolio"];
    assert_eq!(p["totalValueStatus"], "CONVERSION_UNAVAILABLE");
    assert!(p["totalValueAmount"].is_null());
}

// ── transactions ──────────────────────────────────────────────────────────────

#[tokio::test]
async fn creates_asset_transaction() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("2000.000000")).await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{
                createTransaction(input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2026-03-20"
                    quantity: "10"
                    unitPrice: "150.00"
                    currencyCode: "USD"
                }}) {{ id accountId assetId transactionType tradeDate quantity unitPrice currencyCode }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let tx = &json["data"]["createTransaction"];
    assert_eq!(tx["transactionType"], "BUY");
    assert_eq!(tx["tradeDate"], "2026-03-20");
    assert_eq!(tx["quantity"], "10.000000");
    assert_eq!(tx["unitPrice"], "150.000000");
    assert_eq!(tx["currencyCode"], "USD");
}

#[tokio::test]
async fn lists_asset_transactions_in_trade_date_order() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("2000.000000")).await;

    for (date, qty) in [
        ("2026-03-01", "5"),
        ("2026-01-15", "10"),
        ("2026-02-20", "3"),
    ] {
        create_asset_transaction(
            &pool,
            CreateAssetTransactionInput {
                account_id,
                asset_id,
                transaction_type: AssetTransactionType::Buy,
                trade_date: trade_date(date),
                quantity: AssetQuantity::try_from(qty).unwrap(),
                unit_price: AssetUnitPrice::try_from("100").unwrap(),
                currency_code: Currency::Usd,
                notes: None,
            },
        )
        .await
        .expect("transaction insert should succeed");
    }

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ transactions(accountId: {}) {{ tradeDate }} }}",
            account_id.as_i64()
        ),
    )
    .await;

    let txs = json["data"]["transactions"].as_array().unwrap();
    assert_eq!(txs.len(), 3);
    // Should be in descending trade date order
    assert_eq!(txs[0]["tradeDate"], "2026-03-01");
    assert_eq!(txs[1]["tradeDate"], "2026-02-20");
    assert_eq!(txs[2]["tradeDate"], "2026-01-15");
}

#[tokio::test]
async fn lists_all_transactions_without_filter() {
    let pool = test_pool().await;

    for (account_name_str, currency) in [("IBKR", Currency::Usd), ("Bank", Currency::Eur)] {
        let account_id = create_account(
            &pool,
            CreateAccountInput {
                name: account_name(account_name_str),
                account_type: AccountType::Broker,
                base_currency: currency,
            },
        )
        .await
        .expect("account insert should succeed");

        seed_balance(&pool, account_id, currency, amt("100.000000")).await;

        let asset_id = create_asset(
            &pool,
            CreateAssetInput {
                symbol: asset_symbol(&format!("SYM{account_name_str}")),
                name: asset_name(&format!("Name {account_name_str}")),
                asset_type: AssetType::Stock,
                quote_symbol: None,
                isin: None,
            },
        )
        .await
        .expect("asset insert should succeed");

        create_asset_transaction(
            &pool,
            CreateAssetTransactionInput {
                account_id,
                asset_id,
                transaction_type: AssetTransactionType::Buy,
                trade_date: trade_date("2026-03-20"),
                quantity: AssetQuantity::try_from("1").unwrap(),
                unit_price: AssetUnitPrice::try_from("100").unwrap(),
                currency_code: currency,
                notes: None,
            },
        )
        .await
        .expect("transaction insert should succeed");
    }

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "{ transactions { id } }").await;

    assert_eq!(json["data"]["transactions"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn updates_asset_transaction() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("4000.000000")).await;

    let tx = create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2026-03-20"),
            quantity: AssetQuantity::try_from("10").unwrap(),
            unit_price: AssetUnitPrice::try_from("150").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2026-03-20"
                    quantity: "20"
                    unitPrice: "200.00"
                    currencyCode: "USD"
                }}) {{ quantity unitPrice }}
            }}"#,
            tx.id,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let updated = &json["data"]["updateTransaction"];
    assert_eq!(updated["quantity"], "20.000000");
    assert_eq!(updated["unitPrice"], "200.000000");
}

#[tokio::test]
async fn deletes_asset_transaction() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("100.000000")).await;

    let tx = create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2026-03-20"),
            quantity: AssetQuantity::try_from("1").unwrap(),
            unit_price: AssetUnitPrice::try_from("100").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!("mutation {{ deleteTransaction(id: {}) }}", tx.id),
    )
    .await;

    assert_eq!(json["data"]["deleteTransaction"], tx.id);
}

#[tokio::test]
async fn returns_not_found_when_deleting_missing_transaction() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "mutation { deleteTransaction(id: 999) }").await;

    assert!(json["data"]["deleteTransaction"].is_null());
    assert_eq!(json["errors"][0]["message"], "Transaction not found");
}

#[tokio::test]
async fn gets_transaction_detail() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("1000.000000")).await;

    let tx = create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2026-03-20"),
            quantity: AssetQuantity::try_from("5").unwrap(),
            unit_price: AssetUnitPrice::try_from("200").unwrap(),
            currency_code: Currency::Usd,
            notes: Some("test note".to_string()),
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ transaction(id: {}) {{ transactionType tradeDate quantity notes }} }}",
            tx.id
        ),
    )
    .await;

    let t = &json["data"]["transaction"];
    assert_eq!(t["transactionType"], "BUY");
    assert_eq!(t["tradeDate"], "2026-03-20");
    assert_eq!(t["quantity"], "5.000000");
    assert_eq!(t["notes"], "test note");
}

#[tokio::test]
async fn lists_active_positions() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("1000.000000")).await;

    create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2026-03-20"),
            quantity: AssetQuantity::try_from("10").unwrap(),
            unit_price: AssetUnitPrice::try_from("100").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ accountPositions(accountId: {}) {{ accountId assetId quantity }} }}",
            account_id.as_i64()
        ),
    )
    .await;

    let positions = json["data"]["accountPositions"].as_array().unwrap();
    assert_eq!(positions.len(), 1);
    assert_eq!(positions[0]["quantity"], "10.000000");
}

// ── accounts ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn creates_account() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let json = gql(
        app,
        r#"mutation {
            createAccount(input: { name: "IBKR", accountType: BROKER, baseCurrency: "USD" }) {
                id name accountType baseCurrency summaryStatus
            }
        }"#,
    )
    .await;

    let account = &json["data"]["createAccount"];
    assert_eq!(account["name"], "IBKR");
    assert_eq!(account["accountType"], "BROKER");
    assert_eq!(account["baseCurrency"], "USD");
    assert_eq!(account["summaryStatus"], "OK");
}

#[tokio::test]
async fn creates_crypto_account() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let json = gql(
        app,
        r#"mutation {
            createAccount(input: { name: "Ledger", accountType: CRYPTO, baseCurrency: "EUR" }) {
                accountType baseCurrency
            }
        }"#,
    )
    .await;

    assert_eq!(json["data"]["createAccount"]["accountType"], "CRYPTO");
    assert_eq!(json["data"]["createAccount"]["baseCurrency"], "EUR");
}

#[tokio::test]
async fn rejects_invalid_account_type() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let json = gql(
        app,
        r#"mutation { createAccount(input: { name: "Test", accountType: INVALID, baseCurrency: "EUR" }) { id } }"#,
    )
    .await;

    assert!(json["errors"][0]["message"].is_string());
    assert!(json["data"]["createAccount"].is_null());
}

#[tokio::test]
async fn rejects_invalid_base_currency() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);

    let json = gql(
        app,
        r#"mutation { createAccount(input: { name: "Test", accountType: BANK, baseCurrency: "XYZ" }) { id } }"#,
    )
    .await;

    assert!(json["errors"][0]["message"].is_string());
    assert!(json["data"]["createAccount"].is_null());
}

#[tokio::test]
async fn updates_account() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{ updateAccount(id: {}, input: {{ name: "Updated Name", accountType: BROKER, baseCurrency: "USD" }}) {{ name }} }}"#,
            account_id.as_i64()
        ),
    )
    .await;

    assert_eq!(json["data"]["updateAccount"]["name"], "Updated Name");
}

#[tokio::test]
async fn rejects_base_currency_change() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{ updateAccount(id: {}, input: {{ name: "IBKR", accountType: BROKER, baseCurrency: "EUR" }}) {{ id }} }}"#,
            account_id.as_i64()
        ),
    )
    .await;

    assert!(json["errors"][0]["message"].is_string());
    assert!(json["data"]["updateAccount"].is_null());
}

#[tokio::test]
async fn deletes_account() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!("mutation {{ deleteAccount(id: {}) }}", account_id.as_i64()),
    )
    .await;

    assert_eq!(json["data"]["deleteAccount"], account_id.as_i64());
}

#[tokio::test]
async fn returns_not_found_when_deleting_missing_account() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "mutation { deleteAccount(id: 999) }").await;

    assert!(json["data"]["deleteAccount"].is_null());
    assert_eq!(json["errors"][0]["message"], "Account not found");
}

#[tokio::test]
async fn lists_account_summaries_with_totals() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account insert should succeed");

    // USD balance: kept as manual cash (not affected by the BUY below)
    seed_balance(&pool, account_id, Currency::Usd, amt("20.000000")).await;

    // FX rate must be set up before the transaction so the cash impact can be computed
    upsert_fx_rate(
        &pool,
        UpsertFxRateInput {
            from_currency: Currency::Usd,
            to_currency: Currency::Eur,
            rate: fx_rate("0.500000"),
        },
    )
    .await
    .expect("fx rate insert should succeed");

    // EUR balance: covers the cost of the BUY (2 × 80 USD × 0.5 = 80 EUR); after BUY it becomes 0
    seed_balance(&pool, account_id, Currency::Eur, amt("80.000000")).await;

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("BTC"),
            name: asset_name("Bitcoin"),
            asset_type: AssetType::Crypto,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset insert should succeed");

    create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2026-03-20"),
            quantity: AssetQuantity::try_from("2").unwrap(),
            unit_price: AssetUnitPrice::try_from("80").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("transaction insert should succeed");

    upsert_asset_price(
        &pool,
        UpsertAssetPriceInput {
            asset_id,
            price: AssetUnitPrice::try_from("100").unwrap(),
            currency: Currency::Usd,
            as_of: "2026-03-22T10:00:00Z".to_string(),
        },
    )
    .await
    .expect("asset price insert should succeed");

    let app = build_router(pool);
    let json = gql(
        app,
        "{ accounts { summaryStatus cashTotalAmount assetTotalAmount totalAmount totalCurrency } }",
    )
    .await;

    // EUR balance is 0 after BUY deduction; only USD (20 × 0.5 = 10 EUR) remains in cash
    let accounts = json["data"]["accounts"].as_array().unwrap();
    assert_eq!(accounts[0]["summaryStatus"], "OK");
    assert_eq!(accounts[0]["cashTotalAmount"], "10.000000");
    assert_eq!(accounts[0]["assetTotalAmount"], "100.000000");
    assert_eq!(accounts[0]["totalAmount"], "110.000000");
    assert_eq!(accounts[0]["totalCurrency"], "EUR");
}

#[tokio::test]
async fn returns_conversion_unavailable_when_fx_rate_missing() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("12.300000")).await;

    let app = build_router(pool);
    let json = gql(
        app,
        "{ accounts { summaryStatus cashTotalAmount totalAmount totalCurrency } }",
    )
    .await;

    let accounts = json["data"]["accounts"].as_array().unwrap();
    assert_eq!(accounts[0]["summaryStatus"], "CONVERSION_UNAVAILABLE");
    assert!(accounts[0]["cashTotalAmount"].is_null());
    assert!(accounts[0]["totalAmount"].is_null());
    assert!(accounts[0]["totalCurrency"].is_null());
}

#[tokio::test]
async fn rounds_converted_account_totals() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account insert should succeed");

    for currency in [Currency::Usd, Currency::Gbp] {
        seed_balance(&pool, account_id, currency, amt("1.000000")).await;
        upsert_fx_rate(
            &pool,
            UpsertFxRateInput {
                from_currency: currency,
                to_currency: Currency::Eur,
                rate: fx_rate("0.333333"),
            },
        )
        .await
        .expect("fx rate insert should succeed");
    }

    let app = build_router(pool);
    let json = gql(
        app,
        "{ accounts { summaryStatus cashTotalAmount assetTotalAmount totalAmount } }",
    )
    .await;

    let accounts = json["data"]["accounts"].as_array().unwrap();
    assert_eq!(accounts[0]["summaryStatus"], "OK");
    assert_eq!(accounts[0]["cashTotalAmount"], "0.666666");
    assert_eq!(accounts[0]["assetTotalAmount"], "0.000000");
    assert_eq!(accounts[0]["totalAmount"], "0.666666");
}

#[tokio::test]
async fn gets_account_detail_with_balances() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("12.3")).await;

    let app = build_router(pool);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ name summaryStatus cashTotalAmount assetTotalAmount totalAmount totalCurrency balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;

    let a = &json["data"]["account"];
    assert_eq!(a["name"], "IBKR");
    assert_eq!(a["summaryStatus"], "CONVERSION_UNAVAILABLE");
    assert!(a["cashTotalAmount"].is_null());
    assert_eq!(a["assetTotalAmount"], "0.000000");
    assert!(a["totalAmount"].is_null());
    assert!(a["totalCurrency"].is_null());
    assert_eq!(a["balances"][0]["currency"], "USD");
    assert_eq!(a["balances"][0]["amount"], "12.300000");
}

#[tokio::test]
async fn returns_not_found_for_missing_account_detail() {
    let pool = test_pool().await;
    let app = build_router(pool);

    let json = gql(app, "{ account(id: 999) { name } }").await;

    assert!(json["data"]["account"].is_null());
    assert_eq!(json["errors"][0]["message"], "Account not found");
}

// ── balances ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn lists_account_balances() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    for (currency, amount) in [(Currency::Usd, "100.00"), (Currency::Eur, "50.00")] {
        seed_balance(&pool, account_id, currency, amt(amount)).await;
    }

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;

    let balances = json["data"]["account"]["balances"].as_array().unwrap();
    assert_eq!(balances.len(), 2);
}

#[tokio::test]
async fn creates_cash_movement() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    sqlx::query(
        "INSERT INTO fx_rate_history (from_currency, to_currency, rate, recorded_at)
         VALUES ('USD', 'EUR', 900000, '2025-01-16T08:00:00Z')",
    )
    .execute(&pool)
    .await
    .unwrap();
    crate::insert_portfolio_snapshot_if_missing(
        &pool,
        amt("0"),
        Currency::Eur,
        "2025-01-16T10:00:00Z",
    )
    .await
    .unwrap();

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{ createCashMovement(accountId: {}, input: {{ currency: "USD", amount: "1234.56", date: "2025-01-15" }}) {{ currency amount date }} }}"#,
            account_id.as_i64()
        ),
    )
    .await;

    let movement = &json["data"]["createCashMovement"];
    assert_eq!(movement["currency"], "USD");
    assert_eq!(movement["amount"], "1234.560000");
    assert_eq!(movement["date"], "2025-01-15");
    let snapshots = crate::list_portfolio_snapshots(&pool, Currency::Eur)
        .await
        .unwrap();
    assert_eq!(snapshots[0].total_value, amt("1111.104"));
}

#[tokio::test]
async fn rejects_invalid_amount_for_cash_movement() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{ createCashMovement(accountId: {}, input: {{ currency: "USD", amount: "not_a_number", date: "2025-01-15" }}) {{ currency }} }}"#,
            account_id.as_i64()
        ),
    )
    .await;

    assert!(json["errors"][0]["message"].is_string());
    assert!(json["data"]["createCashMovement"].is_null());
}

#[tokio::test]
async fn rejects_invalid_currency_for_cash_movement() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{ createCashMovement(accountId: {}, input: {{ currency: "XYZ", amount: "100", date: "2025-01-15" }}) {{ currency }} }}"#,
            account_id.as_i64()
        ),
    )
    .await;

    assert!(json["errors"][0]["message"].is_string());
    assert!(json["data"]["createCashMovement"].is_null());
}

#[tokio::test]
async fn cash_movements_accumulate() {
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("IBKR"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .expect("account insert should succeed");

    seed_balance(&pool, account_id, Currency::Usd, amt("100.00")).await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            r#"mutation {{ createCashMovement(accountId: {}, input: {{ currency: "USD", amount: "50.00", date: "2025-01-15" }}) {{ amount }} }}"#,
            account_id.as_i64()
        ),
    )
    .await;

    // Returns the movement amount, not the running balance
    assert_eq!(json["data"]["createCashMovement"]["amount"], "50.000000");
}

#[tokio::test]
async fn returns_not_found_when_creating_cash_movement_for_missing_account() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        r#"mutation { createCashMovement(accountId: 999, input: { currency: "USD", amount: "100", date: "2025-01-15" }) { currency } }"#,
    )
    .await;

    assert!(json["data"]["createCashMovement"].is_null());
    assert_eq!(json["errors"][0]["message"], "Account not found");
}

// ── FX-rate drift correctness tests ──────────────────────────────────────────
//
// These tests expose a correctness bug: when a transaction is deleted or
// updated after the FX rate between the transaction currency and the account
// base currency has changed, the cash-impact reversal uses the *current* live
// FX rate instead of the rate that was locked in at trade execution time.
//
// This means deleting a week-old cross-currency trade silently corrupts the
// account cash balance by the full FX-drift amount times the trade notional.
//
// Tests whose name starts with "bug_" assert the CORRECT outcome and are
// expected to FAIL until the issue is fixed. Tests whose name starts with
// "sanity_" verify scenarios the bug does not affect and must continue to PASS.
//
// The fix: store the FX rate on asset_transactions at creation time and use
// that stored rate—never the live fx_rates table—for reversals.

// ── shared setup helpers ──────────────────────────────────────────────────────

async fn setup_eur_broker_with_usd_asset(
    pool: &sqlx::SqlitePool,
    initial_eur: &str,
    usd_to_eur: &str,
) -> (crate::AccountId, crate::AssetId) {
    let account_id = create_account(
        pool,
        CreateAccountInput {
            name: account_name("Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::Eur,
        },
    )
    .await
    .expect("account should be created");

    seed_balance(pool, account_id, Currency::Eur, amt(initial_eur)).await;

    upsert_fx_rate(
        pool,
        UpsertFxRateInput {
            from_currency: Currency::Usd,
            to_currency: Currency::Eur,
            rate: fx_rate(usd_to_eur),
        },
    )
    .await
    .expect("fx rate should be set");

    let asset_id = create_asset(
        pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .expect("asset should be created");

    (account_id, asset_id)
}

async fn buy_usd(
    pool: &sqlx::SqlitePool,
    account_id: crate::AccountId,
    asset_id: crate::AssetId,
    qty: &str,
    price: &str,
) -> i64 {
    create_asset_transaction(
        pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2024-01-01"),
            quantity: AssetQuantity::try_from(qty).unwrap(),
            unit_price: AssetUnitPrice::try_from(price).unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("buy transaction should be created")
    .id
}

async fn sell_usd(
    pool: &sqlx::SqlitePool,
    account_id: crate::AccountId,
    asset_id: crate::AssetId,
    qty: &str,
    price: &str,
) -> i64 {
    create_asset_transaction(
        pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Sell,
            trade_date: trade_date("2024-01-02"),
            quantity: AssetQuantity::try_from(qty).unwrap(),
            unit_price: AssetUnitPrice::try_from(price).unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .expect("sell transaction should be created")
    .id
}

async fn set_usd_to_eur(pool: &sqlx::SqlitePool, rate: &str) {
    upsert_fx_rate(
        pool,
        UpsertFxRateInput {
            from_currency: Currency::Usd,
            to_currency: Currency::Eur,
            rate: fx_rate(rate),
        },
    )
    .await
    .expect("fx rate update should succeed");
}

async fn eur_balance_after_delete(pool: sqlx::SqlitePool, tx_id: i64, account_id: i64) -> String {
    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!("mutation {{ deleteTransaction(id: {tx_id}) }}"),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!("{{ account(id: {account_id}) {{ balances {{ currency amount }} }} }}"),
    )
    .await;

    json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or("").to_string())
        .unwrap_or_default()
}

// ── GROUP 1: DELETE + FX drift ─────────────────────────────────────────────
// All eight tests below fail because the reversal uses the live FX rate.

#[tokio::test]
async fn bug_delete_buy_after_fx_rate_increase_returns_too_much_cash() {
    // Trade: BUY 10 @ 100 USD at rate 1.0 → cost 1000 EUR → balance: 1000 EUR
    // FX moves 1.0 → 1.5 before delete.
    // Bug: reversal credits 10*100*1.5 = 1500 EUR → balance becomes 2500 EUR.
    // Correct: reversal should credit exactly 1000 EUR → balance: 2000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.500000").await;

    let balance = eur_balance_after_delete(pool, tx_id, account_id.as_i64()).await;
    assert_eq!(balance, "2000.000000");
}

#[tokio::test]
async fn bug_delete_buy_after_fx_rate_decrease_returns_too_little_cash() {
    // Trade: BUY 10 @ 100 USD at rate 1.0 → cost 1000 EUR → balance: 1000 EUR
    // FX moves 1.0 → 0.5 before delete.
    // Bug: reversal credits 10*100*0.5 = 500 EUR → balance becomes 1500 EUR.
    // Correct: reversal should credit 1000 EUR → balance: 2000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "0.500000").await;

    let balance = eur_balance_after_delete(pool, tx_id, account_id.as_i64()).await;
    assert_eq!(balance, "2000.000000");
}

#[tokio::test]
async fn bug_delete_buy_after_fx_rate_doubles_reversal_amount_is_doubled() {
    // Trade: BUY 10 @ 100 USD at rate 0.500000 → cost 500 EUR → balance: 1500 EUR
    // FX doubles: 0.5 → 1.0 before delete.
    // Bug: reversal credits 10*100*1.0 = 1000 EUR → balance becomes 2500 EUR.
    // Correct: reversal should credit 500 EUR → balance: 2000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "0.500000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.000000").await;

    let balance = eur_balance_after_delete(pool, tx_id, account_id.as_i64()).await;
    assert_eq!(balance, "2000.000000");
}

#[tokio::test]
async fn bug_delete_buy_after_large_fx_swing_produces_balance_above_initial_deposit() {
    // Initial deposit: 1000 EUR.
    // Trade: BUY 10 @ 100 USD at rate 0.500000 → cost 500 EUR → balance: 500 EUR.
    // FX moves to 2.0 (4x original rate) before delete.
    // Bug: reversal credits 10*100*2.0 = 2000 EUR → balance 2500 EUR > 1000 EUR initial.
    // Correct: balance must never exceed initial deposit after a round-trip.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "1000.000000", "0.500000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "2.000000").await;

    let balance = eur_balance_after_delete(pool, tx_id, account_id.as_i64()).await;
    // Balance must equal initial deposit: the round-trip should be a no-op.
    assert_eq!(balance, "1000.000000");
}

#[tokio::test]
async fn bug_delete_sell_after_fx_rate_increase_deducts_too_much_cash() {
    // Setup: BUY 10 @ 100 USD at 1.0 → balance: 2000 EUR.
    //        SELL 10 @ 100 USD at 1.0 → gain 1000 EUR → balance: 3000 EUR.
    // FX moves 1.0 → 1.5 before the SELL is deleted.
    // Bug: reversing the SELL = applying a BUY at 1.5 → costs 1500 EUR → balance: 1500 EUR.
    // Correct: reversing the SELL should deduct exactly 1000 EUR → balance: 2000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "3000.000000", "1.000000").await;
    buy_usd(&pool, account_id, asset_id, "10", "100").await;
    let sell_id = sell_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.500000").await;

    let balance = eur_balance_after_delete(pool, sell_id, account_id.as_i64()).await;
    assert_eq!(balance, "2000.000000");
}

#[tokio::test]
async fn bug_delete_sell_after_fx_rate_decrease_deducts_too_little_cash() {
    // Setup: BUY 10 @ 100 USD at 1.0 → balance: 2000 EUR.
    //        SELL 10 @ 100 USD at 1.0 → balance: 3000 EUR.
    // FX moves 1.0 → 0.5 before the SELL is deleted.
    // Bug: reversing at 0.5 deducts only 500 EUR → balance becomes 2500 EUR.
    // Correct: should deduct 1000 EUR → balance: 2000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "3000.000000", "1.000000").await;
    buy_usd(&pool, account_id, asset_id, "10", "100").await;
    let sell_id = sell_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "0.500000").await;

    let balance = eur_balance_after_delete(pool, sell_id, account_id.as_i64()).await;
    assert_eq!(balance, "2000.000000");
}

// Note: a CHF-base account buying USD assets is not tested here because the
// system only stores FX rates as X→EUR. USD→CHF is therefore an invalid pair
// and would be rejected at transaction creation time. The EUR-base tests
// already provide full coverage of the cross-currency delete bug.

#[tokio::test]
async fn bug_two_buys_delete_both_after_fx_change_errors_compound() {
    // Each deleted trade applies the drift independently, so n deletes = n×error.
    // BUY 10 @ 100 USD at 1.0 → −1000 EUR → balance: 2000 EUR
    // BUY  5 @ 100 USD at 1.0 → −500  EUR → balance: 1500 EUR
    // FX moves to 2.0.
    // Delete first:  reversal = 2000 EUR → balance: 3500 EUR  (should be 2500)
    // Delete second: reversal = 1000 EUR → balance: 4500 EUR  (should be 3000)
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "3000.000000", "1.000000").await;
    let tx1 = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    let tx2 = buy_usd(&pool, account_id, asset_id, "5", "100").await;
    set_usd_to_eur(&pool, "2.000000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(app, &format!("mutation {{ deleteTransaction(id: {tx1}) }}")).await;
    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(app, &format!("mutation {{ deleteTransaction(id: {tx2}) }}")).await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    assert_eq!(balance, "3000.000000");
}

// ── GROUP 2: DELETE sanity (must continue to PASS) ─────────────────────────

#[tokio::test]
async fn sanity_delete_same_currency_tx_always_restores_balance_correctly() {
    // No FX conversion: USD account, USD transaction. The bug cannot appear.
    let pool = test_pool().await;

    let account_id = create_account(
        &pool,
        CreateAccountInput {
            name: account_name("USD Broker"),
            account_type: AccountType::Broker,
            base_currency: Currency::Usd,
        },
    )
    .await
    .unwrap();

    seed_balance(&pool, account_id, Currency::Usd, amt("2000.000000")).await;

    let asset_id = create_asset(
        &pool,
        CreateAssetInput {
            symbol: asset_symbol("AAPL"),
            name: asset_name("Apple Inc."),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .unwrap();

    // BUY in the same currency as the account — no FX lookup needed.
    let tx_id = create_asset_transaction(
        &pool,
        CreateAssetTransactionInput {
            account_id,
            asset_id,
            transaction_type: AssetTransactionType::Buy,
            trade_date: trade_date("2024-01-01"),
            quantity: AssetQuantity::try_from("10").unwrap(),
            unit_price: AssetUnitPrice::try_from("100").unwrap(),
            currency_code: Currency::Usd,
            notes: None,
        },
    )
    .await
    .unwrap()
    .id;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!("mutation {{ deleteTransaction(id: {tx_id}) }}"),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "USD")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    assert_eq!(balance, "2000.000000");
}

#[tokio::test]
async fn sanity_delete_cross_currency_tx_at_unchanged_fx_rate_restores_balance_correctly() {
    // When the FX rate does not change between trade and delete, the reversal
    // is exact and the balance is fully restored.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    // No rate change between create and delete.
    let balance = eur_balance_after_delete(pool, tx_id, account_id.as_i64()).await;
    assert_eq!(balance, "2000.000000");
}

// ── GROUP 3: UPDATE + FX drift ─────────────────────────────────────────────
// Updating a transaction reverses the old cash impact and applies the new one,
// both at the *current* FX rate. When the rate has moved, the old reversal
// uses the wrong rate, corrupting the balance.

#[tokio::test]
async fn bug_update_quantity_decrease_after_fx_rate_increase_refunds_wrong_amount() {
    // Trade: BUY 10 @ 100 USD at 1.0 → cost 1000 EUR → balance: 1000 EUR.
    // FX moves to 1.5.
    // Update: reduce quantity 10 → 5 (same price, same currency).
    //   Reverse at 1.5: credit 10*100*1.5 = 1500 EUR → balance: 2500 EUR.
    //   Apply at 1.5:  debit  5*100*1.5 = 750  EUR → balance: 1750 EUR.
    // Correct (using original rate):
    //   Reverse at 1.0: credit 1000 EUR → balance: 2000 EUR.
    //   Apply at 1.0:  debit  500  EUR → balance: 1500 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.500000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-01-01"
                    quantity: "5"
                    unitPrice: "100.00"
                    currencyCode: "USD"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    assert_eq!(balance, "1500.000000");
}

#[tokio::test]
async fn bug_update_quantity_increase_after_fx_rate_decrease_deducts_wrong_amount() {
    // Trade: BUY 10 @ 100 USD at 1.0 → cost 1000 EUR → balance: 2000 EUR.
    // FX moves to 0.5.
    // Update: increase quantity 10 → 20 (same price).
    //   Reverse at 0.5: credit 10*100*0.5 = 500 EUR → balance: 2500 EUR.
    //   Apply at 0.5:  debit 20*100*0.5 = 1000 EUR → balance: 1500 EUR.
    // Correct (same-currency update uses stored rate for both operations):
    //   Reverse at stored 1.0: credit 1000 EUR → balance: 3000 EUR.
    //   Apply at stored 1.0:  debit  2000 EUR → balance: 1000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "3000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "0.500000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-01-01"
                    quantity: "20"
                    unitPrice: "100.00"
                    currencyCode: "USD"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    // Correct: reversal at stored 1.0 = +1000 EUR; re-apply at stored 1.0 = −2000 EUR → balance: 1000 EUR.
    assert_eq!(balance, "1000.000000");
}

#[tokio::test]
async fn bug_update_unit_price_after_fx_rate_change_corrupts_balance() {
    // Trade: BUY 10 @ 100 USD at 1.0 → cost 1000 EUR → balance: 1000 EUR.
    // FX moves to 2.0.
    // Update: change price 100 → 50 (same quantity).
    //   Reverse at 2.0: credit 10*100*2.0 = 2000 EUR → balance: 3000 EUR.
    //   Apply at 2.0:  debit  10*50*2.0  = 1000 EUR → balance: 2000 EUR.
    // Correct (same-currency update uses stored rate for both operations):
    //   Reverse at stored 1.0: credit 1000 EUR → balance: 2000 EUR.
    //   Apply at stored 1.0:  debit    500 EUR → balance: 1500 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "2.000000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-01-01"
                    quantity: "10"
                    unitPrice: "50.00"
                    currencyCode: "USD"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    // Correct: reversal at stored 1.0 = +1000 EUR; re-apply at stored 1.0 = −500 EUR → balance: 1500 EUR.
    assert_eq!(balance, "1500.000000");
}

#[tokio::test]
async fn sanity_update_trade_date_only_after_fx_drift_does_not_corrupt_balance() {
    // Changing only the trade date does not touch price, qty, or currency.
    // The reverse and re-apply use the same values at the same live rate,
    // so they cancel exactly — the balance is unaffected even after FX drift.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.500000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-06-01"
                    quantity: "10"
                    unitPrice: "100.00"
                    currencyCode: "USD"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    // Trade date is not a cash field; balance should be unchanged at 1000 EUR.
    assert_eq!(balance, "1000.000000");
}

#[tokio::test]
async fn bug_update_currency_from_usd_to_eur_after_fx_drift_corrupts_balance() {
    // Trade: BUY 10 @ 100 USD at 1.0 → cost 1000 EUR → balance: 1000 EUR.
    // FX moves to 1.5.
    // Update: change transaction currency USD → EUR (keep price 100).
    //   Reverse USD BUY at 1.5: credit 10*100*1.5 = 1500 EUR → balance: 2500 EUR.
    //   Apply EUR BUY at 1.0:  debit  10*100*1.0 = 1000 EUR → balance: 1500 EUR.
    // Correct: reverse at original rate 1.0 gives back 1000 EUR;
    //          apply 1000 EUR cost → net zero → balance stays at 1000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.500000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-01-01"
                    quantity: "10"
                    unitPrice: "100.00"
                    currencyCode: "EUR"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    // The cost in EUR is the same (100 EUR/share × 10), so balance should not change.
    assert_eq!(balance, "1000.000000");
}

// ── GROUP 4: UPDATE sanity (must continue to PASS) ─────────────────────────

#[tokio::test]
async fn sanity_update_notes_only_after_fx_change_does_not_corrupt_balance() {
    // When only the notes field changes, the reverse and re-apply use identical
    // price/qty/currency at the same (current) rate, so they cancel exactly.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.500000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-01-01"
                    quantity: "10"
                    unitPrice: "100.00"
                    currencyCode: "USD"
                    notes: "corrected note"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    assert_eq!(balance, "1000.000000");
}

#[tokio::test]
async fn sanity_update_with_identical_values_after_fx_change_does_not_corrupt_balance() {
    // Submitting the exact same payload as the original trade (no actual edit)
    // should be a cash no-op even after FX drift, because reverse and re-apply
    // are symmetric at the same live rate.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "2.000000").await;

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-01-01"
                    quantity: "10"
                    unitPrice: "100.00"
                    currencyCode: "USD"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    assert_eq!(balance, "1000.000000");
}

// ── GROUP 5: Compound scenarios ────────────────────────────────────────────

#[tokio::test]
async fn bug_update_then_delete_after_fx_drift_compounds_the_balance_error() {
    // Each operation (update, then delete) independently uses the live FX rate
    // for its reversal, compounding the error from the original trade rate.
    //
    // Trade: BUY 10 @ 100 USD at 1.0 → cost 1000 EUR → balance: 1000 EUR.
    // FX moves to 1.5.
    //
    // Step 1 — Update (qty 10 → 5):
    //   Reverse at 1.5: +1500 → 2500 EUR.
    //   Apply at 1.5:   −750  → 1750 EUR.  (correct would be 1500 EUR)
    //
    // Step 2 — Delete the updated tx (BUY 5 @ 100):
    //   Reverse at 1.5: +750 → 2500 EUR.   (correct would be 2000 EUR)
    //
    // Final balance 2500 EUR ≠ initial 2000 EUR.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "2000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    set_usd_to_eur(&pool, "1.500000").await;

    // Update qty 10 → 5
    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: BUY
                    tradeDate: "2024-01-01"
                    quantity: "5"
                    unitPrice: "100.00"
                    currencyCode: "USD"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;

    // Delete the updated transaction
    let balance = eur_balance_after_delete(pool, tx_id, account_id.as_i64()).await;
    assert_eq!(balance, "2000.000000");
}

#[tokio::test]
async fn bug_create_delete_round_trip_is_not_idempotent_when_fx_changes() {
    // A create followed by a delete should always be a net no-op regardless of
    // what happens to the FX rate in between.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "5000.000000", "0.800000").await;

    // Create BUY: 20 * 200 * 0.8 = 3200 EUR cost → balance: 1800 EUR.
    let tx_id = buy_usd(&pool, account_id, asset_id, "20", "200").await;

    // Simulate a week passing: FX moves significantly.
    set_usd_to_eur(&pool, "1.200000").await;

    // Delete the trade.
    let balance = eur_balance_after_delete(pool, tx_id, account_id.as_i64()).await;

    // Balance must equal the initial deposit — the round-trip is a no-op.
    assert_eq!(balance, "5000.000000");
}

#[tokio::test]
async fn bug_sequential_fx_changes_each_delete_uses_different_wrong_rate() {
    // Three trades created at the same original rate; FX drifts differently
    // before each deletion. Each reversal uses the rate at deletion time,
    // not the original trade rate.
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "6000.000000", "1.000000").await;

    // Three identical BUYs: each costs 1000 EUR → balance after all: 3000 EUR.
    let tx1 = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    let tx2 = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    let tx3 = buy_usd(&pool, account_id, asset_id, "10", "100").await;

    // Delete tx1 with rate 1.1 → reversal = 1100 EUR (should be 1000)
    set_usd_to_eur(&pool, "1.100000").await;
    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(app, &format!("mutation {{ deleteTransaction(id: {tx1}) }}")).await;

    // Delete tx2 with rate 1.5 → reversal = 1500 EUR (should be 1000)
    set_usd_to_eur(&pool, "1.500000").await;
    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(app, &format!("mutation {{ deleteTransaction(id: {tx2}) }}")).await;

    // Delete tx3 with rate 0.5 → reversal = 500 EUR (should be 1000)
    set_usd_to_eur(&pool, "0.500000").await;
    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    gql(app, &format!("mutation {{ deleteTransaction(id: {tx3}) }}")).await;

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "{{ account(id: {}) {{ balances {{ currency amount }} }} }}",
            account_id.as_i64()
        ),
    )
    .await;
    let balance = json["data"]["account"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["currency"] == "EUR")
        .map(|b| b["amount"].as_str().unwrap_or(""))
        .unwrap_or("");
    // All three trades reversed → balance should equal initial 6000 EUR.
    // Bug: reversals at 1.1, 1.5, 0.5 give 1100+1500+500=3100 surplus over the
    //      3000 EUR already remaining → balance = 3000+3100 = 6100 EUR.
    assert_eq!(balance, "6000.000000");
}

#[tokio::test]
async fn todo_graphql_create_list_update_and_delete_round_trip() {
    let pool = test_pool().await;
    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);

    let json = gql(
        app,
        r#"mutation {
            createTodo(input: { title: "Buy ROBO ETF" }) {
                id title completed
            }
        }"#,
    )
    .await;

    let todo = &json["data"]["createTodo"];
    let todo_id = todo["id"].as_i64().expect("todo id should be returned");
    assert_eq!(todo["title"], "Buy ROBO ETF");
    assert_eq!(todo["completed"], false);

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    let json = gql(
        app,
        &format!(
            "mutation {{ updateTodoCompleted(id: {todo_id}, completed: true) {{ id completed }} }}"
        ),
    )
    .await;
    assert_eq!(json["data"]["updateTodoCompleted"]["completed"], true);

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    let json = gql(app, "{ todos { id title completed } }").await;
    let todos = json["data"]["todos"]
        .as_array()
        .expect("todos should be returned");
    assert_eq!(todos.len(), 1);
    assert_eq!(todos[0]["id"], todo_id);
    assert_eq!(todos[0]["completed"], true);

    let app = build_app_with_fx_status(pool.clone(), FxRefreshAvailability::Available, None);
    let json = gql(app, &format!("mutation {{ deleteTodo(id: {todo_id}) }}")).await;
    assert_eq!(json["data"]["deleteTodo"], todo_id);

    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let json = gql(app, "{ todos { id } }").await;
    assert_eq!(
        json["data"]["todos"]
            .as_array()
            .expect("todos should be returned")
            .len(),
        0
    );
}

#[tokio::test]
async fn opening_update_graphql_surfaces_position_validation_error() {
    let pool = test_pool().await;
    let (account_id, asset_id) =
        setup_eur_broker_with_usd_asset(&pool, "3000.000000", "1.000000").await;
    let tx_id = buy_usd(&pool, account_id, asset_id, "10", "100").await;
    buy_usd(&pool, account_id, asset_id, "1", "100").await;
    let app = build_app_with_fx_status(pool, FxRefreshAvailability::Available, None);
    let response = gql(
        app,
        &format!(
            r#"mutation {{
                updateTransaction(id: {tx_id}, input: {{
                    accountId: {}
                    assetId: {}
                    transactionType: OPENING
                    tradeDate: "2024-01-01"
                    quantity: "10"
                    unitPrice: "100"
                    currencyCode: "USD"
                }}) {{ id }}
            }}"#,
            account_id.as_i64(),
            asset_id.as_i64()
        ),
    )
    .await;
    assert_eq!(
        response["errors"][0]["message"],
        "opening position can only be recorded when there is no existing position"
    );
    assert!(response["data"].is_null());
}

// ── request guard ────────────────────────────────────────────────────────────

const LAN_HOST: &str = "192.168.1.5:3000";
const CREATE_TODO: &str =
    r#"{"query":"mutation { createTodo(input: { title: \"secret-marker\" }) { id } }"}"#;
const MCP_CREATE_ACCOUNT: &str = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_account","arguments":{"name":"secret-marker","account_type":"bank","base_currency":"EUR"}}}"#;

fn build_app_with_allowed_hosts(pool: sqlx::SqlitePool, allowed_hosts: &[&str]) -> Router {
    build_router_with_state(AppState {
        pool,
        fx_refresh_status: std::sync::Arc::new(RwLock::new(FxRefreshStatus::available())),
        asset_price_refresh_config: no_price_config(),
        http_client: reqwest::Client::new(),
        config_markdown: String::new(),
        web_dir: None,
        allowed_hosts: allowed_hosts.iter().map(|host| host.to_string()).collect(),
    })
}

async fn send(
    app: &Router,
    method: &str,
    uri: &str,
    headers: &[(&str, &str)],
    body: &'static str,
) -> StatusCode {
    let mut request = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let status = response.status();
    response.into_body().collect().await.unwrap();
    status
}

async fn post_graphql(app: &Router, headers: &[(&str, &str)]) -> StatusCode {
    let headers = [&[("content-type", "application/json")], headers].concat();
    send(app, "POST", "/api/graphql", &headers, CREATE_TODO).await
}

async fn post_mcp(app: &Router, headers: &[(&str, &str)]) -> StatusCode {
    let headers = [
        &[
            ("content-type", "application/json"),
            ("accept", "application/json, text/event-stream"),
        ],
        headers,
    ]
    .concat();
    send(app, "POST", "/mcp", &headers, MCP_CREATE_ACCOUNT).await
}

async fn count_rows(pool: &sqlx::SqlitePool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn graphql_mutation_via_get_is_not_executed() {
    let pool = test_pool().await;
    let app = build_router(pool.clone());
    let uri = "/api/graphql?query=mutation%7BcreateTodo(input%3A%7Btitle%3A%22x%22%7D)%7Bid%7D%7D";

    let status = send(&app, "GET", uri, &[("host", LAN_HOST)], "").await;

    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(count_rows(&pool, "todos").await, 0);
}

#[tokio::test]
async fn graphql_rejects_non_json_content_types() {
    let pool = test_pool().await;
    let app = build_router(pool.clone());

    for content_type in [
        None,
        Some("text/plain"),
        Some("text/plain; application/json"),
        Some("application/x-www-form-urlencoded"),
        Some("multipart/form-data; boundary=x"),
        Some("application/jsonx"),
    ] {
        let mut headers = vec![("host", LAN_HOST)];
        headers.extend(content_type.map(|value| ("content-type", value)));
        let status = send(&app, "POST", "/api/graphql", &headers, CREATE_TODO).await;

        assert_eq!(
            status,
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "{content_type:?}"
        );
        assert_eq!(count_rows(&pool, "todos").await, 0, "{content_type:?}");
    }
}

#[tokio::test]
async fn graphql_accepts_json_content_type_with_parameters() {
    let pool = test_pool().await;
    let app = build_router(pool.clone());

    for content_type in ["application/json; charset=utf-8", "Application/JSON"] {
        let headers = [("host", LAN_HOST), ("content-type", content_type)];
        let status = send(&app, "POST", "/api/graphql", &headers, CREATE_TODO).await;
        assert_eq!(status, StatusCode::OK, "{content_type}");
    }
    assert_eq!(count_rows(&pool, "todos").await, 2);
}

#[tokio::test]
async fn graphql_and_mcp_reject_foreign_origins() {
    let pool = test_pool().await;
    let app = build_router(pool.clone());

    for origin in [
        "https://evil.example",
        "null",
        "",
        "http://192.168.1.5",
        "http://192.168.1.5:8080",
        "https://192.168.1.5:3000",
        "http://192.168.1.6:3000",
        "http://localhost:3000",
        "http://192.168.1.5:3000.evil.example",
        "http://192.168.1.5:3000@evil.example",
        "http://192.168.1.5:3000/",
        "http://192.168.1.5:3000/path",
        "http://user@192.168.1.5:3000",
    ] {
        let headers = [("host", LAN_HOST), ("origin", origin)];
        assert_eq!(
            post_graphql(&app, &headers).await,
            StatusCode::FORBIDDEN,
            "graphql {origin:?}"
        );
        assert_eq!(
            post_mcp(&app, &headers).await,
            StatusCode::FORBIDDEN,
            "mcp {origin:?}"
        );
    }
    assert_eq!(count_rows(&pool, "todos").await, 0);
    assert_eq!(count_rows(&pool, "accounts").await, 0);
}

#[tokio::test]
async fn origins_with_an_invalid_port_do_not_match_the_default_port() {
    let pool = test_pool().await;
    let app = build_router(pool.clone());

    for origin in [
        "http://192.168.1.5:99999",
        "http://192.168.1.5:abc",
        "http://192.168.1.5:+80",
        "http://192.168.1.5:",
    ] {
        let headers = [("host", "192.168.1.5"), ("origin", origin)];
        let status = post_graphql(&app, &headers).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "graphql {origin}");
        let status = post_mcp(&app, &headers).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "mcp {origin}");
    }
    assert_eq!(count_rows(&pool, "todos").await, 0);
    assert_eq!(count_rows(&pool, "accounts").await, 0);
}

#[tokio::test]
async fn mcp_path_variants_reject_foreign_origins() {
    let pool = test_pool().await;
    let app = build_router(pool.clone());
    let headers = [
        ("host", LAN_HOST),
        ("content-type", "application/json"),
        ("accept", "application/json, text/event-stream"),
        ("origin", "https://evil.example"),
    ];

    for uri in ["/mcp", "/mcp/", "/mcp/x"] {
        let status = send(&app, "POST", uri, &headers, MCP_CREATE_ACCOUNT).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{uri}");
    }
    assert_eq!(count_rows(&pool, "accounts").await, 0);
}

#[tokio::test]
async fn graphql_and_mcp_accept_own_origin_and_missing_origin() {
    for (host, origin) in [
        (LAN_HOST, Some("http://192.168.1.5:3000")),
        ("localhost:3000", Some("http://localhost:3000")),
        ("[fd00::5]:3000", Some("http://[fd00::5]:3000")),
        ("192.168.1.5", Some("http://192.168.1.5")),
        ("192.168.1.5:80", Some("http://192.168.1.5")),
        (LAN_HOST, None),
        ("localhost:3000", None),
    ] {
        let pool = test_pool().await;
        let app = build_router(pool.clone());
        let mut headers = vec![("host", host)];
        headers.extend(origin.map(|value| ("origin", value)));

        assert_eq!(post_graphql(&app, &headers).await, StatusCode::OK);
        assert_eq!(post_mcp(&app, &headers).await, StatusCode::OK);
        assert_eq!(count_rows(&pool, "todos").await, 1, "{host} {origin:?}");
        assert_eq!(count_rows(&pool, "accounts").await, 1, "{host} {origin:?}");
    }
}

#[tokio::test]
async fn unknown_host_names_are_refused_on_the_whole_app() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").unwrap();
    let pool = test_pool().await;
    let app = build_app_with_web_dir(pool.clone(), dir.path().to_path_buf());

    for host in [
        "evil.example",
        "evil.example:3000",
        "192.168.1.5.evil.example",
        "localhost.evil.example",
        "localhost@evil.example",
        "",
    ] {
        let headers = [("host", host)];
        for uri in [
            "/",
            "/index.html",
            "/accounts",
            "/api/health",
            "/api/config",
        ] {
            let status = send(&app, "GET", uri, &headers, "").await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{host:?} {uri}");
        }
        assert_eq!(post_graphql(&app, &headers).await, StatusCode::FORBIDDEN);
        assert_eq!(post_mcp(&app, &headers).await, StatusCode::FORBIDDEN);
    }
    assert_eq!(count_rows(&pool, "todos").await, 0);
    assert_eq!(count_rows(&pool, "accounts").await, 0);
}

#[tokio::test]
async fn ambiguous_hosts_are_refused_on_the_whole_app() {
    let app = build_app_with_allowed_hosts(test_pool().await, &["nas.local"]);

    for hosts in [
        &["localhost", "localhost"][..],
        &["localhost", "evil.example"],
        &["user@localhost"],
        &["user:password@localhost:3000"],
        &["user@nas.local"],
        &["localhost:99999"],
        &["localhost:abc"],
        &["localhost:+80"],
        &["localhost:"],
        &["[::1]:99999"],
        &["localhost:3000/path"],
    ] {
        let headers: Vec<_> = hosts.iter().map(|host| ("host", *host)).collect();
        for uri in ["/", "/api/health", "/api/config", "/mcp"] {
            let status = send(&app, "GET", uri, &headers, "").await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{hosts:?} {uri}");
        }
    }
}

#[tokio::test]
async fn absolute_form_uris_must_also_have_an_allowed_host() {
    let app = build_router(test_pool().await);

    for (authority, expected) in [
        ("evil.example", StatusCode::FORBIDDEN),
        ("user@localhost:3000", StatusCode::FORBIDDEN),
        ("localhost:99999", StatusCode::FORBIDDEN),
        ("localhost:3000", StatusCode::OK),
    ] {
        let uri = format!("http://{authority}/api/health");
        for headers in [&[("host", "localhost:3000")][..], &[]] {
            let status = send(&app, "GET", &uri, headers, "").await;
            assert_eq!(status, expected, "{uri} {headers:?}");
        }
    }
}

#[tokio::test]
async fn http_1_0_health_check_is_accepted() {
    let request = Request::builder()
        .version(axum::http::Version::HTTP_10)
        .uri("/api/health")
        .header("host", "localhost")
        .body(Body::empty())
        .unwrap();

    let response = build_router(test_pool().await)
        .oneshot(request)
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn rebinding_with_matching_origin_is_refused() {
    let pool = test_pool().await;
    let app = build_router(pool.clone());
    let headers = [
        ("host", "evil.example:3000"),
        ("origin", "http://evil.example:3000"),
    ];

    assert_eq!(post_graphql(&app, &headers).await, StatusCode::FORBIDDEN);
    assert_eq!(post_mcp(&app, &headers).await, StatusCode::FORBIDDEN);
    assert_eq!(count_rows(&pool, "todos").await, 0);
    assert_eq!(count_rows(&pool, "accounts").await, 0);
}

#[tokio::test]
async fn localhost_and_ip_hosts_need_no_configuration() {
    let app = build_router(test_pool().await);

    for host in [
        "localhost",
        "LOCALHOST:8080",
        "127.0.0.1:3000",
        "192.168.1.5",
        "192.168.1.5:10001",
        "[::1]",
        "[::1]:3000",
        "[fd00::5]:3000",
    ] {
        let status = send(&app, "GET", "/api/health", &[("host", host)], "").await;
        assert_eq!(status, StatusCode::OK, "{host}");
    }
}

#[tokio::test]
async fn configured_host_names_are_accepted() {
    let pool = test_pool().await;
    let app = build_app_with_allowed_hosts(pool.clone(), &["nas.local"]);

    for host in ["nas.local", "NAS.local:3000"] {
        let origin = format!("http://{}", host.to_lowercase());
        let headers = [("host", host), ("origin", origin.as_str())];
        assert_eq!(post_graphql(&app, &headers).await, StatusCode::OK, "{host}");
    }
    for host in ["other.local", "evil.nas.local"] {
        let status = send(&app, "GET", "/api/health", &[("host", host)], "").await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{host}");
    }
}

#[derive(Clone, Default)]
struct LogBuffer(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for LogBuffer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl LogBuffer {
    fn contents(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
    }
}

fn capture_logs() -> (LogBuffer, tracing::subscriber::DefaultGuard) {
    let logs = LogBuffer::default();
    let writer = logs.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(crate::default_log_filter())
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    (logs, tracing::subscriber::set_default(subscriber))
}

#[tokio::test]
async fn unusable_allowed_hosts_are_reported_at_startup() {
    let unusable = [
        "http://nas.local",
        "nas.local:3000",
        "nas.local/app",
        "nas local",
        "user@nas.local",
        "*.local",
    ];
    let hosts = [&unusable[..], &["good.local"]].concat();
    let pool = test_pool().await;
    // Reach the log statement once before subscribing, as explained in the test below.
    let _ = build_app_with_allowed_hosts(pool.clone(), &hosts);

    let (logs, _guard) = capture_logs();
    let app = build_app_with_allowed_hosts(pool, &hosts);

    let logs = logs.contents();
    assert_eq!(logs.matches("WARN").count(), unusable.len(), "{logs}");
    for entry in unusable {
        assert!(logs.contains(&format!("entry={entry:?}")), "{logs}");
    }
    assert!(logs.contains("without scheme, port or path"), "{logs}");
    let status = send(&app, "GET", "/api/health", &[("host", "good.local")], "").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn rejections_are_logged_without_request_contents() {
    let app = build_router(test_pool().await);
    // tracing caches whether a log statement is enabled the first time any thread reaches it, and
    // tests running in parallel have no subscriber. Reach it once now, so that installing the
    // subscriber below refreshes the cache.
    post_graphql(&app, &[("host", "evil.example")]).await;

    let (logs, _guard) = capture_logs();

    let host = ("host", LAN_HOST);
    let text = ("content-type", "text/plain");
    post_graphql(&app, &[("host", "evil.example")]).await;
    post_mcp(&app, &[host, ("origin", "https://foreign.example")]).await;
    send(&app, "POST", "/api/graphql", &[host, text], CREATE_TODO).await;
    let uri = "/api/graphql?query=secret-marker";
    send(&app, "GET", uri, &[host], "").await;

    let logs = logs.contents();
    assert_eq!(logs.matches("rejected request").count(), 4, "{logs}");
    assert!(logs.contains("evil.example"), "{logs}");
    assert!(logs.contains("https://foreign.example"), "{logs}");
    assert!(logs.contains(r#"path="/mcp""#), "{logs}");
    assert!(logs.contains(r#"path="/api/graphql""#), "{logs}");
    assert!(!logs.contains("secret-marker"), "{logs}");
}

// ── monthly spending ──────────────────────────────────────────────────────────

#[tokio::test]
async fn graphql_monthly_spending_returns_empty_list_when_none_stored() {
    let pool = test_pool().await;
    let app = build_router(pool);

    let res = gql(
        app,
        "{ monthlySpending(limit: 6) { month currency isComplete total categories { category amount } } }",
    )
    .await;

    assert!(res["errors"].is_null(), "{res}");
    assert_eq!(res["data"]["monthlySpending"], json!([]));
}

#[tokio::test]
async fn graphql_monthly_spending_returns_recent_months_with_exact_decimals_and_limit() {
    let pool = test_pool().await;

    for (month, currency, is_complete, categories) in [
        ("2026-01", Currency::Eur, true, vec![("Housing", "900.00")]),
        (
            "2026-02",
            Currency::Chf,
            true,
            vec![("Groceries", "420.50"), ("Refunds", "-20.50")],
        ),
        (
            "2026-03",
            Currency::Eur,
            false,
            vec![("Housing", "950.25"), ("Dining", "120.123456")],
        ),
    ] {
        crate::set_monthly_spending(
            &pool,
            crate::SetMonthlySpendingInput {
                month: crate::SpendingMonth::try_from(month).unwrap(),
                currency,
                is_complete,
                categories: categories
                    .into_iter()
                    .map(|(category, amount)| crate::MonthlySpendingCategoryInput {
                        category: category.to_string(),
                        amount: amt(amount),
                        is_exceptional: false,
                    })
                    .collect(),
            },
        )
        .await
        .unwrap();
    }

    let app = build_router(pool.clone());
    let res = gql(
        app,
        "{ monthlySpending(limit: 2) { month currency isComplete total categories { category amount } } }",
    )
    .await;

    assert!(res["errors"].is_null(), "{res}");
    assert_eq!(
        res["data"]["monthlySpending"],
        json!([
            {
                "month": "2026-03",
                "currency": "EUR",
                "isComplete": false,
                "total": "1070.373456",
                "categories": [
                    { "category": "Housing", "amount": "950.250000" },
                    { "category": "Dining", "amount": "120.123456" }
                ]
            },
            {
                "month": "2026-02",
                "currency": "CHF",
                "isComplete": true,
                "total": "400.000000",
                "categories": [
                    { "category": "Groceries", "amount": "420.500000" },
                    { "category": "Refunds", "amount": "-20.500000" }
                ]
            }
        ])
    );

    let app = build_router(pool);
    let invalid = gql(app, "{ monthlySpending(limit: 0) { month } }").await;
    assert_eq!(
        invalid["errors"][0]["message"],
        json!("limit must be positive")
    );
}

#[tokio::test]
async fn graphql_monthly_spending_exposes_is_exceptional_flag() {
    let pool = test_pool().await;

    crate::set_monthly_spending(
        &pool,
        crate::SetMonthlySpendingInput {
            month: crate::SpendingMonth::try_from("2026-03").unwrap(),
            currency: Currency::Eur,
            is_complete: true,
            categories: vec![
                crate::MonthlySpendingCategoryInput {
                    category: "Housing".to_string(),
                    amount: amt("1500.00"),
                    is_exceptional: false,
                },
                crate::MonthlySpendingCategoryInput {
                    category: "Taxes".to_string(),
                    amount: amt("1200.00"),
                    is_exceptional: true,
                },
            ],
        },
    )
    .await
    .unwrap();

    let app = build_router(pool);
    let res = gql(
        app,
        "{ monthlySpending(limit: 1) { month categories { category amount isExceptional } } }",
    )
    .await;

    assert!(res["errors"].is_null(), "{res}");
    assert_eq!(
        res["data"]["monthlySpending"],
        json!([
            {
                "month": "2026-03",
                "categories": [
                    { "category": "Housing", "amount": "1500.000000", "isExceptional": false },
                    { "category": "Taxes", "amount": "1200.000000", "isExceptional": true }
                ]
            }
        ])
    );
}

#[tokio::test]
async fn graphql_cash_runway_returns_ready_and_unavailable_states_with_exact_decimals() {
    let pool = test_pool().await;

    let account_id = crate::create_account(
        &pool,
        crate::CreateAccountInput {
            name: crate::AccountName::try_from("Main Bank").unwrap(),
            account_type: crate::AccountType::Bank,
            base_currency: Currency::Eur,
        },
    )
    .await
    .unwrap();
    crate::create_cash_movement(
        &pool,
        crate::CreateCashMovementInput {
            account_id,
            currency: Currency::Eur,
            amount: amt("60000"),
            date: crate::TradeDate::try_from("2025-01-01").unwrap(),
            notes: None,
        },
    )
    .await
    .unwrap();

    let query = "{ cashRunway { status displayCurrency cashAmount monthsUsed isStale allSpending { averageMonthlySpending runwayMonths runwayYears runwayRemainingMonths exactMonths } withoutExceptional { averageMonthlySpending runwayMonths runwayYears runwayRemainingMonths exactMonths } } }";

    // No spending stored yet -> NO_SPENDING_DATA
    let empty_res = gql(build_router(pool.clone()), query).await;
    assert!(empty_res["errors"].is_null(), "{empty_res}");
    assert_eq!(
        empty_res["data"]["cashRunway"],
        json!({
            "status": "NO_SPENDING_DATA",
            "displayCurrency": "EUR",
            "cashAmount": "60000.000000",
            "monthsUsed": [],
            "isStale": false,
            "allSpending": null,
            "withoutExceptional": null
        })
    );

    // Populate the 3 complete months immediately before the current UTC month.
    let m3 = crate::SpendingMonth::current_utc().previous().unwrap();
    let m2 = m3.previous().unwrap();
    let m1 = m2.previous().unwrap();

    for (m, cats) in [
        (&m1, vec![("Living", "2000", false)]),
        (&m2, vec![("Living", "3000", false)]),
        (
            &m3,
            vec![("Living", "2500", false), ("Taxes", "1500", true)],
        ),
    ] {
        crate::set_monthly_spending(
            &pool,
            crate::SetMonthlySpendingInput {
                month: m.clone(),
                currency: Currency::Eur,
                is_complete: true,
                categories: cats
                    .into_iter()
                    .map(
                        |(category, amount, is_exceptional)| crate::MonthlySpendingCategoryInput {
                            category: category.to_string(),
                            amount: amt(amount),
                            is_exceptional,
                        },
                    )
                    .collect(),
            },
        )
        .await
        .unwrap();
    }

    let ok_res = gql(build_router(pool), query).await;
    assert!(ok_res["errors"].is_null(), "{ok_res}");
    assert_eq!(
        ok_res["data"]["cashRunway"],
        json!({
            "status": "OK",
            "displayCurrency": "EUR",
            "cashAmount": "60000.000000",
            "monthsUsed": [m1.as_str(), m2.as_str(), m3.as_str()],
            "isStale": false,
            "allSpending": {
                "averageMonthlySpending": "3000.000000",
                "runwayMonths": 20,
                "runwayYears": 1,
                "runwayRemainingMonths": 8,
                "exactMonths": "20.000000"
            },
            "withoutExceptional": {
                "averageMonthlySpending": "2500.000000",
                "runwayMonths": 24,
                "runwayYears": 2,
                "runwayRemainingMonths": 0,
                "exactMonths": "24.000000"
            }
        })
    );
}

#[tokio::test]
async fn graphql_monthly_income_returns_empty_list_when_none_stored() {
    let pool = test_pool().await;
    let app = build_router(pool);

    let res = gql(
        app,
        "{ monthlyIncome(limit: 6) { month currency isComplete total sources { source amount isOccasional } } }",
    )
    .await;

    assert!(res["errors"].is_null(), "{res}");
    assert_eq!(res["data"]["monthlyIncome"], json!([]));
}

#[tokio::test]
async fn graphql_monthly_income_returns_recent_months_with_exact_decimals_occasional_flag_zero_income_and_limit()
 {
    let pool = test_pool().await;

    crate::set_monthly_income(
        &pool,
        crate::SetMonthlyIncomeInput {
            month: crate::SpendingMonth::try_from("2026-01").unwrap(),
            currency: Currency::Eur,
            is_complete: true,
            sources: vec![],
        },
    )
    .await
    .unwrap();

    crate::set_monthly_income(
        &pool,
        crate::SetMonthlyIncomeInput {
            month: crate::SpendingMonth::try_from("2026-02").unwrap(),
            currency: Currency::Eur,
            is_complete: true,
            sources: vec![
                crate::MonthlyIncomeSourceInput {
                    source: "Dividends".to_string(),
                    amount: amt("220.45"),
                    is_occasional: false,
                },
                crate::MonthlyIncomeSourceInput {
                    source: "Unemployment benefit".to_string(),
                    amount: amt("1150.00"),
                    is_occasional: false,
                },
                crate::MonthlyIncomeSourceInput {
                    source: "Family".to_string(),
                    amount: amt("500.00"),
                    is_occasional: true,
                },
            ],
        },
    )
    .await
    .unwrap();

    crate::set_monthly_income(
        &pool,
        crate::SetMonthlyIncomeInput {
            month: crate::SpendingMonth::try_from("2026-03").unwrap(),
            currency: Currency::Chf,
            is_complete: false,
            sources: vec![crate::MonthlyIncomeSourceInput {
                source: "Consulting".to_string(),
                amount: amt("800.123456"),
                is_occasional: true,
            }],
        },
    )
    .await
    .unwrap();

    let all_res = gql(
        build_router(pool.clone()),
        "{ monthlyIncome { month currency isComplete total sources { source amount isOccasional } } }",
    )
    .await;
    assert!(all_res["errors"].is_null(), "{all_res}");
    assert_eq!(
        all_res["data"]["monthlyIncome"],
        json!([
            {
                "month": "2026-03",
                "currency": "CHF",
                "isComplete": false,
                "total": "800.123456",
                "sources": [
                    { "source": "Consulting", "amount": "800.123456", "isOccasional": true }
                ]
            },
            {
                "month": "2026-02",
                "currency": "EUR",
                "isComplete": true,
                "total": "1870.450000",
                "sources": [
                    { "source": "Unemployment benefit", "amount": "1150.000000", "isOccasional": false },
                    { "source": "Family", "amount": "500.000000", "isOccasional": true },
                    { "source": "Dividends", "amount": "220.450000", "isOccasional": false }
                ]
            },
            {
                "month": "2026-01",
                "currency": "EUR",
                "isComplete": true,
                "total": "0.000000",
                "sources": []
            }
        ])
    );

    let limited = gql(
        build_router(pool.clone()),
        "{ monthlyIncome(limit: 2) { month total } }",
    )
    .await;
    assert!(limited["errors"].is_null(), "{limited}");
    assert_eq!(
        limited["data"]["monthlyIncome"],
        json!([
            { "month": "2026-03", "total": "800.123456" },
            { "month": "2026-02", "total": "1870.450000" }
        ])
    );

    let invalid = gql(build_router(pool), "{ monthlyIncome(limit: 0) { month } }").await;
    assert_eq!(
        invalid["errors"][0]["message"],
        json!("limit must be positive")
    );
}
