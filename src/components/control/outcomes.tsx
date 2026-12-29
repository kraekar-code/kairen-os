import Link from "next/link";
import { attachmentBadge, formatBytes, isImageAttachment } from "@/lib/control-plane/domain/attachments";
import type { CheckState, MissionAttachment, MissionSize, QaScreenshot, ReviewVerdict, ValidationVerdict } from "@/lib/control-plane/domain/types";
import { sentBackReason, type SentBackReason } from "@/lib/control-plane/mission-notices";
import type { MissionView } from "@/lib/control-plane/service";
import { screenshotCaption, verdictScreenshots } from "@/lib/control-plane/verdict-screenshots";
import type { StepOutcome } from "./panels";
import { cx, ExternalLink, relativeTime } from "./ui";

/**
 * What each step of a mission's timeline produced, opened from the step
 * itself: the request, the specification, the hand-over, the pull request,
 * the verdicts, the release. By timeline step id.
 */

export const CHECKS: Record<CheckState, { label: string; style: string }> = {
  none: { label: "No CI", style: "text-muted-foreground" },
  pending: { label: "CI running", style: "text-warning-strong" },
  passing: { label: "CI passing", style: "text-success-strong" },
  failing: { label: "CI failing", style: "text-danger-strong" },
};

const FILES_SHOWN = 12;

/** The Product Owner's estimate of the mission against one developer run. */
const SIZE_LABEL: Record<MissionSize, string> = { small: "Small mission", medium: "Medium mission", large: "Large mission" };

