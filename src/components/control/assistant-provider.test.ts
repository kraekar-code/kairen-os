import assert from "node:assert/strict";
import test from "node:test";
import { assistantProjectOfHref } from "./assistant-provider";

test("a notification on Veqi's page names its project", () => {
  assert.equal(assistantProjectOfHref("/projects/alpha/assistant"), "alpha");
  assert.equal(assistantProjectOfHref("/projects/alpha/assistant?x=1"), "alpha");
  assert.equal(assistantProjectOfHref("/projects/alpha/assistant#top"), "alpha");
});

test("mission, exploration and idea targets select no project", () => {
  assert.equal(assistantProjectOfHref("/projects/alpha/missions/m1"), undefined);
  assert.equal(assistantProjectOfHref("/projects/alpha/explorations/e1"), undefined);
  assert.equal(assistantProjectOfHref("/projects/alpha/ideas/i1"), undefined);
  assert.equal(assistantProjectOfHref("/projects/alpha"), undefined);
  assert.equal(assistantProjectOfHref("/projects/alpha/assistants"), undefined);
});
