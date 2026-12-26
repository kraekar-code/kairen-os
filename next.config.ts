import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Kairen's own feature flags are read from these files at runtime (`src/lib/control-plane/feature-flags.ts`, `src/lib/feature-flags.ts`).
  // The browser extension download zips this deploy's build of the extension (`npm run build` builds it first, Mission #401).
  outputFileTracingIncludes: { "/**/*": ["./feature-flags.json", "./feature-flags/*.json"], "/api/extension/download": ["./extension/dist/**/*"], "/extension": ["./extension/dist/manifest.json"] },
  // The pages named after Ren before the assistant became Veqi: old bookmarks and links (a session's `?session=` included) land on the new ones.
  redirects() {
    return [
      { source: "/ideas/new-with-ren", destination: "/ideas/new-with-veqi", permanent: true },
      { source: "/ren-lab", destination: "/veqi-lab", permanent: true },
    ];
  },
};

export default nextConfig;
