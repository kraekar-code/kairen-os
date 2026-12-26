import assert from "node:assert/strict";
import test from "node:test";
import { classifyError, noteError, noteOwner, trackAction, type UsageCall, type UsageSink } from "./action-journal";
import { ValidationError } from "./service";
import { RevisionConflictError } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

function recordingSink(): { sink: UsageSink; calls: { ownerId: string; call: UsageCall }[] } {
  const calls: { ownerId: string; call: UsageCall }[] = [];
  return { calls, sink: { record: (ownerId, call) => void calls.push({ ownerId, call }), logFailure: () => {} } };
}

test("errors are classified as validation (with the field), revision_conflict or other", () => {
  assert.deepEqual(classifyError(new ValidationError("Name is required", "name")), { status: "error", kind: "validation", field: "name" });
  assert.deepEqual(classifyError(new RevisionConflictError("team", "o")), { status: "error", kind: "revision_conflict" });
  assert.deepEqual(classifyError(new Error("secret brief text")), { status: "error", kind: "other" });
});

test("a call is journaled with its name, target, outcome and duration, and no message text", async () => {
  const { sink, calls } = recordingSink();
  const ok = await trackAction("a", { projectSlug: "snapnotes" }, async () => (noteOwner("o1"), { ok: true }), sink);
  assert.deepEqual(ok, { ok: true });
  const invalid = await trackAction(
    "b",
    { projectSlug: "snapnotes" },
    async () => {
      noteOwner("o1");
      noteError(new ValidationError("The brief 'my private brief' is too long", "brief"));
      return { error: "The brief 'my private brief' is too long", field: "brief" };
    },
    sink,
  );
  assert.equal(invalid.field, "brief");
  await trackAction("c", {}, async () => (noteOwner("o1"), noteError(new RevisionConflictError("team", "o1")), { error: "stale" }), sink);
  await trackAction("d", {}, async () => (noteOwner("o1"), { error: "no field" }), sink);

  assert.deepEqual(
    calls.map(({ call }) => [call.action, call.outcome]),
    [
      ["a", { status: "ok" }],
      ["b", { status: "error", kind: "validation", field: "brief" }],
      ["c", { status: "error", kind: "revision_conflict" }],
      ["d", { status: "error", kind: "other" }],
    ],
  );
  assert.ok(calls.every(({ ownerId, call }) => ownerId === "o1" && call.durationMs >= 0));
  assert.ok(!JSON.stringify(calls).includes("private brief"));
});

test("a redirect is a success, a thrown error is journaled and rethrown, and a call without an owner is not journaled", async () => {
  const { sink, calls } = recordingSink();
  const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/x;307;" });
  await assert.rejects(
    trackAction("r", {}, async () => (noteOwner("o1"), Promise.reject(redirect)), sink),
    redirect,
  );
  const boom = new Error("boom");
  await assert.rejects(
    trackAction("t", {}, async () => (noteOwner("o1"), Promise.reject(boom)), sink),
    boom,
  );
  await trackAction("anonymous", {}, async () => "x", sink);
  assert.deepEqual(
    calls.map(({ call }) => [call.action, call.outcome.status]),
    [
      ["r", "ok"],
      ["t", "error"],
    ],
  );
});

test("a throwing journal write is logged and the action still returns its result", async () => {
  const failures: string[] = [];
  const sink: UsageSink = { record: () => Promise.reject(new Error("db down")), logFailure: (action) => void failures.push(action) };
  assert.deepEqual(await trackAction("x", {}, async () => (noteOwner("o1"), { ok: true }), sink), { ok: true });
  assert.deepEqual(failures, ["x"]);
  const sync: UsageSink = {
    record: () => {
      throw new Error("sync");
    },
    logFailure: () => {
      throw new Error("logger down");
    },
  };
  assert.deepEqual(await trackAction("y", {}, async () => (noteOwner("o1"), { ok: true }), sync), { ok: true });
});

test("the service records an event for the project of the slug, and logs a failing store instead of throwing", async () => {
  const logs: string[] = [];
  const harness = createHarness({ logger: { log: (_level: string, message: string) => void logs.push(message) } as never });
  const project = await harness.createProject({}, simulationTeam());
  await harness.service.recordUsageEvent(OWNER, { action: "submitRequestAction", target: { projectSlug: project.slug }, outcome: { status: "ok" }, durationMs: 4.6 });
  const [event] = await harness.store.listUsageEvents(OWNER);
  assert.equal(event.projectId, project.id);
  assert.equal(event.durationMs, 5);
  assert.equal(event.action, "submitRequestAction");

  harness.store.appendUsageEvent = async () => {
    throw new Error("write failed");
  };
  await harness.service.recordUsageEvent(OWNER, { action: "x", target: {}, outcome: { status: "ok" }, durationMs: 1 });
  assert.deepEqual(logs, ["control.usage_event_failed"]);
});
