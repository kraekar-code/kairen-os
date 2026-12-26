import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { defaultCommunicationPreferences } from "../agents/communication-preferences";
import { createLanguageModelProvider } from "../agents/language-model";
import type { CommunicationPreferences, Decision, DecisionKind, Notification } from "../domain/types";
import { proactiveFromEnv } from "../runtime";
import { MemoryControlStore } from "../store/store";
import { createHarness, OWNER, simulationTeam } from "../test-harness";
import {
  dispatchProactiveNotifications,
  EVENT_PRIORITY,
  nextWindowOpening,
  proactiveEvent,
  proactiveMessage,
  resolveEscalation,
  withinWorkingHours,
  type OutboundChannel,
  type OutboundSender,
} from "./escalation";
import { TwilioSmsSender, TwilioWhatsAppProvider } from "./twilio";

const PHONE = "+33612345678";
/** Monday 19 October 2026, 22:00 UTC: outside 09:00–18:00 UTC. */
const NIGHT = new Date("2026-10-19T22:00:00.000Z");
/** The next morning, 09:05 UTC: inside. */
const MORNING = new Date("2026-10-20T09:05:00.000Z");

function preferences(overrides: Partial<CommunicationPreferences> = {}): CommunicationPreferences {
  return {
    ...defaultCommunicationPreferences(),
    number: PHONE,
    channels: { whatsapp: true, sms: true, phone: false },
    priorityChannels: { critical: "whatsapp", important: "whatsapp", normal: "whatsapp" },
    workingHours: { start: "09:00", end: "18:00", timezone: "UTC" },
    doNotDisturb: true,
    ...overrides,
  };
}

/** A channel provider's double: records what it sent, or refuses everything with `fail`. */
function fakeSender(fail = false): OutboundSender & { sent: { to: string; text: string }[] } {
  const sent: { to: string; text: string }[] = [];
  return {
    sent,
    async send(to, text) {
      if (fail) throw new Error("refused");
      sent.push({ to, text });
    },
  };
}

function notification(id: string, itemKey: string, createdAt = NIGHT.toISOString()): Notification {
  return { id, ownerId: OWNER, itemKey, title: `Item ${id}`, href: "/projects/snapnotes/missions/3", createdAt };
}

test("attention items map to proactive events and priorities", () => {
  assert.equal(proactiveEvent({ category: "blocked_mission" }), "mission_blocked");
  assert.equal(proactiveEvent({ category: "clarification", decision: { id: "d", kind: "clarification", options: [] } }), "decision_needed");
  assert.equal(proactiveEvent({ category: "product_decision" }), "decision_needed");
  assert.equal(proactiveEvent({ category: "release_decision" }), "release_ready");
  assert.equal(proactiveEvent({ category: "merge_approval" }), "release_ready");
  assert.equal(proactiveEvent({ category: "blocked_mission", decision: { id: "d", kind: "agent_failure", options: [] } }), "critical_failure");
  assert.equal(EVENT_PRIORITY.critical_failure, "critical");
  assert.equal(EVENT_PRIORITY.mission_blocked, "important");
  assert.equal(EVENT_PRIORITY.decision_needed, "important");
  assert.equal(EVENT_PRIORITY.release_ready, "normal");
});

test("the resolver sends on the priority's channel, with SMS as fallback for important and critical WhatsApp messages", () => {
  assert.deepEqual(resolveEscalation(preferences(), "important", MORNING), { kind: "send", channels: ["whatsapp", "sms"] });
  assert.deepEqual(resolveEscalation(preferences(), "critical", MORNING), { kind: "send", channels: ["whatsapp", "sms"] });
  assert.deepEqual(resolveEscalation(preferences(), "normal", MORNING), { kind: "send", channels: ["whatsapp"] });
  assert.deepEqual(resolveEscalation(preferences({ channels: { whatsapp: true, sms: false, phone: false } }), "important", MORNING), { kind: "send", channels: ["whatsapp"] });
  assert.deepEqual(resolveEscalation(preferences({ priorityChannels: { critical: "sms", important: "sms", normal: "app" } }), "important", MORNING), { kind: "send", channels: ["sms"] });
  assert.deepEqual(resolveEscalation(preferences({ priorityChannels: { critical: "app", important: "app", normal: "app" } }), "critical", MORNING), { kind: "app" });
  // A disabled channel is the Kairen app, and no number means nothing leaves Kairen.
  assert.deepEqual(resolveEscalation(preferences({ channels: { whatsapp: false, sms: false, phone: false } }), "important", MORNING), { kind: "app" });
  assert.deepEqual(resolveEscalation(preferences({ number: undefined }), "critical", MORNING), { kind: "app" });
  // No calls yet: Phone goes to WhatsApp.
  assert.deepEqual(resolveEscalation(preferences({ channels: { whatsapp: true, sms: false, phone: true }, priorityChannels: { critical: "phone", important: "app", normal: "app" } }), "critical", MORNING), { kind: "send", channels: ["whatsapp"] });
});

