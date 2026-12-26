import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DevelopmentHealth, DevelopmentObservation } from "@/lib/control-plane/github/observe";
import type { RunnerProgress } from "@/lib/control-plane/runner-progress";
import { at } from "@/lib/control-plane/testing";
import { DevelopmentNow, HEALTH_BORDER } from "./development";
import { ROLE_PORTRAIT } from "./role-avatar";

const now = Date.parse(at(30));

function observation(health: DevelopmentHealth, extra: Partial<DevelopmentObservation> = {}): DevelopmentObservation {
  return { observedAt: at(29), since: at(0), health, headline: "Claude is on the task.", actionsVisible: true, commits: [], errors: [], ...extra };
}

/** The panel's own opening tag. */
function panel(html: string): string {
  return html.match(/<section id="now"[^>]*>/)![0];
}

/** The avatar's corner badge of this kind, up to the panel's text that follows the avatar. */
function badge(html: string, kind: "status" | "tag"): string | undefined {
  const start = html.indexOf(`data-badge="${kind}"`);
  return start < 0 ? undefined : html.slice(start, html.indexOf("Right now ·", start));
}

const HEALTHS: DevelopmentHealth[] = ["working", "starting", "quiet", "finished", "unknown", "not_started", "failed"];

test("the Right now panel spans the full width, bordered in its health's color", () => {
  for (const health of HEALTHS) {
    const tag = panel(renderToStaticMarkup(<DevelopmentNow observation={observation(health)} agentLabel="Claude" now={now} />));
    assert.match(tag, /\bw-full\b/, health);
    assert.match(tag, /\bborder-2\b/, health);
    assert.ok(tag.split('"').some((part) => part.split(" ").includes(HEALTH_BORDER[health].border)), `${health} is bordered ${HEALTH_BORDER[health].border}`);
  }
  assert.equal(HEALTH_BORDER.working.border, "border-accent");
  assert.equal(HEALTH_BORDER.quiet.border, "border-warning");
  assert.equal(HEALTH_BORDER.failed.border, "border-danger");
});

test("the developer's larger portrait heads the panel, with a working dot on its corner", () => {
  const html = renderToStaticMarkup(<DevelopmentNow observation={observation("working")} agentLabel="Claude" now={now} />);
  const img = html.match(/<img\b[^>]*>/)![0];
  assert.ok(img.includes(encodeURIComponent(ROLE_PORTRAIT.developer)), "the developer's portrait");
  assert.match(img, /width="64" height="96"/);
  assert.ok(html.indexOf("<img") < html.indexOf("Right now ·"), "the portrait comes before the panel's text");
  assert.match(badge(html, "status")!, /animate-pulse-dot/, "a WorkingDot on the avatar's corner");
});

test("a round badge shows on the avatar only during a correction round", () => {
  const plain = renderToStaticMarkup(<DevelopmentNow observation={observation("working")} agentLabel="Claude" now={now} />);
  assert.equal(badge(plain, "tag"), undefined);
  const round = renderToStaticMarkup(<DevelopmentNow observation={observation("working")} agentLabel="Claude" now={now} correction={{ round: 2, pullRequest: 41 }} />);
  assert.match(badge(round, "tag")!, />Round 2</);
});

test("the plan, last activity and run steps are still there", () => {
  const progress: RunnerProgress = {
    missionId: "m",
    dispatchId: "d",
    startedAt: at(1),
    updatedAt: at(29),
    lines: 3,
    plan: [{ text: "Restyle the panel", status: "in_progress" }],
    recent: [{ id: "t1", at: at(28), kind: "edit", text: "Editing development.tsx", running: false }],
    counts: { tools: 1, commands: 0, failedCommands: 0, files: ["development.tsx"] },
    creating: {},
  };
  const jobs = [{ id: 1, name: "develop", status: "in_progress", conclusion: null, url: "https://github.com/o/r/actions/runs/1/job/1", startedAt: at(2), steps: [{ number: 1, name: "Run Claude Code", status: "in_progress", conclusion: null, startedAt: at(3) }] }];
  const html = renderToStaticMarkup(<DevelopmentNow observation={observation("working", { jobs, lastSignAt: at(28) })} progress={progress} agentLabel="Claude" now={now} />);
  assert.ok(html.includes("Claude&#x27;s plan · 0/1 done"), "the plan");
  assert.ok(html.includes("Restyle the panel"));
  assert.ok(html.includes("What Claude did last"), "the last activity");
  assert.ok(html.includes("Editing development.tsx"));
  assert.ok(html.includes("last activity"), "the last activity time");
  assert.ok(html.includes("Steps of the run"), "the run's steps");
  assert.ok(html.includes("Run Claude Code"));
});
