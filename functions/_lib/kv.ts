import { isPublicMarket, json, type Env } from "./auth";

/** Browser caching follows the access class: shared caches may only keep market data once it is public. */
export function marketCacheControl(env: Env): string {
  return isPublicMarket(env) ? "public, max-age=60" : "private, max-age=60";
}

/** A KV value that is not the gzipped JSON its key promises (corrupt bytes, or a body that is not JSON). */
export class InvalidKvPayload extends Error {
  constructor(readonly key: string) {
    super(`KV key "${key}" is not gzipped JSON`);
  }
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

/**
 * The one parsed read of a gzip JSON key (`ops`, the MCP tools): gunzipped through the Web Standard
 * `DecompressionStream` (Workers and Node 22+ alike) and parsed once. Null when the key is not published yet;
 * throws `InvalidKvPayload` on corrupt gzip or a body that is not JSON.
 */
export async function readGzipJson(kv: KVNamespace, key: string): Promise<unknown> {
  const value = await kv.get(key, "arrayBuffer");
  if (value === null) return null;
  try {
    const stream = new Response(value).body;
    if (!stream) throw new Error("empty body");
    return await new Response(stream.pipeThrough(new DecompressionStream("gzip"))).json();
  } catch {
    throw new InvalidKvPayload(key);
  }
}
