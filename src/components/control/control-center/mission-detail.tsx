import Link from "next/link";
import type { ReactNode } from "react";
import type { MissionReference, SplitRelation } from "@/lib/control-plane/control-center";
import type { MissionStatus } from "@/lib/control-plane/domain/types";
import { Card, CardHeader, cx, StatusBadge } from "../ui";

/** A mission's page: heading, progress and split relationships. */

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// ----- split relationships ------------------------------------------------------------------

/** "Split into N missions": marks a mission a split turned into others, readable without its color. */
export function SplitBadge({ count }: { count: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-surface-alt px-1.5 py-px text-[10px] font-semibold text-muted-foreground">
      <span aria-hidden="true">⑂</span>
      Split into {plural(count, "mission")}
    </span>
  );
}

/** A mission a split relationship points at: a link to it, or "Mission #N unavailable" when it cannot be found. */
export function MissionReferenceLink({ reference, slug, className }: { reference: MissionReference; slug: string; className?: string }) {
  if (reference.title === undefined) return <span className={cx("text-muted-foreground", className)}>Mission #{reference.number} unavailable</span>;
  return (
    <Link href={`/projects/${slug}/missions/${reference.number}`} className={cx("text-foreground hover:underline", className)}>
      #{reference.number} · {reference.title}
    </Link>
  );
}

/** "Parent: #ID · Title": where a split mission came from, in a row's metadata. */
export function SplitParentLink({ parent, slug }: { parent: MissionReference; slug: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
      <span className="shrink-0">Parent:</span>
      <MissionReferenceLink reference={parent} slug={slug} className="truncate font-medium" />
    </span>
  );
}

/** The first `count` sentences of `text` (a sentence ends at . ! or ? followed by whitespace); the whole text when it has fewer. */
export function firstSentences(text: string, count: number): string {
  const trimmed = text.trim();
  if (!trimmed || count <= 0) return "";
  return trimmed
    .split(/(?<=[.!?])\s+/)
    .slice(0, count)
    .join(" ");
}

/** A mission page's title. */
export function MissionHeading({ title }: { title: string }) {
  return <h2 className="mt-1 text-xl font-semibold tracking-tight text-pretty text-foreground">{title}</h2>;
}

/**
 * A mission's description, closed by default so the header stays short: the
 * spec's first 3 sentences (the request's when there is no spec yet), then the
 * original request as stored. Nothing when there is neither.
 */
export function MissionDescription({ summary, request }: { summary?: string; request?: string }) {
  const text = firstSentences(summary?.trim() || request || "", 3);
  const original = request?.trim() ? request : null;
  if (!text && !original) return null;
  return (
    <details className="w-full min-w-0 text-sm text-muted-foreground">
      <summary className="cursor-pointer select-none hover:text-foreground">{original ? "Description and original request" : "Description"}</summary>
      {text ? <p className="mt-2 max-w-[70ch] leading-relaxed text-pretty break-words">{text}</p> : null}
      {original ? (
        <>
          <h3 className="mt-3 text-[11px] font-semibold uppercase tracking-wide">Original request</h3>
          <div className="mt-1 whitespace-pre-line break-words rounded-lg border border-surface-border px-3 py-2">{original}</div>
        </>
      ) : null}
    </details>
  );
}

/** The five stages a mission goes through, each with the states that sit in it. */
export const MISSION_STAGES: readonly { label: string; statuses: readonly MissionStatus[] }[] = [
  { label: "Refine", statuses: ["inbox", "refining"] },
  { label: "Build", statuses: ["ready", "in_progress"] },
  { label: "Validate", statuses: ["testing", "review"] },
  { label: "Merge", statuses: ["ready_to_merge"] },
  { label: "Release", statuses: ["merged", "ready_for_release"] },
];

/** Index of the stage a status sits in; `MISSION_STAGES.length` once released; -1 when blocked or cancelled. */
export function missionStageIndex(status: MissionStatus): number {
  if (status === "released") return MISSION_STAGES.length;
  return MISSION_STAGES.findIndex((stage) => stage.statuses.includes(status));
}

/**
 * Where a mission stands, as a strip of its five stages: done stages in green,
 * the current one highlighted with what it waits on (`detail`). Nothing for a
 * blocked or cancelled mission, whose status badge already says it.
 */
export function MissionProgress({ status, detail }: { status: MissionStatus; detail?: string }) {
  const current = missionStageIndex(status);
  if (current < 0) return null;
  return (
    <ol className="flex gap-1" aria-label="Mission progress">
      {MISSION_STAGES.map((stage, index) => {
        const state = index < current ? "done" : index === current ? "current" : "pending";
        return (
          <li
            key={stage.label}
            data-state={state}
            aria-current={state === "current" ? "step" : undefined}
            title={state === "current" && detail ? `${stage.label}: ${detail}` : stage.label}
            className={cx(
              "min-w-0 border-t-[3px] pt-1 text-[11px]",
              state === "current" ? "flex-[2.5] border-accent font-semibold text-accent-strong" : "flex-1",
              state === "done" ? "border-success text-foreground" : null,
              state === "pending" ? "border-surface-border text-muted-foreground" : null,
            )}
          >
            <span className="block truncate">
              {stage.label}
              {state === "current" && detail ? <span className="font-normal"> · {detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * A mission page's "Mission relationships": the mission it was split from and
 * the missions it was split into, each with its status. Nothing when no split
 * touched it.
 */
export function MissionRelationships({ split, slug }: { split: SplitRelation; slug: string }) {
  if (!split.parent && split.children.length === 0) return null;
  return (
    <Card>
      <CardHeader title="Mission relationships" description="Missions that belong together through a split." />
      <div className="space-y-4 px-5 py-4 text-sm">
        {split.parent ? (
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Parent mission</h3>
            <p className="mt-1.5 flex items-center justify-between gap-2">
              <MissionReferenceLink reference={split.parent} slug={slug} className="min-w-0 truncate" />
              {split.parent.status ? <StatusBadge status={split.parent.status} /> : null}
            </p>
          </div>
        ) : null}
        {split.children.length > 0 ? (
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Sub-missions ({split.children.length})</h3>
            <ul className="mt-1.5 space-y-1">
              {split.children.map((child) => (
                <li key={child.id} className="flex items-center justify-between gap-2">
                  <MissionReferenceLink reference={child} slug={slug} className="min-w-0 truncate" />
                  {child.status ? <StatusBadge status={child.status} /> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/**
 * A mission page's sections, in their order: the heading, the decisions
 * waiting for you, the notices, the timeline, the developer at work across
 * the full width, then two columns — how the mission sits among the others
 * and on GitHub on the left, what it cost on the right. A missing section
 * leaves no gap.
 */
export function MissionDetailLayout({
  header,
  decisions,
  notices,
  timeline,
  now,
  relationships,
  release,
  dependencies,
  github,
  cost,
  costByRound,
  footer,
}: {
  header: ReactNode;
  decisions?: ReactNode;
  notices?: ReactNode;
  timeline: ReactNode;
  now?: ReactNode;
  relationships?: ReactNode;
  release: ReactNode;
  dependencies: ReactNode;
  github: ReactNode;
  cost: ReactNode;
  costByRound?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="space-y-6">
      {header}
      {decisions}
      {notices}
      {timeline}
      {now}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]" data-section="secondary">
        <div className="space-y-6" data-column="left">
          {relationships}
          {release}
          {dependencies}
          {github}
        </div>
        <div className="space-y-6" data-column="right">
          {cost}
          {costByRound}
        </div>
      </div>
      {footer}
    </div>
  );
}
