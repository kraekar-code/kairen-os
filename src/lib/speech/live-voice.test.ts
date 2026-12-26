import assert from "node:assert/strict";
import test from "node:test";
import {
  answerSdpOf,
  commentaryChunks,
  createLiveSession,
  DEFAULT_LIVE_MODEL,
  DEFAULT_LIVE_VOICE,
  liveSessionRequest,
  nextSpeakableSentences,
  parseLiveVoiceEvent,
  readLiveVoiceConfiguration,
  speakable,
  VOICE_EMPTY_LINE,
  VOICE_FAILED_LINE,
  voiceTurnStep,
  type VoiceTurn,
} from "./live-voice";
import { SpeechError } from "./errors";

const config = { model: "gpt-live-1", voice: "brise", url: "https://provider.test/live/sessions" };

test("the voice and model default, and the deployment can name its own", () => {
  assert.deepEqual(readLiveVoiceConfiguration({} as NodeJS.ProcessEnv).voice, DEFAULT_LIVE_VOICE);
  assert.equal(readLiveVoiceConfiguration({} as NodeJS.ProcessEnv).model, DEFAULT_LIVE_MODEL);
  assert.equal(readLiveVoiceConfiguration({ KAIREN_VEQI_VOICE: "marin" } as unknown as NodeJS.ProcessEnv).voice, "marin");
});

test("the model and the voice picked in Veqi's settings win over the deployment's, each on its own", () => {
  const env = { KAIREN_VEQI_VOICE: "marin", KAIREN_VEQI_VOICE_MODEL: "gpt-live-1" } as unknown as NodeJS.ProcessEnv;
  const picked = readLiveVoiceConfiguration(env, { openAiModel: "gpt-live-1.2", openAiVoice: "sillage" });
  assert.deepEqual([picked.model, picked.voice], ["gpt-live-1.2", "sillage"]);
  assert.deepEqual([readLiveVoiceConfiguration(env, { openAiVoice: "halo" }).model, readLiveVoiceConfiguration(env, {}).voice], ["gpt-live-1", "marin"]);
});

test("the settings named while the assistant was Ren are still read, and the Veqi names win over them", () => {
  const legacy = { KAIREN_REN_VOICE: "cedar", KAIREN_REN_VOICE_MODEL: "gpt-live-old", KAIREN_REN_VOICE_URL: "https://legacy.test/sessions" } as unknown as NodeJS.ProcessEnv;
  assert.deepEqual(readLiveVoiceConfiguration(legacy), { voice: "cedar", model: "gpt-live-old", url: "https://legacy.test/sessions" });
  assert.equal(readLiveVoiceConfiguration({ ...legacy, KAIREN_VEQI_VOICE: "marin" } as unknown as NodeJS.ProcessEnv).voice, "marin");
});

test("the session delegates to the client, so Veqi answers, with the configured voice", () => {
  const request = liveSessionRequest(config, "v=0 offer") as { session: Record<string, unknown>; transport: unknown };
  assert.deepEqual(request.session.delegation, { type: "client" });
  assert.deepEqual(request.session.audio, { output: { voice: "brise" } });
  assert.equal(request.session.model, "gpt-live-1");
  assert.deepEqual(request.transport, { type: "webrtc", sdp: "v=0 offer" });
});

test("the answer SDP is read from the transport, or from the top level", () => {
  assert.equal(answerSdpOf({ session: { id: "s" }, transport: { sdp: "answer" } }), "answer");
  assert.equal(answerSdpOf({ sdp: "answer" }), "answer");
  assert.equal(answerSdpOf({}), undefined);
});

test("a session is started with the server's key and returns the answer", async () => {
  let seen: RequestInit | undefined;
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    seen = init;
    return new Response(JSON.stringify({ session: { id: "s" }, transport: { sdp: "answer" } }), { status: 201 });
  }) as unknown as typeof fetch;
  assert.equal(await createLiveSession({ apiKey: "sk-secret", config, sdp: "offer", fetchImpl }), "answer");
  assert.equal((seen?.headers as Record<string, string>).authorization, "Bearer sk-secret");
});

