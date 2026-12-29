"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "@/components/control/assistant-chat";
import type { AssistantProposal } from "@/lib/control-plane/assistant";
import type { VoiceConversation } from "@elevenlabs/client";
import { ASK_VEQI_TOOL, ELEVENLABS_SESSION_ENDPOINT } from "@/lib/speech/elevenlabs-agent";
import {
  COMMENTARY_MAX_CHARS,
  commentaryChunks,
  LIVE_EVENTS_CHANNEL,
  LIVE_VOICE_ENDPOINT,
  parseLiveVoiceEvent,
  voiceTurnStep,
  type VoiceTurn,
} from "@/lib/speech/live-voice";
import type { VeqiEffort } from "@/veqi/core/types";
import { isHangUpCommand } from "@/lib/speech/hang-up";
import { readVoiceEffort, voiceEffort } from "./voice-effort";

/**
 * A spoken conversation with Veqi in the open chat.
 *
 * The microphone and the speaker are wired to a GPT-Live session over WebRTC.
 * When the voice delegates, what the owner said since the last delegation is
 * sent to Veqi as a chat message (`onSend`), so it shows in the thread and
 * Veqi answers with its memory and tools. It carries an effort level, "simple"
 * unless the owner asks for more (`voice-effort.ts`); while that answer streams,
 * each complete sentence goes back to the voice to be said. Mockups stay in
 * the thread; the cards Veqi proposes during the call (`cards`) also show in
 * the call view, to be confirmed there by hand. A new call starts with none.
 *
 * When Veqi's settings pick ElevenLabs, an ElevenLabs agent holds the
 * conversation instead of GPT-Live (`elevenlabs-agent.ts`): it listens,
 * speaks with the chosen voice and can be interrupted. It delegates through
 * its `ask_veqi` tool, answered here the same way: the question goes to
 * Veqi's chat and the tool returns Veqi's answer once it is complete.
 *
 * Saying "Veqi, raccroche" ends the call, with either voice (`hang-up.ts`).
 *
 * What is shown, and what is handed to the voice to be said, is in English: the
 * voice's own instructions have it say everything in the person's language.
 */

export type VeqiVoiceState = "idle" | "connecting" | "live" | "failed";

/** Long enough for a slow network to gather its candidates, short enough to give up before the owner does. */
const ICE_TIMEOUT_MS = 10_000;

type VoiceProvider = "openai" | "elevenlabs";
const VOICE_PROVIDER_NAMES: Record<VoiceProvider, string> = { openai: "OpenAI", elevenlabs: "ElevenLabs" };

/** The voice Veqi's settings pick has no API key: the written chat still works. */
class MissingVoiceKey extends Error {
  constructor(provider: VoiceProvider) {
    super(`Talking with Veqi needs an ${VOICE_PROVIDER_NAMES[provider]} API key: add it in Settings, AI connection. Until then, write to Veqi.`);
  }
}

interface PendingTurn extends VoiceTurn {
  /** GPT-Live's delegation the answer is said on; absent with ElevenLabs. */
  delegationId?: string;
  /** Where Veqi's answer to this turn sits in the thread: right after the question. */
  answerIndex: number;
  /** How many characters of Veqi's answer the voice has already been given (`spoke`: whether any was readable). */
  spokenChars: number;
}

/** Loudness (0..1) of an analysed stream: RMS of the latest samples, speech mapped onto the full range. */
function loudness(analyser: AnalyserNode | null, samples: Float32Array<ArrayBuffer>): number {
  if (!analyser) return 0;
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.min(1, Math.max(0, (Math.sqrt(sum / samples.length) - 0.01) * 5));
}

function waitForIce(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ICE_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", check);
      resolve();
    }
    function check() {
      if (peer.iceGatheringState === "complete") done();
    }
    peer.addEventListener("icegatheringstatechange", check);
  });
}

export function liveVoiceSupported(): boolean {
  return typeof window !== "undefined" && typeof window.RTCPeerConnection === "function" && !!navigator.mediaDevices?.getUserMedia;
}

/** What the voice reads of a thread: Veqi's answers and whether each is complete, and the cards they hold. */
export type VoiceThreadMessage = Pick<ChatMessage, "role" | "content" | "status"> & Partial<Pick<ChatMessage, "id" | "proposals">>;

/** A card Veqi proposed during the call, keyed by its message and its place in it. */
export interface VoiceCard {
  key: string;
  proposal: AssistantProposal;
}

