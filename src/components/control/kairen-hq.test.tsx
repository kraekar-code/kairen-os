import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkflowColumn, WorkflowItem as BoardItem } from "@/lib/control-plane/control-center";
import type { WorkflowItem as ActiveWorkItem } from "@/lib/control-plane/workflows";
import { poseJoints, SEATED_DROP } from "./hq/agents/poses";
import { AGENTS, DESKS, FLOOR_Y, homeSeat, HQ_ROLES, NAV_LINKS, pairingSeat, roomById, SEATS, standSeat, STAIRS } from "./hq/config";
import { KairenHq } from "./hq/kairen-hq";
import { buildGraph, findPath, routeWalker, STAIR_SPEED, stepWalker, WALK_SPEED, type Walker } from "./hq/navigation";
import { FALLBACK_PALETTE, mix, sceneColors, stateColor } from "./hq/palette";
import { hasRealData, hqItems, realCelebrations, realDirectives, realJournal, type HqActivity, type HqItem } from "./hq/real-data";
import { DEMO_DURATION, DemoEngine, seededRandom } from "./hq/simulation";
import { HqWorld, idleDirective, type AgentDirective } from "./hq/world";

function boardItem(overrides: Partial<BoardItem>): BoardItem {
  return { missionId: "m1", number: 12, title: "Add login", status: "in_progress", priority: "normal", projectName: "Kairen", projectSlug: "kairen", role: "developer", roleLabel: "Developer", working: false, updatedAt: "2026-10-16T08:00:00.000Z", ...overrides };
}

function column(...items: BoardItem[]): WorkflowColumn {
  return { id: "in_progress", label: "In progress", items };
}

function exploration(overrides: Partial<ActiveWorkItem>): ActiveWorkItem {
  return { key: "exploration:e1", type: "exploration", id: "e1", number: 4, title: "Pricing ideas", projectSlug: "kairen", projectName: "Kairen", status: "exploring", stage: "exploration", blocked: false, agent: "Explorer", nextStep: "", updatedAt: "2026-10-16T08:00:00.000Z", priority: "normal", href: "/projects/kairen/explore/4", ...overrides };
}

function item(overrides: Partial<HqItem>): HqItem {
  return { key: "mission:m1", kind: "mission", number: 12, title: "Add login", projectName: "Kairen", role: "developer", status: "working", href: "/projects/kairen/missions/12", ...overrides };
}

function activity(overrides: Partial<HqActivity>): HqActivity {
  return { id: "a1", at: "2026-10-16T08:00:00.000Z", actor: "merge", message: "Merged #12", tone: "success", projectName: "Kairen", ...overrides };
}

// ----- the building -------------------------------------------------------------

test("every agent has exactly one home seat, a desk for the desk roles, the Explorer's on the lounge sofa and the Business Coach's at the round table", () => {
  for (const role of HQ_ROLES) assert.equal(SEATS.filter((seat) => seat.group === "home" && seat.owner === role).length, 1, role);
  assert.equal(homeSeat("developer").room, "development");
  assert.equal(homeSeat("code_review").room, "qa");
  assert.equal(homeSeat("qa").room, "qa");
  assert.equal(homeSeat("coordinator").room, "strategy");
  assert.equal(homeSeat("product_owner").room, "product");
  assert.equal(homeSeat("product_design").room, "product");
  assert.equal(homeSeat("ciso").room, "security");
  assert.equal(homeSeat("dpo").room, "security");
  assert.equal(homeSeat("release_manager").room, "operations");
  assert.equal(homeSeat("explorer").kind, "sofa");
  assert.equal(homeSeat("explorer").room, "exploration");
  assert.equal(homeSeat("business_coach").room, "business");
  assert.equal(AGENTS.coordinator.name, "Ava");
});

test("the Meeting Room has six seats on N2; pairing spots stand by the Developer, Code Reviewer, Designer and Release Manager desks; breaks are on every floor", () => {
  const meeting = SEATS.filter((seat) => seat.room === "meeting" && seat.group === "meeting");
  assert.equal(meeting.length, 6);
  assert.ok(meeting.every((seat) => seat.floor === 2 && seat.chair));
  for (const role of ["developer", "code_review", "product_design", "release_manager"] as const) assert.ok(pairingSeat(role), role);
  const breaks = SEATS.filter((seat) => seat.group === "break" && seat.kind !== "desk");
  assert.deepEqual([...new Set(breaks.map((seat) => seat.floor))].sort(), [0, 1, 2]);
});

