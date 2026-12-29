import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { describeAgents, roleDisplayName, ROLE_INFO, TEAM_ROLES } from "@/lib/control-plane/agents/catalog";
import { seatModelLabel } from "@/lib/control-plane/agents/model-label";
import { developerTaskPreview } from "@/lib/control-plane/agents/github-coding-agent";
import { rolePrompts } from "@/lib/control-plane/agents/language-model";
import { parseUsagePeriod, type UsageGroup, type UsageReport } from "@/lib/control-plane/ai-usage";
import type { RosterEntry, WorkflowColumn, WorkflowItem } from "@/lib/control-plane/control-center";
import type { DashboardProject } from "@/lib/control-plane/service";
import { AGENT_ROLES, type Activity, type AgentRole, type Mission } from "@/lib/control-plane/domain/types";
import { projectUsage } from "@/lib/control-plane/usage";
import { makeMission, makeProject, makePullRequest } from "@/lib/control-plane/testing";
import { summarizeProject } from "@/lib/control-plane/views";
import { nextPatchReleaseLabel } from "@/lib/control-plane/release-cadence";
import { firstSentences, AgentCards, AgentsTeam, PeriodSwitch, teamRoster,CompactActivity, MissionDescription, MissionHeading, MissionProgress, MissionRelationships, MissionsBoard, MissionStats, ModelUsage, NextPatchRelease, ProjectCard, PullRequestTable, UsageTable } from "./control-center";import { ROLE_PORTRAIT } from "./role-avatar";
import { FilterSelect } from "./filters";
import { STALE_AFTER_HOURS } from "@/lib/control-plane/control-center";
import { AgentDetail, agentRoleParam, agentTabParam } from "./agent-detail";
import { AgentFlow, type FlowSeat } from "./agent-flow";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ProjectTabs } from "./navigation";

/**
 * The restyled dashboard's building blocks (#139): the project card carries
 * imagery now, model usage reads as a ring, and every role in the team has
 * a portrait — none of that should touch what each widget is bound to, so
 * every assertion here is on markup already covered by the control-plane's
 * own unit tests (control-center.test.ts), not on invented data.
 */

const router: AppRouterInstance = {
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  bfcacheId: "test",
};

function render(element: ReactElement): string {
  return renderToStaticMarkup(<AppRouterContext.Provider value={router}>{element}</AppRouterContext.Provider>);
}

function count(html: string, pattern: RegExp): number {
  return (html.match(pattern) ?? []).length;
}

function tokenUsage(overrides: Partial<import("@/lib/control-plane/domain/types").TokenUsage> = {}) {
  return { calls: 4, inputTokens: 120_000, outputTokens: 40_000, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 12.34, unpricedCalls: 0, ...overrides };
}

function dashboardProject(name: string): DashboardProject {
  const project = makeProject({ name, slug: name.toLowerCase() });
  return {
    project,
    missions: [],
    agents: [],
    work: [],
    summary: summarizeProject([], [], []),
    usage: projectUsage([], []),
  };
}

function usageReport(total = tokenUsage()): UsageReport {
  return { period: "30d", total, previous: tokenUsage({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }), series: [{ from: "2026-09-01T00:00:00.000Z", usage: total }] };
}

test("a project card carries a generated banner behind its avatar, with its real usage below", () => {
  const html = render(<ProjectCard card={dashboardProject("Snapnotes")} report={usageReport()} />);
  assert.match(html, /<svg viewBox="0 0 400 110"/, "the decorative landscape banner is drawn");
  assert.ok(html.includes(">S<"), "the project's own initial, not a placeholder");
  assert.ok(html.includes("Snapnotes"), "the project's name");
  assert.ok(!html.includes("Coming soon"), "a project's own card is real, not a mock widget");
  assert.doesNotMatch(html, /\b(undefined|NaN|\[object Object\])\b/, "nothing unrendered leaks into the card");
});

test("the banner darkens toward the bottom so the overlapping title stays legible", () => {
  const html = render(<ProjectCard card={dashboardProject("Snapnotes")} report={usageReport()} />);
  assert.match(html, /id="(banner-shade-[^"]+)"/, "a shading gradient is defined");
  assert.match(html, /stop-color="#000000" stop-opacity="0\.8"/, "the shade gradient darkens toward black");
  assert.match(
    html,
    /class="[^"]*\btext-white\b[^"]*"[^>]*>Snapnotes</,
    "the title stays a light, contrast-safe color over the darkened banner, not the dark theme foreground"
  );
  assert.doesNotMatch(
    html,
    /class="[^"]*\btext-foreground\b[^"]*"[^>]*>Snapnotes</,
    "the title no longer uses the dark-on-white foreground color, which would wash out over the banner"
  );
  assert.match(
    html,
    /class="[^"]*group-hover:text-accent-soft\b[^"]*"[^>]*>Snapnotes</,
    "the hover state keeps a light color too, instead of the dark accent-strong"
  );
});

test("the title is laid out over the banner itself, not below it in the avatar row", () => {
  const html = render(<ProjectCard card={dashboardProject("Snapnotes")} report={usageReport()} />);
  const wrapper = html.match(/<div class="relative">([\s\S]*?)<\/div>/);
  assert.ok(wrapper, "the banner is drawn inside its own positioning wrapper");
  const banner = wrapper![1];
  assert.match(banner, /<svg viewBox="0 0 400 110"/, "the wrapper holds the banner svg");
  assert.match(banner, /class="[^"]*\babsolute\b[^"]*"[^>]*>Snapnotes</, "the title is absolutely positioned inside the banner wrapper, not flowed below it");
  assert.match(banner, />Snapnotes</, "the title itself sits inside the same wrapper as the banner");
  const afterBanner = html.slice(wrapper!.index! + wrapper![0].length);
  assert.match(afterBanner, /ring-4 ring-surface/, "the overlapping avatar still renders after the banner, below the title");
  assert.doesNotMatch(afterBanner, />Snapnotes</, "the title isn't duplicated in the avatar row below the banner");
});

test("the description gets its own full-width, multi-line row instead of sharing one with the health pill", () => {
  const project = dashboardProject("Snapnotes");
  project.project.description = "A very long description that should wrap onto more than a single line when rendered in the card.";
  const html = render(<ProjectCard card={project} report={usageReport()} />);
  assert.match(html, /class="[^"]*\bline-clamp-2\b[^"]*"[^>]*>A very long description/, "the description clamps to two lines, not one");
  assert.doesNotMatch(html, /line-clamp-1/, "the single-line clamp is gone");
});

test("the redundant fact list is gone, but the KPI block still reports active, to-merge and next release", () => {
  const project = dashboardProject("Snapnotes");
  project.summary = { ...project.summary, active: 2, inDevelopment: 3, pullRequestsInReview: 2, waitingForYou: 1, blocked: 1, readyToMerge: 4 };
  const html = render(<ProjectCard card={project} report={usageReport()} />);
  assert.ok(!html.includes("in development"), "the redundant 'in development' fact is removed");
  assert.ok(!html.includes("in review"), "the redundant 'in review' fact is removed");
  assert.ok(!html.includes("waiting for you"), "the redundant 'waiting for you' fact is removed");
  assert.ok(html.includes(">Active<") && html.includes(">To merge<") && html.includes(">Next release<"), "the KPI block still shows its three stats");
  assert.ok(html.includes(">2<") && html.includes(">4<"), "the KPI numbers still render");
});

test("two projects keep their own banner and avatar color", () => {
  const a = render(<ProjectCard card={dashboardProject("Snapnotes")} report={usageReport()} />);
  const b = render(<ProjectCard card={dashboardProject("Myloria")} report={usageReport()} />);
  const gradientOf = (html: string) => html.match(/id="(banner-sky-[^"]+)"/)?.[1];
  assert.ok(gradientOf(a) && gradientOf(b), "each card has a gradient");
});

