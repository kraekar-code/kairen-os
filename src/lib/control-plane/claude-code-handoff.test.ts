import assert from "node:assert/strict";
import test from "node:test";
import { HANDOFF_PROMPT_MAX, handoffBranch, handoffLinks, handoffPrompt } from "./claude-code-handoff";
import type { Mission, PullRequestRef, RepositoryRef } from "./domain/types";

const repository: RepositoryRef = { owner: "acme", name: "shop", defaultBranch: "main" };

function mission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "m-7",
    projectId: "p-1",
    number: 7,
    title: "Add a dark mode toggle",
    request: "Let me switch the app to dark mode from the header.",
    type: "feature",
    priority: "normal",
    status: "in_progress",
    dependsOn: [],
    corrections: 0,
    spec: {
      summary: "A toggle in the header switches the theme.",
      acceptanceCriteria: ["The header shows a theme toggle", "The choice survives a reload"],
      impactedAreas: ["src/app/"],
      designRequired: false,
      strategy: "Store the choice in a cookie.",
      outOfScope: ["Per-page themes"],
    },
    issue: { number: 42, url: "https://github.com/acme/shop/issues/42" },
    ...overrides,
  } as Mission;
}

const openPr: PullRequestRef = { number: 51, url: "https://github.com/acme/shop/pull/51", branch: "kairen/m-7-dark-mode", title: "Dark mode", state: "open", draft: false, mergeable: false, behind: false, checks: "failing" } as PullRequestRef;

test("the prompt names the mission, its pull request, the branch to check out and the criteria", () => {
  const prompt = handoffPrompt({ mission: mission({ pullRequest: openPr, review: { verdict: "changes_requested", summary: "", findings: ["Toggle has no label"], agentId: "r", at: "2026-10-01T00:00:00.000Z" } }), repository, missionUrl: "https://kairen.example/projects/shop/missions/7" });
  assert.match(prompt, /^Continue Kairen Mission #7 on acme\/shop: Add a dark mode toggle/);
  assert.match(prompt, /Mission page: https:\/\/kairen\.example\/projects\/shop\/missions\/7/);
  assert.match(prompt, /Pull request: #51 .*checks failing, has conflicts/);
  assert.match(prompt, /git fetch origin kairen\/m-7-dark-mode && git switch kairen\/m-7-dark-mode/);
  assert.match(prompt, /- The choice survives a reload/);
  assert.match(prompt, /Open review findings:\n- Toggle has no label/);
  assert.match(prompt, /push to kairen\/m-7-dark-mode: Kairen follows pull request #51\. Do not open another pull request\./);
});

test("without a pull request the prompt asks for one that closes the issue, from the base branch", () => {
  const prompt = handoffPrompt({ mission: mission(), repository });
  assert.match(prompt, /No branch yet: create one from main\./);
  assert.match(prompt, /open a pull request into main that says "Closes #42"/);
  assert.doesNotMatch(prompt, /Mission page:/);
});

test("a simulated pull request is ignored: its branch is not real", () => {
  const simulated = { ...openPr, simulated: true };
  assert.equal(handoffBranch({ pullRequest: simulated, branch: undefined }), undefined);
  assert.equal(handoffBranch({ pullRequest: simulated, branch: "kairen/m-7" }), "kairen/m-7");
  assert.doesNotMatch(handoffPrompt({ mission: mission({ pullRequest: simulated }), repository }), /Pull request:/);
});

test("the prompt stays under the deep link's limit however long the mission is", () => {
  const long = "x".repeat(6_000);
  const prompt = handoffPrompt({ mission: mission({ request: long, spec: { ...mission().spec!, summary: long, strategy: long, acceptanceCriteria: Array.from({ length: 40 }, (_, i) => `criterion ${i} ${long}`) } }), repository });
  assert.ok(prompt.length <= HANDOFF_PROMPT_MAX, `${prompt.length} characters`);
  assert.match(prompt, /and 28 more on the mission page|the rest is on the mission page/);
});

test("the links target the repository and carry the prompt, with spaces encoded as %20", () => {
  const links = handoffLinks({ mission: mission(), repository });
  assert.ok(links.terminal.startsWith("claude-cli://open?repo=acme%2Fshop&q="));
  assert.ok(links.web.startsWith("https://claude.ai/code?repositories=acme%2Fshop&prompt="));
  assert.ok(!links.terminal.includes("+"));
  assert.equal(new URL(links.web).searchParams.get("prompt"), links.prompt);
  assert.equal(decodeURIComponent(links.terminal.split("&q=")[1]), links.prompt);
});
