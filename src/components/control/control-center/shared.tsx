import Link from "next/link";
import { PERIOD_INFO, type UsagePeriod } from "@/lib/control-plane/ai-usage";
import type { TokenUsage } from "@/lib/control-plane/domain/types";
import { formatCost } from "../usage";

/** What several screens of the control center share. */

/** "Sep 27" for a day, "2 PM" for an hour: what a bucket of a usage series is called. */
export function bucketLabel(from: string, period: UsagePeriod): string {
  const { bucketMs } = PERIOD_INFO[period];
  // A day's bucket is named by the day it ends on, so the last one is today.
  return period === "24h" ? new Date(from).toLocaleTimeString("en", { hour: "numeric" }) : new Date(Date.parse(from) + bucketMs - 1).toLocaleDateString("en", { month: "short", day: "numeric" });
}

/** The small outlined "View all →" in a card's header. */
export function ViewAllLink({ href, label = "View all" }: { href: string; label?: string }) {
  return (
    <Link href={href} className="whitespace-nowrap rounded-lg border border-surface-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-surface-alt">
      {label} →
    </Link>
  );
}

/** The cost, "$0" before any call (where `formatCost` says the price is unknown). */
export function formatSpent(usage: TokenUsage): string {
  return usage.calls === 0 ? "$0" : formatCost(usage);
}

export function hasCost(usage: TokenUsage): boolean {
  return usage.costUsd !== undefined;
}
