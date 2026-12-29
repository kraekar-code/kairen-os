import type { AppConnection } from "@/lib/connector/connections";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { extensionSchema } from "@/extensions/registry";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { migrateSchema } from "@/lib/council/schema-migration";
import type { AgencyProfile } from "../domain/agency";
import type { Activity, AgentRun, AuditRun, BacklogItem, CoachRun, Decision, Deliverable, Exploration, Idea, IdeaSession, MissionSpec, MockupVersionDraft, Release, UsageEvent } from "../domain/types";
import { patchReleaseCadenceOf, provisioningOf } from "../domain/types";
import { applyDocumentationUpdate } from "../documentation-update";
import type { Recommendation } from "../recommendations";
import type { RunnerProgress } from "../runner-progress";
import { at, makeMission, makeProject } from "../testing";
import { CONTROL_POSTGRES_SCHEMA_SQL, CONTROL_POSTGRES_SCHEMA_STATEMENTS, PostgresControlStore } from "./postgres-store";
import { DuplicateIdeaMissionError, DuplicateSlugError, FileControlStore, MemoryControlStore, RevisionConflictError, type ControlStore } from "./store";

/** One contract, three stores: every behaviour the orchestrator relies on. */
function contract(name: string, open: () => Promise<{ store: ControlStore; reopen?: () => ControlStore; close(): Promise<void> }>) {
  test(`${name}: projects are scoped to their owner, slugs are unique per owner, updates are optimistic`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", ownerId: "owner-2" }));
      await assert.rejects(store.createProject(makeProject({ id: "project-3" })), DuplicateSlugError);

      assert.deepEqual((await store.listProjects("owner-1")).map((project) => project.id), ["project-1"]);
      assert.equal((await store.getProjectBySlug("owner-2", "snapnotes"))?.id, "project-2");
      assert.equal(await store.getProjectBySlug("owner-1", "missing"), undefined);

      const read = (await store.getProject("project-1"))!;
      const updated = await store.updateProject({ ...read, name: "Snapnotes 2" });
      assert.equal(updated.revision, read.revision + 1);
      assert.equal((await store.getProject("project-1"))?.name, "Snapnotes 2");
      await assert.rejects(store.updateProject({ ...read, name: "stale" }), RevisionConflictError);
    } finally {
      await close();
    }
  });

  test(`${name}: each account has its own AI connection and GitHub identity`, async () => {
    const { store, reopen, close } = await open();
    try {
      const record = { mode: "api" as const, keys: { openai: { sealed: "v1.x", hint: "abcd", updatedAt: at(1) } }, updatedAt: at(1) };
      await store.saveAccountAiConnection("owner-1", { ...record, updatedAt: at(0) });
      await store.saveAccountAiConnection("owner-1", record);
      const identity = { id: 7, login: "ada", connectedAt: at(1) };
      await store.saveGitHubIdentity("owner-1", { ...identity, login: "former" });
      await store.saveGitHubIdentity("owner-1", identity);
      const read = (await reopen?.()) ?? store;
      assert.deepEqual(await read.listAccountAiConnections(), [{ ownerId: "owner-1", record }]);
      assert.deepEqual([await read.getAccountAiConnection("owner-1"), await read.getAccountAiConnection("owner-2"), await read.getAiConnection()], [record, undefined, undefined]);
      assert.deepEqual([await read.getGitHubIdentity("owner-1"), await read.getGitHubIdentity("owner-2")], [identity, undefined]);
    } finally {
      await close();
    }
  });

  test(`${name}: the AI connection is one record, and a scope has one open plan task, updated optimistically`, async () => {
    const { store, reopen, close } = await open();
    try {
      assert.equal(await store.getAiConnection(), undefined);
      await store.saveAiConnection({ mode: "plan", keys: { openai: { sealed: "v1.x", hint: "abcd", updatedAt: at(1) } }, updatedAt: at(1) });
      await store.saveAiConnection({ mode: "api", keys: {}, updatedAt: at(2) });
      assert.deepEqual(await (reopen?.() ?? store).getAiConnection(), { mode: "api", keys: {}, updatedAt: at(2) });

      await store.createProject(makeProject());
      const task = { id: "t-1", scope: "mission:m-1:product_owner", ownerId: "owner-1", projectId: "project-1", runId: "r-1", resume: { operation: "mission" as const, args: ["m-1"] }, calls: [], createdAt: at(1), updatedAt: at(1), revision: 1 };
      assert.equal((await store.openPlanTask(task)).created, true);
      const again = await store.openPlanTask({ ...task, id: "t-2", runId: "r-2" });
      assert.deepEqual([again.created, again.task.id, again.task.runId], [false, "t-1", "r-1"]);
      assert.equal((await store.updatePlanTask(task)).revision, 2);
      await assert.rejects(store.updatePlanTask(task), RevisionConflictError);
      assert.equal((await store.getPlanTaskByScope(task.scope))?.revision, 2);
      assert.deepEqual([(await store.listPlanTasks("owner-1")).length, (await store.listPlanTasks("owner-2")).length, (await store.listPlanTasks()).length], [1, 0, 1]);
      assert.deepEqual([await store.deletePlanTask("t-1"), await store.deletePlanTask("t-1")], [true, false]);
      assert.equal(await store.getPlanTask("t-1"), undefined);
      await store.openPlanTask(task);
      await store.deleteProject("project-1");
      assert.deepEqual(await store.listPlanTasks(), []);
    } finally {
      await close();
    }
  });

  test(`${name}: a project's macro-feature flag groups are kept with their name, order and flags`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      const read = (await store.getProject("project-1"))!;
      assert.equal(read.flagGroups, undefined);
      const flagGroups = [
        { id: "g-1", name: "Billing & Invoicing", order: 0, flags: ["billing-invoicing", "recurring-billing"] },
        { id: "g-2", name: "Search", order: 1, flags: [] },
      ];
      await store.updateProject({ ...read, flagGroups });
      assert.deepEqual((await (reopen?.() ?? store).getProject("project-1"))?.flagGroups, flagGroups);
    } finally {
      await close();
    }
  });

  test(`${name}: provisioning steps and URLs are merged by updateProjectProvisioning and kept through updateProject`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      const read = (await store.getProject("project-1"))!;
      assert.equal(read.provisioning, undefined);
      assert.equal(read.previewUrl, undefined);
      assert.equal(read.productionUrl, undefined);
      assert.deepEqual(Object.values(provisioningOf(read)).map((state) => state.status), ["todo", "todo", "todo", "todo"]);

      const first = await store.updateProjectProvisioning("project-1", { steps: { vercel_project: { status: "done", updatedAt: at(1) } } }, at(1));
      assert.equal(first.revision, read.revision + 1);
      assert.equal(first.updatedAt, at(1));
      const second = await store.updateProjectProvisioning(
        "project-1",
        { steps: { database: { status: "failed", message: "Neon quota reached", updatedAt: at(2) } }, previewUrl: "https://snapnotes-git-main.vercel.app", productionUrl: "https://snapnotes.vercel.app" },
        at(2),
      );
      assert.equal(second.revision, read.revision + 2);

      const reread = (await (reopen?.() ?? store).getProject("project-1"))!;
      assert.equal(reread.revision, read.revision + 2);
      assert.deepEqual(reread.provisioning, {
        vercel_project: { status: "done", updatedAt: at(1) },
        database: { status: "failed", message: "Neon quota reached", updatedAt: at(2) },
      });
      assert.equal(reread.previewUrl, "https://snapnotes-git-main.vercel.app");
      assert.equal(reread.productionUrl, "https://snapnotes.vercel.app");
      assert.deepEqual(provisioningOf(reread).env_vars, { status: "todo" });

      await store.updateProject({ ...reread, name: "Snapnotes 2" });
      const after = (await store.getProject("project-1"))!;
      assert.deepEqual(after.provisioning, reread.provisioning);
      assert.equal(after.productionUrl, "https://snapnotes.vercel.app");
      await assert.rejects(store.updateProjectProvisioning("missing", {}, at(3)));
    } finally {
      await close();
    }
  });

  test(`${name}: a spec's breaking flag is kept, and a spec stored without it loads and saves unchanged, non-breaking`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const spec: MissionSpec = { summary: "s", acceptanceCriteria: ["a"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] };
      await store.createMission(makeMission(1, { id: "legacy", spec }));
      await store.createMission(makeMission(2, { id: "breaking", spec: { ...spec, breaking: true, flagName: "new-billing-api" } }));

      const legacy = (await store.getMission("legacy"))!;
      assert.deepEqual(legacy.spec, spec);
      assert.equal(legacy.spec?.breaking, undefined, "no breaking flag: treated as non-breaking");
      const resaved = await store.updateMission({ ...legacy, status: "refining" });
      assert.deepEqual(resaved.spec, spec);
      assert.deepEqual((await store.getMission("legacy"))?.spec, spec);

      const breaking = (await store.getMission("breaking"))!;
      assert.equal(breaking.spec?.breaking, true);
      assert.equal(breaking.spec?.flagName, "new-billing-api");
      await store.updateMission({ ...breaking, status: "refining" });
      assert.equal((await store.getMission("breaking"))?.spec?.flagName, "new-billing-api");
    } finally {
      await close();
    }
  });

  test(`${name}: a project's business context is kept through an update, and a project without one reads and saves without it`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      const legacy = (await store.getProject("project-1"))!;
      assert.equal(legacy.businessContext, undefined);
      const renamed = await store.updateProject({ ...legacy, name: "Snapnotes 2" });
      assert.equal(renamed.businessContext, undefined);

      const businessContext = { stage: "pre_launch" as const, targetCustomer: "Freelance designers", plannedPrice: "$9/month", currentRevenue: "$0" };
      await store.updateProject({ ...renamed, businessContext });
      assert.deepEqual((await store.getProject("project-1"))?.businessContext, businessContext);
      assert.deepEqual((await store.getProjectBySlug("owner-1", "snapnotes"))?.businessContext, businessContext);
      if (reopen) assert.deepEqual((await reopen().getProject("project-1"))?.businessContext, businessContext);
      // A stale revision is refused and leaves the context as it was.
      await assert.rejects(store.updateProject({ ...renamed, businessContext: { stage: "launched" } }), RevisionConflictError);
      assert.deepEqual((await store.getProject("project-1"))?.businessContext, businessContext);
    } finally {
      await close();
    }
  });

  test(`${name}: the owner's theme is kept per owner and replaced by the next save`, async () => {
    const { store, reopen, close } = await open();
    try {
      assert.equal(await store.getOwnerSettings("owner-1"), undefined, "an owner who never saved a theme has none");

      await store.saveOwnerSettings({ ownerId: "owner-1", themeId: "midnight-ink", updatedAt: at(5) });
      assert.deepEqual(await store.getOwnerSettings("owner-1"), { ownerId: "owner-1", themeId: "midnight-ink", updatedAt: at(5) });
      assert.equal(await store.getOwnerSettings("owner-2"), undefined);
      if (reopen) assert.equal((await reopen().getOwnerSettings("owner-1"))?.themeId, "midnight-ink");

      const withModes = { ownerId: "owner-1", themeId: "champagne", themeMode: "system", lightThemeId: "champagne", darkThemeId: "slate-jade", updatedAt: at(9) };
      await store.saveOwnerSettings(withModes);
      assert.deepEqual(await store.getOwnerSettings("owner-1"), withModes);
      if (reopen) assert.deepEqual(await reopen().getOwnerSettings("owner-1"), withModes);
    } finally {
      await close();
    }
  });

  test(`${name}: the project open in the sidebar is kept per owner, apart from the theme`, async () => {
    const { store, reopen, close } = await open();
    try {
      assert.equal(await store.getExpandedProjectId("owner-1"), undefined);
      await store.saveExpandedProjectId("owner-1", "project-1", at(1));
      assert.equal(await store.getExpandedProjectId("owner-1"), "project-1");
      assert.equal(await store.getExpandedProjectId("owner-2"), undefined);
      assert.equal(await store.getOwnerSettings("owner-1"), undefined, "no theme was saved");
      await store.saveOwnerSettings({ ownerId: "owner-1", themeId: "midnight-ink", updatedAt: at(2) });
      assert.equal(await store.getExpandedProjectId("owner-1"), "project-1", "saving the theme keeps the open project");
      if (reopen) assert.equal(await reopen().getExpandedProjectId("owner-1"), "project-1");
      await store.saveExpandedProjectId("owner-1", null, at(3));
      assert.equal(await store.getExpandedProjectId("owner-1"), undefined);
      assert.equal((await store.getOwnerSettings("owner-1"))?.themeId, "midnight-ink", "clearing it keeps the theme");
    } finally {
      await close();
    }
  });

  test(`${name}: the owner's last web activity is kept per owner, apart from the theme and the sidebar`, async () => {
    const { store, close } = await open();
    try {
      assert.equal(await store.getOwnerLastActiveAt("owner-1"), undefined);
      await store.saveExpandedProjectId("owner-1", "project-1", at(1));
      await store.saveOwnerSettings({ ownerId: "owner-1", themeId: "midnight-ink", updatedAt: at(1) });
      await store.saveOwnerLastActiveAt("owner-1", at(2));
      await store.saveOwnerLastActiveAt("owner-1", at(3));
      assert.equal(await store.getOwnerLastActiveAt("owner-1"), at(3));
      assert.equal(await store.getOwnerLastActiveAt("owner-2"), undefined);
      assert.equal(await store.getExpandedProjectId("owner-1"), "project-1");
      assert.deepEqual(await store.getOwnerSettings("owner-1"), { ownerId: "owner-1", themeId: "midnight-ink", updatedAt: at(1) });
      await store.saveOwnerLastActiveAt("owner-3", at(4));
      assert.equal(await store.getOwnerSettings("owner-3"), undefined, "an activity alone is no theme");
    } finally {
      await close();
    }
  });

  test(`${name}: the last visit is kept per owner and project, replaced by the next one, and dropped with the project`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip", name: "Flip" }));
      assert.equal(await store.getProjectVisit("owner-1", "project-1"), undefined, "existing data loads without a visit");

      await store.saveProjectVisit({ ownerId: "owner-1", projectId: "project-1", lastViewedAt: at(5) });
      assert.deepEqual(await store.getProjectVisit("owner-1", "project-1"), { ownerId: "owner-1", projectId: "project-1", lastViewedAt: at(5) });
      assert.equal(await store.getProjectVisit("owner-1", "project-2"), undefined);
      assert.equal(await store.getProjectVisit("owner-2", "project-1"), undefined);
      if (reopen) assert.equal((await reopen().getProjectVisit("owner-1", "project-1"))?.lastViewedAt, at(5));

      await store.saveProjectVisit({ ownerId: "owner-1", projectId: "project-1", lastViewedAt: at(9) });
      assert.equal((await store.getProjectVisit("owner-1", "project-1"))?.lastViewedAt, at(9));

      await store.deleteProject("project-1");
      assert.equal(await store.getProjectVisit("owner-1", "project-1"), undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: an agency profile is kept per workspace, saves optimistically and survives a reopen`, async () => {
    const { store, reopen, close } = await open();
    try {
      assert.equal(await store.getAgencyProfile("owner-1"), undefined);
      const profile: AgencyProfile = {
        workspaceId: "owner-1",
        name: "Studio",
        entities: [{ id: "e1", name: "Studio SAS", country: "FR" }],
        stripeConnections: [{ id: "s1", label: "Agency", accountId: "acct_123456", currency: "eur", automaticTax: true }],
        defaults: { legalEntityId: "e1", plans: [{ name: "Pro", monthlyPrice: 19 }] },
        updatedAt: at(1),
        revision: 0,
      };
      const saved = await store.saveAgencyProfile(profile);
      assert.equal(saved.revision, 1);
      assert.deepEqual(await store.getAgencyProfile("owner-1"), saved);
      assert.equal(await store.getAgencyProfile("owner-2"), undefined);
      const second = await store.saveAgencyProfile({ ...saved, name: "Studio 2" });
      assert.equal(second.revision, 2);
      // Saved at a revision someone else already moved past, or created twice: refused.
      await assert.rejects(store.saveAgencyProfile({ ...saved, name: "stale" }), RevisionConflictError);
      await assert.rejects(store.saveAgencyProfile(profile), RevisionConflictError);
      assert.equal((await store.getAgencyProfile("owner-1"))?.name, "Studio 2");
      if (reopen) assert.deepEqual(await reopen().getAgencyProfile("owner-1"), second);
    } finally {
      await close();
    }
  });

  test(`${name}: the owner's team saves optimistically, and every project read carries it while updateProject leaves it alone`, async () => {
    const { store, reopen, close } = await open();
    try {
      assert.equal(await store.getOwnerTeam("owner-1"), undefined);
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip", name: "Flip" }));
      // No seat on any project yet: nothing to build it from.
      assert.equal(await store.getOwnerTeam("owner-1"), undefined);
      assert.deepEqual((await store.getProject("project-1"))?.team, []);

      const team = [{ role: "developer" as const, agentId: "claude-code", model: "claude-sonnet-5" }];
      const saved = await store.saveOwnerTeam({ ownerId: "owner-1", team, updatedAt: at(1), revision: 0 });
      assert.equal(saved.revision, 1);
      assert.deepEqual(await store.getOwnerTeam("owner-1"), saved);
      // Two saves at the same revision: the second is refused.
      const first = await store.saveOwnerTeam({ ...saved, team: [{ role: "developer", agentId: "codex" }], updatedAt: at(2) });
      assert.equal(first.revision, 2);
      await assert.rejects(store.saveOwnerTeam({ ...saved, team: [{ role: "developer", agentId: "simulation" }], updatedAt: at(3) }), RevisionConflictError);
      await assert.rejects(store.saveOwnerTeam({ ownerId: "owner-1", team, updatedAt: at(3), revision: 0 }), RevisionConflictError);
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.team, [{ role: "developer", agentId: "codex" }]);

      const expected = [{ role: "developer", agentId: "codex" }];
      assert.deepEqual((await store.getProject("project-1"))?.team, expected);
      assert.deepEqual((await store.getProjectBySlug("owner-1", "flip"))?.team, expected);
      assert.deepEqual((await store.listProjects("owner-1")).map((project) => project.team), [expected, expected]);

      // A team change through updateProject is not kept: the owner's team is.
      const read = (await store.getProject("project-1"))!;
      await store.updateProject({ ...read, name: "Snapnotes 2", team: [{ role: "developer", agentId: "simulation" }] });
      assert.deepEqual((await store.getProject("project-1"))?.team, expected);
      assert.equal((await store.getOwnerTeam("owner-1"))?.revision, 2);
      if (reopen) assert.deepEqual((await reopen().getProject("project-1"))?.team, expected);
    } finally {
      await close();
    }
  });

  test(`${name}: an owner team without a Business Coach seat reads and saves as it is, one with the seat keeps it, and a stale save is still refused`, async () => {
    const { store, reopen, close } = await open();
    try {
      // A team saved before the Business Coach existed.
      const legacy = [
        { role: "developer" as const, agentId: "claude-code", model: "claude-sonnet-5" },
        { role: "explorer" as const, agentId: "claude", model: "claude.sonnet-5" },
      ];
      const first = await store.saveOwnerTeam({ ownerId: "owner-1", team: legacy, updatedAt: at(1), revision: 0 });
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.team, legacy);
      if (reopen) assert.deepEqual((await reopen().getOwnerTeam("owner-1"))?.team, legacy);
      const resaved = await store.saveOwnerTeam({ ...first, updatedAt: at(2) });
      assert.equal(resaved.revision, 2);
      assert.deepEqual(resaved.team, legacy);

      const coach = { role: "business_coach" as const, agentId: "claude", model: "claude.sonnet-5", effort: "medium" as const };
      const withCoach = await store.saveOwnerTeam({ ...resaved, team: [...legacy, coach], updatedAt: at(3) });
      assert.equal(withCoach.revision, 3);
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.team, [...legacy, coach]);
      if (reopen) assert.deepEqual((await reopen().getOwnerTeam("owner-1"))?.team, [...legacy, coach]);

      // The save before the coach was added is stale now, with or without the seat.
      await assert.rejects(store.saveOwnerTeam({ ...resaved, updatedAt: at(4) }), RevisionConflictError);
      await assert.rejects(store.saveOwnerTeam({ ...resaved, team: [...legacy, { ...coach, agentId: "openai" }], updatedAt: at(4) }), RevisionConflictError);
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.team, [...legacy, coach]);

      // The optional Assistant seat round-trips too, and leaving it out changes no other seat.
      const assistant = { role: "assistant" as const, agentId: "claude", model: "claude.haiku-4-5" };
      const withAssistant = await store.saveOwnerTeam({ ...withCoach, team: [...legacy, coach, assistant], updatedAt: at(5) });
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.team, [...legacy, coach, assistant]);
      const withoutAssistant = await store.saveOwnerTeam({ ...withAssistant, team: [...legacy, coach], updatedAt: at(6) });
      assert.deepEqual(withoutAssistant.team, [...legacy, coach]);
    } finally {
      await close();
    }
  });

  test(`${name}: a seat's instructions are stored with the owner's team and read back on every project`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      const team = [
        { role: "developer" as const, agentId: "claude-code", instructions: "Prefer small commits." },
        { role: "product_owner" as const, agentId: "claude" },
      ];
      const saved = await store.saveOwnerTeam({ ownerId: "owner-1", team, updatedAt: at(1), revision: 0 });
      assert.deepEqual(saved.team, team);
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.team, team);
      assert.deepEqual((await store.getProject("project-1"))?.team, team);
      if (reopen) assert.deepEqual((await reopen().getOwnerTeam("owner-1"))?.team, team);
      await assert.rejects(store.saveOwnerTeam({ ownerId: "owner-1", team: [], updatedAt: at(2), revision: 0 }), RevisionConflictError);
    } finally {
      await close();
    }
  });

  test(`${name}: an owner's first team built from projects without a Business Coach has no seat for it, and takes one when a project had it`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject({ id: "a", slug: "a", updatedAt: at(1), team: [{ role: "developer", agentId: "codex" }] }));
      await store.createProject(makeProject({ id: "b", slug: "b", ownerId: "owner-2", updatedAt: at(1), team: [{ role: "developer", agentId: "codex" }, { role: "business_coach", agentId: "claude", model: "sonnet" }] }));
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.team, [{ role: "developer", agentId: "codex" }]);
      assert.deepEqual((await store.getOwnerTeam("owner-2"))?.team, [
        { role: "developer", agentId: "codex" },
        { role: "business_coach", agentId: "claude", model: "sonnet" },
      ]);
    } finally {
      await close();
    }
  });

  test(`${name}: with no team saved, the owner's first one takes each role's most common seat among their projects, the newest project's on a tie`, async () => {
    const { store, close } = await open();
    try {
      const seat = (role: "developer" | "qa" | "product_owner", agentId: string, model?: string) => ({ role, agentId, ...(model ? { model } : {}) });
      await store.createProject(makeProject({ id: "a", slug: "a", updatedAt: at(1), team: [seat("developer", "claude-code", "claude-sonnet-5"), seat("qa", "openai", "gpt"), seat("product_owner", "claude", "opus")] }));
      await store.createProject(makeProject({ id: "b", slug: "b", updatedAt: at(2), team: [seat("developer", "claude-code", "claude-sonnet-5"), seat("qa", "claude", "sonnet")] }));
      await store.createProject(makeProject({ id: "c", slug: "c", updatedAt: at(3), team: [seat("developer", "codex"), seat("product_owner", "claude", "sonnet")] }));
      await store.createProject(makeProject({ id: "other", slug: "a", ownerId: "owner-2", updatedAt: at(9), team: [seat("developer", "codex")] }));

      const read = await store.getProject("a");
      const expected = [
        // One project each: "c" is the newest.
        seat("product_owner", "claude", "sonnet"),
        // Two projects to one.
        seat("developer", "claude-code", "claude-sonnet-5"),
        // One each: "b" was updated after "a".
        seat("qa", "claude", "sonnet"),
      ];
      assert.deepEqual(read?.team, expected);
      const team = (await store.getOwnerTeam("owner-1"))!;
      assert.deepEqual(team.team, expected);
      assert.equal(team.revision, 1);
      assert.equal(team.updatedAt, at(3));
      // Built once: a project added later does not change it.
      await store.createProject(makeProject({ id: "d", slug: "d", updatedAt: at(4), team: [seat("developer", "codex")] }));
      assert.deepEqual((await store.getOwnerTeam("owner-1"))?.revision, 1);
      assert.deepEqual((await store.listProjects("owner-2"))[0].team, [seat("developer", "codex")]);
    } finally {
      await close();
    }
  });

  test(`${name}: a mission without correctionHistory loads and saves, and a stored history round-trips`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createMission(makeMission(1, { id: "legacy" }));
      const legacy = (await store.getMission("legacy"))!;
      assert.equal(legacy.correctionHistory, undefined);
      const resaved = await store.updateMission({ ...legacy, feedback: ["x"] });
      assert.equal(resaved.correctionHistory, undefined);
      const history = [{ findings: ["a"], headSha: "s1" }, { findings: ["b"] }];
      const withHistory = await store.updateMission({ ...resaved, correctionHistory: history });
      assert.deepEqual(withHistory.correctionHistory, history);
      assert.deepEqual((await store.getMission("legacy"))?.correctionHistory, history);
      // Entries without an answer (older missions) sit beside entries with the developer's answer.
      const answered = [...history, { findings: ["c"], headSha: "s3", answer: "Already met in src/c.ts." }];
      const withAnswer = await store.updateMission({ ...withHistory, correctionHistory: answered });
      assert.deepEqual(withAnswer.correctionHistory, answered);
      assert.deepEqual((await store.getMission("legacy"))?.correctionHistory, answered);
    } finally {
      await close();
    }
  });

  test(`${name}: mission numbers are sequential per project and missions update optimistically`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      assert.deepEqual(
        [await store.allocateMissionNumber("project-1"), await store.allocateMissionNumber("project-1"), await store.allocateMissionNumber("project-2")],
        [1, 2, 1],
      );

      await store.createMission(makeMission(2, { id: "m2" }));
      await store.createMission(makeMission(1, { id: "m1" }));
      await store.createMission(makeMission(1, { id: "other", projectId: "project-2" }));
      assert.deepEqual((await store.listMissions("project-1")).map((mission) => mission.number), [1, 2]);
      assert.equal((await store.getMissionByNumber("project-2", 1))?.id, "other");
      const counts = (await store.countMissionsByStatus(["project-1", "project-2"])).sort((a, b) => a.projectId.localeCompare(b.projectId));
      assert.deepEqual(counts, [
        { projectId: "project-1", status: makeMission(1).status, count: 2 },
        { projectId: "project-2", status: makeMission(1).status, count: 1 },
      ]);
      assert.deepEqual(await store.countMissionsByStatus([]), []);
      // What the scheduled advance reads: only the missions in the given statuses, by number.
      assert.deepEqual((await store.listMissionsInStatuses("project-1", [makeMission(1).status])).map((mission) => mission.number), [1, 2]);
      assert.deepEqual(await store.listMissionsInStatuses("project-1", ["released"]), []);
      assert.deepEqual(await store.listMissionsInStatuses("project-1", []), []);
      // What the scheduled advance looks for: active projects with missions in the given statuses.
      assert.deepEqual((await store.listActiveProjectIdsWithMissionsIn(["inbox"])).sort(), ["project-1", "project-2"]);
      assert.deepEqual(await store.listActiveProjectIdsWithMissionsIn(["testing"]), []);
      assert.deepEqual(await store.listActiveProjectIdsWithMissionsIn([]), []);
      const paused = (await store.getProject("project-2"))!;
      await store.updateProject({ ...paused, status: "paused" });
      assert.deepEqual(await store.listActiveProjectIdsWithMissionsIn(["inbox", "testing"]), ["project-1"]);
      await store.updateProject({ ...(await store.getProject("project-2"))!, status: "active" });
      // What the merge follow-up looks for: only projects holding an autopilot watch that is not suspended.
      assert.deepEqual(await store.listWatchedProjectIdsWithMissionsIn(["inbox"]), []);
      const watch = { sha: "abc", missionId: "m1", missionNumber: 1, prNumber: 7, at: "2026-11-10T10:00:00.000Z" };
      await store.updateProject({ ...(await store.getProject("project-1"))!, autopilot: { watch } });
      assert.deepEqual(await store.listWatchedProjectIdsWithMissionsIn(["inbox"]), ["project-1"]);
      assert.deepEqual(await store.listWatchedProjectIdsWithMissionsIn(["testing"]), []);
      assert.deepEqual(await store.listWatchedProjectIdsWithMissionsIn([]), []);
      await store.updateProject({ ...(await store.getProject("project-1"))!, autopilot: { watch, suspended: { reason: "red", since: "2026-11-10T10:05:00.000Z", decisionId: "d1" } } });
      assert.deepEqual(await store.listWatchedProjectIdsWithMissionsIn(["inbox"]), []);
      await store.updateProject({ ...(await store.getProject("project-1"))!, autopilot: undefined });

      const read = (await store.getMission("m1"))!;
      const saved = await store.updateMission({ ...read, status: "refining" });
      assert.equal(saved.revision, 2);
      assert.equal((await store.getMission("m1"))?.status, "refining");
      await assert.rejects(store.updateMission({ ...read, status: "ready" }), RevisionConflictError);
      await assert.rejects(store.updateMission({ ...makeMission(9), id: "ghost" }), RevisionConflictError);
    } finally {
      await close();
    }
  });

  test(`${name}: open explorations are listed with what the activity badge derives from`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const base = (number: number): Exploration => ({
        id: `e${number}`,
        projectId: "project-1",
        number,
        title: "",
        status: "open",
        messages: [{ id: `q${number}`, author: "human", content: "Could we?", at: at(0) }],
        createdBy: "owner-1",
        createdAt: at(0),
        updatedAt: at(0),
        revision: 1,
      });
      const pending = { runId: "run-1", since: at(1) };
      const analysis = { id: "a1", status: "running", startedAt: at(2), tokenHash: "secret" } as unknown as Exploration["analysis"];
      await store.createExploration({ ...base(1), pending });
      await store.createExploration({ ...base(2), analysis });
      await store.createExploration({ ...base(3), failure: "boom" });
      await store.createExploration(base(4));
      const byNumber = new Map((await store.listOpenExplorations("project-1")).map((item) => [item.number, item]));
      assert.deepEqual(byNumber.get(1)?.pending, pending);
      assert.deepEqual(byNumber.get(2)?.analysis, { status: "running", startedAt: at(2) }, "the analysis' token hash stays out of lists");
      assert.equal(byNumber.get(3)?.failure, "boom");
      const idle = byNumber.get(4)!;
      assert.equal(idle.pending, undefined);
      assert.equal(idle.analysis, undefined);
      assert.equal(idle.failure, undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: the explorations list tells which have a draft, an undecided proposal or an idea`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const base = (number: number): Exploration => ({
        id: `e${number}`,
        projectId: "project-1",
        number,
        title: "",
        status: "open",
        messages: [
          { id: `q${number}`, author: "human", content: "Could we?", at: at(0) },
          { id: `a${number}`, author: "explorer", content: "Yes.", at: at(1) },
        ],
        createdBy: "owner-1",
        createdAt: at(0),
        updatedAt: at(1),
        revision: 1,
      });
      const draft = { title: "t", request: "r", acceptanceCriteria: [], impactedAreas: [], outOfScope: [], at: at(2) };
      const proposed = base(2);
      proposed.messages[1] = { ...proposed.messages[1], proposal: { question: "Which?", angles: [] } };
      const decided = base(3);
      decided.messages[1] = { ...decided.messages[1], proposal: { question: "Which?", angles: [], outcome: "declined" } };
      await store.createExploration({ ...base(1), draft });
      await store.createExploration(proposed);
      await store.createExploration(decided);
      await store.createExploration(base(4));
      await store.createExploration(base(5));
      await store.createIdea({ id: "i5", projectId: "project-1", title: "Idea", summary: "S", status: "saved", exploration: { id: "e5", number: 5 }, createdBy: "owner-1", createdAt: at(3), updatedAt: at(3) });

      const byNumber = new Map((await store.listOpenExplorations("project-1")).map((item) => [item.number, item]));
      assert.equal(byNumber.get(1)?.hasDraft, true);
      assert.equal(byNumber.get(2)?.messages[1].proposal?.outcome, undefined);
      assert.ok(byNumber.get(2)?.messages[1].proposal, "an undecided proposal is listed");
      assert.equal(byNumber.get(3)?.messages[1].proposal?.outcome, "declined");
      assert.equal(byNumber.get(5)?.keptAsIdea, true);
      const plain = byNumber.get(4)!;
      assert.equal(plain.hasDraft, undefined);
      assert.equal(plain.keptAsIdea, undefined, "stored without a draft, proposal or idea: no next action");
      assert.equal(plain.messages[1].proposal, undefined);
      for (const number of [1, 2, 3]) assert.equal(byNumber.get(number)?.keptAsIdea, undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: explorations are numbered apart from missions, listed newest first and update optimistically`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      assert.equal(await store.allocateMissionNumber("project-1"), 1);
      const numbers = [await store.allocateExplorationNumber("project-1"), await store.allocateExplorationNumber("project-1")];
      assert.deepEqual(numbers, [1, 2]);
      const exploration = (number: number): Exploration => ({
        id: `e${number}`,
        projectId: "project-1",
        number,
        title: "",
        status: "open",
        messages: [{ id: `q${number}`, author: "human", content: "Could we?", at: at(0) }],
        createdBy: "owner-1",
        createdAt: at(0),
        updatedAt: at(0),
        revision: 1,
      });
      await store.createExploration(exploration(1));
      await store.createExploration(exploration(2));
      await assert.rejects(store.createExploration({ ...exploration(1), id: "dup" }));
      assert.deepEqual((await store.listExplorations("project-1")).map((item) => item.number), [2, 1]);
      const [listed] = await store.listOpenExplorations("project-1");
      assert.deepEqual(
        { id: listed.id, number: listed.number, title: listed.title, status: listed.status, updatedAt: listed.updatedAt, messages: listed.messages },
        { id: "e2", number: 2, title: "", status: "open", updatedAt: at(0), messages: [{ author: "human", content: "Could we?" }] },
        "only what a list shows",
      );
      assert.equal(listed.mission, undefined);

      const read = (await store.getExplorationByNumber("project-1", 1))!;
      const saved = await store.updateExploration({ ...read, status: "archived" });
      assert.equal(saved.revision, 2);
      assert.equal((await store.getExplorationByNumber("project-1", 1))?.status, "archived");
      assert.deepEqual((await store.listOpenExplorations("project-1")).map((item) => item.number), [2], "an archived exploration is no longer open");
      assert.deepEqual(await store.listOpenExplorations("project-2"), []);
      await store.createExploration({ ...exploration(3), mission: { id: "m1", number: 1 } });
      await store.createExploration(exploration(4));
      assert.deepEqual(await store.countOpenExplorations(["project-1", "project-2"]), [{ projectId: "project-1", count: 2 }], "open ones without a mission, by project");
      assert.deepEqual(await store.countOpenExplorations([]), []);
      await assert.rejects(store.updateExploration({ ...read, title: "stale" }), RevisionConflictError);
      assert.equal(await store.getExplorationByNumber("project-1", 7), undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: an exploration is deleted with its analysis's progress, unless it became a mission or an idea points to it`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const exploration = (number: number, overrides: Partial<Exploration> = {}): Exploration => ({
        id: `e${number}`,
        projectId: "project-1",
        number,
        title: "",
        status: "open",
        messages: [],
        createdBy: "owner-1",
        createdAt: at(0),
        updatedAt: at(0),
        revision: 1,
        ...overrides,
      });
      await store.createExploration(exploration(1));
      await store.createExploration(exploration(2, { status: "converted", mission: { id: "m1", number: 1 } }));
      await store.createExploration(exploration(3));
      await store.createExploration(exploration(4));
      await store.createExploration(exploration(5, { status: "archived" }));
      await store.createMission(makeMission(2, { exploration: { id: "e3", number: 3 } }));
      await store.createIdea({ id: "i4", projectId: "project-1", title: "Idea", summary: "S", status: "saved", exploration: { id: "e4", number: 4 }, createdBy: "owner-1", createdAt: at(1), updatedAt: at(1) });
      await store.saveAnalysisProgress({ explorationId: "e1", dispatchId: "a1-0badcafe", startedAt: at(1), updatedAt: at(1), lines: 2, plan: [], recent: [], counts: { tools: 1, commands: 0, failedCommands: 0, files: [] }, creating: {} });

      assert.equal(await store.deleteExploration("e1"), true);
      assert.equal(await store.getExploration("e1"), undefined);
      assert.equal(await store.getAnalysisProgress("e1"), undefined);
      assert.equal(await store.deleteExploration("e1"), false, "already gone");
      assert.equal(await store.deleteExploration("e2"), false, "converted to a mission");
      assert.equal(await store.deleteExploration("e3"), false, "a mission names it");
      assert.equal(await store.deleteExploration("e4"), false, "kept as an idea");
      assert.equal(await store.deleteExploration("e5"), true, "set aside, it can go");
      assert.deepEqual((await store.listExplorations("project-1")).map((item) => item.number), [4, 3, 2]);
      assert.deepEqual((await store.listExplorationListings(["project-1"])).map((item) => item.number).sort(), [2, 3, 4]);
      assert.deepEqual(await store.countOpenExplorations(["project-1"]), [{ projectId: "project-1", count: 2 }]);
    } finally {
      await close();
    }
  });

  test(`${name}: a mission is deleted with its decisions and activity, unless it has merged code or a release holds it`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createMission(makeMission(1, { status: "review" }));
      await store.createMission(makeMission(2, { status: "merged" }));
      await store.createMission(makeMission(3, { status: "review", pullRequest: { number: 3, url: "u", branch: "b", title: "t", state: "merged", draft: false } as never }));
      await store.createMission(makeMission(4, { status: "review", releaseId: "r1" }));
      await store.createMission(makeMission(5, { status: "review" }));
      await store.createRelease({ id: "r2", projectId: "project-1", version: "0.2.0", status: "planned", missionIds: ["mission-5"], revision: 0, createdAt: at(0) });
      await store.saveDecision({ id: "d1", projectId: "project-1", missionId: "mission-1", kind: "clarification", question: "?", options: [], allowFreeText: true, status: "open", createdAt: at(1) });
      await store.saveDecision({ id: "d2", projectId: "project-1", missionId: "mission-2", kind: "clarification", question: "?", options: [], allowFreeText: true, status: "open", createdAt: at(1) });
      await store.appendActivity({ id: "a1", projectId: "project-1", missionId: "mission-1", actor: "kairen", message: "a1", tone: "info", at: at(2) });
      await store.appendActivity({ id: "a2", projectId: "project-1", actor: "kairen", message: "a2", tone: "info", at: at(2) });

      assert.equal(await store.deleteMission("mission-1"), true);
      assert.equal(await store.getMission("mission-1"), undefined);
      assert.equal(await store.getDecision("d1"), undefined);
      assert.deepEqual((await store.listActivity(["project-1"])).map((activity) => activity.id), ["a2"]);
      assert.equal(await store.deleteMission("mission-1"), false, "already gone");
      assert.equal(await store.deleteMission("mission-2"), false, "merged");
      assert.equal(await store.deleteMission("mission-3"), false, "its pull request is merged");
      assert.equal(await store.deleteMission("mission-4"), false, "in a release");
      assert.equal(await store.deleteMission("mission-5"), false, "a release holds it");
      assert.ok(await store.getDecision("d2"));
      assert.deepEqual((await store.listMissions("project-1")).map((mission) => mission.number), [2, 3, 4, 5]);
    } finally {
      await close();
    }
  });

  test(`${name}: explorations of several projects are listed together, whatever their status, latest activity first`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "two" }));
      await store.createProject(makeProject({ id: "project-3", slug: "three", ownerId: "owner-2" }));
      const exploration = (id: string, projectId: string, number: number, minutes: number, overrides: Partial<Exploration> = {}): Exploration => ({
        id,
        projectId,
        number,
        title: id,
        status: "open",
        messages: [
          { id: `q-${id}`, author: "human", content: "Could we?", at: at(0) },
          { id: `a-${id}`, author: "explorer", content: "Yes.", at: at(1) },
        ],
        createdBy: "owner-1",
        createdAt: at(0),
        updatedAt: at(minutes),
        revision: 1,
        ...overrides,
      });
      await store.createExploration(exploration("old", "project-1", 1, 1, { status: "archived" }));
      await store.createExploration(exploration("newest", "project-2", 1, 9));
      await store.createExploration(exploration("middle", "project-1", 2, 5, { status: "converted", mission: { id: "m1", number: 3 } }));
      await store.createExploration(exploration("foreign", "project-3", 1, 7));
      await store.createIdea({ id: "i1", projectId: "project-2", title: "Idea", summary: "S", status: "saved", exploration: { id: "newest", number: 1 }, createdBy: "owner-1", createdAt: at(10), updatedAt: at(10) });

      const listed = await store.listExplorationListings(["project-1", "project-2"]);
      assert.deepEqual(listed.map((item) => item.id), ["newest", "middle", "old"], "every status, other owners' projects left out, latest activity first");
      assert.deepEqual(listed.map((item) => item.projectId), ["project-2", "project-1", "project-1"]);
      assert.equal(listed[0].keptAsIdea, true);
      assert.equal(listed[1].keptAsIdea, undefined);
      assert.deepEqual(listed[1].mission, { id: "m1", number: 3 });
      assert.deepEqual(listed[0].messages, [{ author: "human", content: "Could we?" }, { author: "explorer", content: "Yes." }]);
      assert.deepEqual(await store.listExplorationListings([]), []);
      assert.deepEqual((await store.listExplorationListings(["project-3"])).map((item) => item.id), ["foreign"]);
    } finally {
      await close();
    }
  });

  test(`${name}: an app connection is created once, replaced only from the refresh token it holds, and removed by its owner alone`, async () => {
    const { store, close } = await open();
    try {
      const connection: AppConnection = { id: "c1", ownerId: "ada", app: "Claude", clientHash: "client", accessHash: "a1", accessExpiresAt: at(2), refreshHash: "r1", refreshedAt: at(1), createdAt: at(1) };
      assert.equal(await store.createAppConnection(connection), true);
      assert.equal(await store.createAppConnection({ ...connection, ownerId: "bob" }), false);
      await store.createAppConnection({ ...connection, id: "c2", createdAt: at(3) });
      assert.deepEqual((await store.listAppConnections("ada")).map(({ id }) => id), ["c2", "c1"]);
      assert.deepEqual(await store.listAppConnections("bob"), []);
      assert.equal(await store.updateAppConnection({ ...connection, refreshHash: "r2" }, "r1"), true);
      assert.equal(await store.updateAppConnection({ ...connection, refreshHash: "r3" }, "r1"), false);
      assert.equal((await store.getAppConnection("c1"))?.refreshHash, "r2");
      assert.equal(await store.deleteAppConnection("bob", "c1"), false);
      assert.equal(await store.deleteAppConnection("ada", "c1"), true);
      assert.equal(await store.getAppConnection("c1"), undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: a role's runs on missions carry the articles they recorded, oldest first, across the projects asked for`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      const run: AgentRun = { id: "r1", projectId: "project-1", missionId: "m1", role: "developer", agentId: "claude-code", status: "succeeded", activity: "Building", startedAt: at(3), articles: [{ id: "a1", version: at(1) }] };
      await store.saveRun(run);
      await store.saveRun({ ...run, id: "r2", projectId: "project-2", missionId: "m2", startedAt: at(2), articles: undefined });
      await store.saveRun({ ...run, id: "r3", role: "qa" });
      await store.saveRun({ ...run, id: "r4", missionId: undefined });
      assert.deepEqual(await store.listArticleRuns(["project-1", "project-2"], "developer"), [
        { missionId: "m2", startedAt: at(2), articles: [] },
        { missionId: "m1", startedAt: at(3), articles: [{ id: "a1", version: at(1) }] },
      ]);
      assert.deepEqual((await store.listArticleRuns(["project-2"], "developer")).map((entry) => entry.missionId), ["m2"]);
      assert.deepEqual(await store.listArticleRuns([], "developer"), []);
    } finally {
      await close();
    }
  });

  test(`${name}: runs, activity and decisions are listed newest first and filtered`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      const run: AgentRun = { id: "r1", projectId: "project-1", missionId: "m1", role: "product_owner", agentId: "simulation", status: "running", activity: "Refining", startedAt: at(1) };
      await store.saveRun(run);
      await store.saveRun({ ...run, id: "r2", missionId: "m2", startedAt: at(2) });
      await store.saveRun({ ...run, status: "succeeded", finishedAt: at(3) });
      assert.deepEqual((await store.listRuns("project-1")).map((entry) => [entry.id, entry.status]), [["r2", "running"], ["r1", "succeeded"]]);
      assert.deepEqual((await store.listRuns("project-1", { missionId: "m1" })).map((entry) => entry.id), ["r1"]);
      const usage = { calls: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5, unpricedCalls: 0 };
      await store.saveRun({ ...run, id: "r3", missionId: undefined, role: "coordinator", agentId: "claude", model: "claude.sonnet-5", startedAt: at(4), usage });
      await store.saveRun({ ...run, id: "r4", projectId: "project-2", startedAt: at(4), usage });
      assert.deepEqual(await store.listRunUsage("project-1"), [
        { missionId: undefined, role: "coordinator", agentId: "claude", model: "claude.sonnet-5", startedAt: at(4), finishedAt: undefined, status: undefined, usage },
      ]);
      await store.saveRun({ ...run, id: "r3", missionId: undefined, role: "coordinator", agentId: "claude", model: "claude.sonnet-5", startedAt: at(4), usage, status: "failed", finishedAt: at(5) });
      await store.saveRun({ ...run, id: "r5", role: "qa", agentId: "claude", startedAt: at(5), usage, status: "succeeded", finishedAt: at(6) });
      const finished = (await store.listRunUsage("project-1")).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      assert.deepEqual(
        finished.map((entry) => [entry.role, entry.finishedAt, entry.status]),
        [
          ["coordinator", at(5), "failed"],
          ["qa", at(6), "succeeded"],
        ],
      );

      const activity = (id: string, projectId: string, missionId?: string): Activity => ({ id, projectId, missionId, actor: "kairen", message: id, tone: "info", at: at(5) });
      await store.appendActivity(activity("a1", "project-1", "m1"));
      await store.appendActivity(activity("a2", "project-2"));
      await store.appendActivity(activity("a3", "project-1"));
      assert.deepEqual((await store.listActivity(["project-1", "project-2"])).map((entry) => entry.id), ["a3", "a2", "a1"]);
      assert.deepEqual((await store.listActivity(["project-1"], { limit: 1 })).map((entry) => entry.id), ["a3"]);
      assert.deepEqual((await store.listActivity(["project-1"], { missionId: "m1" })).map((entry) => entry.id), ["a1"]);
      assert.deepEqual(await store.listActivity([]), []);

      const decision: Decision = { id: "d1", projectId: "project-1", missionId: "m1", kind: "clarification", question: "?", options: [], allowFreeText: true, status: "open", createdAt: at(1) };
      await store.saveDecision(decision);
      await store.saveDecision({ ...decision, id: "d2", projectId: "project-2", missionId: undefined, createdAt: at(2) });
      assert.deepEqual((await store.listDecisions(["project-1", "project-2"], { status: "open" })).map((entry) => entry.id), ["d2", "d1"]);
      await store.saveDecision({ ...decision, status: "resolved", answer: { text: "yes" }, resolvedAt: at(3) });
      assert.deepEqual((await store.listDecisions(["project-1"], { status: "open" })).map((entry) => entry.id), []);
      assert.deepEqual((await store.listDecisions(["project-1"], { missionId: "m1" })).map((entry) => entry.status), ["resolved"]);
      assert.equal((await store.getDecision("d1"))?.answer?.text, "yes");
    } finally {
      await close();
    }
  });

  test(`${name}: releases are listed newest first and update optimistically`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const release: Release = { id: "rel1", projectId: "project-1", version: "0.2.0", status: "released", missionIds: ["m1"], createdAt: at(1), revision: 1 };
      await store.createRelease(release);
      await store.createRelease({ ...release, id: "rel2", version: "0.3.0", status: "planned", createdAt: at(2) });
      assert.deepEqual((await store.listReleases("project-1")).map((entry) => entry.version), ["0.3.0", "0.2.0"]);
      const read = (await store.getRelease("rel2"))!;
      assert.equal((await store.updateRelease({ ...read, missionIds: ["m2"] })).revision, 2);
      await assert.rejects(store.updateRelease(read), RevisionConflictError);
    } finally {
      await close();
    }
  });

  test(`${name}: an idea launches at most one mission`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createMission(makeMission(1, { id: "m1", idea: { id: "idea-1", launch: "launch-1" } }));
      await assert.rejects(store.createMission(makeMission(2, { id: "m2", idea: { id: "idea-1", launch: "launch-2" } })), DuplicateIdeaMissionError);
      await store.createMission(makeMission(3, { id: "m3", idea: { id: "idea-2", launch: "launch-3" } }));
      await store.createMission(makeMission(4, { id: "m4" }));
      await store.createMission(makeMission(5, { id: "m5" }));
      assert.deepEqual((await store.listMissions("project-1")).map((mission) => mission.id), ["m1", "m3", "m4", "m5"]);
    } finally {
      await close();
    }
  });

  test(`${name}: audit runs are kept, listed newest first per project and per auditor, and go with their project`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "other" }));
      const auditRun = (id: string, projectId: string, role: AuditRun["role"], minutes: number): AuditRun => ({
        id,
        projectId,
        role,
        agentId: "claude",
        model: "claude.sonnet-5",
        verdict: "block",
        summary: "One P1 finding.",
        humanDecisions: ["Which markets does the product target?"],
        findings: { P0: 0, P1: 1, P2: 0, P3: 2 },
        createdItemIds: ["item-1"],
        duplicates: 1,
        filesRead: ["src/app/api/route.ts"],
        createdAt: at(minutes),
      });
      await store.saveAuditRun(auditRun("audit-1", "project-1", "ciso", 1));
      await store.saveAuditRun(auditRun("audit-2", "project-1", "dpo", 2));
      await store.saveAuditRun(auditRun("audit-3", "project-1", "ciso", 3));
      await store.saveAuditRun(auditRun("audit-4", "project-2", "ciso", 4));
      assert.deepEqual(await store.listAuditRuns("project-1", { role: "ciso" }), [auditRun("audit-3", "project-1", "ciso", 3), auditRun("audit-1", "project-1", "ciso", 1)]);
      assert.deepEqual((await store.listAuditRuns("project-1")).map((run) => run.id), ["audit-3", "audit-2", "audit-1"]);
      assert.deepEqual((await store.listAuditRuns("project-1", { role: "dpo", limit: 1 })).map((run) => run.id), ["audit-2"]);
      if (reopen) assert.deepEqual((await reopen().listAuditRuns("project-1")).map((run) => run.id), ["audit-3", "audit-2", "audit-1"]);

      await store.deleteProject("project-1");
      assert.deepEqual(await store.listAuditRuns("project-1"), []);
      assert.deepEqual((await store.listAuditRuns("project-2")).map((run) => run.id), ["audit-4"]);
    } finally {
      await close();
    }
  });

  test(`${name}: Business Coach runs are kept with their actions, listed newest first per project, and go with their project`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "other" }));
      const coachRun = (id: string, projectId: string, minutes: number): CoachRun => ({
        id,
        projectId,
        agentId: "claude",
        model: "claude.sonnet-5",
        summary: "$12.50 spent, nothing earned yet.",
        spentUsd: 12.5,
        noRevenue: true,
        actions: [
          { rank: 1, kind: "commercial", title: "Call ten designers", rationale: "They are the target.", estimatedMonthlyRevenueUsd: 900 },
          { rank: 2, kind: "technical", title: "Add checkout", rationale: "Nobody can pay.", estimatedMonthlyRevenueUsd: 500, unblocksSelling: "Payment" },
          { rank: 3, kind: "commercial", title: "Publish a price", rationale: "Anchor it.", estimatedMonthlyRevenueUsd: 200 },
        ],
        createdAt: at(minutes),
      });
      await store.saveCoachRun(coachRun("coach-1", "project-1", 1));
      await store.saveCoachRun(coachRun("coach-2", "project-1", 2));
      await store.saveCoachRun(coachRun("coach-3", "project-2", 3));
      assert.deepEqual(await store.listCoachRuns("project-1"), [coachRun("coach-2", "project-1", 2), coachRun("coach-1", "project-1", 1)]);
      assert.deepEqual((await store.listCoachRuns("project-1", { limit: 1 })).map((run) => run.id), ["coach-2"]);
      if (reopen) assert.deepEqual((await reopen().listCoachRuns("project-1")).map((run) => run.id), ["coach-2", "coach-1"]);

      await store.deleteProject("project-1");
      assert.deepEqual(await store.listCoachRuns("project-1"), []);
      assert.deepEqual((await store.listCoachRuns("project-2")).map((run) => run.id), ["coach-3"]);
    } finally {
      await close();
    }
  });

  test(`${name}: deleteProject removes the project and everything under it, leaving other projects alone`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      await store.allocateMissionNumber("project-1");
      await store.createMission(makeMission(1, { id: "m1" }));
      await store.allocateMissionNumber("project-2");
      await store.createMission(makeMission(1, { id: "other", projectId: "project-2" }));
      await store.saveRun({ id: "r1", projectId: "project-1", missionId: "m1", role: "developer", agentId: "simulation", status: "running", activity: "Building", startedAt: at(1) });
      await store.appendActivity({ id: "a1", projectId: "project-1", missionId: "m1", actor: "human", message: "hi", tone: "info", at: at(1) });
      await store.saveDecision({ id: "d1", projectId: "project-1", missionId: "m1", kind: "clarification", question: "?", options: [], allowFreeText: true, status: "open", createdAt: at(1) });
      await store.createRelease({ id: "rel1", projectId: "project-1", version: "0.2.0", status: "planned", missionIds: ["m1"], createdAt: at(1), revision: 1 });
      await store.saveRunnerProgress({ missionId: "m1", dispatchId: "m1-abc", startedAt: at(1), updatedAt: at(1), lines: 1, plan: [], recent: [], counts: { tools: 0, commands: 0, failedCommands: 0, files: [] }, creating: {} });

      await store.deleteProject("project-1");

      assert.equal(await store.getProject("project-1"), undefined);
      assert.deepEqual(await store.listMissions("project-1"), []);
      assert.equal(await store.getMission("m1"), undefined);
      assert.deepEqual(await store.listRuns("project-1"), []);
      assert.deepEqual(await store.listActivity(["project-1"]), []);
      assert.deepEqual(await store.listDecisions(["project-1"]), []);
      assert.deepEqual(await store.listReleases("project-1"), []);
      assert.equal(await store.getRunnerProgress("m1"), undefined);

      // project-2 is untouched.
      assert.ok(await store.getProject("project-2"));
      assert.equal((await store.getMissionByNumber("project-2", 1))?.id, "other");

      // Deleting an id that does not (or no longer) exists is a no-op.
      await store.deleteProject("project-1");
      await store.deleteProject("never-existed");
    } finally {
      await close();
    }
  });

  test(`${name}: a project's deliverables are replaced as a whole, scoped to the project, and go with it`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      const deliverable = (id: string, projectId: string, numbers: number[]): Deliverable => ({
        id,
        projectId,
        name: `Deliverable ${id}`,
        summary: "Summary",
        missionNumbers: numbers,
        source: "mission",
        createdAt: at(0),
        updatedAt: at(0),
      });
      assert.deepEqual(await store.listDeliverables("project-1"), []);
      await store.replaceDeliverables("project-1", [deliverable("d2", "project-1", [4]), deliverable("d1", "project-1", [1, 2])]);
      await store.replaceDeliverables("project-2", [deliverable("d3", "project-2", [1])]);
      assert.deepEqual((await store.listDeliverables("project-1")).map((entry) => entry.id), ["d1", "d2"]);

      await store.replaceDeliverables("project-1", [{ ...deliverable("d2", "project-1", [4]), name: "Renamed", namePinned: true, membersPinned: true, excludedNumbers: [2, 3] }]);
      const stored = await store.listDeliverables("project-1");
      assert.deepEqual(stored.map((entry) => [entry.id, entry.name, entry.namePinned]), [["d2", "Renamed", true]]);
      assert.deepEqual(stored[0].excludedNumbers, [2, 3]);
      assert.equal((await store.listDeliverables("project-2")).length, 1);

      await store.deleteProject("project-1");
      assert.deepEqual(await store.listDeliverables("project-1"), []);
      assert.equal((await store.listDeliverables("project-2")).length, 1);
    } finally {
      await close();
    }
  });

  test(`${name}: a deliverable's release flag is stored, removed, and a deliverable without one loads and saves unchanged`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const plain: Deliverable = { id: "d1", projectId: "project-1", name: "Checkout", summary: "Summary", missionNumbers: [1], source: "mission", createdAt: at(0), updatedAt: at(0) };
      await store.replaceDeliverables("project-1", [plain]);
      const [loaded] = await store.listDeliverables("project-1");
      assert.deepEqual(loaded, plain);
      assert.equal("releaseFlag" in loaded, false);
      await store.replaceDeliverables("project-1", [loaded]);
      assert.deepEqual(await store.listDeliverables("project-1"), [plain]);

      await store.replaceDeliverables("project-1", [{ ...plain, releaseFlag: "diagnose-flow" }]);
      assert.equal((await store.listDeliverables("project-1"))[0].releaseFlag, "diagnose-flow");
      await store.replaceDeliverables("project-1", [plain]);
      assert.deepEqual(await store.listDeliverables("project-1"), [plain]);
    } finally {
      await close();
    }
  });

  test(`${name}: a project's patch release cadence is read back after a save, a project without one reads as every merge, and a stale save changes nothing`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const legacy = (await store.getProject("project-1"))!;
      assert.equal("patchReleaseCadence" in legacy.settings, false);
      assert.equal(patchReleaseCadenceOf(legacy), "every-merge");

      const saved = await store.updateProject({ ...legacy, settings: { ...legacy.settings, patchReleaseCadence: "weekly" } });
      assert.equal((await store.getProject("project-1"))?.settings.patchReleaseCadence, "weekly");
      assert.equal((await store.getProjectBySlug("owner-1", "snapnotes"))?.settings.patchReleaseCadence, "weekly");
      assert.equal((await store.listProjects("owner-1"))[0].settings.patchReleaseCadence, "weekly");

      await assert.rejects(store.updateProject({ ...legacy, settings: { ...legacy.settings, patchReleaseCadence: "daily" } }), RevisionConflictError);
      const stored = (await store.getProject("project-1"))!;
      assert.equal(stored.revision, saved.revision);
      assert.equal(stored.settings.patchReleaseCadence, "weekly");

      await store.createProject(makeProject({ id: "project-2", slug: "daily", settings: { ...legacy.settings, patchReleaseCadence: "daily" } }));
      assert.equal((await store.getProject("project-2"))?.settings.patchReleaseCadence, "daily");
    } finally {
      await close();
    }
  });

  test(`${name}: an idea session is created open with no messages, and reads back after a reload with its messages in order`, async () => {
    const { store, reopen, close } = await open();
    try {
      const session: IdeaSession = { id: "session-1", ownerId: "owner-1", title: "Un CRM pour artisans", messages: [], status: "en_cours", createdAt: at(1), updatedAt: at(1) };
      await store.createIdeaSession(session);
      await assert.rejects(store.createIdeaSession(session));
      assert.deepEqual(await store.getIdeaSession("owner-1", "session-1"), session);

      const messages = [
        { id: "m-1", author: "human" as const, content: "Voici mon idée.", createdAt: at(2) },
        { id: "m-2", author: "ren" as const, content: "Pour qui, d'abord ?", createdAt: at(3) },
        { id: "m-3", author: "human" as const, content: "Les plombiers.", createdAt: at(4) },
      ];
      for (const message of messages) assert.equal(await store.appendIdeaSessionMessage("owner-1", "session-1", message), true);

      const reloaded = reopen?.() ?? store;
      const read = await reloaded.getIdeaSession("owner-1", "session-1");
      assert.deepEqual(read, { ...session, messages, updatedAt: at(4) });
      assert.deepEqual(read?.messages.map((message) => message.id), ["m-1", "m-2", "m-3"]);
    } finally {
      await close();
    }
  });

  test(`${name}: an idea session is scoped to its owner, listed most recently updated first, updated and deleted`, async () => {
    const { store, close } = await open();
    try {
      const base = { messages: [], status: "en_cours" as const };
      await store.createIdeaSession({ ...base, id: "s-1", ownerId: "owner-1", title: "One", createdAt: at(1), updatedAt: at(1) });
      await store.createIdeaSession({ ...base, id: "s-2", ownerId: "owner-1", title: "Two", createdAt: at(2), updatedAt: at(2) });
      await store.createIdeaSession({ ...base, id: "s-3", ownerId: "owner-2", title: "Other", createdAt: at(3), updatedAt: at(3) });

      assert.equal(await store.getIdeaSession("owner-2", "s-1"), undefined);
      assert.equal(await store.getIdeaSession("owner-1", "missing"), undefined);
      assert.equal(await store.appendIdeaSessionMessage("owner-2", "s-1", { id: "m", author: "human", content: "x", createdAt: at(5) }), false);
      assert.equal(await store.updateIdeaSession("owner-2", "s-1", { status: "archivée" }, at(5)), false);
      assert.equal(await store.deleteIdeaSession("owner-2", "s-1"), false);
      assert.deepEqual((await store.getIdeaSession("owner-1", "s-1"))?.messages, []);

      assert.deepEqual((await store.listIdeaSessions("owner-1")).map((session) => session.id), ["s-2", "s-1"]);
      assert.equal(await store.updateIdeaSession("owner-1", "s-1", { status: "lancée" }, at(6)), true);
      const updated = await store.getIdeaSession("owner-1", "s-1");
      assert.equal(updated?.status, "lancée");
      assert.equal(updated?.title, "One");
      assert.equal(updated?.updatedAt, at(6));
      assert.deepEqual((await store.listIdeaSessions("owner-1")).map((session) => session.id), ["s-1", "s-2"]);
      assert.deepEqual((await store.listIdeaSessions("owner-2")).map((session) => session.id), ["s-3"]);

      assert.equal(await store.deleteIdeaSession("owner-1", "s-1"), true);
      assert.equal(await store.getIdeaSession("owner-1", "s-1"), undefined);
      assert.equal(await store.deleteIdeaSession("owner-1", "s-1"), false);
    } finally {
      await close();
    }
  });

  const drawing = (id: string, screen: string, minute: number, overrides: Partial<MockupVersionDraft> = {}): MockupVersionDraft => ({
    id,
    ownerId: "owner-1",
    conversationId: "session-1",
    screen,
    title: `${screen} (${id})`,
    html: `<main>${id}</main>`,
    width: 390,
    height: 844,
    createdAt: at(minute),
    ...overrides,
  });

  test(`${name}: a second drawing of a screen is its v2, linked to v1, and both stay readable under the same screen name after a reload`, async () => {
    const { store, reopen, close } = await open();
    try {
      const v1 = await store.saveMockupVersion(drawing("m-1", "Accueil", 1));
      assert.deepEqual({ version: v1.version, parent: v1.parentVersionId, retained: v1.retained, screenKey: v1.screenKey }, { version: 1, parent: undefined, retained: false, screenKey: "accueil" });
      const v2 = await store.saveMockupVersion(drawing("m-2", " accueil ", 2, { html: "<main>plus sobre</main>" }));
      assert.equal(v2.version, 2);
      assert.equal(v2.parentVersionId, "m-1");
      const other = await store.saveMockupVersion(drawing("m-3", "Réglages", 3));
      assert.equal(other.version, 1);
      // Another conversation and another owner number their own screens.
      assert.equal((await store.saveMockupVersion(drawing("m-4", "Accueil", 4, { conversationId: "session-2" }))).version, 1);
      assert.equal((await store.saveMockupVersion(drawing("m-5", "Accueil", 5, { ownerId: "owner-2" }))).version, 1);
      await assert.rejects(store.saveMockupVersion(drawing("m-1", "Accueil", 6)));

      const reloaded = reopen?.() ?? store;
      const screens = await reloaded.listMockupScreens("owner-1", "session-1");
      assert.deepEqual(screens.map((screen) => [screen.screenKey, screen.versions.map((version) => `${version.id} v${version.version}`)]), [
        ["accueil", ["m-1 v1", "m-2 v2"]],
        ["réglages", ["m-3 v1"]],
      ]);
      assert.equal((await reloaded.getMockupVersion("owner-1", "m-1"))?.html, "<main>m-1</main>");
      assert.equal((await reloaded.getMockupVersion("owner-1", "m-2"))?.html, "<main>plus sobre</main>");
      assert.equal(await reloaded.getMockupVersion("owner-2", "m-1"), undefined);
      assert.deepEqual((await reloaded.listMockupScreens("owner-2", "session-1")).flatMap((screen) => screen.versions.map((version) => version.id)), ["m-5"]);
      assert.deepEqual(await reloaded.listMockupScreens("owner-1", "session-3"), []);
    } finally {
      await close();
    }
  });

  test(`${name}: retaining a version survives a reload, releases the screen's previous one, and a stale revision conflicts`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.saveMockupVersion(drawing("m-1", "Accueil", 1));
      await store.saveMockupVersion(drawing("m-2", "Accueil", 2));
      await store.saveMockupVersion(drawing("m-3", "Réglages", 3));

      const first = await store.setMockupRetained("owner-1", "m-1", true, 0);
      assert.equal(first?.retainedVersionId, "m-1");
      assert.equal(first?.revision, 1);
      assert.equal((await store.setMockupRetained("owner-1", "m-3", true, 0))?.retainedVersionId, "m-3");

      let reloaded = reopen?.() ?? store;
      assert.equal((await reloaded.getMockupVersion("owner-1", "m-1"))?.retained, true);
      const retainedIds = async (target: ControlStore) =>
        (await target.listMockupScreens("owner-1", "session-1")).flatMap((screen) => screen.versions.filter((version) => version.retained).map((version) => version.id));
      assert.deepEqual(await retainedIds(reloaded), ["m-1", "m-3"]);

      // Retaining v2 releases v1: one retained version per screen; the other screen keeps its own.
      const second = await reloaded.setMockupRetained("owner-1", "m-2", true, 1);
      assert.deepEqual(second?.versions.map((version) => [version.id, version.retained]), [["m-1", false], ["m-2", true]]);
      reloaded = reopen?.() ?? reloaded;
      assert.deepEqual(await retainedIds(reloaded), ["m-2", "m-3"]);
      assert.equal((await reloaded.getMockupVersion("owner-1", "m-1"))?.retained, false);

      // A page loaded before that change cannot overwrite it.
      await assert.rejects(reloaded.setMockupRetained("owner-1", "m-1", true, 1), RevisionConflictError);
      await assert.rejects(reloaded.setMockupRetained("owner-1", "m-1", true, 0), RevisionConflictError);
      assert.deepEqual(await retainedIds(reloaded), ["m-2", "m-3"]);

      // Releasing a version that is not the retained one leaves the retained one.
      assert.equal((await reloaded.setMockupRetained("owner-1", "m-1", false, 2))?.retainedVersionId, "m-2");
      const released = await reloaded.setMockupRetained("owner-1", "m-2", false, 3);
      assert.equal(released?.retainedVersionId, undefined);
      assert.deepEqual(await retainedIds(reloaded), ["m-3"]);

      assert.equal(await reloaded.setMockupRetained("owner-2", "m-1", true, 0), undefined);
      assert.equal(await reloaded.setMockupRetained("owner-1", "missing", true, 0), undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: ideas are listed newest first across the given projects, apart from missions, and go with their project`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      await store.createProject(makeProject({ id: "project-3", slug: "other", ownerId: "owner-2" }));
      const idea = (id: string, projectId: string, minute: number): Idea => ({
        id,
        projectId,
        title: `Idea ${id}`,
        summary: `Summary of ${id}`,
        status: "saved",
        exploration: { id: `exploration-${id}`, number: minute },
        createdBy: "owner-1",
        createdAt: at(minute),
        updatedAt: at(minute),
      });
      await store.createIdea(idea("old", "project-1", 1));
      await store.createIdea(idea("new", "project-1", 3));
      await store.createIdea(idea("tie", "project-1", 3));
      await store.createIdea(idea("flip", "project-2", 2));
      await store.createIdea(idea("stranger", "project-3", 4));
      await assert.rejects(store.createIdea(idea("old", "project-1", 5)));

      assert.deepEqual((await store.listIdeas(["project-1", "project-2"])).map((item) => item.id), ["tie", "new", "flip", "old"]);
      const [first] = await store.listIdeas(["project-2"]);
      assert.deepEqual(first, idea("flip", "project-2", 2));
      assert.deepEqual(await store.listIdeas([]), []);
      assert.deepEqual(await store.listMissions("project-1"), [], "an idea is not a mission");

      await store.deleteProject("project-1");
      assert.deepEqual((await store.listIdeas(["project-1", "project-2"])).map((item) => item.id), ["flip"]);
    } finally {
      await close();
    }
  });

  test(`${name}: an idea is read by id, converted only from the status the writer expected, and deleted`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const saved: Idea = {
        id: "idea-1",
        projectId: "project-1",
        title: "Export notes",
        summary: "Export a note as a PDF.",
        status: "saved",
        exploration: { id: "exploration-1", number: 1 },
        createdBy: "owner-1",
        createdAt: at(1),
        updatedAt: at(1),
      };
      await store.createIdea(saved);
      assert.deepEqual(await store.getIdea("idea-1"), saved);
      assert.equal(await store.getIdea("missing"), undefined);

      const claimed: Idea = { ...saved, status: "launching", launch: { id: "launch-1", at: at(2) }, updatedAt: at(2) };
      assert.equal(await store.updateIdea(claimed, "saved"), true);
      assert.equal(await store.updateIdea(claimed, "saved"), false, "a second claim of the same idea loses");
      const launched: Idea = { ...saved, status: "converted", mission: { id: "mission-1", number: 4 }, updatedAt: at(3) };
      assert.equal(await store.updateIdea(launched, "launching", "launch-other"), false, "only the holder of the claim finishes it");
      assert.equal(await store.updateIdea(launched, "launching", "launch-1"), true);
      assert.deepEqual(await store.getIdea("idea-1"), launched);
      assert.equal(await store.updateIdea({ ...saved, id: "missing" }, "saved"), false);

      assert.equal(await store.deleteIdea("idea-1"), true);
      assert.equal(await store.deleteIdea("idea-1"), false);
      assert.equal(await store.getIdea("idea-1"), undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: missions are found by the recommendation they were created from, in any project`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      await store.createMission(makeMission(1, { id: "m1", recommendation: { id: "rec-a" } }));
      await store.createMission(makeMission(1, { id: "m2", projectId: "project-2", recommendation: { id: "rec-b" } }));
      await store.createMission(makeMission(2, { id: "m3" }));
      const found = await store.listMissionsFromRecommendations(["rec-a", "rec-b", "rec-unknown"]);
      assert.deepEqual(found.map((mission) => mission.id).sort(), ["m1", "m2"]);
      assert.deepEqual(await store.listMissionsFromRecommendations([]), []);
    } finally {
      await close();
    }
  });

  test(`${name}: a mission's recommendations are replaced as a set and listed per project or mission`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));
      await store.createMission(makeMission(1, { id: "m1" }));
      await store.createMission(makeMission(2, { id: "m2" }));
      await store.createMission(makeMission(1, { id: "other", projectId: "project-2" }));
      const recommendation = (missionId: string, subject: string, minute: number, projectId = "project-1"): Recommendation => ({
        id: `${missionId}:rework:${subject}`,
        projectId,
        missionId,
        missionNumber: 1,
        category: "rework",
        title: subject,
        rationale: "Because",
        estimatedSavingsUsd: 1.5,
        createdAt: at(minute),
      });
      await store.saveRecommendations("m1", [recommendation("m1", "a", 1), recommendation("m1", "b", 2)]);
      await store.saveRecommendations("m2", [recommendation("m2", "a", 3)]);
      await store.saveRecommendations("other", [recommendation("other", "a", 4, "project-2")]);
      assert.deepEqual((await store.listRecommendations(["project-1"])).map((entry) => entry.id), ["m2:rework:a", "m1:rework:b", "m1:rework:a"]);
      assert.deepEqual((await store.listRecommendations(["project-1", "project-2"], { missionId: "other" })).map((entry) => entry.id), ["other:rework:a"]);
      assert.deepEqual(await store.listRecommendations([]), []);

      // Saving again replaces: the same id is updated, a finding no longer made is dropped, other missions are untouched.
      await store.saveRecommendations("m1", [{ ...recommendation("m1", "b", 2), title: "b again" }]);
      await store.saveRecommendations("m1", [{ ...recommendation("m1", "b", 2), title: "b again" }]);
      const m1 = await store.listRecommendations(["project-1"], { missionId: "m1" });
      assert.deepEqual(m1.map((entry) => [entry.id, entry.title]), [["m1:rework:b", "b again"]]);
      assert.equal(m1[0].estimatedSavingsUsd, 1.5);
      assert.equal((await store.listRecommendations(["project-1"])).length, 2);
      await store.saveRecommendations("m2", []);
      assert.deepEqual((await store.listRecommendations(["project-1"], { missionId: "m2" })), []);

      // Analysis jobs: one per mission, replaced, listed per project.
      const job = { missionId: "m1", projectId: "project-1", status: "pending" as const, attempts: 0, dueAt: at(5), updatedAt: at(1) };
      await store.saveRecommendationJob(job);
      await store.saveRecommendationJob({ ...job, status: "done", attempts: 1, updatedAt: at(2) });
      await store.saveRecommendationJob({ ...job, missionId: "other", projectId: "project-2", lastError: "boom" });
      assert.deepEqual(await store.getRecommendationJob("m1"), { ...job, status: "done", attempts: 1, updatedAt: at(2) });
      assert.equal(await store.getRecommendationJob("m2"), undefined);
      assert.deepEqual((await store.listRecommendationJobs("project-1")).map((entry) => entry.missionId), ["m1"]);

      // Due jobs across every project: pending only, due by then, the longest overdue first, limited.
      await store.saveRecommendationJob({ ...job, missionId: "m2", dueAt: at(3) });
      assert.deepEqual((await store.listDueRecommendationJobs(at(4), 10)).map((entry) => entry.missionId), ["m2"]);
      assert.deepEqual((await store.listDueRecommendationJobs(at(5), 10)).map((entry) => entry.missionId), ["m2", "other"]);
      assert.deepEqual((await store.listDueRecommendationJobs(at(5), 1)).map((entry) => entry.missionId), ["m2"]);
      assert.deepEqual(await store.listDueRecommendationJobs(at(2), 10), []);

      await store.deleteProject("project-2");
      assert.deepEqual((await store.listDueRecommendationJobs(at(9), 10)).map((entry) => entry.missionId), ["m2"]);
      assert.deepEqual(await store.listRecommendations(["project-2"]), []);
      assert.deepEqual(await store.listRecommendationJobs("project-2"), []);
    } finally {
      await close();
    }
  });

  test(`${name}: a knowledge_update decision is created, accepted through updateProject at its revision, or rejected; a concurrent edit is re-diffed once`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject({ brief: "# Snapnotes", knowledge: "- a" }));
      const created = (await store.getProject("project-1"))!;
      const proposal = { summary: "Adds the export.", knowledge: { before: "- a", after: "- a\n- b" }, projectRevision: created.revision };
      const decision: Decision = {
        id: "rel1:knowledge_update",
        projectId: created.id,
        releaseId: "rel1",
        kind: "knowledge_update",
        question: "Update the project knowledge?",
        options: [{ id: "apply", label: "Apply" }, { id: "dismiss", label: "Keep" }],
        allowFreeText: false,
        status: "open",
        documentationUpdate: proposal,
        createdAt: at(1),
      };
      const accept = async (target: ControlStore, entry: Decision) => {
        const outcome = await applyDocumentationUpdate(target, entry.projectId, entry.documentationUpdate!, at(3));
        if (outcome.kind === "applied") await target.saveDecision({ ...entry, status: "resolved", answer: { optionId: "apply" }, resolvedAt: at(3) });
        return outcome;
      };

      // Created: open, with its proposal.
      await store.saveDecision(decision);
      assert.deepEqual(await store.listDecisions([created.id], { status: "open" }), [decision]);

      // Rejected: resolved, the project untouched.
      await store.saveDecision({ ...decision, status: "resolved", answer: { optionId: "dismiss" }, resolvedAt: at(2) });
      assert.deepEqual(await store.listDecisions([created.id], { status: "open" }), []);
      assert.deepEqual(await store.getProject(created.id), created);

      // Accepted: written at the proposal's revision, the decision resolved.
      const second = { ...decision, id: "rel2:knowledge_update", releaseId: "rel2" };
      await store.saveDecision(second);
      const applied = await accept(store, second);
      assert.equal(applied.kind, "applied");
      const stored = (await store.getProject(created.id))!;
      assert.equal(stored.knowledge, "- a\n- b");
      assert.equal(stored.brief, "# Snapnotes");
      assert.equal(stored.revision, created.revision + 1);
      assert.equal((await store.getDecision(second.id))?.status, "resolved");

      // Edited elsewhere since the proposal (the name): the stale revision loses, the re-diff finds the knowledge as proposed against, the retry wins.
      const renamed = await store.updateProject({ ...stored, name: "Snapnotes 2" });
      const third = { ...decision, id: "rel3:knowledge_update", releaseId: "rel3", documentationUpdate: { summary: "Adds c.", knowledge: { before: "- a\n- b", after: "- a\n- b\n- c" }, projectRevision: stored.revision } };
      await store.saveDecision(third);
      assert.equal((await accept(store, third)).kind, "applied");
      const retried = (await store.getProject(created.id))!;
      assert.equal(retried.knowledge, "- a\n- b\n- c");
      assert.equal(retried.name, "Snapnotes 2");
      assert.equal(retried.revision, renamed.revision + 1);

      // The knowledge itself edited since the proposal: nothing is written, the decision stays open.
      const edited = await store.updateProject({ ...retried, knowledge: "- mine" });
      const fourth = { ...decision, id: "rel4:knowledge_update", releaseId: "rel4", documentationUpdate: { summary: "Adds d.", knowledge: { before: "- a\n- b\n- c", after: "- d" }, projectRevision: retried.revision } };
      await store.saveDecision(fourth);
      assert.deepEqual(await accept(store, fourth), { kind: "edited", documents: ["knowledge"] });
      assert.deepEqual(await store.getProject(created.id), edited);
      assert.equal((await store.getDecision(fourth.id))?.status, "open");

      // Someone keeps writing the project between each read and write: the retry loses too and nothing is written.
      const fifth = { ...decision, id: "rel5:knowledge_update", releaseId: "rel5", documentationUpdate: { summary: "Adds e.", knowledge: { before: "- mine", after: "- mine\n- e" }, projectRevision: edited.revision } };
      await store.saveDecision(fifth);
      const busy: ControlStore = Object.create(store);
      busy.updateProject = async (project) => {
        const latest = (await store.getProject(project.id))!;
        await store.updateProject({ ...latest, name: `${latest.name}!` });
        return store.updateProject(project);
      };
      assert.deepEqual(await accept(busy, fifth), { kind: "conflict" });
      assert.equal((await store.getProject(created.id))?.knowledge, "- mine");
      assert.equal((await store.getDecision(fifth.id))?.status, "open");
    } finally {
      await close();
    }
  });

  test(`${name}: backlog items and jobs read back as saved, one job pends per project, and all go with their project`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));

      const entry: BacklogItem = {
        id: "item-1",
        projectId: "project-1",
        title: "Export notes",
        summary: "Export as PDF",
        size: "S",
        files: ["src/export.ts", "src/notes.ts"],
        estimatedCostUsd: 1.25,
        defaultEstimate: true,
        monthlyValueUsd: 40,
        valueRationale: "Asked for by three customers",
        roi: 32,
        status: "active",
        exploration: { id: "exploration-1", number: 3 },
        createdAt: at(1),
        updatedAt: at(1),
      };
      await store.saveBacklogItem(entry);
      await store.saveBacklogItem({ ...entry, id: "item-2", title: "Other", status: "launched", mission: { id: "mission-1", number: 1 } });
      await store.saveBacklogItem({ ...entry, id: "item-3", projectId: "project-2" });
      await store.saveBacklogItem({ ...entry, status: "explored", updatedAt: at(2) });
      assert.deepEqual(await store.getBacklogItem("item-1"), { ...entry, status: "explored", updatedAt: at(2) });
      assert.equal(await store.getBacklogItem("missing"), undefined);
      assert.deepEqual((await store.listBacklogItems("project-1")).map((stored) => stored.id), ["item-1", "item-2"]);
      assert.deepEqual((await store.listBacklogItems("project-1"))[1].mission, { id: "mission-1", number: 1 });

      // Atomic reconciliation: item-4 is active, item-1 is explored, item-2 launched.
      const four: BacklogItem = { ...entry, id: "item-4", title: "Share  notes", status: "active", exploration: undefined };
      await store.saveBacklogItem(four);
      const fresh: BacklogItem = { ...four, id: "item-5", title: "Print notes", createdAt: at(3), updatedAt: at(3) };
      const obsolete: BacklogItem = { ...four, status: "obsolete", updatedAt: at(3) };
      // An expected item that is no longer active, or changed since read, refuses everything.
      assert.equal(await store.applyBacklogReconciliation("project-1", [{ id: "item-1", updatedAt: at(2) }], [{ ...entry, status: "obsolete", updatedAt: at(3) }, fresh]), false);
      assert.equal(await store.applyBacklogReconciliation("project-1", [{ id: "item-4", updatedAt: at(0) }], [obsolete, fresh]), false);
      // A create whose title matches an active one (whitespace and case aside) is refused.
      assert.equal(await store.applyBacklogReconciliation("project-1", [], [{ ...fresh, title: "share notes" }]), false);
      assert.equal(await store.getBacklogItem("item-5"), undefined);
      assert.equal((await store.getBacklogItem("item-4"))?.status, "active");
      assert.equal((await store.getBacklogItem("item-1"))?.status, "explored");
      // Otherwise it is applied whole.
      assert.equal(await store.applyBacklogReconciliation("project-1", [{ id: "item-4", updatedAt: at(1) }], [obsolete, fresh]), true);
      assert.equal((await store.getBacklogItem("item-4"))?.status, "obsolete");
      assert.equal((await store.getBacklogItem("item-5"))?.title, "Print notes");
      // With several expected rows, one that changed refuses the other updates and the creates too.
      const seven: BacklogItem = { ...four, id: "item-7", title: "Seven", updatedAt: at(4) };
      const eight: BacklogItem = { ...four, id: "item-8", title: "Eight", updatedAt: at(4) };
      await store.saveBacklogItem(seven);
      await store.saveBacklogItem(eight);
      await store.saveBacklogItem({ ...eight, status: "explored", updatedAt: at(5) });
      const expectedBoth = [{ id: "item-7", updatedAt: at(4) }, { id: "item-8", updatedAt: at(4) }];
      assert.equal(
        await store.applyBacklogReconciliation("project-1", expectedBoth, [{ ...seven, title: "Seven b", updatedAt: at(6) }, { ...eight, title: "Eight b", updatedAt: at(6) }, { ...fresh, id: "item-9", title: "Nine" }]),
        false,
      );
      assert.equal((await store.getBacklogItem("item-7"))?.title, "Seven");
      assert.equal((await store.getBacklogItem("item-8"))?.title, "Eight");
      assert.equal(await store.getBacklogItem("item-9"), undefined);
      await store.saveBacklogItem({ ...eight, status: "obsolete", updatedAt: at(5) });
      // The obsolete item's title is free again.
      assert.equal(await store.applyBacklogReconciliation("project-1", [], [{ ...fresh, id: "item-6", title: "Share notes" }]), true);
      assert.deepEqual((await store.listBacklogItems("project-1")).map((stored) => stored.id), ["item-1", "item-2", "item-4", "item-5", "item-6", "item-7", "item-8"]);

      const job = { id: "job-1", projectId: "project-1", status: "pending" as const, attempts: 0, dueAt: at(5), createdAt: at(1), updatedAt: at(1) };
      const started = await store.startBacklogJob(job);
      assert.deepEqual(started, { job, created: true });
      // A pending job exists: the same one comes back and nothing is added.
      assert.deepEqual(await store.startBacklogJob({ ...job, id: "job-2" }), { job, created: false });
      assert.equal(await store.getBacklogJob("job-2"), undefined);
      // Another project is independent.
      assert.equal((await store.startBacklogJob({ ...job, id: "job-3", projectId: "project-2", dueAt: at(3) })).created, true);

      // Due: pending only, due by then, the longest overdue first.
      assert.deepEqual((await store.listDueBacklogJobs(at(4), 10)).map((stored) => stored.id), ["job-3"]);
      assert.deepEqual((await store.listDueBacklogJobs(at(5), 10)).map((stored) => stored.id), ["job-3", "job-1"]);
      assert.deepEqual((await store.listDueBacklogJobs(at(5), 1)).map((stored) => stored.id), ["job-3"]);

      // Once done, a new one may start.
      const done = { ...job, status: "done" as const, attempts: 1, updatedAt: at(2) };
      await store.saveBacklogJob(done);
      assert.deepEqual(await store.getBacklogJob("job-1"), done);
      assert.deepEqual(await store.startBacklogJob({ ...job, id: "job-2", createdAt: at(3) }), { job: { ...job, id: "job-2", createdAt: at(3) }, created: true });
      assert.deepEqual((await store.listBacklogJobs("project-1")).map((stored) => stored.id), ["job-1", "job-2"]);
      // Saving a second pending job directly is refused.
      await assert.rejects(store.saveBacklogJob({ ...job, id: "job-4" }));

      if (reopen) {
        const again = reopen();
        assert.deepEqual(await again.getBacklogItem("item-1"), { ...entry, status: "explored", updatedAt: at(2) });
        assert.deepEqual(await again.getBacklogJob("job-1"), done);
      }

      await store.deleteProject("project-2");
      assert.equal(await store.getBacklogItem("item-3"), undefined);
      assert.deepEqual(await store.listBacklogJobs("project-2"), []);
      await store.deleteProject("project-1");
      assert.deepEqual(await store.listBacklogItems("project-1"), []);
      assert.deepEqual(await store.listBacklogJobs("project-1"), []);
    } finally {
      await close();
    }
  });

  test(`${name}: documentation jobs are kept once per release, listed per project and due across projects, and go with their project`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createProject(makeProject({ id: "project-2", slug: "flip" }));

      // One per release, replaced.
      const job = { releaseId: "rel1", projectId: "project-1", status: "pending" as const, attempts: 0, dueAt: at(5), updatedAt: at(1) };
      await store.saveDocumentationJob(job);
      await store.saveDocumentationJob({ ...job, status: "done", attempts: 1, decisionId: "rel1:knowledge_update", updatedAt: at(2) });
      await store.saveDocumentationJob({ ...job, releaseId: "other", projectId: "project-2", lastError: "boom" });
      assert.deepEqual(await store.getDocumentationJob("rel1"), { ...job, status: "done", attempts: 1, decisionId: "rel1:knowledge_update", updatedAt: at(2) });
      assert.equal(await store.getDocumentationJob("rel2"), undefined);
      assert.deepEqual((await store.listDocumentationJobs("project-1")).map((entry) => entry.releaseId), ["rel1"]);

      // Due jobs across every project: pending only, due by then, the longest overdue first, limited.
      await store.saveDocumentationJob({ ...job, releaseId: "rel2", dueAt: at(3) });
      assert.deepEqual((await store.listDocumentationJobs("project-1")).map((entry) => entry.releaseId), ["rel1", "rel2"]);
      assert.deepEqual((await store.listDueDocumentationJobs(at(4), 10)).map((entry) => entry.releaseId), ["rel2"]);
      assert.deepEqual((await store.listDueDocumentationJobs(at(5), 10)).map((entry) => entry.releaseId), ["rel2", "other"]);
      assert.deepEqual((await store.listDueDocumentationJobs(at(5), 1)).map((entry) => entry.releaseId), ["rel2"]);
      assert.deepEqual(await store.listDueDocumentationJobs(at(2), 10), []);

      // A knowledge_update decision keeps its proposal, and saving it again under its release's id keeps one.
      const decision: Decision = {
        id: "rel1:knowledge_update",
        projectId: "project-1",
        releaseId: "rel1",
        kind: "knowledge_update",
        question: "Update the project knowledge?",
        options: [{ id: "apply", label: "Apply" }],
        allowFreeText: false,
        status: "open",
        documentationUpdate: { summary: "Adds the export.", knowledge: { before: "- a", after: "- a\n- b" } },
        createdAt: at(2),
      };
      await store.saveDecision(decision);
      await store.saveDecision(decision);
      assert.deepEqual(await store.getDecision(decision.id), decision);
      assert.equal((await store.listDecisions(["project-1"])).filter((entry) => entry.kind === "knowledge_update").length, 1);

      await store.deleteProject("project-2");
      assert.deepEqual((await store.listDueDocumentationJobs(at(9), 10)).map((entry) => entry.releaseId), ["rel2"]);
      assert.deepEqual(await store.listDocumentationJobs("project-2"), []);
      assert.equal(await store.getDocumentationJob("other"), undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: runner progress is kept once per mission and replaced`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      await store.createMission(makeMission(1, { id: "m1" }));
      assert.equal(await store.getRunnerProgress("m1"), undefined);
      const ghost = await store.getMissionWithRunnerProgress("ghost");
      assert.equal(ghost.mission, undefined);
      assert.equal(ghost.progress, undefined);
      const bare = await store.getMissionWithRunnerProgress("m1");
      assert.equal(bare.mission?.id, "m1");
      assert.equal(bare.progress, undefined);
      const progress: RunnerProgress = { missionId: "m1", dispatchId: "m1-0badcafe", startedAt: at(1), updatedAt: at(1), lines: 3, plan: [{ text: "Read the code", status: "completed" }], recent: [], counts: { tools: 1, commands: 0, failedCommands: 0, files: [] }, creating: {} };
      await store.saveRunnerProgress(progress);
      await store.saveRunnerProgress({ ...progress, lines: 9, updatedAt: at(2) });
      const read = await store.getRunnerProgress("m1");
      assert.equal(read?.lines, 9);
      assert.deepEqual(read?.plan, progress.plan);
      const both = await store.getMissionWithRunnerProgress("m1");
      assert.equal(both.mission?.id, "m1");
      assert.equal(both.progress?.lines, 9);
    } finally {
      await close();
    }
  });

  test(`${name}: an exploration is read by id, and its analysis's progress is kept once per exploration and goes with it`, async () => {
    const { store, close } = await open();
    try {
      await store.createProject(makeProject());
      const exploration: Exploration = { id: "e1", projectId: "project-1", number: 1, title: "", status: "open", messages: [], createdBy: "owner-1", createdAt: at(0), updatedAt: at(0), revision: 1 };
      await store.createExploration(exploration);
      assert.equal((await store.getExploration("e1"))?.number, 1);
      assert.equal(await store.getExploration("ghost"), undefined);
      const ghost = await store.getExplorationWithAnalysisProgress("ghost");
      assert.equal(ghost.exploration, undefined);
      assert.equal(ghost.progress, undefined);
      const bare = await store.getExplorationWithAnalysisProgress("e1");
      assert.equal(bare.exploration?.id, "e1");
      assert.equal(bare.progress, undefined);

      const progress: RunnerProgress = { explorationId: "e1", dispatchId: "a1-0badcafe", startedAt: at(1), updatedAt: at(1), lines: 2, plan: [], recent: [], counts: { tools: 1, commands: 0, failedCommands: 0, files: [] }, creating: {} };
      await store.saveAnalysisProgress(progress);
      await store.saveAnalysisProgress({ ...progress, lines: 5, updatedAt: at(2) });
      assert.equal((await store.getAnalysisProgress("e1"))?.lines, 5);
      assert.equal((await store.getExplorationWithAnalysisProgress("e1")).progress?.lines, 5);
      await assert.rejects(store.saveAnalysisProgress({ ...progress, explorationId: "ghost" }), "only an exploration's own");
      await assert.rejects(store.saveRunnerProgress({ ...progress }), "a mission's progress names its mission");

      await store.deleteProject("project-1");
      assert.equal(await store.getExploration("e1"), undefined);
      assert.equal(await store.getAnalysisProgress("e1"), undefined);
    } finally {
      await close();
    }
  });

  test(`${name}: usage events are owner-scoped, listed since a date, and deleted with their project`, async () => {
    const { store, reopen, close } = await open();
    try {
      await store.createProject(makeProject());
      const event = (id: string, overrides: Partial<UsageEvent> = {}): UsageEvent => ({
        id,
        ownerId: "owner-1",
        projectId: "project-1",
        action: "submitRequestAction",
        target: { projectSlug: "snapnotes" },
        outcome: { status: "ok" },
        durationMs: 12,
        createdAt: at(1),
        ...overrides,
      });
      await store.appendUsageEvent(event("u1"));
      await store.appendUsageEvent(event("u2", { createdAt: at(3), outcome: { status: "error", kind: "validation", field: "request" } }));
      await store.appendUsageEvent(event("u3", { projectId: undefined, target: {}, action: "markAllNotificationsReadAction", createdAt: at(2) }));
      await store.appendUsageEvent(event("u4", { ownerId: "owner-2", projectId: undefined }));

      assert.deepEqual((await store.listUsageEvents("owner-1")).map((stored) => stored.id), ["u1", "u3", "u2"]);
      assert.deepEqual((await store.listUsageEvents("owner-1", { since: at(2) })).map((stored) => stored.id), ["u3", "u2"]);
      assert.deepEqual((await store.listUsageEvents("owner-2")).map((stored) => stored.id), ["u4"]);
      const stored = (await store.listUsageEvents("owner-1")).find((candidate) => candidate.id === "u2")!;
      assert.deepEqual(stored.outcome, { status: "error", kind: "validation", field: "request" });
      assert.equal((await store.listUsageEvents("owner-1")).find((candidate) => candidate.id === "u3")?.projectId, undefined);
      if (reopen) assert.equal((await reopen().listUsageEvents("owner-1")).length, 3);

      await store.deleteProject("project-1");
      assert.deepEqual((await store.listUsageEvents("owner-1")).map((remaining) => remaining.id), ["u3"]);
      assert.deepEqual((await store.listUsageEvents("owner-2")).map((remaining) => remaining.id), ["u4"]);
    } finally {
      await close();
    }
  });
  test(`${name}: branch events are stored once per id, listed oldest first by project, found by repository and deleted with their project`, async () => {
    const { store, reopen, close } = await open();
    try {
      const repository = { owner: "Acme", name: "Snapnotes", defaultBranch: "main" };
      await store.createProject(makeProject({ repository }));
      await store.createProject(makeProject({ id: "project-2", ownerId: "owner-2", repository: { ...repository, owner: "acme" } }));
      await store.createProject(makeProject({ id: "project-3", slug: "other" }));
      const event = (id: string, projectId: string, minute: number) => ({ id, projectId, branch: "mission/1-login", kind: "commit" as const, at: at(minute), sha: "abc" });
      await store.appendBranchEvents([event("d1:0", "project-1", 2), event("d1:1", "project-1", 1), event("d2:0", "project-2", 3), event("gone:0", "missing", 0)]);
      await store.appendBranchEvents([{ ...event("d1:0", "project-1", 9), sha: "redelivered" }]);

      assert.deepEqual((await store.listBranchEvents(["project-1"])).map((stored) => [stored.id, stored.sha]), [["d1:1", "abc"], ["d1:0", "abc"]]);
      assert.deepEqual((await store.listBranchEvents(["project-1", "project-2"], { limit: 2 })).map((stored) => stored.id), ["d1:0", "d2:0"]);
      assert.deepEqual((await store.listBranchEvents(["project-1"], { since: at(2) })).map((stored) => stored.id), ["d1:0"]);
      assert.deepEqual(await store.listBranchEvents([]), []);
      if (reopen) assert.equal((await reopen().listBranchEvents(["project-1"])).length, 2);

      assert.deepEqual((await store.findProjectsByRepository("ACME", "snapnotes")).map((project) => project.id).sort(), ["project-1", "project-2"]);
      assert.deepEqual(await store.findProjectsByRepository("someone", "snapnotes"), []);

      await store.deleteProject("project-1");
      assert.deepEqual(await store.listBranchEvents(["project-1"]), []);
      assert.equal((await store.listBranchEvents(["project-2"])).length, 1);
    } finally {
      await close();
    }
  });
}