test("a refused session is a speech error", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: "unknown voice" } }), { status: 400 })) as unknown as typeof fetch;
  await assert.rejects(createLiveSession({ apiKey: "k", config, sdp: "offer", fetchImpl }), (error: unknown) => error instanceof SpeechError && error.code === "invalid_request");
});

test("events: transcripts, client delegations and failures; Responses delegations are ignored", () => {
  assert.deepEqual(parseLiveVoiceEvent(JSON.stringify({ type: "session.started" })), { type: "started" });
  assert.deepEqual(parseLiveVoiceEvent(JSON.stringify({ type: "session.input_transcript.delta", delta: "Salut" })), { type: "user-transcript", delta: "Salut" });
  assert.deepEqual(parseLiveVoiceEvent(JSON.stringify({ type: "session.delegation.created", delegation: { id: "d1", target: "client" } })), { type: "delegation", id: "d1" });
  assert.deepEqual(parseLiveVoiceEvent(JSON.stringify({ type: "session.delegation.created", delegation: { id: "d2", target: "responses" } })), { type: "ignored" });
  assert.equal(parseLiveVoiceEvent(JSON.stringify({ type: "error", error: { message: "x" } })).type, "failed");
  assert.deepEqual(parseLiveVoiceEvent("not json"), { type: "ignored" });
});

test("Veqi's markdown becomes something to say", () => {
  const text = speakable("## Plan\n\n- **Mission 12** est [ouverte](https://x.test/12).\n\n```ts\nconst a = 1;\n```\n\nVoir `npm run verify`.");
  assert.equal(text.includes("**"), false);
  assert.equal(text.includes("const a"), false);
  assert.equal(text.includes("https://"), false);
  assert.match(text, /Mission 12 est ouverte/);
  assert.match(text, /npm run verify/);
});

test("a complete sentence is read as soon as it is written", () => {
  assert.deepEqual(nextSpeakableSentences("Bonjour.", 0, false), { chunks: ["Bonjour."], spokenChars: 8 });
  assert.deepEqual(nextSpeakableSentences("Bonjour ! Ça va ? Oui", 0, false), { chunks: ["Bonjour ! Ça va ?"], spokenChars: 17 });
  assert.deepEqual(nextSpeakableSentences("Première ligne\nsuite", 0, false), { chunks: ["Première ligne"], spokenChars: 15 });
  assert.deepEqual(nextSpeakableSentences("Bonjour. Ça va ? Oui", 8, false), { chunks: [" Ça va ?"], spokenChars: 16 });
});

test("a partial sentence waits while the answer streams", () => {
  assert.deepEqual(nextSpeakableSentences("Je regarde la mission", 0, false), { chunks: [], spokenChars: 0 });
  assert.deepEqual(nextSpeakableSentences("Bonjour. Je regarde", 8, false), { chunks: [], spokenChars: 8 });
  // A number, a link or a path may go on after the dot.
  assert.deepEqual(nextSpeakableSentences("La version 1.", 0, false).chunks, []);
  assert.deepEqual(nextSpeakableSentences("Voir https://kairen.test.", 0, false).chunks, []);
});

test("an open code block is never cut, and is named once it closes", () => {
  const open = "Voici le code :\n```ts\nconst a = 1;\n";
  const first = nextSpeakableSentences(open, 0, false);
  assert.deepEqual(first, { chunks: ["Voici le code :"], spokenChars: 16 });
  const stillOpen = nextSpeakableSentences(`${open}const b = 2. Encore.\n`, first.spokenChars, false);
  assert.deepEqual(stillOpen, { chunks: [], spokenChars: 16 });
  const closed = nextSpeakableSentences(`${open}\`\`\`\nEnsuite`, first.spokenChars, false);
  assert.equal(closed.chunks.length, 1);
  assert.equal(closed.chunks[0].trim(), "(le code est affiché dans le chat)");
  // Up to the closing fence's line break; "Ensuite" waits for its end.
  assert.equal(closed.spokenChars, open.length + 4);
});

