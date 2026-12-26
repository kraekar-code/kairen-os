import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { NO_VEQI_ACCOUNT, type VeqiQuestion } from "@/veqi/kairen/assistant-adapter";
import type { AssistantEvent } from "../assistant";
import { defaultCommunicationPreferences } from "../agents/communication-preferences";
import { PostgresControlStore } from "../store/postgres-store";
import type { ControlStore } from "../store/store";
import { createHarness, OWNER } from "../test-harness";
import { ChannelConversationService, FAILURE_REPLY, projectForMessage } from "./conversation-service";
import { splitMessage, TWILIO_SIGNATURE_HEADER, twilioConfig, twilioSignature, TwilioWhatsAppProvider, validTwilioSignature, whatsappAddress } from "./twilio";
import { audioExtension, type ChannelWebhookDeps, handleChannelWebhook, TEXT_ONLY_REPLY, VOICE_NOTE_FAILED_REPLY } from "./webhook";

const WEBHOOK_URL = "https://kairen.test/api/channels/whatsapp";
const AUTH_TOKEN = "twilio-auth-token";
const OWNER_PHONE = "+33612345678";
const CONFIG = { accountSid: "AC123", authToken: AUTH_TOKEN, whatsappFrom: "+14155238886" };

/** Twilio's side: the REST calls Kairen makes to send a reply. */
function fakeTwilio(status = 201) {
  const sent: { url: string; params: URLSearchParams; authorization: string | null }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), params: new URLSearchParams(String(init?.body)), authorization: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify({ sid: `SM${sent.length}` }), { status });
  }) as typeof fetch;
  return { sent, provider: new TwilioWhatsAppProvider(CONFIG, fetchImpl) };
}

/** An inbound WhatsApp message as Twilio posts it, signed with the auth token unless `signature` is given. */
function inbound(fields: { sid?: string; from?: string; body?: string; signature?: string; media?: { url: string; contentType: string } }): Request {
  const params = new URLSearchParams({ MessageSid: fields.sid ?? "SM0001", AccountSid: "AC123", From: `whatsapp:${fields.from ?? OWNER_PHONE}`, To: "whatsapp:+14155238886", Body: fields.body ?? "", NumMedia: fields.media ? "1" : "0", ...(fields.media ? { MediaUrl0: fields.media.url, MediaContentType0: fields.media.contentType } : {}) });
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", [TWILIO_SIGNATURE_HEADER]: fields.signature ?? twilioSignature(AUTH_TOKEN, WEBHOOK_URL, params) },
    body: params.toString(),
  });
}

/** Veqi, faked: answers naming the project. */
function fakeAssistant(play?: (question: VeqiQuestion) => AsyncGenerator<AssistantEvent>) {
  const questions: VeqiQuestion[] = [];
  return {
    questions,
    ask(question: VeqiQuestion) {
      questions.push(question);
      return (
        play?.(question) ??
        (async function* (): AsyncGenerator<AssistantEvent> {
          yield { type: "text", text: `About ${question.slug}.` };
          yield { type: "done" };
        })()
      );
    },
  };
}

