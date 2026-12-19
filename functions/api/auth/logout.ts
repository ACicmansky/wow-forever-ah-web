import { json, sessionCookie, type Env } from "../../_lib/auth";

// shortcut: the signed token only expires (30 days); add a KV session epoch when a stolen cookie must be revoked early.
export const onRequestPost: PagesFunction<Env> = ({ request }) =>
  json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request, "", 0) });