test("outside the working hours Do Not Disturb holds a message until the window opens, except a critical one", () => {
  assert.deepEqual(resolveEscalation(preferences(), "important", NIGHT), { kind: "hold", until: "2026-10-20T09:00:00.000Z" });
  assert.deepEqual(resolveEscalation(preferences(), "normal", NIGHT), { kind: "hold", until: "2026-10-20T09:00:00.000Z" });
  assert.deepEqual(resolveEscalation(preferences(), "critical", NIGHT), { kind: "send", channels: ["whatsapp", "sms"] });
  assert.deepEqual(resolveEscalation(preferences({ doNotDisturb: false }), "important", NIGHT), { kind: "send", channels: ["whatsapp", "sms"] });
});

test("working hours are read in the owner's timezone", () => {
  const paris = { start: "09:00", end: "18:00", timezone: "Europe/Paris" };
  // 07:30 UTC is 09:30 in Paris (CEST, UTC+2) on 20 October 2026.
  assert.equal(withinWorkingHours(paris, new Date("2026-10-20T07:30:00.000Z")), true);
  assert.equal(withinWorkingHours(paris, new Date("2026-10-20T06:30:00.000Z")), false);
  assert.equal(withinWorkingHours(paris, new Date("2026-10-20T16:30:00.000Z")), false);
  assert.equal(nextWindowOpening(paris, new Date("2026-10-20T06:30:00.000Z")).toISOString(), "2026-10-20T07:00:00.000Z");
});

test("the message names the event and links to the item on Kairen's address", () => {
  assert.equal(proactiveMessage("mission_blocked", { title: "Mission #3 is blocked", href: "/projects/snapnotes/missions/3" }, "https://kairen.test/"), "Mission blocked: Mission #3 is blocked\nOpen in Kairen: https://kairen.test/projects/snapnotes/missions/3");
  assert.equal(proactiveMessage("decision_needed", { title: "Pick one", href: "/projects/snapnotes" }), "Decision needed: Pick one\nOpen in Kairen: /projects/snapnotes");
});

test("an important message WhatsApp refuses is retried on SMS, and sent once only", async () => {
  const store = new MemoryControlStore();
  const whatsapp = fakeSender(true);
  const sms = fakeSender();
  const input = {
    store,
    senders: { whatsapp, sms },
    preferences: preferences(),
    notifications: [notification("n1", "blocked:m1")],
    items: [{ key: "blocked:m1", category: "blocked_mission" as const }],
    now: MORNING,
  };
  assert.deepEqual(await dispatchProactiveNotifications(input), [{ notificationId: "n1", status: "sent", channel: "sms", attempts: ["whatsapp", "sms"] }]);
  assert.deepEqual(sms.sent, [{ to: PHONE, text: "Mission blocked: Item n1\nOpen in Kairen: /projects/snapnotes/missions/3" }]);
  assert.deepEqual(await dispatchProactiveNotifications(input), [{ notificationId: "n1", status: "duplicate" }]);
  assert.equal(sms.sent.length, 1);
});

test("a normal message has no SMS fallback, and one that no channel takes is reported undelivered", async () => {
  const sms = fakeSender();
  const outcomes = await dispatchProactiveNotifications({
    store: new MemoryControlStore(),
    senders: { whatsapp: fakeSender(true), sms },
    preferences: preferences(),
    notifications: [notification("n1", "merge:m1")],
    items: [{ key: "merge:m1", category: "merge_approval" }],
    now: MORNING,
  });
  assert.deepEqual(outcomes, [{ notificationId: "n1", status: "failed", attempts: ["whatsapp"] }]);
  assert.equal(sms.sent.length, 0);
});

