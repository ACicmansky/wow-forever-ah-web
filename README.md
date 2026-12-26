# wow-forever-ah-web

WoW Forever Auction House market browser (public by default) with password-protected phone alert rules,
deployed on Cloudflare Pages + Workers KV (free tier, no credit card).

- **Frontend:** Vite + React + TypeScript, a minimal History-API router, custom WoW Forever CSS (obsidian & gold,
  Cinzel headings, gold/silver/copper coin tints). No UI kit, no state library.
- **Edge:** Cloudflare Pages Functions (`functions/`). A single `_middleware.ts` is the whole auth boundary;
  `catalog`, `items:0`…`items:15`, `tooltip_lua`, and the gzipped admin keys are streamed straight from KV untouched
  (no catalog/shard JSON parsing in the Worker; only `GET /api/market/ops` redacts the small `ops` summary and
  the validated `config:alerts` write parses JSON).
- **Data:** the `schema_version: 1` payloads written by `wow-forever-config` → `tools/ah_web_export.py`
  (keys `ops`, `catalog`, `items:0`…`items:15`, `alert_candidates`, plain-JSON `config:alerts`), plus the
  gzipped Lua `tooltip_lua` key published by the collector.
  Catalog rows end with four optional timing columns — `best_buy_hour`, `best_buy_pct`, `best_sell_hour`, `best_sell_pct`
  (see [Best Time to Buy & Sell](#best-time-to-buy--sell)); rows without them render no timing.
  `config:alerts` is the one writable key: the `/alerts` editor saves it via `POST /api/admin/config`
  (strict validation → 400, > 64 KiB → 413, stale `expected_version` → 409 conflict).

## Route classes

| Path | Access |
| --- | --- |
| `/`, `/item/:id`, `/login`, `/assets/*`, `/favicon*` | public SPA shell + static files; when `PUBLIC_MARKET` is off, the client redirects `/` and `/item/:id` to `/login` if it has no session |
| `/alerts` | public shell, but the page needs a session: signed-out visitors land on `/login?next=/alerts` and return to it (query kept, e.g. `?add=<id>`) after signing in |
| `/api/auth/login`, `/api/auth/logout`, `/api/auth/session` | public |
| `/api/market/ops`, `/api/market/catalog`, `/api/market/items/:shard` (0..15), `/api/market/tooltip` | session cookie or a [Bearer token](#bot-access), **unless** `PUBLIC_MARKET=true` (`/api/market/ops` returns only public freshness fields) |
| `/api/admin/ops`, `/api/admin/alert-candidates`, `/api/admin/config` | session cookie, always; or a [Bearer token](#bot-access) (`BOT_TOKEN_WRITE` to save) |

Opening the read-only market publicly is the one `PUBLIC_MARKET === "true"` check (`isPublicMarket` in
`functions/_lib/auth.ts`, applied by `functions/_middleware.ts`). It is **on by default**: `wrangler.toml` sets
`PUBLIC_MARKET = "true"` under `[vars]`, so a fresh deployment is public and only `/alerts` and `/api/admin/*` need a
password. Remove the variable (or set it to anything else) in `wrangler.toml` and redeploy to close the market again.
`GET /api/market/ops` redacts KV `ops` at the edge to public freshness fields (`schema_version`, `generated_at`,
`latest_snapshot_ts`, `houses`, `item_count`), while signed-in sessions fetch the full payload from authenticated
`GET /api/admin/ops` (`Cache-Control: private, no-store`); the header pill shows collector status, last error,
latest increment, and alert config version/source only while signed in.
`GET /api/market/tooltip` streams the pre-rendered gzipped Lua table `tooltip_lua` (`ForeverAHTooltip_Data` — the
price table for the standalone ForeverAHTooltip addon updater) as `text/plain; charset=utf-8`, untouched like the
other gzip keys; like the other `/api/market/*` routes, it shares the market gating (so the updater needs no
credential while the market is public), sends `Cache-Control: public, max-age=60` when public (`private, max-age=60`
when private), and answers `404 {"error":"not_found","key":"tooltip_lua"}` until the collector publishes it.
Unauthenticated API calls get `401` JSON; the client turns a `401` into a redirect to `/login?next=<same-origin path>`
(`safeNextPath` rejects other hosts, `//`, backslashes, control characters, and schemes) and sends the user back there after signing in.
If `AUTH_PASSWORD` or a 16+ character `AUTH_SECRET` is missing and no
usable Bearer token is configured, every gated route answers `503` (auth never silently turns off).

Sessions are `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` cookies (`Secure` on HTTPS) holding
`<expiry>.<HMAC-SHA256(expiry, AUTH_SECRET)>`; the password is compared through constant-time SHA-256 digests.

## Best Time to Buy & Sell

Each item gets two 3-hour windows in the **viewer's local time**: the hourly Low30 trough (buy) and peak (sell).
`src/lib/timing.ts` mirrors the exporter (`ah_web_export.py`): group the trailing 7 days of hourly bars
(`low30 > 0 ? low30 : min` as the effective price) into all 24 three-hour UTC windows, keep windows with ≥ 4 bars
across ≥ 2 distinct UTC days, take the exact median of the priced bars in each window, and pick the buy/sell pair
with the largest `sell − buy` whose windows are at least 3 hours apart on the 24-hour ring. The pair must span ≥ 3 %
of the overall median (and the item needs ≥ 24 bars over ≥ 3 UTC days), otherwise the item reports no timing.

- **Market** — sortable **Best Buy** (most negative % first) and **Best Sell** (most positive % first) columns; items
  without timing sort last.
- **Item Detail** — *Best Time to Buy & Sell* card: both windows with the typical Low30, delta vs the 7-day median,
  sample size, the buy → sell spread, and a 24-hour strip of median Low30 by local hour (hover or ← → to inspect).
- The collector may precompute the four `best_*` catalog columns; the page always recomputes from the item's own
  hourly bars and shows the catalog summary only when those bars yield no windows.

## Bot access

Scripts and AI agents use scoped Bearer tokens instead of the cookie — two optional secrets, each generated on its own:

```sh
openssl rand -hex 32                        # once per token
wrangler pages secret put BOT_TOKEN_WRITE     # and/or BOT_TOKEN_READ
```

| `Authorization` header | gated `GET`/`HEAD` (private `/api/market/*`, `/api/admin/*`) | any other method on `/api/admin/*` |
| --- | --- | --- |
| `Bearer <BOT_TOKEN_READ>` | ✓ | `403 {"error":"insufficient_scope"}` |
| `Bearer <BOT_TOKEN_WRITE>` | ✓ | ✓ |
| missing, malformed, or unknown token | `401` | `401` |

Tokens are compared through the same constant-time SHA-256 digests as the password; a configured token shorter than
32 characters never matches (a placeholder cannot open the door) and presented tokens longer than 256 characters are
rejected. `/api/auth/*` ignores the header. Gated routes still answer `503` when neither cookie auth nor a usable
token is configured; with either in place a bad credential is a plain `401`.

- **Preview:** `POST /api/admin/config?dry_run=1` validates and version-checks exactly like a save, then answers
  `200 {"dry_run":true,"would_save":{…}}` without touching KV (a stale `expected_version` is still `409`).
  Any other `dry_run` value (e.g. `true`) is `400 {"error":"invalid_dry_run"}`, never a silent real save.
- **Provenance:** add `"actor": "<name>"` to the envelope (`^[A-Za-z0-9_.:@-]{1,64}$`) and the saved document carries
  `updated_by: "<name>"`; browser saves are stamped `"web"`.
- **Rollback:** re-`POST` the previous document (keep what `GET` returned) with the current `expected_version` —
  forward-only, so the history shows it.
- **Rotation:** put a new secret under the same name, then redeploy — Pages applies variable and secret changes
  on the next deployment, so the old token is still accepted until that deployment is live. Remove both secrets
  and redeploy to turn bot access off. Never commit a token — they live only in the Pages project.

## Local development

```sh
npm ci
npm run dev            # http://localhost:5173 — mock API + sample data from fixtures/, no Cloudflare account
```

The mock (`dev/mock-api.ts`) serves `fixtures/*.json` through the same `/api/*` contract (gzipped, cookie login, 401s).
Password is `dev` (`DEV_AUTH_PASSWORD` to change). Like production, the mock is public by default; run
`DEV_PUBLIC_MARKET=false npm run dev` to exercise the closed-market flow (`/` → `/login?next=%2F`).
Bearer scopes work too: `DEV_BOT_TOKEN_READ` / `DEV_BOT_TOKEN_WRITE` (defaults `dev-bot-read-token-000000000000000`
and `dev-bot-write-token-000000000000000`; a value under 32 characters never matches, as in production).

To run the real Pages Functions against a local KV (reads `.dev.vars`):

```sh
cp .dev.vars.example .dev.vars   # set AUTH_PASSWORD / AUTH_SECRET
npm run dev:edge                           # build + wrangler pages dev → http://localhost:8788
wrangler kv key put ops --path <file.json.gz> --binding AH_KV --local   # seed sample keys (other terminal)
```

```sh
npm run typecheck      # tsc over src/ and functions/ (separate tsconfigs: DOM vs workers-types)
npm test               # vitest: middleware/auth, KV routes, config write, alert rules, market, timing, UI, router/API, money, mock API
npm run build          # dist/ (what Pages deploys)
```

## Cloudflare setup

1. Create the KV namespace and put its id in `wrangler.toml` (`[[kv_namespaces]] binding = "AH_KV"`):
   `wrangler kv namespace create AH_KV`
2. Create a Pages project connected to this repository: build command `npm run build`, output directory `dist`.
3. Set the project's secrets (Settings → Variables and Secrets, or `wrangler pages secret put NAME`):
   - `AUTH_PASSWORD` — the sign-in password.
   - `AUTH_SECRET` — random, at least 16 characters (`openssl rand -hex 32`).
   - `BOT_TOKEN_READ`, `BOT_TOKEN_WRITE` (optional) — Bearer tokens for scripts/agents; see [Bot access](#bot-access).

   `PUBLIC_MARKET` is a non-secret variable managed in `wrangler.toml` under `[vars]` (already `"true"`; Pages treats
   `wrangler.toml` as the source of truth when `pages_build_output_dir` is set). Change or remove it in `wrangler.toml`
   and redeploy to close the market.
4. Publish data: the hourly collector (`wowctl ah sync-blizzard --remote-run`) uploads the exported KV keys via the
   KV bulk API; until the first run every market route answers `404 {"error":"not_found"}` and the header pill shows red.

Only a Pages project without a top-level `404.html` serves `index.html` for SPA routes — do not add one.

## Layout

```
functions/_middleware.ts        auth boundary (route classes above): cookie session, or a scoped Bearer token
functions/_lib/auth.ts           HMAC session cookie, constant-time password/token check, public-market switch, JSON helper
functions/_lib/kv.ts             gzip pass-through from KV (encodeBody: "manual")
functions/_lib/ops.ts            public freshness allow-list redactor for GET /api/market/ops (shared by edge, mock, UI)
functions/_lib/config-validation.ts  config:alerts validation + optimistic-lock write prep incl. actor validation and updated_by stamping (shared by edge, mock, UI, tests)
functions/api/...                auth, market, admin routes
src/types/ah.ts                  schema_version 1 payload types + catalogItems() (optional trailing best_* columns → null)
src/lib/money.ts                 copper ⇄ "16g 00s", "18s 50c", "-2g 10s 05c"
src/lib/timing.ts                Best Time to Buy & Sell: hourly medians, window search, local-time labels (pure, no DOM)
src/lib/api.ts                   fetch wrapper (401 → /login?next=…), session/ops calls
src/lib/market.ts                cached catalog/shard fetches, shardForItem, filtering/sorting (incl. best_buy_pct / best_sell_pct), vendor floor, order-book analysis
src/lib/alerts.ts                /alerts helpers: defaults, live watchlist cap checks, config diffing
src/lib/router.tsx               minimal History-API router + safeNextPath/loginPath
src/components/OpsPill.tsx       collector freshness pill + details popover (internals only when signed in)
src/components/Money.tsx         copper as gold/silver/copper-tinted spans
src/components/AhCrest.tsx       the Auction House crest (matches public/favicon.svg)
src/components/market/           PriceHistoryChart, OrderBookLadder, BestTimesCard (buy/sell windows + 24h strip)
src/components/alerts/           WatchlistPanel, RulesPanel, InspectorPanel, SaveBar
src/pages/                       Market, ItemDetail (Segment 3: catalog browser, 7d chart, vendor floor, order book, best times), Alerts (Segment 4: watchlist, rules, last-run inspector), Login
fixtures/                        sample KV payloads for the local mock
dev/mock-api.ts                  Vite plugin: the local stand-in for the Pages Functions
```
