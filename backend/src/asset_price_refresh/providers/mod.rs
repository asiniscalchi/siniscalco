pub mod alpha_vantage;
pub mod coincap;
pub mod coingecko;
pub mod eodhd;
pub mod fcsapi;
pub mod finnhub;
pub mod fmp;
pub mod itick;
pub mod marketstack;
pub mod openfigi;
pub mod polygon;
pub mod tiingo;
pub mod twelve_data;
pub mod yahoo;

pub use alpha_vantage::{AlphaVantageProvider, fetch_alpha_vantage_quote};
pub use coincap::CoinCapProvider;
pub use coingecko::{CoinGeckoProvider, fetch_coingecko_quote};
pub use eodhd::{EodhdProvider, fetch_eodhd_quote};
pub use fcsapi::FcsApiProvider;
pub use finnhub::{FinnhubProvider, fetch_finnhub_quote};
pub use fmp::{FmpProvider, fetch_fmp_quote};
pub use itick::ITickProvider;
pub use marketstack::{MarketstackProvider, fetch_marketstack_quote};
pub use openfigi::fetch_openfigi_tickers;
pub use polygon::{PolygonProvider, fetch_polygon_quote};
pub use tiingo::{TiingoProvider, fetch_tiingo_quote};
pub use twelve_data::{TwelveDataProvider, fetch_twelve_data_quote};
pub use yahoo::YahooFinanceProvider;

use reqwest::Client;
use serde::de::DeserializeOwned;

use crate::Currency;

use super::{AssetPriceRefreshError, AssetQuote};

pub(super) async fn fetch_json<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<T, AssetPriceRefreshError> {
    let response = request.send().await.map_err(|error| {
        AssetPriceRefreshError::Provider(format!("asset price refresh failed: {error}"))
    })?;

    if !response.status().is_success() {
        return Err(AssetPriceRefreshError::Provider(format!(
            "asset price refresh failed: provider returned status {}",
            response.status()
        )));
    }

    response.json::<T>().await.map_err(|error| {
        AssetPriceRefreshError::Provider(format!("asset price refresh failed: {error}"))
    })
}

#[async_trait::async_trait]
pub trait QuoteProvider: Send + Sync {
    fn name(&self) -> &'static str;
    fn base_url(&self) -> &str;
    async fn fetch_quote(
        &self,
        client: &Client,
        symbol: &str,
    ) -> Result<AssetQuote, AssetPriceRefreshError>;
}

/// Parses a currency code returned by a provider. Codes are case-sensitive:
/// `GBP` is pounds, `GBp` is pence.
fn parse_quote_currency(
    code: Option<&str>,
    symbol: &str,
) -> Result<Currency, AssetPriceRefreshError> {
    let code = code.ok_or_else(|| {
        AssetPriceRefreshError::Provider(format!(
            "asset price refresh failed: provider response missing currency for symbol {symbol}"
        ))
    })?;

    Currency::try_from(code).map_err(|_| {
        AssetPriceRefreshError::Provider(format!(
            "asset price refresh failed: unsupported currency {code} for symbol {symbol}"
        ))
    })
}

/// Infers the price currency from the exchange suffix in a symbol.
/// For example, `GRID.MI` → EUR (Borsa Italiana), `VOD.L` → GBP (London).
/// Only symbols recognised as US ones are USD; any other suffix is refused.
/// Suffixes are case-sensitive.
fn currency_from_symbol(symbol: &str) -> Result<Currency, AssetPriceRefreshError> {
    let Some((base, suffix)) = symbol.rsplit_once('.') else {
        return Ok(Currency::Usd);
    };
    if is_us_preferred_share(base, suffix) {
        return Ok(Currency::Usd);
    }
    match suffix {
        // EUR exchanges
        "MI" | "AS" | "PA" | "DE" | "F" | "BE" | "IR" | "HE" | "LS" | "VI" | "AT" => {
            Ok(Currency::Eur)
        }
        // GBP exchanges
        "L" | "IL" => Ok(Currency::Gbp),
        // CHF exchanges
        "SW" | "VX" => Ok(Currency::Chf),
        // US listings and warrants
        "US" | "WS" => Ok(Currency::Usd),
        // US share classes (e.g. `BRK.B`) and units; other letters may be foreign exchanges
        "A" | "B" | "C" | "U" => Ok(Currency::Usd),
        _ => Err(AssetPriceRefreshError::Provider(format!(
            "asset price refresh failed: no supported currency known for exchange suffix .{suffix} of symbol {symbol}"
        ))),
    }
}

/// Recognises US preferred shares, written as `BAC.PR.K` or `JPM.PRM`.
/// The series letter is not an exchange: `BAC.PR.L` is not a London listing.
fn is_us_preferred_share(base: &str, suffix: &str) -> bool {
    let series = if base.ends_with(".PR") {
        suffix
    } else {
        suffix.strip_prefix("PR").unwrap_or_default()
    };
    matches!(series.as_bytes(), [b'A'..=b'Z'])
}