test("read, resolved and old notifications are not sent", async () => {
  const whatsapp = fakeSender();
  const outcomes = await dispatchProactiveNotifications({
    store: new MemoryControlStore(),
    senders: { whatsapp },
    preferences: preferences(),
    notifications: [{ ...notification("read", "blocked:m1"), readAt: MORNING.toISOString() }, notification("resolved", "blocked:gone"), notification("old", "blocked:m2", "2026-10-10T00:00:00.000Z")],
    items: [
      { key: "blocked:m1", category: "blocked_mission" },
      { key: "blocked:m2", category: "blocked_mission" },
    ],
    now: MORNING,
  });
  assert.deepEqual(outcomes, []);
  assert.equal(whatsapp.sent.length, 0);
});

function decision(id: string, projectId: string, kind: DecisionKind, createdAt: string): Decision {
  return { id, projectId, kind, question: `Question ${id}?`, options: [{ id: "yes", label: "Yes" }], allowFreeText: false, status: "open", createdAt };
}

async function setup(options: { proactive?: boolean; verified?: boolean; settings?: Partial<CommunicationPreferences> } = {}) {
  let clock = NIGHT;
  const senders: Record<Exclude<OutboundChannel, "phone">, ReturnType<typeof fakeSender>> = { whatsapp: fakeSender(), sms: fakeSender() };
  const harness = createHarness({
    now: () => clock,
    models: [{ id: "anthropic.opus", label: "Claude Opus 5", provider: "anthropic" as const, model: "claude-opus-5", effort: true }],
    providers: { anthropic: createLanguageModelProvider(new ModelGateway(new ModelRegistry([]), [])) },
    ...(options.proactive === false ? {} : { proactive: { senders, baseUrl: "https://kairen.test" } }) });
  const project = await harness.createProject();
  await harness.service.updateTeam(OWNER, [...simulationTeam(), { role: "assistant", agentId: "claude", model: "anthropic.opus" }]);
  if (options.verified !== false) await harness.store.saveChannelNumber({ channel: "whatsapp", address: PHONE, ownerId: OWNER, verifiedAt: NIGHT.toISOString() });
  const { revision } = await harness.service.communicationSettings(OWNER);
  const { number, ...rest } = preferences(options.settings);
  await harness.service.updateCommunication(OWNER, { ...rest, number }, revision);
  return { harness, project, senders, setClock: (next: Date) => (clock = next) };
}

test("a decision needed reaches the owner on WhatsApp when Kairen syncs, without them opening Kairen", async () => {
  const { harness, project, senders } = await setup({ settings: { doNotDisturb: false } });
  await harness.store.saveDecision(decision("d-1", project.id, "clarification", NIGHT.toISOString()));
  assert.equal((await harness.service.syncNotifications(project.id)).length, 1);
  assert.equal(senders.whatsapp.sent.length, 1);
  assert.equal(senders.whatsapp.sent[0].to, PHONE);
  assert.match(senders.whatsapp.sent[0].text, /^Decision needed: /);
  assert.match(senders.whatsapp.sent[0].text, new RegExp(`Open in Kairen: https://kairen\\.test/projects/${project.slug}`));
  assert.equal(senders.sms.sent.length, 0);
  // The next sync sends nothing again.
  await harness.service.syncNotifications(project.id);
  assert.equal(senders.whatsapp.sent.length, 1);
});

test("an important message is held outside the working hours and sent once they open; a critical one is not held", async () => {
  const { harness, project, senders, setClock } = await setup();
  await harness.store.saveDecision(decision("d-1", project.id, "clarification", NIGHT.toISOString()));
  await harness.store.saveDecision(decision("d-2", project.id, "agent_failure", NIGHT.toISOString()));
  await harness.service.syncNotifications(project.id);
  assert.deepEqual(senders.whatsapp.sent.map((sent) => sent.text.split(":")[0]), ["Critical failure"]);

  setClock(new Date("2026-10-20T08:59:00.000Z"));
  await harness.service.syncNotifications(project.id);
  assert.equal(senders.whatsapp.sent.length, 1, "still held before 09:00");

  setClock(MORNING);
  await harness.service.syncNotifications(project.id);
  assert.deepEqual(senders.whatsapp.sent.map((sent) => sent.text.split(":")[0]), ["Critical failure", "Decision needed"]);
});

