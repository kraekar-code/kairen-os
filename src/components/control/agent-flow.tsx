import Link from "next/link";
import { ROLE_INFO, TEAM_ROLES } from "@/lib/control-plane/agents/catalog";
import { type AgentNature, FLOW_STAGES, type FlowStage, ON_REQUEST_ROLES, ORCHESTRATOR_RULES } from "@/lib/control-plane/agents/flow";
import type { RosterEntry } from "@/lib/control-plane/control-center";
import type { AgentRole, MissionStatus } from "@/lib/control-plane/domain/types";
import { NatureBadge, NatureLegend } from "./agent-nature";
import { RoleAvatar } from "./role-avatar";
import { Card, cx, WorkingDot } from "./ui";

/** The Agents screen's first view: who does what, in which order, and what is really running behind each one. */

export interface FlowSeat {
  nature?: AgentNature;
  /** The seat's model line (`seatModelLabel`). */
  modelLine?: string;
}

/** Portraits are drawn whole, at their own 2:3 (`RoleAvatar`): 72 x 108 px on the path, 48 x 72 px beside it. */
const FLOW_AVATAR_SIZE = 72;
const SIDE_AVATAR_SIZE = 48;

const CARD_LINK = "after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-accent";

/** What the role is on, the longest-running job first; "Idle" otherwise. */
function NodeStatus({ work }: { work: RosterEntry["work"] }) {
  const [first, ...others] = work;
  if (!first) return <p className="text-xs text-muted-foreground">Idle</p>;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-accent-strong" title={work.map((entry) => `${entry.activity} · ${entry.projectName}`).join("\n")}>
      <WorkingDot />
      <span className="truncate">
        {first.missionNumber ? (
          <Link href={`/projects/${first.projectSlug}/missions/${first.missionNumber}`} className="relative z-10 hover:underline">
            Mission #{first.missionNumber}
          </Link>
        ) : (
          first.activity
        )}
        {others.length ? ` +${others.length}` : ""}
      </span>
    </p>
  );
}

function FlowNode({ role, seat, work }: { role: AgentRole; seat?: FlowSeat; work: RosterEntry["work"] }) {
  const info = ROLE_INFO[role];
  return (
    <li className="relative flex min-w-0 items-center gap-4 rounded-xl p-2 transition-colors hover:bg-surface-alt @4xl:block" data-flow-role={role}>
      <RoleAvatar role={role} size={FLOW_AVATAR_SIZE} className={work.length ? "ring-2 ring-accent ring-offset-2 ring-offset-surface" : undefined} />
      <div className="min-w-0 flex-1 space-y-1.5 @4xl:mt-3">
        <div>
          <Link href={`/agents/${role}`} className={cx("text-sm font-semibold text-foreground", CARD_LINK)}>
            {info.firstName}
          </Link>
          <p className="truncate text-xs leading-4 text-muted-foreground">{info.label}</p>
        </div>
        <NatureBadge nature={seat?.nature} />
        <p className="truncate text-[11px] text-muted-foreground" title={seat?.modelLine}>
          {seat?.modelLine ?? "Nobody in this seat"}
        </p>
        {seat ? <NodeStatus work={work} /> : null}
      </div>
    </li>
  );
}

function Stage({ stage, index, last, count, children }: { stage: FlowStage; index: number; last: boolean; count: number; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`stage-${stage.id}`} className="flex min-w-0 flex-col">
      <div className="flex items-center gap-2.5 px-2">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-foreground text-[11px] font-semibold tabular-nums text-surface" aria-hidden="true">
          {index + 1}
        </span>
        <h2 id={`stage-${stage.id}`} className="shrink-0 text-sm font-semibold text-foreground">
          {stage.label}
        </h2>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {count} mission{count === 1 ? "" : "s"}
        </span>
        {/* The path: one hairline that runs into the next stage. */}
        <span className="h-px min-w-4 flex-1 bg-surface-border" aria-hidden="true" />
        {last ? null : (
          <svg viewBox="0 0 8 12" className="-ml-3 h-2.5 w-2 shrink-0 text-muted @max-4xl:hidden" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m2 2 4 4-4 4" />
          </svg>
        )}
      </div>
      {children}
      <p className="mt-auto flex items-start gap-1.5 px-2 pt-3 text-xs leading-5 text-muted-foreground">
        {stage.id === "build" ? (
          <svg viewBox="0 0 16 16" className="mt-1 h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.7-4M12 1.5V4.3H9.2" />
          </svg>
        ) : null}
        {stage.note}
      </p>
    </section>
  );
}

