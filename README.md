# siniscalco

Minimal portfolio app.

## Local development

- backend: `cargo run` from `backend/`
- frontend: `npm run dev` from `web/`
- tests: `cargo test` from `backend/` and `npm test` from `web/`

## Opening position FX

OPENING transactions have no cash impact. Their cost basis uses stored FX history
from the transaction currency to the account base currency: the latest observation
on or before the trade date, or the earliest later observation if none precedes it.
For multiple observations on the trade date, the last one is used. Same-currency
positions use 1. No inverse, multi-hop, or current live rate is substituted.

Cross-currency creates require history for the direct pair or return a validation
error. Updates may preserve the stored rate without history only if the original
row was OPENING and both transaction currency and account base currency are
unchanged. Other updates require history; validation failures roll back the whole
update, including any cash reversal. BUY/SELL behavior is unchanged.

Migration 0008 corrects existing OPENING rates with this selection rule, preserving
the stored rate when history is absent because a migration cannot reject rows.
Identical observation timestamps are ordered by history id (highest for the
latest observation, lowest for the earliest later observation).

## Price and exchange rate history

A refresh adds a price record only when the price, currency or market timestamp
differs from the latest record of the asset, and an exchange rate record only when
the rate or the UTC day differs from the previous record of the pair, so every day
with a refresh keeps at least one rate. The current values and their "last updated"
times are refreshed anyway.

Known limit: an unchanged rate skipped during a day leaves no trace, so a different
rate that arrives late, for an earlier time of that same UTC day, can become the
rate of that day.

Migration 0009 removes the copies written by earlier versions. **Back up the database
before starting the upgraded version**: the migration deletes rows, and the previous
version refuses to start on a migrated database. To go back, stop the app and restore
the backup. The backup must include the `app.db-wal` contents: use the command below,
or stop the app and copy `app.db` with its `-wal` and `-shm` files, if present.

```bash
sqlite3 "$DB_PATH" ".backup 'app-before-0009.db'"
```

When restoring, delete any `-wal` and `-shm` files left next to the database first.

SQLite reuses the freed space but does not give it back to the disk. To shrink the
file, once, after the upgraded app has started at least once: stop the app, back up
the database, and run this on the host with the `sqlite3` command line tool (it needs
free disk space for up to twice the size of the database):

```bash
sqlite3 "$DB_PATH" "VACUUM;"
```

`DB_PATH` is the database file as seen from the host: with Compose it is `app.db`
in the `backend_data` volume, and the container image does not include `sqlite3`.
This step is optional and is never run automatically.

## Monthly spending and income (MCP)

The MCP server (`/mcp`) accepts informational monthly totals (never individual
bank movements, merchants, or payers), displayed on the **Cash flow** page
(`/cash-flow`, with `/spending` kept as an alias):

- `set_monthly_spending`: atomically sets or replaces one month (`YYYY-MM`) with
  a currency (`EUR`, `USD`, `GBP`, or `CHF`), coverage flag (`is_complete`), and
  a non-empty list of `{ category, amount, is_exceptional? }` exact decimal
  strings (negative amounts allowed for net refunds; `is_exceptional` is optional
  and defaults to `false`).
- `list_monthly_spending` and the `portfolio://spending` JSON resource: read back
  stored months with categories, exceptional flags, totals, and coverage.
- `set_monthly_income`: atomically sets or replaces one month (`YYYY-MM`) with a
  currency (`EUR`, `USD`, `GBP`, or `CHF`), coverage flag (`is_complete`), and a
  list of `{ source, amount, is_occasional? }` exact decimal strings
  (`is_occasional` is optional and defaults to `false` for regular income; an
  empty `sources` list saves a month with zero income, distinct from a month
  that has not been loaded).
- `list_monthly_income` and the `portfolio://income` JSON resource: read back
  stored months with sources, occasional flags, totals, and coverage.
- `get_cash_runway` and the `portfolio://cash-runway` JSON resource: return how
  long total cash across all accounts lasts at the average of the last 3 complete
  past calendar months, both including all spending and excluding exceptional
  categories, with exact decimals. Income does not enter the cash runway.