use time::format_description::well_known::Rfc3339;
use time::macros::format_description;
use time::{Date, OffsetDateTime, PrimitiveDateTime};

fn unix_timestamp_to_rfc3339(ts: i64) -> Result<String, AssetPriceRefreshError> {
    OffsetDateTime::from_unix_timestamp(ts)
        .map_err(|_| {
            AssetPriceRefreshError::Provider(
                "asset price refresh failed: provider returned invalid timestamp".into(),
            )
        })?
        .format(&Rfc3339)
        .map_err(|_| {
            AssetPriceRefreshError::Provider(
                "asset price refresh failed: failed to format timestamp".into(),
            )
        })
}

fn normalize_provider_datetime(datetime: String) -> Result<String, AssetPriceRefreshError> {
    // Normalize ISO 8601 offsets without colon (e.g. +0000) to RFC 3339 (e.g. +00:00)
    let datetime = if datetime.len() >= 20 {
        let tail = &datetime[datetime.len() - 5..];
        let (sign, digits) = tail.split_at(1);
        if (sign == "+" || sign == "-") && digits.chars().all(|c| c.is_ascii_digit()) {
            format!(
                "{}{}{}:{}",
                &datetime[..datetime.len() - 5],
                sign,
                &digits[..2],
                &digits[2..]
            )
        } else {
            datetime
        }
    } else {
        datetime
    };

    if let Ok(value) = OffsetDateTime::parse(&datetime, &Rfc3339) {
        return value.format(&Rfc3339).map_err(|_| {
            AssetPriceRefreshError::Provider(
                "asset price refresh failed: provider returned invalid datetime".into(),
            )
        });
    }

    const DATETIME_WITH_SPACE: &[time::format_description::FormatItem<'static>] =
        format_description!("[year]-[month]-[day] [hour]:[minute]:[second]");
    const DATETIME_WITH_T: &[time::format_description::FormatItem<'static>] =
        format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]");
    const DATE_ONLY: &[time::format_description::FormatItem<'static>] =
        format_description!("[year]-[month]-[day]");

    if let Ok(value) = PrimitiveDateTime::parse(&datetime, DATETIME_WITH_SPACE) {
        return Ok(format!(
            "{}Z",
            value.format(DATETIME_WITH_T).map_err(|_| {
                AssetPriceRefreshError::Provider(
                    "asset price refresh failed: provider returned invalid datetime".into(),
                )
            })?
        ));
    }

    if let Ok(value) = PrimitiveDateTime::parse(&datetime, DATETIME_WITH_T) {
        return Ok(format!(
            "{}Z",
            value.format(DATETIME_WITH_T).map_err(|_| {
                AssetPriceRefreshError::Provider(
                    "asset price refresh failed: provider returned invalid datetime".into(),
                )
            })?
        ));
    }

    if let Ok(value) = Date::parse(&datetime, DATE_ONLY) {
        return Ok(format!(
            "{}T00:00:00Z",
            value.format(DATE_ONLY).map_err(|_| {
                AssetPriceRefreshError::Provider(
                    "asset price refresh failed: provider returned invalid datetime".into(),
                )
            })?
        ));
    }

    Err(AssetPriceRefreshError::Provider(format!(
        "asset price refresh failed: unsupported datetime format: {datetime}"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn currency_from_symbol_infers_eur_for_italian_exchange() {
        assert_eq!(currency_from_symbol("GRID.MI").unwrap(), Currency::Eur);
    }

    #[test]
    fn currency_from_symbol_infers_eur_for_other_european_exchanges() {
        assert_eq!(currency_from_symbol("ASML.AS").unwrap(), Currency::Eur);
        assert_eq!(currency_from_symbol("AIR.PA").unwrap(), Currency::Eur);
        assert_eq!(currency_from_symbol("SAP.DE").unwrap(), Currency::Eur);
    }

    #[test]
    fn currency_from_symbol_infers_gbp_for_london() {
        assert_eq!(currency_from_symbol("VOD.L").unwrap(), Currency::Gbp);
    }

    #[test]
    fn currency_from_symbol_infers_chf_for_swiss() {
        assert_eq!(currency_from_symbol("NESN.SW").unwrap(), Currency::Chf);
        assert_eq!(currency_from_symbol("NOVN.VX").unwrap(), Currency::Chf);
    }

    #[test]
    fn currency_from_symbol_defaults_to_usd_for_us_symbols() {
        assert_eq!(currency_from_symbol("AAPL").unwrap(), Currency::Usd);
        assert_eq!(currency_from_symbol("AAPL.US").unwrap(), Currency::Usd);
    }

    #[test]
    fn currency_from_symbol_refuses_unknown_suffix() {
        assert!(currency_from_symbol("STOCK.XX").is_err());
    }
}
