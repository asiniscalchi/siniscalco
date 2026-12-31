-- Remove the history rows that a refresh no longer writes (see upsert_asset_price
-- in storage/asset_prices.rs and insert_fx_rate_history_if_changed in storage/fx.rs).
-- Rows are compared with the previous one in lookup order: timestamp, then id.
-- The first and the last row of each series always stay (LAG and LEAD are NULL there),
-- and so does a value that comes back after a change.
-- The freed pages are reused by SQLite; the file shrinks only with a manual VACUUM.

-- Prices: same price, currency and market timestamp. A new timestamp is a new record.
DELETE FROM asset_price_history
WHERE id IN (
    SELECT id
    FROM (
        SELECT
            id, price, currency_code, recorded_at,
            LAG(price) OVER series AS previous_price,
            LAG(currency_code) OVER series AS previous_currency_code,
            LAG(recorded_at) OVER series AS previous_recorded_at,
            LEAD(id) OVER series AS next_id
        FROM asset_price_history
        WINDOW series AS (PARTITION BY asset_id ORDER BY recorded_at, id)
    )
    WHERE price = previous_price
      AND currency_code = previous_currency_code
      AND recorded_at = previous_recorded_at
      AND next_id IS NOT NULL
);

-- Exchange rates: same rate and same UTC day, because lookups work by date(recorded_at).
-- Every day keeps at least one row. An unreadable timestamp has no date (NULL): it stays.
DELETE FROM fx_rate_history
WHERE id IN (
    SELECT id
    FROM (
        SELECT
            id, rate, recorded_at,
            LAG(rate) OVER series AS previous_rate,
            LAG(recorded_at) OVER series AS previous_recorded_at,
            LEAD(id) OVER series AS next_id
        FROM fx_rate_history
        WINDOW series AS (PARTITION BY from_currency, to_currency ORDER BY recorded_at, id)
    )
    WHERE rate = previous_rate
      AND date(recorded_at) = date(previous_recorded_at)
      AND next_id IS NOT NULL
);
