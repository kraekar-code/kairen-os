import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import type { AuditFinding } from "./agents/contracts";
import { createLanguageModelProvider } from "./agents/language-model";
import { auditBacklogItems, auditFiles } from "./audits";
import { rankBacklogItems } from "./backlog";
import type { AuditRole, BacklogItem, Project } from "./domain/types";
import { backlogItemRequest } from "./explorations";
import { FakeGitHub } from "./github/fake";
import { ValidationError } from "./service";
import { createHarness, OWNER, type Harness } from "./test-harness";

const MODEL = { id: "anthropic.sonnet", label: "Claude Sonnet 5", provider: "anthropic" as const, model: "claude-sonnet-5", effort: true };

function finding(title: string, overrides: Partial<AuditFinding> = {}): AuditFinding {
  return {
    priority: "P2",
    severity: "medium",
    confidence: "high",
    area: "Access control",
    reference: "A01:2025 Broken Access Control",
    title,
    summary: `${title}: the summary.`,
    recommendation: `${title}: the fix.`,
    acceptanceCriteria: ["An unauthenticated request returns 401."],
    size: "small",
    files: ["src/app/api/notes/route.ts"],
    ...overrides,
  };
}

/** A language-model auditor on a fake model that answers `outputs` in turn. */
function scriptedAuditor(outputs: unknown[]) {
  const requests: ModelRequest<unknown>[] = [];
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      requests.push(request as ModelRequest<unknown>);
      const next = outputs.shift();
      const parsed = request.response?.validate ? request.response.validate(next) : (next as T);
      return { output: parsed, rawText: JSON.stringify(next), provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: { inputTokens: 1000, outputTokens: 200 } };
    },
  };
  const registry = new ModelRegistry([{ id: MODEL.id, label: MODEL.label, provider: "anthropic", model: MODEL.model, family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  return { provider: createLanguageModelProvider(new ModelGateway(registry, [adapter])), requests };
}

/** Seats `agentId` as the auditor, straight in the store, or empties the seat. */
async function seat(harness: Harness, role: AuditRole, agentId?: string): Promise<void> {
  const current = (await harness.store.getOwnerTeam(OWNER))!;
  const team = current.team.filter((assignment) => assignment.role !== role);
  await harness.store.saveOwnerTeam({ ...current, team: agentId ? [...team, { role, agentId }] : team });
}

function auditHarness(outputs: unknown[]) {
  const auditor = scriptedAuditor(outputs);
  const github = new FakeGitHub();
  github.paths = ["src/", "src/app/", "src/app/api/", "src/app/api/notes/", "src/app/api/notes/route.ts", "src/app/privacy/", "src/app/privacy/page.tsx", "src/app/page.tsx", "package.json"];
  github.setFile("package.json", '{ "name": "snapnotes" }');
  github.setFile("src/app/api/notes/route.ts", "export async function GET() { return Response.json(await db.notes.all()); }");
  github.setFile("src/app/privacy/page.tsx", "export default function Privacy() { return <p>We collect nothing.</p>; }");
  github.setFile("src/app/page.tsx", "export default function Home() { return null; }");
  const harness = createHarness({ github, models: [MODEL], providers: { anthropic: auditor.provider } });
  return { harness, requests: auditor.requests };
}

async function auditedProject(harness: Harness): Promise<Project> {
  const project = await harness.createProject({ brief: "Snapnotes turns screenshots into searchable notes for freelance designers." });
  return harness.store.updateProject({ ...project, businessContext: { stage: "launched", targetCustomer: "freelance designers in France" } });
}

// ----- choosing the files ----------------------------------------------------------------

test("each auditor reads the configuration first, then the files of its domain; tests, noise and directories never", () => {
  const files = [
    "src/app/page.tsx",
    "src/app/api/notes/route.ts",
    "src/lib/auth/session.ts",
    "src/lib/auth/session.test.ts",
    "src/app/privacy/page.tsx",
    "src/lib/analytics.ts",
    ".github/workflows/ci.yml",
    "package.json",
    "public/logo.png",
    "src/app/",
  ];
  const ciso = auditFiles("ciso", files);
  assert.equal(ciso[0], "package.json");
  assert.ok(ciso.includes("src/app/api/notes/route.ts") && ciso.includes("src/lib/auth/session.ts") && ciso.includes(".github/workflows/ci.yml"));
  assert.ok(!ciso.includes("src/lib/auth/session.test.ts") && !ciso.includes("public/logo.png") && !ciso.includes("src/app/"));
  assert.ok(!ciso.includes("src/app/page.tsx"), "a file outside the domain is not read");

  const dpo = auditFiles("dpo", files);
  assert.equal(dpo[0], "package.json");
  assert.ok(dpo.includes("src/app/privacy/page.tsx") && dpo.includes("src/lib/analytics.ts"));
  assert.ok(!dpo.includes(".github/workflows/ci.yml"));
  assert.equal(auditFiles("ciso", files, 2).length, 2);
});

// ----- findings to backlog items -----------------------------------------------------------

test("each finding becomes an active backlog item with its audit facts, except those whose title the backlog already holds", () => {
  const existing = [
    { id: "a", title: "Check project ownership in the notes API", status: "active" },
    { id: "b", title: "Add a cookie banner", status: "launched" },
    { id: "c", title: "Add a privacy notice", status: "obsolete" },
  ] as BacklogItem[];
  let next = 0;
  const { items, duplicates } = auditBacklogItems(
    {
      verdict: "block",
      summary: "s",
      humanDecisions: [],
      findings: [
        finding("check project ownership in the notes API "),
        finding("Add a cookie banner"),
        finding("Add a privacy notice", { priority: "P1", severity: "high", size: "medium", files: ["src/app/privacy/page.tsx", "src/invented.ts"] }),
        finding("Add a privacy notice"),
      ],
    },
    {
      role: "dpo",
      auditId: "audit-1",
      projectId: "p",
      existing,
      repositoryFiles: new Set(["src/app/privacy/page.tsx"]),
      costs: { small: { costUsd: 2, defaultEstimate: true }, medium: { costUsd: 7.5, defaultEstimate: false }, large: { costUsd: 15, defaultEstimate: true } },
      newId: () => `new-${++next}`,
      now: "2026-10-11T08:00:00.000Z",
    },
  );
  assert.equal(duplicates, 3, "an active or launched title, and a repeat within the audit, are not added again; an obsolete one is");
  assert.deepEqual(
    items.map((item) => ({ id: item.id, title: item.title, status: item.status, size: item.size, files: item.files, cost: item.estimatedCostUsd, defaultEstimate: item.defaultEstimate })),
    [{ id: "new-1", title: "Add a privacy notice", status: "active", size: "medium", files: ["src/app/privacy/page.tsx"], cost: 7.5, defaultEstimate: false }],
  );
  assert.deepEqual(items[0].audit, {
    role: "dpo",
    auditId: "audit-1",
    priority: "P1",
    severity: "high",
    confidence: "high",
    area: "Access control",
    reference: "A01:2025 Broken Access Control",
    recommendation: "Add a privacy notice: the fix.",
    acceptanceCriteria: ["An unauthenticated request returns 401."],
  });
});

test("P0 and P1 findings rank before the ROI ranking; P2 and P3 take their place in it", () => {
  const at = "2026-10-11T08:00:00.000Z";
  const base = { projectId: "p", summary: "", size: "small", files: [], estimatedCostUsd: 2, defaultEstimate: true, status: "active" as const, createdAt: at, updatedAt: at };
  const audit = (priority: "P0" | "P1" | "P2") => ({ role: "ciso" as const, auditId: "a", priority, severity: "high" as const, confidence: "high" as const, area: "", reference: "", recommendation: "", acceptanceCriteria: [] });
  const ranked = rankBacklogItems([
    { ...base, id: "roi-high", title: "roi-high", roi: 9 },
    { ...base, id: "p2", title: "p2", audit: audit("P2") },
    { ...base, id: "p1", title: "p1", audit: audit("P1") },
    { ...base, id: "p0", title: "p0", audit: audit("P0") },
  ]);
  assert.deepEqual(
    ranked.map((item) => item.id),
    ["p0", "p1", "roi-high", "p2"],
  );
});

test("launching an item hands the Product Owner its priority, and an audit item the auditor's fix and acceptance criteria", () => {
  const request = backlogItemRequest({
    title: "Verify webhook signatures",
    summary: "The Stripe webhook trusts any caller.",
    audit: { role: "ciso", auditId: "a", priority: "P1", severity: "high", confidence: "confirmed", area: "Payments", reference: "A08:2025, CWE-345", recommendation: "Check the Stripe-Signature header.", acceptanceCriteria: ["An unsigned request returns 400."] },
  });
  assert.match(request, /^Verify webhook signatures\n\nThe Stripe webhook trusts any caller\.\n\nBacklog priority: P1\n\nFound by the CISO's security audit: severity high, confidence confirmed \(A08:2025, CWE-345\)\./);
  assert.match(request, /Recommended fix: Check the Stripe-Signature header\.\nAcceptance criteria:\n- An unsigned request returns 400\.$/);
  assert.equal(backlogItemRequest({ title: "Dark mode", summary: "Add it." }), "Dark mode\n\nAdd it.");
  assert.equal(backlogItemRequest({ title: "Dark mode", summary: "Add it.", priority: "P2" }), "Dark mode\n\nAdd it.\n\nBacklog priority: P2");
});

// ----- running an audit --------------------------------------------------------------------

test("running the CISO's audit reads the repository's security files, stores the audit and adds its findings to the backlog", async () => {
  const { harness, requests } = auditHarness([
    {
      verdict: "block",
      summary: "One P1 finding in the notes API.",
      humanDecisions: ["Is the notes API meant to be public?"],
      findings: [finding("Check project ownership in the notes API", { priority: "P1", severity: "high" }), finding("Add a Content-Security-Policy header", { priority: "P3", severity: "low", files: [] })],
    },
  ]);
  const project = await auditedProject(harness);
  await seat(harness, "ciso", "claude");

  const { run } = await harness.service.runAudit(OWNER, project.slug, "ciso");
  assert.equal(run.verdict, "block");
  assert.deepEqual(run.findings, { P0: 0, P1: 1, P2: 0, P3: 1 });
  assert.deepEqual(run.humanDecisions, ["Is the notes API meant to be public?"]);
  assert.equal(run.createdItemIds.length, 2);
  assert.ok(run.filesRead.includes("src/app/api/notes/route.ts") && run.filesRead.includes("package.json"));
  assert.ok(!run.filesRead.includes("src/app/page.tsx"));

  const [request] = requests;
  assert.equal(request.response?.name, "security_audit");
  assert.match(request.system ?? "", /^You are the CISO agent of Kairen/);
  assert.match(request.user, /### src\/app\/api\/notes\/route\.ts/);
  assert.doesNotMatch(request.user, /## Business context/);

  const view = await harness.service.backlog(OWNER, project.slug);
  assert.deepEqual(
    rankBacklogItems(view.items).map((item) => [item.title, item.priority, item.audit?.auditId]),
    [
      ["Check project ownership in the notes API", "P1", run.id],
      ["Add a Content-Security-Policy header", "P3", run.id],
    ],
  );
  assert.deepEqual(view.auditors.map((auditor) => [auditor.role, auditor.latest?.id, auditor.seat.available]), [
    ["ciso", run.id, true],
    ["dpo", undefined, false],
  ]);
  const agentRun = (await harness.store.listRuns(project.id)).find((entry) => entry.role === "ciso");
  assert.equal(agentRun?.status, "succeeded");
  assert.equal(agentRun?.summary, "2 backlog items added");
});

test("a second audit lists the backlog to the auditor and does not add a finding the backlog already holds", async () => {
  const first = { verdict: "pass_with_conditions", summary: "s", humanDecisions: [], findings: [finding("Add a cookie banner")] };
  const second = { verdict: "pass_with_conditions", summary: "s", humanDecisions: [], findings: [finding("Add a cookie banner"), finding("Name the AI providers in the privacy notice")] };
  const { harness, requests } = auditHarness([first, second]);
  const project = await auditedProject(harness);
  await seat(harness, "dpo", "claude");

  await harness.service.runAudit(OWNER, project.slug, "dpo");
  const { run } = await harness.service.runAudit(OWNER, project.slug, "dpo");
  assert.equal(run.createdItemIds.length, 1);
  assert.equal(run.duplicates, 1);
  assert.match(requests[1].user, /## Already in the backlog\n- Add a cookie banner/);
  assert.match(requests[1].user, /- Target customer: freelance designers in France/, "the DPO reads the business context");
  assert.equal(requests[1].response?.name, "compliance_audit");
  const titles = (await harness.store.listBacklogItems(project.id)).map((item) => item.title).sort();
  assert.deepEqual(titles, ["Add a cookie banner", "Name the AI providers in the privacy notice"]);
  assert.equal((await harness.store.listAuditRuns(project.id, { role: "dpo" })).length, 2);
});

test("an auditor that cannot run, an unknown auditor or a rejected output fails with its reason and adds nothing", async () => {
  const { harness } = auditHarness([{ verdict: "pass", summary: "s", humanDecisions: [], findings: [finding("x", { severity: "urgent" as AuditFinding["severity"] })] }]);
  const project = await auditedProject(harness);

  await assert.rejects(harness.service.runAudit(OWNER, project.slug, "ciso"), (error: unknown) => error instanceof ValidationError && /Malik · CISO cannot run: Malik · CISO has no seat on the team/.test(error.message));
  await seat(harness, "ciso", "simulation");
  await assert.rejects(harness.service.runAudit(OWNER, project.slug, "ciso"), /Malik · CISO cannot run: Simulation cannot act as Malik · CISO/);
  await assert.rejects(harness.service.runAudit(OWNER, project.slug, "ceo"), /Unknown auditor: ceo/);

  await seat(harness, "ciso", "claude");
  await assert.rejects(harness.service.runAudit(OWNER, project.slug, "ciso"), (error: unknown) => error instanceof ValidationError && /^Claude: .*severity/.test(error.message));
  assert.deepEqual(await harness.store.listAuditRuns(project.id), []);
  assert.deepEqual(await harness.store.listBacklogItems(project.id), []);
  assert.deepEqual(
    (await harness.store.listRuns(project.id)).filter((run) => run.role === "ciso").map((run) => run.status),
    ["failed"],
  );
});
