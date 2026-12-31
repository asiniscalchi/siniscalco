//! Price and exchange rate history keeps real changes only, both when a refresh
//! writes a value and when migration 0009 cleans up rows written before that rule.

use std::collections::BTreeMap;
use std::str::FromStr;
use std::time::Instant;

use sqlx::SqlitePool;
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use tempfile::NamedTempFile;
use time::{Date, Duration, OffsetDateTime, macros::datetime};

use super::asset_prices::get_historical_asset_price;
use super::fx::{HistoricalFxFallback, select_historical_fx_rate};
use super::records::UTC_ISO8601_TIMESTAMP_FORMAT;
use super::{
    AssetId, AssetName, AssetSymbol, AssetType, AssetUnitPrice, CreateAssetInput, Currency, FxRate,
    UpsertAssetPriceInput, UpsertFxRateInput, create_asset, get_asset, get_latest_fx_rate,
    list_assets, replace_fx_rates, upsert_asset_price, upsert_fx_rate,
};
use crate::db::init_db;

const DEDUPE_MIGRATION: i64 = 9;
const FX_CURRENCIES: [Currency; 3] = [Currency::Usd, Currency::Gbp, Currency::Chf];

// ── Fixtures ──────────────────────────────────────────────────────────────────

/// A database as it was before the deduplication migration.
async fn legacy_pool(options: SqliteConnectOptions) -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options.foreign_keys(true))
        .await
        .unwrap();
    let mut migrator: Migrator = sqlx::migrate!("./migrations");
    migrator.migrations = migrator
        .iter()
        .filter(|migration| migration.version < DEDUPE_MIGRATION)
        .cloned()
        .collect::<Vec<_>>()
        .into();
    migrator.run(&pool).await.unwrap();
    pool
}

fn in_memory() -> SqliteConnectOptions {
    SqliteConnectOptions::from_str("sqlite::memory:").unwrap()
}

async fn migrated_pool() -> SqlitePool {
    let pool = legacy_pool(in_memory()).await;
    init_db(&pool).await.unwrap();
    pool
}

async fn new_asset(pool: &SqlitePool, symbol: &str) -> AssetId {
    create_asset(
        pool,
        CreateAssetInput {
            symbol: AssetSymbol::try_from(symbol).unwrap(),
            name: AssetName::try_from(symbol).unwrap(),
            asset_type: AssetType::Stock,
            quote_symbol: None,
            isin: None,
        },
    )
    .await
    .unwrap()
}

async fn refresh_price(
    pool: &SqlitePool,
    asset_id: AssetId,
    price: &str,
    currency: Currency,
    as_of: &str,
) {
    upsert_asset_price(
        pool,
        UpsertAssetPriceInput {
            asset_id,
            price: AssetUnitPrice::try_from(price).unwrap(),
            currency,
            as_of: as_of.to_owned(),
        },
    )
    .await
    .unwrap();
}

fn rate_input(from_currency: Currency, rate: &str) -> UpsertFxRateInput {
    UpsertFxRateInput {
        from_currency,
        to_currency: Currency::Eur,
        rate: FxRate::try_from(rate).unwrap(),
    }
}

async fn refresh_rate(pool: &SqlitePool, from_currency: Currency, rate: &str, at: &str) {
    replace_fx_rates(pool, vec![rate_input(from_currency, rate)], at)
        .await
        .unwrap();
}

async fn insert_price_row(
    pool: &SqlitePool,
    asset_id: AssetId,
    price: i64,
    currency: Currency,
    recorded_at: &str,
) -> i64 {
    sqlx::query("INSERT INTO asset_price_history (asset_id, price, currency_code, recorded_at) VALUES (?, ?, ?, ?)")
        .bind(asset_id.as_i64())
        .bind(price)
        .bind(currency.as_str())
        .bind(recorded_at)
        .execute(pool)
        .await
        .unwrap()
        .last_insert_rowid()
}

async fn insert_rate_row(
    pool: &SqlitePool,
    from_currency: Currency,
    rate: i64,
    recorded_at: &str,
) -> i64 {
    sqlx::query("INSERT INTO fx_rate_history (from_currency, to_currency, rate, recorded_at) VALUES (?, 'EUR', ?, ?)")
        .bind(from_currency.as_str())
        .bind(rate)
        .bind(recorded_at)
        .execute(pool)
        .await
        .unwrap()
        .last_insert_rowid()
}

