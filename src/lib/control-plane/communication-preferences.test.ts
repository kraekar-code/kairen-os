import assert from "node:assert/strict";
import test from "node:test";
import { defaultCommunicationPreferences, savedCommunicationPreferences, validateCommunicationPreferences } from "./agents/communication-preferences";
import { ValidationError } from "./service";
import { RevisionConflictError } from "./store/store";
import { createHarness as baseHarness, OWNER, simulationTeam } from "./test-harness";
import { ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { createLanguageModelProvider } from "./agents/language-model";

function createHarness() {
  return baseHarness({
    models: [{ id: "anthropic.opus", label: "Claude Opus 5", provider: "anthropic" as const, model: "claude-opus-5", effort: true }],
    providers: { anthropic: createLanguageModelProvider(new ModelGateway(new ModelRegistry([]), [])) },
  });
}

const PHONE = "+33612345678";

const input = (overrides: Record<string, unknown> = {}) => ({
  number: PHONE,
  channels: { whatsapp: true, sms: false },
  priorityChannels: { critical: "sms", important: "whatsapp", normal: "app" },
  workingHours: { start: "09:00", end: "18:00", timezone: "Europe/Paris" },
  doNotDisturb: true,
  ...overrides,
});

async function harnessWithVeqi() {
  const harness = createHarness();
  await harness.service.updateTeam(OWNER, [...simulationTeam(), { role: "assistant" as const, agentId: "claude", model: "anthropic.opus" }]);
  return harness;
}

test("the defaults have every channel off", () => {
  const defaults = defaultCommunicationPreferences();
  assert.deepEqual(defaults.channels, { whatsapp: false, sms: false });
  assert.deepEqual(Object.values(defaults.priorityChannels), ["app", "app", "app"]);
});

test("a verified number keeps enabled channels, and a priority on a disabled channel falls back to the Kairen app", () => {
  const saved = validateCommunicationPreferences(input(), true);
  assert.deepEqual(saved.channels, { whatsapp: true, sms: false });
  assert.deepEqual(saved.priorityChannels, { critical: "app", important: "whatsapp", normal: "app" });
});

test("settings saved while Veqi could phone still read: Phone goes to WhatsApp, else SMS, else the app", () => {
  const saved = (whatsapp: boolean, sms: boolean) =>
    savedCommunicationPreferences({ ...input(), channels: { whatsapp, sms, phone: true }, priorityChannels: { critical: "phone", important: "sms", normal: "app" }, proactiveCalls: true } as never);
  assert.deepEqual(saved(true, true), { ...input(), channels: { whatsapp: true, sms: true }, priorityChannels: { critical: "whatsapp", important: "sms", normal: "app" } });
  assert.deepEqual([saved(false, true).priorityChannels.critical, saved(false, false).priorityChannels.critical], ["sms", "app"]);
  assert.deepEqual(savedCommunicationPreferences(undefined), defaultCommunicationPreferences());
});

test("without a verified number no channel is enabled", () => {
  const saved = validateCommunicationPreferences(input({ number: "+33 6 12 34 56 78" }), false);
  assert.equal(saved.number, PHONE);
  assert.deepEqual(saved.channels, { whatsapp: false, sms: false });
  assert.deepEqual(Object.values(saved.priorityChannels), ["app", "app", "app"]);
});

test("a malformed number, a bad time, an unknown timezone and a DND end before the start are refused with their field", () => {
  const field = (overrides: Record<string, unknown>) => {
    try {
      validateCommunicationPreferences(input(overrides), true);
    } catch (error) {
      return (error as { field?: string }).field;
    }
    return undefined;
  };
  assert.equal(field({ number: "0612345678" }), "number");
  assert.equal(field({ workingHours: { start: "9am", end: "18:00", timezone: "UTC" } }), "workingHoursStart");
  assert.equal(field({ workingHours: { start: "09:00", end: "18:00", timezone: "Mars/Base" } }), "workingHoursTimezone");
  assert.equal(field({ workingHours: { start: "18:00", end: "09:00", timezone: "UTC" } }), "workingHoursEnd");
  assert.equal(field({ workingHours: { start: "18:00", end: "09:00", timezone: "UTC" }, doNotDisturb: false }), undefined, "an inverted range is fine while Do Not Disturb is off");
  assert.equal(field({ priorityChannels: { critical: "pager", important: "app", normal: "app" } }), "critical");
});

test("the service saves the settings on Veqi's seat at the team revision, and reloads them as saved", async () => {
  const harness = await harnessWithVeqi();
  const before = await harness.service.communicationSettings(OWNER);
  assert.equal(before.numberStatus, "not_connected");
  assert.equal(before.preferences.doNotDisturb, false);

  // Connecting a number: pending until it is proven on WhatsApp, channels stay off.
  await harness.service.updateCommunication(OWNER, input(), before.revision);
  const pending = await harness.service.communicationSettings(OWNER);
  assert.equal(pending.numberStatus, "pending");
  assert.deepEqual(pending.preferences.channels, { whatsapp: false, sms: false });

  await harness.store.saveChannelNumber({ channel: "whatsapp", address: PHONE, ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  await harness.service.updateCommunication(OWNER, input(), pending.revision);
  const verified = await harness.service.communicationSettings(OWNER);
  assert.equal(verified.numberStatus, "verified");
  assert.deepEqual(verified.preferences, validateCommunicationPreferences(input(), true));

  // Changing the number saves it alone and disables the channels until it is verified.
  await harness.service.updateCommunication(OWNER, { number: "+14155550123" }, verified.revision, true);
  const changed = await harness.service.communicationSettings(OWNER);
  assert.equal(changed.preferences.number, "+14155550123");
  assert.equal(changed.numberStatus, "pending");
  assert.deepEqual(changed.preferences.channels, { whatsapp: false, sms: false });
  assert.equal(changed.preferences.doNotDisturb, true, "the other settings are kept");
});

test("a stale revision is refused, and an invalid save stores nothing", async () => {
  const harness = await harnessWithVeqi();
  const { revision } = await harness.service.communicationSettings(OWNER);
  await harness.service.updateCommunication(OWNER, input(), revision);
  await assert.rejects(harness.service.updateCommunication(OWNER, input({ doNotDisturb: false }), revision), RevisionConflictError);
  const current = await harness.service.communicationSettings(OWNER);
  await assert.rejects(harness.service.updateCommunication(OWNER, input({ number: "nope" }), current.revision), ValidationError);
  assert.equal((await harness.service.communicationSettings(OWNER)).revision, current.revision);
  assert.equal(current.preferences.doNotDisturb, true);
});
