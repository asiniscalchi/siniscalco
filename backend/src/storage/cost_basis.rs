//! Moving weighted average cost of the shares still held, per account and asset.
//!
//! This is the only place that decides how trades change the cost of a position.

use std::collections::BTreeMap;

use rust_decimal::Decimal;
use sqlx::{Row, SqlitePool};

use crate::storage::amount::DECIMAL_SCALE;
use crate::storage::portfolio_account_summaries::parse_decimal_amount;
use crate::storage::{
    AccountId, AssetId, AssetQuantity, AssetTransactionType, AssetUnitPrice, Currency, FxRate,
    StorageError,
};

/// Decimal places kept in an average before its final rounding. Splitting a
/// cost can leave an error in the last digits of a `Decimal`; dropping them
/// stops 101 from becoming 100.999999.
const AVERAGE_GUARD_SCALE: u32 = 18;

#[derive(Default)]
pub(crate) struct PositionCost {
    /// Negative while sales exceed the purchases recorded so far.
    quantity: Decimal,
    /// Cost in the transaction currency; meaningful only when `currency` is set.
    cost: Decimal,
    /// Cost in the account base currency, at the rate stored on each trade.
    base_cost: Decimal,
    /// Currency of the shares held, `None` when they were bought in several.
    currency: Option<Currency>,
}

impl PositionCost {
    fn buy(
        &mut self,
        quantity: Decimal,
        unit_price: Decimal,
        fx_rate: Decimal,
        currency: Currency,
    ) {
        let opens_position = self.quantity <= Decimal::ZERO;
        self.quantity += quantity;

        // Shares that cover an earlier excess sale are already gone.
        let held = quantity.min(self.quantity);
        if held <= Decimal::ZERO {
            return;
        }

        if opens_position {
            self.currency = Some(currency);
        } else if self.currency != Some(currency) {
            self.currency = None;
        }
        self.cost += held * unit_price;
        self.base_cost += held * unit_price * fx_rate;
    }

    fn sell(&mut self, quantity: Decimal) {
        let remaining = self.quantity - quantity;
        if remaining > Decimal::ZERO {
            // Divide first: cost * remaining can exceed the Decimal range.
            self.cost = self.cost / self.quantity * remaining;
            self.base_cost = self.base_cost / self.quantity * remaining;
            self.quantity = remaining;
        } else {
            *self = Self {
                quantity: remaining,
                ..Self::default()
            };
        }
    }

    /// Average cost per share in the account base currency.
    pub(crate) fn base_average(&self) -> Option<AssetUnitPrice> {
        let average = average(self.base_cost, self.quantity);
        AssetUnitPrice::try_from(parse_decimal_amount(average)).ok()
    }
}

/// Load the cost of every open position, optionally for a single asset.
pub(crate) async fn load_open_position_costs(
    pool: &SqlitePool,
    asset_id: Option<AssetId>,
) -> Result<BTreeMap<(AccountId, AssetId), PositionCost>, StorageError> {
    let rows = sqlx::query(
        r#"
        SELECT account_id, asset_id, transaction_type, quantity, unit_price, currency_code, fx_rate
        FROM asset_transactions
        WHERE ?1 IS NULL OR asset_id = ?1
        ORDER BY trade_date, id
        "#,
    )
    .bind(asset_id.map(|id| id.as_i64()))
    .fetch_all(pool)
    .await?;

    let mut positions = BTreeMap::<(AccountId, AssetId), PositionCost>::new();
    for row in rows {
        let account_id = AccountId::try_from(row.get::<i64, _>("account_id"))?;
        let asset_id = AssetId::try_from(row.get::<i64, _>("asset_id"))?;
        let quantity = AssetQuantity::from_scaled_i64(row.get("quantity"))?.as_decimal();
        let position = positions.entry((account_id, asset_id)).or_default();

        match AssetTransactionType::try_from(row.get::<&str, _>("transaction_type"))? {
            AssetTransactionType::Buy | AssetTransactionType::Opening => position.buy(
                quantity,
                AssetUnitPrice::from_scaled_i64(row.get("unit_price"))?.as_decimal(),
                FxRate::from_scaled_i64(row.get("fx_rate"))?.as_decimal(),
                Currency::try_from(row.get::<&str, _>("currency_code"))?,
            ),
            AssetTransactionType::Sell => position.sell(quantity),
        }
    }

    positions.retain(|_, position| position.quantity > Decimal::ZERO);
    Ok(positions)
}

/// Average cost per asset across accounts: total remaining cost divided by total
/// remaining quantity. Assets held in more than one currency are left out.
pub(crate) async fn load_asset_average_costs(
    pool: &SqlitePool,
    asset_id: Option<AssetId>,
) -> Result<BTreeMap<AssetId, (AssetUnitPrice, Currency)>, StorageError> {
    let mut totals = BTreeMap::<AssetId, PositionCost>::new();
    for ((_, asset_id), position) in load_open_position_costs(pool, asset_id).await? {
        totals
            .entry(asset_id)
            .and_modify(|total| {
                total.quantity += position.quantity;
                total.cost += position.cost;
                if total.currency != position.currency {
                    total.currency = None;
                }
            })
            .or_insert(position);
    }

    totals
        .into_iter()
        .filter_map(|(asset_id, total)| total.currency.map(|currency| (asset_id, total, currency)))
        .map(|(asset_id, total, currency)| {
            // Asset averages are cut, not rounded, at the storage scale.
            let average = average(total.cost, total.quantity).trunc_with_scale(DECIMAL_SCALE);
            let price = AssetUnitPrice::try_from(parse_decimal_amount(average))?;
            Ok((asset_id, (price, currency)))
        })
        .collect()
}

fn average(cost: Decimal, quantity: Decimal) -> Decimal {
    (cost / quantity).round_dp(AVERAGE_GUARD_SCALE)
}