test("two banners for the same project name still get distinct gradient ids", () => {
  const html = render(
    <>
      <ProjectCard card={dashboardProject("Snapnotes")} report={usageReport()} />
      <ProjectCard card={dashboardProject("Snapnotes")} report={usageReport()} />
    </>,
  );
  const ids = [...html.matchAll(/id="(banner-sky-[^"]+)"/g)].map((match) => match[1]);
  assert.equal(ids.length, 2, "each card has its own gradient");
  assert.notEqual(ids[0], ids[1], "same-named projects still get distinct DOM ids, so one banner never resolves another's gradient");
});

test("model usage draws a ring with the total in the middle, and every model's share and cost beside it", () => {
  const groups: UsageGroup[] = [
    { key: "Claude 3.5 Sonnet", usage: tokenUsage({ costUsd: 20.84, inputTokens: 5_200_000 }), share: 0.6 },
    { key: "GPT-4o", usage: tokenUsage({ costUsd: 15.37, inputTokens: 3_500_000 }), share: 0.4 },
  ];
  const html = render(<ModelUsage groups={groups} />);
  assert.equal(count(html, /<circle\b/g), 1 + groups.length, "the background ring plus one arc per model");
  assert.ok(html.includes("Claude 3.5 Sonnet") && html.includes("GPT-4o"), "every model is named in the legend");
  assert.ok(html.includes("60%") && html.includes("40%"), "each model's share of tokens");
  assert.doesNotMatch(html, /\b(undefined|NaN|\[object Object\])\b/, "nothing unrendered leaks into the chart");
});

test("model usage says so instead of drawing an empty ring", () => {
  const html = render(<ModelUsage groups={[]} />);
  assert.ok(html.includes("No model calls in this period."));
  assert.ok(!html.includes("<svg"));
});

const roster: RosterEntry[] = [
  {
    role: "developer",
    label: "Developer",
    agents: ["Claude Code"],
    work: [
      { role: "developer", roleLabel: "Developer", agentLabel: "Claude Code", activity: "Implementing #138", since: "2026-09-01T09:00:00.000Z", external: false, projectName: "Kairen", projectSlug: "kairen", missionNumber: 138 },
      { role: "developer", roleLabel: "Developer", agentLabel: "Claude Code", activity: "Fixing the CI", since: "2026-09-01T10:00:00.000Z", external: true, projectName: "Snapnotes Notes", projectSlug: "snapnotes-notes", missionNumber: 7 },
    ],
  },
  { role: "release_manager", label: "Release Manager", agents: ["Kairen rules"], work: [] },
];

/** The file behind every portrait drawn, in order: `next/image` serves each through `/_next/image?url=…`. */
function portraits(html: string): string[] {
  return [...html.matchAll(/<img\b[^>]*\bsrc="\/_next\/image\?url=([^&"]+)/g)].map((match) => decodeURIComponent(match[1]));
}

test("the Agents page draws the team as cards: a fixed-size portrait, the role's tagline and everything it works on", () => {
  const html = render(<AgentCards roster={roster} modelLines={new Map()} reports={new Map()} period="30d" />);
  assert.equal(count(html, /<li\b/g), roster.length, "one card per seated role");
  assert.deepEqual(portraits(html), [ROLE_PORTRAIT.developer, ROLE_PORTRAIT.release_manager]);
  assert.equal(count(html, /<img\b[^>]*style="[^"]*\bwidth:112px;height:168px;min-width:112px;min-height:168px/g), roster.length, "each portrait is a 112 x 168 px card whatever the card's width");
  assert.doesNotMatch(html, /<img\b[^>]*\bsizes="/, "no portrait fills its card");
  assert.doesNotMatch(html, /sm:w-full|sm:flex-col/, "the card keeps the portrait beside its text at every width");
  assert.ok(html.includes(ROLE_INFO.developer.tagline) && html.includes(ROLE_INFO.release_manager.tagline), "every card says what its role does");
  assert.ok(html.includes("Implementing #138") && html.includes("On GitHub — Fixing the CI"), "a card lists all of the role's work, not only the first");
  assert.ok(html.includes('href="/projects/snapnotes-notes/missions/7"'), "each job links to its mission");
  assert.ok(html.includes("Waiting for work"), "an idle role says so");
  assert.equal(count(html, /No usage yet/g), roster.length, "every card says it has no usage before any call");
});

test("a role card shows its one seat's model line, never agents joined across projects", () => {
  const aggregated: RosterEntry[] = [{ role: "product_design", label: "Product Design", agents: ["OpenAI", "Claude"], work: [] }, ...roster];
  const modelLines = new Map<AgentRole, string>([
    ["product_design", "Claude · Sonnet 5 · effort medium"],
    ["developer", "Claude Code · claude-sonnet-5"],
  ]);
  const html = render(<AgentCards roster={aggregated} modelLines={modelLines} reports={new Map()} period="30d" />);
  assert.ok(html.includes("Claude · Sonnet 5 · effort medium"));
  assert.ok(html.includes('title="Claude Code · claude-sonnet-5"'), "the full line in a tooltip, since a long one truncates");
  assert.ok(!html.includes("OpenAI · Claude"), "no label joins several agents");
  assert.ok(html.includes("Not seated"), "a role without a seat says so");
});

test("a role card's footer charts that role's report: a sparkline and its change, no token or cost figures", () => {
  const series = (costs: number[]) => costs.map((cost, index) => ({ from: new Date(Date.UTC(2026, 8, 1 + index)).toISOString(), usage: tokenUsage({ costUsd: cost, calls: cost > 0 ? 1 : 0 }) }));
  const developer: UsageReport = { period: "30d", total: tokenUsage({ costUsd: 30 }), previous: tokenUsage({ costUsd: 20 }), change: { ratio: 0.5, basis: "cost" }, series: series([0, 10, 20]) };
  const qa: UsageReport = { period: "30d", total: tokenUsage({ costUsd: 5 }), previous: tokenUsage({ costUsd: 10 }), change: { ratio: -0.5, basis: "cost" }, series: series([5, 0, 0]) };
  const html = render(<AgentCards roster={roster} modelLines={new Map()} reports={new Map([["developer", developer], ["release_manager", qa]])} period="30d" />);
  const [developerCard, releaseCard] = html.split("<li").slice(1);
  assert.match(developerCard, /role="img" aria-label="Developer: \$30\.00 · 160k tokens, last 30 days \(\+50% vs previous 30 days\)"/);
  assert.ok(developerCard.includes("↑") && developerCard.includes("50%"), "the developer's own change");
  assert.ok(releaseCard.includes("↓"), "the other role's own change");
  assert.doesNotMatch(html, / tok</, "no plain tokens figure in the footer");
  assert.doesNotMatch(html, /\b(undefined|NaN|Infinity)\b/);
});

test("a role card opens its role's page through a stretched link, its mission links beside it, never nested", () => {
  const html = render(<AgentCards roster={roster} modelLines={new Map([["developer", "Claude Code · Claude Sonnet 5"]])} reports={new Map()} period="30d" />);
  const [developerCard, releaseCard] = html.split("<li").slice(1);
  assert.match(developerCard, /<a class="[^"]*after:absolute after:inset-0[^"]*" href="\/agents\/developer">Marcus<\/a>/);
  assert.match(developerCard, /<\/a>.*<p[^>]*>Developer<\/p>/, "the role under the first name");
  assert.ok(releaseCard.includes('href="/agents/release_manager"'));
  assert.ok(developerCard.startsWith(' class="relative '), "the card holds the stretched link");
  assert.ok(developerCard.includes("Claude Code · Claude Sonnet 5"), "the model line stays");
  assert.match(developerCard, /<a class="relative z-10 [^"]*" href="\/projects\/kairen\/missions\/138">/, "a mission link sits above the stretched link");
  for (const card of [developerCard, releaseCard]) {
    let depth = 0;
    for (const tag of card.match(/<\/?a\b/g) ?? []) {
      depth += tag === "<a" ? 1 : -1;
      assert.ok(depth <= 1, "no link inside another");
    }
  }
});

