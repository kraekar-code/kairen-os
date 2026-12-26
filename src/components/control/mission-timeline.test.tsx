import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TimelineStep, TimelineStepState } from "@/lib/control-plane/domain/mission-machine";
import { at } from "@/lib/control-plane/testing";
import { ROLE_INFO } from "@/lib/control-plane/agents/catalog";
import { RAIL_AVATAR_SIZE, stageState, TIMELINE_STAGES, TimelineTrack } from "./mission-timeline";
import { portraitHeight, ROLE_PORTRAIT } from "./role-avatar";
import { STEP_RING } from "./ui";

const now = Date.parse(at(60));

/** The mission's eleven steps, as `missionTimeline` names them, in the given states. */
function steps(states: Record<string, TimelineStepState>): TimelineStep[] {
  return TIMELINE_STAGES.flatMap((stage) => stage.steps).map((id) => ({ id, label: `Step ${id}`, state: states[id] ?? "pending", at: states[id] === "done" ? at(10) : undefined }));
}

/** Code review in progress: spec, dev and QA done, merge and release to come. */
const inReview = steps({ received: "done", refinement: "done", specified: "done", assigned: "done", developed: "done", pull_request: "done", qa: "done", review: "current" });

/** Each stage's `<li>`, by stage id. */
function stages(html: string): Record<string, string> {
  return Object.fromEntries([...html.matchAll(/<li[^>]*data-stage="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => [match[1], match[0]]));
}

/** Each stage's detail panel's opening tag and content, up to the next panel, by stage id. */
function details(html: string): Record<string, string> {
  const parts = html.split(/(?=<div id="timeline-stage-)/).slice(1);
  return Object.fromEntries(parts.map((part) => [part.match(/data-stage-detail="([^"]+)"/)![1], part]));
}

function portraits(html: string): string[] {
  return [...html.matchAll(/<img\b[^>]*\bsrc="\/_next\/image\?url=([^&"]+)/g)].map((match) => decodeURIComponent(match[1]));
}

test("the six stages sit in a row, each with its role's portrait, first name and role, in order", () => {
  const html = renderToStaticMarkup(<TimelineTrack steps={inReview} now={now} />);
  const byStage = stages(html);
  assert.deepEqual(Object.keys(byStage), ["spec", "dev", "qa", "review", "merge", "release"]);
  for (const label of ["Spec", "Dev", "QA", "Review", "Merge", "Release"]) assert.ok(html.includes(`>${label}<`), label);
  assert.deepEqual(portraits(html.slice(0, html.indexOf("</ol>"))), [ROLE_PORTRAIT.product_owner, ROLE_PORTRAIT.developer, ROLE_PORTRAIT.qa, ROLE_PORTRAIT.code_review, ROLE_PORTRAIT.merge, ROLE_PORTRAIT.release_manager]);
  const roles = { spec: "product_owner", dev: "developer", qa: "qa", review: "code_review", merge: "merge", release: "release_manager" } as const;
  for (const [id, role] of Object.entries(roles)) {
    assert.ok(byStage[id].includes(`>${ROLE_INFO[role].firstName}<`), `${id} names ${ROLE_INFO[role].firstName}`);
    assert.ok(byStage[id].includes(`>${ROLE_INFO[role].label}<`), `${id} names its role`);
    assert.match(byStage[id], new RegExp(`<img[^>]*width="${RAIL_AVATAR_SIZE}"[^>]*height="${portraitHeight(RAIL_AVATAR_SIZE)}"`), `${id}'s portrait is a whole 2:3 card`);
  }
});

test("each portrait is ringed in its stage's state color, the live one framed by the turning border", () => {
  const blocked = steps({ received: "done", refinement: "done", specified: "done", assigned: "done", developed: "blocked" });
  const cancelled = steps({ received: "done", refinement: "skipped", specified: "skipped", assigned: "skipped", developed: "skipped", pull_request: "skipped", qa: "skipped", review: "skipped", ready_to_merge: "skipped", merged: "skipped", release: "skipped" });
  const cases: Array<[TimelineStep[], Record<string, TimelineStepState>]> = [
    [inReview, { spec: "done", dev: "done", qa: "done", review: "current", merge: "pending", release: "pending" }],
    [blocked, { spec: "done", dev: "blocked", qa: "pending" }],
    [cancelled, { spec: "skipped", release: "skipped" }],
  ];
  for (const [input, expected] of cases) {
    const byStage = stages(renderToStaticMarkup(<TimelineTrack steps={input} now={now} />));
    for (const [id, state] of Object.entries(expected)) {
      assert.ok(byStage[id].includes(`data-state="${state}"`), `${id} is ${state}`);
      const frame = state === "current" ? "stage-avatar-running" : STEP_RING[state];
      assert.match(byStage[id], new RegExp(`<span class="[^"]*\\b${frame}\\b[^"]*"><img`), `${id} is framed ${frame}`);
    }
  }
  assert.equal(new Set(Object.values(STEP_RING)).size, 5, "every state has its own color");
});

test("a stage's state comes from its steps'", () => {
  assert.equal(stageState(["done", "done"]), "done");
  assert.equal(stageState(["done", "current", "pending"]), "current");
  assert.equal(stageState(["done", "blocked"]), "blocked");
  assert.equal(stageState(["done", "skipped"]), "skipped");
  assert.equal(stageState(["pending"]), "pending");
});

test("only the stage in progress carries a working dot and a halo, and its status line says what it is doing", () => {
  const byStage = stages(renderToStaticMarkup(<TimelineTrack steps={inDev} now={now} currentDetail="Writing the migration" />));
  assert.ok(byStage.dev.includes('data-working="true"') && byStage.dev.includes("animate-pulse-dot"));
  assert.match(byStage.dev, /<span class="[^"]*motion-safe:animate-timeline-halo[^"]*" data-halo="true"/);
  assert.match(byStage.dev, /data-status="true">Writing the migration</);
  for (const id of ["spec", "qa", "review", "merge", "release"]) {
    assert.ok(!/data-working|data-halo|animate-/.test(byStage[id]), `${id} does not move`);
  }
  assert.match(byStage.spec, /data-status="true">done · /);
  assert.match(byStage.qa, /data-status="true">to come</);
});

/** Spec done, Dev in progress, the rest to come. */
const inDev = steps({ received: "done", refinement: "done", specified: "done", assigned: "done", developed: "current" });

test("under prefers-reduced-motion nothing moves", () => {
  const html = renderToStaticMarkup(<TimelineTrack steps={inDev} now={now} currentDetail="Writing the migration" />);
  const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/));
  const moving = classes.filter((name) => /animate-|transition/.test(name) && name !== "animate-pulse-dot");
  assert.ok(moving.length >= 1);
  for (const name of moving) assert.match(name, /^motion-safe:/, `${name} only runs without a reduced-motion preference`);
});

test("the selected stage's detail shows below the row, the stage in progress selected first", () => {
  const panels = { qa: <p>QA verdict: passed</p>, received: <p>Your request</p>, review: <p>Reviewing now</p> };
  const live = renderToStaticMarkup(<TimelineTrack steps={inReview} now={now} panels={panels} currentDetail="Waiting on the reviewer" />);
  assert.ok(live.includes('data-open-stage="review"'), "the stage in progress starts selected");
  assert.ok(!/class="[^"]*\bhidden\b/.test(details(live).review) && details(live).review.includes("Reviewing now") && details(live).review.includes("Waiting on the reviewer"));
  assert.ok(stages(live).review.includes("Victor") && !details(live).review.includes("Victor"), "the open tab names the stage's agent, the pane below does not repeat it");
  for (const id of ["spec", "dev", "qa", "merge", "release"]) assert.match(details(live)[id], /class="[^"]*\bhidden\b[^"]*" aria-hidden="true" inert=""/, `${id} stays closed`);
  assert.ok(live.indexOf("Reviewing now") > live.lastIndexOf("</ol>"), "the detail comes after the row");
  assert.match(stages(live).review, /aria-selected="true"/);
  assert.match(stages(live).qa, /aria-selected="false"/);

  const qa = renderToStaticMarkup(<TimelineTrack steps={inReview} now={now} panels={panels} notes={{ qa: "passed" }} initialOpen="qa" />);
  assert.ok(qa.includes('data-open-stage="qa"') && details(qa).qa.includes("QA verdict: passed"));
  assert.match(details(qa).review, /class="[^"]*\bhidden\b/);

  const released = steps(Object.fromEntries(TIMELINE_STAGES.flatMap((stage) => stage.steps).map((id) => [id, "done" as const])));
  const closed = renderToStaticMarkup(<TimelineTrack steps={released} now={now} panels={panels} />);
  assert.ok(!closed.includes("data-open-stage"), "nothing in progress, nothing selected");
  assert.ok(closed.includes("Select a stage to see what it produced."));
});

test("no portrait is drawn larger or lifted, so nothing reaches above the card's header", () => {
  const html = renderToStaticMarkup(<TimelineTrack steps={inDev} now={now} />);
  const widths = [...html.slice(0, html.indexOf("</ol>")).matchAll(/<img[^>]*width="(\d+)"/g)].map((match) => match[1]);
  assert.deepEqual(new Set(widths), new Set([String(RAIL_AVATAR_SIZE)]));
  assert.ok(!/translate-y-|-top-\d|animate-timeline-float/.test(stages(html).dev.replace(/-top-1\.5/g, "")), "the stage in progress is not lifted");
});

test("the detail pane grows to fit its content, with no fixed height or scrollbar", () => {
  const panels = { qa: <p>QA verdict: passed</p>, received: <p>Your request</p>, review: <p>Reviewing now</p> };
  const region = (initialOpen?: string) => {
    const html = renderToStaticMarkup(<TimelineTrack steps={inReview} now={now} panels={panels} initialOpen={initialOpen} />);
    return html.slice(html.indexOf('data-detail-region="true"'));
  };
  for (const open of ["qa", "spec", "review", "release"]) {
    const html = region(open);
    assert.match(html, /^data-detail-region="true"/);
    const pane = renderToStaticMarkup(<TimelineTrack steps={inReview} now={now} panels={panels} initialOpen={open} />).match(/<div class="([^"]*)" data-detail-region="true"/)?.[1] ?? "";
    assert.ok(pane.length > 0, "the pane is found");
    assert.ok(!/\bh-\d|\bmax-h-|\boverflow-/.test(pane), `no fixed height or scroll with ${open} open`);
    // No shared grid cell stacks the stages over one another.
    assert.ok(!/col-start-1|row-start-1|\binvisible\b/.test(html.slice(0, html.indexOf("<div id=\"timeline-stage-"))), `a plain block with ${open} open`);
    const byStage = details(html);
    assert.equal(Object.keys(byStage).length, 6);
    for (const [id, detail] of Object.entries(byStage)) {
      const tag = detail.slice(0, detail.indexOf(">"));
      assert.ok(!/col-start-1|row-start-1|\binvisible\b/.test(tag), `${id} is not stacked in a shared cell`);
      // Only the open stage takes part in layout; the others are display: none.
      assert.equal(/class="[^"]*\bhidden\b/.test(tag), id !== open, `${id} with ${open} open`);
    }
    assert.ok(!html.includes("Select a stage to see what it produced."), `no placeholder with ${open} open`);
  }
});

