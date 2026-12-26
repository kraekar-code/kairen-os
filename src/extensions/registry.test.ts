import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectSettings } from "@/lib/control-plane/domain/types";
import { isReplaySafeStatement } from "@/lib/council/schema-migration";
import { teamRoles } from "@/lib/control-plane/agents/catalog";
import { checkExtensions, extensionIntegrations, extensionProjectFields, extensionRoles, extensionSchema } from "./registry";
import type { KairenExtension } from "./types";

test("two extensions with the same id are refused", () => {
  assert.throws(() => checkExtensions([{ id: "a" }, { id: "b" }, { id: "a" }]), /Two extensions are named a/);
});

test("extensions' tables come in order, and none without an extension", () => {
  assert.deepEqual(extensionSchema([{ id: "a", schemaStatements: ["one", "two"] }, { id: "b" }, { id: "c", schemaStatements: ["three"] }]), ["one", "two", "three"]);
  assert.deepEqual(extensionSchema([]), []);
});

test("the enabled extensions' statements only create or add: they are replayed whole", () => {
  for (const statement of extensionSchema()) assert.ok(isReplaySafeStatement(statement), statement);
});

test("what extensions declare is gathered, and nothing without one", () => {
  const settings = { mergePolicy: "manual" } as ProjectSettings;
  const list: KairenExtension[] = [{ id: "a", integration: { anchor: "a", name: "A" }, projectFields: (from) => ({ policy: from.mergePolicy }) }, { id: "b", roles: { architect: { tagline: "t", description: "d" } } }];
  assert.deepEqual(extensionIntegrations(list), [{ anchor: "a", name: "A" }]);
  assert.deepEqual(extensionProjectFields(settings, list), { policy: "manual" });
  assert.deepEqual(extensionRoles(list), { architect: { tagline: "t", description: "d" } });
  assert.deepEqual([extensionIntegrations([]), extensionProjectFields(settings, []), extensionRoles([])], [[], {}, {}]);
});

test("the team has an Architect only when an extension gives it work", () => {
  assert.ok(!teamRoles({}).includes("architect"));
  assert.ok(teamRoles({ architect: {} }).includes("architect"));
  assert.equal(teamRoles({}).length + 1, teamRoles({ architect: {} }).length);
});