test("an agent page only opens for the team's roles: any other is a 404", () => {
  assert.equal(agentRoleParam("qa"), "qa");
  assert.throws(() => agentRoleParam("janitor"), (error: unknown) => (error as { digest?: string }).digest === "NEXT_HTTP_ERROR_FALLBACK;404");
});

test("an agent page shows the seat, the period's cost and tokens with a sparkline, and only the run KPIs its runs recorded", () => {
  const report: UsageReport = { period: "7d", total: tokenUsage({ costUsd: 30 }), previous: tokenUsage({ costUsd: 20 }), change: { ratio: 0.5, basis: "cost" }, series: [{ from: "2026-09-01T00:00:00.000Z", usage: tokenUsage({ costUsd: 30 }) }] };
  const full = render(
    <AgentDetail tab="performance" role="qa" modelLine="Claude · Sonnet 5 · effort medium" report={report} period="7d" kpis={{ missions: 3, averageCostPerMission: 4, reworkShare: 0.25, mergedWithoutCorrection: { share: 0.5, merged: 2 }, averageRunDurationMs: 125_000, runFailureRate: { rate: 0.1, runs: 10 } }} />,
  );
  assert.ok(full.includes("Claude · Sonnet 5 · effort medium"));
  assert.ok(full.includes("$30.00") && full.includes("160k tokens"));
  assert.match(full, /role="img" aria-label="QA[^"]*: \$30\.00 · 160k tokens, last 7 days"/);
  for (const text of ["Average cost per mission", "$4.00", "Rework share", "25%", "Merged without correction", "50%", "Average run duration", "2m 05s", "Run failure rate", "10%"]) assert.ok(full.includes(text), text);
  const bare = render(<AgentDetail tab="performance" role="developer" report={report} period="7d" kpis={{ missions: 0 }} />);
  assert.ok(bare.includes("Not seated"));
  assert.ok(bare.includes("Rework share") && bare.includes("Merged without correction"));
  assert.ok(!bare.includes("Average run duration") && !bare.includes("Run failure rate"), "no run KPIs without runs that recorded them");
  assert.doesNotMatch(full + bare, /\b(undefined|NaN|Infinity)\b/);
  assert.ok(!full.includes("Average turns per run") && !full.includes("Permission denials"), "no Developer tiles without data");
  assert.ok(!bare.includes("Average turns per run") && !bare.includes("Permission denials"));

  const developer = render(<AgentDetail tab="performance" role="developer" report={report} period="7d" kpis={{ missions: 1, averageRunDurationMs: 125_000, averageTurnsPerRun: 12.5, permissionDenials: 0 }} />);
  for (const text of ["Average run duration", "2m 05s", "Average turns per run", "12.5", "Permission denials"]) assert.ok(developer.includes(text), text);
  assert.match(developer, /Permission denials<\/dt>\s*<dd[^>]*>0</, "a total of 0 is displayed");
});

test("without a period in the URL the agent page, the Agents cards and the dashboard cost card are on the week", () => {
  const period = parseUsagePeriod(undefined);
  assert.equal(period, "7d");
  const active = (html: string) => [...html.matchAll(/<a [^>]*aria-current="true"[^>]*>([^<]*)</g)].map((match) => match[1]);
  const agent = render(<AgentDetail tab="performance" role="qa" report={{ ...usageReportOf("7d") }} period={period} kpis={{ missions: 0 }} />);
  assert.deepEqual(active(agent), ["7d"]);
  assert.ok(agent.includes('href="/agents/qa?tab=performance"') && agent.includes('href="/agents/qa?tab=performance&amp;period=30d"'), "the week is the bare URL");
  const team = render(<PeriodSwitch period={period} href={(option) => `/agents?period=${option}`} />);
  assert.deepEqual(active(team), ["7d"]);
  const explicit = render(<PeriodSwitch period={parseUsagePeriod("30d")} href={(option) => `/costs?period=${option}`} />);
  assert.deepEqual(active(explicit), ["30d"]);
});

function usageReportOf(period: UsageReport["period"]): UsageReport {
  return { period, total: tokenUsage({ costUsd: 1 }), previous: tokenUsage({ costUsd: 1 }), series: [{ from: "2026-09-01T00:00:00.000Z", usage: tokenUsage({ costUsd: 1 }) }] };
}

