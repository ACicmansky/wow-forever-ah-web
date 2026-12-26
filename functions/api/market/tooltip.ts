import type { Env } from "../../_lib/auth";
import { marketCacheControl, streamGzip } from "../../_lib/kv";

export const onRequestGet: PagesFunction<Env> = ({ env }) =>
  streamGzip(env.AH_KV, "tooltip_lua", marketCacheControl(env), "text/plain; charset=utf-8");