test("a held message the owner answers before the window opens is never sent", async () => {
  const { harness, project, senders, setClock } = await setup();
  await harness.store.saveDecision(decision("d-1", project.id, "clarification", NIGHT.toISOString()));
  await harness.service.syncNotifications(project.id);
  await harness.store.saveDecision({ ...decision("d-1", project.id, "clarification", NIGHT.toISOString()), status: "resolved" });
  setClock(MORNING);
  await harness.service.syncNotifications(project.id);
  assert.equal(senders.whatsapp.sent.length + senders.sms.sent.length, 0);
});

test("nothing leaves Kairen with the flag off (no proactive senders) or before the number is verified", async () => {
  for (const options of [{ proactive: false }, { verified: false }]) {
    const { harness, project, senders } = await setup({ ...options, settings: { doNotDisturb: false } });
    await harness.store.saveDecision(decision("d-1", project.id, "clarification", NIGHT.toISOString()));
    assert.equal((await harness.service.syncNotifications(project.id)).length, 1, "the in-app notification is kept");
    assert.equal(senders.whatsapp.sent.length + senders.sms.sent.length, 0);
  }
});

test("the Twilio senders: a WhatsApp refusal falls back to an SMS from TWILIO_SMS_FROM", async () => {
  const calls: URLSearchParams[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const params = new URLSearchParams(String(init?.body));
    calls.push(params);
    return new Response("{}", { status: params.get("From")?.startsWith("whatsapp:") ? 400 : 201 });
  }) as typeof fetch;
  const config = { accountSid: "AC1", authToken: "token", whatsappFrom: "+14155238886", smsFrom: "+14155550000" };
  const outcomes = await dispatchProactiveNotifications({
    store: new MemoryControlStore(),
    senders: { whatsapp: new TwilioWhatsAppProvider(config, fetchImpl), sms: new TwilioSmsSender(config, fetchImpl) },
    preferences: preferences({ doNotDisturb: false }),
    notifications: [notification("n1", "decision:d1")],
    items: [{ key: "decision:d1", category: "clarification" }],
    now: NIGHT,
  });
  assert.equal(outcomes[0].status, "sent");
  assert.deepEqual(
    calls.map((params) => [params.get("From"), params.get("To")]),
    [
      ["whatsapp:+14155238886", `whatsapp:${PHONE}`],
      ["+14155550000", PHONE],
    ],
  );
});

test("proactive senders are built only with the ren-multi-channel flag on and Twilio configured", () => {
  const twilio = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "token", TWILIO_WHATSAPP_FROM: "+14155238886" };
  assert.equal(proactiveFromEnv({ ...twilio, FEATURE_FLAG_REN_MULTI_CHANNEL: "false" } as unknown as NodeJS.ProcessEnv), undefined);
  assert.equal(proactiveFromEnv({ FEATURE_FLAG_REN_MULTI_CHANNEL: "true" } as unknown as NodeJS.ProcessEnv), undefined);
  const whatsappOnly = proactiveFromEnv({ ...twilio, FEATURE_FLAG_REN_MULTI_CHANNEL: "true" } as unknown as NodeJS.ProcessEnv);
  assert.deepEqual(Object.keys(whatsappOnly?.senders ?? {}), ["whatsapp"]);
  const both = proactiveFromEnv({ ...twilio, TWILIO_SMS_FROM: "+14155550000", KAIREN_PUBLIC_URL: "https://kairen.test", FEATURE_FLAG_REN_MULTI_CHANNEL: "true" } as unknown as NodeJS.ProcessEnv);
  assert.deepEqual(Object.keys(both?.senders ?? {}), ["whatsapp", "sms"]);
  assert.equal(both?.baseUrl, "https://kairen.test");
});
