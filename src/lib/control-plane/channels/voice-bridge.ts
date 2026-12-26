import type { CouncilLogger } from "@/lib/council/logger";
import { commentaryChunks, LIVE_INPUT_AUDIO_EVENT, LIVE_VOICE_INSTRUCTIONS, parseLiveVoiceEvent, speakable } from "@/lib/speech/live-voice";
import type { ChannelNumber } from "../domain/types";
import type { ControlStore } from "../store/store";
import type { ChannelConversationService } from "./conversation-service";
import { verifyVoiceStreamToken, type VoiceStreamToken } from "./voice";
import { errorMessage } from "@/lib/error-message";

/**
 * One phone call between the owner and Veqi: Twilio's Media Stream on one
 * side, a GPT-Live session on the other, transport-free so tests drive it
 * with simulated streams.
 *
 * - The stream's `start` carries the webhook's signed token (`voice.ts`):
 *   without a valid one, or for a number no longer verified, the call is
 *   hung up and no session opens.
 * - The caller's audio frames go to the session as they come, the voice's
 *   frames back to the call, each followed by a mark Twilio echoes once it
 *   has played it, so the bridge knows when Veqi is still audible.
 * - The voice only talks; every request is delegated, as in the web
 *   Assistant (`useVeqiVoice.ts`): what the caller said since the last
 *   delegation goes to the shared conversation service on the `voice`
 *   channel, so Veqi answers with the same seat, tools, thread and approval
 *   rules as on WhatsApp, and its answer is handed back to the voice to say.
 *   A card that needs a confirmation (a write, a release) stays a proposal
 *   to confirm in Kairen: nothing said on the phone confirms it.
 * - When the caller speaks over Veqi, the audio Twilio still holds is cleared
 *   at once, an answer still being prepared is dropped, and Veqi's next
 *   answer is told what the caller heard before cutting in, so the call goes
 *   on without restarting.
 */

/** One side of the call: sends a JSON message, or hangs up. */
export interface BridgeLeg {
  send(message: Record<string, unknown>): void;
  close(): void;
}

export interface VoiceBridgeDeps {
  /** Twilio's Media Stream. */
  telephony: BridgeLeg;
  /** Opens the call's live session with these instructions; its events come back through `handleLive`. */
  connectLive: (instructions: string) => Promise<BridgeLeg>;
  /** The secret the webhook signed the token with (TWILIO_AUTH_TOKEN). */
  secret: string;
  store: Pick<ControlStore, "getChannelNumber" | "saveChannelNumber">;
  conversations: () => Pick<ChannelConversationService, "converse">;
  /** Veqi's voice instructions for this owner (personality included); absent: `LIVE_VOICE_INSTRUCTIONS`. */
  instructions?: (ownerId: string) => Promise<string>;
  now?: () => number;
  logger?: Pick<CouncilLogger, "log">;
}

export const NOT_HEARD_REPLY = "I didn't quite catch the question, can you say it again?";
export const STILL_ANSWERING_REPLY = "Veqi is still answering the previous question, one moment.";
export const VOICE_FAILURE_REPLY = "Veqi could not answer, the reply failed.";

/** What Veqi's next answer is told when the caller cut the previous one off. */
export function interruptionContext(heard: string, question?: string): string {
  if (question) return `(On the phone, the owner interrupted you while you were preparing an answer to: "${question}". That answer was dropped; answer what they say now.)`;
  const said = heard.trim();
  return said
    ? `(On the phone, the owner interrupted your previous answer. They only heard: "${said}". Do not repeat what they heard; take their interruption into account.)`
    : "(On the phone, the owner interrupted your previous answer before hearing any of it.)";
}

/** The instructions of a call Veqi placed: say why first. */
export function outboundCallInstructions(base: string, message: string): string {
  return `${base} Veqi is the one calling the owner: start by telling them, in one or two sentences and in the language of this message, why you are calling: ${speakable(message)}. Then answer their questions by delegating to Veqi as usual.`;
}

interface PendingAnswer {
  question: string;
  controller: AbortController;
}

export class VoiceCallBridge {
  private streamSid = "";
  private live: BridgeLeg | undefined;
  private number: ChannelNumber | undefined;
  private ended = false;
  /** What the caller said since the last delegation. */
  private heard = "";
  /** What the voice has said since Veqi's last answer was handed to it. */
  private spoken = "";
  /** Marks sent after the voice's audio and not yet echoed: Veqi is audible while there are any. */
  private unplayed = 0;
  private markCount = 0;
  private pending: PendingAnswer | undefined;
  /** Told to Veqi's next answer: the caller cut the previous one off. */
  private interruption: string | undefined;

  constructor(private readonly deps: VoiceBridgeDeps) {}

  /** Veqi is still audible on the call. */
  get speaking(): boolean {
    return this.unplayed > 0;
  }

