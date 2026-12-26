import { isPublicMarket, json, type Env } from "./auth";

/** Browser caching follows the access class: shared caches may only keep market data once it is public. */
export function marketCacheControl(env: Env): string {
  return isPublicMarket(env) ? "public, max-age=60" : "private, max-age=60";
}

/**
 * Streams the exact gzip bytes Segment 1 stored in KV; the browser decompresses, the Worker never parses.
 * Every key is JSON except `tooltip_lua`, which passes its own `contentType`.
 */
export async function streamGzip(kv: KVNamespace, key: string, cacheControl: string, contentType: string = "application/json"): Promise<Response> {
  const value = await kv.get(key, "arrayBuffer");
  if (value === null) return json({ error: "not_found", key }, 404);
  return new Response(value, {
    // Workers compress whatever carries Content-Encoding unless told the body is already encoded.
    encodeBody: "manual",
    headers: { "Content-Type": contentType, "Content-Encoding": "gzip", "Cache-Control": cacheControl },
  });
}
