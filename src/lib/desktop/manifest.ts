import type { MetadataRoute } from "next";

/**
 * The desktop web app manifest, served at /desktop.webmanifest and linked from
 * the authenticated shell. Installing Kairen from the dashboard (Safari's
 * "Add to Dock", Chrome's "Install") opens it on `/` rather than on the Pocket
 * screen, with a full-bleed square icon: macOS masks it into its own shape, so
 * the icon must not carry rounded corners or a transparent margin.
 */
export function desktopManifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Kairen",
    short_name: "Kairen",
    description: "Manage your software projects and the AI team that builds them.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "black",
    theme_color: "black",
    icons: [
      { src: "/icons/kairen-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/kairen-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/kairen-1024.png", sizes: "1024x1024", type: "image/png", purpose: "any" },
      { src: "/icons/kairen-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