async function setup(options: { assistant?: ReturnType<typeof fakeAssistant>; twilioStatus?: number } = {}) {
  const harness = createHarness();
  const snapnotes = await harness.createProject();
  const atlas = await harness.createProject({ name: "Atlas", description: "Maps", brief: "Atlas draws maps." });
  await harness.store.saveChannelNumber({ channel: "whatsapp", address: OWNER_PHONE, ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  const assistant = options.assistant ?? fakeAssistant();
  const twilio = fakeTwilio(options.twilioStatus);
  const conversations = new ChannelConversationService({ service: harness.service, chat: assistant });
  let reached = 0;
  const pending: Promise<void>[] = [];
  const deps = {
    enabled: true,
    provider: twilio.provider,
    store: harness.store,
    conversations: () => {
      reached++;
      return conversations;
    },
    defer: (task: () => Promise<void>) => void pending.push(task()),
  };
  async function deliver(request: Request, overrides: Partial<ChannelWebhookDeps> = {}) {
    const response = await handleChannelWebhook(request, { ...deps, ...overrides });
    await Promise.all(pending.splice(0));
    return response;
  }
  return { harness, snapnotes, atlas, assistant, twilio, conversations, deliver, reached: () => reached };
}

test("a WhatsApp text naming a project is answered by the assistant about that project, through Twilio", async () => {
  const { harness, atlas, assistant, twilio, deliver } = await setup();
  const response = await deliver(inbound({ body: "How is Atlas going?" }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/xml; charset=utf-8");
  assert.equal(assistant.questions.length, 1);
  assert.deepEqual(assistant.questions[0], { ownerId: OWNER, slug: atlas.slug, message: "How is Atlas going?", surface: "whatsapp" });

  assert.equal(twilio.sent.length, 1);
  assert.equal(twilio.sent[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
  assert.equal(twilio.sent[0].authorization, `Basic ${Buffer.from(`AC123:${AUTH_TOKEN}`).toString("base64")}`);
  assert.equal(twilio.sent[0].params.get("To"), `whatsapp:${OWNER_PHONE}`);
  assert.equal(twilio.sent[0].params.get("From"), "whatsapp:+14155238886");
  assert.equal(twilio.sent[0].params.get("Body"), `About ${atlas.slug}.`);
  // The project is remembered for the next message that names none.
  assert.equal((await harness.store.getChannelNumber("whatsapp", OWNER_PHONE))?.lastProjectId, atlas.id);
  await deliver(inbound({ sid: "SM0002", body: "And what is blocked?" }));
  assert.equal(assistant.questions[1].slug, atlas.slug);
});

test("a webhook with an invalid or missing Twilio signature is rejected before the conversation service", async () => {
  const { assistant, twilio, deliver, reached } = await setup();
  const forged = await deliver(inbound({ body: "How is Atlas going?", signature: twilioSignature("another-token", WEBHOOK_URL, new URLSearchParams({ Body: "x" })) }));
  assert.equal(forged.status, 403);
  const unsigned = inbound({ body: "How is Atlas going?" });
  unsigned.headers.delete(TWILIO_SIGNATURE_HEADER);
  assert.equal((await deliver(unsigned)).status, 403);
  assert.equal(reached(), 0);
  assert.equal(assistant.questions.length, 0);
  assert.equal(twilio.sent.length, 0);
});

test("a webhook from a phone number no owner verified is rejected before the conversation service", async () => {
  const { harness, assistant, twilio, deliver, reached } = await setup();
  const response = await deliver(inbound({ from: "+15550001111", body: "How is Atlas going?" }));
  assert.equal(response.status, 403);
  assert.equal(reached(), 0);
  assert.equal(assistant.questions.length, 0);
  assert.equal(twilio.sent.length, 0);
  // Not even its delivery is recorded: a later verification lets the same message through.
  assert.equal(await harness.store.claimChannelDelivery("whatsapp", "SM0001", "2026-10-19T00:00:00.000Z"), true);
});

/** Saves the owner's team with a Ren seat that has `number` as its Communication number, not verified. */
async function claimNumber(store: Pick<ControlStore, "getOwnerTeam" | "saveOwnerTeam">, ownerId: string, number: string | undefined) {
  const revision = (await store.getOwnerTeam(ownerId))?.revision ?? 0;
  const communication = number ? { communication: { ...defaultCommunicationPreferences(), number } } : {};
  await store.saveOwnerTeam({ ownerId, revision, updatedAt: "2026-10-01T00:00:00.000Z", team: [{ role: "assistant", agentId: "claude", model: "anthropic.opus", ...communication }] });
}

test("the first message from the number an owner entered on the Communication page verifies it and is answered", async () => {
  const { harness, atlas, assistant, twilio, deliver } = await setup();
  const phone = "+19292910331";
  await claimNumber(harness.store, OWNER, phone);
  assert.equal((await harness.service.communicationSettings(OWNER)).numberStatus, "pending");

  const response = await deliver(inbound({ from: phone, body: "How is Atlas going?" }), { now: () => "2026-10-21T10:00:00.000Z" });
  assert.equal(response.status, 200);
  assert.deepEqual(await harness.store.getChannelNumber("whatsapp", phone), { channel: "whatsapp", address: phone, ownerId: OWNER, verifiedAt: "2026-10-21T10:00:00.000Z", lastProjectId: atlas.id });
  assert.equal((await harness.service.communicationSettings(OWNER)).numberStatus, "verified");
  assert.equal(assistant.questions.length, 1);
  assert.equal(assistant.questions[0].ownerId, OWNER);
  assert.equal(twilio.sent.length, 1);
  assert.equal(twilio.sent[0].params.get("To"), `whatsapp:${phone}`);
});

test("a number two owners entered is verified for neither", async () => {
  const { harness, twilio, deliver, reached } = await setup();
  const phone = "+19292910331";
  await claimNumber(harness.store, OWNER, phone);
  await claimNumber(harness.store, "someone-else", phone);

  assert.equal((await deliver(inbound({ from: phone, body: "Hi Ren" }))).status, 403);
  assert.equal(await harness.store.getChannelNumber("whatsapp", phone), undefined);
  assert.equal(reached(), 0);
  assert.equal(twilio.sent.length, 0);
});

test("a repeated delivery of the same inbound message produces one reply", async () => {
  const { snapnotes, assistant, twilio, deliver } = await setup();
  const first = await deliver(inbound({ sid: "SMdup", body: "Status of Snapnotes?" }));
  const again = await deliver(inbound({ sid: "SMdup", body: "Status of Snapnotes?" }));
  assert.equal(first.status, 200);
  assert.equal(again.status, 200);
  assert.equal(assistant.questions.length, 1);
  assert.equal(twilio.sent.length, 1);
  assert.equal(assistant.questions[0].slug, snapnotes.slug);
});

test("with the flag off the webhook is a 404 and nothing is read", async () => {
  const { assistant, twilio, deliver, reached } = await setup();
  const response = await deliver(inbound({ body: "How is Atlas going?" }), { enabled: false });
  assert.equal(response.status, 404);
  assert.equal(reached(), 0);
  assert.equal(assistant.questions.length + twilio.sent.length, 0);
});

test("an unconfigured provider is a 503", async () => {
  const { deliver } = await setup();
  assert.equal((await deliver(inbound({ body: "Hi" }), { provider: undefined })).status, 503);
});

test("a message naming no project, with several and none discussed, asks which one; a text-less one asks for text", async () => {
  const { assistant, twilio, deliver } = await setup();
  await deliver(inbound({ sid: "SM1", body: "What's new?" }));
  assert.equal(assistant.questions.length, 0);
  assert.equal(twilio.sent[0].params.get("Body"), "Which project is this about? Name one of: Atlas, Snapnotes.");
  await deliver(inbound({ sid: "SM2", body: "" }));
  assert.equal(twilio.sent[1].params.get("Body"), TEXT_ONLY_REPLY);
});

const VOICE_NOTE = { url: "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages/MM1/Media/ME1", contentType: "audio/ogg" };

/** The transcription service's double: what it was given, and the transcript it returns (or a failure). */
function fakeTranscriber(transcript: string | Error) {
  const heard: { filename: string; size: number }[] = [];
  return {
    heard,
    async transcribe(input: { audio: Blob; filename: string }) {
      heard.push({ filename: input.filename, size: input.audio.size });
      if (transcript instanceof Error) throw transcript;
      return { text: transcript, model: "gpt-4o-transcribe", latencyMs: 1 };
    },
  };
}

test("a WhatsApp voice note is downloaded from Twilio, transcribed, and answered in text about the project it names", async () => {
  const { atlas, assistant, twilio, deliver } = await setup();
  const transcriber = fakeTranscriber(" Where is Atlas at? ");
  const response = await deliver(inbound({ media: VOICE_NOTE }), { transcriber });
  assert.equal(response.status, 200);

  assert.equal(twilio.sent[0].url, VOICE_NOTE.url, "the media is fetched with the account's credentials");
  assert.equal(twilio.sent[0].authorization, `Basic ${Buffer.from(`AC123:${AUTH_TOKEN}`).toString("base64")}`);
  assert.deepEqual(transcriber.heard.map((heard) => heard.filename), ["voice-note.ogg"]);
  assert.equal(assistant.questions.length, 1);
  assert.equal(assistant.questions[0].slug, atlas.slug);
  assert.equal(assistant.questions[0].message, "Where is Atlas at?");
  assert.equal(twilio.sent[1].params.get("Body"), `About ${atlas.slug}.`);
});

test("a voice note that cannot be transcribed is answered with an apology; without a transcriber, with the text-only reply", async () => {
  const { assistant, twilio, deliver } = await setup();
  await deliver(inbound({ sid: "SM1", media: VOICE_NOTE }), { transcriber: fakeTranscriber(new Error("provider down")) });
  assert.equal(twilio.sent.at(-1)?.params.get("Body"), VOICE_NOTE_FAILED_REPLY);
  await deliver(inbound({ sid: "SM2", media: VOICE_NOTE }), { transcriber: fakeTranscriber("  ") });
  assert.equal(twilio.sent.at(-1)?.params.get("Body"), VOICE_NOTE_FAILED_REPLY);
  await deliver(inbound({ sid: "SM3", media: VOICE_NOTE }));
  assert.equal(twilio.sent.at(-1)?.params.get("Body"), TEXT_ONLY_REPLY);
  await deliver(inbound({ sid: "SM4", media: { url: "https://api.twilio.com/media/picture", contentType: "image/jpeg" } }), { transcriber: fakeTranscriber("never") });
  assert.equal(twilio.sent.at(-1)?.params.get("Body"), TEXT_ONLY_REPLY);
  assert.equal(assistant.questions.length, 0);
});

test("Twilio's media fields are parsed, and media off Twilio is never fetched with its credentials", async () => {
  const provider = new TwilioWhatsAppProvider(CONFIG, (async () => new Response("audio")) as typeof fetch);
  const params = new URLSearchParams({ MessageSid: "SM1", From: "whatsapp:+331", Body: "", NumMedia: "1", MediaUrl0: VOICE_NOTE.url, MediaContentType0: "audio/ogg" });
  assert.deepEqual(provider.parse(params.toString())?.media, [VOICE_NOTE]);
  await assert.rejects(provider.downloadMedia({ url: "https://evil.test/a.ogg", contentType: "audio/ogg" }), /not on Twilio/);
  assert.equal(audioExtension("audio/ogg; codecs=opus"), "ogg");
  assert.equal(audioExtension("audio/mpeg"), "mp3");
  assert.equal(audioExtension("audio/amr"), "amr");
});

test("when Veqi fails the owner is told; an owner Veqi does not know yet is told how to fix it", async () => {
  const assistant = fakeAssistant(async function* () {
    yield { type: "failure", message: "No seat" };
  });
  const { twilio, deliver } = await setup({ assistant });
  await deliver(inbound({ body: "Snapnotes?" }));
  assert.equal(twilio.sent[0].params.get("Body"), FAILURE_REPLY);

  const unknown = fakeAssistant(async function* () {
    yield { type: "failure", message: NO_VEQI_ACCOUNT };
  });
  const other = await setup({ assistant: unknown });
  await other.deliver(inbound({ sid: "SM9", body: "Snapnotes?" }));
  assert.equal(other.twilio.sent[0].params.get("Body"), NO_VEQI_ACCOUNT);
});

test("proposal cards become lines of the WhatsApp reply", async () => {
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "Here is a plan." };
    yield { type: "proposal", proposal: { kind: "mission", title: "Add search", request: "Search notes" } };
    yield { type: "done" };
  });
  const { twilio, deliver } = await setup({ assistant });
  await deliver(inbound({ body: "Plan for Snapnotes" }));
  assert.equal(twilio.sent[0].params.get("Body"), 'Here is a plan.\n\nProposed mission: "Add search". Open Kairen to create it.');
});

test("projectForMessage: the longest name or slug the message names, else the last one, else the only one", () => {
  const projects = [
    { id: "1", slug: "snapnotes", name: "Snapnotes", status: "active" as const },
    { id: "2", slug: "snapnotes-pro", name: "Snapnotes Pro", status: "active" as const },
    { id: "3", slug: "old", name: "Old", status: "archived" as const },
  ];
  assert.equal(projectForMessage(projects, "how is snapnotes pro?")?.id, "2");
  assert.equal(projectForMessage(projects, "and SNAPNOTES?")?.id, "1");
  assert.equal(projectForMessage(projects, "a nanotech question")?.id, undefined);
  assert.equal(projectForMessage(projects, "anything?", "2")?.id, "2");
  assert.equal(projectForMessage(projects, "old?", "3")?.id, undefined);
  assert.equal(projectForMessage(projects.slice(0, 1), "anything?")?.id, "1");
});

test("Twilio signatures: valid for the signed URL and parameters only", () => {
  const params = new URLSearchParams({ Body: "Hi", From: "whatsapp:+1", MessageSid: "SM1" });
  const signature = twilioSignature(AUTH_TOKEN, WEBHOOK_URL, params);
  assert.equal(validTwilioSignature(AUTH_TOKEN, WEBHOOK_URL, params, signature), true);
  assert.equal(validTwilioSignature(AUTH_TOKEN, `${WEBHOOK_URL}?x=1`, params, signature), false);
  assert.equal(validTwilioSignature(AUTH_TOKEN, WEBHOOK_URL, new URLSearchParams({ Body: "Hello", From: "whatsapp:+1", MessageSid: "SM1" }), signature), false);
  assert.equal(validTwilioSignature(AUTH_TOKEN, WEBHOOK_URL, params, null), false);
  // The parameters are signed sorted by name, whatever order they came in.
  assert.equal(twilioSignature(AUTH_TOKEN, WEBHOOK_URL, new URLSearchParams({ MessageSid: "SM1", From: "whatsapp:+1", Body: "Hi" })), signature);
});

test("the provider signs against TWILIO_WHATSAPP_WEBHOOK_URL when set", () => {
  const config = twilioConfig({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: AUTH_TOKEN, TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886", TWILIO_WHATSAPP_WEBHOOK_URL: WEBHOOK_URL });
  assert.equal(config?.whatsappFrom, "+14155238886");
  const provider = new TwilioWhatsAppProvider(config!);
  const params = new URLSearchParams({ Body: "Hi" });
  const request = new Request("http://internal:3000/api/channels/whatsapp", { method: "POST", headers: { [TWILIO_SIGNATURE_HEADER]: twilioSignature(AUTH_TOKEN, WEBHOOK_URL, params) }, body: params.toString() });
  assert.equal(provider.authenticate(request, params.toString()), true);
  assert.equal(twilioConfig({ TWILIO_ACCOUNT_SID: "AC1" }), undefined);
});

test("the provider reads WhatsApp messages only, and splits long replies", () => {
  const { provider } = fakeTwilio();
  assert.deepEqual(provider.parse(new URLSearchParams({ MessageSid: "SM1", From: "whatsapp:+331", Body: " Hi " }).toString()), { channel: "whatsapp", deliveryId: "SM1", from: "+331", text: "Hi" });
  assert.equal(provider.parse(new URLSearchParams({ MessageSid: "SM1", From: "+331", Body: "SMS" }).toString()), undefined);
  assert.equal(provider.parse(new URLSearchParams({ From: "whatsapp:+331" }).toString()), undefined);
  assert.equal(whatsappAddress("WhatsApp:+44 "), "+44");
  const parts = splitMessage(`${"word ".repeat(500)}`, 1600);
  assert.ok(parts.length === 2 && parts.every((part) => part.length <= 1600));
  assert.equal(parts.join(" "), "word ".repeat(500).trim());
});

test("a reply Twilio refuses is logged, not thrown", async () => {
  const { deliver, harness } = await setup({ twilioStatus: 401 });
  const logged: string[] = [];
  const response = await deliver(inbound({ body: "Snapnotes?" }), { logger: { log: (_level: string, event: string) => void logged.push(event) } } as never);
  assert.equal(response.status, 200);
  assert.deepEqual(logged, ["channels.reply_failed"]);
  assert.ok(harness);
});

test("FEATURE_FLAG_REN_MULTI_CHANNEL overrides the ren-multi-channel flag, on here since release v0.52.0 (scripts/export-public.test.mjs reads its files)", () => {
  assert.equal(veqiMultiChannelEnabled({ FEATURE_FLAG_REN_MULTI_CHANNEL: "true" }), true);
  assert.equal(veqiMultiChannelEnabled({ FEATURE_FLAG_REN_MULTI_CHANNEL: "false" }), false);
});

test("postgres: verified numbers and delivery claims", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const store = new PostgresControlStore({ client: handle.client });
    const harness = createHarness();
    const project = await harness.createProject();
    await store.createProject(project);
    await store.saveChannelNumber({ channel: "whatsapp", address: OWNER_PHONE, ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
    await store.saveChannelNumber({ channel: "whatsapp", address: OWNER_PHONE, ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z", lastProjectId: project.id });
    assert.equal((await store.getChannelNumber("whatsapp", OWNER_PHONE))?.lastProjectId, project.id);
    assert.equal(await store.getChannelNumber("whatsapp", "+1"), undefined);

    await claimNumber(store, OWNER, "+19292910331");
    await claimNumber(store, "someone-else", undefined);
    assert.deepEqual(await store.listOwnersWithCommunicationNumber("+19292910331"), [OWNER]);
    assert.deepEqual(await store.listOwnersWithCommunicationNumber("+15550001111"), []);

    assert.equal(await store.claimChannelDelivery("whatsapp", "SM1", "2026-10-19T00:00:00.000Z"), true);
    assert.equal(await store.claimChannelDelivery("whatsapp", "SM1", "2026-10-19T00:00:01.000Z"), false);

  } finally {
    await handle.close();
  }
});