/// (price, currency, timestamp) in the order the rows were written.
async fn price_history(pool: &SqlitePool, asset_id: AssetId) -> Vec<(i64, String, String)> {
    sqlx::query_as(
        "SELECT price, currency_code, recorded_at FROM asset_price_history WHERE asset_id = ? ORDER BY id",
    )
    .bind(asset_id.as_i64())
    .fetch_all(pool)
    .await
    .unwrap()
}

/// (rate, timestamp) in the order the rows were written.
async fn rate_history(pool: &SqlitePool, from_currency: Currency) -> Vec<(i64, String)> {
    sqlx::query_as(
        "SELECT rate, recorded_at FROM fx_rate_history WHERE from_currency = ? AND to_currency = 'EUR' ORDER BY id",
    )
    .bind(from_currency.as_str())
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn ids(pool: &SqlitePool, table: &str) -> Vec<i64> {
    sqlx::query_scalar(&format!("SELECT id FROM {table} ORDER BY id"))
        .fetch_all(pool)
        .await
        .unwrap()
}

// ── Refresh ───────────────────────────────────────────────────────────────────

#[tokio::test]
async fn price_refresh_with_the_latest_record_adds_no_history_row() {
    let pool = migrated_pool().await;
    let asset = new_asset(&pool, "VTI").await;
    let other = new_asset(&pool, "VEA").await;
    let at = "2026-01-02T10:00:00Z";

    refresh_price(&pool, asset, "90", Currency::Usd, at).await;
    sqlx::query("UPDATE asset_prices SET updated_at = '2000-01-01T00:00:00Z'")
        .execute(&pool)
        .await
        .unwrap();
    refresh_price(&pool, asset, "90", Currency::Usd, at).await;
    refresh_price(&pool, asset, "90", Currency::Usd, at).await;
    refresh_price(&pool, other, "90", Currency::Usd, at).await;

    let row = (90_000_000, "USD".to_owned(), at.to_owned());
    assert_eq!(price_history(&pool, asset).await, vec![row.clone()]);
    assert_eq!(price_history(&pool, other).await, vec![row]);
    let updated_at: String =
        sqlx::query_scalar("SELECT updated_at FROM asset_prices WHERE asset_id = ?")
            .bind(asset.as_i64())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(updated_at.as_str() > "2000-01-01T00:00:00Z");
}

#[tokio::test]
async fn price_refresh_records_every_change_of_price_currency_or_timestamp() {
    let pool = migrated_pool().await;
    let asset = new_asset(&pool, "VTI").await;
    let (first, second) = ("2026-01-02T10:00:00Z", "2026-01-02T11:00:00Z");

    refresh_price(&pool, asset, "90", Currency::Usd, first).await;
    refresh_price(&pool, asset, "91", Currency::Usd, first).await;
    refresh_price(&pool, asset, "90", Currency::Usd, first).await;
    refresh_price(&pool, asset, "90", Currency::Gbp, first).await;
    refresh_price(&pool, asset, "90", Currency::Gbp, second).await;

    assert_eq!(
        price_history(&pool, asset).await,
        vec![
            (90_000_000, "USD".to_owned(), first.to_owned()),
            (91_000_000, "USD".to_owned(), first.to_owned()),
            (90_000_000, "USD".to_owned(), first.to_owned()),
            (90_000_000, "GBP".to_owned(), first.to_owned()),
            (90_000_000, "GBP".to_owned(), second.to_owned()),
        ]
    );
}

#[tokio::test]
async fn price_older_than_the_latest_record_is_still_recorded() {
    let pool = migrated_pool().await;
    let asset = new_asset(&pool, "VTI").await;
    let (older, latest) = ("2026-01-02T10:00:00Z", "2026-01-05T10:00:00Z");

    refresh_price(&pool, asset, "90", Currency::Usd, latest).await;
    refresh_price(&pool, asset, "90", Currency::Usd, older).await;
    // The latest record is the one with the latest market timestamp, not the last written.
    refresh_price(&pool, asset, "90", Currency::Usd, latest).await;

    assert_eq!(
        price_history(&pool, asset).await,
        vec![
            (90_000_000, "USD".to_owned(), latest.to_owned()),
            (90_000_000, "USD".to_owned(), older.to_owned()),
        ]
    );
    assert!(
        get_historical_asset_price(&pool, asset, "2026-01-03")
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn unchanged_rate_refresh_adds_no_history_row_but_updates_the_current_rate() {
    let pool = migrated_pool().await;
    let (first, second) = ("2026-01-02T10:00:00Z", "2026-01-02T10:05:00Z");

    refresh_rate(&pool, Currency::Usd, "0.9", first).await;
    refresh_rate(&pool, Currency::Gbp, "0.9", first).await;
    refresh_rate(&pool, Currency::Usd, "0.9", second).await;

    let row = (900_000, first.to_owned());
    assert_eq!(rate_history(&pool, Currency::Usd).await, vec![row.clone()]);
    assert_eq!(rate_history(&pool, Currency::Gbp).await, vec![row.clone()]);
    let current = get_latest_fx_rate(&pool, Currency::Usd, Currency::Eur)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(current.updated_at, second);

    upsert_fx_rate(&pool, rate_input(Currency::Usd, "0.9"))
        .await
        .unwrap();
    let current = get_latest_fx_rate(&pool, Currency::Usd, Currency::Eur)
        .await
        .unwrap()
        .unwrap();
    assert!(current.updated_at.as_str() > second);
    // The first record of another day stays, even at the same rate.
    assert_eq!(
        rate_history(&pool, Currency::Usd).await,
        vec![row, (900_000, current.updated_at)]
    );
}

#[tokio::test]
async fn rate_refresh_records_changes_and_older_observations() {
    let pool = migrated_pool().await;
    for (rate, at) in [
        ("0.9", "2026-01-02T10:00:00Z"),
        ("0.8", "2026-01-03T10:00:00Z"),
        ("0.9", "2026-01-04T10:00:00Z"),
        // Same rate as the latest record, but observed before it: 3 January changes.
        ("0.9", "2026-01-03T12:00:00Z"),
        // Late copy of the record that precedes it, on the same day.
        ("0.9", "2026-01-02T12:00:00Z"),
    ] {
        refresh_rate(&pool, Currency::Usd, rate, at).await;
    }

    let rates: Vec<i64> = rate_history(&pool, Currency::Usd)
        .await
        .into_iter()
        .map(|(rate, _)| rate)
        .collect();
    assert_eq!(rates, vec![900_000, 800_000, 900_000, 900_000]);
}

// ── Rate lookups by UTC day ───────────────────────────────────────────────────

/// The second timestamp is already 3 January in UTC, but sorts before the third.
const RATES_WITH_AN_OFFSET: [(&str, &str); 4] = [
    ("0.8", "2026-01-01T00:00:00Z"),
    ("0.9", "2026-01-02T23:30:00-02:00"),
    ("0.9", "2026-01-02T23:45:00Z"),
    ("0.7", "2026-01-04T00:00:00Z"),
];

const SAME_RATE_ON_THREE_DAYS: [(&str, &str); 3] = [
    ("0.9", "2026-01-01T12:00:00Z"),
    ("0.9", "2026-01-02T12:00:00Z"),
    ("0.9", "2026-01-03T12:00:00Z"),
];

/// SQLite reads none of these as a date, except the first one.
const UNREADABLE_TIMESTAMPS: [(&str, &str); 6] = [
    ("0.9", "2026-01-02T10:00:00Z"),
    ("0.9", "2026-01-02T99:00:00Z"),
    ("0.9", "2026-01-02T99:00:00Z"),
    ("0.9", "not a date"),
    ("0.9", "not a date"),
    ("0.9", "not a date"),
];

async fn legacy_rates(rows: &[(&str, &str)]) -> SqlitePool {
    let pool = legacy_pool(in_memory()).await;
    for (rate, at) in rows {
        let rate = FxRate::try_from(*rate).unwrap().as_scaled_i64();
        insert_rate_row(&pool, Currency::Usd, rate, at).await;
    }
    pool
}

async fn refreshed_rates(rows: &[(&str, &str)]) -> SqlitePool {
    let pool = migrated_pool().await;
    for (rate, at) in rows {
        refresh_rate(&pool, Currency::Usd, rate, at).await;
    }
    pool
}

async fn assert_rate_on_2_january(pool: &SqlitePool, expected: &str) {
    let rate = select_historical_fx_rate(
        pool,
        Currency::Usd,
        Currency::Eur,
        "2026-01-02",
        HistoricalFxFallback::None,
    )
    .await
    .unwrap();
    assert_eq!(rate, Some(FxRate::try_from(expected).unwrap()));
}

#[tokio::test]
async fn migration_keeps_the_rate_of_a_day_next_to_a_timestamp_with_an_offset() {
    let pool = legacy_rates(&RATES_WITH_AN_OFFSET).await;
    assert_rate_on_2_january(&pool, "0.9").await;
    init_db(&pool).await.unwrap();
    assert_rate_on_2_january(&pool, "0.9").await;
}

#[tokio::test]
async fn refresh_keeps_the_rate_of_a_day_next_to_a_timestamp_with_an_offset() {
    let pool = refreshed_rates(&RATES_WITH_AN_OFFSET).await;
    assert_rate_on_2_january(&pool, "0.9").await;
}

#[tokio::test]
async fn late_rate_does_not_replace_the_last_rate_of_a_migrated_day() {
    let pool = legacy_rates(&SAME_RATE_ON_THREE_DAYS).await;
    init_db(&pool).await.unwrap();
    refresh_rate(&pool, Currency::Usd, "0.8", "2026-01-02T10:00:00Z").await;
    assert_rate_on_2_january(&pool, "0.9").await;
}

#[tokio::test]
async fn late_rate_does_not_replace_the_last_rate_of_a_refreshed_day() {
    let pool = refreshed_rates(&SAME_RATE_ON_THREE_DAYS).await;
    refresh_rate(&pool, Currency::Usd, "0.8", "2026-01-02T10:00:00Z").await;
    assert_rate_on_2_january(&pool, "0.9").await;
}

#[tokio::test]
async fn migration_keeps_rates_with_an_unreadable_timestamp() {
    let pool = legacy_rates(&UNREADABLE_TIMESTAMPS).await;
    let before = rate_history(&pool, Currency::Usd).await;
    init_db(&pool).await.unwrap();
    assert_eq!(rate_history(&pool, Currency::Usd).await, before);
}

#[tokio::test]
async fn refresh_records_rates_with_an_unreadable_timestamp() {
    let pool = refreshed_rates(&UNREADABLE_TIMESTAMPS).await;
    assert_eq!(
        rate_history(&pool, Currency::Usd).await,
        UNREADABLE_TIMESTAMPS.map(|(_, at)| (900_000, at.to_owned()))
    );
}

// ── Migration ─────────────────────────────────────────────────────────────────

#[tokio::test]
async fn migration_removes_only_redundant_rows() {
    let pool = legacy_pool(in_memory()).await;
    let asset = new_asset(&pool, "VTI").await;
    let other = new_asset(&pool, "VEA").await;
    let (t1, t2, t3) = (
        "2026-01-02T10:00:00Z",
        "2026-01-03T10:00:00Z",
        "2026-01-04T10:00:00Z",
    );

    let mut kept_prices = Vec::new();
    for (asset, price, currency, at, kept) in [
        (asset, 1, Currency::Usd, t1, true),  // first of the series
        (other, 1, Currency::Usd, t1, true),  // only record of another series
        (asset, 1, Currency::Usd, t1, false), // copy
        (asset, 2, Currency::Usd, t1, true),  // change on the same timestamp
        (asset, 1, Currency::Usd, t1, true),  // back to the previous price
        (asset, 1, Currency::Usd, t3, true),  // new timestamp, same price
        (asset, 1, Currency::Usd, t2, true),  // out of order
        (asset, 1, Currency::Usd, t2, false), // copy
        (asset, 1, Currency::Gbp, t3, true),  // other currency
        (asset, 1, Currency::Gbp, t3, false), // copy
        (asset, 1, Currency::Gbp, t3, true),  // last of the series
    ] {
        let id = insert_price_row(&pool, asset, price, currency, at).await;
        if kept {
            kept_prices.push(id);
        }
    }

    let mut kept_rates = Vec::new();
    for (currency, rate, at, kept) in [
        (Currency::Usd, 1, "2026-01-02T10:00:00Z", true), // first of the series
        (Currency::Gbp, 1, "2026-01-02T10:00:00Z", true), // first of another series
        (Currency::Usd, 1, "2026-01-02T10:05:00Z", false), // copy
        (Currency::Usd, 1, "2026-01-03T10:00:00Z", true), // same rate on a new day
        (Currency::Usd, 2, "2026-01-03T10:00:00Z", true), // change on a tied timestamp
        (Currency::Usd, 1, "2026-01-05T10:00:00Z", true), // comes back after a change
        (Currency::Usd, 2, "2026-01-04T10:00:00Z", false), // copy of the next one
        (Currency::Usd, 2, "2026-01-04T09:00:00Z", true), // out of order, first of its day
        (Currency::Usd, 1, "2026-01-06T10:00:00Z", true), // same rate on a new day
        (Currency::Usd, 1, "2026-01-07T09:00:00Z", true), // same rate on a new day
        (Currency::Usd, 1, "2026-01-07T09:30:00Z", false), // copy
        (Currency::Usd, 1, "2026-01-07T10:00:00Z", true), // last of the series
        (Currency::Gbp, 1, "2026-01-07T10:00:00Z", true), // last of another series
    ] {
        let id = insert_rate_row(&pool, currency, rate, at).await;
        if kept {
            kept_rates.push(id);
        }
    }

    init_db(&pool).await.unwrap();

    assert_eq!(ids(&pool, "asset_price_history").await, kept_prices);
    assert_eq!(ids(&pool, "fx_rate_history").await, kept_rates);
}

#[test]
fn migration_runs_inside_a_transaction() {
    let migrator: Migrator = sqlx::migrate!("./migrations");
    let migration = migrator
        .iter()
        .find(|migration| migration.version == DEDUPE_MIGRATION)
        .expect("the deduplication migration should exist");
    assert!(!migration.no_tx);
}

// ── Same answers before and after ─────────────────────────────────────────────

const ASSETS: usize = 8;
const DAYS: i64 = 60;

/// Small deterministic generator (SplitMix64), so that failures are reproducible.
struct Random(u64);

impl Random {
    fn below(&mut self, bound: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        (z ^ (z >> 31)) % bound
    }
}

struct GeneratedPrice {
    asset: usize,
    price: i64,
    currency: Currency,
    recorded_at: String,
}

struct GeneratedRate {
    currency: Currency,
    rate: i64,
    recorded_at: String,
    utc_day: Date,
}

/// (series, timestamp, id, value)
type RateRow = (&'static str, String, i64, (i64, Date));

/// Mixes the formats SQLite can read. The same instant always gets the same text.
fn timestamp(at: OffsetDateTime) -> String {
    let format = |at: OffsetDateTime| at.format(UTC_ISO8601_TIMESTAMP_FORMAT).unwrap();
    match at.hour() % 6 {
        0 => format(at - Duration::hours(2)).replace('Z', "-02:00"),
        1 => format(at + Duration::hours(5)).replace('Z', "+05:00"),
        2 => format(at).replace('Z', ".250Z"),
        _ => format(at),
    }
}

/// Copies, ties, gaps of several days, returning values and late arrivals.
/// Values come from a tiny set, so equal neighbours are frequent.
fn generate_prices(random: &mut Random, end: OffsetDateTime) -> Vec<GeneratedPrice> {
    let mut rows = Vec::new();
    for asset in 0..ASSETS {
        // Half past the hour relative to `end`: never close to the rolling 24h cutoff.
        let mut at = end - Duration::days(DAYS - asset as i64) + Duration::minutes(30);
        let (mut price, mut currency) = (1_000_000, Currency::Usd);
        while at < end {
            let mut recorded_at = at;
            match random.below(20) {
                0..=8 => {}
                9..=11 => price = 1_000_000 * (1 + random.below(3) as i64),
                12 => currency = [Currency::Usd, Currency::Gbp][random.below(2) as usize],
                13..=14 => recorded_at -= Duration::hours(random.below(72) as i64),
                15..=18 => {
                    at += Duration::hours(1 + random.below(9) as i64);
                    continue;
                }
                _ => {
                    at += Duration::days(1 + random.below(4) as i64);
                    continue;
                }
            }
            rows.push(GeneratedPrice {
                asset,
                price,
                currency,
                recorded_at: timestamp(recorded_at),
            });
        }
    }
    rows
}

/// Rates are stamped with the refresh time, so they arrive in order (ties included).
/// The order is the one of the lookups: the timestamp text, which offsets can shift.
fn generate_rates(random: &mut Random, end: OffsetDateTime) -> Vec<GeneratedRate> {
    let mut rows = Vec::new();
    for (index, currency) in FX_CURRENCIES.into_iter().enumerate() {
        let mut at = end - Duration::days(DAYS - 5 * index as i64);
        let mut rate = 900_000;
        while at < end {
            if random.below(4) == 0 {
                rate = 800_000 + 50_000 * random.below(3) as i64;
            }
            rows.push(GeneratedRate {
                currency,
                rate,
                recorded_at: timestamp(at),
                utc_day: at.date(),
            });
            at += match random.below(20) {
                0..=3 => Duration::ZERO,
                4..=18 => Duration::hours(1 + random.below(6) as i64),
                _ => Duration::days(1 + random.below(5) as i64),
            };
        }
    }
    rows.sort_by(|a, b| a.recorded_at.cmp(&b.recorded_at));
    rows
}

/// A rate that arrives after the deduplication, at any time of the period.
fn generate_late_rate(random: &mut Random, end: OffsetDateTime) -> GeneratedRate {
    let at = end - Duration::minutes(random.below(DAYS as u64 * 24 * 60) as i64);
    GeneratedRate {
        currency: FX_CURRENCIES[random.below(3) as usize],
        rate: 800_000 + 50_000 * random.below(3) as i64,
        recorded_at: timestamp(at),
        utc_day: at.date(),
    }
}

/// Accepted limit: a late rate can win over a skipped copy when it comes right before it.
/// On a day without skipped copies this happens only between timestamps with offsets.
fn precedes_a_skipped_copy(rows: &[RateRow], late: &GeneratedRate) -> bool {
    let mut series: Vec<_> = rows
        .iter()
        .filter(|row| row.0 == late.currency.as_str())
        .collect();
    series.sort_by(|a, b| (&a.1, a.2).cmp(&(&b.1, b.2)));
    let next = series.partition_point(|row| row.1 <= late.recorded_at);
    next > 0 && next < series.len() && series[next - 1].3 == series[next].3
}

/// Every historical lookup, on every day from before the first record to after the last.
async fn historical_answers(
    pool: &SqlitePool,
    assets: &[AssetId],
    end: OffsetDateTime,
) -> Vec<String> {
    let mut answers = Vec::new();
    for offset in -(DAYS + 3)..=3 {
        let day = (end + Duration::days(offset)).date().to_string();
        for asset in assets {
            let price = get_historical_asset_price(pool, *asset, &day)
                .await
                .unwrap();
            answers.push(format!("price {asset:?} {day}: {price:?}"));
        }
        for currency in FX_CURRENCIES {
            for (name, fallback) in [
                ("on or before", HistoricalFxFallback::None),
                ("or earliest later", HistoricalFxFallback::EarliestLater),
            ] {
                let rate = select_historical_fx_rate(pool, currency, Currency::Eur, &day, fallback)
                    .await
                    .unwrap();
                answers.push(format!("rate {currency:?} {day} {name}: {rate:?}"));
            }
        }
    }
    for asset in list_assets(pool).await.unwrap() {
        let single = get_asset(pool, asset.id).await.unwrap();
        for (name, asset) in [("list", asset), ("single", single)] {
            answers.push(format!(
                "24h {name} {:?}: {:?} {:?}",
                asset.id, asset.previous_close, asset.previous_close_currency
            ));
        }
    }
    answers
}

/// Ids that must survive: first, last and every record that differs from the previous one.
fn expected_survivors<S: Ord, V: PartialEq>(mut rows: Vec<(S, String, i64, V)>) -> Vec<i64> {
    rows.sort_by(|a, b| (&a.0, &a.1, a.2).cmp(&(&b.0, &b.1, b.2)));
    let mut survivors: Vec<i64> = (0..rows.len())
        .filter(|&i| {
            let is_first = i == 0 || rows[i - 1].0 != rows[i].0;
            let is_last = i + 1 == rows.len() || rows[i + 1].0 != rows[i].0;
            is_first || is_last || rows[i - 1].3 != rows[i].3
        })
        .map(|i| rows[i].2)
        .collect();
    survivors.sort_unstable();
    survivors
}

/// Rows a refresh writes when fed in this order: all but copies of the latest record.
/// Late arrivals are always written, so this can exceed what the migration keeps.
fn expected_refresh_rows<S: Ord, V: PartialEq>(rows: &[(S, String, i64, V)]) -> usize {
    let mut latest: BTreeMap<&S, (&String, &V)> = BTreeMap::new();
    let mut written = 0;
    for (series, recorded_at, _, value) in rows {
        let previous = latest.get(series);
        if previous.is_some_and(|(_, latest_value)| *latest_value == value) {
            continue;
        }
        written += 1;
        if previous.is_none_or(|(latest_at, _)| *latest_at <= recorded_at) {
            latest.insert(series, (recorded_at, value));
        }
    }
    written
}

fn assert_same_answers(before: &[String], after: &[String], scenario: &str) {
    assert_eq!(before.len(), after.len(), "{scenario}");
    for (before, after) in before.iter().zip(after) {
        assert_eq!(before, after, "{scenario}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn historical_answers_are_unchanged_by_deduplication() {
    // The 24h lookup depends on the current time, the others are checked on fixed days too.
    let mut scenarios = tokio::task::JoinSet::new();
    for end in [datetime!(2026-03-01 00:00 UTC), OffsetDateTime::now_utc()] {
        for seed in 0..4 {
            scenarios.spawn(check_historical_answers(seed, end));
        }
    }
    while let Some(result) = scenarios.join_next().await {
        result.unwrap();
    }
}

async fn check_historical_answers(seed: u64, end: OffsetDateTime) {
    let scenario = format!("seed {seed}, end {end}");
    let mut random = Random(seed);
    let prices = generate_prices(&mut random, end);
    let rates = generate_rates(&mut random, end);

    // Never deduplicated: the answers the other two must give.
    let complete = legacy_pool(in_memory()).await;
    let migrated = legacy_pool(in_memory()).await;
    let refreshed = migrated_pool().await;
    let mut assets = Vec::new();
    for index in 0..ASSETS {
        let symbol = format!("ASSET{index}");
        let asset = new_asset(&migrated, &symbol).await;
        assert_eq!(new_asset(&refreshed, &symbol).await, asset);
        assert_eq!(new_asset(&complete, &symbol).await, asset);
        assets.push(asset);
    }

    let mut price_rows = Vec::new();
    for row in &prices {
        let asset = assets[row.asset];
        let id =
            insert_price_row(&migrated, asset, row.price, row.currency, &row.recorded_at).await;
        insert_price_row(&complete, asset, row.price, row.currency, &row.recorded_at).await;
        price_rows.push((
            row.asset,
            row.recorded_at.clone(),
            id,
            (row.price, row.currency.as_str(), row.recorded_at.clone()),
        ));
        let price = (row.price / 1_000_000).to_string();
        refresh_price(&refreshed, asset, &price, row.currency, &row.recorded_at).await;
    }
    let rate_row = |row: &GeneratedRate, id: i64| -> RateRow {
        let value = (row.rate, row.utc_day);
        (row.currency.as_str(), row.recorded_at.clone(), id, value)
    };
    let mut rate_rows = Vec::new();
    for row in &rates {
        let id = insert_rate_row(&migrated, row.currency, row.rate, &row.recorded_at).await;
        insert_rate_row(&complete, row.currency, row.rate, &row.recorded_at).await;
        rate_rows.push(rate_row(row, id));
        let rate = format!("0.{:06}", row.rate);
        refresh_rate(&refreshed, row.currency, &rate, &row.recorded_at).await;
    }

    let before = historical_answers(&complete, &assets, end).await;
    init_db(&migrated).await.unwrap();
    let after = historical_answers(&migrated, &assets, end).await;
    assert_same_answers(&before, &after, &format!("migration, {scenario}"));
    let after = historical_answers(&refreshed, &assets, end).await;
    assert_same_answers(&before, &after, &format!("refresh, {scenario}"));

    for (table, rows, refresh_rows, expected) in [
        (
            "asset_price_history",
            prices.len(),
            expected_refresh_rows(&price_rows),
            expected_survivors(price_rows),
        ),
        (
            "fx_rate_history",
            rates.len(),
            expected_refresh_rows(&rate_rows),
            expected_survivors(rate_rows.clone()),
        ),
    ] {
        assert!(expected.len() < rows * 3 / 4, "{table}, {scenario}");
        assert_eq!(ids(&migrated, table).await, expected, "{table}, {scenario}");
        assert_eq!(
            ids(&refreshed, table).await.len(),
            refresh_rows,
            "{table}, {scenario}"
        );
    }

    let mut late_rates = 0;
    for _ in 0..100 {
        let late = generate_late_rate(&mut random, end);
        if precedes_a_skipped_copy(&rate_rows, &late) {
            continue;
        }
        late_rates += 1;
        let id = insert_rate_row(&complete, late.currency, late.rate, &late.recorded_at).await;
        rate_rows.push(rate_row(&late, id));
        let rate = format!("0.{:06}", late.rate);
        for pool in [&migrated, &refreshed] {
            refresh_rate(pool, late.currency, &rate, &late.recorded_at).await;
        }
    }
    assert!(late_rates > 30, "{late_rates} late rates, {scenario}");
    let expected = historical_answers(&complete, &assets, end).await;
    assert_ne!(before, expected, "{scenario}");
    let after = historical_answers(&migrated, &assets, end).await;
    assert_same_answers(&expected, &after, &format!("migration, late, {scenario}"));
    let after = historical_answers(&refreshed, &assets, end).await;
    assert_same_answers(&expected, &after, &format!("refresh, late, {scenario}"));
}

// ── Migration time ────────────────────────────────────────────────────────────

/// Run with `cargo test --release migration_time -- --ignored --nocapture`.
#[tokio::test]
#[ignore = "measurement on 700,000 price rows and 100,000 rate rows"]
async fn migration_time_on_a_large_database() {
    let file = NamedTempFile::new().unwrap();
    let pool = legacy_pool(
        SqliteConnectOptions::new()
            .filename(file.path())
            .journal_mode(SqliteJournalMode::Wal),
    )
    .await;
    for index in 0..21 {
        new_asset(&pool, &format!("ASSET{index}")).await;
    }
    // One row per asset at each refresh; the market timestamp moves every third refresh.
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 699999)
         INSERT INTO asset_price_history (asset_id, price, currency_code, recorded_at)
         SELECT 1 + i % 21, 1000000 + (i / 63) % 500, 'USD',
                strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01', '+' || (i / 63 * 15) || ' minutes')
         FROM n",
    )
    .execute(&pool)
    .await
    .unwrap();
    // Three pairs at each refresh; the rate moves every 400 refreshes.
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99999)
         INSERT INTO fx_rate_history (from_currency, to_currency, rate, recorded_at)
         SELECT CASE i % 3 WHEN 0 THEN 'USD' WHEN 1 THEN 'GBP' ELSE 'CHF' END, 'EUR',
                900000 + i / 1200,
                strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01', '+' || (i / 3 * 5) || ' minutes')
         FROM n",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(ids(&pool, "asset_price_history").await.len(), 700_000);
    assert_eq!(ids(&pool, "fx_rate_history").await.len(), 100_000);

    let started = Instant::now();
    init_db(&pool).await.unwrap();
    let elapsed = started.elapsed();

    let prices = ids(&pool, "asset_price_history").await.len();
    let rates = ids(&pool, "fx_rate_history").await.len();
    let mut sizes = Vec::new();
    for statement in ["PRAGMA wal_checkpoint(TRUNCATE)", "VACUUM"] {
        sqlx::query(statement).execute(&pool).await.unwrap();
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&pool)
            .await
            .unwrap();
        sizes.push(std::fs::metadata(file.path()).unwrap().len());
    }
    println!(
        "migrated in {elapsed:?}: {prices} price rows and {rates} rate rows left, \
         {} bytes before VACUUM, {} after",
        sizes[0], sizes[1]
    );
    assert!(prices < 240_000);
    // Per pair: 116 days, 83 changes (4 of them at midnight, already counted) and the last record.
    assert_eq!(rates, 3 * (116 + 83 - 4 + 1));
    assert!(elapsed.as_secs() < 30);
}
