"use client";

import Link from "next/link";
import { type ReactNode, useId, useReducer, useState } from "react";
import type { ExplorationDraft, MissionMode } from "@/lib/control-plane/domain/types";
import type { ActionState } from "../action-state";
import type { ExplorationPath } from "../exploration-path";
import { BetaBadge, Card, WorkingDot } from "../ui";
import { DirectionField, DraftMissionButton, DraftReady, type MockupChoice } from "./drafts";
import { ExplorationStateBanner, SaveIdeaButton, SetAsideButton } from "./status";

/** The Next step panel and the path chooser. */

/** The panel's states, by precedence: converted > kept as idea > drafting > draft ready > no draft. */
export type NextStepState = "converted" | "kept" | "drafting" | "draft-ready" | "no-draft";

export function nextStepState({ converted, kept, drafting, hasDraft }: { converted: boolean; kept: boolean; drafting: boolean; hasDraft: boolean }): NextStepState {
  if (converted) return "converted";
  if (kept) return "kept";
  if (drafting) return "drafting";
  return hasDraft ? "draft-ready" : "no-draft";
}

const NEXT_STEP_BADGE: Record<NextStepState, string | undefined> = {
  converted: undefined,
  kept: "Saved as idea",
  drafting: undefined,
  "draft-ready": "Draft ready",
  "no-draft": undefined,
};

const NEXT_STEP_DESCRIPTION: Record<NextStepState, string> = {
  converted: "",
  kept: "This exploration is kept in Ideas; nothing is built until you create the mission.",
  drafting: "The Explorer is writing the mission from this conversation.",
  "draft-ready": "The Explorer drafted this mission from the conversation. Nothing is built until you create it; the Product Owner refines it first.",
  "no-draft": "When you have settled on something, the Explorer drafts the mission for you to review. Not now? Keep it as an idea for later.",
};

/**
 * The one place to decide, under the conversation (`id="decision"`): draft
 * the mission, keep it as an idea, set it aside, create the mission. Its
 * state follows `nextStepState`; a converted exploration replaces it with a
 * banner, a set-aside one shows nothing.
 */
export function NextStepPanel({
  status,
  mission,
  missionHref,
  ideaHref,
  awaiting = false,
  drafting: draftingFromServer = false,
  draft,
  defaultMode,
  images,
  mockups = [],
  draftAction,
  saveIdeaAction,
  archiveAction,
  convertAction,
  plan,
  planOpen = false,
}: {
  status: "open" | "converted" | "archived";
  mission?: { number: number };
  missionHref: string;
  /** `/ideas/<id>` of the idea kept from this exploration, once there is one. */
  ideaHref?: string;
  /** The Explorer has not answered the last question yet: the decisions wait. */
  awaiting?: boolean;
  drafting?: boolean;
  draft?: ExplorationDraft;
  defaultMode: MissionMode;
  images?: ReactNode;
  mockups?: readonly MockupChoice[];
  draftAction: (direction: string) => Promise<ActionState>;
  saveIdeaAction: (direction: string) => Promise<ActionState>;
  archiveAction: () => Promise<ActionState>;
  convertAction: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** The MVP plan panel, offered as a secondary way out behind a disclosure at the bottom of the panel. */
  plan?: ReactNode;
  /** The disclosure starts open: the exploration already has a plan. */
  planOpen?: boolean;
}) {
  const [pendingDraft, setPendingDraft] = useState(false);
  if (status === "archived") return null;
  if (status === "converted" && mission) return <ExplorationStateBanner status="converted" mission={mission} missionHref={missionHref} />;
  const drafting = draftingFromServer || pendingDraft;
  const kept = Boolean(ideaHref);
  const state = nextStepState({ converted: false, kept, drafting, hasDraft: Boolean(draft) });
  const badge = NEXT_STEP_BADGE[state];
  const keepAsIdea = kept ? null : <SaveIdeaButton action={saveIdeaAction} unavailable={awaiting ? "Available once the Explorer has answered." : undefined} />;
  const setAside = <SetAsideButton action={archiveAction} />;
  return (
    <Card id="decision" className="border-2! border-accent!">
      <div className="border-b border-surface-border px-5 py-3.5">
        <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
          Next step
          {badge ? <span className="inline-flex items-center rounded-full bg-info-soft px-2 py-px text-[11px] font-semibold text-info-strong">{badge}</span> : null}
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{NEXT_STEP_DESCRIPTION[state]}</p>
      </div>
      <div className="space-y-4 p-5">
        {kept ? (
          <div role="status" className="space-y-1.5 rounded-xl bg-info-soft px-3.5 py-3 text-info-strong">
            <p className="text-xs">Saved in Ideas with the Explorer&apos;s summary. You can still create the mission from here.</p>
            <Link href={ideaHref ?? "/ideas"} className="inline-flex text-xs font-semibold hover:underline pointer-coarse:min-h-11 pointer-coarse:items-center">
              Open idea →
            </Link>
          </div>
        ) : null}
        {drafting ? (
          <p role="status" className="flex items-center gap-2 text-sm text-accent-strong">
            <WorkingDot /> The Explorer is drafting…
          </p>
        ) : null}
        {draft ? (
          <>
            <DraftReady key={draft.at} draft={draft} action={convertAction} images={images} mockups={mockups} defaultMode={defaultMode} keepAsIdea={keepAsIdea} setAside={setAside} />
            <details className="rounded-xl border border-surface-border px-3.5 py-2.5 text-xs">
              <summary className="cursor-pointer select-none pointer-coarse:min-h-11 pointer-coarse:leading-[2.75rem]">
                <span className="font-semibold text-foreground">▸ Redraft</span> <span className="text-muted-foreground">— with a direction for the Explorer (optional)</span>
              </summary>
              <div className="mt-3 space-y-3">
                {kept ? null : <p className="text-muted-foreground">The direction also applies to “Keep as idea”.</p>}
                <DirectionField />
                <DraftMissionButton action={draftAction} label="Redraft" disabled={awaiting} onPending={setPendingDraft} />
              </div>
            </details>
          </>
        ) : (
          <>
            <DirectionField />
            <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
              <DraftMissionButton action={draftAction} label="Draft the mission" primary disabled={awaiting} onPending={setPendingDraft} />
              {keepAsIdea}
              <div className="sm:ml-auto">{setAside}</div>
            </div>
          </>
        )}
        {plan ? (
          <details open={planOpen} className="rounded-xl border border-surface-border px-3.5 py-2.5 text-xs">
            <summary className="cursor-pointer select-none font-semibold text-foreground pointer-coarse:min-h-11 pointer-coarse:leading-[2.75rem]">▸ Split into several missions (MVP plan)</summary>
            <div className="mt-3">{plan}</div>
          </details>
        ) : null}
      </div>
    </Card>
  );
}

