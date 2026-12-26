import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type StreamEvent, type StreamRequest } from "@/lib/council/providers";
import { liveSocketOf, liveTelephonySessionRequest, parseLiveVoiceEvent } from "@/lib/speech/live-voice";
import { defaultCommunicationPreferences } from "../agents/communication-preferences";
import { kairenIdentity } from "@/veqi/kairen/connector";
import { MemoryVeqiStore } from "@/veqi/core/store";
import { VeqiAssistant, type VeqiQuestion } from "@/veqi/kairen/assistant-adapter";
import { createVeqiRuntime } from "@/veqi/kairen/runtime";
import { PROPOSE_APPROVE_RELEASE_TOOL, type AssistantEvent } from "../assistant";
import type { ControlPlane } from "../runtime";
import type { AgentRole, CommunicationPreferences, Notification } from "../domain/types";
import { createHarness, OWNER } from "../test-harness";
import { ChannelConversationService } from "./conversation-service";
import { dispatchProactiveNotifications, resolveEscalation, type OutboundSender } from "./escalation";
import { TWILIO_SIGNATURE_HEADER, twilioSignature } from "./twilio";
import { signVoiceStreamToken, twilioVoiceConfig, TwilioVoiceCaller, verifyVoiceStreamToken, handleVoiceWebhook, type TwilioVoiceConfig, type VoiceWebhookDeps } from "./voice";
import { NOT_HEARD_REPLY, VoiceCallBridge, type BridgeLeg } from "./voice-bridge";
import { encodeFrame, FrameDecoder, OPCODE, websocketAccept } from "./voice-bridge-server";

const WEBHOOK_URL = "https://kairen.test/api/channels/voice";
const AUTH_TOKEN = "twilio-auth-token";
const OWNER_PHONE = "+33612345678";
const NOW = Date.parse("2026-10-19T10:00:00.000Z");
const CONFIG: TwilioVoiceConfig = { accountSid: "AC123", authToken: AUTH_TOKEN, streamUrl: "wss://voice.kairen.test/twilio/stream", from: "+14155550100" };

/** An incoming call as Twilio posts it, signed with the auth token unless `signature` is given. */
function incomingCall(fields: { sid?: string; from?: string; signature?: string } = {}): Request {
  const params = new URLSearchParams({ CallSid: fields.sid ?? "CA0001", AccountSid: "AC123", From: fields.from ?? OWNER_PHONE, To: "+14155550100", Direction: "inbound", CallStatus: "ringing" });
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", [TWILIO_SIGNATURE_HEADER]: fields.signature ?? twilioSignature(AUTH_TOKEN, WEBHOOK_URL, params) },
    body: params.toString(),
  });
}

function streamToken(xml: string): string {
  return /<Parameter name="token" value="([^"]+)"\/>/.exec(xml)?.[1] ?? "";
}

async function webhookSetup(phone = true) {
  const harness = createHarness();
  await harness.store.saveChannelNumber({ channel: "whatsapp", address: OWNER_PHONE, ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  const deps: VoiceWebhookDeps = {
    enabled: true,
    config: CONFIG,
    store: harness.store,
    communication: async () => ({ channels: { whatsapp: true, sms: false, phone } }),
    now: () => NOW,
  };
  return { harness, deps };
}

test("a call from the owner's verified number is connected to the voice bridge with a signed token", async () => {
  const { deps } = await webhookSetup();
  const response = await handleVoiceWebhook(incomingCall(), deps);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/xml; charset=utf-8");
  const xml = await response.text();
  assert.match(xml, /<Connect><Stream url="wss:\/\/voice\.kairen\.test\/twilio\/stream">/);
  assert.deepEqual(verifyVoiceStreamToken(AUTH_TOKEN, streamToken(xml), NOW), { address: OWNER_PHONE, direction: "inbound", expiresAt: NOW + 5 * 60_000 });
  // Twilio retrying the same call does not open a second stream.
  assert.match(await (await handleVoiceWebhook(incomingCall(), deps)).text(), /<Reject/);
});

test("the voice webhook: 404 with the flag off, 503 unconfigured, 403 unsigned, a stranger or a disabled Phone channel rejected", async () => {
  const { deps } = await webhookSetup();
  assert.equal((await handleVoiceWebhook(incomingCall(), { ...deps, enabled: false })).status, 404);
  assert.equal((await handleVoiceWebhook(incomingCall(), { ...deps, config: undefined })).status, 503);
  assert.equal((await handleVoiceWebhook(incomingCall({ signature: "forged" }), deps)).status, 403);
  assert.match(await (await handleVoiceWebhook(incomingCall({ from: "+15550001111" }), deps)).text(), /<Reject reason="busy"\/>/);
  const off = await webhookSetup(false);
  assert.match(await (await handleVoiceWebhook(incomingCall(), off.deps)).text(), /<Reject/);
});

test("voice stream tokens: a tampered, expired or malformed one is refused", () => {
  const token = signVoiceStreamToken(AUTH_TOKEN, { address: OWNER_PHONE, direction: "outbound", message: "Critical failure", expiresAt: NOW + 1000 });
  assert.equal(verifyVoiceStreamToken(AUTH_TOKEN, token, NOW)?.message, "Critical failure");
  assert.equal(verifyVoiceStreamToken("another-secret", token, NOW), undefined);
  assert.equal(verifyVoiceStreamToken(AUTH_TOKEN, token, NOW + 2000), undefined);
  const [payload, signature] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ address: "+15550001111", direction: "inbound", expiresAt: NOW + 1000 })).toString("base64url");
  assert.equal(verifyVoiceStreamToken(AUTH_TOKEN, `${forged}.${signature}`, NOW), undefined);
  assert.equal(verifyVoiceStreamToken(AUTH_TOKEN, payload, NOW), undefined);
  assert.equal(verifyVoiceStreamToken(AUTH_TOKEN, undefined, NOW), undefined);
});