/** The cards of Veqi's answers from message `from` on: those of the call, in the order they came; none before it starts. */
export function sessionCards(messages: readonly VoiceThreadMessage[], from: number | null): VoiceCard[] {
  if (from === null) return [];
  return messages
    .slice(from)
    .flatMap((message, offset) => (message.role === "assistant" ? (message.proposals ?? []).map((proposal, index) => ({ key: `${message.id ?? from + offset}:${index}`, proposal })) : []));
}

/** What a question asked out loud carries beyond its words; a typed message sends none. */
export interface VoiceSendOptions {
  effort: VeqiEffort;
}

export type VoiceSend = (text: string, options?: VoiceSendOptions) => void;

/** Sends a spoken question at its effort: a phrase asking for more thought, else the call view's choice. */
export function delegateQuestion(ask: VoiceSend, question: string, selected: VeqiEffort = readVoiceEffort()): void {
  ask(question, { effort: voiceEffort(question, selected) });
}

/** The provider whose API key Veqi's voice lacks, by name; undefined when it has one, or when that could not be read. */
export function missingVoiceKey(payload: unknown): string | undefined {
  const { provider, ready } = (payload ?? {}) as { provider?: unknown; ready?: unknown };
  return ready === false ? VOICE_PROVIDER_NAMES[provider === "elevenlabs" ? "elevenlabs" : "openai"] : undefined;
}

/** Asked once as the screen opens, so a missing key shows before the owner tries to talk. */
export function useMissingVoiceKey(): string | undefined {
  const [missing, setMissing] = useState<string>();
  useEffect(() => {
    const request = new AbortController();
    fetch(LIVE_VOICE_ENDPOINT, { cache: "no-store", signal: request.signal })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((payload) => setMissing(missingVoiceKey(payload)))
      .catch(() => undefined);
    return () => request.abort();
  }, []);
  return missing;
}

export interface VeqiVoiceOptions {
  messages: readonly VoiceThreadMessage[];
  busy: boolean;
  onSend: VoiceSend;
}

