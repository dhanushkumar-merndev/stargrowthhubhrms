// Forwarding to the Rust API on Render, shared by proxy.ts and the direct
// data route. Headers a client sends with these names are overwritten.

export function upstreamUrl(path: string, search: string, apiOrigin: string): URL {
  return new URL((path.replace(/^\/api/, "") || "/") + search, apiOrigin);
}

export function upstreamHeaders(from: Headers, secret: string): Headers {
  const headers = new Headers(from);
  headers.set("x-proxy-secret", secret);
  headers.set("x-client-ip", clientIp(from));
  headers.delete("x-forwarded-host");
  return headers;
}

// Vercel sets x-real-ip and overwrites x-forwarded-for, so both are trustworthy
// here (but not on the Rust side, which only trusts x-client-ip + secret).
function clientIp(h: Headers): string {
  return (h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "").trim();
}
