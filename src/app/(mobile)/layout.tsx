import type { Metadata } from "next";
import Link from "next/link";
import { LogoMark } from "@/components/Logo";

export const metadata: Metadata = {
  title: "Kairen — Pocket",
  description: "What waits for you, from your phone.",
};

export const dynamic = "force-dynamic";

/**
 * The mobile shell: one narrow column under a shared sticky brand header, no
 * sidebar and no TopBar. The column clips (never `hidden`, which would break
 * the sticky header) whatever would overflow it sideways.
 */
export default function MobileLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-lg flex-1 flex-col overflow-x-clip bg-background text-foreground">
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b border-surface-border bg-surface px-4">
        <Link href="/m" aria-label="Kairen Pocket" className="inline-flex min-h-11 items-center gap-2.5">
          <LogoMark className="h-7 w-7 shrink-0" />
          <span className="text-[17px] font-bold uppercase tracking-wide text-foreground">Kairen</span>
        </Link>
        <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-px text-[11px] font-semibold text-accent-strong">Pocket</span>
      </header>
      <main className="flex min-w-0 flex-1 flex-col gap-4 break-words px-4 py-6">{children}</main>
    </div>
  );
}
