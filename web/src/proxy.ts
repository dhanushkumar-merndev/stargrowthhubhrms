import { NextResponse, type NextRequest } from "next/server";
import { upstreamHeaders, upstreamUrl } from "@/server/upstream";

// Same-origin API (PLAN.md K7). The browser calls /api/*; we forward to the
// Rust server on Render with the shared proxy secret and the client's real IP.
// Cookies stay first-party on *.vercel.app, and the API cannot be reached
// directly on onrender.com without the secret.
//
// Data calls (/api/v1/rpc/*) are answered here in Mumbai, beside the database,
// when RPC_DATABASE_URL is set: see app/api/v1/rpc/[name]/route.ts.

const RPC = /^\/api\/v1\/rpc\/[^/]+$/;

export function proxy(request: NextRequest) {
  const apiOrigin = process.env.API_ORIGIN;
  const secret = process.env.PROXY_SECRET;
  if (!apiOrigin || !secret) {
    return new NextResponse("API not configured", { status: 503 });
  }
  const { pathname, search } = request.nextUrl;
  if (process.env.RPC_DATABASE_URL && request.method === "POST" && RPC.test(pathname)) return NextResponse.next();

  return NextResponse.rewrite(upstreamUrl(pathname, search, apiOrigin), { request: { headers: upstreamHeaders(request.headers, secret) } });
}

export const config = {
  matcher: ["/api/:path*"],
};