/** Attached files as thumbnails; a click opens the file full-size in a new tab. */
export function AttachmentGallery({ attachments, className }: { attachments?: readonly MissionAttachment[]; className?: string }) {
  if (!attachments?.length) return null;
  return (
    <ul className={cx("flex flex-wrap gap-3", className)} aria-label="Attached files">
      {attachments.map((attachment) => (
        <li key={attachment.url}>
          <a href={attachment.url} target="_blank" rel="noreferrer" className="group block w-36 text-xs">
            {isImageAttachment(attachment) ? (
              // eslint-disable-next-line @next/next/no-img-element -- a user upload on the Blob host, shown as is
              <img src={attachment.url} alt={attachment.name} loading="lazy" className="h-24 w-36 rounded-lg border border-surface-border object-cover" />
            ) : (
              <span className="flex h-24 w-36 items-center justify-center rounded-lg border border-surface-border bg-surface-alt font-semibold text-muted-foreground">{attachmentBadge(attachment)}</span>
            )}
            <span className="mt-1 block truncate text-foreground group-hover:underline" title={attachment.name}>
              {attachment.name}
            </span>
            <span className="text-muted">{formatBytes(attachment.size)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <h5 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</h5>;
}

/** What QA saw when it used the application: each image opens full size. */
function Screenshots({ shots }: { shots: readonly QaScreenshot[] }) {
  return (
    <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Screenshots QA took of the application">
      {shots.map((shot) => {
        const caption = screenshotCaption(shot.name);
        return (
          <li key={shot.url} className="min-w-0">
            <a href={shot.url} target="_blank" rel="noreferrer" className="block rounded-lg focus-visible:outline-2 focus-visible:outline-accent">
              {/* eslint-disable-next-line @next/next/no-img-element -- a screenshot of the client's application, shown as it was taken */}
              <img src={shot.url} alt="" loading="lazy" className="aspect-[8/5] w-full rounded-lg border border-surface-border bg-surface-alt object-cover object-top" />
              <span className="mt-1 block truncate text-[11px] text-muted-foreground" title={caption}>
                {caption}
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function Verdict({ verdict, passed, passLabel = "Passed", agentLabel, now, superseded, shots = [] }: { verdict: ValidationVerdict | ReviewVerdict; passed: boolean; passLabel?: string; agentLabel: string; now: number; superseded?: boolean; shots?: readonly QaScreenshot[] }) {
  return (
    <div className="text-xs">
      <p>
        <span className={passed ? "font-semibold text-success-strong" : "font-semibold text-danger-strong"}>{passed ? passLabel : "Changes needed"}</span>
        <span className="text-muted-foreground">
          {" "}
          · {agentLabel} · {relativeTime(verdict.at, now)}
        </span>
      </p>
      {superseded ? <p className="mt-0.5 text-[11px] font-medium text-warning-strong">On the version before the corrections — checked again once they are pushed.</p> : null}
      <p className="mt-0.5 leading-5 text-foreground">{verdict.summary}</p>
      {shots.length > 0 ? <Screenshots shots={shots} /> : null}
      {verdict.findings.length > 0 ? (
        <Foldable summary={`Show the ${verdict.findings.length} finding${verdict.findings.length === 1 ? "" : "s"}`} text={verdict.findings.join("\n")}>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {verdict.findings.map((finding) => (
              <li key={finding}>{finding}</li>
            ))}
          </ul>
        </Foldable>
      ) : null}
      {verdict.notes?.length ? (
        <Foldable summary="Show the notes" text={verdict.notes.join("\n")}>
          <p className="mt-2 text-[11px] font-medium text-muted-foreground">Notes — not sent back to the developer</p>
          <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
            {verdict.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Foldable>
      ) : null}
    </div>
  );
}

const SENT_BACK_BY: Record<SentBackReason["by"], string> = { ci: "CI", qa: "QA", review: "Code review", conflict: "Merge conflict", closed: "Pull request closed" };

function SentBack({ reason, limit, developerLabel, now }: { reason: SentBackReason; limit: number; developerLabel: string; now: number }) {
  return (
    <div className="text-xs">
      <p>
        <span className="font-semibold text-warning-strong">{SENT_BACK_BY[reason.by]}</span>
        <span className="text-muted-foreground">
          {" "}
          · sent back to {developerLabel} · correction round {reason.round} of {limit} · {relativeTime(reason.at, now)}
        </span>
      </p>
      <p className="mt-0.5 leading-5 text-foreground">{reason.headline}.</p>
      {reason.asked.length > 0 ? (
        <Foldable summary="Show what was asked" text={reason.asked.join("\n")}>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {reason.asked.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Foldable>
      ) : null}
    </div>
  );
}

const LONG_TEXT = 600;

/** Short text is shown as is; a long one folds into a closed disclosure rather than stretching the pane. */
function Foldable({ summary, text, children }: { summary: string; text: string; children: React.ReactNode }) {
  if (text.length <= LONG_TEXT) return <>{children}</>;
  return (
    <details>
      <summary className="cursor-pointer text-xs font-medium text-accent-strong">{summary}</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

export function missionOutcomes(view: MissionView, now: number, agentLabel: (agentId: string) => string, developerLabel: string): Record<string, StepOutcome> {
  const { mission, project } = view;
  const { spec, pullRequest: pr } = mission;
  const outcomes: Record<string, StepOutcome> = {};

  outcomes.received = {
    label: "Your request",
    content: (
      <div className="space-y-3">
        <Foldable summary="Show the full request" text={mission.request}>
          <blockquote className="whitespace-pre-line text-[13px] leading-5 text-foreground">{mission.request}</blockquote>
        </Foldable>
        <AttachmentGallery attachments={mission.attachments} />
      </div>
    ),
  };

  if (spec) {
    // Only a real QA agent's pass verifies the criteria; a simulated one assumes it.
    const verified = mission.qa?.verdict === "pass" && mission.qa.agentId !== "simulation";
    outcomes.specified = {
      label: "Specification",
      hint: `${spec.acceptanceCriteria.length} acceptance criteri${spec.acceptanceCriteria.length === 1 ? "on" : "a"}`,
      content: (
        <div className="space-y-3 text-[13px]">
          <Foldable summary="Show the full summary" text={spec.summary}>
            <p className="whitespace-pre-line leading-5 text-foreground">{spec.summary}</p>
          </Foldable>
          {spec.size ? (
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{SIZE_LABEL[spec.size]}</span>
              {spec.size === "large" ? " — more than one developer run is likely to finish it" : ""}
            </p>
          ) : null}
          <div>
            <Heading>Acceptance criteria{verified ? " · verified by QA" : ""}</Heading>
            <ul className="mt-1 space-y-0.5">
              {spec.acceptanceCriteria.map((criterion) => (
                <li key={criterion} className="flex gap-2 leading-5">
                  <span className={cx("mt-px text-xs", verified ? "text-success-strong" : "text-muted")}>{verified ? "✓" : "○"}</span>
                  {criterion}
                </li>
              ))}
            </ul>
          </div>
          {spec.impactedAreas.length > 0 ? (
            <div>
              <Heading>Expected areas</Heading>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {spec.impactedAreas.map((area) => (
                  <code key={area} className="rounded-md bg-surface-alt px-1.5 py-0.5 font-mono text-xs text-foreground">
                    {area}
                  </code>
                ))}
              </div>
            </div>
          ) : null}
          {spec.strategy ? (
            <div>
              <Heading>Development strategy</Heading>
              <Foldable summary="Show the full strategy" text={spec.strategy}>
                <p className="mt-1 leading-5">{spec.strategy}</p>
              </Foldable>
            </div>
          ) : null}
          {spec.designRequired ? (
            <div>
              <Heading>Design</Heading>
              <p className="mt-1 whitespace-pre-line leading-5">{spec.designNotes === undefined ? "Product Design will define the experience before development." : spec.designNotes || "Design was needed but no designer is on the team."}</p>
            </div>
          ) : null}
          {spec.outOfScope.length > 0 ? (
            <div>
              <Heading>Out of scope</Heading>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {spec.outOfScope.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ),
    };
  }

  if (mission.issue || mission.dispatch?.externalUrl) {
    outcomes.assigned = {
      label: "Hand-over",
      content: (
        <p className="text-xs leading-5 text-foreground">
          {mission.issue ? (
            <>
              GitHub issue <ExternalLink href={mission.issue.url}>#{mission.issue.number}</ExternalLink>
            </>
          ) : null}
          {mission.branch && !pr ? (
            <span className="text-muted-foreground">
              {mission.issue ? " · " : ""}Kairen branch <code className="font-mono">{mission.branch}</code>
            </span>
          ) : null}
          {mission.dispatch?.externalUrl ? (
            <>
              <br />
              <ExternalLink href={mission.dispatch.externalUrl}>The task as {developerLabel} received it ↗</ExternalLink>
              <span className="text-muted-foreground">
                {" "}
                · {relativeTime(mission.dispatch.at, now)}
                {(mission.dispatch.attempt ?? 1) > 1 ? ` · hand-over ${mission.dispatch.attempt}` : ""}
              </span>
            </>
          ) : null}
        </p>
      ),
    };
  }

  if (pr) {
    outcomes.pull_request = {
      label: "Pull request",
      hint: `${pr.files.length} file${pr.files.length === 1 ? "" : "s"}`,
      content: (
        <div className="text-xs">
          <p className="leading-5">
            {pr.simulated || !pr.url ? <span className="font-medium">PR #{pr.number} (simulated)</span> : <ExternalLink href={pr.url}>PR #{pr.number} ↗</ExternalLink>}
            <span className="text-foreground"> {pr.title}</span>
          </p>
          <p className="mt-0.5 text-muted-foreground">
            {pr.state}
            {pr.state === "open" ? (
              <>
                {" · "}
                <span className={CHECKS[pr.checks].style}>{CHECKS[pr.checks].label}</span>
                {pr.mergeable === false ? <span className="text-danger-strong"> · conflicts with {project.repository?.defaultBranch ?? "main"}</span> : null}
                {pr.behind ? " · behind" : ""}
              </>
            ) : null}
            {" · "}
            <code className="font-mono">{pr.branch}</code>
          </p>
          {pr.files.length > 0 ? (
            <ul className="mt-1.5 space-y-0.5">
              {pr.files.slice(0, FILES_SHOWN).map((file) => (
                <li key={file} className="truncate font-mono text-[11px] text-foreground">
                  {file}
                </li>
              ))}
              {pr.files.length > FILES_SHOWN ? <li className="text-[11px] text-muted-foreground">+ {pr.files.length - FILES_SHOWN} more</li> : null}
            </ul>
          ) : null}
        </div>
      ),
    };
  }

  // Back in development after a send-back: the verdicts below were given on the version before the corrections.
  const sentBack = sentBackReason(mission);
  if (sentBack) {
    const limit = project.settings.maxCorrectionRounds + (mission.correctionAllowance ?? 0);
    outcomes.developed = { label: "Why it came back", hint: SENT_BACK_BY[sentBack.by], content: <SentBack reason={sentBack} limit={limit} developerLabel={developerLabel} now={now} /> };
  }
  if (mission.qa) {
    const passed = mission.qa.verdict === "pass";
    outcomes.qa = { label: "QA verdict", hint: passed ? (sentBack ? "passed, before corrections" : "passed") : "changes needed", content: <Verdict verdict={mission.qa} passed={passed} agentLabel={agentLabel(mission.qa.agentId)} now={now} superseded={Boolean(sentBack)} shots={verdictScreenshots(mission)} /> };
  }
  if (mission.review) {
    const passed = mission.review.verdict === "approve";
    outcomes.review = { label: "Review verdict", hint: passed ? "approved" : "changes needed", content: <Verdict verdict={mission.review} passed={passed} passLabel="Approved" agentLabel={agentLabel(mission.review.agentId)} now={now} superseded={Boolean(sentBack) && passed} /> };
  }

  const release = view.release;
  if (release && (mission.status === "ready_for_release" || mission.status === "released")) {
    outcomes.release = {
      label: "Release",
      hint: `v${release.version}`,
      content: (
        <p className="text-xs leading-5">
          {release.status === "released" ? "Shipped in " : "Included in "}
          <Link href={`/projects/${project.slug}/releases`} className="font-semibold hover:underline">
            v{release.version}
          </Link>
          <span className="text-muted-foreground"> ({release.status}{release.releasedAt ? `, ${relativeTime(release.releasedAt, now)}` : ""})</span>
          {release.githubUrl ? (
            <>
              {" · "}
              <ExternalLink href={release.githubUrl}>GitHub release ↗</ExternalLink>
            </>
          ) : null}
        </p>
      ),
    };
  }
  return outcomes;
}
