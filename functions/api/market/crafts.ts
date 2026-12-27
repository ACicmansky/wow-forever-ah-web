import type { Env } from "../../_lib/auth";
import { marketCacheControl, streamGzip } from "../../_lib/kv";

/** The public `crafts` board (every tracked recipe priced once), streamed like `deals`; 404 until the next hourly export publishes it. */
export const onRequestGet: PagesFunction<Env> = ({ env }) => streamGzip(env.AH_KV, "crafts", marketCacheControl(env));
