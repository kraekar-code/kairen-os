import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { makeProject } from "@/lib/control-plane/testing";
import type { AttentionItem } from "@/lib/control-plane/attention";
import { type ProjectChange } from "@/lib/control-plane/overview";
import { statusLine, type CommandRecommendation, type NextOutcome as NextOutcomeModel } from "@/lib/control-plane/command-center";
import { AttentionStrip, CHANGES_SHOWN, NextOutcome, OverviewStatusLine, ProjectHeader, SinceLastVisit } from "./project-overview";

/**
 * Mission #15: the project header carries the project's identity with its
 * navigation attached. Mission #207: the Overview below it is one column —
 * the status line, Needs your attention (only with items), Next outcome and
 * Since your last visit.
 */

function render(pathname: string, element: ReactElement): string {
  return renderToStaticMarkup(<PathnameContext.Provider value={pathname}>{element}</PathnameContext.Provider>);
}

const project = makeProject({
  name: "Kairen",
  slug: "kairen",
  description: "An AI engineering control center",
  currentVersion: "0.2.1",
  repository: { owner: "acme", name: "kairen", defaultBranch: "main" } as NonNullable<ReturnType<typeof makeProject>["repository"]>,
  environments: { production: "https://kairen.example.com" },
});

const usage = { calls: 84, inputTokens: 50_000_000, outputTokens: 3_800_000, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: 0, costUsd: 18.1 };

function header(): string {
  return render(
    "/projects/kairen",
    <ProjectHeader project={project} health="working" usage={usage} github={{ connected: true }} tabCounts={{ missions: 4 }} />,
  );
}

test("behind a production branch, the header links the QA environment next to production", () => {
  const gated = (preview?: string) =>
    render(
      "/projects/kairen",
      <ProjectHeader
        project={{ ...project, environments: { ...project.environments, preview }, settings: { ...project.settings, productionBranch: "production" } }}
        health="working"
        usage={usage}
        github={{ connected: true }}
        tabCounts={{}}
      />,
    );
  const html = gated("https://qa.example.com");
  assert.ok(html.includes(">Production<"), "production stays");
  assert.ok(/href="https:\/\/qa\.example\.com"[^>]*>QA</.test(html), "the QA link");
  assert.ok(!html.includes(">Preview<"), "not called a preview");
  assert.ok(gated(undefined).includes("No QA URL"), "a missing QA URL is said");
  const plain = render("/projects/kairen", <ProjectHeader project={{ ...project, environments: { ...project.environments, preview: "https://preview.example.com" } }} health="working" usage={usage} github={{ connected: true }} tabCounts={{}} />);
  assert.ok(plain.includes(">Preview<") && !plain.includes(">QA<"), "without a production branch it stays a preview");
});

test("the project header shows the uploaded logo instead of the default mark, and the mark without one (Mission #284)", () => {
  const logo = "https://abc123.public.blob.vercel-storage.com/missions/logo-x1.png";
  const withLogo = render("/projects/kairen", <ProjectHeader project={{ ...project, logoUrl: logo }} health="working" usage={usage} github={{ connected: true }} tabCounts={{}} />);
  assert.ok(withLogo.includes(`<img src="${logo}"`), "the logo");
  assert.ok(!withLogo.includes("from-accent to-accent-emphasis"), "not the default mark");
  const plain = header();
  assert.ok(!plain.includes("<img"), "no image without a logo");
  assert.ok(plain.includes("from-accent to-accent-emphasis"), "the default mark");
});

