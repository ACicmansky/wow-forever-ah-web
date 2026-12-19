import { expect, test } from "vitest";
import { onRequestGet as ops } from "../functions/api/market/ops";
import { onRequestGet as catalog } from "../functions/api/market/catalog";
import { onRequestGet as shard } from "../functions/api/market/items/[shard]";
import { onRequestGet as candidates } from "../functions/api/admin/alert-candidates";
import { onRequestGet as config } from "../functions/api/admin/config";
import { ctx, testEnv } from "./ctx";

const GZ = new TextEncoder().encode("gzip-bytes").buffer as ArrayBuffer;
const CONFIG = '{"version":3,"updated_at":1797700000,"enabled":true}';

test("ops / catalog / items stream the stored gzip bytes untouched", async () => {
  const env = testEnv({ ops: GZ, catalog: GZ, "items:15": GZ });
  const responses = [await ops(ctx(env)), await catalog(ctx(env)), await shard(ctx(env, { params: { shard: "15" } }))];
  for (const res of responses) {
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(GZ));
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
  const responses = [await ops(ctx(env)), await catalog(ctx(env)), await shard(ctx(env, { params: { shard: "0" } }))];
  for (const res of responses) {
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Encoding")).toBeNull();
    expect(await res.json()).toMatchObject({ error: "not_found" });
  }
});

test("market Cache-Control follows PUBLIC_MARKET; admin routes are never cached", async () => {
  expect((await ops(ctx(testEnv({ ops: GZ })))).headers.get("Cache-Control")).toBe("private, max-age=60");
  const open = testEnv({ ops: GZ, alert_candidates: GZ, "config:alerts": CONFIG }, { PUBLIC_MARKET: "true" });
  expect((await ops(ctx(open))).headers.get("Cache-Control")).toBe("public, max-age=60");

  const gz = await candidates(ctx(open));
  expect(gz.headers.get("Cache-Control")).toBe("no-store");
  expect(gz.headers.get("Content-Encoding")).toBe("gzip");

  const plain = await config(ctx(open));
  expect(plain.headers.get("Cache-Control")).toBe("no-store");
  expect(plain.headers.get("Content-Encoding")).toBeNull();
  expect(await plain.text()).toBe(CONFIG);
  expect((await config(ctx(testEnv()))).status).toBe(404);
});
