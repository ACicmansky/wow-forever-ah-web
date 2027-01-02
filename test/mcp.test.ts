import { describe, expect, test, vi } from "vitest";
import catalogFixture from "../fixtures/catalog.json";
import craftsFixture from "../fixtures/crafts.json";
import dealsFixture from "../fixtures/deals.json";
import { onRequest as middleware } from "../functions/_middleware";
import { onRequest as methodNotAllowed, onRequestPost } from "../functions/api/market/mcp";
import type { Env } from "../functions/_lib/auth";
import { ORIGIN, ctx, testEnv } from "./ctx";

/**
 * `POST /api/market/mcp` — the stateless Streamable-HTTP MCP endpoint — over the real `fixtures/` payloads
 * (the same files that seed the local KV for `wrangler pages dev`), gzipped exactly as the exporter stores them.
 */
const MCP = `${ORIGIN}/api/market/mcp`;
const READ_TOKEN = "read-token-0123456789abcdef0123456789abcdef";
const ICONS = "https://render.worldofwarcraft.com/forever-eu/icons/56";

function gzipText(text: string): Promise<ArrayBuffer> {
  const stream = new Response(text).body!.pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}
const gzipJson = (value: unknown) => gzipText(JSON.stringify(value));
const CATALOG_GZ = await gzipJson(catalogFixture);
const CRAFTS_GZ = await gzipJson(craftsFixture);
const DEALS_GZ = await gzipJson(dealsFixture);
/** The response body as a plain object (the JSON-RPC envelope). */
const read = async (res: Response): Promise<any> => res.json();
const live = (overrides: Partial<Env> = {}) => testEnv({ catalog: CATALOG_GZ, crafts: CRAFTS_GZ, deals: DEALS_GZ }, { PUBLIC_MARKET: "true", ...overrides });

const rpc = (env: Env, body: string, headers?: Record<string, string>) => onRequestPost(ctx(env, { url: MCP, body, headers }));
const request = (env: Env, msg: unknown) => rpc(env, JSON.stringify(msg));

/** One `tools/call`, returning the JSON-RPC envelope (`result` or `error`). */
async function call(env: Env, name: string, args?: unknown, id: unknown = 1) {
  const res = await request(env, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("application/json");
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  const body = await read(res);
  expect(body.jsonrpc).toBe("2.0");
  expect(body.id).toBe(id);
  return body;
}
/** The parsed tool result of a successful call. */
async function data(env: Env, name: string, args?: unknown): Promise<any> {
  const body = await call(env, name, args);
  expect(body.error, JSON.stringify(body)).toBeUndefined();
  expect(body.result.isError).toBe(false);
  expect(body.result.content).toHaveLength(1);
  expect(body.result.content[0].type).toBe("text");
  return JSON.parse(body.result.content[0].text);
}
/** The message of a failed tool call (`isError: true`). */
async function failure(env: Env, name: string, args?: unknown): Promise<string> {
  const body = await call(env, name, args);
  expect(body.error, JSON.stringify(body)).toBeUndefined();
  expect(body.result.isError).toBe(true);
  expect(body.result.content[0].type).toBe("text");
  return body.result.content[0].text as string;
}

test("initialize: the server card, echoing a supported protocol revision, no session, never cached", async () => {
  for (const [sent, echoed] of [["2025-06-18", "2025-06-18"], ["2025-03-26", "2025-03-26"], ["1999-01-01", "2025-06-18"], [undefined, "2025-06-18"]] as const) {
    const res = await request(live(), { jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: sent, capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Mcp-Session-Id")).toBeNull();
    expect(await res.json()).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: {
        protocolVersion: echoed,
        capabilities: { tools: {} },
        serverInfo: { name: "wow-forever-ah", version: "1.0.0" },
        instructions: expect.any(String),
      },
    });
  }
  const header = await rpc(live(), JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }), { "MCP-Protocol-Version": "2025-03-26" });
  expect((await read(header)).result.protocolVersion).toBe("2025-06-18");
});

test("ping answers an empty result; string and null ids are echoed as sent", async () => {
  for (const id of ["abc", null, 0]) {
    expect(await read(await request(live(), { jsonrpc: "2.0", id, method: "ping" }))).toEqual({ jsonrpc: "2.0", id, result: {} });
  }
});

test("notifications get no response: 202 with an empty body, known or not; a notifications/* message with an id is -32601", async () => {
  for (const msg of [{ jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }]) {
    const res = await request(live(), msg);
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  }
  const withId = await request(live(), { jsonrpc: "2.0", id: 9, method: "notifications/initialized" });
  expect(withId.status).toBe(200);
  expect(await read(withId)).toEqual({ jsonrpc: "2.0", id: 9, error: { code: -32601, message: "Method not found: notifications/initialized" } });
});

test("tools/list names the five read-only tools with object schemas that allow no stray keys", async () => {
  const res = await request(live(), { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const { result } = await read(res);
  expect(result.tools.map((tool: any) => tool.name)).toEqual(["search_items", "get_item_price", "top_crafts", "plan_leveling", "find_deals"]);
  for (const tool of result.tools) {
    expect(tool.description.length, tool.name).toBeGreaterThan(40);
    expect(tool.annotations).toEqual({ readOnlyHint: true });
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema.additionalProperties).toBe(false);
  }
  expect(result.tools[0].inputSchema).toMatchObject({ required: ["q"], properties: { q: { type: "string" }, demand: { enum: ["HIGH", "MED", "LOW"] }, kind: { enum: ["commodity", "equipment", "other"] }, limit: { minimum: 1, maximum: 50 } } });
  expect(result.tools[1].inputSchema).toMatchObject({ required: ["item_id"], properties: { item_id: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } } });
  expect(result.tools[2].inputSchema.properties).toMatchObject({
    profession: { type: "string", minLength: 1, maxLength: 60 },
    min_skill: { type: "integer", minimum: 0, maximum: 9999 },
    max_skill: { type: "integer", minimum: 0, maximum: 9999 },
    min_demand: { enum: ["HIGH", "MED", "ALL"] },
    min_net_copper: { type: "number" },
    include_bop: { type: "boolean" },
    spec: { type: "string", minLength: 1, maxLength: 60 },
    item_id: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    limit: { minimum: 1, maximum: 50 },
  });
  expect(result.tools[2].inputSchema.required).toBeUndefined();
  expect(result.tools[3].inputSchema.properties).toMatchObject({
    profession: { type: "string", minLength: 1, maxLength: 60 },
    from: { type: "integer", minimum: 1, maximum: 999, default: 1 },
    to: { type: "integer", minimum: 1, maximum: 999, default: 300 },
    mode: { enum: ["net", "mat_cost"] },
    sources: { type: "array", minItems: 1, maxItems: 32, items: { type: "string", minLength: 1, maxLength: 60 } },
    spec: { type: "string", minLength: 1, maxLength: 60 },
    class: { type: "string", minLength: 1, maxLength: 60 },
    exclude_bop: { type: "boolean", default: false },
    include_cooldowns: { type: "boolean", default: false },
    exclude_item_ids: { type: "array", minItems: 1, maxItems: 32, items: { type: "integer", minimum: 1 } },
  });
  expect(result.tools[3].inputSchema.required).toEqual(["profession"]);
  expect(result.tools[3].description).toContain("shopping list");
  expect(result.tools[4].inputSchema.properties).toMatchObject({ kind: { enum: ["buy_resell", "disenchant", "crafts"] }, limit: { minimum: 1, maximum: 50 } });
});