test("twilioVoiceConfig needs the account, its token and a wss:// bridge", () => {
  const env = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_VOICE_STREAM_URL: "wss://bridge.test/twilio/stream" };
  assert.deepEqual(twilioVoiceConfig(env), { accountSid: "AC1", authToken: "t", streamUrl: "wss://bridge.test/twilio/stream" });
  assert.equal(twilioVoiceConfig({ ...env, TWILIO_VOICE_STREAM_URL: "http://bridge.test" }), undefined);
  assert.equal(twilioVoiceConfig({ ...env, TWILIO_VOICE_FROM: "+14155550100" })?.from, "+14155550100");
});

/** A leg of the call, recorded. */
function recordingLeg(): BridgeLeg & { sent: Record<string, unknown>[]; closed: boolean } {
  const leg = {
    sent: [] as Record<string, unknown>[],
    closed: false,
    send(message: Record<string, unknown>) {
      leg.sent.push(message);
    },
    close() {
      leg.closed = true;
    },
  };
  return leg;
}

/** The assistant, faked: answers naming the project, or plays `play`. */
function fakeAssistant(play?: (question: VeqiQuestion) => AsyncGenerator<AssistantEvent>) {
  const questions: VeqiQuestion[] = [];
  return {
    questions,
    ask(question: VeqiQuestion) {
      questions.push(question);
      return (
        play?.(question) ??
        (async function* (): AsyncGenerator<AssistantEvent> {
          yield { type: "text", text: `**${question.slug}** has two missions in progress.` };
          yield { type: "done" };
        })()
      );
    },
  };
}