test("every seat lies inside its room on its floor", () => {
  for (const seat of SEATS) {
    const room = roomById(seat.room);
    assert.equal(seat.floor, room.floor, seat.id);
    assert.ok(seat.position[0] >= room.rect.x[0] && seat.position[0] <= room.rect.x[1] && seat.position[1] >= room.rect.z[0] && seat.position[1] <= room.rect.z[1], `${seat.id} is outside ${room.id}`);
  }
});

test("the graph links only existing nodes, two stairs join the floors, and every seat can be reached from every home", () => {
  const graph = buildGraph();
  assert.equal(NAV_LINKS.filter((link) => link.kind === "stair").length, STAIRS.length);
  for (const role of HQ_ROLES)
    for (const seat of SEATS) assert.ok(findPath(graph, homeSeat(role).id, seat.id).length > 0, `${seat.id} unreachable from ${role}`);
  assert.equal(new Set(DESKS.map((desk) => desk.id)).size, DESKS.length);
});

test("a path from the ground floor to N2 climbs both stairs in order", () => {
  const graph = buildGraph();
  const path = findPath(graph, homeSeat("ciso").id, homeSeat("coordinator").id);
  const floors = path.map((id) => graph.nodes.get(id)!.floor);
  assert.deepEqual([...new Set(floors)], [0, 1, 2]);
  assert.ok(path.indexOf("n0_stair_foot") < path.indexOf("n1_stair_top") && path.indexOf("n1_s2_foot") < path.indexOf("n2_s2_top"));
});

// ----- walking --------------------------------------------------------------------

test("a walker covers 1.3 m per second on the flat and 0.85 m per second on a stair, facing where it goes", () => {
  const graph = buildGraph(
    [
      { id: "a", floor: 0, position: [0, 0, 0] },
      { id: "b", floor: 0, position: [10, 0, 0] },
      { id: "c", floor: 1, position: [10, 3.4, -10] },
    ],
    [
      { from: "a", to: "b", kind: "walk" },
      { from: "b", to: "c", kind: "stair" },
    ],
  );
  const walker: Walker = { position: [0, 0, 0], yaw: 0, path: ["b", "c"], at: "a" };
  stepWalker(graph, walker, 1);
  assert.ok(Math.abs(walker.position[0] - WALK_SPEED) < 1e-9);
  assert.ok(Math.abs(walker.yaw - Math.PI / 2) < 1e-9, "faces +x");
  stepWalker(graph, walker, (10 - WALK_SPEED) / WALK_SPEED);
  assert.equal(walker.at, "b");
  stepWalker(graph, walker, 1);
  const climbed = Math.hypot(walker.position[1], walker.position[2]);
  assert.ok(Math.abs(climbed - STAIR_SPEED) < 1e-6);
});

test("rerouted mid-walk, a walker first finishes the link it is on, then takes the new shortest path", () => {
  const graph = buildGraph();
  const walker: Walker = { position: [0, 0, 7.4], yaw: 0, path: ["n0_lobby", "n0_center", "n0_e"], at: "n0_door" };
  stepWalker(graph, walker, 0.5);
  routeWalker(graph, walker, "n0_lounge");
  assert.deepEqual(walker.path, ["n0_lobby", "n0_center", "n0_w", "n0_lounge"]);
});

// ----- the world ---------------------------------------------------------------------

function directive(role: (typeof HQ_ROLES)[number], overrides: Partial<AgentDirective>): AgentDirective {
  return { ...idleDirective(role, "simulation"), known: true, ...overrides };
}

test("two agents sent to the same meeting seat get two different seats; the second walks while the first sits", () => {
  const world = new HqWorld();
  world.apply({ explorer: directive("explorer", { state: "collaborating", seat: "meet_1" }), product_owner: directive("product_owner", { state: "collaborating", seat: "meet_1" }) });
  const explorer = world.view("explorer", 0);
  const owner = world.view("product_owner", 0);
  assert.notEqual(explorer.seat.id, owner.seat.id);
  assert.equal(owner.seat.group, "meeting");
  assert.equal(explorer.state, "moving");
  for (let second = 0; second < 120; second += 1) world.step(1);
  assert.equal(world.view("explorer", 0).state, "collaborating");
  assert.equal(world.view("explorer", 0).pose, "meet");
  assert.deepEqual(world.view("explorer", 0).position, [SEATS.find((seat) => seat.id === explorer.seat.id)!.position[0], FLOOR_Y[2], SEATS.find((seat) => seat.id === explorer.seat.id)!.position[1]]);
});