test("an agent page draws a sparkline, with gaps, and a change badge on every visible KPI tile", () => {
  const report: UsageReport = { period: "7d", total: tokenUsage({ costUsd: 30 }), previous: tokenUsage({ costUsd: 20 }), change: { ratio: 0.5, basis: "cost" }, series: [{ from: "2026-09-01T00:00:00.000Z", usage: tokenUsage({ costUsd: 30 }) }, { from: "2026-09-02T00:00:00.000Z", usage: tokenUsage({}) }] };
  const trend = { values: [2, null], previous: 4, change: { ratio: -0.5, basis: "value" as const } };
  const trends = { averageCostPerMission: trend, reworkShare: trend, mergedWithoutCorrection: trend, averageRunDurationMs: trend, averageTurnsPerRun: trend, permissionDenials: { ...trend, values: [2, 0] }, runFailureRate: trend };
  const kpis = { missions: 1, averageCostPerMission: 2, reworkShare: 0.2, mergedWithoutCorrection: { share: 0.5, merged: 2 }, averageRunDurationMs: 125_000, averageTurnsPerRun: 12.5, permissionDenials: 2, runFailureRate: { rate: 0.1, runs: 10 } };
  const full = render(<AgentDetail tab="performance" role="developer" report={report} period="7d" kpis={kpis} trends={trends} />);
  assert.equal(count(full, /<dt /g), 7, "seven tiles");
  assert.equal(count(full, /aria-label="[^"]*, last 7 days"/g), 7 + 1, "a sparkline on each tile, beside the cost one");
  assert.equal(count(full, /data-gap/g), 6, "the empty bucket is a gap on the six average tiles, 0 on denials");
  assert.equal(count(full, /title="-50% vs previous 7 days"/g), 7, "a change badge on each tile");
  assert.doesNotMatch(full, /\b(undefined|NaN|Infinity)\b/);

  const omitted = render(<AgentDetail tab="performance" role="qa" report={report} period="7d" kpis={{ missions: 0 }} trends={trends} />);
  assert.ok(!omitted.includes("Average run duration") && !omitted.includes("Run failure rate"), "tiles omitted today stay omitted");
  assert.equal(count(omitted, /<dt /g), 3, "only the cost, rework and merged tiles");
});

test("an agent page lists the role's prompts read-only, the Developer's task preview, and the instructions editor only when given one", () => {
  const prompts = rolePrompts("product_owner");
  const editor = { action: async () => ({}), instructions: "Write in French.", revision: 7 };
  const owner = render(<AgentDetail role="product_owner" period="7d" prompts={prompts} seatInstructions={editor} />);
  assert.equal(count(owner, /data-field="prompt"/g), prompts.length);
  for (const prompt of prompts) assert.ok(owner.includes(prompt.label), prompt.label);
  assert.doesNotMatch(owner, /<pre[^>]*contenteditable|<textarea[^>]*data-field="prompt"/, "prompts are not editable");
  assert.match(owner, /<textarea[^>]*name="instructions"[^>]*>Write in French\.<\/textarea>/);
  assert.match(owner, /<input type="hidden" name="revision" value="7"\/>/);

  const developer = render(<AgentDetail role="developer" period="7d" prompts={rolePrompts("developer")} taskPreview={developerTaskPreview()} seatInstructions={editor} />);
  assert.ok(developer.includes("Task template (preview with a sample mission)"));
  assert.ok(developer.includes("Example: a made-up mission."), "the task preview says its mission is made up");
  assert.ok(developer.includes("Kairen Mission #42"));

  // Merge, and a rules-mode Coordinator: the page passes no editor.
  const merge = render(<AgentDetail role="merge" period="7d" prompts={rolePrompts("merge")} />);
  assert.ok(merge.includes("No prompt"));
  assert.ok(!merge.includes('name="instructions"'));
  const coordinator = render(<AgentDetail role="coordinator" period="7d" prompts={rolePrompts("coordinator")} />);
  assert.equal(count(coordinator, /data-field="prompt"/g), 1);
  assert.ok(!coordinator.includes('name="instructions"'));
});

test("an agent page lists the role's recommendations, each with “Start exploration” and a link to the seat settings, never a mission action", () => {
  const recommendation = {
    id: "mission-1:seat_effort:qa",
    projectId: "project-1",
    projectSlug: "atlas",
    missionId: "mission-1",
    missionNumber: 7,
    category: "seat_effort" as const,
    role: "qa" as const,
    title: "Lower the QA's effort",
    rationale: "The QA's seat runs at high effort.",
    createdAt: "2026-09-28T10:00:00.000Z",
  };
  const html = render(<AgentDetail tab="performance" role="qa" period="7d" recommendations={[recommendation, { ...recommendation, id: "mission-2:send_backs:developer", missionId: "mission-2", category: "send_backs" as const, title: "Tune the Developer's seat to cut send-backs" }]} />);
  assert.ok(html.includes("Lower the QA&#x27;s effort") && html.includes("Seat effort"));
  assert.ok(html.includes("Lower the QA seat&#x27;s effort from high to medium"));
  assert.equal(count(html, /Start exploration/g), 2);
  assert.equal(count(html, /<a[^>]*href="\/agents\/qa#seat"[^>]*>Tune the seat →<\/a>/g), 2);
  assert.ok(html.includes("To do: "));
  assert.doesNotMatch(html, /Create mission|Start mission/);

  assert.ok(render(<AgentDetail tab="performance" role="qa" period="7d" recommendations={[]} />).includes("No recommendations"));
  assert.ok(render(<AgentDetail tab="performance" role="qa" period="7d" />).includes("Unavailable"));
});

test("an agent page is a header and three tabs: Setup by default, Runs, Performance, with the role named once", () => {
  const action = async () => ({});
  const report: UsageReport = { period: "7d", total: tokenUsage({ costUsd: 30 }), previous: tokenUsage({ costUsd: 20 }), change: { ratio: 0.5, basis: "cost" }, series: [{ from: "2026-09-01T00:00:00.000Z", usage: tokenUsage({ costUsd: 30 }) }] };
  const seat = { role: "qa" as const, agentId: "claude", model: "claude.sonnet-5", effort: "high" as const };
  const library = { library: [], revision: 12, save: action, setRole: action, remove: action };
  const props = { role: "qa" as const, nature: "specialist" as const, modelLine: "Claude · Sonnet 5 · effort high", report, kpis: { missions: 3, reworkShare: 0.25 }, period: "7d" as const, prompts: rolePrompts("qa"), seatEditor: { action, agents: AGENTS, seat, revision: 12 }, seatInstructions: { action, revision: 12 }, library, recommendations: [] };
  const html = render(<AgentDetail {...props} />);
  assert.equal(count(html, /<h1[^>]*>Nina<\/h1>/g), 1, "the agent's first name is the one heading");
  assert.equal(count(html, /<h1\b/g), 1);
  assert.deepEqual([...html.matchAll(/<a[^>]*role="tab"[^>]*>/g)].map(([tag]) => [/href="([^"]*)"/.exec(tag)?.[1], /aria-selected="true"/.test(tag)]), [["/agents/qa", true], ["/agents/qa?tab=runs", false], ["/agents/qa?tab=performance", false]]);
  assert.ok(html.includes('data-field="seat"') && html.includes("Claude · Sonnet 5 · effort high"));
  assert.match(html, /<header>[\s\S]*data-nature="specialist"[\s\S]*<\/header>/, "what is really behind the seat, beside the name");
  const order = ['data-field="handoff"', ">Prompt</h2>", 'data-field="prompt"', 'data-field="seat-instructions"', 'id="skills"', 'id="knowledge"', 'id="seat"', 'data-field="seat-editor"', 'id="limits"'].map((marker) => html.indexOf(marker));
  assert.ok(order.every((index) => index >= 0), "every card renders");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "the handover, then prompt, skills, knowledge, engine and limits");
  assert.equal(count(html, /<details\b/g), rolePrompts("qa").length);
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/, "prompts are closed by default");
  assert.equal(count(html, /<form\b/g), 2, "the seat and the instructions are two forms");
  assert.ok(!html.includes("Usage period") && !html.includes("Rework share"), "the figures are on their own tab");

  const performance = render(<AgentDetail {...props} tab="performance" />);
  assert.ok(performance.includes('aria-label="Usage period"') && performance.includes("Rework share") && performance.includes("No recommendations"));
  assert.ok(!performance.includes('data-field="seat-editor"'));
  assert.ok(render(<AgentDetail role="developer" period="7d" tab="performance" />).includes("Usage unavailable"));
  assert.ok(render(<AgentDetail role="developer" report={report} period="7d" tab="performance" />).includes("Usage unavailable"), "unreadable KPIs replace the whole band");
  assert.deepEqual([undefined, "runs", "performance", "nope", ["runs"]].map(agentTabParam), ["setup", "runs", "performance", "setup", "setup"]);
});

test("the Setup tab says when the owner's plan runs the seat on another engine, what the settings add, and when rules leave skills unused", () => {
  const action = async () => ({});
  const article = { id: "a1", kind: "skill" as const, title: "Accessibility", content: "Tab through the page.", roles: ["qa" as const, "code_review" as const], updatedAt: "2026-12-01T00:00:00.000Z" };
  const other = { ...article, id: "a2", kind: "knowledge" as const, title: "Our customers", roles: ["product_owner" as const] };
  const library = { library: [article, other], revision: 4, save: action, setRole: action, remove: action };
  const html = render(<AgentDetail role="qa" nature="autonomous" period="7d" runsAs="Claude Code · claude-sonnet-5" additions="## Skills" library={library} />);
  assert.match(html, /data-field="runs-as"[^>]*>[^]*Claude Code · claude-sonnet-5/);
  assert.ok(html.includes("What your settings add, as sent"));
  assert.match(html, /data-field="skill-given"[^]*Accessibility[^]*also given to Victor/);
  assert.match(html, /data-field="knowledge-others"[^]*Our customers[^]*Turn on/, "another agent's article can be turned on here");
  assert.ok(html.includes("Open the whole repository, read-only"), "on Claude Code, QA reads the code around the change");
  assert.ok(html.includes('data-field="library-weight"'));
  assert.ok(!html.includes('data-field="developer-note"'));
  assert.ok(render(<AgentDetail role="developer" nature="autonomous" period="7d" library={library} />).includes('data-field="developer-note"'), "the Developer's texts are written on GitHub");
  assert.match(render(<AgentDetail role="release_manager" nature="rules" period="7d" library={library} />), /skills and knowledge are not used/);
  assert.ok(!render(<AgentDetail role="merge" nature="rules" period="7d" />).includes('id="skills"'));
});

test("the Runs tab lists each run with its mission, its state and what it concluded, and says why it is empty", () => {
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  const run = { id: "r1", projectId: "p", missionId: "m", role: "qa" as const, agentId: "claude", status: "failed" as const, activity: "Checking the pull request", error: "The model did not answer", startedAt: "2026-12-01T11:00:00.000Z", finishedAt: "2026-12-01T11:02:00.000Z" };
  const html = render(<AgentDetail role="qa" period="7d" tab="runs" now={now} runs={[{ run, projectName: "Atlas", projectSlug: "atlas", missionNumber: 7, missionTitle: "Export" }]} />);
  assert.match(html, /href="\/projects\/atlas\/missions\/7"/);
  for (const text of ["Export", "Failed", "The model did not answer", "1 h ago"]) assert.ok(html.includes(text), text);
  assert.ok(render(<AgentDetail role="qa" period="7d" tab="runs" runs={[]} />).includes("No run yet"));
  assert.ok(render(<AgentDetail role="qa" period="7d" tab="runs" />).includes("Unavailable"));
});

