import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  // Allows the E2E test server to run alongside a developer's dev server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Cache Components is intentionally left off: almost every page reads the
  // session cookie or live marketplace data, so request-time rendering keeps
  // the data flow simple and easy to reason about.
  // No script-src policy yet: it needs a per-request nonce (see Next's CSP guide).
  headers: () => [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    },
  ],
  experimental: {
    serverActions: {
      // Uploads are capped at 4 MB in validation; Vercel's request limit is 4.5 MB.
      bodySizeLimit: "4.5mb",
    },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withNextIntl(nextConfig);
