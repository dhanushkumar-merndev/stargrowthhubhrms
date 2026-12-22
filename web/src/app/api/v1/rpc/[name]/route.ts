// Data calls answered in Mumbai, beside the database, instead of travelling to
// the Rust API in Singapore and back for every step. Same checks, same answers
// (server/src/app.rs, auth/routes.rs). Only reached when RPC_DATABASE_URL is
// set; when the database cannot be reached from here, Render answers instead.

import { randomUUID } from "node:crypto";
import { NotStarted, callAsSession } from "@/server/rpc-db";
import { RpcError } from "@/server/rpc-sql";
import { upstreamHeaders, upstreamUrl } from "@/server/upstream";

const BODY_LIMIT = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Our own pages only: SameSite=Lax cookies plus this stop forged calls. */
function sameOrigin(h: Headers, origin: string): boolean {
  if (h.get("sec-fetch-site") === "cross-site") return false;
  const from = h.get("origin");
  return from === null ? h.get("x-requested-with") === "hrms-web" : from === origin;
}

function cookie(h: Headers, name: string): string | null {
  for (const part of (h.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const h = req.headers;
  const sent = h.get("x-request-id") ?? "";
  const requestId = UUID.test(sent) ? sent : randomUUID();
  const answer = (status: number, body: string, more?: Record<string, string>) =>
    new Response(body, { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-request-id": requestId, ...more } });
  try {
    const https = (h.get("x-forwarded-proto") ?? new URL(req.url).protocol).startsWith("https");
    if (!sameOrigin(h, `${https ? "https" : "http"}://${h.get("host")}`)) throw new RpcError(403, "ORIGIN_REJECTED", "This request did not come from the HRMS app.");
    if (Number(h.get("content-length") ?? 0) > BODY_LIMIT) throw new RpcError(413, "REQUEST_TOO_LARGE", "The request is too large.");
    const body = await req.text();
    if (Buffer.byteLength(body) > BODY_LIMIT) throw new RpcError(413, "REQUEST_TOO_LARGE", "The request is too large.");
    const { name } = await params;
    try {
      return answer(200, await callAsSession({ token: cookie(h, https ? "__Host-hrms_session" : "hrms_session"), requestId, name, contentType: h.get("content-type"), body }));
    } catch (e) {
      if (!(e instanceof NotStarted)) throw e;
      console.error("direct data call not started, using the API", { step: e.message, cause: (e.cause as { code?: string } | undefined)?.code });
      return await viaRender(req, body, requestId);
    }
  } catch (e) {
    const err = e instanceof RpcError ? e : new RpcError(500, "INTERNAL", "Something went wrong. Please try again.", { retryable: true });
    return answer(err.status, JSON.stringify(err.body(requestId)), err.status === 429 ? { "retry-after": "30" } : undefined);
  }
}

async function viaRender(req: Request, body: string, requestId: string): Promise<Response> {
  const url = new URL(req.url);
  const headers = upstreamHeaders(req.headers, process.env.PROXY_SECRET!);
  for (const n of ["host", "connection", "content-length", "accept-encoding", "transfer-encoding"]) headers.delete(n);
  headers.set("x-request-id", requestId);
  const res = await fetch(upstreamUrl(url.pathname, url.search, process.env.API_ORIGIN!), { method: "POST", headers, body, cache: "no-store" });
  const out = new Headers(res.headers);
  for (const n of ["content-encoding", "content-length", "transfer-encoding", "connection"]) out.delete(n);
  return new Response(res.body, { status: res.status, headers: out });
}
