import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MissionNotice } from "@/lib/control-plane/mission-notices";
import { at } from "@/lib/control-plane/testing";
import { MissionDetailLayout } from "./control-center";
import { canDiagnose } from "@/lib/control-plane/blocker-dossier";
import { DiagnoseButton } from "./diagnose-button";
import { DevelopmentHealthChip } from "./development";
import type { MissionView } from "@/lib/control-plane/service";
import { MissionNotices } from "./mission-notices";
import { missionOutcomes } from "./outcomes";
import { MENTION_AVATAR_SIZE, ROLE_PORTRAIT } from "./role-avatar";

/** Mission #38: the mission page's sections in their order, and a small portrait before each agent role it names. */

const now = Date.parse(at(30));

const section = (name: string) => <section data-name={name}>{name}</section>;

function order(html: string): string[] {
  return [...html.matchAll(/data-name="([^"]+)"/g)].map((match) => match[1]);
}

function layout(overrides: Partial<Parameters<typeof MissionDetailLayout>[0]> = {}): string {
  return renderToStaticMarkup(
    <MissionDetailLayout
      header={section("header")}
      decisions={section("decision")}
      notices={section("notices")}
      timeline={section("timeline")}
      now={section("now")}
      relationships={section("relationships")}
      release={section("release")}
      dependencies={section("dependencies")}
      github={section("github")}
      cost={section("cost")}
      costByRound={section("cost-by-round")}
      {...overrides}
    />,
  );
}

test("the mission page reads header, decisions, notices, timeline, Right now, then the two secondary columns", () => {
  const html = layout();
  assert.deepEqual(order(html), ["header", "decision", "notices", "timeline", "now", "relationships", "release", "dependencies", "github", "cost", "cost-by-round"]);
  const secondary = html.indexOf('data-section="secondary"');
  assert.ok(secondary > html.indexOf('data-name="now"'), "Right now sits above the grid, across the full width");
  const left = html.slice(html.indexOf('data-column="left"'), html.indexOf('data-column="right"'));
  const right = html.slice(html.indexOf('data-column="right"'));
  assert.deepEqual(order(left), ["relationships", "release", "dependencies", "github"]);
  assert.deepEqual(order(right), ["cost", "cost-by-round"]);
});

test("a missing section leaves the others in their order", () => {
  const html = layout({ decisions: undefined, now: undefined, relationships: null, costByRound: null });
  assert.deepEqual(order(html), ["header", "notices", "timeline", "release", "dependencies", "github", "cost"]);
});

test("the mission page composes its sections through the layout, without the AI team and Agent runs widgets", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/missions/[number]/page.tsx"), "utf8");
  assert.ok(page.includes("<MissionDetailLayout"));
  for (const slot of ["header=", "decisions=", "notices=", "timeline=", "now=", "relationships=", "release=", "dependencies=", "github=", "cost=", "costByRound="]) {
    assert.ok(page.includes(slot), `passes ${slot}`);
  }
  assert.ok(!page.includes("AI team on this mission"));
  assert.ok(!page.includes("Agent runs"));
  assert.ok(!page.includes("AgentRunRow"));
  assert.ok(page.includes("view.usageByRound.rounds.length ?"), "Cost by round only when there are rounds");
});

test("the development health chip shows the developer's small portrait before the agent's name", () => {
  const html = renderToStaticMarkup(
    <DevelopmentHealthChip observation={{ observedAt: at(29), since: at(0), health: "working", headline: "On it.", actionsVisible: true, commits: [], errors: [] }} agentLabel="Claude" now={now} />,
  );
  const img = html.indexOf("<img");
  assert.ok(img >= 0, "a portrait");
  assert.ok(html.slice(img).includes(encodeURIComponent(ROLE_PORTRAIT.developer)) || html.slice(img).includes(ROLE_PORTRAIT.developer));
  assert.ok(html.includes(`width="${MENTION_AVATAR_SIZE}"`));
  assert.ok(img < html.indexOf("Claude:"), "before the name");
});

