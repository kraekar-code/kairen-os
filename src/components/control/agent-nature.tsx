import { type AgentNature, NATURE_INFO } from "@/lib/control-plane/agents/flow";
import { cx } from "./ui";

const TONE: Record<AgentNature, string> = {
  autonomous: "bg-accent-soft text-accent-strong",
  specialist: "bg-info-soft text-info-strong",
  rules: "bg-surface-alt text-muted-foreground",
  simulated: "bg-warning-soft text-warning-strong",
};

/** What is really behind a seat, in one word; "Not seated" when nobody fills it. */
export function NatureBadge({ nature, className }: { nature?: AgentNature; className?: string }) {
  return (
    <span
      className={cx("inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", nature ? TONE[nature] : "bg-surface-alt text-muted-foreground", className)}
      title={nature ? NATURE_INFO[nature].description : undefined}
      data-nature={nature ?? "none"}
    >
      {nature ? NATURE_INFO[nature].label : "Not seated"}
    </span>
  );
}

/** What each word means. */
export function NatureLegend() {
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-4" data-field="nature-legend">
      {(Object.keys(NATURE_INFO) as AgentNature[]).map((nature) => (
        <div key={nature} className="space-y-1">
          <dt>
            <NatureBadge nature={nature} />
          </dt>
          <dd className="text-xs leading-5 text-muted-foreground">{NATURE_INFO[nature].description}</dd>
        </div>
      ))}
    </dl>
  );
}
