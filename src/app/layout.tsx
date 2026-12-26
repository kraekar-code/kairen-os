import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, Inter, JetBrains_Mono } from "next/font/google";
import { instrumentSkinEnabled } from "@/lib/feature-flags";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  display: "swap",
});

// The Instrument skin's faces (globals.css `[data-skin="instrument"]`).
const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Kairen — AI Engineering Control Center",
  description:
    "Kairen coordinates your AI coding agents, keeps development organized and gives you one place to understand what your engineering team is doing. You manage the product. Kairen manages the AI team.",
};

export const viewport: Viewport = {
  // Follows the OS preference, like the tokens in globals.css.
  colorScheme: "light dark",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  const instrument = instrumentSkinEnabled();
  return (
    <html
      lang="en"
      data-skin={instrument ? "instrument" : undefined}
      className={`${inter.variable} ${jetbrainsMono.variable} ${instrument ? `${plexSans.variable} ${plexMono.variable}` : ""} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-background text-foreground">
        {children}
      </body>
    </html>
  );
}
