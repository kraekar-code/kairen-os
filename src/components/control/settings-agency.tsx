import Link from "next/link";
import { roleDisplayName, type AvailableAgent } from "@/lib/control-plane/agents/catalog";
import { seatModelLabel } from "@/lib/control-plane/agents/model-label";
import type { AgentRole, TeamAssignment } from "@/lib/control-plane/domain/types";
import { RoleAvatar } from "./role-avatar";

/**
 * The Settings overlay's Agency tab (Mission #295): a read-only overview of
 * the owner team's seats, one row per role linking to `/agents/[role]`, where
 * the seat is edited. No form and no edit control here.
 */

/** The roles of the Agency tab, in its order: the six delivery seats, then the optional Business Coach and Assistant. */
export const AGENCY_ROLES = ["product_owner", "developer", "qa", "code_review", "merge", "release_manager", "business_coach", "assistant"] as const satisfies readonly AgentRole[];

/** One row of the tab: the seat's model line (`seatModelLabel`), or `null` when the team has no seat for the role. */
export interface AgencySeat {
  role: AgentRole;
  model: string | null;
}

/** The tab's rows from the owner team (`teamEditor`), as the Agents role cards read it: one model line per seat, `null` for a role without one. */
export function agencySeats(team: readonly TeamAssignment[], agents: readonly AvailableAgent[]): AgencySeat[] {
  return AGENCY_ROLES.map((role) => {
    const seat = team.find((assignment) => assignment.role === role);
    return { role, model: seat ? seatModelLabel(seat, agents) : null };
  });
}

/** The seats' rows, each a link to `/agents/[role]`: shared by the Agency tab and the /agency page's AI team section (Mission #303). */
export function AgencySeatList({ seats, onNavigate, className }: { seats: readonly AgencySeat[]; onNavigate?: () => void; className?: string }) {
  return (
    <ul aria-label="AI team seats" className={className}>
      {seats.map((seat) => (
        <li key={seat.role} data-seat={seat.role} className="border-b border-surface-border last:border-b-0">
          <Link href={`/agents/${seat.role}`} onClick={onNavigate} className="flex items-center gap-3 rounded-lg px-0.5 py-3 hover:bg-surface-alt">
            <RoleAvatar role={seat.role} size={36} className="rounded-[10px] bg-accent-soft" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-semibold text-foreground">{roleDisplayName(seat.role)}</span>
              <span className="mt-px block truncate text-[11.5px] text-muted-foreground">{seat.model ?? "No agent in this seat"}</span>
            </span>
            {seat.model === null ? <span className="shrink-0 rounded-full bg-warning-soft px-2 py-0.5 text-[10px] font-semibold text-warning-strong">Empty</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function AgencyTab({ seats, onNavigate }: { seats?: readonly AgencySeat[]; onNavigate?: () => void }) {
  if (!seats) {
    return <p className="text-sm text-muted-foreground">Your AI team could not be loaded. Open Agents to see its seats.</p>;
  }
  return (
    <>
      <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Your AI team</p>
      <AgencySeatList seats={seats} onNavigate={onNavigate} />
      <p className="mt-4 rounded-xl border border-surface-border bg-surface-alt px-3.5 py-3 text-xs text-muted-foreground">
        Your AI team is global: the same seats work on all your projects. Open a role to change its agent or model.
      </p>
    </>
  );
}
