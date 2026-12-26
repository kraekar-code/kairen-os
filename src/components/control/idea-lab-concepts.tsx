import Link from "next/link";
import type { ReactNode } from "react";
import { CONCEPT_STATUS_LABEL, CONCEPT_TYPE_LABEL, conceptLaunchView, SCORE_LABEL } from "@/lib/idea-lab/concepts";
import { CONCEPT_SCORE_KEYS, type ConceptStatus } from "@/lib/idea-lab/strategist";
import type { StoredConcept } from "@/lib/idea-lab/synthesis-store";
import type { ActionState } from "./action-state";
import { ConceptDecisionForm, type ConceptDecisionAction } from "./concept-decision-form";
import { ActionButton } from "./forms";
import { Card, EmptyState, relativeTime } from "./ui";

const STATUS_CLASS: Record<ConceptStatus, string> = {
  new: "bg-accent-soft text-accent-strong",
  go: "bg-success-soft text-success-strong",
  later: "bg-warning-soft text-warning-strong",
  rejected: "bg-danger-soft text-danger-strong",
};

export function ConceptStatusBadge({ status }: { status: ConceptStatus }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-px text-[11px] font-semibold ${STATUS_CLASS[status]}`}>{CONCEPT_STATUS_LABEL[status]}</span>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm text-foreground">{children}</dd>
    </div>
  );
}

export type ConceptLaunchAction = () => Promise<ActionState>;

/** The project launched from the concept (its link), else "Lancer comme projet" on a Go concept when `launch` is given (flag `idea-lab-launch`), else nothing. */
function ConceptLaunch({ concept, launch, projectHref }: { concept: StoredConcept; launch?: ConceptLaunchAction; projectHref?: string }) {
  const view = conceptLaunchView(concept, Boolean(launch));
  if (view === "project") {
    return (
      <p className="text-xs text-muted-foreground">
        Launched as a project
        {projectHref ? (
          <>
            {": "}
            <Link href={projectHref} className="font-medium text-accent-strong underline-offset-2 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
              Open project →
            </Link>
          </>
        ) : null}
      </p>
    );
  }
  if (view === "button" && launch) return <ActionButton action={launch} label="Lancer comme projet" pendingLabel="Launching…" variant="primary" size="sm" className="[&_button]:pointer-coarse:min-h-11" />;
  return null;
}

/**
 * One concept card: what the Strategist proposed, its six scores, the
 * inspirations it comes from (labelled by `sourceLabels`, by id, else
 * numbered), the decision taken on it, its launch as a project, and Go, Plus
 * tard and Rejeté.
 */
export function ConceptCard({
  concept,
  sourceLabels,
  decide,
  now,
  launch,
  projectHref,
}: {
  concept: StoredConcept;
  sourceLabels: Record<string, string>;
  decide: ConceptDecisionAction;
  now: number;
  launch?: ConceptLaunchAction;
  projectHref?: string;
}) {
  return (
    <Card className="overflow-hidden">
      <article aria-labelledby={`concept-${concept.id}`}>
        <div className="flex items-start justify-between gap-3 border-b border-surface-border px-5 py-3.5">
          <div className="min-w-0">
            <h2 id={`concept-${concept.id}`} className="text-sm font-semibold text-foreground">
              {concept.title}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{concept.one_liner}</p>
          </div>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="rounded-full bg-info-soft px-2 py-px text-[11px] font-medium text-info-strong">{CONCEPT_TYPE_LABEL[concept.type] ?? concept.type}</span>
            <ConceptStatusBadge status={concept.status} />
          </span>
        </div>
        <dl className="grid gap-4 px-5 py-4 lg:grid-cols-2">
          <Field label="Problem">{concept.problem}</Field>
          <Field label="Target">{concept.target}</Field>
          <Field label="Value proposition">{concept.value_prop}</Field>
          <Field label="MVP">{concept.mvp_scope}</Field>
          <Field label="Monetization">{concept.monetization}</Field>
          <Field label="Competitors">{concept.competitors.length ? concept.competitors.join(", ") : <span className="text-muted-foreground">None named</span>}</Field>
        </dl>
        <div className="border-t border-surface-border px-5 py-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Scores</h3>
          <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {CONCEPT_SCORE_KEYS.map((key) => (
              <li key={key} className="flex items-center justify-between gap-2 rounded-lg bg-surface-alt px-2.5 py-1.5 text-xs">
                <span className="min-w-0 text-muted-foreground">{SCORE_LABEL[key]}</span>
                <span className="font-semibold tabular-nums text-foreground">{concept.scores?.[key] ?? "–"}/5</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="border-t border-surface-border px-5 py-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Source inspirations</h3>
          <ul className="mt-1.5 space-y-1 text-sm">
            {concept.source_inspiration_ids.map((id, index) => (
              <li key={id}>
                <Link href={`/idea-lab/${id}`} className="text-accent-strong underline-offset-2 hover:underline">
                  {sourceLabels[id] || `Inspiration ${index + 1}`}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <div className="space-y-2 border-t border-surface-border bg-surface-alt px-5 py-3">
          {concept.status !== "new" && concept.decidedAt ? (
            <p className="text-xs text-muted-foreground">
              Decided {relativeTime(concept.decidedAt, now)}: <span className="text-foreground">“{concept.decisionReason}”</span>
            </p>
          ) : null}
          <ConceptLaunch concept={concept} launch={launch} projectHref={projectHref} />
          <ConceptDecisionForm action={decide} />
        </div>
      </article>
    </Card>
  );
}

/**
 * The Concepts screen's list, in the order given (new first). `decide(id)` is
 * the decision action for that concept, `launch(id)` its launch as a project
 * (absent with the flag `idea-lab-launch` off), and `projectHrefs` the
 * address of each launched project, by project id.
 */
export function IdeaLabConcepts({
  concepts,
  sourceLabels,
  decide,
  now,
  launch,
  projectHrefs = {},
}: {
  concepts: StoredConcept[];
  sourceLabels: Record<string, string>;
  decide: (conceptId: string) => ConceptDecisionAction;
  now: number;
  launch?: (conceptId: string) => ConceptLaunchAction;
  projectHrefs?: Record<string, string>;
}) {
  if (concepts.length === 0) {
    return (
      <Card>
        <EmptyState title="No concept yet">The Strategist proposes new concepts every Sunday evening from the week&rsquo;s inspirations.</EmptyState>
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      {concepts.map((concept) => (
        <ConceptCard
          key={concept.id}
          concept={concept}
          sourceLabels={sourceLabels}
          decide={decide(concept.id)}
          now={now}
          launch={launch && concept.status === "go" && !concept.projectId ? launch(concept.id) : undefined}
          projectHref={concept.projectId ? projectHrefs[concept.projectId] : undefined}
        />
      ))}
    </div>
  );
}