/** The owner's choice in this session: a path picked, or the chooser reopened by "Change". */
export interface PathChoice {
  selected?: ExplorationPath;
  choosing: boolean;
}

export type PathEvent = { type: "select"; path: ExplorationPath } | { type: "change" };

export function choosePath(state: PathChoice, event: PathEvent): PathChoice {
  return event.type === "select" ? { selected: event.path, choosing: false } : { ...state, choosing: true };
}

/** The path shown: none while the chooser is open, else the owner's pick, else the one the exploration already took. */
export function resolvedPath(existing: ExplorationPath | undefined, choice: PathChoice): ExplorationPath | undefined {
  return choice.choosing ? undefined : (choice.selected ?? existing);
}

const PATHS: ReadonlyArray<{ path: ExplorationPath; title: string; description: string; tag: string }> = [
  { path: "mission", title: "Classic mission", description: "A focused feature, reviewed at each step (spec, QA, review).", tag: "Specified · tracked step by step" },
  { path: "marathon", title: "Marathon", description: "A large new piece, built alone by an agent over long runs, validated by CI.", tag: "Autonomous · long runs" },
];

/** The chooser itself, open (two selection cards) when no path is shown, else one line naming the path with "Change", then its panel. */
export function PathChooserView({
  path,
  onSelect,
  onChange,
  mission,
  marathon,
  marathonBeta = false,
}: {
  path?: ExplorationPath;
  /** Marks the marathon's card as a feature in beta. */
  marathonBeta?: boolean;
  onSelect: (path: ExplorationPath) => void;
  onChange: () => void;
  mission: ReactNode;
  marathon: ReactNode;
}) {
  const name = useId();
  if (!path) {
    return (
      <Card id="decision" className="border-2! border-accent!">
        <div className="border-b border-surface-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">How do you want to proceed?</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">Pick a path: nothing has started yet.</p>
        </div>
        <div className="p-5">
          <div role="radiogroup" aria-label="How do you want to proceed?" className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {PATHS.map((option) => (
              <label
                key={option.path}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-surface-border-strong bg-surface px-4 py-4 hover:border-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent-soft"
              >
                <input type="radio" name={name} value={option.path} checked={false} onChange={() => onSelect(option.path)} className="mt-0.5 size-4 shrink-0 accent-accent" />
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-foreground">{option.title}<BetaBadge show={marathonBeta && option.path === "marathon"} className="ml-2" /></span>
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">{option.description}</span>
                  <span className="mt-2 inline-block rounded-full bg-info-soft px-2 py-px text-[10.5px] font-semibold uppercase tracking-wide text-info-strong">{option.tag}</span>
                </span>
              </label>
            ))}
          </div>
          <p className="mt-3.5 text-center text-xs text-muted-foreground">Select a card to show the next step.</p>
        </div>
      </Card>
    );
  }
  const current = PATHS.find((option) => option.path === path);
  return (
    <>
      {/* The Next step panel carries `id="decision"` on the mission path; this line does on the marathon path. */}
      <div id={path === "marathon" ? "decision" : undefined} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          Path: <span className="font-semibold text-foreground">{current?.title}</span>
        </span>
        <span aria-hidden>·</span>
        <button type="button" onClick={onChange} className="font-semibold text-accent-strong hover:underline pointer-coarse:min-h-11">
          Change
        </button>
      </div>
      {path === "mission" ? mission : marathon}
    </>
  );
}

/**
 * Mission or marathon, picked before any panel shows. The exploration's own
 * state (a draft, a plan, a brief) preselects its path; the owner's pick lives
 * in this component only, so "Change" touches no server data.
 */
export function PathDecision({ path, mission, marathon, marathonBeta }: { path?: ExplorationPath; marathonBeta?: boolean; mission: ReactNode; marathon: ReactNode }) {
  const [choice, dispatch] = useReducer(choosePath, { choosing: false });
  return (
    <PathChooserView
      path={resolvedPath(path, choice)}
      onSelect={(selected) => dispatch({ type: "select", path: selected })}
      onChange={() => dispatch({ type: "change" })}
      mission={mission}
      marathon={marathon}
      marathonBeta={marathonBeta}
    />
  );
}