test("with done, everything left is read, and an unclosed block is still only named", () => {
  assert.deepEqual(nextSpeakableSentences("Bonjour. Je regarde", 8, true), { chunks: [" Je regarde"], spokenChars: 19 });
  assert.deepEqual(nextSpeakableSentences("Fini.", 5, true), { chunks: [], spokenChars: 5 });
  const unclosed = nextSpeakableSentences("Code :\n```\nx = 1", 7, true);
  assert.deepEqual(unclosed.chunks.map((chunk) => chunk.trim()), ["(le code est affiché dans le chat)"]);
});

/** What the hook appends to the voice for one turn, as the answer streams in one character at a time. */
function streamTurn(answer: string, status: "done" | "failed" = "done"): { sent: { content: string; streaming: boolean }[]; finished: boolean } {
  let turn: VoiceTurn = { spokenChars: 0, spoke: false };
  const sent: { content: string; streaming: boolean }[] = [];
  for (let length = 1; length <= answer.length; length++) {
    const step = voiceTurnStep(turn, { content: answer.slice(0, length), status: "streaming" });
    assert.equal(step.finished, false);
    turn = step.turn;
    sent.push(...step.say.map((content) => ({ content, streaming: true })));
  }
  const last = voiceTurnStep(turn, { content: answer, status });
  sent.push(...last.say.map((content) => ({ content, streaming: false })));
  return { sent, finished: last.finished };
}

test("the voice reads the first sentence while the answer still streams", () => {
  const { sent, finished } = streamTurn("Bonjour Mathieu. La mission 12 est ouverte");
  assert.equal(finished, true);
  assert.deepEqual(sent, [
    { content: "Bonjour Mathieu.", streaming: true },
    { content: " La mission 12 est ouverte", streaming: false },
  ]);
});

test("every character of the answer reaches the voice once: the chunks make speakable() of the answer", () => {
  const answers = [
    "## Plan\n\n- **Mission 12** est [ouverte](https://x.test/12).\n- Revue faite !\n\nVoici :\n```ts\nconst a = 1. b;\n```\n\nVoir `npm run verify`. Des questions ?",
    "Un. Deux ! Trois ?\nQuatre\n\n> Cinq.\n\n| a | b. c |\n|---|---|\nSix, version 1.5, fin",
    "Rien à lire ici",
  ];
  for (const answer of answers) {
    const { sent } = streamTurn(answer);
    assert.equal(sent.map((chunk) => chunk.content).join(""), speakable(answer));
  }
});

test("a failed answer ends with the failure line, after what was already read", () => {
  const { sent, finished } = streamTurn("Je regarde. La mission", "failed");
  assert.equal(finished, true);
  assert.deepEqual(
    sent.map((chunk) => chunk.content),
    ["Je regarde.", VOICE_FAILED_LINE],
  );
  assert.equal(VOICE_FAILED_LINE, "Veqi n'a pas pu répondre, la réponse a échoué.");
});

test("a complete answer with nothing to say is announced as written in the chat", () => {
  assert.deepEqual(voiceTurnStep({ spokenChars: 0, spoke: false }, { content: "", status: "done" }).say, [VOICE_EMPTY_LINE]);
});

test("long answers are cut into pieces the voice accepts, at sentence ends", () => {
  const sentence = "Ceci est une phrase de test assez longue. ";
  const chunks = commentaryChunks(sentence.repeat(80), 400);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 400);
    assert.ok(chunk.endsWith("."));
  }
  assert.deepEqual(commentaryChunks("Court."), ["Court."]);
});
