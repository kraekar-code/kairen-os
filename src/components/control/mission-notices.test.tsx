import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MissionNotice } from "@/lib/control-plane/mission-notices";
import { at } from "@/lib/control-plane/testing";
import { MissionNotices } from "./mission-notices";

const now = Date.parse(at(15));

const correction: MissionNotice = {
  id: "correction",
  tone: "warning",
  title: "Sent back to Claude Code — correction round 1 of 2",
  body: "QA found 1 blocking problem on PR #187.",
  at: at(10),
  asked: { label: "What it has to fix", items: ["Give every attention item an explanation."], open: true },
};

test("a banner shows its title, how long ago, why and what the developer has to fix", () => {
  const html = renderToStaticMarkup(<MissionNotices notices={[correction]} now={now} />);
  assert.match(html, /data-notice="correction"/);
  assert.match(html, /text-warning-strong">Sent back to Claude Code — correction round 1 of 2<span[^>]*>· 5 min ago<\/span>/);
  assert.ok(html.includes("QA found 1 blocking problem on PR #187."));
  assert.ok(html.includes("What it has to fix"));
  assert.ok(html.includes("<li class=\"whitespace-pre-wrap break-words\">Give every attention item an explanation.</li>"));
  assert.ok(!html.includes("<details"), "the list is shown, not folded");
});

test("a folded list, a link and a button sit in the banner they belong to", () => {
  const revalidating: MissionNotice = { ...correction, id: "revalidating", tone: "info", title: "Round 1 pushed to PR #187", asked: { ...correction.asked!, label: "What round 1 asked for", open: false } };
  const merge: MissionNotice = { id: "merge", tone: "success", title: "Ready to merge — waiting for your approval", link: { label: "Open the merge queue", href: "/projects/kairen/merge-queue" } };
  const html = renderToStaticMarkup(<MissionNotices notices={[revalidating, merge]} now={now} actions={{ merge: <button type="button">Merge</button> }} />);
  assert.match(html, /<details class="mt-2"><summary[^>]*>What round 1 asked for<\/summary>/);
  const mergeBanner = html.slice(html.indexOf('data-notice="merge"'));
  assert.ok(html.indexOf("<button") > html.indexOf('data-notice="merge"'), "the button is in the merge banner");
  assert.ok(mergeBanner.includes('href="/projects/kairen/merge-queue"'));
  assert.ok(mergeBanner.includes("Open the merge queue →"));
  assert.equal(renderToStaticMarkup(<MissionNotices notices={[]} now={now} />), "");
});