Stored spending and income are independent and informational only: saving one
never changes the other, and neither modifies accounts, cash balances,
transactions, portfolio value, gains, or history snapshots.

## Frontend backend URL

The frontend always calls the backend under the relative `/api` path.

- Production: the backend serves both the API and the bundled frontend, so same-origin `/api` requests just work.
- Local development: the Vite dev server proxies `/api` to `http://127.0.0.1:3000` (see [`web/vite.config.ts`](web/vite.config.ts)), so no environment variable is needed. Start the backend with `cargo run` from `backend/`, then `npm run dev` from `web/`.

## Deployment

The backend serves both the API and the bundled Vite frontend from a single container image:

- [`backend/Dockerfile`](backend/Dockerfile) builds the Rust API and bundles the static frontend (which targets `/api`) into `/app/web`
- [`docker-compose.yml`](docker-compose.yml) deploys the prebuilt tagged image
- [`docker-compose.build.yml`](docker-compose.build.yml) adds local build support on top of the base compose file

### Backend runtime

The backend expects:

- `PORT`
- `DB_PATH`
- `WEB_DIR` (defaults to `web/dist` for local runs and `/app/web` in the container; leave it pointing at a directory containing `index.html` and the Vite asset output)
- `ALLOWED_HOSTS` (optional; see [Allowed hosts and origins](#allowed-hosts-and-origins))
- optional market data provider keys from [`backend/.env.example`](backend/.env.example)

`DB_PATH` should point to persistent storage. Do not rely on the container filesystem for SQLite durability.

Stock price refresh uses Yahoo Finance by default, which requires no API key and supports Yahoo-style exchange suffixes such as `GRID.MI`. Paid providers such as Twelve Data are optional fallbacks; leave their API key variables empty to stay on the no-key path.

### Allowed hosts and origins

The app has no login, so it refuses requests that other websites make through your browser:

- it answers only when opened as `localhost`, as an IP address, or with a host name listed in `ALLOWED_HOSTS`, on any port
- GraphQL and MCP requests with an `Origin` header are accepted only from the app's own origin; clients that send no `Origin` (curl, MCP clients) are not affected
- GraphQL accepts only `POST` with `Content-Type: application/json`

To open the app with a host name, list it without scheme or port, separating multiple names with commas:

```bash
ALLOWED_HOSTS=nas.local,siniscalco.lan
```

Entries in any other format, including wildcards, are ignored with a warning at startup.

A reverse proxy in front of the backend must forward the original `Host` header. Only plain `http://` origins are accepted, so the web UI does not work behind a proxy that adds HTTPS.

### Tagged image deploy with Compose

The CI workflow publishes a tagged backend image to GHCR on every git tag push. The default Compose configuration pulls from the `asiniscalchi` namespace unless `GHCR_OWNER` or `BACKEND_IMAGE` is set.

- `ghcr.io/<owner>/siniscalco:<tag>`

Deploy a release tag by setting a shared `APP_TAG`:

```bash
export APP_TAG=v0.1.0
docker compose pull
docker compose up -d
```

### Local build with Compose

To build from the checked-out source instead of pulling tagged images, use the build override file:

```bash
export APP_TAG=dev
docker compose -f docker-compose.yml -f docker-compose.build.yml up --build
```

The base compose file keeps the final image name and tag stable. The build override adds `build:` and `pull_policy: never` so `--build` does not try to pull first.

### Runtime endpoints

The default compose ports expose:

- backend (API + frontend) on `http://127.0.0.1:3000`

The compose file uses a named volume for backend SQLite data.

### Frontend URL behavior

The bundled frontend always targets the relative `/api` path on its own origin. To host the API on a separate public origin, place a reverse proxy that forwards `/api` to the backend.

### CI

[`/.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request. It validates:

- backend tests
- frontend lint, typecheck, tests, and build
- a Docker image build that bundles backend + frontend

## License

This project is licensed under the Apache License 2.0. See [`LICENSE`](LICENSE).
