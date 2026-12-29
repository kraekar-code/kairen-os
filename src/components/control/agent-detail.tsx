import Link from "next/link";
import { notFound } from "next/navigation";
import { ROLE_INFO, TEAM_ROLES } from "@/lib/control-plane/agents/catalog";
import { DEFAULT_USAGE_PERIOD } from "@/lib/control-plane/ai-usage";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import type { RoleRun } from "@/lib/control-plane/service/reads";
import { NatureBadge } from "./agent-nature";
import { AgentPerformance, type AgentPerformanceProps } from "./agent-performance";
import { AgentRuns } from "./agent-runs";
import { AgentSetup, type AgentSetupProps } from "./agent-setup";
import { PeriodSwitch } from "./control-center";
import { RoleAvatar } from "./role-avatar";
import { buttonClass, cx, Tabs } from "./ui";

/** One role's page (/agents/[role]), in three tabs: how it is set up, what it ran, and how its work holds up. */

/** The route's role, or a 404 for anything that is not one of the team's roles. */
export function agentRoleParam(value: string): AgentRole {
  const role = TEAM_ROLES.find((candidate) => candidate === value);
  if (!role) notFound();
  return role;
}

const AGENT_TABS = ["setup", "runs", "performance"] as const;

export type AgentTab = (typeof AGENT_TABS)[number];

const TAB_LABEL: Record<AgentTab, string> = { setup: "Setup", runs: "Runs", performance: "Performance" };

/** `?tab=`: Setup for anything else. */
export function agentTabParam(value: string | string[] | undefined): AgentTab {
  return AGENT_TABS.find((tab) => tab === value) ?? "setup";
}

function tabHref(role: AgentRole, tab: AgentTab): string {
  return tab === "setup" ? `/agents/${role}` : `/agents/${role}?tab=${tab}`;
}

export function AgentDetail({
  tab = "setup",
  modelLine,
  runs,
  now = 0,
  communicationHref,
  ...props
}: {
  tab?: AgentTab;
  /** The seat's model line (`seatModelLabel`); absent: nobody in the seat. */
  modelLine?: string;
  /** The role's latest runs, for the Runs tab; absent when they could not be read. */
  runs?: readonly RoleRun[];
  now?: number;
  /** The link to Veqi's Communication settings: his page only, and only while `ren-multi-channel` is on; absent: no link. */
  communicationHref?: string;
} & AgentSetupProps &
  AgentPerformanceProps) {
  const { role, nature, period, veqiHref } = props;
  const info = ROLE_INFO[role];
  return (
    <div className="space-y-5">
      <header>
        <nav aria-label="Breadcrumb" className="flex gap-1.5 text-xs text-muted-foreground">
          <Link href="/agents" className="font-medium text-accent-strong hover:underline">
            Agents
          </Link>
          <span aria-hidden="true">/</span>
          <span>{info.firstName}</span>
        </nav>
        <div className="mt-2.5 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between lg:gap-5">
          <div className="flex items-center gap-4">
            <RoleAvatar role={role} size={72} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-semibold leading-tight tracking-tight text-foreground">{info.firstName}</h1>
                <NatureBadge nature={nature} />
              </div>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {info.firstName !== info.label ? `${info.label} · ` : null}
                {info.tagline}
              </p>
              <p className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-foreground" title={modelLine ?? "Not seated"} data-field="seat">
                <span className={cx("h-[7px] w-[7px] shrink-0 rounded-full", modelLine ? "bg-success" : "bg-muted")} aria-hidden="true" />
                <span className="truncate">{modelLine ?? "Not seated"}</span>
              </p>
              <p className="mt-1.5 max-w-xl text-xs leading-5 text-muted-foreground">{info.description}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {role === "product_owner" ? (
              <Link href="/friction" className={buttonClass("secondary", "sm")} data-field="friction-review">
                Friction review
              </Link>
            ) : null}
            {communicationHref ? (
              <Link href={communicationHref} className={buttonClass("secondary", "sm")} data-field="communication-settings-link">
                Communication settings
              </Link>
            ) : null}
            {veqiHref ? (
              <Link href={veqiHref} className={buttonClass("secondary", "sm")} data-field="veqi-settings-link">
                Veqi: personality, instructions, memory
              </Link>
            ) : null}
          </div>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs label={`${info.firstName}'s page`} items={AGENT_TABS.map((id) => ({ id, label: TAB_LABEL[id], href: tabHref(role, id) }))} selected={tab} />
        {tab === "performance" ? <PeriodSwitch period={period} href={(option) => (option === DEFAULT_USAGE_PERIOD ? tabHref(role, "performance") : `${tabHref(role, "performance")}&period=${option}`)} /> : null}
      </div>

      {tab === "setup" ? <AgentSetup {...props} /> : tab === "runs" ? <AgentRuns role={role} runs={runs} now={now} /> : <AgentPerformance {...props} />}
    </div>
  );
}
