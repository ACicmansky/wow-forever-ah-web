import { expect, test } from "vitest";
import { onRequest as middleware } from "../functions/_middleware";
import { onRequestGet as tooltip } from "../functions/api/market/tooltip";
import { onRequestGet as ops } from "../functions/api/market/ops";
import { onRequestGet as catalog } from "../functions/api/market/catalog";
import { onRequestGet as deals } from "../functions/api/market/deals";
import { onRequestGet as crafts } from "../functions/api/market/crafts";
import { onRequestGet as shard } from "../functions/api/market/items/[shard]";
import { onRequestGet as adminOps } from "../functions/api/admin/ops";
import { onRequestGet as candidates } from "../functions/api/admin/alert-candidates";
import { onRequestGet as config } from "../functions/api/admin/config";
import { ORIGIN, ctx, signIn, testEnv } from "./ctx";
import type { CraftsPayload } from "../src/types/ah";

const GZ = new TextEncoder().encode("gzip-bytes").buffer as ArrayBuffer;
const CONFIG = '{"version":3,"updated_at":1797700000,"enabled":true}';
const FULL_OPS = {
  schema_version: 1,
  generated_at: "2026-12-19T18:44:55Z",
  latest_snapshot_ts: 1797703374,
  houses: [
    { source: "blizzard_api_house", region: "eu", ruleset_id: 1, house_id: 111, snapshot_id: 1091, last_modified_ts: 1797703373 },
  ],
  item_count: 8,
  heartbeat: {
    format_version: 1,
    repo: "private/collector-repo",
    tag: "ah-data",
    last_run_ts: 1797703830,
    last_run_iso: "2026-12-19T18:10:30Z",
    last_new_snapshot_ts: 1797703374,
    last_new_snapshot_iso: "2026-12-19T18:02:54Z",
    last_modified_ts: 1797703374,
    status: "stored",
    consecutive_misses: 0,
    consecutive_errors: 1,
    last_error: "secret token expired",
    latest_increment: "inc-20261219-1802.json.gz",
    release_asset_count: 31,
    compacted_days: [],
    alerts_status: "suppressed",
  },
  alerts_status: "dry_run",
  config_version: 4,
  config_source: "kv",
  extra_internal: "never-leak",
};