test("a celebration shows as success for 2.4 s, then the agent is back to its state", () => {
  const world = new HqWorld();
  world.apply({ developer: directive("developer", { state: "working", seat: homeSeat("developer").id }) });
  world.celebrate("developer", 1000);
  assert.equal(world.view("developer", 2000).state, "success");
  assert.equal(world.view("developer", 2000).pose, "cheer");
  assert.equal(world.view("developer", 3500).state, "working");
  assert.equal(world.view("developer", 3500).pose, "type");
});

// ----- real mode --------------------------------------------------------------------

test("board missions and open explorations become HQ items: working, waiting or blocked, with their note and pull request", () => {
  const items = hqItems(
    [column(boardItem({ working: true }), boardItem({ missionId: "m2", number: 13, role: "qa", status: "blocked", note: "Tests fail" }), boardItem({ missionId: "m3", number: 14, role: "code_review", status: "review", pullRequest: { number: 7, url: "https://github.com/o/r/pull/7" } }))],
    [exploration({}), exploration({ key: "exploration:e2", status: "waiting_input" }), { ...exploration({ key: "mission:x" }), type: "mission" }],
  );
  assert.deepEqual(
    items.map((entry) => [entry.key, entry.role, entry.status]),
    [
      ["mission:m1", "developer", "working"],
      ["mission:m2", "qa", "blocked"],
      ["mission:m3", "code_review", "waiting"],
      ["exploration:e1", "explorer", "working"],
      ["exploration:e2", "explorer", "waiting"],
    ],
  );
  assert.equal(items[1].note, "Tests fail");
  assert.equal(items[2].pullRequest?.number, 7);
});

test("in Real mode an agent works at home on its mission, stands at home when blocked, sits idle when it waits, and is unknown with nothing", () => {
  const directives = realDirectives([item({}), item({ key: "mission:m2", number: 13, role: "qa", status: "blocked", note: "Tests fail on CI" }), item({ key: "mission:m3", number: 14, role: "product_owner", status: "waiting", note: "Your answer" })]);
  assert.equal(directives.developer.state, "working");
  assert.equal(directives.developer.seat, homeSeat("developer").id);
  assert.equal(directives.developer.work?.href, "/projects/kairen/missions/12");
  assert.equal(directives.qa.state, "blocked");
  assert.equal(directives.qa.seat, standSeat("qa").id);
  assert.equal(directives.qa.reason, "Tests fail on CI");
  assert.equal(directives.product_owner.state, "idle");
  assert.equal(directives.product_owner.known, true);
  assert.equal(directives.ciso.state, "idle");
  assert.equal(directives.ciso.known, false);
  assert.equal(directives.ciso.seat, homeSeat("ciso").id);
  assert.ok(HQ_ROLES.every((role) => directives[role].source === "real"));
});