async function bridgeSetup(options: { assistant?: Pick<VeqiAssistant, "ask">; token?: string; harness?: ReturnType<typeof createHarness> } = {}) {
  const harness = options.harness ?? createHarness();
  const atlas = options.harness ? (await harness.service.listProjects(OWNER))[0] : await harness.createProject({ name: "Atlas", description: "Maps", brief: "Atlas draws maps." });
  await harness.store.saveChannelNumber({ channel: "whatsapp", address: OWNER_PHONE, ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  const assistant = options.assistant ?? fakeAssistant();
  const conversations = new ChannelConversationService({ service: harness.service, chat: assistant });
  const telephony = recordingLeg();
  const live = recordingLeg();
  const instructions: string[] = [];
  const bridge = new VoiceCallBridge({
    telephony,
    secret: AUTH_TOKEN,
    store: harness.store,
    conversations: () => conversations,
    connectLive: async (text) => {
      instructions.push(text);
      return live;
    },
    now: () => NOW,
  });
  const token = options.token ?? signVoiceStreamToken(AUTH_TOKEN, { address: OWNER_PHONE, direction: "inbound", expiresAt: NOW + 60_000 });
  await bridge.handleTelephony(JSON.stringify({ event: "connected", protocol: "Call" }));
  await bridge.handleTelephony(JSON.stringify({ event: "start", streamSid: "MZ1", start: { streamSid: "MZ1", callSid: "CA0001", customParameters: { token } } }));
  /** The caller says `text`, then the voice delegates; resolves once Veqi's answer is handed to the voice. */
  async function ask(text: string, id: string) {
    bridge.handleLive({ type: "session.input_transcript.delta", delta: text });
    const before = live.sent.length;
    bridge.handleLive({ type: "session.delegation.created", delegation: { id, target: "client" } });
    for (let tries = 0; tries < 200 && !live.sent.slice(before).some((event) => event.delegation_id === id); tries++) await new Promise((resolve) => setImmediate(resolve));
    return live.sent.slice(before).filter((event) => event.delegation_id === id).map((event) => String(event.content)).join(" ");
  }
  return { harness, atlas, assistant, telephony, live, instructions, bridge, ask };
}

test("a call is a two-way conversation: audio flows both ways and Veqi answers project questions on the project's thread", async () => {
  const { harness, atlas, assistant, telephony, live, instructions, bridge, ask } = await bridgeSetup();
  assert.equal(instructions.length, 1);
  await bridge.handleTelephony(JSON.stringify({ event: "media", streamSid: "MZ1", media: { track: "inbound", payload: "AAEC" } }));
  assert.deepEqual(live.sent[0], { type: "session.input_audio.append", audio: "AAEC" });

  bridge.handleLive({ type: "session.output_audio.delta", delta: "/w8P" });
  assert.deepEqual(telephony.sent.slice(-2), [
    { event: "media", streamSid: "MZ1", media: { payload: "/w8P" } },
    { event: "mark", streamSid: "MZ1", mark: { name: "veqi-1" } },
  ]);
  assert.equal(bridge.speaking, true);
  await bridge.handleTelephony(JSON.stringify({ event: "mark", streamSid: "MZ1", mark: { name: "veqi-1" } }));
  assert.equal(bridge.speaking, false);

  const said = await ask("How is Atlas going?", "del-1");
  assert.equal(said, `${atlas.slug} has two missions in progress.`);
  assert.deepEqual((assistant as ReturnType<typeof fakeAssistant>).questions[0], { ownerId: OWNER, slug: atlas.slug, message: "How is Atlas going?", surface: "voice", signal: (assistant as ReturnType<typeof fakeAssistant>).questions[0].signal });
  assert.equal((await harness.store.getChannelNumber("whatsapp", OWNER_PHONE))?.lastProjectId, atlas.id);
  assert.equal(await ask("", "del-2"), NOT_HEARD_REPLY);

  await bridge.handleTelephony(JSON.stringify({ event: "stop", streamSid: "MZ1" }));
  assert.equal(live.closed, true);
  assert.equal(telephony.closed, true);
});

test("interrupting Veqi mid-sentence clears the call's audio and is reflected in the next answer, without restarting the call", async () => {
  const { assistant, telephony, live, bridge, ask } = await bridgeSetup();
  await ask("How is Atlas going?", "del-1");
  // Veqi is saying the answer: two frames queued on the call, the first words transcribed.
  bridge.handleLive({ type: "session.output_transcript.delta", delta: "Atlas has two missions" });
  bridge.handleLive({ type: "session.output_audio.delta", delta: "AAAA" });
  bridge.handleLive({ type: "session.output_audio.delta", delta: "BBBB" });
  bridge.handleLive({ type: "session.input_speech.started" });
  assert.deepEqual(telephony.sent.at(-1), { event: "clear", streamSid: "MZ1" });
  assert.equal(bridge.speaking, false);

  await ask("Stop, which one is blocked?", "del-2");
  const fake = assistant as ReturnType<typeof fakeAssistant>;
  const last = fake.questions[1];
  assert.ok(last.ideaSessionId === undefined);
  assert.match(last.note ?? "", /interrupted your previous answer\. They only heard: "Atlas has two missions"/);
  // The thread keeps the owner's words only: the note is read with this message, never kept.
  assert.equal(last.message, "Stop, which one is blocked?");
  // The call went on: same live session, never closed.
  assert.equal(live.closed, false);
  assert.equal(telephony.closed, false);
  // Nothing to interrupt: speech while Veqi is silent clears nothing.
  const sent = telephony.sent.length;
  bridge.handleLive({ type: "session.input_speech.started" });
  assert.equal(telephony.sent.length, sent);
});

test("speaking over an answer still being prepared drops it, and the next answer is told so", async () => {
  let release: () => void = () => undefined;
  let asked = 0;
  const assistant = fakeAssistant(() => {
    const turn = (asked += 1);
    return (async function* (): AsyncGenerator<AssistantEvent> {
      if (turn === 1) await new Promise<void>((resolve) => (release = resolve));
      yield { type: "text", text: `Answer ${turn}` };
      yield { type: "done" };
    })();
  });
  const { live, bridge, ask } = await bridgeSetup({ assistant });
  bridge.handleLive({ type: "session.input_transcript.delta", delta: "Tell me about Atlas" });
  bridge.handleLive({ type: "session.delegation.created", delegation: { id: "del-1" } });
  await new Promise((resolve) => setImmediate(resolve));
  bridge.handleLive({ type: "session.input_speech.started" });
  assert.equal(assistant.questions[0].signal?.aborted, true);
  release();
  const said = await ask("Actually, what about the release?", "del-2");
  assert.ok(said.startsWith("Answer"));
  assert.equal(live.sent.some((event) => event.delegation_id === "del-1"), false);
  const second = assistant.questions[1];
  assert.ok(second.ideaSessionId === undefined);
  assert.match(second.note ?? "", /interrupted you while you were preparing an answer to: "Tell me about Atlas"/);
});

test("a stream without a valid token, or for a number no longer verified, is hung up before any live session", async () => {
  const forged = await bridgeSetup({ token: "forged.token" });
  assert.equal(forged.telephony.closed, true);
  assert.equal(forged.instructions.length, 0);
  const stranger = await bridgeSetup({ token: signVoiceStreamToken(AUTH_TOKEN, { address: "+15550001111", direction: "inbound", expiresAt: NOW + 60_000 }) });
  assert.equal(stranger.telephony.closed, true);
  assert.equal(stranger.instructions.length, 0);
});

const MODEL = { id: "anthropic.haiku", label: "Claude Haiku", provider: "anthropic" as const, model: "claude-haiku-4-5", effort: false };

/** The model double: plays `turns` in order. */
function scriptedGateway(turns: Array<{ text?: string; calls?: Array<{ name: string; arguments?: unknown }> }>) {
  const requests: StreamRequest[] = [];
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke() {
      throw new Error("the Assistant streams");
    },
    async *stream(request): AsyncGenerator<StreamEvent> {
      requests.push(structuredClone(request));
      const turn = turns.shift() ?? { text: "done" };
      if (turn.text) yield { type: "text_delta", text: turn.text };
      for (const [index, call] of (turn.calls ?? []).entries()) yield { type: "tool_call", id: `call-${requests.length}-${index}`, name: call.name, arguments: call.arguments ?? {} };
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } };
      yield { type: "end_turn", stopReason: turn.calls?.length ? "tool_use" : "end_turn", model: request.model };
    },
  };
  const registry = new ModelRegistry([{ id: MODEL.id, label: MODEL.label, provider: "anthropic", model: MODEL.model, family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } }]);
  return { gateway: new ModelGateway(registry, [adapter]), requests };
}