test("GET, DELETE, and any other method are 405 with Allow: POST — stateless, so there is no stream or session", async () => {
  for (const method of ["GET", "DELETE", "PUT", "PATCH", "HEAD", "OPTIONS"]) {
    const res = await methodNotAllowed(ctx(live(), { url: MCP, method }));
    expect(res.status, method).toBe(405);
    expect(res.headers.get("Allow"), method).toBe("POST");
    expect(res.headers.get("Cache-Control"), method).toBe("no-store");
    if (method !== "HEAD") expect(await read(res), method).toEqual({ error: "method_not_allowed" });
  }
});

test("a body over 16 KB is cut off before it is buffered: 413 with a JSON-RPC error; exactly 16 KB still parses", async () => {
  const envelope = (pad: number) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(pad) } });
  const atLimit = envelope(16 * 1024 - envelope(0).length);
  expect(atLimit).toHaveLength(16 * 1024);
  expect(await read(await rpc(live(), atLimit))).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

  const tooBig = await rpc(live(), `${atLimit} `);
  expect(tooBig.status).toBe(413);
  expect(await read(tooBig)).toMatchObject({ id: null, error: { code: -32600 } });

  // A declared size over the limit is refused without reading the stream at all.
  const declared = await rpc(live(), "{}", { "Content-Length": String(16 * 1024 + 1) });
  expect(declared.status).toBe(413);
});

test("malformed JSON is -32700; a non-envelope body is -32600; both with a null id", async () => {
  const parse = await rpc(live(), '{"jsonrpc":"2.0","id":1,"method":');
  expect(parse.status).toBe(400);
  expect(await read(parse)).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: expect.stringContaining("Parse error") } });
  for (const msg of [[], "ping", 42, null, { jsonrpc: "1.0", id: 1, method: "ping" }, { jsonrpc: "2.0", id: 1, method: 7 }, { jsonrpc: "2.0", id: {}, method: "ping" }]) {
    const res = await rpc(live(), JSON.stringify(msg));
    expect(res.status, JSON.stringify(msg)).toBe(200);
    const body = await read(res);
    expect(body.error.code, JSON.stringify(msg)).toBe(-32600);
    expect(body.id).toBeNull();
  }
  // An empty body is not a notification: it is a request that failed to parse.
  const empty = await onRequestPost(ctx(live(), { url: MCP, method: "POST" }));
  expect(empty.status).toBe(400);
  expect((await read(empty)).error.code).toBe(-32700);
});

test("an unknown method is -32601 with the id echoed", async () => {
  const res = await request(live(), { jsonrpc: "2.0", id: "req-1", method: "resources/list" });
  expect(await read(res)).toEqual({ jsonrpc: "2.0", id: "req-1", error: { code: -32601, message: expect.stringContaining("Method not found: resources/list") } });
});

test("tools/call: an unknown tool, a missing name, or bad arguments are -32602 with a message naming the problem", async () => {
  const cases: [unknown, RegExp][] = [
    [{ name: "get_price", arguments: { item_id: 1 } }, /Unknown tool "get_price". Available: search_items, get_item_price, top_crafts, plan_leveling, find_deals/],
    [{}, /needs params\.name/],
    [{ name: "search_items", arguments: "Thorium" }, /arguments must be an object/],
    [{ name: "find_deals", arguments: null }, /arguments must be an object/],
    [{ name: "search_items", arguments: {} }, /q is required/],
    [{ name: "search_items", arguments: { q: 12359 } }, /q must be a string/],
    [{ name: "search_items", arguments: { q: "  " } }, /q must not be empty/],
    [{ name: "search_items", arguments: { q: "x", demand: "EXTREME" } }, /demand must be one of: HIGH, MED, LOW/],
    [{ name: "search_items", arguments: { q: "x", limit: 51 } }, /limit must be between 1 and 50/],
    [{ name: "search_items", arguments: { q: "x", limit: 2.5 } }, /limit must be an integer/],
    [{ name: "search_items", arguments: { q: "x", sort: "name" } }, /unknown argument "sort"; allowed: q, demand, kind, limit/],
    [{ name: "get_item_price", arguments: { item_id: "12359" } }, /item_id must be an integer/],
    [{ name: "get_item_price", arguments: { item_id: 0 } }, /item_id must be between 1 and/],
    [{ name: "top_crafts", arguments: { min_demand: "LOW" } }, /min_demand must be one of: HIGH, MED, ALL/],
    [{ name: "top_crafts", arguments: { include_bop: "yes" } }, /include_bop must be a boolean/],
    [{ name: "top_crafts", arguments: { min_net_copper: "10" } }, /min_net_copper must be a finite number/],
    [{ name: "find_deals", arguments: { kind: "vendor" } }, /kind must be one of: buy_resell, disenchant, crafts/],
    [{ name: "plan_leveling", arguments: {} }, /profession is required/],
    [{ name: "plan_leveling", arguments: { profession: "  " } }, /profession must not be empty/],
    [{ name: "plan_leveling", arguments: { profession: 3 } }, /profession must be a string/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", from: 0 } }, /from must be between 1 and 999/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", to: 1000 } }, /to must be between 1 and 999/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", from: 150.5 } }, /from must be an integer/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", mode: "cheapest" } }, /mode must be one of: net, mat_cost/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", exclude_bop: "no" } }, /exclude_bop must be a boolean/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", sources: [] } }, /sources must be an array of 1\.\.32 strings/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", class: "  " } }, /class must not be empty/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", class: 3 } }, /class must be a string/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", sources: "trainer" } }, /sources must be an array of 1\.\.32 strings/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", sources: [7] } }, /sources entries must be strings of 1\.\.60 characters/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", sources: ["ok", ""] } }, /sources entries must be strings of 1\.\.60 characters/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", exclude_item_ids: [15407, -1] } }, /exclude_item_ids entries must be integers between 1 and/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", exclude_item_ids: ["15407"] } }, /exclude_item_ids entries must be integers between 1 and/],
    [{ name: "plan_leveling", arguments: { profession: "Alchemy", limit: 5 } }, /unknown argument "limit"; allowed: profession, from, to, mode, sources, spec, class, exclude_bop, include_cooldowns, exclude_item_ids/],
  ];
  for (const [params, message] of cases) {
    const body = await read(await request(live(), { jsonrpc: "2.0", id: 3, method: "tools/call", params }));
    expect(body.error.code, JSON.stringify(params)).toBe(-32602);
    expect(body.error.message, JSON.stringify(params)).toMatch(message);
    expect(body.id).toBe(3);
  }
});