  /** One message of Twilio's Media Stream (JSON text). */
  async handleTelephony(raw: string): Promise<void> {
    let message: { event?: unknown; start?: { streamSid?: unknown; customParameters?: Record<string, unknown> }; streamSid?: unknown; media?: { payload?: unknown; track?: unknown } };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return;
    }
    switch (message.event) {
      case "start":
        await this.start(message.start);
        return;
      case "media":
        if (this.live && typeof message.media?.payload === "string" && (message.media.track === undefined || message.media.track === "inbound")) this.live.send({ type: LIVE_INPUT_AUDIO_EVENT, audio: message.media.payload });
        return;
      case "mark":
        this.unplayed = Math.max(0, this.unplayed - 1);
        return;
      case "stop":
        this.end();
        return;
      default:
        return;
    }
  }

  /** One event of the live session. */
  handleLive(payload: unknown): void {
    if (this.ended) return;
    const event = parseLiveVoiceEvent(payload);
    switch (event.type) {
      case "user-transcript":
        this.heard += event.delta;
        return;
      case "voice-transcript":
        this.spoken += event.delta;
        return;
      case "voice-audio":
        this.deps.telephony.send({ event: "media", streamSid: this.streamSid, media: { payload: event.delta } });
        this.markCount += 1;
        this.unplayed += 1;
        this.deps.telephony.send({ event: "mark", streamSid: this.streamSid, mark: { name: `veqi-${this.markCount}` } });
        return;
      case "speech-started":
        this.interrupt();
        return;
      case "delegation":
        void this.delegate(event.id);
        return;
      case "closed":
        this.end();
        return;
      case "failed":
        this.deps.logger?.log("warn", "channels.voice_live_failed", { message: event.message });
        return;
      default:
        return;
    }
  }

  /** Hangs up both sides; an answer still being prepared is dropped. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.pending?.controller.abort();
    this.pending = undefined;
    this.live?.send({ type: "session.close" });
    this.live?.close();
    this.deps.telephony.close();
  }

  private async start(start: { streamSid?: unknown; customParameters?: Record<string, unknown> } | undefined): Promise<void> {
    if (this.live || this.ended) return;
    this.streamSid = typeof start?.streamSid === "string" ? start.streamSid : "";
    const tokenValue = start?.customParameters?.token;
    const token: VoiceStreamToken | undefined = verifyVoiceStreamToken(this.deps.secret, typeof tokenValue === "string" ? tokenValue : undefined, (this.deps.now ?? Date.now)());
    const number = token ? await this.deps.store.getChannelNumber("whatsapp", token.address) : undefined;
    if (!token || !number) {
      this.deps.logger?.log("warn", "channels.voice_stream_refused", {});
      this.end();
      return;
    }
    this.number = number;
    try {
      const base = this.deps.instructions ? await this.deps.instructions(number.ownerId) : LIVE_VOICE_INSTRUCTIONS;
      const live = await this.deps.connectLive(token.direction === "outbound" && token.message ? outboundCallInstructions(base, token.message) : base);
      if (this.ended) {
        live.close();
        return;
      }
      this.live = live;
    } catch (error) {
      this.deps.logger?.log("error", "channels.voice_live_unavailable", { message: errorMessage(error) });
      this.end();
    }
  }

  /** The caller spoke over Veqi: cut what Twilio still holds, drop an answer in preparation, and tell Veqi's next answer. */
  private interrupt(): void {
    if (this.pending) {
      this.interruption = interruptionContext("", this.pending.question);
      this.pending.controller.abort();
      this.pending = undefined;
    } else if (this.speaking) {
      this.interruption = interruptionContext(this.spoken);
    } else {
      return;
    }
    this.unplayed = 0;
    this.spoken = "";
    this.deps.telephony.send({ event: "clear", streamSid: this.streamSid });
  }

  private say(delegationId: string, text: string): void {
    if (this.ended || !this.live) return;
    this.spoken = "";
    for (const content of commentaryChunks(text)) this.live.send({ type: "session.commentary.append", delegation_id: delegationId, content });
  }

  private async delegate(delegationId: string): Promise<void> {
    const question = this.heard.trim();
    this.heard = "";
    const number = this.number;
    if (!number) return;
    if (!question) return this.say(delegationId, NOT_HEARD_REPLY);
    if (this.pending) return this.say(delegationId, STILL_ANSWERING_REPLY);
    const pending: PendingAnswer = { question, controller: new AbortController() };
    this.pending = pending;
    const context = this.interruption;
    this.interruption = undefined;
    try {
      const reply = await this.deps.conversations().converse({
        ownerId: number.ownerId,
        channel: "voice",
        text: question,
        signal: pending.controller.signal,
        ...(number.lastProjectId ? { lastProjectId: number.lastProjectId } : {}),
        ...(context ? { context } : {}),
      });
      if (pending.controller.signal.aborted || this.ended) return;
      if (reply.project && reply.project.id !== number.lastProjectId) {
        this.number = { ...number, lastProjectId: reply.project.id };
        await this.deps.store.saveChannelNumber(this.number);
      }
      this.say(delegationId, reply.failed ? VOICE_FAILURE_REPLY : speakable(reply.text) || VOICE_FAILURE_REPLY);
    } catch (error) {
      if (pending.controller.signal.aborted) return;
      this.deps.logger?.log("error", "channels.voice_reply_failed", { message: errorMessage(error) });
      this.say(delegationId, VOICE_FAILURE_REPLY);
    } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }
}
