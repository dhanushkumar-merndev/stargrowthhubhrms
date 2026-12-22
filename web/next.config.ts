import type { NextConfig } from "next";

// Env: scripts/next.mjs loads the monorepo-root ../.env.local.
// On Vercel the dashboard provides the variables.

const isDev = process.env.NODE_ENV !== "production";

// Inline scripts are still allowed until P3 adds per-request nonces in proxy.ts.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src blob:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
  // Location for punching, passkeys for login/punch. Nothing else.
  {
    key: "Permissions-Policy",
    value:
      "geolocation=(self), publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(self), microphone=()",
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Next's gzip buffers proxied Server-Sent Events (/api/v1/live) until the
  // stream ends. Vercel's edge compresses responses itself (and streams SSE),
  // and the Rust API compresses its own JSON, so nothing is lost.
  compress: false,
  reactStrictMode: true,
  // Pages carry no data (each screen asks the API itself), so an opened page
  // can be shown again at once instead of being fetched from the server.
  experimental: { staleTimes: { dynamic: 300, static: 300 } },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        // The service worker must never be served stale.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;