test("approving a release on the phone still needs the confirmation in Kairen: the release stays awaiting approval", async () => {
  const previous = process.env.FEATURE_FLAG_REN_WRITE_ACCESS;
  process.env.FEATURE_FLAG_REN_WRITE_ACCESS = "true";
  try {
    const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
    const project = await harness.createProject({ name: "Atlas", description: "Maps", brief: "Atlas draws maps." });
    const current = (await harness.store.getOwnerTeam(OWNER))!;
    await harness.store.saveOwnerTeam({ ...current, team: [...current.team.filter((seat) => seat.role !== "assistant"), { role: "assistant" as AgentRole, agentId: "claude" }] });
    for (const open of (await harness.store.listReleases(project.id)).filter((release) => release.status !== "released")) {
      await harness.store.updateRelease({ ...open, status: "released", releasedAt: "2026-01-01T00:00:00.000Z" });
    }
    await harness.store.createRelease({ projectId: project.id, missionIds: [], revision: 0, id: "rel-1", version: "0.3.0", status: "ready", notes: "", createdAt: "2026-03-01T00:00:00.000Z" });
    const scripted = scriptedGateway([{ calls: [{ name: PROPOSE_APPROVE_RELEASE_TOOL, arguments: { project: project.slug } }] }, { text: "I prepared the approval." }, { text: "It needs your confirmation in Kairen." }]);
    const control = { store: harness.store, service: harness.service, agents: harness.agents, gateway: scripted.gateway, logger: { log: () => undefined } } as unknown as ControlPlane;
    const veqi = createVeqiRuntime({ control, env: { KAIREN_ALLOWED_EMAILS: "owner@example.com" } as unknown as NodeJS.ProcessEnv, store: new MemoryVeqiStore() });
    // A call reaches the account the owner made on their first visit to Kairen.
    await veqi.accounts.resolve(kairenIdentity({ id: OWNER, email: "owner@example.com" }));
    const assistant = new VeqiAssistant({ veqi });
    const { ask, live } = await bridgeSetup({ assistant, harness });

    const said = await ask("Approve the Atlas release", "del-1");
    assert.match(said, /I prepared the approval\.\nProposed: .*0\.3\.0.*\. Open Kairen to confirm it\./);
    assert.equal((await harness.store.listReleases(project.id)).find((release) => release.id === "rel-1")?.status, "ready");
    // Saying yes on the phone is one more message to Veqi, not a confirmation.
    await ask("Yes, I confirm", "del-2");
    assert.equal((await harness.store.listReleases(project.id)).find((release) => release.id === "rel-1")?.status, "ready");
    assert.equal(live.closed, false);
  } finally {
    if (previous === undefined) delete process.env.FEATURE_FLAG_REN_WRITE_ACCESS;
    else process.env.FEATURE_FLAG_REN_WRITE_ACCESS = previous;
  }
});

