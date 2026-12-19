import type { Env } from "../../_lib/auth";
import { marketCacheControl, streamGzip } from "../../_lib/kv";

export const onRequestGet: PagesFunction<Env> = ({ env }) => streamGzip(env.AH_KV, "catalog", marketCacheControl(env));
