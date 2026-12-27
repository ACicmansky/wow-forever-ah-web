import type { Env } from "../../_lib/auth";
import { json } from "../../_lib/auth";
import { InvalidKvPayload } from "../../_lib/kv";
import { INSTRUCTIONS, PROTOCOL_VERSION, SERVER_INFO, SUPPORTED_PROTOCOL_VERSIONS, McpParamsError, callTool, listTools } from "../../_lib/mcp";

/**
 * `POST /api/market/mcp` — a stateless Streamable-HTTP MCP server (JSON-RPC 2.0, SEP-2575) over the live
 * market data: one request, one JSON response, no SSE stream and no `Mcp-Session-Id`. Every other method is
 * `405` with `Allow: POST`. Gated by `functions/_middleware.ts` exactly like the other market routes: public
 * while `PUBLIC_MARKET === "true"`, otherwise the session cookie or a Bearer token.
 */
const MAX_BODY_BYTES = 16 * 1024;
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string | number | null => value === null || typeof value === "string" || typeof value === "number";

const error = (id: unknown, code: number, message: string, status = 200): Response =>
  json({ jsonrpc: "2.0", id, error: { code, message } }, status);
const result = (id: unknown, value: unknown): Response => json({ jsonrpc: "2.0", id, result: value });

/** The body as text, or null past `MAX_BODY_BYTES` — read in chunks so an oversized body is cut off before it is buffered. */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** `initialize`, `ping`, `tools/list`, and `tools/call` — everything else is `-32601`. */
async function dispatch(method: string, msg: Json, request: Request, kv: KVNamespace): Promise<Response> {
  const id = msg.id;
  switch (method) {
    case "initialize": {
      // Echo the client's revision when it is one this server implements (the `MCP-Protocol-Version` header of
      // later requests counts too); otherwise answer with the newest one it does.
      const params = isRecord(msg.params) ? msg.params : {};
      const requested = params.protocolVersion ?? request.headers.get("MCP-Protocol-Version");
      const protocolVersion = typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSION;
      return result(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: listTools() });
    case "tools/call": {
      const params = msg.params;
      if (!isRecord(params) || typeof params.name !== "string") return error(id, INVALID_PARAMS, "Invalid params: tools/call needs params.name (the tool to run)");
      const args = params.arguments ?? {};
      if (!isRecord(args)) return error(id, INVALID_PARAMS, "Invalid params: params.arguments must be an object");
      try {
        return result(id, await callTool(params.name, args, kv));
      } catch (caught) {
        if (caught instanceof McpParamsError) return error(id, INVALID_PARAMS, `Invalid params for ${params.name}: ${caught.message}`);
        // A KV key that is not the gzipped JSON it should be, or any other unexpected failure: a code, never a stack or a secret.
        return error(id, INTERNAL_ERROR, `Internal error: ${caught instanceof InvalidKvPayload ? `KV key "${caught.key}" is not readable gzip JSON` : "the tool could not run"}`);
      }
    }
    default:
      return error(id, METHOD_NOT_FOUND, `Method not found: ${method}`);
  }
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = await readBody(request);
  if (body === null) return error(null, INVALID_REQUEST, `Request body exceeds ${MAX_BODY_BYTES} bytes`, 413);
  let msg: unknown;
  try {
    msg = JSON.parse(body);
  } catch {
    return error(null, PARSE_ERROR, "Parse error: request body is not valid JSON", 400);
  }
  if (!isRecord(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return error(null, INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC 2.0 object with jsonrpc "2.0" and a string method');
  }
  if (msg.id !== undefined && !isId(msg.id)) return error(null, INVALID_REQUEST, "Invalid Request: id must be a string, number, or null");
  // A notification (no id, like notifications/initialized) gets no response at all.
  if (msg.id === undefined || msg.method.startsWith("notifications/")) return new Response(null, { status: 202 });
  return dispatch(msg.method, msg, request, env.AH_KV);
};

/** Stateless: `GET` (no SSE stream), `DELETE` (no session to end), and anything else is `405` with `Allow: POST`. */
export const onRequest: PagesFunction<Env> = () => json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