test("the flow draws every role once, in the order a mission meets them, with what is behind each and whole portraits", () => {
  const seats = new Map<AgentRole, FlowSeat>([["developer", { nature: "autonomous", modelLine: "Claude Code · claude-sonnet-5" }], ["qa", { nature: "specialist", modelLine: "Claude · Sonnet 5" }], ["coordinator", { nature: "rules" }]]);
  const html = render(<AgentFlow roster={roster} seats={seats} statusCounts={{ in_progress: 2, testing: 1, merged: 1 }} />);
  assert.deepEqual([...html.matchAll(/data-flow-role="(\w+)"/g)].map((match) => match[1]).slice(0, 7), ["product_owner", "product_design", "developer", "qa", "code_review", "merge", "release_manager"]);
  for (const role of TEAM_ROLES) assert.equal(count(html, new RegExp(`href="/agents/${role}"`, "g")), 1, `${role} opens its page`);
  for (const [, width, height] of html.matchAll(/<img\b[^>]*style="[^"]*\bwidth:(\d+)px;height:(\d+)px/g)) assert.equal(Number(height), Number(width) * 1.5, "portraits keep their 2:3 shape");
  assert.match(html, /Build and check<\/h2>[^]*?>3 missions<\//);
  assert.match(html, /data-flow-role="developer"[^]*?data-nature="autonomous"/);
  assert.match(html, /data-flow-role="product_owner"[^]*?Not seated/);
  assert.ok(html.includes("Anything to fix goes back to Marcus"));
  assert.doesNotMatch(html, /border-dashed|stroke-dasharray|warning-emphasis/, "the return is a line of text, no dashed link");
});

test("a seat without an instructions editor says so, in the seat card", () => {
  const action = async () => ({});
  const html = render(<AgentDetail role="merge" period="7d" seatEditor={{ action, agents: AGENTS, revision: 3 }} />);
  assert.ok(html.includes("takes no instructions") && !html.includes('name="instructions"'));
});

// ----- model management on the agent pages (#297) ------------------------------------------------

const AGENTS = describeAgents(
  {
    models: [
      { id: "claude.sonnet-5", label: "Claude Sonnet 5", provider: "anthropic", model: "claude-sonnet-5", effort: true },
      { id: "claude.haiku-4-5", label: "Claude Haiku 4.5", provider: "anthropic", model: "claude-haiku-4-5", effort: false },
    ],
    githubAccess: "token",
  },
  { repository: { owner: "acme", name: "snapnotes", defaultBranch: "main" } },
);

test("the Agents screen shows one role card per role, the empty Business Coach seat included, and no team list or editor", () => {
  const html = render(<AgentsTeam roster={teamRoster(roster, AGENT_ROLES)} modelLines={new Map([["developer", "Claude Code · claude-sonnet-5"]])} reports={new Map()} period="30d" />);
  assert.equal(count(html, /<li\b/g), AGENT_ROLES.length, "one card per role");
  for (const role of AGENT_ROLES) assert.ok(html.includes(`href="/agents/${role}"`), `${role} opens its page`);
  const coach = html.split("<li").find((card) => card.includes('href="/agents/business_coach"'))!;
  assert.ok(coach.includes(">Business Coach<") && coach.includes(">Not seated<"), "the empty coach seat reads as not seated");
  assert.ok(!html.includes("Team setup"), "no Team setup section");
  assert.doesNotMatch(html, /<select|<form|name="agent:|name="model:|Save team/, "no editor on the list");
});

test("a role card's line is its seat's model label: effort only where the model takes one, never for a coding agent", () => {
  const seats = [
    { role: "product_owner" as const, agentId: "claude", model: "claude.sonnet-5", effort: "medium" as const },
    { role: "release_manager" as const, agentId: "claude", model: "claude.haiku-4-5", effort: "high" as const },
    { role: "developer" as const, agentId: "claude-code", model: "claude-sonnet-5", effort: "high" as const },
  ];
  const modelLines = new Map(seats.map((seat) => [seat.role, seatModelLabel(seat, AGENTS)]));
  const html = render(<AgentCards roster={teamRoster(roster, ["product_owner", "developer", "release_manager"])} modelLines={modelLines} reports={new Map()} period="30d" />);
  const [owner, developer, release] = html.split("<li").slice(1);
  assert.ok(owner.includes(">Claude · Sonnet 5 · effort medium<"));
  assert.ok(release.includes(">Claude · Haiku 4.5<") && !release.includes("effort"), "Haiku takes no effort");
  assert.ok(developer.includes(">Claude Code · claude-sonnet-5<") && !developer.includes("effort"), "never an effort for Claude Code");
});

