import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { MemoryControlStore } from "../store/store";
import { makeProject } from "../testing";
import { handleGithubWebhook, parseGithubDelivery, verifyGithubSignature } from "./webhook";

const SECRET = "s3cret";
const NOW = "2026-10-26T10:00:00.000Z";
const repository = { name: "snapnotes", default_branch: "main", owner: { login: "acme" } };
const sign = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

function delivery(event: string, payload: unknown, options: { id?: string; signature?: string } = {}) {
  const body = JSON.stringify(payload);
  return new Request("https://kairen.test/api/github/webhook", {
    method: "POST",
    body,
    headers: { "x-github-event": event, "x-github-delivery": options.id ?? "d-1", "x-hub-signature-256": options.signature ?? sign(body) },
  });
}

test("verifyGithubSignature accepts GitHub's HMAC and refuses a missing, malformed or wrong one", () => {
  assert.equal(verifyGithubSignature(SECRET, "{}", sign("{}")), true);
  assert.equal(verifyGithubSignature(SECRET, "{}", sign("{ }")), false);
  assert.equal(verifyGithubSignature(SECRET, "{}", "sha1=abc"), false);
  assert.equal(verifyGithubSignature(SECRET, "{}", null), false);
});

test("a created or deleted branch becomes one event; tags and the default branch are ignored", () => {
  assert.deepEqual(parseGithubDelivery("create", { ref: "mission/4-login", ref_type: "branch", repository, sender: { login: "kairen-bot" } }, NOW)?.events, [
    { branch: "mission/4-login", kind: "created", at: NOW, actor: "kairen-bot" },
  ]);
  assert.equal(parseGithubDelivery("delete", { ref: "mission/4-login", ref_type: "branch", repository }, NOW)?.events[0].kind, "deleted");
  assert.equal(parseGithubDelivery("create", { ref: "v1.0.0", ref_type: "tag", repository }, NOW), undefined);
  assert.equal(parseGithubDelivery("push", { ref: "refs/heads/main", commits: [{ id: "a", timestamp: NOW }], repository }, NOW), undefined);
});

test("a push gives one commit event per commit, dated and titled by its commit", () => {
  const parsed = parseGithubDelivery(
    "push",
    { ref: "refs/heads/mission/4-login", repository, sender: { login: "me" }, commits: [{ id: "abc", message: "Add login\n\nbody", timestamp: "2026-10-26T09:00:00Z", author: { username: "claude" } }] },
    NOW,
  );
  assert.deepEqual(parsed, {
    repository: { owner: "acme", name: "snapnotes" },
    events: [{ branch: "mission/4-login", kind: "commit", at: "2026-10-26T09:00:00Z", actor: "claude", sha: "abc", message: "Add login" }],
  });
  assert.equal(parseGithubDelivery("push", { ref: "refs/heads/x", deleted: true, commits: [], repository }, NOW), undefined);
});

test("pull requests report opened, merged, closed and a known conflict", () => {
  const pr = { number: 7, html_url: "https://github.com/acme/snapnotes/pull/7", title: "Login", head: { ref: "mission/4-login" } };
  const kinds = (action: string, extra: object = {}) => parseGithubDelivery("pull_request", { action, repository, pull_request: { ...pr, ...extra } }, NOW)?.events.map((event) => event.kind);
  assert.deepEqual(kinds("opened"), ["pr_opened"]);
  assert.deepEqual(kinds("opened", { mergeable: false }), ["pr_opened", "conflict"]);
  assert.deepEqual(kinds("synchronize", { mergeable_state: "dirty" }), ["conflict"]);
  assert.deepEqual(kinds("closed", { merged: true, merged_at: NOW }), ["merged"]);
  assert.deepEqual(kinds("closed", { merged: false }), ["closed"]);
  assert.equal(kinds("labeled"), undefined);
  const merged = parseGithubDelivery("pull_request", { action: "closed", repository, pull_request: { ...pr, merged: true, merged_at: NOW, additions: 120, deletions: 30 } }, NOW);
  assert.deepEqual(merged?.events[0].lines, { additions: 120, deletions: 30 });
});

test("the webhook stores a delivery once for every project of the repository, and refuses a bad signature", async () => {
  const store = new MemoryControlStore();
  await store.createProject(makeProject({ repository: { owner: "Acme", name: "snapnotes", defaultBranch: "main" } }));
  const deps = { secret: SECRET, store };
  const payload = { ref: "mission/4-login", ref_type: "branch", repository };

  assert.equal((await handleGithubWebhook(delivery("create", payload, { signature: "sha256=00" }), deps)).status, 401);
  assert.equal((await handleGithubWebhook(delivery("create", payload), { ...deps, secret: undefined })).status, 503);
  assert.equal((await handleGithubWebhook(delivery("ping", { zen: "hi" }), deps)).status, 200);

  const first = await handleGithubWebhook(delivery("create", payload), deps);
  assert.deepEqual(await first.json(), { stored: 1 });
  await handleGithubWebhook(delivery("create", payload), deps); // GitHub redelivers
  assert.deepEqual((await store.listBranchEvents(["project-1"])).map((event) => [event.id, event.kind]), [["d-1:project-1:0", "created"]]);
});