function Orchestrator({ seat, work }: { seat?: FlowSeat; work: RosterEntry["work"] }) {
  const ava = ROLE_INFO.coordinator;
  return (
    <div className="border-b border-surface-border px-5 py-5" data-field="orchestrator">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative flex min-w-0 flex-1 items-center gap-4">
          <RoleAvatar role="coordinator" size={SIDE_AVATAR_SIZE} className={work.length ? "ring-2 ring-accent ring-offset-2 ring-offset-surface" : undefined} />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">Orchestrator</h2>
              <NatureBadge nature="rules" />
            </div>
            <p className="max-w-2xl text-xs leading-5 text-muted-foreground">Kairen hands every mission from one agent to the next by fixed rules, so nothing skips a check.</p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <Link href="/agents/coordinator" className="font-medium text-accent-strong hover:underline">
                {ava.firstName}, the {ava.label}
              </Link>
              <span>plans the merge order and the releases</span>
              {seat?.nature === "rules" ? null : <NatureBadge nature={seat?.nature} />}
            </p>
          </div>
        </div>
      </div>
      <details className="group mt-3">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md text-xs font-medium text-accent-strong hover:underline pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
          <svg viewBox="0 0 8 12" className="h-2.5 w-2 transition-transform group-open:rotate-90" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m2 2 4 4-4 4" />
          </svg>
          The rules it follows
        </summary>
        <ol className="mt-2 divide-y divide-surface-border text-xs leading-5">
          {ORCHESTRATOR_RULES.map((rule) => (
            <li key={rule.when} className="grid gap-x-4 py-2 sm:grid-cols-[14rem_1fr]">
              <span className="font-medium text-foreground">{rule.when}</span>
              <span className="text-muted-foreground">{rule.then}</span>
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

export function AgentFlow({ roster, seats, statusCounts }: { roster: readonly RosterEntry[]; seats: ReadonlyMap<AgentRole, FlowSeat>; statusCounts: Partial<Record<MissionStatus, number>> }) {
  const workOf = (role: AgentRole) => roster.find((entry) => entry.role === role)?.work ?? [];
  const onRequest = ON_REQUEST_ROLES.filter((role) => TEAM_ROLES.includes(role));
  return (
    <div className="space-y-5">
      <Card>
        <Orchestrator seat={seats.get("coordinator")} work={workOf("coordinator")} />
        <div className="@container px-3 py-5">
          <div className="grid gap-x-3 gap-y-8 @4xl:grid-cols-[2fr_3fr_2fr]">
            {FLOW_STAGES.map((stage, index) => (
              <Stage key={stage.id} stage={stage} index={index} last={index === FLOW_STAGES.length - 1} count={stage.statuses.reduce((total, status) => total + (statusCounts[status] ?? 0), 0)}>
                <ol className={cx("mt-3 grid gap-1", stage.roles.length === 3 ? "@4xl:grid-cols-3" : "@4xl:grid-cols-2")}>
                  {stage.roles.map((role) => (
                    <FlowNode key={role} role={role} seat={seats.get(role)} work={workOf(role)} />
                  ))}
                </ol>
              </Stage>
            ))}
          </div>
        </div>
        <div className="border-t border-surface-border px-5 py-4">
          <NatureLegend />
        </div>
      </Card>

      <section aria-labelledby="on-request" className="space-y-3">
        <div>
          <h2 id="on-request" className="text-sm font-semibold text-foreground">
            When you ask
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">These agents work beside the flow. They act when you call on them.</p>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {onRequest.map((role) => {
            const seat = seats.get(role);
            return (
              <li key={role} className="relative flex items-center gap-3.5 rounded-xl border border-surface-border bg-surface p-3 transition-colors hover:bg-surface-alt" data-flow-role={role}>
                <RoleAvatar role={role} size={SIDE_AVATAR_SIZE} list />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Link href={`/agents/${role}`} className={cx("truncate text-sm font-semibold text-foreground", CARD_LINK)}>
                      {ROLE_INFO[role].firstName}
                    </Link>
                    <NatureBadge nature={seat?.nature} />
                  </div>
                  <p className="text-xs text-muted-foreground">{ROLE_INFO[role].tagline}</p>
                  {seat ? <NodeStatus work={workOf(role)} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