contract("memory",async () => ({ store: new MemoryControlStore(), close: async () => {} }));

contract("file", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-control-"));
  const file = path.join(directory, "control.json");
  return { store: new FileControlStore(file), reopen: () => new FileControlStore(file), close: async () => rmSync(directory, { recursive: true, force: true }) };
});

contract("postgres", async () => {
  const handle = await createPgliteSqlClient();
  return { store: new PostgresControlStore({ client: handle.client }), reopen: () => new PostgresControlStore({ client: handle.client }), close: () => handle.close() };
});

test("the file store survives a restart", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-control-"));
  try {
    const file = path.join(directory, "nested", "control.json");
    const first = new FileControlStore(file);
    await first.createProject(makeProject());
    assert.equal(await first.allocateMissionNumber("project-1"), 1);
    await first.createMission(makeMission(1));
    await first.saveOwnerTeam({ ownerId: "owner-1", team: [{ role: "developer", agentId: "codex" }], updatedAt: at(1), revision: 0 });

    const second = new FileControlStore(file);
    assert.equal((await second.getProject("project-1"))?.name, "Snapnotes");
    assert.deepEqual((await second.getProject("project-1"))?.team, [{ role: "developer", agentId: "codex" }]);
    assert.equal((await second.getOwnerTeam("owner-1"))?.revision, 1);
    assert.equal((await second.getMissionByNumber("project-1", 1))?.id, "mission-1");
    assert.equal(await second.allocateMissionNumber("project-1"), 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a file snapshot without the backlog maps still loads, with no items or jobs", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-control-"));
  try {
    const file = path.join(directory, "control.json");
    writeFileSync(file, JSON.stringify({ projects: [makeProject()] }));
    const store = new FileControlStore(file);
    assert.deepEqual(await store.listBacklogItems("project-1"), []);
    assert.deepEqual(await store.listBacklogJobs("project-1"), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the Postgres schema is idempotent and documented as plain SQL", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const first = new PostgresControlStore({ client: handle.client });
    const second = new PostgresControlStore({ client: handle.client });
    await Promise.all([first.ensureSchema(), second.ensureSchema()]);
    const tables = await handle.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'kairen_%' ORDER BY table_name`,
    );
    const extensions = extensionSchema().join("\n");
    assert.deepEqual(
      tables.map((row) => row.table_name).filter((table) => !extensions.includes(`CREATE TABLE IF NOT EXISTS ${table} `)),
      [
        "kairen_account_ai_connections",
        "kairen_activities",
        "kairen_agency_profiles",
        "kairen_agent_runs",
        "kairen_ai_connection",
        "kairen_analysis_progress",
        "kairen_app_connections",
        "kairen_audit_runs",
        "kairen_backlog_items",
        "kairen_backlog_jobs",
        "kairen_branch_events",
        "kairen_channel_deliveries",
        "kairen_channel_numbers",
        "kairen_coach_runs",
        "kairen_data_migrations",
        "kairen_decisions",
        "kairen_deliverables",
        "kairen_documentation_jobs",
        "kairen_erasures",
        "kairen_explorations",
        "kairen_friction_reviews",
        "kairen_github_identities",
        "kairen_idea_sessions",
        "kairen_ideas",
        "kairen_invitations",
        "kairen_missions",
        "kairen_mockup_screens",
        "kairen_mockup_versions",
        "kairen_model_calls",
        "kairen_notifications",
        "kairen_owner_teams",
        "kairen_owners",
        "kairen_plan_tasks",
        "kairen_project_visits",
        "kairen_projects",
        "kairen_push_subscriptions",
        "kairen_recommendation_jobs",
        "kairen_recommendations",
        "kairen_releases",
        "kairen_runner_progress",
        "kairen_schema_versions",
        "kairen_usage_events",
      ],
    );
    assert.ok(CONTROL_POSTGRES_SCHEMA_SQL.includes("CREATE TABLE IF NOT EXISTS kairen_missions"));
  } finally {
    await handle.close();
  }
});

test("postgres: a deliverable's release flag is stored in and read from the release_flag column, not the JSON data", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const store = new PostgresControlStore({ client: handle.client });
    await store.createProject(makeProject());
    const plain: Deliverable = { id: "d1", projectId: "project-1", name: "Checkout", summary: "Summary", missionNumbers: [1], source: "mission", createdAt: at(0), updatedAt: at(0) };
    await store.replaceDeliverables("project-1", [{ ...plain, releaseFlag: "diagnose-flow" }]);
    const [row] = await handle.client.query<{ release_flag: string | null; has_flag: boolean }>(`SELECT release_flag, data ? 'releaseFlag' AS has_flag FROM kairen_deliverables WHERE id = 'd1'`);
    assert.deepEqual({ ...row }, { release_flag: "diagnose-flow", has_flag: false });

    // When both carry a flag, the column wins.
    await handle.client.query(`UPDATE kairen_deliverables SET data = data || '{"releaseFlag":"stale-flag"}'::jsonb, release_flag = 'column-flag' WHERE id = 'd1'`);
    assert.equal((await store.listDeliverables("project-1"))[0].releaseFlag, "column-flag");

    // A row saved before the column existed keeps its JSON flag, and saving it moves the flag to the column.
    await handle.client.query(`UPDATE kairen_deliverables SET data = data || '{"releaseFlag":"legacy-flag"}'::jsonb, release_flag = NULL WHERE id = 'd1'`);
    const legacy = await store.listDeliverables("project-1");
    assert.deepEqual(legacy, [{ ...plain, releaseFlag: "legacy-flag" }]);
    await store.replaceDeliverables("project-1", legacy);
    const [saved] = await handle.client.query<{ release_flag: string | null; has_flag: boolean }>(`SELECT release_flag, data ? 'releaseFlag' AS has_flag FROM kairen_deliverables WHERE id = 'd1'`);
    assert.deepEqual({ ...saved }, { release_flag: "legacy-flag", has_flag: false });

    // A deliverable without a flag loads exactly as it was saved.
    await store.replaceDeliverables("project-1", [plain]);
    assert.deepEqual(await store.listDeliverables("project-1"), [plain]);
  } finally {
    await handle.close();
  }
});

test("postgres: a project's patch release cadence is stored in and read from the patch_release_cadence column, NULL reading as every merge", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const store = new PostgresControlStore({ client: handle.client });
    await store.createProject(makeProject());
    const cadenceRow = async () => {
      const [row] = await handle.client.query<{ patch_release_cadence: string | null; in_data: boolean }>(`SELECT patch_release_cadence, data->'settings' ? 'patchReleaseCadence' AS in_data FROM kairen_projects WHERE id = 'project-1'`);
      return { ...row };
    };
    assert.deepEqual(await cadenceRow(), { patch_release_cadence: null, in_data: false });
    const legacy = (await store.getProject("project-1"))!;
    assert.equal(patchReleaseCadenceOf(legacy), "every-merge");

    await store.updateProject({ ...legacy, settings: { ...legacy.settings, patchReleaseCadence: "daily" } });
    assert.deepEqual(await cadenceRow(), { patch_release_cadence: "daily", in_data: false });

    // A reload through a fresh store reads the column.
    const reopened = new PostgresControlStore({ client: handle.client });
    assert.equal((await reopened.getProject("project-1"))?.settings.patchReleaseCadence, "daily");
  } finally {
    await handle.close();
  }
});

// Needs a real PostgreSQL (PGlite has one connection): set KAIREN_TEST_POSTGRES_URL to run it.
const realPostgresUrl = process.env.KAIREN_TEST_POSTGRES_URL;

test("postgres: a reconciliation waiting on a row another transaction changes is refused whole", { skip: realPostgresUrl ? false : "KAIREN_TEST_POSTGRES_URL is not set" }, async () => {
  const schema = `kairen_test_${process.pid}_${Date.now()}`;
  const admin = new Pool({ connectionString: realPostgresUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const options = `-c search_path=${schema}`;
  // The store gets its own pool; the competing writer holds a separate connection.
  const storePool = new Pool({ connectionString: realPostgresUrl, options, max: 4 });
  const writer = new Pool({ connectionString: realPostgresUrl, options, max: 1 });
  const store = new PostgresControlStore({
    client: { query: async (text, params = []) => (await storePool.query(text, [...params])).rows as never },
    autoMigrate: false,
  });
  try {
    // The fresh schema is empty: create the tables before anything is written.
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await storePool.query(statement);
    await store.createProject(makeProject());
    const base = {
      id: "item-1", projectId: "project-1", title: "One", summary: "s", size: "S", files: [], monthlyValueUsd: 10, valueRationale: "r", roi: 1,
      status: "active", createdAt: at(1), updatedAt: at(1),
    } as unknown as BacklogItem;
    const two: BacklogItem = { ...base, id: "item-2", title: "Two" };
    const scenarios = [
      { name: "explored", change: `jsonb_build_object('status', 'explored', 'updatedAt', '${at(9)}'::text)` },
      { name: "launched", change: `jsonb_build_object('status', 'launched', 'updatedAt', '${at(9)}'::text)` },
      { name: "revised", change: `jsonb_build_object('updatedAt', '${at(9)}'::text)` },
    ];
    for (const scenario of scenarios) {
      await store.saveBacklogItem(base);
      await store.saveBacklogItem(two);
      const expected = [{ id: "item-1", updatedAt: at(1) }, { id: "item-2", updatedAt: at(1) }];
      const items = [{ ...base, title: "One b", updatedAt: at(5) }, { ...two, title: "Two b", updatedAt: at(5) }, { ...base, id: "item-3", title: "Three" }];

      // The writer locks item-1 and changes it, uncommitted.
      const held = await writer.connect();
      await held.query("BEGIN");
      await held.query(`UPDATE kairen_backlog_items SET data = data || ${scenario.change} WHERE id = 'item-1'`);
      const reconciliation = store.applyBacklogReconciliation("project-1", expected, items);
      let settled = false;
      void reconciliation.then(() => { settled = true; }, () => { settled = true; });
      // Barrier: the reconciliation is blocked on a lock, not finished.
      for (let tries = 0; ; tries++) {
        const waiting = await admin.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE OF b%'`);
        if (waiting.rowCount) break;
        assert.ok(tries < 200, `${scenario.name}: the reconciliation never waited on the lock`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(settled, false, scenario.name);
      await held.query("COMMIT");
      held.release();

      assert.equal(await reconciliation, false, scenario.name);
      assert.equal((await store.getBacklogItem("item-2"))?.title, "Two", `${scenario.name}: the other update was committed`);
      assert.equal((await store.getBacklogItem("item-1"))?.title, "One", scenario.name);
      assert.equal(await store.getBacklogItem("item-3"), undefined, `${scenario.name}: the create was committed`);
      await storePool.query(`DELETE FROM kairen_backlog_items`);
    }
  } finally {
    await writer.end();
    await storePool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test("the file store keeps an extension's records under their own names, even while that extension is not installed, and deletes a project's with it", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-control-"));
  try {
    const file = path.join(directory, "control.json");
    writeFileSync(file, JSON.stringify({ projects: [makeProject()], acmeNotes: [{ id: "n1", projectId: "project-1" }, { id: "n2" }] }));
    const store = new FileControlStore(file);
    await store.createProject(makeProject({ id: "project-2", slug: "other" }));
    const storage = new FileControlStore(file).extensionStorage();
    assert.ok(storage.kind === "memory");
    assert.deepEqual(storage.collections, { acmeNotes: [{ id: "n1", projectId: "project-1" }, { id: "n2" }] });
    await store.deleteProject("project-1");
    const after = new FileControlStore(file).extensionStorage();
    assert.deepEqual(after.kind === "memory" && after.collections, { acmeNotes: [{ id: "n2" }] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("postgres: a new database starts with no extension and no migration", async () => {
  const handle = await createPgliteSqlClient();
  try {
    await migrateSchema(handle.client, "control", CONTROL_POSTGRES_SCHEMA_STATEMENTS, []);
    const store = new PostgresControlStore({ client: handle.client, autoMigrate: false });
    await store.createProject(makeProject());
    assert.equal((await store.getProject("project-1"))?.id, "project-1");
    await store.deleteProject("project-1");
    assert.equal(await store.getProject("project-1"), undefined);
  } finally {
    await handle.close();
  }
});