test("an open stage shows one date per day: two same-day steps share one, the next day gets its own", () => {
  const dated: TimelineStep[] = [
    { id: "received", label: "Received", state: "done", at: "2026-10-26T09:00:00Z" },
    { id: "refinement", label: "Refinement", state: "done", at: "2026-10-26T15:30:00Z" },
    { id: "specified", label: "Specified", state: "done", at: "2026-10-27T08:00:00Z" },
  ];
  const html = renderToStaticMarkup(<TimelineTrack steps={dated} now={Date.parse("2026-10-30T00:00:00Z")} initialOpen="spec" />);
  const spec = details(html).spec;
  assert.equal(spec.match(/data-day="/g)?.length, 2);
  assert.ok(spec.includes('aria-label="Date: Oct 26"') && spec.includes('aria-label="Date: Oct 27"'));
  assert.ok(spec.indexOf("Oct 26") < spec.indexOf("Refinement") && spec.indexOf("Refinement") < spec.indexOf("Oct 27"));
  assert.ok(!details(renderToStaticMarkup(<TimelineTrack steps={steps({})} now={now} initialOpen="spec" />)).spec.includes("data-day="), "no date without a step date");
});


test("a done card glows, the card in progress has a turning gradient border, and the others neither", () => {
  const byStage = stages(renderToStaticMarkup(<TimelineTrack steps={inReview} now={now} />));
  for (const id of ["spec", "dev", "qa"]) assert.match(byStage[id], /<button[^>]*class="[^"]*\bstage-card-done\b/, `${id} glows`);
  assert.match(byStage.review, /<button[^>]*class="[^"]*\bstage-card-running\b[^"]*\bstage-card-selected\b/, "review turns, and is selected");
  for (const id of ["merge", "release"]) assert.ok(!/stage-card-(done|running)/.test(byStage[id]), `${id} stays still`);
  assert.ok(!/stage-card-running/.test(byStage.spec + byStage.dev + byStage.qa), "a done card does not turn");
});
