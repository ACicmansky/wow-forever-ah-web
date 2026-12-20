import { json, type Env } from "../../_lib/auth";
import { MAX_CONFIG_BYTES, parseConfigWriteBody, prepareConfigSave } from "../../_lib/config-validation";

const CONFIG_KEY = "config:alerts";

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const header = request.headers.get("Content-Length");
  if (header !== null) {
    const declared = Number(header);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const value = await env.AH_KV.get(CONFIG_KEY); // plain JSON, unlike the gzipped market keys
  if (value === null) return json({ error: "not_found", key: CONFIG_KEY }, 404);
  return new Response(value, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
};

/**
 * Optimistically locked config write: expects `{ expected_version: number, config: SharedAlertConfig, actor?: string }`.
 * Rejects oversized bodies (413), invalid JSON / forbidden secret keys / schema violations (400),
 * and stale versions (409 with `{ error: "version_conflict", current_version, current_config }`).
 * `?dry_run=1` runs the same checks and answers `{ dry_run: true, would_save }` without writing KV;
 * any other `dry_run` value is a 400 so a guessed "true" can never turn into a real write.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const dryRun = new URL(request.url).searchParams.get("dry_run");
  if (dryRun !== null && dryRun !== "1") return json({ error: "invalid_dry_run" }, 400);

  const rawBody = await readBoundedText(request, MAX_CONFIG_BYTES);
  if (rawBody === null) return json({ error: "payload_too_large", max_bytes: MAX_CONFIG_BYTES }, 413);

  const parsed = parseConfigWriteBody(rawBody);
  if (!parsed.ok) return json(parsed.body, parsed.status);

  const currentRaw = await env.AH_KV.get(CONFIG_KEY);
  const prepared = prepareConfigSave(parsed.expectedVersion, parsed.config, currentRaw, undefined, parsed.actor);
  if (!prepared.ok) return json(prepared.body, prepared.status);

  if (dryRun === "1") return json({ dry_run: true, would_save: prepared.nextConfig });
  await env.AH_KV.put(CONFIG_KEY, prepared.serialized);
  return json(prepared.nextConfig, 200);
};