test("the project header shows the project's identity, repository, spend and environment", () => {
  const html = header();
  assert.ok(html.includes(">Kairen</h1>"), "the name");
  assert.ok(!html.includes("Needs you"), "no pill without attention items");
  assert.ok(html.includes("An AI engineering control center"), "the description");
  assert.ok(html.includes('href="https://github.com/acme/kairen"'), "the repository");
  assert.ok(html.includes(">main<"), "the branch");
  assert.ok(html.includes("v0.2.1"), "the version");
  assert.ok(html.includes("$18.10"), "the spend");
  assert.ok(!/tokens/.test(html), "no tokens figure");
  assert.match(html, /<a [^>]*href="\/projects\/kairen\/missions#new-mission"[^>]*>\s*\+ New mission/, "the primary New mission button");
  assert.match(html, /<a [^>]*href="\/projects\/kairen\/explore"[^>]*>\s*Exploration/, "the Exploration button");
  const attention = render("/projects/kairen", <ProjectHeader project={project} health="attention" usage={usage} github={{ connected: true }} tabCounts={{}} />);
  assert.ok(attention.includes(">Needs you<"), "the pill when items need the human");
  assert.ok(html.includes(">Production<"), "the production environment");
  assert.ok(!html.includes("Sync with GitHub"), "no sync button: it lives in Knowledge & settings");
  assert.ok(!/Archive|Unarchive/.test(html.replace(/Archived/g, "")), "no archive button: it lives in Knowledge & settings");
});

test("the Needs you pill shows on the project's list and dashboard tabs, not on a mission or exploration page (Mission #428)", () => {
  const at = (pathname: string) => render(pathname, <ProjectHeader project={project} health="attention" usage={usage} github={{ connected: true }} tabCounts={{}} />);
  for (const tab of ["", "/missions", "/explore", "/releases", "/backlog"]) assert.ok(at(`/projects/kairen${tab}`).includes(">Needs you<"), `pill on ${tab || "overview"}`);
  for (const detail of ["/projects/kairen/missions/12", "/projects/kairen/explore/3"]) {
    const html = at(detail);
    assert.ok(!html.includes("Needs you"), `no pill on ${detail}`);
    assert.ok(html.includes(">Kairen</h1>") && html.includes("Spent") && html.includes("+ New mission") && html.includes("Exploration") && html.includes('<nav aria-label="Project"'), "the rest of the header stays");
  }
});

test("the project navigation is inside the header, without an Agents tab", () => {
  const html = header();
  const nav = html.slice(html.indexOf('<nav aria-label="Project"'));
  assert.ok(html.indexOf('<nav aria-label="Project"') > html.indexOf("<header"), "the navigation sits in the header");
  assert.ok(nav.indexOf("</nav>") < nav.indexOf("</header>"), "and closes before it");
  const labels = [...nav.slice(0, nav.indexOf("</nav>")).matchAll(/<a [^>]*>([^<]+)/g)].map((match) => match[1]);
  assert.deepEqual(labels, ["Overview", "Missions", "Explore", "Backlog", "Merge queue", "Releases", "Flags", "Customers", "Coach", "Knowledge &amp; settings"]);
  assert.match(nav, /<a aria-current="page"[^>]*href="\/projects\/kairen">Overview</, "Overview is the current tab");
});

const NOW = Date.parse("2026-09-27T12:00:00.000Z");

function attentionItem(number: number, overrides: Partial<AttentionItem> = {}): AttentionItem {
  return {
    key: `decision:${number}`,
    category: "product_decision",
    title: `Split Mission #${number} into 2 missions?`,
    explanation: "This request bundles two independently mergeable deliverables.",
    at: new Date(NOW - 5 * 60_000).toISOString(),
    mission: { id: `mission-${number}`, number, title: `Mission ${number}` },
    href: `/projects/kairen/missions/${number}`,
    decision: { id: `decision-${number}`, options: [] },
    ...overrides,
  };
}

test("Needs your attention renders nothing without attention items, even with recommendations or a design-system notice", () => {
  assert.equal(renderToStaticMarkup(<AttentionStrip items={[]} recommendations={[]} slug="kairen" now={NOW} attentionActions={() => <button type="button">Act</button>} />), "");
  const recs: CommandRecommendation[] = [{ key: "tokens", rule: "investigate_tokens", title: "Investigate token usage", reason: "Tokens per mission are +40%.", impact: 60 }];
  const notice = { title: "Design system may be out of date", pullRequests: [{ number: 41, title: "Restyle" }] };
  assert.equal(renderToStaticMarkup(<AttentionStrip items={[]} recommendations={recs} designSystem={notice} slug="kairen" now={NOW} designSystemAction={async () => undefined} />), "");
});

