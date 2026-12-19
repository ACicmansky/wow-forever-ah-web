import { json, type Env } from "../../../_lib/auth";
import { marketCacheControl, streamGzip } from "../../../_lib/kv";

const SHARD = /^(0|[1-9]|1[0-5])$/; // canonical 0..15: no signs, leading zeros, or path tricks

export const onRequestGet: PagesFunction<Env, "shard"> = ({ params, env }) => {
  const shard = params.shard;
  if (typeof shard !== "string" || !SHARD.test(shard)) return json({ error: "invalid_shard" }, 400);
  return streamGzip(env.AH_KV, `items:${shard}`, marketCacheControl(env));
};
