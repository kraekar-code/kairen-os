import type { AnalysisEstimate } from "@/lib/control-plane/analyses";
import type { DeveloperBilling } from "@/lib/control-plane/domain/types";

/** How a deep analysis's likely cost and its billing are worded, wherever one is launched. */

function money(value: number): string {
  return value >= 10 || Number.isInteger(value) ? `$${Math.round(value)}` : `$${value.toFixed(2)}`;
}

/** What a deep analysis may cost, in words: never a promise, the ceiling is. */
export function estimateText(estimate: AnalysisEstimate | undefined): string {
  if (estimate?.past) {
    const { medianUsd, count } = estimate.past;
    return `About ${money(medianUsd)}: the median of this project's ${count === 1 ? "one deep analysis" : `${count} deep analyses`}.`;
  }
  if (estimate?.range) return `Roughly ${money(estimate.range.lowUsd)} to ${money(estimate.range.highUsd)} for a typical deep analysis on this model, from its list price: none has run on this project yet.`;
  return "No estimate for this model: none has run on this project, and Kairen has no price for it.";
}

export function billingText(billing: DeveloperBilling | undefined): string | undefined {
  if (billing === "api") return undefined;
  return billing === "plan"
    ? "It runs on the Claude plan: the cost is an estimate at API prices, counted on Costs, not a charge."
    : "It runs on the Claude plan first, then on the API key if the plan's usage limit stops it: on the plan, the cost is an estimate at API prices.";
}