test("a KV value that is not gzipped JSON is -32603 — a code and a fixed message, never a stack", async () => {
  for (const catalog of [new TextEncoder().encode("not gzip").buffer, await gzipText("<html>"), await gzipJson([1, 2, 3])]) {
    const env = testEnv({ catalog }, { PUBLIC_MARKET: "true" });
    const body = await read(await request(env, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_items", arguments: { q: "x" } } }));
    expect(body.error.code).toBe(-32603);
    expect(body.error.message).toMatch(/^Internal error: /);
    expect(body.error.message).not.toMatch(/\n\s+at |\/home\/|stack/);
    expect(body.id).toBe(1);
  }
});

test("a missing KV key is a clean isError result: dataset not yet published", async () => {
  const empty = testEnv({}, { PUBLIC_MARKET: "true" });
  for (const [name, args, key] of [
    ["search_items", { q: "x" }, "catalog"],
    ["get_item_price", { item_id: 12359 }, "catalog"],
    ["top_crafts", {}, "crafts"],
    ["plan_leveling", { profession: "Leatherworking" }, "crafts"],
    ["find_deals", {}, "deals"],
  ] as const) {
    expect(await failure(empty, name, args)).toBe(`dataset not yet published: KV key "${key}" is missing (the hourly export has not run yet)`);
  }
  // The catalog alone is enough for prices; the crafts board still needs it for names.
  const catalogOnly = testEnv({ catalog: CATALOG_GZ }, { PUBLIC_MARKET: "true" });
  expect((await data(catalogOnly, "get_item_price", { item_id: 12359 })).crafts).toBeNull();
  expect(await failure(catalogOnly, "top_crafts")).toContain('KV key "crafts" is missing');
  expect(await failure(testEnv({ crafts: CRAFTS_GZ }, { PUBLIC_MARKET: "true" }), "top_crafts")).toContain('KV key "catalog" is missing');
  expect(await failure(testEnv({ crafts: CRAFTS_GZ }, { PUBLIC_MARKET: "true" }), "plan_leveling", { profession: "Alchemy" })).toContain('KV key "catalog" is missing');
});

test("search_items: case-insensitive substring, exact id first, most traded first within a tier, totals kept", async () => {
  const thorium = await data(live(), "search_items", { q: "thorium" });
  expect(thorium.generated_at).toBe("2026-12-19T18:44:55Z");
  expect(thorium.total).toBe(2);
  expect(thorium.items.map((item: any) => item.item_id)).toEqual([12359, 12360]);
  expect(thorium.items[0]).toEqual({
    item_id: 12359,
    name: "Thorium Bar",
    quality: "COMMON",
    kind: "commodity",
    demand_conf: "HIGH",
    min_copper: 2605,
    min: "26s 05c",
    low30_copper: 2616,
    low30: "26s 16c",
    median_7d_copper: 2320.5,
    median_7d: "23s 21c",
    fresh_low_copper: 2605, // every cheap listing is fresh: the floor equals Min
    fresh_low: "26s 05c",
    vs_7d_pct: 12.7,
    verdict: "HIGH",
    supply: 7856,
    sold_per_day: 22804.71,
  });

  // An exact id outranks names; a name prefix outranks a mere substring, and most traded comes first within a tier
  // (Cured Rugged Hide sells more than Rugged Thread but only contains "rugged").
  expect((await data(live(), "search_items", { q: "12359" })).items.map((item: any) => item.item_id)).toEqual([12359]);
  expect((await data(live(), "search_items", { q: "RUGGED" })).items.map((item: any) => item.item_id)).toEqual([8170, 8171, 14341, 15407]);
  expect((await data(live(), "search_items", { q: "leather" })).items.map((item: any) => item.item_id)).toEqual([4304, 8170]); // Thick Leather outsells Rugged Leather

  // Filters apply before ranking; a limit truncates the rows, not the total.
  const equipment = await data(live(), "search_items", { q: "a", kind: "equipment" });
  expect(equipment.items.map((item: any) => item.item_id)).toEqual([15063, 15472]);
  expect(await data(live(), "search_items", { q: "potion", demand: "HIGH" })).toMatchObject({ total: 0, items: [] });
  expect(await data(live(), "search_items", { q: "potion", demand: "MED" })).toMatchObject({ total: 1, items: [{ item_id: 118, verdict: "HIGH" }] }); // +20% vs the 7d median
  const capped = await data(live(), "search_items", { q: "a", limit: 2 });
  expect(capped.items).toHaveLength(2);
  expect(capped.total).toBeGreaterThan(2);
  expect(await data(live(), "search_items", { q: "nothing-matches-this" })).toMatchObject({ total: 0, items: [] });
});

test("get_item_price: the full card with copper and g/s/c prices, verdict, timing, icon, and craft roles", async () => {
  const thorium = await data(live(), "get_item_price", { item_id: 12359 });
  expect(thorium).toEqual({
    item_id: 12359,
    name: "Thorium Bar",
    quality: "COMMON",
    item_level: 50,
    required_level: 0,
    kind: "commodity",
    price: {
      min_copper: 2605,
      min: "26s 05c",
      low30_copper: 2616,
      low30: "26s 16c",
      median_7d_copper: 2320.5,
      median_7d: "23s 21c",
      median_24h_copper: 2310.5,
      median_24h: "23s 11c",
      fresh_low_copper: 2605,
      fresh_low: "26s 05c",
      vendor_sell_copper: 600,
      vendor_sell: "6s",
      vs_7d_pct: 12.7,
    },
    verdict: "HIGH",
    verdict_text: "Priced high — 13% above the 7d median (24h median 23s 11c).",
    demand_conf: "HIGH",
    supply: 7856,
    sold_per_day: 22804.71,
    days_of_supply: 0.3,
    relist_noise: 0.23,
    best_buy: { hour_utc: 3, pct_vs_7d: -15.8 },
    best_sell: { hour_utc: 16, pct_vs_7d: 13.9 },
    icon_url: null,
    crafts: {
      crafted_by: [], // nothing crafts Thorium Bar; it is an ore smelt outside the tracked pool
      used_in: [{ spell_id: 18555, profession: "Engineering", skill_req: 260, output_item_id: 15993, output_name: null, net_profit_copper: null, net_profit: null }],
      used_in_total: 1,
    },
    generated_at: "2026-12-19T18:44:55Z",
  });

  // A stale cheap wall: the fresh floor sits well above Min, so the card carries both figures side by side.
  expect(await data(live(), "get_item_price", { item_id: 15063 })).toMatchObject({
    price: { min_copper: 420000, min: "42g 00s", fresh_low_copper: 560000, fresh_low: "56g 00s", low30_copper: 425000 },
  });

  // Arcanite Bar is both crafted (best profit first) and spent, with the spending recipe's output named.
  expect((await data(live(), "get_item_price", { item_id: 12361 })).crafts).toEqual({
    crafted_by: [{ spell_id: 17580, profession: "Alchemy", skill_req: 275, net_profit_copper: 6430, net_profit: "64s 30c" }],
    used_in: [{ spell_id: 17192, profession: "Blacksmithing", skill_req: 265, output_item_id: 15872, output_name: "Arcanite Skeleton Key", net_profit_copper: 12842, net_profit: "1g 28s 42c" }],
    used_in_total: 1,
  });

  // An item no recipe touches has no crafts block; the icon stem resolves under the envelope's CDN base.
  const lotus = await data(live(), "get_item_price", { item_id: 13468 });
  expect(lotus).toMatchObject({ name: "Black Lotus", verdict: "HIGH", price: { vs_7d_pct: 8.8 }, icon_url: `${ICONS}/132889.jpg`, crafts: null });
  // No price, no 7-day baseline → no verdict; unknown timing stays null; no listing first seen in 24 h → a null fresh floor, never a pretend zero.
  expect(await data(live(), "get_item_price", { item_id: 25 })).toMatchObject({
    name: "Worn Shortsword",
    kind: "equipment",
    verdict: "FAIR",
    verdict_text: "Fairly priced — at the 7d median (24h median 10s).",
    best_buy: null,
    best_sell: null,
    price: { median_7d_copper: 1000, fresh_low_copper: null, fresh_low: null },
  });

  expect(await failure(live(), "get_item_price", { item_id: 99999 })).toBe("Item 99999 is not in the catalog. Use search_items to find an item id.");
});

test("fresh_low on an older snapshot: a catalog without the column, or with a 0 cell, answers null — never a pretend floor", async () => {
  // A 26-column snapshot from before the column: the other prices are intact and the floor is simply absent.
  const older = { ...catalogFixture, cols: catalogFixture.cols.slice(0, 26), rows: catalogFixture.rows.map((row) => row.slice(0, 26)) };
  const olderEnv = testEnv({ catalog: await gzipJson(older), crafts: CRAFTS_GZ, deals: DEALS_GZ }, { PUBLIC_MARKET: "true" });
  expect((await data(olderEnv, "get_item_price", { item_id: 12359 })).price).toMatchObject({ min_copper: 2605, low30_copper: 2616, fresh_low_copper: null, fresh_low: null });
  expect((await data(olderEnv, "search_items", { q: "thorium" })).items[0]).toMatchObject({ min_copper: 2605, fresh_low_copper: null, fresh_low: null });
  // A 0 cell (no listing qualified) reads the same as an absent column.
  const zeroed = { ...catalogFixture, rows: catalogFixture.rows.map((row) => [...row.slice(0, 26), 0]) };
  const zeroEnv = testEnv({ catalog: await gzipJson(zeroed), crafts: CRAFTS_GZ, deals: DEALS_GZ }, { PUBLIC_MARKET: "true" });
  expect((await data(zeroEnv, "get_item_price", { item_id: 15063 })).price).toMatchObject({ min_copper: 420000, fresh_low_copper: null, fresh_low: null });
});

test("top_crafts: Leatherworking 250–300 under the default gates, net profit descending, names joined, deposits and bands", async () => {
  const lw = await data(live(), "top_crafts", { profession: "leatherworking", min_skill: 250, max_skill: 300 });
  expect(lw.total).toBe(4);
  expect(lw.crafts.map((craft: any) => craft.spell_id)).toEqual([19067, 19076, 19053, 19047]);
  expect(lw.crafts[0]).toEqual({
    spell_id: 19067,
    output_item_id: 15060,
    output_qty: 1,
    name: "Living Leggings",
    quality: "RARE",
    icon_url: `${ICONS}/133920.jpg`,
    profession: "Leatherworking",
    spec: "Elemental Leatherworking",
    category: "Armor",
    skill: { req: 275, yellow: 300, green: 325, gray: 350 },
    boe: true,
    deposit_copper: 2728,
    deposit: "27s 28c",
    mat_cost_copper: 1290288,
    mat_cost: "129g 02s 88c",
    sale_price_copper: 1750000,
    sale_price: "175g 00s",
    net_profit_copper: 369484,
    net_profit: "36g 94s 84c",
    margin_pct: 28.6,
    sold_per_day: 3.4,
    days_of_supply: 2.6,
    demand_conf: "HIGH",
    best_sell: { hour_utc: 20, pct_vs_7d: 5.5 },
    depth_cap: 63,
    reagents: [
      { item_id: 8170, name: "Rugged Leather", qty: 20, unit_price_copper: 2, unit_price: "2c", source: "ah" },
      { item_id: 7078, name: "Essence of Water", qty: 6, unit_price_copper: 210000, unit_price: "21g 00s", source: "ah" },
      { item_id: 15407, name: "Cured Rugged Hide", qty: 4, unit_price_copper: 5062, unit_price: "50s 62c", source: "subcraft" },
      { item_id: 14341, name: "Rugged Thread", qty: 2, unit_price_copper: 5000, unit_price: "50s", source: "vendor" },
    ],
  });
  expect(lw.crafts.map((craft: any) => craft.name)).toEqual(["Living Leggings", "Devilsaur Gauntlets", "Cured Rugged Hide", "Rugged Leather"]);
  expect(lw.crafts[1].skill).toEqual({ req: 290, yellow: 315, green: 340, gray: 365 });
});

test("top_crafts gates: BoP hidden by default, deposit -1 is unknown (null), HIGH-only, item focus with roles", async () => {
  const all = await data(live(), "top_crafts", { profession: "Leatherworking", min_demand: "ALL" });
  // The unproven custom-item craft (spell -1, LOW demand) shows once the demand gate is lifted; its deposit was never known.
  expect(all.crafts.map((craft: any) => craft.output_item_id)).toEqual([15060, 15063, 9375, 15407, 8170, 15064]); // the unsolved Dragonscale recipe last, its net unknown
  expect(all.crafts[2]).toMatchObject({ spell_id: -1, name: null, deposit_copper: null, deposit: null, boe: null, demand_conf: "LOW", sold_per_day: null, net_profit_copper: 242418 });

  // Charger's Belt (req 100) is bind-on-pickup: hidden until include_bop, then present with boe false.
  const withBop = await data(live(), "top_crafts", { profession: "Leatherworking", min_demand: "ALL", include_bop: true });
  expect(withBop.crafts.map((craft: any) => craft.output_item_id)).toEqual([15060, 15063, 9375, 15407, 8170, 15472, 15064]);
  expect(withBop.crafts[5]).toMatchObject({ name: "Charger's Belt", boe: false, net_profit_copper: -4867, sold_per_day: 2.7 });
  // With proven demand still required, include_bop alone does not bring it back (LOW demand, and a loss).
  expect((await data(live(), "top_crafts", { profession: "Leatherworking", include_bop: true })).total).toBe(4);

  const high = await data(live(), "top_crafts", { profession: "Leatherworking", min_demand: "HIGH" });
  expect(high.crafts.every((craft: any) => craft.demand_conf === "HIGH")).toBe(true);
  expect(high.total).toBe(4);
  // min_net_copper drops the break-even craft; a spec must name a table entry.
  expect((await data(live(), "top_crafts", { profession: "Leatherworking", min_net_copper: 1 })).total).toBe(3);
  expect((await data(live(), "top_crafts", { spec: "tribal leatherworking", min_demand: "ALL" })).crafts.map((craft: any) => craft.spell_id)).toEqual([-1]);
  expect((await data(live(), "top_crafts", { profession: "Enchanting" })).crafts).toEqual([]);
  // The profession's one tracked recipe is an unpriced placeholder (output item 0): only the ungated view shows it, all null.
  expect((await data(live(), "top_crafts", { profession: "enchanting", min_demand: "ALL" })).crafts).toEqual([
    expect.objectContaining({ spell_id: 7418, output_item_id: 0, profession: "Enchanting", net_profit_copper: null, deposit_copper: null, demand_conf: null, reagents: [expect.objectContaining({ item_id: 10938, unit_price_copper: null, source: null })] }),
  ]);

  // item_id: every recipe that crafts the item or spends it, with its role, gates as asked.
  const focus = await data(live(), "top_crafts", { item_id: 8170, min_demand: "ALL", include_bop: true });
  expect(focus.crafts.map((craft: any) => [craft.spell_id, craft.role])).toEqual([
    [19067, "reagent"],
    [19076, "reagent"],
    [-1, "reagent"],
    [19047, "output"],
  ]);
  expect(Object.keys((await data(live(), "top_crafts", { profession: "Leatherworking" })).crafts[0])).not.toContain("role");

  const unbounded = await data(live(), "top_crafts", { min_demand: "ALL", include_bop: true, limit: 50 });
  expect(unbounded.total).toBe(21);
  expect(unbounded.crafts).toHaveLength(21);
  expect(unbounded.crafts.map((craft: any) => craft.net_profit_copper)).toEqual([...unbounded.crafts.map((craft: any) => craft.net_profit_copper)].sort((a: number, b: number) => Number(a === null) - Number(b === null) || b - a));
  expect((await data(live(), "top_crafts", { min_demand: "ALL", include_bop: true, limit: 3 })).crafts).toHaveLength(3);
});

test("top_crafts: an unknown profession or spec is an isError listing the board's own options", async () => {
  expect(await failure(live(), "top_crafts", { profession: "Jewelcrafting" })).toBe('Unknown profession "Jewelcrafting". Available: Alchemy, Blacksmithing, Cooking, Enchanting, Engineering, First Aid, Leatherworking, Tailoring.');
  expect(await failure(live(), "top_crafts", { spec: "Spellfire" })).toBe('Unknown spec "Spellfire". Available: Elemental Leatherworking, Tribal Leatherworking, Dragonscale Leatherworking, Armorsmith, Weaponsmith, Master Axesmith, Master Swordsmith, Master Hammersmith, Goblin Engineer, Gnomish Engineer.');
  expect(await failure(live(), "top_crafts", { profession: "Blacksmithing", spec: "Spellfire" })).toBe('Unknown spec "Spellfire". Available: Armorsmith, Weaponsmith, Master Axesmith, Master Swordsmith, Master Hammersmith.');
  expect(await failure(live(), "top_crafts", { profession: "Alchemy", spec: "Spellfire" })).toBe('Unknown spec "Spellfire". Alchemy has none.');
  // A known spec of another profession is refused with that profession's own, instead of narrowing nothing.
  expect(await failure(live(), "top_crafts", { profession: "Blacksmithing", spec: "Goblin Engineer" })).toBe('Spec "Goblin Engineer" is not one of Blacksmithing\'s specializations. Available: Armorsmith, Weaponsmith, Master Axesmith, Master Swordsmith, Master Hammersmith.');
  expect(await failure(live(), "top_crafts", { profession: "Alchemy", spec: "Goblin Engineer" })).toBe('Spec "Goblin Engineer" is not one of Alchemy\'s specializations. Alchemy has none.');
  // The profession's own spec filters; with every profession shown, any spec does.
  expect((await data(live(), "top_crafts", { profession: "Blacksmithing", spec: "armorsmith", min_demand: "ALL" })).crafts.map((craft: any) => craft.output_item_id)).toEqual([12400]);
  expect((await data(live(), "top_crafts", { spec: "Goblin Engineer", min_demand: "ALL" })).total).toBe(1);
});

test("find_deals: one board by kind, or the counts plus the top rows of each; best net profit first, capped by limit", async () => {
  const resell = await data(live(), "find_deals", { kind: "buy_resell" });
  expect(resell).toMatchObject({ kind: "buy_resell", total: 2, generated_at: "2026-12-19T18:44:55Z", latest_snapshot_ts: 1797703374 });
  expect(resell.deals.map((deal: any) => [deal.item_id, deal.net_profit])).toEqual([[13468, 7234], [118, 2]]);
  expect(resell.deals[0]).toEqual((dealsFixture as any).buy_resell[0]); // the exporter's row, untouched

  const all = await data(live(), "find_deals");
  expect(all.counts).toEqual({ buy_resell: 2, disenchant: 1, crafts: 2, recipes: 14 });
  expect(all.buy_resell.map((deal: any) => deal.item_id)).toEqual([13468, 118]);
  expect(all.disenchant.map((deal: any) => deal.item_id)).toEqual([9375]);
  expect(all.crafts.map((deal: any) => deal.output_item_id)).toEqual([12361, 15872]); // 6430 copper ahead of 2288

  const capped = await data(live(), "find_deals", { limit: 1 });
  expect(capped.buy_resell).toHaveLength(1);
  expect(capped.disenchant).toHaveLength(1);
  expect(capped.crafts).toHaveLength(1);
  expect((await data(live(), "find_deals", { kind: "crafts", limit: 1 })).deals).toHaveLength(1);
});

test("KV payloads are cached per isolate for 60s, missing keys are never cached, and top_crafts loads in parallel", async () => {
  vi.useFakeTimers();
  try {
    const store = new Map<string, ArrayBuffer>();
    const reads: string[] = [];
    const started: string[] = [];
    const release: (() => void)[] = [];
    let markBothStarted!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      markBothStarted = resolve;
    });
    const kv = {
      get: (key: string) => {
        reads.push(key);
        return Promise.resolve(store.get(key) ?? null);
      },
    } as unknown as KVNamespace;
    const env: Env = { AH_KV: kv, PUBLIC_MARKET: "true" };

    expect(await failure(env, "find_deals")).toContain('KV key "deals" is missing');
    expect(reads).toEqual(["deals"]);
    store.set("deals", await gzipJson({}));
    expect((await read(await request(env, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_deals", arguments: {} } }))).error.code).toBe(-32603);
    store.set("deals", DEALS_GZ);
    expect((await data(env, "find_deals")).counts.buy_resell).toBe(2);
    expect((await data(env, "find_deals")).counts.buy_resell).toBe(2);
    expect(reads).toEqual(["deals", "deals", "deals"]);

    vi.advanceTimersByTime(60_000);
    expect((await data(env, "find_deals")).counts.buy_resell).toBe(2);
    expect(reads).toEqual(["deals", "deals", "deals", "deals"]);

    const coldReads: string[] = [];
    const coldKv = {
      get: (key: string) => {
        coldReads.push(key);
        const value = key === "crafts" ? CRAFTS_GZ : key === "catalog" ? CATALOG_GZ : null;
        started.push(key);
        if (started.length === 2) markBothStarted();
        if (started.length <= 2) {
          return new Promise<ArrayBuffer | null>((resolve) => {
            release.push(() => resolve(value));
          });
        }
        return Promise.resolve(value);
      },
    } as unknown as KVNamespace;
    const coldEnv: Env = { AH_KV: coldKv, PUBLIC_MARKET: "true" };
    const pending = data(coldEnv, "top_crafts", { profession: "Leatherworking" });
    await bothStarted;
    expect(started).toEqual(["crafts", "catalog"]);
    for (const fn of release) fn();
    expect((await pending).total).toBe(4);
    expect((await data(coldEnv, "top_crafts", { profession: "Leatherworking" })).total).toBe(4);
    expect(coldReads).toEqual(["crafts", "catalog"]);

    const badEnvStore = new Map<string, ArrayBuffer>([
      ["catalog", await gzipJson([1, 2, 3])],
      ["crafts", await gzipJson({})],
    ]);
    const badEnv = { AH_KV: { get: async (key: string) => badEnvStore.get(key) ?? null } as unknown as KVNamespace, PUBLIC_MARKET: "true" };
    expect((await read(await request(badEnv, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_items", arguments: { q: "thorium" } } }))).error.code).toBe(-32603);
    expect((await read(await request(badEnv, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "top_crafts", arguments: {} } }))).error.code).toBe(-32603);
    badEnvStore.set("catalog", CATALOG_GZ);
    badEnvStore.set("crafts", CRAFTS_GZ);
    expect((await data(badEnv, "search_items", { q: "thorium" })).total).toBe(2);
    expect((await data(badEnv, "top_crafts", { profession: "Leatherworking" })).total).toBe(4);
  } finally {
    vi.useRealTimers();
  }
});

test("the market gate applies: public with PUBLIC_MARKET=true, otherwise 401 without a credential and open with BOT_TOKEN_READ", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
  const through = async (env: Env, headers?: Record<string, string>) => {
    const gate = await middleware(ctx(env, { url: MCP, body, headers }));
    return gate.status === 200 && (await gate.text()) === "next" ? rpc(env, body, headers) : gate;
  };
  for (const url of [MCP, `${ORIGIN}/API/MARKET/MCP`, `${ORIGIN}/api/Market/Mcp`]) {
    expect(await (await middleware(ctx(live(), { url, body }))).text(), url).toBe("next");
  }
  expect(await read(await through(live()))).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

  for (const overrides of [{ PUBLIC_MARKET: undefined }, { PUBLIC_MARKET: "false" }]) {
    const closed = live({ BOT_TOKEN_READ: READ_TOKEN, ...overrides });
    const anonymous = await through(closed);
    expect(anonymous.status).toBe(401);
    expect(await read(anonymous)).toEqual({ error: "unauthorized" });
    const denied = await through(closed, { Authorization: "Bearer wrong-token-0123456789abcdef0123456" });
    expect(denied.status).toBe(401);
    const allowed = await through(closed, { Authorization: `Bearer ${READ_TOKEN}` });
    expect(allowed.status).toBe(200);
    expect(await read(allowed)).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  }
});

/**
 * `plan_leveling` is the site's Leveling planner over MCP: the same solver, the same fixtures, so the JSON is the
 * page's plan. Money is rounded to whole copper for the wire; quantities keep one decimal where they are expected.
 */
describe("plan_leveling", () => {
  test("Leatherworking 1–300 net of resale: the solver's plan as JSON — steps, gaps, totals, the shopping list by source, the patterns", async () => {
    const plan = await data(live(), "plan_leveling", { profession: "leatherworking" });
    expect(plan).toMatchObject({ generated_at: craftsFixture.generated_at, profession: "Leatherworking", from: 1, to: 300, mode: "net", skill_points_gained: 120, recipes_usable: 6, left_out: ["1 unpriced (a reagent has no AH, vendor, or sub-craft price)"] }); // the unsolved Dragonscale recipe
    expect(plan.steps.map((step: any) => [step.from, step.to, step.output_item_id, step.spell_id, step.name, step.icon_url])).toEqual([
      [100, 170, 15472, 19055, "Charger's Belt", null],
      [250, 275, 15407, 19053, "Cured Rugged Hide", null],
      [275, 300, 15060, 19067, "Living Leggings", `${ICONS}/133920.jpg`],
    ]);
    expect(plan.gaps).toEqual([{ from: 1, to: 100 }, { from: 170, to: 250 }]);
    // The first step in full: a BoP craft that does not sell (LOW demand) pays its full reagents, every figure in whole copper with a g/s/c twin.
    expect(plan.steps[0]).toEqual({
      from: 100,
      to: 170,
      spell_id: 19055,
      output_item_id: 15472,
      output_qty: 1,
      name: "Charger's Belt",
      icon_url: null,
      profession: "Leatherworking",
      spec: null,
      class_tier: null,
      skill: { req: 100, yellow: 120, green: 145, gray: 170 },
      colors: ["orange", "yellow", "green"],
      skill_up_pct: { at_from: 100, at_last_point: 2 },
      expected_crafts: 245,
      mat_cost_copper: 1225781,
      mat_cost: "122g 57s 81c",
      resale_copper: 0,
      resale: "0c",
      deposit_copper: 0,
      deposit: "0c",
      net_copper: 1225781,
      net: "122g 57s 81c",
      boe: false,
      pattern_sources: ["trainer"],
      reagents: [
        { item_id: 4304, name: "Thick Leather", qty: 4, unit_price_copper: 1, unit_price: "1c", source: "ah" },
        { item_id: 14341, name: "Rugged Thread", qty: 1, unit_price_copper: 5000, unit_price: "50s", source: "vendor" },
      ],
    });
    // A craft that sells credits its resale net of the cut, minus the deposit it forfeits.
    const leggings = plan.steps[2];
    expect(leggings).toMatchObject({
      spec: "Elemental Leatherworking",
      boe: true,
      pattern_sources: ["drop"],
      colors: ["orange"],
      skill_up_pct: { at_from: 100, at_last_point: 100 },
      expected_crafts: 25,
      mat_cost_copper: 32257200,
      mat_cost: "3225g 72s",
      resale_copper: 41562500,
      resale: "4156g 25s",
      deposit_copper: 68200,
      deposit: "6g 82s",
      net_copper: -9237100,
      net: "-923g 71s",
    });
    expect(leggings.reagents).toEqual([
      { item_id: 8170, name: "Rugged Leather", qty: 20, unit_price_copper: 2, unit_price: "2c", source: "ah" },
      { item_id: 7078, name: "Essence of Water", qty: 6, unit_price_copper: 210000, unit_price: "21g 00s", source: "ah" },
      { item_id: 15407, name: "Cured Rugged Hide", qty: 4, unit_price_copper: 5062, unit_price: "50s 62c", source: "subcraft" },
      { item_id: 14341, name: "Rugged Thread", qty: 2, unit_price_copper: 5000, unit_price: "50s", source: "vendor" },
    ]);
    expect(plan.totals).toEqual({
      expected_crafts: 295,
      mat_cost_copper: 33609531,
      mat_cost: "3360g 95s 31c",
      resale_copper: 41710925,
      resale: "4171g 09s 25c",
      deposit_copper: 68200,
      deposit: "6g 82s",
      net_copper: -8033194,
      net: "-803g 31s 94c",
    });
    expect(plan.shopping_list).toEqual({
      ah: [
        { item_id: 7078, name: "Essence of Water", need: 150, expected_qty: 150, unit_price_copper: 210000, unit_price: "21g 00s", cost_copper: 31500000, cost: "3150g 00s", source: "ah" },
        { item_id: 8171, name: "Rugged Hide", need: 25, expected_qty: 25, unit_price_copper: 62, unit_price: "62c", cost_copper: 1550, cost: "15s 50c", source: "ah" },
        { item_id: 8170, name: "Rugged Leather", need: 500, expected_qty: 500, unit_price_copper: 2, unit_price: "2c", cost_copper: 1000, cost: "10s", source: "ah" },
        { item_id: 4304, name: "Thick Leather", need: 980, expected_qty: 979.8, unit_price_copper: 1, unit_price: "1c", cost_copper: 980, cost: "9s 80c", source: "ah" },
      ],
      vendor: [
        { item_id: 14341, name: "Rugged Thread", need: 320, expected_qty: 320, unit_price_copper: 5000, unit_price: "50s", cost_copper: 1599801, cost: "159g 98s 01c", source: "vendor" },
      ],
      subcraft: [
        { item_id: 15407, name: "Cured Rugged Hide", need: 100, expected_qty: 100, unit_price_copper: 5062, unit_price: "50s 62c", cost_copper: 506200, cost: "50g 62s", source: "subcraft" },
      ],
    });
    expect(plan.patterns_needed).toEqual([{ spell_id: 19067, output_item_id: 15060, name: "Living Leggings", pattern_id: null, sources: ["drop"], spec: "Elemental Leatherworking" }]);
    // The same plan under mat_cost: nothing is credited for resale, so the 1c leather conversion runs from 250 to 300.
    const mats = await data(live(), "plan_leveling", { profession: "Leatherworking", mode: "mat_cost" });
    expect(mats.steps.map((step: any) => [step.from, step.to, step.output_item_id])).toEqual([
      [100, 170, 15472],
      [250, 300, 8170],
    ]);
    expect(mats.steps[1].resale_copper).toBe(0); // every craft costs its reagents
    expect(mats.totals.resale).toBe("0c");
  });

  test("the filters: BoP left out, a specialization held, pattern sources, planning around item ids, a reversed range, and the defaults", async () => {
    const ids = (plan: any) => plan.steps.map((step: any) => [step.from, step.to, step.output_item_id]);
    const bop = await data(live(), "plan_leveling", { profession: "Leatherworking", exclude_bop: true });
    expect(ids(bop)).toEqual([[250, 275, 15407], [275, 300, 15060]]);
    expect(bop.gaps).toEqual([{ from: 1, to: 250 }]);
    expect(bop.left_out).toEqual(["1 unpriced (a reagent has no AH, vendor, or sub-craft price)", "1 bind-on-pickup"]);
    // Without the Elemental spec the leggings are out: the hide runs on to 290, then Devilsaur Gauntlets (a drop pattern) take 290–300.
    const tribal = await data(live(), "plan_leveling", { profession: "Leatherworking", spec: "tribal leatherworking" });
    expect(ids(tribal)).toEqual([
      [100, 170, 15472],
      [250, 290, 15407],
      [290, 300, 15063],
    ]);
    expect(tribal.gaps).toEqual([{ from: 1, to: 100 }, { from: 170, to: 250 }]);
    expect(tribal.left_out).toEqual(["1 unpriced (a reagent has no AH, vendor, or sub-craft price)", "1 need another specialization"]);
    expect(tribal.patterns_needed).toEqual([{ spell_id: 19076, output_item_id: 15063, name: "Devilsaur Gauntlets", pattern_id: 15758, sources: ["drop"], spec: null }]);
    // Only drop patterns: nothing is learnable at 250–274 (the two drops need 275 and 290), and the plan says what was left out.
    const drops = await data(live(), "plan_leveling", { profession: "Leatherworking", from: 250, to: 275, mode: "mat_cost", sources: ["DROP"] });
    expect(ids(drops)).toEqual([]);
    expect(drops.gaps).toEqual([{ from: 250, to: 275 }]);
    expect(drops.left_out).toEqual(["1 unpriced (a reagent has no AH, vendor, or sub-craft price)", "4 need another pattern source"]);
    // Trainer patterns only, planning around the leather conversion (an unknown id simply matches nothing).
    const around = await data(live(), "plan_leveling", { profession: "Leatherworking", from: 250, to: 275, mode: "mat_cost", sources: ["trainer"], exclude_item_ids: [8170, 999999] });
    expect(ids(around)).toEqual([[250, 275, 15407]]);
    expect(around.left_out).toEqual(["1 unpriced (a reagent has no AH, vendor, or sub-craft price)", "3 need another pattern source", "1 skipped"]);
    const reversed = await data(live(), "plan_leveling", { profession: "Leatherworking", from: 300, to: 250 });
    expect([reversed.from, reversed.to]).toEqual([250, 300]);
    expect(ids(reversed)).toEqual(ids(await data(live(), "plan_leveling", { profession: "Leatherworking", from: 250, to: 300 })));
    // Alchemy's only recipe is one orange step at 275; allowing cooldown crafts changes nothing where there are none.
    const alchemy = await data(live(), "plan_leveling", { profession: "Alchemy" });
    expect(ids(alchemy)).toEqual([[275, 300, 12361]]);
    expect(alchemy.gaps).toEqual([{ from: 1, to: 275 }]);
    expect(ids(await data(live(), "plan_leveling", { profession: "Alchemy", include_cooldowns: true }))).toEqual([[275, 300, 12361]]);
    // Tailoring's one recipe is unpriced: an empty plan that says why, with nothing to buy.
    const tailoring = await data(live(), "plan_leveling", { profession: "Tailoring" });
    expect(tailoring.steps).toEqual([]);
    expect(tailoring.gaps).toEqual([{ from: 1, to: 300 }]);
    expect(tailoring.left_out).toEqual(["1 unpriced (a reagent has no AH, vendor, or sub-craft price)"]);
    expect(tailoring.shopping_list).toEqual({ ah: [], vendor: [], subcraft: [] });
    expect(tailoring.patterns_needed).toEqual([]);
    expect(tailoring.totals).toEqual({ expected_crafts: 0, mat_cost_copper: 0, mat_cost: "0c", resale_copper: 0, resale: "0c", deposit_copper: 0, deposit: "0c", net_copper: 0, net: "0c" });
    expect(tailoring.skill_points_gained).toBe(0);
    // Deduplication: the same source named twice is one restriction.
    expect(ids(await data(live(), "plan_leveling", { profession: "Leatherworking", from: 250, to: 275, mode: "mat_cost", sources: ["drop", "DROP", "trainer"] }))).toEqual([[250, 275, 8170]]);
  });

  test("Trainer-only plans the no-bit trainer recipes (pattern_id -1, source_mask 0 in the export) as the page does: real steps, never a pattern to pick up", async () => {
    // Before the fix those recipes decoded as unknown sources, and every profession answered one 1–299 gap under sources: ["trainer"].
    const ids = (plan: any) => plan.steps.map((step: any) => [step.from, step.to, step.output_item_id]);
    const bs = await data(live(), "plan_leveling", { profession: "Blacksmithing", sources: ["trainer"] });
    expect(ids(bs)).toEqual([[265, 300, 15872]]);
    expect(bs.gaps).toEqual([{ from: 1, to: 265 }]);
    expect(bs.steps[0].pattern_sources).toEqual(["trainer"]);
    expect(bs.patterns_needed).toEqual([]);
    expect(bs.recipes_usable).toBe(1);
    expect(bs.left_out).toEqual(["5 unpriced (a reagent has no AH, vendor, or sub-craft price)"]); // the five specialization rows are unsolved
    expect(ids(await data(live(), "plan_leveling", { profession: "Alchemy", sources: ["TRAINER"], from: 250, to: 300 }))).toEqual([[275, 300, 12361]]);
    // Drops only on the same profession: nothing — the trainer recipe is honestly left out as needing another source.
    const drops = await data(live(), "plan_leveling", { profession: "Alchemy", sources: ["drop"] });
    expect([drops.steps, drops.gaps, drops.left_out]).toEqual([[], [{ from: 1, to: 300 }], ["1 need another pattern source"]]);
  });

  test("an unknown profession, spec, or pattern source is an isError listing the board's own options", async () => {
    expect(await failure(live(), "plan_leveling", { profession: "Jewelcrafting" })).toBe('Unknown profession "Jewelcrafting". Available: Alchemy, Blacksmithing, Cooking, Enchanting, Engineering, First Aid, Leatherworking, Tailoring.');
    expect(await failure(live(), "plan_leveling", { profession: "Alchemy", spec: "Spellfire" })).toBe('Unknown spec "Spellfire". Alchemy has none.');
    expect(await failure(live(), "plan_leveling", { profession: "Blacksmithing", spec: "Spellfire" })).toBe('Unknown spec "Spellfire". Available: Armorsmith, Weaponsmith, Master Axesmith, Master Swordsmith, Master Hammersmith.');
    expect(await failure(live(), "plan_leveling", { profession: "Alchemy", sources: ["npc"] })).toBe('Unknown pattern source "npc". Available: vendor, drop, quest, trainer, favor, craft, fish.');
  });

  test("a known specialization of another profession is an isError naming the profession's own, not a silently ignored filter", async () => {
    const ids = (plan: any) => plan.steps.map((step: any) => [step.from, step.to, step.output_item_id]);
    expect(await failure(live(), "plan_leveling", { profession: "Alchemy", spec: "Goblin Engineer" })).toBe('Spec "Goblin Engineer" is not one of Alchemy\'s specializations. Alchemy has none.');
    expect(await failure(live(), "plan_leveling", { profession: "Alchemy", spec: " goblin engineer " })).toBe('Spec "Goblin Engineer" is not one of Alchemy\'s specializations. Alchemy has none.'); // matched like any pick, canonical in the message
    expect(await failure(live(), "plan_leveling", { profession: "Blacksmithing", spec: "Goblin Engineer" })).toBe('Spec "Goblin Engineer" is not one of Blacksmithing\'s specializations. Available: Armorsmith, Weaponsmith, Master Axesmith, Master Swordsmith, Master Hammersmith.');
    // The profession's own spec plans as before.
    expect(ids(await data(live(), "plan_leveling", { profession: "Leatherworking", spec: "tribal leatherworking" }))).toEqual([
      [100, 170, 15472],
      [250, 290, 15407],
      [290, 300, 15063],
    ]);
  });

  test("class: a known class (any case) prefers its own crafts and names the tier on each step; none leaves class and class_tier null; an unknown one is an isError listing the nine", async () => {
    // Arcanite Skeleton Key is core for a Shaman, useful for a Warrior, and nothing to a Mage; Blacksmithing has one priced recipe, so the steps do not move.
    const ids = (plan: any) => plan.steps.map((step: any) => [step.from, step.to, step.output_item_id, step.class_tier]);
    const none = await data(live(), "plan_leveling", { profession: "Blacksmithing" });
    expect([none.class, ids(none)]).toEqual([null, [[265, 300, 15872, null]]]);
    const shaman = await data(live(), "plan_leveling", { profession: "Blacksmithing", class: " shaman " });
    expect([shaman.class, ids(shaman)]).toEqual(["Shaman", [[265, 300, 15872, "core"]]]);
    expect(await data(live(), "plan_leveling", { profession: "Blacksmithing", class: "WARRIOR" })).toMatchObject({ class: "Warrior", steps: [{ class_tier: "useful" }] });
    expect(await data(live(), "plan_leveling", { profession: "Blacksmithing", class: "Mage" })).toMatchObject({ class: "Mage", steps: [{ class_tier: null }] });
    // The same plan as the page for a class with gear to prefer: Living Leggings are core for a Druid.
    const druid = await data(live(), "plan_leveling", { profession: "Leatherworking", from: 275, to: 300, class: "druid" });
    expect([druid.class, ids(druid)]).toEqual(["Druid", [[275, 300, 15060, "core"]]]);
    expect(druid.totals).toEqual((await data(live(), "plan_leveling", { profession: "Leatherworking", from: 275, to: 300 })).totals); // the preference never moves a price
    expect(await failure(live(), "plan_leveling", { profession: "Blacksmithing", class: "Death Knight" })).toBe(
      'Unknown class "Death Knight". Available: Warrior, Paladin, Hunter, Rogue, Shaman, Druid, Mage, Warlock, Priest.',
    );
    expect(await failure(live(), "plan_leveling", { profession: "Blacksmithing", class: "palidan" })).toBe(
      'Unknown class "palidan". Available: Warrior, Paladin, Hunter, Rogue, Shaman, Druid, Mage, Warlock, Priest.',
    );
  });

  test("reads the crafts and catalog keys once per call while cached, and nothing from deals", async () => {
    const reads: string[] = [];
    const kv = {
      get: (key: string) => {
        reads.push(key);
        return Promise.resolve((key === "catalog" ? CATALOG_GZ : key === "crafts" ? CRAFTS_GZ : null) as ArrayBuffer | null);
      },
    } as unknown as KVNamespace;
    const env: Env = { AH_KV: kv, PUBLIC_MARKET: "true" };
    expect((await data(env, "plan_leveling", { profession: "Tailoring" })).steps).toEqual([]);
    expect((await data(env, "plan_leveling", { profession: "Cooking" })).recipes_usable).toBe(0);
    expect(reads.sort()).toEqual(["catalog", "crafts"]);
  });
});