test("the agent page's seat editor edits that role alone: its agent, model and effort only where the model takes one", () => {
  const action = async () => ({});
  const seat = { role: "qa" as const, agentId: "claude", model: "claude.sonnet-5", effort: "high" as const };
  const html = render(<AgentDetail role="qa" period="7d" seatEditor={{ action, agents: AGENTS, seat, revision: 12 }} seatInstructions={{ action, revision: 12 }} />);
  const form = html.match(/<form[^>]*data-field="seat-editor"[^>]*>[\s\S]*?<\/form>/)?.[0] ?? "";
  assert.ok(form, "a seat editor beside the instructions editor");
  assert.ok(html.includes('id="seat"'), "the recommendations' link lands on it");
  assert.ok(html.includes('data-field="seat-instructions"'));
  const names = [...form.matchAll(/\bname="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(names, ["revision", "agent:qa", "model:qa", "effort:qa"], "it submits that one role's seat at the revision it was read at");
  assert.match(form, /<input type="hidden" name="revision" value="12"\/>/);
  assert.match(form, /<option value="claude" selected="">Claude<\/option>/);
  assert.match(form, /<option value="claude.sonnet-5" selected="">Claude Sonnet 5<\/option>/);
  assert.match(form, /<option value="high" selected="">High effort<\/option>/);
  assert.ok(!form.includes("Nobody"), "a required seat cannot be emptied");

  const light = render(<AgentDetail role="qa" period="7d" seatEditor={{ action, agents: AGENTS, seat: { ...seat, model: "claude.haiku-4-5", effort: undefined }, revision: 12 }} />);
  assert.ok(!light.includes('name="effort:qa"') && !light.includes("takes no effort") && !/>Effort<\/(label|p)>/.test(light), "no effort for a model that takes none");

  const coding = render(<AgentDetail role="developer" period="7d" seatEditor={{ action, agents: AGENTS, seat: { role: "developer", agentId: "claude-code", model: "claude-sonnet-5" }, revision: 12 }} />);
  assert.ok(coding.includes('name="model:developer"') && !coding.includes('name="effort:'), "no effort for a coding agent");
});

test("the Business Coach's seat editor offers no seat and, once Claude is picked, the lightest model by default", () => {
  const action = async () => ({});
  const empty = render(<AgentDetail role="business_coach" period="7d" seatEditor={{ action, agents: AGENTS, revision: 3 }} />);
  assert.match(empty, /<option value="" selected="">Nobody \(skip business coach\)<\/option>/);
  assert.ok(!empty.includes('name="model:business_coach"'), "no model without an agent");

  const seated = render(<AgentDetail role="business_coach" period="7d" seatEditor={{ action, agents: AGENTS, seat: { role: "business_coach", agentId: "claude" }, revision: 3 }} />);
  assert.match(seated, /<option value="claude.haiku-4-5" selected="">Claude Haiku 4.5<\/option>/);
  assert.ok(seated.includes("Nobody (skip business coach)"), "the seat can still be emptied");
});

test("Veqi’s seat editor offers no seat and, once Claude is picked, Haiku by default", () => {
  const action = async () => ({});
  const empty = render(<AgentDetail role="assistant" period="7d" seatEditor={{ action, agents: AGENTS, revision: 3 }} />);
  assert.match(empty, /<option value="" selected="">Nobody \(skip Veqi\)<\/option>/);
  const seated = render(<AgentDetail role="assistant" period="7d" seatEditor={{ action, agents: AGENTS, seat: { role: "assistant", agentId: "claude" }, revision: 3 }} />);
  assert.match(seated, /<option value="claude.haiku-4-5" selected="">Claude Haiku 4.5<\/option>/);
});

test("a role card says usage is unavailable when the records could not be read, and still shows its model", () => {
  const html = render(<AgentCards roster={roster} modelLines={new Map([["developer", "Codex · gpt-5-codex"]])} period="30d" />);
  assert.equal(count(html, /Usage unavailable/g), roster.length);
  assert.ok(html.includes("Codex · gpt-5-codex"));
});

test("the team shows no cards before there is a team", () => {
  const html = render(<AgentCards roster={[]} modelLines={new Map()} reports={new Map()} period="30d" />);
  assert.ok(html.includes("No agents yet"));
  assert.ok(!html.includes("<img"));
});

test("the activity feed shows a role's portrait, ringed in the event's tone, and initials for Kairen, you and GitHub", () => {
  const event = (id: string, actor: Activity["actor"], tone: Activity["tone"]): Activity => ({ id, projectId: "p1", actor, message: `${actor} did something`, tone, at: "2026-09-01T09:00:00.000Z" });
  const html = render(<CompactActivity activity={[event("a1", "qa", "attention"), event("a2", "explorer", "success"), event("a3", "human", "info"), event("a4", "github", "progress")]} now={Date.parse("2026-09-01T10:00:00.000Z")} />);
  assert.deepEqual(portraits(html), [ROLE_PORTRAIT.qa, ROLE_PORTRAIT.explorer], "a portrait for each role, none for the others");
  assert.match(html, /<img\b[^>]*class="[^"]*ring-danger[^"]*"/, "an event that needs attention still reads as one");
  assert.match(html, /<img\b[^>]*class="[^"]*ring-success[^"]*"/);
  const initials = [...html.matchAll(/<span class="[^"]*text-\[9px\][^"]*"[^>]*>([^<]*)</g)].map((match) => match[1]);
  assert.deepEqual(initials, ["You", "GH"], "only the actors without a portrait keep their initials");
});

test("every role has a portrait on disk, and no two roles share one", () => {
  const files = AGENT_ROLES.map((role) => ROLE_PORTRAIT[role]);
  assert.equal(new Set(files).size, AGENT_ROLES.length, "one portrait per role");
  for (const file of files) assert.ok(existsSync(path.join(process.cwd(), "public", file)), `public${file} exists`);
});

function workflowItem(overrides: Partial<WorkflowItem> = {}): WorkflowItem {
  return {
    missionId: "m1",
    number: 42,
    title: "A short title",
    status: "in_progress",
    priority: "normal",
    projectName: "Kairen",
    projectSlug: "kairen",
    role: "developer",
    roleLabel: "Developer",
    working: false,
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

// ----- split relationships ------------------------------------------------------------------------

const PARENT_REF = { id: "p", number: 3, title: "Build the workshop", status: "cancelled" as const };
const CHILD_REFS = [
  { id: "c1", number: 8, title: "Design system", status: "in_progress" as const },
  { id: "c2", number: 9, title: "App shell", status: "refining" as const },
];

test("a mission that is both a child and a parent shows its parent reference and its split badge", () => {
  const item = workflowItem({ split: { parentMissionId: "p", parent: PARENT_REF, childMissionIds: ["c1"], children: [CHILD_REFS[0]] } });
  const html = render(<MissionsBoard columns={pipeline({ in_progress: [item] })} now={BOARD_NOW} />);
  assert.match(html, /Split into 1 mission</);
  assert.match(html, /Parent:/);
});

test("a parent that cannot be found reads as unavailable text, not a link", () => {
  const item = workflowItem({ split: { parentMissionId: "gone", parent: { id: "gone", number: 2 }, childMissionIds: [], children: [] } });
  const html = render(<MissionsBoard columns={pipeline({ in_progress: [item] })} now={BOARD_NOW} />);
  assert.match(html, /<span class="text-muted-foreground truncate font-medium">Mission #2 unavailable<\/span>/);
  assert.doesNotMatch(html, /missions\/2"/);
});

// ----- the missions screen (#300) -----------------------------------------------------------------

const EMPTY_PIPELINE: WorkflowColumn[] = [
  { id: "inbox", label: "Inbox", items: [] },
  { id: "refining", label: "Refining", items: [] },
  { id: "ready", label: "Ready for dev", items: [] },
  { id: "in_progress", label: "In progress", items: [] },
  { id: "review", label: "Review", items: [] },
  { id: "ready_to_merge", label: "Ready to merge", items: [] },
];

function pipeline(byColumn: Record<string, WorkflowItem[]>): WorkflowColumn[] {
  return EMPTY_PIPELINE.map((column) => ({ ...column, items: byColumn[column.id] ?? [] }));
}

test("the missions board shows each mission's title, number, project, status and seat, and links the card to its mission", () => {
  const item = workflowItem({ title: "Send conversation images", agentLabel: "Claude Code", pullRequest: { number: 210, url: "https://github.com/x/y/pull/210" } });
  const html = render(<MissionsBoard columns={pipeline({ in_progress: [item] })} now={BOARD_NOW} />);
  assert.match(html, /<a [^>]*href="\/projects\/kairen\/missions\/42"[^>]*>Send conversation images<\/a>/);
  assert.match(html, />#42</);
  assert.match(html, />Kairen</);
  assert.match(html, /Developer<span[^>]*> · Claude Code<\/span>/);
  assert.match(html, /PR #210/);
  assert.equal(count(html, /<a /g), 2, "the mission link and the pull request link");
  assert.match(html, /aria-label="Ready to merge"/, "every column renders");
});

const BOARD_NOW = Date.parse("2026-09-01T03:00:00.000Z");

test("a card's #N sits next to its title in a shrinkable row, long titles and 3-digit numbers included", () => {
  const html = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ number: 123, status: "ready", title: "A very long title ".repeat(8) })] })} now={BOARD_NOW} />);
  assert.match(html, /<span class="shrink-0[^"]*">#123<\/span><a [^>]*class="min-w-0 break-words[^"]*"/);
  assert.match(html, /flex min-w-0 flex-wrap/);
});

test("a card shows its status badge only when the status differs from its column", () => {
  const ready = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ status: "ready" })] })} now={BOARD_NOW} />);
  assert.doesNotMatch(ready, />Ready<\/span>/);
  const inProgress = render(<MissionsBoard columns={pipeline({ in_progress: [workflowItem({ status: "in_progress" })] })} now={BOARD_NOW} />);
  assert.doesNotMatch(inProgress, />In progress<\/span>/);
  const testing = render(<MissionsBoard columns={pipeline({ review: [workflowItem({ status: "testing" })] })} now={BOARD_NOW} />);
  assert.match(testing, />Testing<\/span>/);
  const blocked = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ status: "blocked" })] })} now={BOARD_NOW} />);
  assert.match(blocked, />Blocked<\/span>/);
});

test("an empty column collapses into a strip with its name and 0, and the others take the freed width", () => {
  const html = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ status: "ready" })] })} now={BOARD_NOW} />);
  assert.equal(count(html, /data-collapsed="true"/g), 5);
  assert.match(html, /<section aria-label="Inbox" data-collapsed="true"[^>]*>(?:(?!<\/section>)[\s\S])*>0<\/span><h3[^>]*>Inbox<\/h3>/);
  assert.match(html, /<section aria-label="Ready for dev" class="[^"]*flex-1 basis-0/);
  assert.doesNotMatch(html, /min-w-\[1080px\]|grid-cols-6/);
});

test("a card shows how long it has been idle, from updatedAt", () => {
  const html = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ status: "ready", updatedAt: "2026-08-31T23:58:00.000Z" })] })} now={BOARD_NOW} />);
  assert.match(html, />3 h ago</);
});

test("'PR #N' links to the pull request, and a card without one shows no PR text", () => {
  const withPr = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ status: "ready", pullRequest: { number: 7, url: "https://github.com/x/y/pull/7" } })] })} now={BOARD_NOW} />);
  assert.match(withPr, /<a href="https:\/\/github\.com\/x\/y\/pull\/7"[^>]*>PR #7<\/a>/);
  const without = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ status: "ready" })] })} now={BOARD_NOW} />);
  assert.doesNotMatch(without, /PR #|github\.com/);
});

