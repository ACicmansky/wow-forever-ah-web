# wow-forever-ah-web

Private-first (public-ready) WoW Forever Auction House market browser and phone alert rules frontend,
deployed on Cloudflare Pages + Workers KV (free tier, no credit card).

- **Frontend:** Vite + React + TypeScript, a ~50-line History-API router, custom dark CSS. No UI kit, no state library.
- **Edge:** Cloudflare Pages Functions (`functions/`). A single `_middleware.ts` is the whole auth boundary;
  market data is streamed straight from KV as the gzip bytes the collector stored (no market-JSON parsing in the
  Worker; only the validated `config:alerts` write parses JSON).
- **Data:** the `schema_version: 1` payloads written by `wow-forever-config` → `tools/ah_web_export.py`
  (keys `ops`, `catalog`, `items:0`…`items:15`, `alert_candidates`, plain-JSON `config:alerts`).
  `config:alerts` is the one writable key: the `/alerts` editor saves it via `POST /api/admin/config`
  (strict validation → 400, > 64 KiB → 413, stale `expected_version` → 409 conflict).

## Route classes

| Path | Access |
| --- | --- |
| `/`, `/item/:id`, `/alerts`, `/login`, `/assets/*`, `/favicon*` | public SPA shell + static files; the client redirects to `/login` when it has no session |
| `/api/auth/login`, `/api/auth/logout`, `/api/auth/session` | public |
| `/api/market/ops`, `/api/market/catalog`, `/api/market/items/:shard` (0..15) | session cookie or a [Bearer token](#bot-access), **unless** `PUBLIC_MARKET=true` |
| `/api/admin/alert-candidates`, `/api/admin/config` | session cookie, always; or a [Bearer token](#bot-access) (`BOT_TOKEN_WRITE` to save) |

Opening the read-only market publicly is the one `PUBLIC_MARKET === "true"` check (`isPublicMarket` in
`functions/_lib/auth.ts`, applied by `functions/_middleware.ts`).
Unauthenticated API calls get `401` JSON; if `AUTH_PASSWORD` or a 16+ character `AUTH_SECRET` is missing and no
usable Bearer token is configured, every gated route answers `503` (auth never silently turns off).

Sessions are `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` cookies (`Secure` on HTTPS) holding
`<expiry>.<HMAC-SHA256(expiry, AUTH_SECRET)>`; the password is compared through constant-time SHA-256 digests.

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
Password is `dev` (`DEV_AUTH_PASSWORD` to change); `DEV_PUBLIC_MARKET=true` opens the market like `PUBLIC_MARKET`.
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
npm test               # vitest: middleware/auth, KV routes, config write, alert rules, market, money, mock API
npm run build          # dist/ (what Pages deploys)
```

## Cloudflare setup

1. Create the KV namespace and put its id in `wrangler.toml` (`[[kv_namespaces]] binding = "AH_KV"`):
   `wrangler kv namespace create AH_KV`
2. Create a Pages project connected to this repository: build command `npm run build`, output directory `dist`.
3. Set the project's environment variables (Settings → Variables, or `wrangler pages secret put NAME`):
   - `AUTH_PASSWORD` — the sign-in password.
   - `AUTH_SECRET` — random, at least 16 characters (`openssl rand -hex 32`).
   - `PUBLIC_MARKET` (optional) — `true` to serve `/api/market/*` without a cookie.
   - `BOT_TOKEN_READ`, `BOT_TOKEN_WRITE` (optional) — Bearer tokens for scripts/agents; see [Bot access](#bot-access).
4. Publish data: the hourly collector (`wowctl ah sync-blizzard --remote-run`) uploads the 19 keys via the
   KV bulk API; until the first run every market route answers `404 {"error":"not_found"}` and the header pill shows red.

Only a Pages project without a top-level `404.html` serves `index.html` for SPA routes — do not add one.

## Layout

```
functions/_middleware.ts        auth boundary (route classes above): cookie session, or a scoped Bearer token
functions/_lib/auth.ts           HMAC session cookie, constant-time password/token check, public-market switch, JSON helper
functions/_lib/kv.ts             gzip pass-through from KV (encodeBody: "manual")
functions/_lib/config-validation.ts  config:alerts validation + optimistic-lock write prep incl. actor validation and updated_by stamping (shared by edge, mock, UI, tests)
functions/api/...                auth, market, admin routes
src/types/ah.ts                  schema_version 1 payload types + catalogItems()
src/lib/money.ts                 copper ⇄ "16g 00s", "18s 50c", "-2g 10s 05c"
src/lib/api.ts                   fetch wrapper (401 → /login), session/ops calls
src/lib/market.ts                cached catalog/shard fetches, shardForItem, filtering/sorting, vendor floor, order-book analysis
src/lib/alerts.ts                /alerts helpers: defaults, live watchlist cap checks, config diffing
src/lib/router.tsx               minimal History-API router
src/components/OpsPill.tsx       collector freshness pill + details popover
src/components/market/           PriceHistoryChart, OrderBookLadder
src/components/alerts/           WatchlistPanel, RulesPanel, InspectorPanel, SaveBar
src/pages/                       Market, ItemDetail (Segment 3: catalog browser, 7d chart, vendor floor, order book), Alerts (Segment 4: watchlist, rules, last-run inspector), Login
fixtures/                        sample KV payloads for the local mock
dev/mock-api.ts                  Vite plugin: the local stand-in for the Pages Functions
```
