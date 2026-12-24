import type { Context } from "hono";
import { readLimited, type HeaderPair } from "../core/http";
import type { HonoEnv } from "./env";

export const MAX_BODY = 256 * 1024;
const HIDDEN = /^(cf-(?!ipcountry).*|x-forwarded-.*|x-real-ip|true-client-ip|cdn-loop)$/i;

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "*", "Access-Control-Allow-Headers": "*" };
// These answers contain text that a user chose, so a browser must never run them.
const SAFE = { ...CORS, "Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'", "X-Content-Type-Options": "nosniff" };

const refuse = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status, headers: SAFE });

/** Receives a webhook. It talks only to the endpoint's own object and never to the shared database. */
export async function ingest(c: Context<HonoEnv>): Promise<Response> {
  const request = c.req.raw;
  if (request.method === "OPTIONS" && request.headers.has("access-control-request-method")) return new Response(null, { status: 204, headers: SAFE });

  const id = c.req.param("id")!;
  if (!/^[a-z2-9]{20}$/.test(id)) return refuse(404, "not_found", "No endpoint has this address.");
  const { bytes, over } = await readLimited(request.body, MAX_BODY);
  if (over) return refuse(413, "too_large", "Tapwire accepts bodies up to 256 KB.");

  const url = new URL(request.url);
  const headers = ([...request.headers] as HeaderPair[]).filter(([name]) => !HIDDEN.test(name));
  const result = await c.env.ENDPOINTS.getByName(id).capture({
    method: request.method,
    path: url.pathname.slice(`/h/${id}`.length) || "/",
    query: url.search,
    headers,
    body: bytes,
  });

  switch (result.outcome) {
    case "unknown":
      return refuse(404, "not_found", "No endpoint has this address.");
    case "limited":
      return refuse(429, "rate_limited", "This endpoint accepts 120 requests a minute.");
    case "rejected":
      return refuse(401, "bad_signature", result.detail);
    case "captured": {
      const { status, contentType, body, delayMs } = result.reply;
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const empty = request.method === "HEAD" || [204, 205, 304].includes(status);
      return new Response(empty ? null : body, { status, headers: { ...SAFE, "Content-Type": contentType, "X-Tapwire-Request": result.id } });
    }
  }
}
