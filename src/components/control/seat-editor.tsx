"use client";

import { useState } from "react";
import type { ActionState } from "./action-state";
import { defaultModelFor, ROLE_INFO, roleNoun, type AvailableAgent } from "@/lib/control-plane/agents/catalog";
import { AGENT_EFFORTS, type AgentEffort, type AgentRole, type TeamAssignment } from "@/lib/control-plane/domain/types";
import { CodingModelField } from "./coding-model-field";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass } from "./ui";

/**
 * One role's seat, from its agent page: agent → model → effort. Any agent
 * that can play the role may fill it, on any model it supports, thinking as
 * hard as the work deserves. The form sends the team's revision it was read
 * at: a save over a newer team is refused rather than undoing it.
 */

export interface SeatEditorProps {
  role: AgentRole;
  agents: AvailableAgent[];
  /** The role's current seat; absent when an optional role is not seated. */
  seat?: TeamAssignment;
  revision: number;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
}

const SELECT = "w-full rounded-lg border border-surface-border-strong bg-surface px-2.5 py-1.5 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field";

const FIELD_LABEL = "mb-1 block text-xs font-medium text-muted-foreground";

const EFFORT_LABEL: Record<AgentEffort, string> = { low: "Low effort", medium: "Medium effort", high: "High effort" };

export function SeatEditor({ role, agents, seat, revision, action }: SeatEditorProps) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const info = ROLE_INFO[role];
  const eligible = agents.filter((agent) => agent.roles.includes(role));
  const [agentId, setAgentId] = useState(seat?.agentId ?? "");
  const agent = eligible.find((candidate) => candidate.id === agentId);
  return (
    <form action={formAction} onSubmit={onSubmit} className="@container space-y-3 px-5 py-4" data-field="seat-editor">
      <input type="hidden" name="revision" value={revision} />
      <div className="flex items-baseline justify-between">
        <h3 className="text-[13px] font-semibold text-foreground">Seat</h3>
        <span className="text-[11px] tabular-nums text-muted-foreground">Revision {revision}</span>
      </div>
      <div className="grid gap-3 @lg:grid-cols-3 @lg:items-start">
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground" htmlFor={`agent-${role}`}>
            Agent
          </label>
          <select id={`agent-${role}`} name={`agent:${role}`} value={agentId} onChange={(event) => setAgentId(event.target.value)} className={SELECT}>
            {info.optional ? <option value="">Nobody (skip {info.named ? info.label : info.label.toLowerCase()})</option> : null}
            {eligible.map((candidate) => (
              <option key={candidate.id} value={candidate.id} disabled={!candidate.available && candidate.id !== agentId}>
                {candidate.label}
                {candidate.available ? "" : " — unavailable"}
              </option>
            ))}
          </select>
          {agent && !agent.available ? <p className="mt-1 text-[11px] text-danger-strong">{agent.reason}</p> : null}
          {agent?.kind === "simulation" ? <p className="mt-1 text-[11px] text-warning-strong">Simulated: nothing real is produced.</p> : null}
        </div>
        <ModelFields key={agent?.id ?? "none"} role={role} label={info.label} agent={agent} seat={seat?.agentId === agent?.id ? seat : undefined} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[11px] text-muted-foreground">
          {info.optional ? `Applies in every project; leave the seat empty and ${roleNoun(role)} sits out.` : "Applies in every project. Effort is only offered for models that take it."}
        </p>
        <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
          {pending ? "Saving…" : "Save seat"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

/** The seat's model: a registry pick with its effort, a model ID for a coding agent, or nothing. */
function ModelFields({ role, label, agent, seat }: { role: AgentRole; label: string; agent?: AvailableAgent; seat?: TeamAssignment }) {
  // A model no longer registered, or none yet, falls back to the role's default (Sonnet for the Business Coach), as it does when the team runs.
  const [modelId, setModelId] = useState(agent?.models.find((option) => option.id === seat?.model)?.id ?? (agent && defaultModelFor(agent, role)?.id) ?? "");
  if (agent?.modelChoice === "registry") {
    const model = agent.models.find((option) => option.id === modelId);
    return (
      <>
        <div>
          <label className={FIELD_LABEL} htmlFor={`model-${role}`}>
            Model
          </label>
          <select id={`model-${role}`} name={`model:${role}`} value={modelId} onChange={(event) => setModelId(event.target.value)} className={SELECT}>
            {agent.models.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        {model?.effort ? (
          <div>
            <label className={FIELD_LABEL} htmlFor={`effort-${role}`}>
              Effort
            </label>
            <select id={`effort-${role}`} name={`effort:${role}`} defaultValue={seat?.effort ?? ""} className={SELECT}>
              <option value="">Model&apos;s default effort</option>
              {AGENT_EFFORTS.map((effort) => (
                <option key={effort} value={effort}>
                  {EFFORT_LABEL[effort]}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </>
    );
  }
  if (agent?.modelChoice === "hint" && agent.modelSuggestions?.length) {
    return (
      <div className="@lg:col-span-2">
        <p className={FIELD_LABEL}>Model</p>
        <CodingModelField role={role} label={label} agentLabel={agent.label} suggestions={agent.modelSuggestions} model={seat?.model} className={SELECT} />
      </div>
    );
  }
  if (agent?.modelChoice === "hint") {
    return (
      <div className="space-y-1 @lg:col-span-2">
        <label className={FIELD_LABEL} htmlFor={`model-${role}`}>
          Model
        </label>
        <input id={`model-${role}`} name={`model:${role}`} defaultValue={seat?.model ?? ""} autoComplete="off" spellCheck={false} className={SELECT} />
        <p className="px-1 text-[11px] leading-4 text-muted-foreground">Recorded only: this agent picks its own model.</p>
      </div>
    );
  }
  return (
    <div className="@lg:col-span-2">
      <p className={FIELD_LABEL}>Model</p>
      <p className="px-1 py-1.5 text-xs text-muted-foreground">{agent ? "No model — deterministic" : "—"}</p>
    </div>
  );
}
