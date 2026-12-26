import Link from "next/link";
import type { ReactNode } from "react";
import type { IdeaDetail, IdeaListItem } from "@/lib/control-plane/service";
import { type CreateMissionAction, IdeaMissionAction } from "../idea-detail";
import { ExplorationTranscript } from "../idea-exploration";
import { buttonClass, Card, CardHeader, cx, relativeTime } from "../ui";

/** Ideas. */

/**
 * Explorations saved for later, newest first: title, the Explorer's clean
 * summary (clamped), the project and when it was saved. An idea is not a
 * mission, so nothing here shows a status, a schedule, a PR or an agent.
 */
export function IdeaList({ ideas, now, exploreHref, createMission }: { ideas: IdeaListItem[]; now: number; exploreHref: string; createMission?: CreateMissionAction }) {
  if (ideas.length === 0) {
    return (
      <div className="px-5 py-10 text-center">
        <h2 className="text-sm font-semibold text-foreground">No ideas yet</h2>
        <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">
          Explore a question with the Explorer, then choose “Keep as idea” to keep it here for later without starting a mission.
        </p>
        <Link href={exploreHref} className={cx(buttonClass("primary", "sm"), "mt-4")}>
          Start an exploration
        </Link>
      </div>
    );
  }
  return (
    <ol className="divide-y divide-surface-border">
      {ideas.map((idea) => (
        <li key={idea.id} className="px-5 py-4">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <h3 className="min-w-0 truncate text-sm font-semibold text-foreground" title={idea.title}>
              <Link href={`/ideas/${idea.id}`} className="hover:text-accent-strong hover:underline">
                {idea.title}
              </Link>
            </h3>
            <p className="shrink-0 text-[11px] text-muted-foreground">
              {idea.projectSlug ? (
                <Link href={`/projects/${idea.projectSlug}/explore/${idea.exploration.number}`} className="hover:text-foreground hover:underline">
                  {idea.projectName} · Exploration #{idea.exploration.number}
                </Link>
              ) : null}
              {idea.projectSlug ? " · " : null}
              <time dateTime={idea.createdAt} title={new Date(idea.createdAt).toLocaleString("en")}>
                Saved {relativeTime(idea.createdAt, now)}
              </time>
            </p>
          </div>
          <p className="mt-1.5 line-clamp-3 text-[13px] leading-6 text-foreground/90">{idea.summary}</p>
          {createMission ? (
            <div className="mt-2">
              <IdeaMissionAction idea={idea} action={createMission} />
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** The Ideas list while it loads: rows shaped like the final ones, so nothing jumps. */
export function IdeaListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <ol className="divide-y divide-surface-border" aria-busy="true" aria-label="Loading ideas">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="animate-pulse px-5 py-4">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <div className="h-4 w-2/5 rounded bg-surface-alt" />
            <div className="h-3 w-40 rounded bg-surface-alt" />
          </div>
          <div className="mt-2.5 space-y-2">
            <div className="h-3 w-full rounded bg-surface-alt" />
            <div className="h-3 w-4/5 rounded bg-surface-alt" />
          </div>
        </li>
      ))}
    </ol>
  );
}

/** "Idea" while it waits in the list, "Launching" while its mission is created, "Converted" once it exists: text, not color alone. */
export function IdeaStatusBadge({ status }: { status: IdeaListItem["status"] }) {
  return (
    <span
      className={cx(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold",
        status === "converted" ? "bg-success-soft text-success-strong" : "bg-info-soft text-info-strong",
      )}
    >
      {status === "converted" ? "Converted" : status === "launching" ? "Launching" : "Idea"}
    </span>
  );
}

/**
 * One idea: an "Ideas" back link, the title with its status and where it
 * came from, the page's actions (launch a mission, delete), then the
 * complete summary, then the original exploration — folded when long.
 * `actions` wraps the content with the action area (`IdeaActions`, from
 * idea-detail.tsx), which opens the mission form above it.
 */
export function IdeaDetailView({ detail, now, actions }: { detail: IdeaDetail; now: number; actions: (content: ReactNode) => ReactNode }) {
  const { idea, exploration } = detail;
  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <nav aria-label="Breadcrumb">
        <Link href="/ideas" className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline">
          ← Ideas
        </Link>
      </nav>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <IdeaStatusBadge status={idea.status} />
          {idea.projectSlug ? <span>{idea.projectName}</span> : null}
          <span aria-hidden="true">·</span>
          <time dateTime={idea.createdAt} title={new Date(idea.createdAt).toLocaleString("en")}>
            Saved {relativeTime(idea.createdAt, now)}
          </time>
          {idea.status === "converted" && idea.mission ? (
            <>
              <span aria-hidden="true">·</span>
              <Link href={`/projects/${idea.projectSlug}/missions/${idea.mission.number}`} className="hover:text-foreground hover:underline">
                Became Mission #{idea.mission.number}
              </Link>
            </>
          ) : null}
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">{idea.title}</h1>
      </header>
      {actions(
        <>
        <Card>
          <CardHeader title="Summary" />
          <p className="whitespace-pre-wrap px-5 py-4 text-[14px] leading-7 text-foreground">{idea.summary}</p>
        </Card>
        <Card>
          <CardHeader
            title="Original exploration"
            description={
              idea.projectSlug ? (
                <Link href={`/projects/${idea.projectSlug}/explore/${idea.exploration.number}`} className="hover:text-foreground hover:underline">
                  Exploration #{idea.exploration.number}
                  {exploration?.title ? ` — ${exploration.title}` : ""}
                </Link>
              ) : (
                `Exploration #${idea.exploration.number}`
              )
            }
          />
          {exploration?.messages.length ? (
            <ExplorationTranscript messages={exploration.messages} />
          ) : (
            <p className="px-5 py-4 text-xs text-muted-foreground">The original exploration is no longer available; the summary above is what was kept.</p>
          )}
        </Card>
        </>,
      )}
    </div>
  );
}

/** The idea detail screen while it loads: header, actions, summary and exploration shaped like the final ones. */
export function IdeaDetailSkeleton() {
  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8" aria-busy="true" aria-label="Loading idea">
      <div className="h-3 w-14 animate-pulse rounded bg-surface-alt" />
      <div className="animate-pulse space-y-2">
        <div className="h-3 w-48 rounded bg-surface-alt" />
        <div className="h-6 w-3/5 rounded bg-surface-alt" />
      </div>
      <div className="flex animate-pulse gap-2">
        <div className="h-7 w-28 rounded-lg bg-surface-alt" />
        <div className="h-7 w-24 rounded-lg bg-surface-alt" />
      </div>
      {["Summary", "Original exploration"].map((title, index) => (
        <Card key={title}>
          <CardHeader title={title} />
          <div className="animate-pulse space-y-2 px-5 py-4">
            <div className="h-3 w-full rounded bg-surface-alt" />
            <div className="h-3 w-11/12 rounded bg-surface-alt" />
            <div className={cx("h-3 rounded bg-surface-alt", index === 0 ? "w-3/5" : "w-4/5")} />
          </div>
        </Card>
      ))}
    </div>
  );
}