function gzipText(text: string): Promise<ArrayBuffer> {
  const stream = new Response(text).body!.pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

const gzipJson = (value: unknown) => gzipText(JSON.stringify(value));

const OPS_GZ = await gzipJson(FULL_OPS);
const TOOLTIP = `${ORIGIN}/api/market/tooltip`;
const TOOLTIP_GZ = await gzipText(
  'ForeverAHTooltip_Data = {\n  v = 1,\n  generatedAt = "2026-12-19T18:44:55Z",\n  houseId = 111,\n  items = {\n    [25] = { min_price = 985, low30 = 1000, median_7d = 9 },\n  },\n}\n',
);

const DEALS = `${ORIGIN}/api/market/deals`;

/** A `deals` payload shaped like the exporter's `build_deals`. */
const DEALS_PAYLOAD = {
  schema_version: 1,
  generated_at: "2026-12-19T18:44:55Z",
  latest_snapshot_ts: 1797703374,
  house_id: 111,
  counts: { buy_resell: 1, disenchant: 0, crafts: 0, recipes: 14 },
  buy_resell: [
    {
      item_id: 13468,
      name: "Black Lotus",
      quality: "UNCOMMON",
      icon: "132889",
      buy_price: 90000,
      supply: 781,
      demand_conf: "HIGH",
      ref_price: 102352,
      ref_kind: "median_7d",
      discount_pct: 12.1,
      net_profit: 7234,
      margin_pct: 8.0,
      sold_low_day: 2107.92,
      dos: 0.4,
      relist_noise: 0.11,
      best_buy_hour: 5,
      best_buy_pct: -22.1,
      best_sell_hour: 19,
      best_sell_pct: 18.7,
      is_instant_buy: false,
    },
  ],
  disenchant: [],
  crafts: [],
};
const DEALS_GZ = await gzipJson(DEALS_PAYLOAD);

test("GET /api/market/deals streams the stored gzip bytes untouched, cached like the market", async () => {
  for (const [overrides, cache] of [
    [{}, "private, max-age=60"],
    [{ PUBLIC_MARKET: "true" }, "public, max-age=60"],
  ] as const) {
    const res = await deals(ctx(testEnv({ deals: DEALS_GZ }, overrides), { url: DEALS }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Cache-Control")).toBe(cache);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(DEALS_GZ)); // never parsed or re-encoded
  }
});

test("GET /api/market/deals is a clean 404 naming the key until the next export publishes `deals`", async () => {
  const res = await deals(ctx(testEnv({ catalog: GZ }, { PUBLIC_MARKET: "true" }), { url: DEALS }));
  expect(res.status).toBe(404);
  expect(res.headers.get("Content-Type")).toBe("application/json");
  expect(res.headers.get("Content-Encoding")).toBeNull();
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ error: "not_found", key: "deals" });
});

test("/api/market/deals is gated exactly like the other market routes, in any letter case", async () => {
  const open = testEnv({ deals: DEALS_GZ }, { PUBLIC_MARKET: "true" });
  for (const url of [DEALS, `${ORIGIN}/API/MARKET/DEALS`, `${ORIGIN}/api/Market/Deals`]) {
    expect(await (await middleware(ctx(open, { url }))).text(), url).toBe("next");
  }
  for (const overrides of [{}, { PUBLIC_MARKET: "false" }]) {
    const closed = testEnv({ deals: DEALS_GZ }, overrides);
    for (const url of [DEALS, `${ORIGIN}/API/MARKET/DEALS`]) {
      const anonymous = await middleware(ctx(closed, { url }));
      expect(anonymous.status, url).toBe(401);
      expect(await anonymous.json()).toEqual({ error: "unauthorized" });
      expect(await (await middleware(ctx(closed, { url, cookie: await signIn(closed) }))).text(), url).toBe("next");
    }
    const res = await deals(ctx(closed, { url: `${ORIGIN}/API/MARKET/DEALS`, cookie: await signIn(closed) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=60");
  }
});

const CRAFTS = `${ORIGIN}/api/market/crafts`;
/** A `crafts` payload shaped like the exporter's `build_crafts`: compact arrays, ids only. */
const CRAFTS_PAYLOAD: CraftsPayload = {
  schema_version: 1,
  generated_at: "2026-12-19T18:44:55Z",
  latest_snapshot_ts: 1797703374,
  house_id: 111,
  catalog_hash: "f".repeat(64),
  professions: ["Leatherworking"],
  categories: ["Armor"],
  specs: ["Elemental Leatherworking"],
  sources: ["vendor", "drop"],
  mat_sources: ["ah", "vendor", "subcraft"],
  vendor_prices: { "14341": 5000 },
  recipes: [[19067, 15060, 1, 0, 275, 300, 325, 350, 0, 2, 56, [[8170, 20], [7078, 6], [15407, 4], [14341, 2]], -1, 2, 0, 1]],
  eval: [[19067, 1290288, 1750000, 2728, 369484, 286, 2, 34, 26, 20, 55, 63, [[0, 2, 0], [1, 210000, 0], [2, 5062, 2], [3, 5000, 1]]]],
};
const CRAFTS_GZ = await gzipJson(CRAFTS_PAYLOAD);

test("GET /api/market/crafts streams the stored gzip bytes untouched, cached like the market", async () => {
  for (const [overrides, cache] of [
    [{}, "private, max-age=60"],
    [{ PUBLIC_MARKET: "true" }, "public, max-age=60"],
  ] as const) {
    const res = await crafts(ctx(testEnv({ crafts: CRAFTS_GZ }, overrides), { url: CRAFTS }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Cache-Control")).toBe(cache);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(CRAFTS_GZ)); // never parsed or re-encoded
  }
});

test("GET /api/market/crafts is a clean 404 naming the key until the next export publishes `crafts`", async () => {
  const res = await crafts(ctx(testEnv({ deals: DEALS_GZ }, { PUBLIC_MARKET: "true" }), { url: CRAFTS }));
  expect(res.status).toBe(404);
  expect(res.headers.get("Content-Type")).toBe("application/json");
  expect(res.headers.get("Content-Encoding")).toBeNull();
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ error: "not_found", key: "crafts" });
});

test("/api/market/crafts is gated exactly like the other market routes, in any letter case", async () => {
  const open = testEnv({ crafts: CRAFTS_GZ }, { PUBLIC_MARKET: "true" });
  for (const url of [CRAFTS, `${ORIGIN}/API/MARKET/CRAFTS`, `${ORIGIN}/api/Market/Crafts`]) {
    expect(await (await middleware(ctx(open, { url }))).text(), url).toBe("next");
  }
  for (const overrides of [{}, { PUBLIC_MARKET: "false" }]) {
    const closed = testEnv({ crafts: CRAFTS_GZ }, overrides);
    for (const url of [CRAFTS, `${ORIGIN}/API/MARKET/CRAFTS`]) {
      const anonymous = await middleware(ctx(closed, { url }));
      expect(anonymous.status, url).toBe(401);
      expect(await anonymous.json()).toEqual({ error: "unauthorized" });
      expect(await (await middleware(ctx(closed, { url, cookie: await signIn(closed) }))).text(), url).toBe("next");
    }
    const res = await crafts(ctx(closed, { url: `${ORIGIN}/API/MARKET/CRAFTS`, cookie: await signIn(closed) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=60");
  }
});

test("catalog / items / admin ops / alert-candidates stream the stored gzip bytes untouched", async () => {
  const env = testEnv({ ops: OPS_GZ, catalog: GZ, "items:15": GZ, alert_candidates: GZ });
  const cases: [Response, ArrayBuffer][] = [
    [await catalog(ctx(env)), GZ],
    [await shard(ctx(env, { params: { shard: "15" } })), GZ],
    [await candidates(ctx(env)), GZ],
    [await adminOps(ctx(env)), OPS_GZ],
  ];
  for (const [res, expected] of cases) {
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(expected));
  }
});

test("GET /api/market/ops redacts KV ops to only public freshness fields on the wire", async () => {
  const env = testEnv({ ops: OPS_GZ }, { PUBLIC_MARKET: "true" });
  const res = await ops(ctx(env));
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("application/json");
  expect(res.headers.get("Content-Encoding")).toBeNull();
  const raw = await res.text();
  for (const leaked of [
    "heartbeat",
    "private/collector-repo",
    "ah-data",
    "secret token expired",
    "inc-20261219-1802.json.gz",
    "alerts_status",
    "config_version",
    "config_source",
    "extra_internal",
    "never-leak",
  ]) {
    expect(raw, leaked).not.toContain(leaked);
  }
  const body = JSON.parse(raw) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(["generated_at", "houses", "item_count", "latest_snapshot_ts", "schema_version"]);
  expect(body).toEqual({
    schema_version: 1,
    generated_at: FULL_OPS.generated_at,
    latest_snapshot_ts: FULL_OPS.latest_snapshot_ts,
    houses: FULL_OPS.houses,
    item_count: FULL_OPS.item_count,
  });
});

test("GET /api/market/ops fails closed with 502 no-store on corrupt gzip or malformed ops payload", async () => {
  for (const bad of [GZ, await gzipJson({ schema_version: 2 }), await gzipJson("not-an-object")]) {
    const res = await ops(ctx(testEnv({ ops: bad }, { PUBLIC_MARKET: "true" })));
    expect(res.status).toBe(502);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "invalid_ops_payload" });
  }
});

test("every valid shard 0..15 maps to its own KV key; invalid shards are 400", async () => {
  for (let i = 0; i < 16; i++) {
    const res = await shard(ctx(testEnv({ [`items:${i}`]: GZ }), { params: { shard: String(i) } }));
    expect(res.status, `shard ${i}`).toBe(200);
  }
  for (const bad of ["16", "-1", "../x", "01", "1.0", "abc", "", " 3", "+3", "0x1", "15/.."]) {
    const res = await shard(ctx(testEnv({ "items:3": GZ }), { params: { shard: bad } }));
    expect(res.status, JSON.stringify(bad)).toBe(400);
    expect(res.headers.get("Content-Type")).toBe("application/json");
  }
});

test("a KV key that is not populated yet is a clean 404 JSON", async () => {
  const env = testEnv();
  const responses = [await ops(ctx(env)), await adminOps(ctx(env)), await catalog(ctx(env)), await shard(ctx(env, { params: { shard: "0" } }))];
  for (const res of responses) {
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Encoding")).toBeNull();
    expect(await res.json()).toMatchObject({ error: "not_found" });
  }
});

test("market Cache-Control follows PUBLIC_MARKET; admin routes are never cached", async () => {
  expect((await ops(ctx(testEnv({ ops: OPS_GZ })))).headers.get("Cache-Control")).toBe("private, max-age=60");
  const open = testEnv({ ops: OPS_GZ, catalog: GZ, alert_candidates: GZ, "config:alerts": CONFIG }, { PUBLIC_MARKET: "true" });
  expect((await ops(ctx(open))).headers.get("Cache-Control")).toBe("public, max-age=60");
  expect((await catalog(ctx(open))).headers.get("Cache-Control")).toBe("public, max-age=60");

  const fullOps = await adminOps(ctx(open));
  expect(fullOps.headers.get("Cache-Control")).toBe("private, no-store");
  expect(fullOps.headers.get("Content-Encoding")).toBe("gzip");

  const gz = await candidates(ctx(open));
  expect(gz.headers.get("Cache-Control")).toBe("no-store");
  expect(gz.headers.get("Content-Encoding")).toBe("gzip");

  const plain = await config(ctx(open));
  expect(plain.headers.get("Cache-Control")).toBe("no-store");
  expect(plain.headers.get("Content-Encoding")).toBeNull();
  expect(await plain.text()).toBe(CONFIG);
  expect((await config(ctx(testEnv()))).status).toBe(404);
});

test("GET /api/market/tooltip streams the stored gzip Lua as text/plain with the market Cache-Control", async () => {
  const res = await tooltip(ctx(testEnv({ tooltip_lua: TOOLTIP_GZ }, { PUBLIC_MARKET: "true" }), { url: TOOLTIP }));
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(res.headers.get("Content-Encoding")).toBe("gzip");
  expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(TOOLTIP_GZ));
  // A private deployment serves the same bytes, cacheable only by the signed-in browser.
  const closed = await tooltip(ctx(testEnv({ tooltip_lua: TOOLTIP_GZ }), { url: TOOLTIP }));
  expect(closed.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(closed.headers.get("Cache-Control")).toBe("private, max-age=60");
});

test("a missing tooltip_lua is a clean 404 JSON", async () => {
  const res = await tooltip(ctx(testEnv(), { url: TOOLTIP }));
  expect(res.status).toBe(404);
  expect(res.headers.get("Content-Type")).toBe("application/json");
  expect(res.headers.get("Content-Encoding")).toBeNull();
  expect(await res.json()).toEqual({ error: "not_found", key: "tooltip_lua" });
});

test("/api/market/tooltip is gated exactly like the other market routes, in any letter case", async () => {
  const open = testEnv({ tooltip_lua: TOOLTIP_GZ }, { PUBLIC_MARKET: "true" });
  for (const url of [TOOLTIP, `${ORIGIN}/API/MARKET/TOOLTIP`, `${ORIGIN}/api/Market/Tooltip`]) {
    expect(await (await middleware(ctx(open, { url }))).text(), url).toBe("next");
  }
  // PUBLIC_MARKET unset or "false": anonymous is 401; a session cookie passes through to the same bytes.
  for (const overrides of [{}, { PUBLIC_MARKET: "false" }]) {
    const closed = testEnv({ tooltip_lua: TOOLTIP_GZ }, overrides);
    for (const url of [TOOLTIP, `${ORIGIN}/API/MARKET/TOOLTIP`]) {
      const anonymous = await middleware(ctx(closed, { url }));
      expect(anonymous.status, url).toBe(401);
      expect(await anonymous.json()).toEqual({ error: "unauthorized" });
      expect(await (await middleware(ctx(closed, { url, cookie: await signIn(closed) }))).text(), url).toBe("next");
    }
    const res = await tooltip(ctx(closed, { url: `${ORIGIN}/API/MARKET/TOOLTIP`, cookie: await signIn(closed) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=60");
  }
});