test("a Code Reviewer reviewing a pull request pairs with the Developer at the review desk, unless the Developer is busy", () => {
  const review = item({ key: "mission:m3", role: "code_review", pullRequest: { number: 7, url: "https://github.com/o/r/pull/7" } });
  const paired = realDirectives([review]);
  assert.equal(paired.code_review.state, "collaborating");
  assert.deepEqual(paired.code_review.collaborators, ["developer"]);
  assert.equal(paired.developer.state, "collaborating");
  assert.equal(paired.developer.seat, pairingSeat("code_review")!.id);
  assert.match(paired.developer.activity, /PR #7/);
  const busy = realDirectives([review, item({ key: "mission:m9", number: 30 })]);
  assert.equal(busy.developer.seat, homeSeat("developer").id);
  assert.equal(busy.code_review.state, "working");
});

test("an exploring exploration puts the Explorer to work on its lounge sofa; Real mode gathers nobody else, having no participants to go by", () => {
  const directives = realDirectives(hqItems([], [exploration({})]));
  assert.equal(directives.explorer.state, "working");
  assert.equal(directives.explorer.seat, homeSeat("explorer").id);
  assert.ok(HQ_ROLES.every((role) => !SEATS.find((seat) => seat.id === directives[role].seat && seat.group === "meeting")));
});

test("a success in the feed after the last reading makes its agent celebrate, once; the journal keeps real lines unmarked, newest first", () => {
  const feed = [activity({}), activity({ id: "a2", at: "2026-10-16T09:00:00.000Z", actor: "release_manager" }), activity({ id: "a3", at: "2026-10-16T09:30:00.000Z", actor: "kairen", tone: "info", message: "Synced" })];
  assert.deepEqual(realCelebrations(feed, Date.parse("2026-10-16T08:30:00.000Z")), ["release_manager"]);
  const journal = realJournal(feed, (actor) => actor);
  assert.deepEqual(journal.map((entry) => entry.id), ["real:a3", "real:a2", "real:a1"]);
  assert.ok(journal.every((entry) => !entry.simulated));
  assert.equal(hasRealData([], []), false);
  assert.equal(hasRealData([], feed), true);
});

// ----- simulation -------------------------------------------------------------------

test("the demo marks everything as simulated and, within two minutes, holds an exploration meeting of the Explorer and two or three guests for 25 s", () => {
  const engine = new DemoEngine(seededRandom(7), 0);
  let meeting: { start: number; roles: string[] } | undefined;
  let meetingEnd: number | undefined;
  const lines = [];
  for (let now = 0; now <= 120_000; now += 500) {
    const tick = engine.tick(now);
    lines.push(...tick.journal);
    assert.ok(HQ_ROLES.every((role) => tick.directives[role].source === "simulation"));
    const inMeeting = HQ_ROLES.filter((role) => SEATS.find((seat) => seat.id === tick.directives[role].seat)?.room === "meeting");
    if (inMeeting.length && !meeting) meeting = { start: now, roles: inMeeting };
    if (meeting && !inMeeting.length && meetingEnd === undefined) meetingEnd = now;
  }
  assert.ok(lines.length > 5);
  assert.ok(lines.every((line) => line.simulated));
  assert.ok(meeting, "a meeting happened");
  assert.ok(meeting.roles.includes("explorer"));
  assert.ok(meeting.roles.length >= 3 && meeting.roles.length <= 4);
  if (meetingEnd !== undefined) assert.ok(Math.abs(meetingEnd - meeting.start - DEMO_DURATION.meeting) <= 500);
});

test("a demo blockage gives its reason and stands the agent at home", () => {
  const engine = new DemoEngine(seededRandom(3), 0);
  for (let now = 0; now <= 120_000; now += 500) {
    const blocked = HQ_ROLES.map((role) => engine.tick(now).directives[role]).find((entry) => entry.state === "blocked");
    if (!blocked) continue;
    assert.ok(blocked.reason);
    assert.equal(blocked.seat, standSeat(blocked.role).id);
    return;
  }
  assert.fail("no blockage in two minutes");
});

// ----- look and render ---------------------------------------------------------------

test("the scene takes its colours from the theme's tokens", () => {
  const colors = sceneColors({ ...FALLBACK_PALETTE, background: "#101010", success: "#00ff00", danger: "#ff0000" });
  assert.equal(colors.background, "#101010");
  assert.equal(colors.dark, true);
  assert.equal(stateColor(colors, "working"), "#00ff00");
  assert.equal(stateColor(colors, "blocked"), "#ff0000");
  assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
});

test("seated poses drop the hips onto the seat; the walk swings the legs in turn", () => {
  assert.equal(poseJoints("type", 0, 0).bodyY, SEATED_DROP);
  const step = poseJoints("walk", 0.1, 0);
  assert.ok(Math.sign(step.hipL) === -Math.sign(step.hipR) && step.hipL !== 0);
});

test("on the server Kairen HQ renders the register of the whole team without a canvas; Real mode is the default once data exists", () => {
  const html = renderToStaticMarkup(<KairenHq items={[item({})]} activity={[]} />);
  assert.equal(html.match(/data-agent=/g)?.length, HQ_ROLES.length);
  assert.match(html, /data-agent="developer" data-state="working"/);
  assert.match(html, /data-hq-mode="real"/);
  assert.doesNotMatch(html, /data-simulation-badge/);
  assert.doesNotMatch(html, /<canvas/);
});

test("without any real data Kairen HQ starts in Simulation mode, its badge on screen", () => {
  const html = renderToStaticMarkup(<KairenHq items={[]} activity={[]} />);
  assert.match(html, /data-hq-mode="simulation"/);
  assert.match(html, /Simulation · demo activity/);
});