export function useVeqiVoice({ messages, busy, onSend }: VeqiVoiceOptions) {
  const [state, setState] = useState<VeqiVoiceState>("idle");
  const [error, setError] = useState<string>();
  const [muted, setMuted] = useState(false);
  // Between a delegation and Veqi's spoken answer: Veqi is thinking.
  const [waiting, setWaiting] = useState(false);
  // What the owner is saying, live, until it is sent as a message.
  const [transcript, setTranscript] = useState("");
  // Where the call's messages start in the thread, while a call runs: its cards come from there on.
  const [sessionStart, setSessionStart] = useState<number | null>(null);
  const cards = useMemo(() => sessionCards(messages, sessionStart), [messages, sessionStart]);
  const audio = useRef<AudioContext | null>(null);
  const meters = useRef<{ you: AnalyserNode | null; veqi: AnalyserNode | null }>({ you: null, veqi: null });
  const samples = useRef(new Float32Array(1024));
  const peer = useRef<RTCPeerConnection | null>(null);
  const channel = useRef<RTCDataChannel | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const speaker = useRef<HTMLAudioElement | null>(null);
  const heard = useRef("");
  const pending = useRef<PendingTurn | null>(null);
  const provider = useRef<VoiceProvider>("openai");
  const conversation = useRef<VoiceConversation | null>(null);
  // ElevenLabs: Veqi's answer to the agent's pending `ask_veqi` call, gathered until it is complete.
  const toolAnswer = useRef<{ text: string; resolve: (text: string) => void } | null>(null);
  // Counts calls started and torn down: a call stopped while it was still opening is closed as soon as it opens.
  const generation = useRef(0);
  const opening = useRef(false);
  // The call's own stop, for the handlers set up before it is defined.
  const hangUp = useRef<() => void>(() => undefined);
  const latest = useRef({ messages, busy, onSend });
  useEffect(() => {
    latest.current = { messages, busy, onSend };
  });

  const send = useCallback((event: Record<string, unknown>) => {
    const open = channel.current;
    if (open?.readyState === "open") open.send(JSON.stringify(event));
  }, []);

  const say = useCallback(
    (delegationId: string | undefined, text: string) => {
      if (provider.current === "elevenlabs") {
        if (toolAnswer.current) toolAnswer.current.text += text;
        return;
      }
      if (!delegationId) return;
      // A sentence keeps the space or line break that separates it from the one before.
      const pieces = text.length <= COMMENTARY_MAX_CHARS ? [text] : commentaryChunks(text);
      for (const content of pieces) send({ type: "session.commentary.append", delegation_id: delegationId, content });
    },
    [send],
  );

  const teardown = useCallback(() => {
    pending.current = null;
    heard.current = "";
    setTranscript("");
    setWaiting(false);
    setMuted(false);
    setSessionStart(null);
    meters.current = { you: null, veqi: null };
    generation.current += 1;
    opening.current = false;
    toolAnswer.current?.resolve("");
    toolAnswer.current = null;
    const open = conversation.current;
    conversation.current = null;
    void open?.endSession().catch(() => undefined);
    void audio.current?.close().catch(() => undefined);
    audio.current = null;
    channel.current?.close();
    channel.current = null;
    peer.current?.close();
    peer.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (speaker.current) speaker.current.srcObject = null;
  }, []);

  const delegated = useCallback(
    (delegationId?: string) => {
      const question = heard.current.trim();
      heard.current = "";
      setTranscript("");
      if (isHangUpCommand(question)) {
        hangUp.current();
        return;
      }
      const { messages: thread, busy: answering, onSend: ask } = latest.current;
      if (!question) {
        say(delegationId, "I didn't quite catch the question, can you say it again?");
        return;
      }
      if (answering || pending.current) {
        say(delegationId, "Veqi is still answering the previous question, one moment.");
        return;
      }
      // onSend appends the question, then Veqi's answer right after it.
      pending.current = { delegationId, answerIndex: thread.length + 1, spokenChars: 0, spoke: false };
      setWaiting(true);
      delegateQuestion(ask, question);
    },
    [say],
  );

  // Veqi's answer streams in: hand each complete sentence to the voice, the rest once it is complete.
  useEffect(() => {
    const turn = pending.current;
    if (!turn) return;
    const answer = messages[turn.answerIndex];
    if (!answer || answer.role !== "assistant") return;
    const step = voiceTurnStep(turn, answer);
    pending.current = step.finished ? null : { ...turn, ...step.turn };
    if (step.finished) setWaiting(false);
    for (const text of step.say) say(turn.delegationId, text);
    if (step.finished && toolAnswer.current) {
      const { text, resolve } = toolAnswer.current;
      toolAnswer.current = null;
      resolve(text.trim() || "I answered in the chat.");
    }
  }, [messages, say]);

  /** The agent's `ask_veqi` call: the question goes to Veqi's chat; the answer comes back once complete. */
  const askVeqi = useCallback((parameters: { question?: unknown }) => {
    const question = typeof parameters?.question === "string" ? parameters.question.trim() : "";
    if (isHangUpCommand(question)) {
      // After the tool returns, so the agent is not cut off mid-call.
      setTimeout(() => hangUp.current());
      return "Goodbye.";
    }
    const { messages: thread, busy: answering, onSend: ask } = latest.current;
    if (!question) return "I didn't quite catch the question, can you say it again?";
    if (answering || pending.current) return "I'm still answering the previous question, one moment.";
    return new Promise<string>((resolve) => {
      toolAnswer.current = { text: "", resolve };
      // onSend appends the question, then Veqi's answer right after it.
      pending.current = { answerIndex: thread.length + 1, spokenChars: 0, spoke: false };
      setWaiting(true);
      setTranscript("");
      delegateQuestion(ask, question);
    });
  }, []);

  const startWithElevenLabs = useCallback(async () => {
    const call = generation.current;
    const response = await fetch(ELEVENLABS_SESSION_ENDPOINT, { method: "POST", cache: "no-store" });
    const payload = (await response.json().catch(() => undefined)) as { conversationToken?: string; overrides?: Record<string, unknown>; error?: { code?: string; message?: string } } | undefined;
    if (!response.ok || !payload?.conversationToken) throw response.status === 503 && payload?.error?.code === "NOT_CONFIGURED" ? new MissingVoiceKey(provider.current) : new Error(payload?.error?.message ?? `HTTP ${response.status}`);
    const { VoiceConversation } = await import("@elevenlabs/client");
    const session = await VoiceConversation.startSession({
      conversationToken: payload.conversationToken,
      connectionType: "webrtc",
      overrides: payload.overrides,
      clientTools: { [ASK_VEQI_TOOL]: askVeqi },
      onMessage: ({ source, message }) => {
        if (source !== "user") return;
        setTranscript(message);
        if (isHangUpCommand(message)) setTimeout(() => hangUp.current());
      },
      onError: () => setError("Veqi's voice ran into an error. End the call and start it again."),
      onDisconnect: (details) => {
        if (!conversation.current) return;
        teardown();
        if (details.reason === "error") {
          setState("failed");
          setError("The call with Veqi was interrupted. Start it again.");
        } else setState("idle");
      },
    });
    if (generation.current !== call) {
      void session.endSession().catch(() => undefined);
      return;
    }
    opening.current = false;
    conversation.current = session;
    setState("live");
  }, [askVeqi, teardown]);

  /** Which voice Veqi's settings pick. */
  const chosenProvider = useCallback(async (): Promise<VoiceProvider> => {
    try {
      const response = await fetch(LIVE_VOICE_ENDPOINT, { method: "GET", cache: "no-store" });
      const payload = (await response.json().catch(() => undefined)) as { provider?: string } | undefined;
      return payload?.provider === "elevenlabs" ? "elevenlabs" : "openai";
    } catch {
      return "openai";
    }
  }, []);

  const stop = useCallback(() => {
    send({ type: "session.close" });
    teardown();
    setState("idle");
  }, [send, teardown]);
  useEffect(() => {
    hangUp.current = stop;
  }, [stop]);

  const start = useCallback(async () => {
    if (peer.current || conversation.current || opening.current) return;
    if (!liveVoiceSupported()) {
      setState("failed");
      setError("This browser does not support talking with Veqi. Write to Veqi instead.");
      return;
    }
    setError(undefined);
    setState("connecting");
    setSessionStart(latest.current.messages.length);
    opening.current = true;
    provider.current = await chosenProvider();
    if (provider.current === "elevenlabs") {
      try {
        await startWithElevenLabs();
      } catch (cause) {
        teardown();
        setState("failed");
        const denied = cause instanceof DOMException && cause.name === "NotAllowedError";
        setError(denied ? "The microphone is blocked: allow it to talk with Veqi." : cause instanceof MissingVoiceKey ? cause.message : "The call with Veqi could not start. Try again.");
      }
      return;
    }
    opening.current = false;
    try {
      const connection = new RTCPeerConnection();
      peer.current = connection;
      const player = new Audio();
      player.autoplay = true;
      speaker.current = player;
      const context = new AudioContext();
      audio.current = context;
      const meter = (source: MediaStream) => {
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(source).connect(analyser); // measured only, never played twice
        return analyser;
      };
      connection.ontrack = (event) => {
        const remote = event.streams[0] ?? new MediaStream([event.track]);
        player.srcObject = remote;
        meters.current.veqi = meter(remote);
      };
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = microphone;
      meters.current.you = meter(microphone);
      microphone.getTracks().forEach((track) => connection.addTrack(track, microphone));

      const events = connection.createDataChannel(LIVE_EVENTS_CHANNEL);
      channel.current = events;
      events.onmessage = (message) => {
        const event = parseLiveVoiceEvent(message.data);
        switch (event.type) {
          case "started":
            setState("live");
            return;
          case "user-transcript":
            heard.current += event.delta;
            setTranscript(heard.current);
            if (isHangUpCommand(heard.current)) hangUp.current();
            return;
          case "delegation":
            delegated(event.id);
            return;
          case "closed":
            teardown();
            setState("idle");
            return;
          case "failed":
            setError("Veqi's voice ran into an error. End the call and start it again.");
            return;
          default:
            return;
        }
      };

      await connection.setLocalDescription(await connection.createOffer());
      await waitForIce(connection);
      const response = await fetch(LIVE_VOICE_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ sdp: connection.localDescription?.sdp }),
      });
      const payload = (await response.json().catch(() => undefined)) as { sdp?: string; error?: { code?: string; message?: string } } | undefined;
      if (!response.ok || !payload?.sdp) throw response.status === 503 && payload?.error?.code === "NOT_CONFIGURED" ? new MissingVoiceKey(provider.current) : new Error(payload?.error?.message ?? `HTTP ${response.status}`);
      if (peer.current !== connection) return;
      await connection.setRemoteDescription({ type: "answer", sdp: payload.sdp });
    } catch (cause) {
      teardown();
      setState("failed");
      const denied = cause instanceof DOMException && cause.name === "NotAllowedError";
      setError(denied ? "The microphone is blocked: allow it to talk with Veqi." : cause instanceof MissingVoiceKey ? cause.message : "The call with Veqi could not start. Try again.");
    }
  }, [delegated, teardown, chosenProvider, startWithElevenLabs]);

  const toggleMute = useCallback(() => {
    setMuted((was) => {
      stream.current?.getAudioTracks().forEach((track) => (track.enabled = was));
      conversation.current?.setMicMuted(!was);
      return !was;
    });
  }, []);

  /** How loud the owner and Veqi are right now, 0..1 each; cheap enough to read every frame. */
  const levels = useCallback(
    () => {
      const agent = conversation.current;
      if (agent) return { you: muted ? 0 : agent.getInputVolume(), veqi: agent.getOutputVolume() };
      return { you: muted ? 0 : loudness(meters.current.you, samples.current), veqi: loudness(meters.current.veqi, samples.current) };
    },
    [muted],
  );

  useEffect(() => teardown, [teardown]);

  return { state, error, start, stop, muted, toggleMute, waiting, levels, transcript, cards };
}
