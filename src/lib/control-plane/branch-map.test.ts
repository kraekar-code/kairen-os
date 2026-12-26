import assert from "node:assert/strict";
import test from "node:test";
import { branchesAt, branchEventText, branchMapData, compressedScale } from "./branch-map";
import type { BranchEvent } from "./domain/types";
import { at, makeMission, makeProject } from "./testing";

const project = makeProject();
const event = (id: string, branch: string, kind: BranchEvent["kind"], minute: number, extra: Partial<BranchEvent> = {}): BranchEvent => ({ id, projectId: project.id, branch, kind, at: at(minute), ...extra });

test("branchMapData keeps webhook events and fills in what missions know and the webhook did not report", () => {
  const merged = makeMission(1, { status: "merged", branch: "mission/1-login", history: [{ from: "ready", to: "in_progress", at: at(10), reason: "" }, { from: "review", to: "merged", at: at(50), reason: "" }] });
  const blocked = makeMission(2, { status: "blocked", branch: "mission/2-billing", blocker: { kind: "decision", message: "Keep the annual toggle?", since: at(70), resumeStatus: "in_progress" } as never });
  const data = branchMapData({
    projects: [project],
    missions: [merged, blocked],
    events: [event("d1:0", "mission/1-login", "commit", 20, { sha: "a" }), event("d2:0", "fix/typo", "created", 30)],
    now: at(100),
  });

  assert.deepEqual(
    data.events.map((e) => [e.branch, e.kind, e.at]),
    [
      ["mission/2-billing", "created", blocked.createdAt],
      ["mission/1-login", "commit", at(20)],
      ["fix/typo", "created", at(30)],
      ["mission/1-login", "merged", at(50)],
      ["mission/2-billing", "waiting", at(70)],
    ].sort((a, b) => a[2].localeCompare(b[2])),
  );
  assert.deepEqual(data.branches.find((b) => b.name === "mission/1-login")?.mission, { number: 1, title: "Mission 1" });
  assert.equal(data.branches.find((b) => b.name === "fix/typo")?.mission, undefined);
  assert.deepEqual(data.projects, [{ id: "project-1", name: "Snapnotes", slug: "snapnotes" }]);
});

test("branchesAt gives each branch's state at a moment, ignoring later events", () => {
  const data = branchMapData({
    projects: [project],
    missions: [],
    events: [
      event("1", "a", "created", 0),
      event("2", "a", "commit", 5),
      event("3", "a", "conflict", 10),
      event("4", "a", "commit", 15),
      event("5", "a", "merged", 20),
      event("6", "a", "deleted", 21),
      event("7", "b", "created", 30),
    ],
    now: at(40),
  });
  const state = (minute: number) => branchesAt(data, at(minute)).map((b) => [b.branch.name, b.state, b.open, b.commits.length]);
  assert.deepEqual(state(12), [["a", "conflict", true, 1]]);
  assert.deepEqual(state(16), [["a", "running", true, 2]]);
  assert.deepEqual(state(40), [["a", "merged", false, 2], ["b", "running", true, 0]]);
  assert.equal(branchesAt(data, at(40))[0].endedAt, at(20));
});

test("compressedScale squeezes idle stretches to a fixed width and maps back", () => {
  const hour = 3_600_000;
  const scale = compressedScale([hour, 10 * hour], { start: 0, end: 11 * hour, left: 100, pxPerHour: 60, idleMs: 2 * hour, idlePx: 40 });
  assert.deepEqual(scale.segments.map((s) => s.idle), [false, true, false]);
  assert.equal(scale.width, 100 + 60 + 40 + 60);
  assert.equal(scale.x(hour), 160);
  assert.equal(scale.x(10 * hour), 200);
  assert.equal(scale.time(230), 10.5 * hour);
});

test("branchEventText names what happened", () => {
  assert.equal(branchEventText({ id: "x", projectId: "p", branch: "a", kind: "merged", at: at(0), pullRequest: { number: 7, url: "u" } }), "PR #7 merged");
  assert.equal(branchEventText({ id: "x", projectId: "p", branch: "a", kind: "commit", at: at(0), message: "Fix" }), "Commit: Fix");
});

test("lines read from GitHub for an older merge attach to that merge and show as no event of their own", () => {
  const data = branchMapData({
    projects: [project],
    missions: [],
    events: [event("1", "fix/a", "created", 0), event("2", "fix/a", "merged", 10, { pullRequest: { number: 3, url: "u" } }), event("lines:3", "fix/a", "lines", 10, { lines: { additions: 40, deletions: 5 } })],
    now: at(20),
  });
  assert.deepEqual(data.events.map((item) => item.kind), ["created", "merged"]);
  assert.deepEqual(data.events[1].lines, { additions: 40, deletions: 5 });
});

test("released releases in the window show with their missions; planned and older ones do not", () => {
  const mission = makeMission(7, { projectId: project.id, title: "Login" });
  const release = (id: string, status: "released" | "planned", releasedAt?: string) => ({ id, projectId: project.id, version: id, status, missionIds: [mission.id], createdAt: at(0), revision: 1, ...(releasedAt ? { releasedAt } : {}) });
  const data = branchMapData({ projects: [project], missions: [mission], events: [event("1", "fix/a", "created", 5)], releases: [release("1.0.0", "released", at(10)), release("0.9.0", "released", at(-100)), release("1.1.0", "planned")], now: at(20), since: at(0) });
  assert.deepEqual(data.releases?.map((item) => [item.version, item.missions]), [["1.0.0", [{ number: 7, title: "Login" }]]]);
});

test("branchMapData orders projects by lines changed in the recent window, idle ones last", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => makeProject({ id: `p-${id}`, name: id, slug: id }));
  const merged = (id: string, p: typeof a, minute: number, additions: number, deletions: number): BranchEvent => ({ id, projectId: p.id, branch: id, kind: "merged", at: at(minute), lines: { additions, deletions } });
  const data = branchMapData({
    projects: [a, b, c, d],
    missions: [],
    events: [merged("1", b, 590, 10, 5), merged("2", c, 595, 100, 50), merged("3", b, 596, 20, 0), merged("4", a, 10, 9999, 0)],
    now: at(600),
  });
  assert.deepEqual(data.projects.map((p) => p.slug), ["c", "b", "a", "d"]);
});
