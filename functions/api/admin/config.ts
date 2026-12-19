import { json, type Env } from "../../_lib/auth";

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const value = await env.AH_KV.get("config:alerts"); // plain JSON, unlike the gzipped market keys
  if (value === null) return json({ error: "not_found", key: "config:alerts" }, 404);
  return new Response(value, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
};
