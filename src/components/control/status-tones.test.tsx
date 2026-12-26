import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { STATUS_LABELS } from "@/lib/control-plane/domain/mission-machine";
import type { MissionStatus } from "@/lib/control-plane/domain/types";
import { buttonClass, Card, MISSION_STATUS_TONE, ProgressBar, STATUS_TONES, StatusBadge, StatusToneBadge, Table, Tabs, type StatusTone } from "./ui";

/** Mission #353: one status-to-color mapping, token classes only, a label on every badge. */

const TONES: StatusTone[] = ["in_progress", "success", "failed", "warning", "exploration", "ready_to_merge", "pending"];
const LITERAL_COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|\b(?:bg|text|border)-(?:white|black|slate|gray|zinc|neutral|red|orange|amber|yellow|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d+)?\b/;

test("STATUS_TONES covers the seven states, each with its own badge classes", () => {
  assert.deepEqual(Object.keys(STATUS_TONES).sort(), [...TONES].sort());
  const badges = TONES.map((tone) => STATUS_TONES[tone].badge);
  assert.equal(new Set(badges).size, TONES.length, "every tone should render distinguishably");
  for (const tone of TONES) {
    const style = STATUS_TONES[tone];
    assert.ok(style.label.length > 0);
    for (const classes of [style.badge, style.dot, style.fill]) assert.doesNotMatch(classes, LITERAL_COLOR, `${tone}: ${classes}`);
    assert.match(style.badge, /\bbg-[a-z-]+\b/);
    assert.match(style.badge, /\btext-[a-z-]+-(?:strong|foreground)\b/);
  }
});

test("the mapping follows the status hues: blue in progress, violet exploration, gray pending", () => {
  assert.match(STATUS_TONES.in_progress.badge, /bg-accent-soft text-accent-strong/);
  assert.match(STATUS_TONES.success.badge, /bg-success-soft text-success-strong/);
  assert.match(STATUS_TONES.failed.badge, /bg-danger-soft text-danger-strong/);
  assert.match(STATUS_TONES.warning.badge, /bg-warning-soft text-warning-strong/);
  assert.match(STATUS_TONES.exploration.badge, /bg-info-soft text-info-strong/);
  assert.match(STATUS_TONES.pending.badge, /bg-surface-alt text-muted-foreground/);
});

test("every mission status maps to a tone and its badge shows the status label", () => {
  for (const status of Object.keys(STATUS_LABELS) as MissionStatus[]) {
    const tone = MISSION_STATUS_TONE[status];
    assert.ok(TONES.includes(tone), `${status} has no tone`);
    const html = renderToStaticMarkup(<StatusBadge status={status} />);
    assert.ok(html.includes(`data-tone="${tone}"`));
    assert.ok(html.includes(STATUS_TONES[tone].badge));
    assert.ok(html.includes(`>${STATUS_LABELS[status]}</span>`), `${status} badge should carry its label`);
    assert.match(html, /rounded-full[^"]*px-2 py-px text-\[11px\] font-semibold/);
  }
  assert.equal(MISSION_STATUS_TONE.in_progress, "in_progress");
  assert.equal(MISSION_STATUS_TONE.blocked, "failed");
  assert.equal(MISSION_STATUS_TONE.review, "warning");
  assert.equal(MISSION_STATUS_TONE.ready_to_merge, "ready_to_merge");
  assert.equal(MISSION_STATUS_TONE.released, "success");
  assert.equal(MISSION_STATUS_TONE.inbox, "pending");
});

test("a tone badge without children falls back to the tone's label", () => {
  const html = renderToStaticMarkup(<StatusToneBadge tone="exploration" />);
  assert.match(html, />Exploration<\/span>$/);
  assert.match(html, /aria-hidden="true"/);
});

test("Tabs mark the selected tab with aria-selected and the accent tint", () => {
  const html = renderToStaticMarkup(
    <Tabs
      label="Work type"
      selected="missions"
      items={[
        { id: "all", label: "All", count: 8 },
        { id: "missions", label: "Missions", href: "/missions", count: 6 },
      ]}
    />,
  );
  assert.match(html, /role="tablist" aria-label="Work type"/);
  assert.match(html, /<button type="button" role="tab" aria-selected="false" class="[^"]*text-muted-foreground hover:bg-surface-alt/);
  assert.match(html, /<a role="tab" aria-selected="true" class="[^"]*bg-accent-soft text-accent-strong[^"]*" href="\/missions">/);
});

test("ProgressBar clamps its width and takes a tone's fill", () => {
  const html = renderToStaticMarkup(<ProgressBar label="Budget" value={150} tone="failed" />);
  assert.match(html, /role="progressbar" aria-label="Budget"/);
  assert.match(html, /bg-surface-alt/);
  assert.ok(html.includes(STATUS_TONES.failed.fill));
  assert.match(html, /width:100%/);
  assert.match(renderToStaticMarkup(<ProgressBar label="Done" value={38} />), /class="h-full rounded-full transition-\[width\] bg-accent" style="width:38%"/);
});

test("Card, Button, Tabs, Table and ProgressBar paint only theme tokens", () => {
  const rendered = [
    renderToStaticMarkup(<Card>x</Card>),
    ...(["primary", "secondary", "ghost", "danger", "success"] as const).flatMap((variant) => (["sm", "md", "lg"] as const).map((size) => buttonClass(variant, size))),
    renderToStaticMarkup(<Tabs label="t" selected="a" items={[{ id: "a", label: "A" }, { id: "b", label: "B" }]} />),
    renderToStaticMarkup(<Table><tbody><tr><td>x</td></tr></tbody></Table>),
    renderToStaticMarkup(<ProgressBar label="p" value={1} />),
  ];
  // The primary and success buttons keep white text on their fixed fills (theme.test.ts checks the contrast).
  for (const html of rendered) assert.doesNotMatch(html.replace(/\btext-white\b/g, ""), LITERAL_COLOR, html);
  const ui = readFileSync(path.join(process.cwd(), "src/components/control/ui.tsx"), "utf8");
  assert.doesNotMatch(ui, /#[0-9a-fA-F]{6}\b|rgba?\(|hsla?\(/);
});
