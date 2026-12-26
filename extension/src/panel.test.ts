import assert from "node:assert/strict";
import { test } from "node:test";
import { createPanel, type PanelDeps, type View } from "./panel.js";
import { SessionCheckError, type LoginOutcome, type SessionStatus } from "./session.js";

const BASE = "https://kairen.example.com";

function harness(checks: Array<SessionStatus | Error>) {
  const views: View[] = [];
  const waiting: boolean[] = [];
  const errors: string[] = [];
  let finish!: (outcome: LoginOutcome) => void;
  let opened = 0;
  const deps: PanelDeps = {
    view: {
      render: (view) => views.push(view),
      setWaiting: (value) => waiting.push(value),
      showError: (detail) => errors.push(detail),
    },
    loadBaseUrl: async () => BASE,
    check: async () => {
      const next = checks.shift();
      if (next === undefined) throw new Error("unexpected check");
      if (next instanceof Error) throw next;
      return next;
    },
    openLogin: () => {
      opened += 1;
      return { done: new Promise<LoginOutcome>((resolve) => (finish = resolve)), cancel: () => undefined };
    },
  };
  return { panel: createPanel(deps), views, waiting, errors, finish: (outcome: LoginOutcome) => finish(outcome), opened: () => opened };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("signed out: the sign-in screen only, the voice is never shown", async () => {
  const { panel, views } = harness(["signed-out"]);
  await panel.refresh();
  assert.deepEqual(views, ["loading", "signed-out"]);
});

test("session detected: the panel swaps to the voice (signed-in) view once the check resolves", async () => {
  const { panel, views } = harness(["signed-in"]);
  await panel.refresh();
  assert.deepEqual(views, ["loading", "signed-in"]);
});

test("after the login tab reports a session the panel shows the voice without a reload", async () => {
  const { panel, views, waiting, finish, opened } = harness(["signed-out"]);
  await panel.refresh();
  panel.startLogin();
  panel.startLogin();
  assert.equal(opened(), 1);
  assert.deepEqual(waiting, [false, true]);
  finish("signed-in");
  await settle();
  assert.deepEqual(views, ["loading", "signed-out", "signed-in"]);
  assert.deepEqual(waiting, [false, true, false]);
});

test("a closed login tab checks the session again instead of assuming", async () => {
  const { panel, views, finish } = harness(["signed-out", "signed-out"]);
  await panel.refresh();
  panel.startLogin();
  finish("closed");
  await settle();
  assert.deepEqual(views, ["loading", "signed-out", "loading", "signed-out"]);
});

test("reopening a signed-in panel keeps the voice mounted while the session is checked", async () => {
  const { panel, views } = harness(["signed-in", "signed-in"]);
  await panel.refresh();
  panel.reopened();
  await settle();
  assert.deepEqual(views, ["loading", "signed-in"]);
});

test("a lost session (signed out) brings the sign-in screen back", async () => {
  const { panel, views } = harness(["signed-in", "signed-out"]);
  await panel.refresh();
  panel.reopened();
  await settle();
  assert.deepEqual(views, ["loading", "signed-in", "signed-out"]);
});

test("a failed session check never evicts the voice nor shows the sign-in screen", async () => {
  const { panel, views, errors } = harness(["signed-in", new SessionCheckError("offline")]);
  await panel.refresh();
  panel.reopened();
  await settle();
  assert.deepEqual(views, ["loading", "signed-in"]);
  assert.deepEqual(errors, []);
});

test("a failed first check is an error of its own, not signed out", async () => {
  const { panel, views, errors } = harness([new SessionCheckError("offline")]);
  await panel.refresh();
  assert.deepEqual(views, ["loading", "error"]);
  assert.deepEqual(errors, ["offline"]);
});