test("a call Veqi places opens its session with the event to tell first", async () => {
  const token = signVoiceStreamToken(AUTH_TOKEN, { address: OWNER_PHONE, direction: "outbound", message: "Critical failure: Deploy broke\nOpen in Kairen: https://kairen.test/x", expiresAt: NOW + 60_000 });
  const { instructions } = await bridgeSetup({ token });
  assert.match(instructions[0], /pourquoi tu appelles : Critical failure: Deploy broke/);
  assert.doesNotMatch(instructions[0], /https:/);
});

test("TwilioVoiceCaller places the call through Twilio's Calls API, connected to the bridge with the event", async () => {
  const calls: { url: string; params: URLSearchParams }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), params: new URLSearchParams(String(init?.body)) });
    return new Response("{}", { status: 201 });
  }) as typeof fetch;
  await new TwilioVoiceCaller({ ...CONFIG, from: "+14155550100" }, fetchImpl, () => NOW).send(OWNER_PHONE, "Critical failure: Deploy broke");
  assert.equal(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC123/Calls.json");
  assert.equal(calls[0].params.get("To"), OWNER_PHONE);
  assert.equal(calls[0].params.get("From"), "+14155550100");
  const twiml = calls[0].params.get("Twiml") ?? "";
  assert.match(twiml, /<Stream url="wss:\/\/voice\.kairen\.test\/twilio\/stream">/);
  assert.deepEqual(verifyVoiceStreamToken(AUTH_TOKEN, streamToken(twiml), NOW), { address: OWNER_PHONE, direction: "outbound", message: "Critical failure: Deploy broke", expiresAt: NOW + 5 * 60_000 });
  const refused = (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch;
  await assert.rejects(new TwilioVoiceCaller({ ...CONFIG, from: "+14155550100" }, refused).send(OWNER_PHONE, "x"));
});

function preferences(overrides: Partial<CommunicationPreferences> = {}): CommunicationPreferences {
  return {
    ...defaultCommunicationPreferences(),
    number: OWNER_PHONE,
    channels: { whatsapp: true, sms: true, phone: true },
    priorityChannels: { critical: "whatsapp", important: "whatsapp", normal: "whatsapp" },
    proactiveCalls: true,
    ...overrides,
  };
}

test("a critical event calls the owner first when proactive calls are allowed, and never otherwise", () => {
  const at = new Date(NOW);
  assert.deepEqual(resolveEscalation(preferences(), "critical", at), { kind: "send", channels: ["phone", "whatsapp", "sms"] });
  assert.deepEqual(resolveEscalation(preferences({ priorityChannels: { critical: "app", important: "app", normal: "app" } }), "critical", at), { kind: "send", channels: ["phone"] });
  assert.deepEqual(resolveEscalation(preferences(), "important", at), { kind: "send", channels: ["whatsapp", "sms"] });
  assert.deepEqual(resolveEscalation(preferences({ proactiveCalls: false }), "critical", at), { kind: "send", channels: ["whatsapp", "sms"] });
  assert.deepEqual(resolveEscalation(preferences({ channels: { whatsapp: true, sms: true, phone: false } }), "critical", at), { kind: "send", channels: ["whatsapp", "sms"] });
});

