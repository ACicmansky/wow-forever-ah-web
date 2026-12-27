import type { Env } from "../../_lib/auth";
import { json } from "../../_lib/auth";
import { InvalidKvPayload, marketCacheControl, readGzipJson } from "../../_lib/kv";
import { redactPublicOps } from "../../_lib/ops";

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  let parsed: unknown;
  try {
    parsed = await readGzipJson(env.AH_KV, "ops");
  } catch (error) {
    if (!(error instanceof InvalidKvPayload)) throw error;
    return json({ error: "invalid_ops_payload" }, 502);
  }
  if (parsed === null) return json({ error: "not_found", key: "ops" }, 404);
  const redacted = redactPublicOps(parsed);
  if (!redacted) return json({ error: "invalid_ops_payload" }, 502);
  return json(redacted, 200, { "Cache-Control": marketCacheControl(env) });
};