test("a suspension's attention row shows its self-healing state: the repair mission, the revert PR, or 'Waiting for you', with its counts", () => {
  const suspension = (selfHealing: AttentionItem["selfHealing"]) => attentionItem(7, { category: "approval", title: "Automatic merges are paused", decision: { id: "decision-7", kind: "autopilot_suspended", options: [] }, selfHealing });
  const repair = renderToStaticMarkup(<AttentionStrip items={[suspension({ state: "repair", repairMissionNumber: 12, repairMissionCount: 1, revertPrCount: 0 })]} slug="kairen" now={NOW} />);
  assert.match(repair, /data-state="repair"/);
  assert.ok(repair.includes('href="/projects/kairen/missions/12"'), "the repair mission opens");
  assert.match(repair, /Mission #(<!-- -->)?12</, "the repair mission's number");
  assert.match(repair, /Repair missions 1\/1 · Revert PRs 0\/1/);
  const revert = renderToStaticMarkup(<AttentionStrip items={[suspension({ state: "revert", revertPrNumber: 40, revertUrl: "https://github.com/acme/snapnotes/pull/40", repairMissionCount: 1, revertPrCount: 1 })]} slug="kairen" now={NOW} />);
  assert.ok(revert.includes('href="https://github.com/acme/snapnotes/pull/40"'), "the revert PR opens");
  assert.match(revert, /PR #(<!-- -->)?40</, "the revert PR's number");
  assert.match(revert, /Repair missions 1\/1 · Revert PRs 1\/1/);
  const waiting = renderToStaticMarkup(<AttentionStrip items={[suspension({ state: "waiting", repairMissionCount: 0, revertPrCount: 0, stopped: "the cost limit of $2.00 was exceeded ($2.50 spent)" })]} slug="kairen" now={NOW} />);
  assert.ok(waiting.includes("Waiting for you"));
  assert.ok(waiting.includes("the cost limit of $2.00 was exceeded"));
  assert.ok(!renderToStaticMarkup(<AttentionStrip items={[attentionItem(5)]} slug="kairen" now={NOW} />).includes('data-testid="self-healing"'), "other items show no self-healing state");
});

test("Needs your attention shows one item with its category, 'Mission #N · age', title, truncated explanation and actions", () => {
  const html = renderToStaticMarkup(<AttentionStrip items={[attentionItem(5)]} slug="kairen" now={NOW} attentionActions={(item) => <button type="button">Yes — {item.key}</button>} />);
  assert.equal((html.match(/<li/g) ?? []).length, 1);
  assert.ok(html.includes('id="attention"'), "the anchor stays");
  assert.match(html, /Needs your attention<span[^>]*>1</, "the count");
  assert.ok(html.includes("Product decision"), "the category");
  assert.ok(html.includes("Mission #5 · 5 min ago"), "the mission and its age");
  assert.ok(html.includes("Split Mission #5 into 2 missions?"), "the question");
  assert.match(html, /<p class="[^"]*truncate[^"]*"[^>]*>This request bundles two independently mergeable deliverables\./, "the truncated explanation");
  assert.ok(html.includes("Yes — decision:5"), "the direct actions");
  assert.ok(html.includes('href="/projects/kairen/missions/5"'), "the mission opens for full context");
});

test("Mission #224: a row with many action buttons keeps its title column wide, and the buttons wrap instead of covering the title", () => {
  const html = renderToStaticMarkup(
    <AttentionStrip
      items={[attentionItem(202, { title: "Mission #202: round 2 changed nothing and review found the same problems again" })]}
      slug="kairen"
      now={NOW}
      attentionActions={() => (
        <div className="flex flex-wrap gap-2">
          <button type="button">Give the developer another round</button>
          <button type="button">Accept it as it is and send it to the merge queue</button>
          <button type="button">Cancel the mission</button>
          <button type="button">Update the base branch and retry</button>
        </div>
      )}
    />,
  );
  const grid = html.match(/<li data-attention="decision:202"[^>]*><div class="([^"]+)"/)?.[1] ?? "";
  assert.ok(grid.split(" ").includes("md:grid-cols-[9.5rem_minmax(14rem,1fr)_auto]"), `the title column has a 14rem floor: ${grid}`);
  assert.ok(!grid.includes("minmax(0,1fr)"), "never a title column that can shrink to nothing");
  assert.match(html, /<div class="min-w-0 \[&amp;_form\]:mt-0"><div class="flex flex-wrap gap-2">/, "the actions sit in a shrinkable cell and wrap");
});

test("Needs your attention lists each attention item exactly once with its actions, then the uncovered Kairen recommends rows, then the design-system notice", () => {
  const items = [attentionItem(5), attentionItem(6, { key: "blocked:6", category: "blocked_mission", title: "Mission 6 is blocked", decision: undefined }), attentionItem(8, { key: "free", category: "clarification", title: "A question", mission: undefined, decision: undefined })];
  const recs: CommandRecommendation[] = [
    { key: "halted:mission-6", rule: "prioritise_halted", title: "Prioritise #6", reason: "It is halted.", impact: 50, mission: { id: "mission-6", number: 6, title: "Mission 6" } },
    { key: "tokens", rule: "investigate_tokens", title: "Investigate token usage", reason: "Tokens per mission are +40% on the week before.", impact: 60 },
    { key: "halted:mission-9", rule: "prioritise_halted", title: "Prioritise #9", reason: "It holds up #10.", impact: 40, mission: { id: "mission-9", number: 9, title: "Mission 9" } },
  ];
  const actioned: string[] = [];
  const html = renderToStaticMarkup(
    <AttentionStrip
      items={items}
      recommendations={recs}
      designSystem={{ title: "Design system may be out of date", pullRequests: [{ number: 41, title: "Restyle" }] }}
      slug="kairen"
      now={NOW}
      attentionActions={(item) => {
        actioned.push(item.key);
        return <button type="button">Answer {item.key}</button>;
      }}
      designSystemAction={async () => undefined}
    />,
  );
  // The attention items: every one of attentionItems()'s output, in its order, once, each with its own actions.
  assert.deepEqual([...html.matchAll(/data-attention="([^"]+)" data-source="attention"/g)].map((match) => match[1]), items.map((item) => item.key));
  assert.deepEqual(actioned, items.map((item) => item.key), "the actions are asked once per item");
  for (const item of items) assert.equal(html.split(`Answer ${item.key}`).length - 1, 1, `${item.key}'s actions once`);
  // The recommendations stay visible, under their own heading, except the one an item already covers.
  assert.match(html, /<h3 id="attention-recommends-title"[^>]*>Kairen recommends</);
  assert.deepEqual([...html.matchAll(/data-attention="([^"]+)" data-source="recommendation"/g)].map((match) => match[1]), ["recommendation:tokens", "recommendation:halted:mission-9"]);
  assert.ok(html.includes("Investigate token usage") && html.includes('href="/costs?project=kairen"'));
  assert.ok(html.includes("Prioritise #9") && html.includes("It holds up #10.") && html.includes('href="/projects/kairen/missions/9"'));
  assert.ok(!html.includes("Prioritise #6"), "a recommendation already covered by an item is not repeated");
  // The notice last, with its action.
  assert.ok(html.indexOf('data-attention="design-system"') > html.indexOf("Prioritise #9"));
  assert.ok(html.includes("Design system may be out of date") && html.includes("Create update mission"), "the notice with its action");
  assert.equal((html.match(/<li/g) ?? []).length, 6, "three items, two recommendations and the notice");
  assert.match(html, /Needs your attention<span[^>]*>3</, "the count is the attention items'");
  // The added rows come after every attention item, so none of them is pushed down or hidden.
  const lastItem = html.indexOf('data-attention="free"');
  for (const added of ['data-source="recommendation"', 'data-source="design_system"']) assert.ok(html.indexOf(added) > lastItem, `${added} after the items`);
});

test("Needs your attention shows a documentation update's summary and a diff of the proposed brief and knowledge", () => {
  const item = attentionItem(5, {
    key: "decision:rel1:knowledge_update",
    title: "Update the project brief and knowledge with what v1.2.0 delivered?",
    mission: undefined,
    documentationUpdate: {
      summary: "The notes can now be exported as PDF.",
      brief: { before: "# Snapnotes\nNotes.", after: "# Snapnotes\nNotes, exported as PDF." },
      knowledge: { before: "- Use server actions.", after: "- Use server actions.\n- Notes export as PDF." },
    },
  });
  const html = renderToStaticMarkup(<AttentionStrip items={[item]} slug="kairen" now={NOW} />);
  assert.ok(html.includes("Review the proposed brief and knowledge"));
  assert.ok(html.includes("The notes can now be exported as PDF."), "the summary");
  assert.match(html, /aria-label="Brief changes"/);
  assert.match(html, /aria-label="Knowledge changes"/);
  assert.match(html, /data-diff="same"[^>]*>  - Use server actions\.</, "the kept line");
  assert.match(html, /data-diff="removed"[^>]*>- Notes\.</, "the removed line");
  assert.match(html, /data-diff="added"[^>]*>\+ Notes, exported as PDF\.</, "the added line");
  assert.match(html, /data-diff="added"[^>]*>\+ - Notes export as PDF\.</);
  // Other items show no diff.
  assert.ok(!renderToStaticMarkup(<AttentionStrip items={[attentionItem(6)]} slug="kairen" now={NOW} />).includes("data-diff"));
});

// ----- Mission #207: the status line, Next outcome, a compact Since your last visit, the page order -

test("the status line reads 'Nothing needs you' without items, and shows each segment with a working dot for the agents", () => {
  const quiet = renderToStaticMarkup(<OverviewStatusLine segments={statusLine({ activeAgents: 0 }, 0)} />);
  assert.ok(quiet.includes("Nothing needs you"));
  assert.ok(!quiet.includes("animate-pulse-dot"), "no working dot while no agent works");
  const progress = { releaseId: "r1", version: "1.0.0", total: 8, done: 6, remaining: 2, percent: 75 };
  const busy = renderToStaticMarkup(<OverviewStatusLine segments={statusLine({ progress, activeAgents: 2, weekCostUsd: 38.4 }, 2)} />);
  const texts = ["2 items need you", "1.0.0 is 75% complete", "2 agents working", "$38.40 spent this week"];
  const at = texts.map((text) => busy.indexOf(text));
  assert.ok(at.every((index, i) => index >= 0 && (i === 0 || index > at[i - 1])), "in order");
  assert.match(busy, /data-segment="agents"[\s\S]*animate-pulse-dot[\s\S]*2 agents working/, "the WorkingDot before the agents");
});

const outcomeModel: NextOutcomeModel = {
  version: "1.0.0",
  total: 8,
  done: 6,
  remaining: 2,
  percent: 75,
  merged: 6,
  active: 2,
  notStarted: 0,
  blocked: 0,
  status: "on_track",
  statusLabel: "On track",
  reason: "All 2 remaining missions are moving.",
  steps: [
    { mission: { id: "m177", number: 177, title: "Overview: attention strip" }, stage: "In development", role: "Developer", state: "active" },
    { mission: { id: "m174", number: 174, title: "Backlog refresh" }, stage: "In review", role: "Code Review", state: "active" },
  ],
};

test("Next outcome shows the version, the counts, a segmented bar with its label, the status pill with its reason and the Remaining column", () => {
  const html = renderToStaticMarkup(<NextOutcome outcome={outcomeModel} slug="kairen" />);
  assert.ok(html.includes("Next outcome") && html.includes(">1.0.0<"));
  assert.ok(html.includes("6 of 8 missions done · 2 remaining"));
  assert.match(html, /role="img" aria-label="6 merged, 2 active"/, "the bar's label");
  assert.equal(html.split("data-segment=").length - 1, 2, "one segment per non-empty group");
  assert.match(html, /data-testid="outcome-status"[^>]*><span[^>]*aria-hidden="true"><\/span>On track<\/span><span>All 2 remaining missions are moving\.</, "the pill, its tone dot and its reason");
  assert.match(html, /data-testid="outcome-status" data-tone="success"/, "On track uses the shared success tone");
  assert.ok(html.includes("Remaining") && html.includes("#177 Overview: attention strip") && html.includes("In development · Developer") && html.includes("In review · Code Review"));
  assert.ok(html.includes('href="/projects/kairen/releases"'), "View releases");
  assert.ok(!html.includes('data-testid="major-release"'), "no major-release line without pending flags");
});

test("Next outcome is a shared Card whose KPIs are Stat tiles: release, progress and blocked count (Mission #354)", () => {
  const html = renderToStaticMarkup(<NextOutcome outcome={outcomeModel} slug="kairen" />);
  assert.match(html, /^<section aria-labelledby="outcome-title" class="card-premium [^"]*shadow-card/);
  assert.match(html, /<h2 id="outcome-title"[^>]*>.*Next outcome<\/h2>/);
  const kpis = html.match(/data-testid="outcome-kpis"[\s\S]*?role="img"/)?.[0] ?? "";
  for (const [label, value] of [["Release", "1.0.0"], ["Progress", "75%"], ["Blocked", "0"]]) assert.match(kpis, new RegExp(`>${label}</p><p class="[^"]*tabular-nums[^"]*">${value}</p>`), label);
  assert.ok(kpis.includes("2 active · 0 not started") && kpis.includes("Nothing blocked"));
});

test("Next outcome shows the major-release line with the flag, its mission and the override hint when breaking flags are pending", () => {
  const flags = [{ flagName: "new-export", missionNumber: 7, missionTitle: "Mission 7", href: "/projects/kairen/missions/7", override: "FEATURE_FLAG_NEW_EXPORT=on" }];
  const html = renderToStaticMarkup(<NextOutcome outcome={outcomeModel} flags={flags} slug="kairen" />);
  assert.ok(html.includes('data-testid="major-release"') && html.includes("1.0.0 ships as a major release"));
  assert.ok(html.includes(">new-export<"));
  assert.match(html, /href="\/projects\/kairen\/missions\/7"[^>]*>Mission #7</);
  assert.ok(html.includes("FEATURE_FLAG_NEW_EXPORT=on"));
});

test("Next outcome is one neutral line when no release is planned", () => {
  const html = renderToStaticMarkup(<NextOutcome slug="kairen" />);
  assert.ok(html.includes("No release is being prepared."));
  assert.ok(!html.includes('role="img"') && !html.includes("outcome-status") && !html.includes("Remaining"));
});

test("Since your last visit shows at most five lines with typed markers, a change count and the Activity link", () => {
  const kinds = ["urgent_decision", "mission_merged", "qa_passed", "exploration_drafted", "release_progress", "qa_failed", "pr_ready"] as const;
  const changes: ProjectChange[] = kinds.map((kind, index) => ({ kind, label: `Change ${index}`, href: `/projects/kairen/missions/${100 + index}`, at: new Date(NOW - (index + 1) * 3_600_000).toISOString() }));
  const html = renderToStaticMarkup(<SinceLastVisit changes={changes} now={NOW} />);
  assert.ok(html.includes("Since your last visit") && html.includes("7 changes"), "the count of every change");
  assert.equal((html.match(/<li /g) ?? []).length, CHANGES_SHOWN, "at most five lines");
  assert.equal(CHANGES_SHOWN, 5);
  assert.deepEqual([...html.matchAll(/data-kind="([^"]+)"/g)].map((match) => match[1]), kinds.slice(0, 5), "each line typed");
  assert.match(html, /data-kind="urgent_decision"[^>]*><span class="[^"]*bg-warning-soft[^"]*"[^>]*>!</, "a typed marker");
  assert.ok(html.includes('href="/projects/kairen/missions/100"') && html.includes("1 h ago"));
  assert.match(html, /href="\/activity"[^>]*>View all activity/);
  const empty = renderToStaticMarkup(<SinceLastVisit changes={[]} now={NOW} />);
  assert.ok(empty.includes("Nothing has changed since your last visit"));
  assert.ok(empty.includes('href="/activity"'), "the Activity link stays");
});

test("the Overview renders the status line, the attention strip, Next outcome, then Since your last visit, and none of the removed widgets", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/page.tsx"), "utf8");
  const order = ["<OverviewStatusLine", "<AttentionStrip", "<NextOutcome", "<SinceLastVisit"].map((tag) => page.indexOf(tag));
  assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])), "in this order");
  for (const removed of ["KpiRow", "Shortcuts", "ProjectSignals", "RecentDecisions", "ProjectBriefing", "WaitingOnYou ", "<WaitingOnYou", "NeedsAttention", "PathToNextOutcome", "AITeamNowSection", "KairenRecommends", "<DesignSystemNotice", "<PendingFlags", "MissionComposer"]) assert.ok(!page.includes(removed), `${removed} is gone from the Overview`);
  assert.match(page, /\n  const \[changes, backlog\] = await Promise\.all\(\[loadChangesSinceLastVisit\(user\.id, slug\), /, "loading the changes records the visit on every load, at the top level of the page");
  assert.ok(page.indexOf("loadChangesSinceLastVisit(") < page.indexOf("return ("), "the visit is recorded before anything renders");
  assert.ok(page.includes("<SinceLastVisit changes={changes}"), "the section renders unconditionally; its cap lives in the component");
  assert.match(page, /const attention = attentionItems\(/);
  assert.ok(page.includes("items={attention}"), "the strip renders attentionItems()'s output as is");
  assert.ok(page.includes("statusLine(brief, attention.length)"), "the status line counts attentionItems()'s output");
  assert.ok(!page.includes("waitingOnYou("), "nothing on the page derives from waitingOnYou");
  assert.ok(page.includes("recommendations={recommended}"), "the Product Owner recommendations stay on the Overview");
  assert.ok(!/#[0-9a-f]{6}\b/i.test(page), "no hardcoded color");
});

// ----- Mission #17: Missions in flight and the Delivery cost journey -----------------------------

// ----- Mission #39: open explorations on the Overview and the Explore tab's badge ------------------

test("the Explore tab shows the open explorations' count beside the Missions one, and nothing at zero", () => {
  const tabs = (counts: Partial<Record<string, number>>) => render("/projects/kairen", <ProjectHeader project={project} health="working" usage={usage} github={{ connected: true }} tabCounts={counts} />);
  const withOpen = tabs({ missions: 4, explore: 2 });
  assert.match(withOpen, /href="\/projects\/kairen\/explore"[^>]*>Explore<span[^>]*>2<\/span>/, "the Explore badge");
  assert.match(withOpen, /href="\/projects\/kairen\/missions"[^>]*>Missions<span[^>]*>4<\/span>/, "the Missions badge is unchanged");
  assert.match(tabs({ missions: 4, explore: 0 }), /href="\/projects\/kairen\/explore"[^>]*>Explore<\/a>/, "no badge without open explorations");
});

test("the Overview keeps the older removed widgets out", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/page.tsx"), "utf8");
  assert.ok(!page.includes("UsageOverview") && !page.includes('title="Cost"'), "the old Cost widget is gone");
  for (const removed of ["MissionsInFlight", "OpenExplorations", "DeliveryCostJourney", "MergePlanList", "Merge queue", "defaultBranch", "AgentWorkList", "Agents at work"]) assert.ok(!page.includes(removed), `${removed} is gone from the Overview`);
});

test("with modern-light-tech off, Next outcome and Since your last visit keep the look they had before (Mission #354)", () => {
  const html = renderToStaticMarkup(<NextOutcome outcome={outcomeModel} slug="kairen" modern={false} />);
  assert.match(html, /^<section aria-labelledby="outcome-title" class="rounded-2xl border border-surface-border bg-surface">/);
  assert.ok(!html.includes("card-premium") && !html.includes('data-testid="outcome-kpis"') && !html.includes("data-tone="));
  assert.ok(html.includes("1.0.0") && html.includes("6 of 8 missions done · 2 remaining") && html.includes('href="/projects/kairen/releases"'));
  assert.match(html, /data-testid="outcome-status" class="[^"]*bg-success-soft text-success-strong[^"]*">On track<\/span>/);
  assert.match(renderToStaticMarkup(<NextOutcome slug="kairen" modern={false} />), /^<section aria-labelledby="outcome-title" class="rounded-2xl [^"]*px-5 py-4">/);
  assert.match(renderToStaticMarkup(<SinceLastVisit changes={[]} now={0} modern={false} />), /^<section aria-labelledby="since-visit-title" class="rounded-2xl border border-surface-border bg-surface flex flex-col px-5 py-4">/);
});
