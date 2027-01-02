# wow-forever-ah-web

WoW Forever Auction House market browser (public by default) with password-protected phone alert rules,
deployed on Cloudflare Pages + Workers KV (free tier, no credit card).

- **Frontend:** Vite + React + TypeScript, a minimal History-API router, custom WoW Forever CSS (obsidian & gold,
  Cinzel headings, gold/silver/copper coin tints). No UI kit, no state library.
- **Edge:** Cloudflare Pages Functions (`functions/`). A single `_middleware.ts` is the whole auth boundary;
  `catalog`, `deals`, `crafts`, `items:0`…`items:15`, `tooltip_lua`, and the gzipped admin keys are streamed straight from KV untouched
  for the browser (no catalog/shard JSON parsing on those routes); the Worker parses a gzip key only where it must — `GET /api/market/ops`
  redacts the small `ops` summary, the validated `config:alerts` write parses JSON, and the [MCP endpoint](#mcp-endpoint-apimarketmcp)
  gunzips `catalog` / `crafts` / `deals` to answer its read-only tools.
- **Data:** the `schema_version: 1` payloads written by `wow-forever-config` → `tools/ah_web_export.py`
  (keys `ops`, `catalog`, `deals`, `items:0`…`items:15`, `alert_candidates`, plain-JSON `config:alerts`) and `tools/ah_crafts.py`
  (key `crafts`: every tracked recipe priced once), plus the
  gzipped Lua `tooltip_lua` key published by the collector.
  Catalog rows end with optional trailing columns — the four timing columns `best_buy_hour`, `best_buy_pct`,
  `best_sell_hour`, `best_sell_pct` (see [Best Time to Buy & Sell](#best-time-to-buy--sell)), then `median_24h`,
  `icon`, and `fresh_low` — and the envelope carries `icon_base_url`; older snapshots without them resolve to `null` (Item Detail still
  computes timing and the 24-hour median from the item's hourly bars, and missing icons render a placeholder).
  `config:alerts` is the one writable key: the `/alerts` editor saves it via `POST /api/admin/config`
  (strict validation → 400, > 64 KiB → 413, stale `expected_version` → 409 conflict).

## Route classes

| Path | Access |
| --- | --- |
| `/`, `/item/:id`, `/login`, `/assets/*`, `/favicon*` | public SPA shell + static files; when `PUBLIC_MARKET` is off, the client redirects `/` and `/item/:id` to `/login` if it has no session |
| `/deals` (`?tab=buy_resell\|disenchant\|crafts`) | public Deals board (Buy & Resell · Disenchant Flips · Known Crafts); the Known Crafts tab links to the full `/crafts` board. Needs the market to be viewable (public, or a session) |
| `/crafts` (`?item=<id>` + the filters below) | public **Crafts board**: every tracked recipe priced against the live AH, one deterministic snapshot. Needs the market to be viewable (public, or a session) |
| `/leveling` (`?prof=&from=&to=&mode=&class=…`) | public **Profession Leveling Planner**: the cheapest skill-up path for a profession over a skill range, with a shopping list — from the crafts snapshot. Needs the market to be viewable (public, or a session) |
| `/alerts` | public shell, but the page needs a session: signed-out visitors land on `/login?next=/alerts` and return to it (query kept, e.g. `?add=<id>`) after signing in |
| `/api/auth/login`, `/api/auth/logout`, `/api/auth/session` | public |
| `/api/market/ops`, `/api/market/catalog`, `/api/market/deals`, `/api/market/crafts`, `/api/market/items/:shard` (0..15), `/api/market/tooltip` | session cookie or a [Bearer token](#bot-access), **unless** `PUBLIC_MARKET=true` (`/api/market/ops` returns only public freshness fields) |
| `POST /api/market/mcp` | the read-only [MCP endpoint](#mcp-endpoint-apimarketmcp) for AI agents, behind the same market gate (public while `PUBLIC_MARKET=true`; otherwise the session cookie or a Bearer token); `GET` / `DELETE` answer `405` |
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

## Public market API

Every route in the table below is a plain `GET` under the same gate (public while `PUBLIC_MARKET=true`, otherwise the session
cookie or a Bearer token); `POST /api/market/mcp` shares the gate but parses gzip keys with `Cache-Control: no-store`
(see [MCP endpoint](#mcp-endpoint-apimarketmcp)). The `GET` gzip keys stream exactly as the collector stored them
(`Content-Encoding: gzip`, never parsed on those routes) with `Cache-Control: public, max-age=60` when public and `private, max-age=60` when not.

| Route | KV key | Body |
| --- | --- | --- |
| `GET /api/market/ops` | `ops` | the public freshness summary only (`schema_version`, `generated_at`, `latest_snapshot_ts`, `houses`, `item_count`), redacted at the edge |
| `GET /api/market/catalog` | `catalog` | `{schema_version: 1, generated_at, icon_base_url?, cols, rows}` — one row per item, 27 positional columns (`CATALOG_COLS` in `src/types/ah.ts`): 20 core, 4 optional timing, `median_24h` (exact median of `min_price` over the trailing 24 h priced bars, `number \| null`), `icon` (Blizzard render-CDN stem such as `"132889"`, a full `https://render.worldofwarcraft.com/...` URL when off-template, or `null`), `fresh_low` (the 24 h fresh floor: the newest bar's cheapest unit buyout over only the listings first seen in the last 24 h, so stale unsold walls do not read as the clearing price; `number \| null`, `null` when no listing qualified — `min_price` and `low30` still include older listings). `icon_base_url` is `https://render.worldofwarcraft.com/forever-{region}/icons/56`; older snapshots lack the trailing columns and the envelope field, which resolve to `null` |
| `GET /api/market/deals` | `deals` | the public deals board (`schema_version: 1`): `generated_at`, `latest_snapshot_ts`, `house_id`, `counts {buy_resell, disenchant, crafts, recipes}`, and three ranked lists — `buy_resell` (liquid items under the vendor floor or ≥ 8 % under their 7-day median; `ref_kind` `vendor_floor` \| `median_7d`, `net_profit` / `margin_pct` after the 5 % AH cut, `is_instant_buy`, best buy/sell windows), `disenchant` (`de_value`, `mats [{item_id, name, chance, avg_qty, unit_price, expected_value}]`), `crafts` (`recipe_id`, `profession`, `mat_cost`, `sale_price`, `mats [{item_id, name, qty, unit_price, source: ah \| subcraft}]`). `404 {"error":"not_found","key":"deals"}` until the next hourly export publishes it |
| `GET /api/market/crafts` | `crafts` | the deterministic crafts snapshot (`schema_version: 1`, compact arrays, `-1` for every unknown, never `null`): `generated_at`, `latest_snapshot_ts`, `house_id`, `catalog_hash`, `professions`, `categories`, `specs`, `sources`, `mat_sources`, `vendor_prices`, and one row per tracked recipe — `recipes[i] = [spell_id, output_item_id, output_qty, prof_idx, req, y, g, gr, cat_idx, quality, item_level, [[reagent_id, qty], …], pattern_id, source_mask, spec_idx, boe]` and `eval[i]` (same order) `= [spell_id, mat_cost, sale_price, deposit, net_profit, margin_x10, demand_idx, sold_day_x10, dos_x10, sell_hour, sell_pct_x10, depth_cap, [[reagent_idx, unit_price, mat_source_idx], …]]`; profitable or not, so the board filters client-side. `*_x10` fields are × 10; `deposit = -1` is *unknown* (an equippable Blizzard's static API does not know), never a pretend `0`; `boe` is `1` BoE / `0` BoP / `-1` unverified; `pattern_id = -1` with `source_mask = 0` denotes a standard trainer-taught recipe (treated as `trainer`). `404 {"error":"not_found","key":"crafts"}` until the next hourly export publishes it |
| `GET /api/market/items/:shard` | `items:0`…`items:15` | `{schema_version: 1, shard, generated_at, timestamps, cols, bars: {"<item_id>": [[ts_idx, min, low30, med, supply, sold_low, relist], …]}, books: {"<item_id>": [[unit_price, qty], …]}}`; `shard = item_id % 16`, anything but `0`…`15` is `400 {"error":"invalid_shard"}` |
| `GET /api/market/tooltip` | `tooltip_lua` | the pre-rendered gzipped Lua table for the ForeverAHTooltip addon, `text/plain; charset=utf-8` |

A key that is not published yet is always `404 {"error":"not_found","key":"<key>"}` with `Cache-Control: no-store`.

## Price verdicts & the 24-hour median

Every item carries a plain-English verdict using the in-game addon's `VerdictFor` median thresholds
(`ForeverAHTooltip.lua`, `src/lib/verdict.ts`) on the going price (`low30`, else `min_price`):

| Verdict | Rule |
| --- | --- |
| **INSTANT BUY** | priced below vendor `sell_price` (`price < sell_price`) — vendoring pays more than the listing, whatever the median says |
| **GREAT BUY** | ≤ −15 % vs the 7-day median |
| **GOOD BUY** | ≤ −8 % |
| **FAIR** | < +8 % |
| **HIGH** | ≤ +20 % |
| **OVERPRICED** | > +20 % |

No live listing, or no 7-day baseline (unless priced below vendor `sell_price`), means no verdict. **Market** shows the verdict as a
compact badge in a sortable **Verdict** column (best first; the tooltip is the full sentence). **Item Detail** shows
a banner — e.g. *Great buy — 18% below the 7d median (24h median 21s 40c).* — and a **24h Median** KPI: the
catalog's `median_24h` when it has one, otherwise the same exact median computed from the item's own hourly bars
in the shard, so older snapshots still get a figure.

**Fresh Low (24h)** is the stale-aware floor: the catalog's `fresh_low`, the cheapest unit buyout among only the
listings first seen in the last 24 hours, so a stale unsold wall does not read as the clearing price. **Market** carries
it as a sortable, money-filterable **Fresh Low** column right after **Min** (and in the CSV export); **Item Detail**
shows it as a KPI beside **Min Price**. When it sits 25 % or more above Min, the cheap listing is an older one that
has not sold: the Market cell turns amber with a tooltip, and the KPI turns amber and reads e.g. *+33% vs Min — a stale wall*. Without a
fresh listing — or on an older snapshot that predates the column — it renders as `—`.

## Preset views & shareable URLs

The whole Market view lives in the URL, so a copied link reopens the same list. `src/lib/url.ts` mirrors the
search (`q`), kind (`kind`), demand (`demand`, e.g. `MED%2B`, `LOW`, `HIGH%2CLOW`), quality (`quality`), random-suffix visibility
(`random=0` shows them), the **Starred** filter (`starred=1`), the active preset (`preset`), the sort (`sort`,
`dir`), and the page (`page`) through `history.replaceState`; defaults are omitted so the bare `/` is the default
view, invalid values fall back to their defaults, and `dir` is left out when it is the picked column's own
first-click direction. The Item Detail chart range rides along as `?range=24h` / `3d` / `7d` (default `7d`),
and the per-column filters mirror the same way (`low30_min=…&verdict=…`) — see
[Column filters, chips & hover tooltips](#column-filters-chips--hover-tooltips).

Four preset buttons above the filters are gated so low-volume 1c junk never tops the list:

| Preset | Gate | Ranking |
| --- | --- | --- |
| **Top Drops** | MED+ demand, at least one confident sale | biggest discount vs the 7-day median (`vs 7d` ascending) |
| **Instant Buys** | priced below vendor `sell_price` (`price < sell_price`) — no demand gate, vendoring is instant | vendor profit (`sell_price − price`) descending |
| **Sell Window Now** | MED+ demand and the item's best 3-hour UTC sell window covers the current hour (wraps midnight, e.g. 22:00–01:00) | best-sell premium descending |
| **High-Demand Movers** | HIGH demand confidence only | biggest absolute move vs the 7-day median, either direction |

An active preset owns the demand and sort controls (`/?preset=top-drops` is the whole URL); clicking it again
switches it off, and any manual filter or sort edit leaves the preset (the highlight goes, the view stays), while
narrowing the search or toggling **Starred** keeps it.

## Starred items

The `☆` on every Market row and on Item Detail stars an item **in this browser only**: a JSON array of item IDs
under `faht_web_starred_v1` in `localStorage` (`src/lib/starred.ts`) — no login, no backend, distinct from the
signed-in Alerts watchlist. The **★ Starred** chip on Market (synced to `?starred=1`) narrows the list to those
items and shows how many are starred; corrupt storage reads as empty, and unavailable or write-refusing storage
(private browsing, a full quota) falls back to session memory instead of throwing.

## Deals board

`/deals` reads `GET /api/market/deals` (the collector's own math, net of the 5 % AH cut) in three tabs kept in the
URL (`?tab=`); the Known Crafts tab carries an **Open the full Crafts board →** link to [`/crafts`](#crafts-board):

- **Buy & Resell** — buy-at price, the reference it exits at (`7d med` or `Vendor Floor`), discount, net profit,
  margin, demand, supply, sold per day, and the best sell window on your clock.
- **Disenchant Flips** — item, ilvl (its own column), buy-at, expected disenchant value, net profit, margin, and each material's
  `chance × avg qty × unit price = expected value`.
- **Known Crafts** — recipe and profession, material cost, sale price, net profit, margin, demand / days of supply,
  best sell window, and the reagent breakdown (`qty × unit price`, tagged `(subcraft)` when cheaper to craft than buy).
  A custom Forever item Blizzard's data cannot verify binds when equipped gets an **Unverified** badge; a craft whose
  deposit could not be estimated gets **Deposit ?** (the tooltip says it was not deducted).

Until the first export writes the `deals` key the page shows a notice ("Deals snapshot not yet published —
refreshes on the next hourly collector run"); a board with no opportunities above the collector's thresholds
says so, including how many recipes were evaluated for Crafts. Icons come from Blizzard's render CDN only:
`resolveIconUrl` expands the catalog's `icon` stem under the envelope's `icon_base_url` (`ItemIcon` falls back to
Blizzard's standard `forever-eu` prefix when the catalog is not loaded), passes a full `render.worldofwarcraft.com`
URL through, and refuses everything else — Wowhead or any third-party host is never rendered. A missing or failed icon becomes a
same-size quality-tinted placeholder, so there is never a broken image or a layout shift.

## Crafts board

`/crafts` reads `GET /api/market/crafts` — every tracked recipe priced once by the collector
(`wow-forever-config` → `tools/ah_crafts.py`, the same math as the Known Crafts tab), joined client-side with the
catalog for names and icons (`src/lib/crafts.ts`, a pure engine with no fetches; `fixtures/crafts.json` is the
local mock's sample). It is a **deterministic snapshot**, not a live scan: the header line says when it was exported
and how old the snapshot is.

**The honest default view.** A craft is on screen only if it is tradeable (`boe != 0` — BoP outputs are never sold on
the AH), has an AH sale price, has MED or HIGH demand with at least one confident sale (`sold/day > 0`), and is
profitable. Everything else is counted, not shown: the summary reads *Showing 5 of 13 crafts · 8 hidden by the demand /
profit / BoP gates*, and the zero-row state offers **Show illiquid & unprofitable**. Three controls open the gates:
the **Demand** bar (`High` · `Med+` · `All (incl. illiquid)`), **Profitable only**, and **Show BoP**.

**URL parameters** (`src/lib/url.ts`; defaults are omitted, junk falls back and the URL is rewritten to canonical
form, `dir` is left out when it is the column's own first-click direction):

| Key | Meaning |
| --- | --- |
| `q` | search: output name, output item ID, or any reagent's name / ID |
| `prof` | profession (one of the payload's `professions`) |
| `skill_min`, `skill_max` | required-skill interval (non-negative whole numbers) |
| `demand` | `high` \| `med+` (default) \| `all` |
| `profit` | `0` turns **Profitable only** off (default on) |
| `bop` | `1` shows BoP outputs (default hidden) |
| `spec` | specialization (one of the payload's `specs`, scoped to `prof` when picked — an incompatible `spec` is dropped, switching to a profession that lacks it clears it, and the Specialization dropdown and Spec column funnel show only that profession's specializations or hide when it has none) |
| `src` | pattern source: `vendor` \| `drop` \| `quest` \| `trainer` \| `favor` \| `craft` \| `fish` |
| `item` | focus: the recipes that craft **or use** this item (the Item Detail **Craftable** callout links here); the page says *N crafts it, M use it as a reagent* and the chip is removable |
| `sort`, `dir` | the sort column (`name`, `profession`, `skill`, `mat_cost`, `sale_price`, `net_profit` (default) …) and direction |
| `mat_cost_min` / `_max`, `sale_price_min` / `_max`, `profit_min` / `_max`, `margin_min` / `_max`, `sold_min` / `_max`, `dos_min` / `_max`, `depth_min` / `_max`, `sell_now=1`, `sell_has=1`, `sell_min` / `_max` | the per-column header filters (money as whole copper), mirrored like Market's; the Craft / Profession / Skill / Spec / Source columns filter through `q` / `prof` / `skill_min`+`skill_max` / `spec` / `src` above |

**Reading a row.** Craft (expandable — the chevron opens the full reagent breakdown under the row for touch),
Profession, Skill (coloured by the recipe's difficulty bands **at your max-skill filter**: orange / yellow / green /
gray; with no `skill_max` it is the plain required skill), Mat Cost, Sale Price (× output quantity), Net Profit, Margin,
Demand, Sold/day, DoS, Depth Cap (the fewest crafts the AH-listed supply of any bought reagent allows), Best Sell
(on your clock), Spec, Source, Reagents (the first three inline, each tagged **AH**, **Vendor**, or **Self-craft**).
Every figure is exact integer copper; an unknown one is a dash, never `0`.

**Hovering a row** shows the full card: the recipe's skill bands, specialization and pattern source; mat cost → sale →
**AH cut (5 %)** → **deposit** → net profit, margin, depth cap; and every reagent with `qty × unit price = cost` and
its source tag. The same card is the expanded row on touch (and expanding a row switches its own hover card off — the
same facts are already on screen under it). Badges: **Unverified** (`boe = -1`, a custom Forever item
Blizzard's data cannot confirm is BoE — it still had to pass the liquid gate), **BoP**, and **Deposit ?** (`deposit = -1`,
not deducted; the craft's net is therefore slightly optimistic).

**What the prices mean (vendor-price disclosure).** Each reagent costs the cheapest of its AH going price (`low30`, else
`min_price`), a known **base vendor price** (the crafts payload's `vendor_prices`, i.e. Blizzard's `purchase_price` for the
curated vendor-reagent list — **no reputation discount**: an Honored crafter pays 10 % less, so a vendor-bought craft
is a touch more profitable for them), or a **sub-craft from the recipe's own profession only** (a Leatherworker buys
Essence of Water rather than pretending to transmute it; **cooldown recipes never count as a source**). The output sells
at `min(going price, 7-day median)` net of the 5 % AH cut; equippables also pay the expected forfeited 8-hour deposit
(`sell_price × 0.20 × qty`).

**Provenance.** Prices and sales are Blizzard's AH API (the collector's snapshots); recipe facts — spell, reagents,
required skill and colour bands — are OneForAll's `Data/Professions` (the live addon data the collector reads), and
Forever's custom items and their metadata come from the Polestar_Codex item database. Where Blizzard's static API
has no answer for an item, the board says so (`Unverified`, `Deposit ?`) instead of guessing.

Until the first export writes the `crafts` key the page shows a notice ("Crafts snapshot not yet published —
refreshes on the next hourly collector run") with a **Retry**; any other failure is an alert with the API status.

**Item Detail: Craftable.** Under the header of any item that a tracked recipe crafts (or uses as a reagent), a
lazy, non-blocking **Craftable** callout (labelled **Reagent** when no recipe crafts it) shows the best recipe's profession, skill, specialization, reagents → sale →
net, margin, demand and depth cap, and links to `/crafts?item=<id>`. It never waits on the page and is silent when
there is no snapshot yet (404) or nothing matches.

**Exports and the planner.** The toolbar's **Download CSV (N)** writes every filtered and sorted row under `CRAFT_CSV_HEADER` (ids, bands, sources, binding, money in whole copper, the reagents with their source tags). An expanded row carries its own **Shopping list** bar: **Copy list** (one line per reagent, `qty × name — source`), **Copy Auctionator searches** (one exact-name search per AH reagent, the import shape Auctionator reads), and **Download (CSV)** (the reagent table). **Plan leveling →** opens the [Leveling planner](#leveling-planner) for the picked profession.

## Leveling planner

`/leveling` answers *what is the cheapest way from skill X to Y in this profession, and what do I buy?* from the same `GET /api/market/crafts` snapshot and live prices — `src/lib/leveling.ts`, a pure solver with no fetches shared with the MCP tool [`plan_leveling`](#mcp-endpoint-apimarketmcp), so the page and an agent get the same answer.

**The model.** A recipe craftable at skill `s` (`req ≤ s`) has a skill-up chance by difficulty colour at that point: **orange 100 %**, **yellow** falling linearly from 100 % at `yellow` to 50 % at `green`, **green** from 50 % to 0 at `gray`, gray never (the vanilla rule `chance = (gray − skill) / (gray − yellow)`; coincident thresholds and `-1` bands are guarded). Expected crafts per point = `1 / chance`. Net-loss crafts (`cost ≥ 0`) rank by expected cost per point (`cost / chance`), while profitable crafts (`cost < 0`) rank by `cost × chance` so higher skill-up chance (orange / yellow) beats near-gray green instead of farming paper profit by failing skill-ups; exact ties break by higher chance, lower reagent cost, then snapshot order. With no class selected, every point is decided on its own (with a class, expected gear copies carry between points for the cap below); consecutive picks of the same recipe are grouped into **steps** with honest expected totals; a point no eligible recipe can gain is a **gap**, reported as *Skill 170–249 cannot be gained under these filters* with what was left out (*3 unpriced*, *1 bind-on-pickup*, *2 skipped*…).

**The objective.** `mode=net` (default) credits what the output sells for — the board's conservative sale net of the 5 % AH cut, less the expected deposit — but only for an output that really sells (an AH price, MED / HIGH demand with a confident sale, never BoP); everything else costs its full reagents. `mode=mat_cost` pays every craft's full reagent cost. Each reagent costs the cheapest of the AH going price, the base vendor price, or a sub-craft from the same profession (listed as *craft yourself*).

**The class preference.** An optional **Class** — one of the nine WoW Forever classes (`Warrior`, `Paladin`, `Hunter`, `Rogue`, `Shaman`, `Druid`, `Mage`, `Warlock`, `Priest`) — makes the planner favour the crafts that class actually equips or consumes while leveling. `src/lib/classLeveling.ts` holds the verified tiers (`core` and `useful` per class, in `src/lib/classLevelingData.ts`, merged from three read-only scouts that classified all 2,183 catalog recipes against Forever proficiencies and tooltips — Paladins use swords, axes, maces and polearms; Druids polearms; Rogues one-handed axes; First Aid owns the healing potions; Enchanting the wand ladder and the oils — with every id checked against the recipe catalog and shared consumables, bags, and enchant tiers reconciled directly across classes). It is a ranking preference only, never a filter: a `core` craft ranks at 50 % of its score and a `useful` one at 75 %, and only while its plain score stays within 25 % of the cheapest craft at that skill point (on a profitable point: while it keeps at least 75 % of the best profit). A piece of gear keeps that bonus for one or two expected copies (full, then half) — the planner will not suggest fifteen pairs of boots — while consumables (potions, elixirs, food, bandages, stones, kits, oils, bombs, scopes, ammo) and enchants keep it for every craft. Nothing is ever made ineligible, so a class never opens a gap; every price and total stays the plain one; and with no class selected the plan is exactly what it was. Steps preferred for the class wear a **Core** / **Useful** badge.

**URL parameters** (`src/lib/url.ts`; defaults are omitted, junk falls back, the URL is rewritten to canonical form):

| Key | Meaning |
| --- | --- |
| `prof` | profession (the payload's first one when omitted) |
| `from`, `to` | skill range, default `1`–`300` (whole points in `1`–`999`; the plan runs from the lower to the higher) |
| `mode` | `net` (default) \| `mat_cost` |
| `src` | the pattern sources allowed, comma-separated (all when omitted): `vendor`, `drop`, `quest`, `trainer`, `favor`, `craft`, `fish` |
| `spec` | a specialization of the selected profession that the crafter holds (dropped if incompatible; the dropdown appears only for professions with specializations and clears when switching professions); recipes needing another one are left out |
| `class` | the character's class, read in any case and written back canonical (`paladin` → `Paladin`); its `core` / `useful` crafts are preferred (see the class preference above). An unknown value is dropped; it is the character's, not the profession's, so it survives a profession switch, and **Reset filters** clears it |
| `nobop` | `1` leaves out bind-on-pickup outputs |
| `cd` | `1` includes transmutations (left out by default: a plan needing twenty is twenty days) |
| `skip` | recipe indexes planned around with the row's **×** button |

**Reading the plan.** Each step: the skill points it gains, the craft (linked to Item Detail), the colours it passes through, the skill-up odds, the expected crafts, mat cost → resale → net per step, the pattern source and specialization badges, the **Core** / **Useful** badge on a step preferred for the chosen class, and the **×** to plan around it. The summary line totals the crafts, mats, resale, deposit (when applicable), and net, and carries the exports: **Download plan (CSV)**, **Copy shopping list**, **Copy Auctionator searches**, **Download shopping list (CSV)**. Below, the **shopping list** aggregates every step's reagents per item into *Buy on the Auction House*, *Vendor*, and *Craft yourself (cheaper than buying)* lines — need rounded up from the expected quantity, unit price, cost — followed by a selectable plain-text version (which also lists any non-trainer patterns to pick up). Every export goes through `src/lib/export.ts`: RFC 4180 (quoted fields, doubled quotes, CRLF, a UTF-8 BOM so Excel reads `×` and `→`), and a text cell starting with `=`, `+`, `-`, or `@` is prefixed with `'` so a hostile item name cannot run as a formula — numbers are left alone. The Market board's **Download CSV (N)** writes every filtered and sorted row — not just the current page — the same way (`MARKET_CSV_HEADER`: every column plus ids, verdict, whole-copper prices, UTC hours).

Until the first export writes the `crafts` key the page shows a notice ("Crafts snapshot not yet published") with a **Retry**; any other failure is an alert with the API status.

## Column filters, chips & hover tooltips

Every column header on **Market**, on all three **Deals** boards, and on **Crafts** sorts on click, and a column with a filter
carries a compact funnel button that opens a small popover anchored under the header — nothing permanent is
added to the header, so the table never grows. The control matches the column's data:

| Column type | Control | Applies |
| --- | --- | --- |
| Money (Low30, Min, Fresh Low, 7d Med, Buy At, DE Value, Mat Cost, Net Profit …) | Min / Max typed as WoW money: `50s`, `2g 50s`, `12s 30c`, `1.5g`, `500c`, or a plain number meaning gold (`10` = `10g`) | on **Apply** or Enter; anything else (negative, mixed-up units) gets an inline error |
| Number (Supply, Sold/day, DoS, iLvl, Relist, Skill, Depth Cap) | Min / Max; whole numbers only where the column counts (`Skill` is non-negative) | on **Apply** or Enter |
| Percent (vs 7d, Discount, Margin) | Min / Max, negative allowed | on **Apply** or Enter |
| Verdict, Demand, Profession, Specialization, Pattern source, Reference (Vendor Floor / 7d Median) | checkboxes (on Crafts, Profession / Specialization / Pattern source act as single-select: picking another replaces the current one) | at once |
| Best Buy / Best Sell | **Active now** and **Has timing** toggles, plus a % range where the column has one | toggles at once, the range on **Apply** |
| Item / Craft | text | as you type |
| Materials / Reagents | text — matches any material's or reagent's name or item ID | as you type |

A bound with no price behind it (a dash in the cell) never matches, so `≤ 5g` really means priced under 5g.
The Buy & Resell `Discount` bounds use the sign the cells show: `Max: -20` means at least 20 % off.
Every active filter becomes a removable chip above the table (`Low30: ≤ 5g 00s`, `Verdict: GREAT BUY, GOOD BUY`,
`Best Sell: Active now · ≤ -10%`) with a **Clear all**; **Reset column** in the popover clears that column's
filter and custom width and is disabled while it has nothing to reset. Escape (returning focus to the funnel),
a click outside, focus leaving, or user scrolling of the page/table closes the popover; it is kept inside the
viewport (the rightmost columns open right-aligned) and never fetches — it works on the rows already on screen.
An existing bound reopens in the input in a form that parses straight back (money as WoW coins, percents as
bare numbers). The Market's **Item** search box and **Demand** segmented bar stay where they were.

On **Market** the column filters live in the URL like everything else (`src/lib/columnFilters.ts`):
`verdict=GREAT+BUY%2CGOOD+BUY` (the verdicts themselves), `low30_min=2000&low30_max=50000` (whole copper),
`min_price_min`, `fresh_low_min`, `med7d_min`, `vs7d_max=-15`, `buy_now=1&buy_has=1&buy_min=-20`, `sell_has=1`, `supply_min=0`,
`sold_min=50`, `dos_max=3.5`, `relist_min=2`. Defaults stay off the URL, picks are written in option order
(canonical), only well-formed values are read back (junk numbers, unknown options, flags other than `1`,
integers past 2^53 are ignored), and a URL may carry both a preset and a column filter — both apply. The
**Deals** filters last for the page visit only.

Hovering (or keyboard-focusing) an item cell or a column label shows a **WoW-style tooltip** that follows the
cursor: `position: fixed` 14 px beside the pointer, flipped and clamped inside the viewport at the edges,
`pointer-events: none` so it never flickers under the mouse, and gone on leave, blur, scroll, Escape, or
navigation. It is built from the row already on screen — no extra fetches — and never appears on a coarse
(touch) pointer, so a tap goes straight to the item. Column labels explain themselves the same way (what Low30
is, how the verdict is computed); an item cell shows the card for its board — on Market the icon and
quality-colored name, `#id · kind`, the verdict sentence, Now / Min with a `bait?` mark, the 24 h and 7-day
medians with ±%, the vendor price, the best buy & sell windows, supply, sold/day, DoS, relist, and demand; on
Deals the buy-at → reference → profit line, the disenchant breakdown, or the craft's material cost → sale with its
top reagents; on Crafts see [Crafts board](#crafts-board).

**Resizing, hiding columns, and the top scrollbar.** Every data column header has a resize handle on its right
edge (`role="separator"`): drag it with the pointer, nudge it with ← → (Shift steps four times further), or
double-click (or use **Reset column** in the filter popover) to restore the default width — always clamped to 64–480 px (the Item / Craft column never under 160 px), and a press
on the handle never sorts or opens the popover. The **Columns** button above each table opens a portaled
popover with a checkbox per column; the primary column is locked on so a table can never become empty, the
button reads `Columns (10/12)` while anything is hidden, and **Reset columns** clears both hidden columns and
custom widths. Hidden columns and widths persist per table (Market, each Deals board, and Crafts under the table id
`crafts`) under
`faht_web_table_prefs_v1` in `localStorage` (`src/lib/tablePrefs.ts`; storage that throws falls back to
session memory). A hidden column keeps filtering — its chip stays above the table, so rows never vanish without
a reason on screen. When a table is wider than its container, a thin horizontal scrollbar appears directly
above it and stays in step with the table both ways (`TopScrollbar`, re-measured with a `ResizeObserver`,
focusable for the keyboard, hidden while the table fits), so nobody scrolls a hundred rows down to pan sideways.
With no matching rows the header row stays mounted (Market's message sits in the table body, like Deals'), so
an open popover never disappears mid-edit.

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

## MCP endpoint (`/api/market/mcp`)

Connect Claude, Cursor, Claude Code, or any MCP-speaking agent straight to the live market: a **read-only, stateless
Streamable-HTTP MCP server** (JSON-RPC 2.0, protocol `2025-06-18`) mounted under the market gate — public while
`PUBLIC_MARKET=true`, otherwise exactly the other market routes' credentials (the session cookie, `Bearer <BOT_TOKEN_READ>`,
or `Bearer <BOT_TOKEN_WRITE>`; anonymous → `401`). It reads only the `catalog`, `crafts`, and `deals` KV keys (cached per isolate for 60 s, so fresh writes appear within a minute) — never
writes, never calls out — and every tool answers one JSON-RPC response (`Content-Type: application/json`,
`Cache-Control: no-store`): no SSE stream and no `Mcp-Session-Id`, so `GET` and `DELETE` are `405` with `Allow: POST`.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `search_items` | `q` (name fragment, case-insensitive, or an exact numeric item id), `demand?` `HIGH\|MED\|LOW`, `kind?` `commodity\|equipment\|other`, `limit?` 1..50 (default 20) | Hits ranked by exact id, then name prefix, then substring (most traded first within each) with min / low30 / the 24 h fresh floor `fresh_low` (`null` when no listing first seen in 24 h or on an older snapshot) / 7-day median in copper and `g/s/c`, `vs_7d_pct`, demand, supply, sold/day, and the price verdict; `total` counts every match |
| `get_item_price` | `item_id` | The full price card: copper + `g/s/c` for min, low30, the 24 h fresh floor `fresh_low` (`null` when no listing first seen in 24 h or on an older snapshot), 7-day and 24-hour medians, and the vendor sell price; `verdict` with its plain-English `verdict_text`; demand, supply, sold/day, days of supply, relist noise; best UTC buy / sell windows; `icon_url`; and `crafts` — the recipes that craft it or spend it as a reagent (best profit first) — when the item has a craft role |
| `top_crafts` | `profession?`, `min_skill?` / `max_skill?` (required-skill interval), `min_demand?` `HIGH\|MED\|ALL`, `min_net_copper?`, `include_bop?`, `spec?` (must belong to `profession` when supplied), `item_id?` (recipes crafting or spending it, each tagged with its `role`), `limit?` 1..50 | Recipes by net profit descending under the board's honest default gates (BoP hidden; MED / HIGH demand with at least one confident sale, sold/day > 0), each with the output (name joined from `catalog`), skill bands, `boe`, `deposit` (`null` when the exporter never knew it), mat cost / sale price / net profit in copper and `g/s/c`, margin, sold/day, and the reagent breakdown with unit price and `source` (`ah`, `vendor`, `subcraft`); unknown values are `null` |
| `plan_leveling` | `profession`, `from?` / `to?` (default 1–300), `mode?` `net\|mat_cost`, `sources?` (pattern-source names), `spec?` (must belong to `profession`), `class?` (one of the nine WoW Forever classes, case-insensitive; its core / useful leveling crafts are preferred, as on the page — a ranking preference only), `exclude_bop?`, `include_cooldowns?`, `exclude_item_ids?` (plan around these outputs) | The site's [Leveling planner](#leveling-planner): the cheapest skill-up path for one profession — `class` (null when none was given), `steps` (each with the recipe, the half-open skill range `[from, to)`, skill bands, `colors`, `skill_up_pct`, `expected_crafts`, mat cost / resale / deposit / net in whole copper and `g/s/c`, `boe`, `pattern_sources`, `class_tier` (`core` / `useful` for a step preferred for the class, else null), and the reagents), the `gaps` nothing eligible can gain, `totals`, the `shopping_list` split into `ah` / `vendor` / `subcraft` lines (`need` rounded up, `expected_qty`, unit price, cost), `patterns_needed`, and `left_out` (how many recipes each rule excluded and why) |
| `find_deals` | `kind?` `buy_resell\|disenchant\|crafts`, `limit?` 1..50 | The `deals` board's rows as exported, best net profit first — one board by `kind`, or the `counts` plus the top rows of all three when omitted |

Amounts are integer copper (10000 = 1 gold); every `*_copper` field rides with a `g/s/c` string. Unknown tool →
JSON-RPC `-32602` with the allowed names, a bad argument → `-32602` naming the field and the fix, an unknown method →
`-32601`, a non-envelope body → `-32600`, malformed JSON → `-32700`, a body over 16 KB → `413`, a KV value that is not
readable gzip JSON with the expected structure → `-32603` (a fixed message — never a stack). Notifications (`notifications/initialized`, …) get
`202` with an empty body. A key the hourly export has not published yet is a normal result with `isError: true` and
`dataset not yet published`, so the model can say so instead of guessing.

**Claude.ai / Claude Desktop** → Settings → Connectors → *Add custom connector* → name it `wow-forever-ah` and use the
URL `https://<your-pages-domain>/api/market/mcp` (sign in with a Bearer token when the market is private).

**Claude Code:**

```sh
claude mcp add --transport http wow-forever-ah https://<your-pages-domain>/api/market/mcp
```

**Cursor** — `.cursor/mcp.json` in the project (or `~/.cursor/mcp.json` globally); add the `headers` block only for a private market:

```json
{
  "mcpServers": {
    "wow-forever-ah": {
      "url": "https://<your-pages-domain>/api/market/mcp",
      "headers": { "Authorization": "Bearer <BOT_TOKEN_READ>" }
    }
  }
}
```

**curl** — each line is one stateless request (the Bearer header is only needed when `PUBLIC_MARKET` is off):

```sh
MCP=https://<your-pages-domain>/api/market/mcp
AUTH='Authorization: Bearer <BOT_TOKEN_READ>'
curl -s $MCP -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
curl -s $MCP -H "$AUTH" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'   # 202, no body
curl -s $MCP -H "$AUTH" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
curl -s $MCP -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"top_crafts","arguments":{"profession":"Leatherworking","min_skill":250,"max_skill":300}}}'
curl -s $MCP -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"plan_leveling","arguments":{"profession":"Leatherworking","from":250,"to":300}}}'
```

The same server runs locally with `npm run dev:edge` once the KV keys are seeded (see below) at `http://localhost:8788/api/market/mcp`.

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
npm test               # vitest: middleware/auth, KV routes (incl. deals + crafts), config write, alert rules, market, presets, URL state, verdicts, starred, icons, timing, column filters (engine + URL codec), table prefs, floating placement, deals columns, crafts engine + URL codec, leveling solver + class tiers + URL codec + page, CSV export, UI (SSR + happy-dom), Market / Deals / Crafts / Item Detail pages (happy-dom), router/API, money, mock API, MCP endpoint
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
functions/_lib/kv.ts             gzip pass-through from KV (encodeBody: "manual") + readGzipJson (DecompressionStream) for the keys the Worker must parse
functions/_lib/mcp.ts            the read-only MCP tools (search_items, get_item_price, top_crafts, plan_leveling, find_deals) over catalog / crafts / deals: 60s per-isolate cache, argument validation, in-place row scans, g/s/c helpers
functions/_lib/ops.ts            public freshness allow-list redactor for GET /api/market/ops (shared by edge, mock, UI)
functions/_lib/config-validation.ts  config:alerts validation + optimistic-lock write prep incl. actor validation and updated_by stamping (shared by edge, mock, UI, tests)
functions/api/...                auth, market (ops, catalog, deals, crafts, items/:shard, tooltip, mcp), admin routes
src/types/ah.ts                  schema_version 1 payload types + catalogItems() (optional trailing best_* / median_24h / icon / fresh_low columns → null) + the `deals` and `crafts` payload types
src/lib/money.ts                 copper ⇄ "16g 00s", "18s 50c", "-2g 10s 05c"; parseMoneyInput reads a filter bound as a person types it (5g, 2g 50s, 1.5g, plain number = gold)
src/lib/columnFilters.ts         per-column filter engine: money / number / pct / timing / text / select specs, matching, null-last sorting, chip text, bound input parsing, Market URL codec (canonical keys)
src/lib/floating.ts              placement for the anchored popover and the cursor-following tooltip: clamp + flip inside the viewport (pure geometry)
src/lib/tablePrefs.ts            per-table column preferences (hidden columns, custom widths) in localStorage `faht_web_table_prefs_v1`, fail-safe with session-memory fallback
src/lib/timing.ts                Best Time to Buy & Sell: hourly medians, window search, local-time labels, exact median (pure, no DOM)
src/lib/api.ts                   fetch wrapper (401 → /login?next=…), session/ops/crafts calls
src/lib/market.ts                cached catalog/shard/deals/crafts fetches + icon base URL, shardForItem, filtering/sorting incl. presets (top-drops, instant-buys, sell-window, high-demand) and starred, vendor floor, 24h median, order-book analysis, CSV export rows
src/lib/deals.ts                 Deals columns per board: labels, hover hints, sort and filter specs + the % formatter
src/lib/crafts.ts                Crafts board engine: payload ⇄ typed CraftRow join with the catalog, the honest default gates, filters / sort / columns / chips, money and skill-band helpers, the board's CSV rows and the single-craft shopping list (pure, no fetches)
src/lib/leveling.ts              the Profession Leveling Planner's solver: recipes in the solver's shape, skill-up odds, the cheapest-path plan with steps / gaps / shopping list / patterns, the soft class preference (a ranking discount within a cost tolerance, capped on gear), and its CSV rows (pure; shared with the `plan_leveling` MCP tool)
src/lib/classLeveling.ts         what each WoW Forever class uses while leveling: the nine classes, parseWowClass, the core / useful tier lookups (items by id, enchants by spell id) and the consumable / gear split behind the Class dropdown (pure; shared with the MCP tool)
src/lib/classLevelingData.ts     per-class tier id arrays and consumable item ids, merged from three read-only Forever scouts, reconciled directly across classes for shared consumables, bags, and enchant tiers, and checked against the recipe catalog
src/lib/export.ts                RFC 4180 CSV with formula-injection neutralization, Blob-URL download with a data: fallback, and clipboard copy with a textarea fallback
src/lib/verdict.ts               price verdicts (INSTANT BUY … OVERPRICED; ForeverAHTooltip median thresholds) + the plain-English banner line
src/lib/url.ts                   shareable URL state: Market query ⇄ ?q=&preset=&sort=…, ?range= for the chart, ?tab= for Deals, the Crafts query (?item=, ?prof=, ?skill_min=, ?demand= …) ⇄ /crafts, the Leveling query (?prof=, ?from=, ?to=, ?mode= …) ⇄ /leveling
src/lib/starred.ts               browser-local starred items (localStorage `faht_web_starred_v1`, fail-safe with session-memory fallback)
src/lib/icons.ts                 resolveIconUrl: Blizzard render CDN only (stems under icon_base_url), never Wowhead
src/lib/alerts.ts                /alerts helpers: defaults, live watchlist cap checks, config diffing
src/lib/router.tsx               minimal History-API router + safeNextPath/loginPath
src/components/OpsPill.tsx       collector freshness pill + details popover (internals only when signed in)
src/components/Money.tsx         copper as gold/silver/copper-tinted spans
src/components/ItemIcon.tsx      Blizzard item icon with a quality-tinted frame; same-size placeholder when missing or failed
src/components/StarButton.tsx    the browser-local star toggle (compact row button or labelled on Item Detail)
src/components/AhCrest.tsx       the Auction House crest (matches public/favicon.svg)
src/components/CopyButton.tsx    clipboard copy button with transient Copied / Copy failed feedback (uses lib/export.ts)
src/components/market/           PriceHistoryChart, OrderBookLadder, BestTimesCard (buy/sell windows + 24h strip), VerdictBadge, ColumnHeader (sort + funnel + resize handle), ColumnFilterPopover, ColumnsPicker (hide/show columns), TopScrollbar (synced scrollbar above a wide table), FilterChips, TimingCell, ItemHoverTooltip + ItemTooltipCard, useAnchoredPanel (shared portaled-panel mechanics), useTablePrefs
src/components/alerts/           WatchlistPanel, RulesPanel, InspectorPanel, SaveBar
src/pages/                       Market, ItemDetail (verdict banner, 24h median, star, range in the URL, Craftable callout), Crafts (every tracked recipe priced; honest default view, expandable reagent breakdown with its shopping list), Leveling (cheapest skill-up path with shopping list and exports), Deals (Buy & Resell · Disenchant · Crafts), Alerts (Segment 4: watchlist, rules, last-run inspector), Login
fixtures/                        sample KV payloads for the local mock
dev/mock-api.ts                  Vite plugin: the local stand-in for the Pages Functions
```
