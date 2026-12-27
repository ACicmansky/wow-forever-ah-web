import type { Env } from "../../_lib/auth";
import { marketCacheControl, streamGzip } from "../../_lib/kv";

/** The public `deals` board (Buy & Resell / Disenchant / Crafts), streamed like `catalog`; 404 until the next hourly export publishes it. */
export const onRequestGet: PagesFunction<Env> = ({ env }) => streamGzip(env.AH_KV, "deals", marketCacheControl(env));
