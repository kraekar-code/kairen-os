import type { MetadataRoute } from "next";

/** The Kairen Pocket web app manifest, served at /manifest.webmanifest. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kairen Pocket",
    short_name: "Pocket",
    description: "What waits for you, from your phone.",
    start_url: "/m",
    scope: "/",
    display: "standalone",
    background_color: "white",
    theme_color: "midnightblue",
    icons: [
      { src: "/icons/pocket-192.svg", sizes: "192x192", type: "image/svg+xml", purpose: "any" },
      { src: "/icons/pocket-512.svg", sizes: "512x512", type: "image/svg+xml", purpose: "any" },
      { src: "/icons/pocket-512.svg", sizes: "512x512", type: "image/svg+xml", purpose: "maskable" },
    ],
  };
}