test("a notice that names an agent role shows its small portrait before that text", () => {
  const notices: MissionNotice[] = [
    { id: "correction", tone: "warning", title: "Sent back to Claude — correction round 1", body: "QA found 1 blocking problem.", mention: { role: "developer", in: "title" } },
    { id: "revalidating", tone: "info", title: "Round 1 pushed to PR #3", body: "QA checks it now, then code review.", mention: { role: "qa", in: "body" } },
    { id: "merged", tone: "success", title: "PR #3 merged into main" },
  ];
  const html = renderToStaticMarkup(<MissionNotices notices={notices} now={now} />);
  const correction = html.slice(html.indexOf('data-notice="correction"'), html.indexOf('data-notice="revalidating"'));
  assert.ok(correction.indexOf('data-mention="developer"') < correction.indexOf("Sent back to Claude"));
  assert.ok(correction.indexOf('data-mention="developer"') > correction.indexOf("<p"), "inside the title");
  const revalidating = html.slice(html.indexOf('data-notice="revalidating"'), html.indexOf('data-notice="merged"'));
  assert.ok(revalidating.indexOf("Round 1 pushed") < revalidating.indexOf('data-mention="qa"'), "not on the title");
  assert.ok(revalidating.indexOf('data-mention="qa"') < revalidating.indexOf("QA checks it now"));
  assert.ok(!html.slice(html.indexOf('data-notice="merged"')).includes("data-mention"), "no role, no portrait");
});

test("'Unblock' (formerly 'Diagnose') is offered for open correction_limit, agent_failure and pull_request_closed decisions only, flag or not", () => {
  const offered = ["correction_limit", "agent_failure", "pull_request_closed"] as const;
  const refused = ["clarification", "split", "cost_limit", "knowledge_update", "stalled_development"] as const;
  const blocked = { status: "blocked", blocker: { kind: "decision", message: "", since: "", resumeStatus: "developing", decisionId: "d1" } } as unknown as Parameters<typeof canDiagnose>[0];
  for (const kind of offered) assert.equal(canDiagnose(blocked, { id: "d1", kind, status: "open" }), true, kind);
  for (const kind of refused) assert.equal(canDiagnose(blocked, { id: "d1", kind, status: "open" }), false, kind);
  assert.equal(canDiagnose(blocked, { id: "d1", kind: "correction_limit", status: "resolved" }), false);
  assert.equal(canDiagnose(blocked, { id: "d2", kind: "correction_limit", status: "open" }), false, "blocked on another decision");
  assert.equal(canDiagnose({ ...blocked, status: "in_progress" }, { id: "d1", kind: "correction_limit", status: "open" }), false, "not blocked");
  const html = renderToStaticMarkup(<DiagnoseButton action={async () => ({})} />);
  assert.match(html, />Unblock</);
  assert.doesNotMatch(html, /Débloquer|Diagnostiquer|Ouverture/);
  assert.match(html, /pointer-coarse:min-h-11/);
});

test("Mission #356: the mission detail page lists each attached HTML file by its filename, linked to the file, without rendering it", () => {
  const attachments = [
    { url: "https://blob.example/settings-redesign.html", name: "settings redesign.html", contentType: "text/html", size: 4096 },
    { url: "https://blob.example/tabs.html", name: "tabs.html", contentType: "text/html", size: 2048 },
    { url: "https://blob.example/shot.png", name: "shot.png", contentType: "image/png", size: 1024 },
  ];
  const view = { mission: { request: "Redesign the settings page", attachments }, project: {} } as unknown as MissionView;
  const received = missionOutcomes(view, Date.now(), (id) => id, "Developer").received;
  const html = renderToStaticMarkup(<>{received.content}</>);
  for (const file of attachments.slice(0, 2)) {
    assert.ok(html.includes(`href="${file.url}"`), `${file.name} is linked`);
    assert.ok(html.includes(`>${file.name}<`), `${file.name} is listed by name`);
  }
  assert.equal(html.match(/>HTML</g)?.length, 2, "each HTML file gets an HTML tile");
  assert.doesNotMatch(html, /<iframe|<img[^>]*\.html/, "the HTML is not rendered");
  assert.match(html, /<img[^>]*shot\.png/, "images keep their thumbnail");
});
