import { json, type Env } from "../../_lib/auth";
import { marketCacheControl } from "../../_lib/kv";
import { redactPublicOps } from "../../_lib/ops";

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const raw = await env.AH_KV.get("ops", "arrayBuffer");
  if (raw === null) return json({ error: "not_found", key: "ops" }, 404);
  let parsed: unknown;
  try {
    const stream = new Response(raw).body;
    if (!stream) return json({ error: "invalid_ops_payload" }, 502);
    parsed = await new Response(stream.pipeThrough(new DecompressionStream("gzip"))).json();
  } catch {
    return json({ error: "invalid_ops_payload" }, 502);
  }
  const redacted = redactPublicOps(parsed);
  if (!redacted) return json({ error: "invalid_ops_payload" }, 502);
  return json(redacted, 200, { "Cache-Control": marketCacheControl(env) });
};
