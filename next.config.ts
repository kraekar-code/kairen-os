import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Kairen's own feature flags are read from these files at runtime (`src/lib/control-plane/feature-flags.ts`, `src/lib/feature-flags.ts`).
  outputFileTracingIncludes: { "/**/*": ["./feature-flags.json", "./feature-flags/*.json"] },
  // The pages that let an app in are never shown inside another site's: a click there could be stolen.
  headers() {
    return ["/connect/authorize", "/desktop/connect"].map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "X-Frame-Options", value: "DENY" }, { key: "Referrer-Policy", value: "same-origin" }] }));
  },
  // The pages named after Ren before the assistant became Veqi: old bookmarks and links (a session's `?session=` included) land on the new ones.
  redirects() {
    return [
      { source: "/ideas/new-with-ren", destination: "/ideas/new-with-veqi", permanent: true },
      { source: "/ren-lab", destination: "/veqi-lab", permanent: true },
    ];
  },
};

export default nextConfig;
