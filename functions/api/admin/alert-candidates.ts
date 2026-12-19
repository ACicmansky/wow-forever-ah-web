import type { Env } from "../../_lib/auth";
import { streamGzip } from "../../_lib/kv";
export const onRequestGet: PagesFunction<Env> = ({ env }) => streamGzip(env.AH_KV, "alert_candidates", "no-store");