test("a critical failure places a call; a call Twilio refuses falls back to WhatsApp", async () => {
  const sender = (fail: boolean): OutboundSender & { sent: string[] } => {
    const sent: string[] = [];
    return {
      sent,
      async send(to, text) {
        if (fail) throw new Error("refused");
        sent.push(`${to}|${text}`);
      },
    };
  };
  const notification: Notification = { id: "n1", ownerId: OWNER, itemKey: "item-1", title: "Deploy broke", href: "/projects/atlas", createdAt: new Date(NOW).toISOString() };
  const items = [{ key: "item-1", category: "blocked_mission" as const, decision: { id: "d", kind: "agent_failure" as const, options: [] } }];
  const phone = sender(false);
  const whatsapp = sender(false);
  const outcomes = await dispatchProactiveNotifications({ store: { claimChannelDelivery: async () => true }, senders: { phone, whatsapp }, preferences: preferences(), notifications: [notification], items, now: new Date(NOW) });
  assert.deepEqual(outcomes, [{ notificationId: "n1", status: "sent", channel: "phone", attempts: ["phone"] }]);
  assert.match(phone.sent[0], /^\+33612345678\|Critical failure: Deploy broke/);
  assert.equal(whatsapp.sent.length, 0);

  const fallback = sender(false);
  const retried = await dispatchProactiveNotifications({ store: { claimChannelDelivery: async () => true }, senders: { phone: sender(true), whatsapp: fallback }, preferences: preferences(), notifications: [notification], items, now: new Date(NOW) });
  assert.deepEqual(retried, [{ notificationId: "n1", status: "sent", channel: "whatsapp", attempts: ["phone", "whatsapp"] }]);
});

test("the bridge's WebSocket framing: the RFC's accept key, masked and fragmented client frames, server frames", () => {
  assert.equal(websocketAccept("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  const masked = (opcode: number, text: string, final = true) => {
    const data = Buffer.from(text);
    const mask = Buffer.from([1, 2, 3, 4]);
    const body = Buffer.from(data.map((byte, index) => byte ^ mask[index % 4]));
    return Buffer.concat([Buffer.from([(final ? 0x80 : 0) | opcode, 0x80 | data.length]), mask, body]);
  };
  const decoder = new FrameDecoder();
  const frames = Buffer.concat([masked(OPCODE.text, '{"event":', false), masked(OPCODE.ping, "hi"), masked(OPCODE.continuation, '"start"}')]);
  assert.deepEqual(decoder.push(frames.subarray(0, 5)), []);
  const messages = decoder.push(frames.subarray(5));
  assert.equal(messages.length, 2);
  assert.equal(messages[0].payload.toString(), "hi");
  assert.equal(messages[1].opcode, OPCODE.text);
  assert.equal(messages[1].payload.toString(), '{"event":"start"}');
  // The ping (a control frame) comes out as soon as it is read; the fragmented text once whole.
  assert.deepEqual([...encodeFrame(OPCODE.text, "ok")], [0x81, 2, 0x6f, 0x6b]);
  const long = encodeFrame(OPCODE.text, "x".repeat(300));
  assert.equal(long[1], 126);
  assert.equal(long.readUInt16BE(2), 300);
});

test("live-voice: telephony sessions stream µ-law over a WebSocket; barge-in and audio events are read", () => {
  const request = liveTelephonySessionRequest({ model: "gpt-live-1", voice: "brise", url: "https://api.test/live" }, "Be Veqi.") as { session: { audio: unknown; delegation: unknown }; transport: unknown };
  assert.deepEqual(request.session.audio, { input: { format: "g711_ulaw" }, output: { voice: "brise", format: "g711_ulaw" } });
  assert.deepEqual(request.session.delegation, { type: "client" });
  assert.deepEqual(request.transport, { type: "websocket" });
  assert.deepEqual(liveSocketOf({ transport: { url: "wss://api.test/live/s1", token: "ek_1" } }), { url: "wss://api.test/live/s1", token: "ek_1" });
  assert.equal(liveSocketOf({ transport: { url: "https://not-a-socket" } }), undefined);
  assert.deepEqual(parseLiveVoiceEvent({ type: "session.input_speech.started" }), { type: "speech-started" });
  assert.deepEqual(parseLiveVoiceEvent({ type: "session.output_audio.delta", delta: "AAAA" }), { type: "voice-audio", delta: "AAAA" });
});