test("the project filter is labelled, has no placeholder and navigates with the project in the URL", () => {
  const html = render(<FilterSelect name="project" label="Project" value="" options={[{ value: "kairen", label: "Kairen" }]} basePath="/missions" query={{}} />);
  assert.match(html, /<label[^>]*>Project<select/);
  assert.match(html, /<option value="" selected="">All<\/option><option value="kairen">Kairen<\/option>/);
  assert.doesNotMatch(html, /placeholder|disabled/);
});

test("each mission card on the missions board shows its mode when it has one", () => {
  const items = [workflowItem({ missionId: "a", number: 1, mode: "autopilot" }), workflowItem({ missionId: "b", number: 2, mode: "pair" }), workflowItem({ missionId: "c", number: 3, mode: "guided" })];
  const html = render(<MissionsBoard columns={pipeline({ ready: items })} now={BOARD_NOW} />);
  for (const label of ["Autopilot", "Pair", "Guided"]) assert.equal(count(html, new RegExp(`>${label}</span>`, "g")), 1, label);
  const none = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ mode: undefined })] })} now={BOARD_NOW} />);
  assert.doesNotMatch(none, />(?:Autopilot|Pair|Guided)<\/span>/);
});

test("the missions board keeps the order of the missions it is given", () => {
  const items = [workflowItem({ missionId: "a", number: 1, title: "First" }), workflowItem({ missionId: "b", number: 2, title: "Second" }), workflowItem({ missionId: "c", number: 3, title: "Third" })];
  const html = render(<MissionsBoard columns={pipeline({ ready: items })} now={BOARD_NOW} />);
  const positions = ["First", "Second", "Third"].map((title) => html.indexOf(`>${title}</a>`));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
});

