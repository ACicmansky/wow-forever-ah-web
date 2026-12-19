import { isPublicMarket, json, sessionExpiry, type Env } from "../../_lib/auth";

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) =>
  json({
    authenticated: (await sessionExpiry(env, request.headers.get("Cookie"))) !== null,
    publicMarket: isPublicMarket(env),
  });