test("a split child on the missions board links to its parent outside its own link, and a parent says how many missions it became", () => {
  const child = workflowItem({ split: { parentMissionId: "p", parent: PARENT_REF, childMissionIds: [], children: [] } });
  const html = render(<MissionsBoard columns={pipeline({ in_progress: [child] })} now={BOARD_NOW} />);
  assert.match(html, /Parent:/);
  assert.match(html, /<a [^>]*href="\/projects\/kairen\/missions\/3"[^>]*>#3 · Build the workshop<\/a>/);
  assert.doesNotMatch(html, /<a [^>]*href="\/projects\/kairen\/missions\/42"[^>]*>(?:(?!<\/a>)[\s\S])*missions\/3/);
  const parent = render(<MissionsBoard columns={pipeline({ in_progress: [workflowItem({ split: { childMissionIds: ["c1", "c2"], children: CHILD_REFS } })] })} now={BOARD_NOW} />);
  assert.match(parent, /Split into 2 missions/);
  assert.doesNotMatch(parent, /Parent:/);
});

test("a missions board with no mission shows one empty state instead of six empty columns", () => {
  const html = render(<MissionsBoard columns={EMPTY_PIPELINE} now={BOARD_NOW} />);
  assert.match(html, /No missions in the pipeline/);
  assert.doesNotMatch(html, /aria-label="Inbox"/);
  assert.equal(count(html, /<a /g), 0);
});

test("the missions board uses theme tokens only, no hard-coded colours", () => {
  const html = render(<MissionsBoard columns={pipeline({ ready: [workflowItem({ status: "blocked", note: "Waiting for a token" })] })} now={BOARD_NOW} />) + render(<MissionStats tiles={{ decisions: 1, blocked: 1, stale: 1, shipped: 1 }} />);
  assert.doesNotMatch(html, /#[0-9a-f]{3,6}\b|\b(?:bg|text|border)-(?:slate|gray|zinc|neutral|white|black|blue|red|green)-?/i);
});

test("the mission tiles are decisions, blocked, idle and shipped, in that order, with no column counters", () => {
  const html = render(<MissionStats tiles={{ decisions: 4, blocked: 1, stale: 2, shipped: 3 }} />);
  const tiles = [...html.matchAll(/tabular-nums[^"]*">(\d+)<\/span><span[^>]*>([^<]+)</g)].map((match) => [match[2], Number(match[1])]);
  assert.deepEqual(tiles, [["Awaiting your decision", 4], ["Blocked", 1], [`No movement for &gt; ${STALE_AFTER_HOURS} h`, 2], ["Shipped this week", 3]]);
  const empty = render(<MissionStats tiles={{ decisions: 0, blocked: 0, stale: 0, shipped: 0 }} />);
  assert.equal(count(empty, />0<\/span>/g), 4);
});

test("the mission relationships section lists the parent and every sub-mission with its status, and is absent without a split", () => {
  assert.equal(render(<MissionRelationships split={{ childMissionIds: [], children: [] }} slug="kairen" />), "");
  const parent = render(<MissionRelationships split={{ childMissionIds: ["c1", "c2"], children: CHILD_REFS }} slug="kairen" />);
  assert.match(parent, /Mission relationships/);
  assert.match(parent, /Sub-missions \(2\)/);
  assert.match(parent, />In progress<\/span>/, "each sub-mission carries its status chip");
  assert.match(parent, /href="\/projects\/kairen\/missions\/8"/);
  assert.match(parent, /href="\/projects\/kairen\/missions\/9"/);
  assert.ok(parent.indexOf("missions/8") < parent.indexOf("missions/9"), "children keep their order");
  assert.doesNotMatch(parent, /Parent mission/);
  const child = render(<MissionRelationships split={{ parentMissionId: "p", parent: PARENT_REF, childMissionIds: [], children: [] }} slug="kairen" />);
  assert.match(child, /Parent mission/);
  assert.match(child, /href="\/projects\/kairen\/missions\/3"/);
  assert.doesNotMatch(child, /Sub-missions/);
});

test("MissionHeading renders the title alone", () => {
  assert.equal(render(<MissionHeading title="Draft" />), '<h2 class="mt-1 text-xl font-semibold tracking-tight text-pretty text-foreground">Draft</h2>');
});

test("firstSentences keeps the first N sentences, a short text whole, an unpunctuated text whole, and nothing for empty text", () => {
  assert.equal(firstSentences("One. Two! Three? Four. Five.", 3), "One. Two! Three?");
  assert.equal(firstSentences("Only one. Two.", 3), "Only one. Two.");
  assert.equal(firstSentences("First. Second without a final stop", 3), "First. Second without a final stop");
  assert.equal(firstSentences("No punctuation at all", 3), "No punctuation at all");
  assert.equal(firstSentences("Version 1.2 ships. Next.", 1), "Version 1.2 ships.");
  assert.equal(firstSentences("", 3), "");
  assert.equal(firstSentences("   \n ", 3), "");
});

test("MissionDescription: closed by default; the spec's first 3 sentences (else the request's), then the full request", () => {
  const request = "Request one. Request two. Request three. Request four.\nSecond <line>.";
  const withSpec = render(<MissionDescription summary="Spec one. Spec two. Spec three. Spec four." request={request} />);
  assert.match(withSpec, /^<details(?![^>]*\sopen)[^>]*><summary[^>]*>Description and original request<\/summary>/);
  assert.match(withSpec, /<p class="[^"]*max-w-\[70ch\][^"]*">Spec one\. Spec two\. Spec three\.<\/p>/);
  assert.doesNotMatch(withSpec, /Spec four/);
  assert.ok(withSpec.includes("Request one. Request two. Request three. Request four.\nSecond &lt;line&gt;."), "the request is rendered as stored");
  const noSpec = render(<MissionDescription request={request} />);
  assert.match(noSpec, /<p[^>]*>Request one\. Request two\. Request three\.<\/p>/);
  assert.match(render(<MissionDescription summary="Spec one." />), /<summary[^>]*>Description<\/summary>/);
  for (const missing of [undefined, "", "   "]) assert.equal(render(<MissionDescription summary={missing} />), "", "nothing to show");
});

test("MissionProgress: done stages before the current one, which carries what it waits on; nothing when blocked or cancelled", () => {
  const html = render(<MissionProgress status="ready_to_merge" detail="Waiting for CI on main" />);
  const states = [...html.matchAll(/data-state="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(states, ["done", "done", "done", "current", "pending"]);
  assert.match(html, /aria-current="step"[^>]*>.*Merge.* · Waiting for CI on main/);
  assert.deepEqual([...render(<MissionProgress status="released" />).matchAll(/data-state="(\w+)"/g)].map((m) => m[1]), ["done", "done", "done", "done", "done"]);
  assert.deepEqual([...render(<MissionProgress status="inbox" />).matchAll(/data-state="(\w+)"/g)].map((m) => m[1]), ["current", "pending", "pending", "pending", "pending"]);
  assert.equal(render(<MissionProgress status="blocked" detail="x" />), "");
  assert.equal(render(<MissionProgress status="cancelled" />), "");
});

function prRow(status: Mission["status"],overrides: Parameters<typeof makePullRequest>[1] = {}) {
  const project = makeProject({ slug: "snapnotes" });
  const mission = makeMission(5, { status, pullRequest: makePullRequest(148, { title: "Improve project card banner contrast", ...overrides }) });
  return { project, mission };
}

test("a pull request row links to its mission's detail page while still in development or validation", () => {
  const html = render(<PullRequestTable rows={[prRow("testing")]} />);
  assert.match(html, /<a[^>]*href="\/projects\/snapnotes\/missions\/5"[^>]*>Improve project card banner contrast<\/a>/, "the title opens the mission Kairen is validating it on");
});

test("a pull request row links to the merge queue once it is ready to merge", () => {
  const html = render(<PullRequestTable rows={[prRow("ready_to_merge")]} />);
  assert.match(html, /<a[^>]*href="\/projects\/snapnotes\/merge-queue"[^>]*>Improve project card banner contrast<\/a>/, "the title opens the merge queue that will sequence it");
});

test("a pull request row links to the releases page once it is merged and awaiting release approval", () => {
  const html = render(<PullRequestTable rows={[prRow("ready_for_release")]} />);
  assert.match(html, /<a[^>]*href="\/projects\/snapnotes\/releases"[^>]*>Improve project card banner contrast<\/a>/, "the title opens the release it is pending approval in");
});

test("the pull request row keeps its GitHub link, mission number link and existing columns alongside the new one", () => {
  const html = render(<PullRequestTable rows={[prRow("testing", { url: "https://github.com/acme/snapnotes/pull/148" })]} />);
  assert.match(html, /<a[^>]*href="https:\/\/github\.com\/acme\/snapnotes\/pull\/148"[^>]*>PR #148/, "the external GitHub link is unchanged");
  assert.match(html, /<a[^>]*href="\/projects\/snapnotes\/missions\/5"[^>]*>#5<\/a>/, "the mission column still links to the mission");
  assert.ok(html.includes("Passing") || html.includes("Failed") || html.includes("Passed"), "the QA/checks columns still render");
});

test("NextPatchRelease shows the next window on daily and weekly, and nothing on every merge", () => {
  // Sunday 2026-10-04 15:00 UTC, a merge waiting since 09:00.
  const now = new Date("2026-10-04T15:00:00.000Z");
  const since = "2026-10-04T09:00:00.000Z";
  const daily = render(<NextPatchRelease label={nextPatchReleaseLabel(now, since, "daily")} />);
  assert.match(daily, /<p class="[^"]*\btext-muted-foreground\b[^"]*">Next patch release: 2026-10-05 00:00 UTC<\/p>/, "daily: the next 00:00 UTC, as one muted line");
  const weekly = render(<NextPatchRelease label={nextPatchReleaseLabel(new Date("2026-10-06T15:00:00.000Z"), "2026-10-06T09:00:00.000Z", "weekly")} />);
  assert.ok(weekly.includes("Next patch release: 2026-10-12 00:00 UTC"), "weekly: the next Monday 00:00 UTC");
  assert.equal(render(<NextPatchRelease label={nextPatchReleaseLabel(now, since, "every-merge")} />), "", "every merge: no line");
  assert.equal(render(<NextPatchRelease />), "", "flag off: no line");
});

test("the project header's tab row has no Assistant tab, keeps the others with their counters, and the assistant page stays routable", () => {
  const html = renderToStaticMarkup(
    <PathnameContext.Provider value="/projects/demo/missions">
      <ProjectTabs slug="demo" counts={{ missions: 4, explore: 3 }} />
    </PathnameContext.Provider>,
  );
  const labels = [...html.matchAll(/<a [^>]*>([^<]*)/g)].map((match) => match[1].replace("&amp;", "&"));
  assert.deepEqual(labels, ["Overview", "Missions", "Explore", "Backlog", "Merge queue", "Releases", "Flags", "Customers", "Coach", "Knowledge & settings"]);
  assert.ok(html.includes('href="/projects/demo/flags"'), "the Flags tab opens /projects/<slug>/flags");
  assert.ok(!html.includes("Assistant"));
  assert.ok(!html.includes('href="/projects/demo/assistant"'));
  const current = (html.match(/<a [^>]*>/g) ?? []).filter((tag) => tag.includes('aria-current="page"'));
  assert.equal(current.length, 1);
  assert.match(current[0], /href="\/projects\/demo\/missions"/);
  assert.match(html, /Missions<span[^>]*>4<\/span>/);
  assert.match(html, /Explore<span[^>]*>3<\/span>/);
  assert.ok(existsSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/assistant/page.tsx")), "the assistant page is still a route");
});

test("Veqi's agent page edits neither its personality nor its instructions: it points to Veqi's page", () => {
  const action = async () => ({});
  const html = render(<AgentDetail role="assistant" period="7d" seatEditor={{ action, agents: AGENTS, seat: { role: "assistant", agentId: "claude" }, revision: 4 }} veqiHref="/veqi" />);
  assert.ok(html.includes('data-field="veqi-profile-note"'));
  assert.ok(html.includes('href="/veqi"'));
  assert.ok(!html.includes('data-field="veqi-personality"') && !html.includes('data-field="seat-instructions"'));
});

test("Veqi's page edits its personality and its instructions against the profile version it read", async () => {
  const { VeqiInstructionsEditor } = await import("./veqi-instructions-editor");
  const { VeqiPersonalityEditor } = await import("./veqi-personality-editor");
  const action = async () => ({});
  const html = render(
    <>
      <VeqiPersonalityEditor action={action} basedOn="2026-10-21T10:00:00.000Z" />
      <VeqiInstructionsEditor action={action} instructions="Answer in French." basedOn="2026-10-21T10:00:00.000Z" />
    </>,
  );
  assert.equal(count(html, /<input type="hidden" name="basedOn" value="2026-10-21T10:00:00.000Z"\/>/g), 2);
  assert.ok(html.includes('data-field="veqi-personality"') && html.includes('data-field="veqi-instructions"'));
  assert.match(html, /<textarea[^>]*name="instructions"[^>]*>Answer in French\.<\/textarea>/);
  assert.ok(html.includes("17 / 4,000 characters"));
});

test("the Costs By agent table shows Veqi as a line with its cost and tokens, like the other agents", () => {
  const usage = (costUsd: number, inputTokens: number) => ({ calls: 2, inputTokens, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 });
  const rows = [
    { key: "assistant", usage: usage(0.75, 2500), share: 0.6, label: roleDisplayName("assistant") },
    { key: "developer", usage: usage(0.5, 1500), share: 0.4, label: roleDisplayName("developer") },
  ];
  const html = renderToStaticMarkup(<UsageTable nameHeader="Agent" rows={rows} />);
  const lines = html.split("<tr");
  const veqi = lines.find((row) => row.includes("Veqi"));
  assert.ok(veqi, "Veqi has its own row");
  assert.ok(veqi.includes("3.0k"), veqi);
  assert.ok(veqi.includes("$0.75"), veqi);
  assert.ok(lines.some((row) => row.includes("Developer")));
});
