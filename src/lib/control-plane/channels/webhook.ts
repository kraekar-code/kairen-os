import type { CouncilLogger } from "@/lib/council/logger";
import type { TranscriptionService } from "@/lib/speech/transcription";
import type { ControlStore } from "../store/store";
import type { ChannelConversationService } from "./conversation-service";
import type { ChannelProvider } from "./provider";
import { errorMessage } from "@/lib/error-message";

/**
 * A messaging channel's inbound webhook (POST /api/channels/whatsapp), apart
 * from Next so the Node test runner can reach it. In order:
 *
 * 1. the `ren-multi-channel` flag off, a plain 404, as before the flag;
 * 2. no provider configured, 503;
 * 3. a call the provider did not sign, 403;
 * 4. a sender no owner verified (`kairen_channel_numbers`), 403, unless
 *    exactly one owner entered it as Veqi's number on the Communication page:
 *    the message proves the number, verified then for that owner;
 * 5. a delivery already received (same provider message id), acknowledged
 *    and dropped: a repeated delivery gets no second reply;
 * 6. else the provider is acknowledged at once and the message answered
 *    after the response (`defer`), through the conversation service, the
 *    reply sent with the provider. A voice note is downloaded from the
 *    provider and transcribed first; Veqi answers its transcript in text, in
 *    the thread of the project it names.
 *
 * Nothing but step 6 reaches the conversation service.
 */

export interface ChannelWebhookDeps {
  /** The `ren-multi-channel` flag. */
  enabled: boolean;
  /** Undefined when the provider's credentials are not set. */
  provider: ChannelProvider | undefined;
  store: Pick<ControlStore, "getChannelNumber" | "saveChannelNumber" | "listOwnersWithCommunicationNumber" | "claimChannelDelivery">;
  /** Resolved only for an accepted message. */
  conversations: () => Pick<ChannelConversationService, "converse">;
  /** Runs the answer after the response is sent (Next's `after`); tests await it. */
  defer: (task: () => Promise<void>) => void;
  /** Turns a voice note into the text Veqi answers; absent (no OpenAI key): a voice note gets `TEXT_ONLY_REPLY`. */
  transcriber?: Pick<TranscriptionService, "transcribe">;
  now?: () => string;
  logger?: CouncilLogger;
}

/** Said to a message without text Veqi can read (a picture, or a voice note without a transcriber). */
export const TEXT_ONLY_REPLY = "I can only read text messages here for now. Please write your question.";

/** Said when a voice note could not be fetched or transcribed, or held no words. */
export const VOICE_NOTE_FAILED_REPLY = "Sorry, I could not make out your voice note. Please try again or write your question.";

/** The file extension the transcription provider routes on, from the voice note's type (`audio/ogg; codecs=opus` → `ogg`). */
export function audioExtension(contentType: string): string {
  const subtype = contentType.split(";")[0].split("/")[1]?.trim() ?? "";
  const known: Record<string, string> = { ogg: "ogg", opus: "ogg", mpeg: "mp3", mp3: "mp3", mp4: "m4a", aac: "m4a", "x-m4a": "m4a", amr: "amr", webm: "webm", wav: "wav", "x-wav": "wav" };
  return known[subtype] ?? "ogg";
}

export async function handleChannelWebhook(request: Request, deps: ChannelWebhookDeps): Promise<Response> {
  if (!deps.enabled) return Response.json({ error: "Not found" }, { status: 404 });
  const { provider, store } = deps;
  if (!provider) return Response.json({ error: "The messaging provider is not configured" }, { status: 503 });

  const body = await request.text();
  if (!provider.authenticate(request, body)) {
    deps.logger?.log("warn", "channels.webhook_unsigned", { channel: provider.channel });
    return Response.json({ error: "Invalid signature" }, { status: 403 });
  }
  const message = provider.parse(body);
  if (!message) return provider.acknowledgement();

  const at = (deps.now ?? (() => new Date().toISOString()))();
  let number = await store.getChannelNumber(message.channel, message.from);
  if (!number) {
    const claimants = await store.listOwnersWithCommunicationNumber(message.from);
    if (claimants.length !== 1) {
      deps.logger?.log("warn", "channels.webhook_unknown_sender", { channel: message.channel, claimants: claimants.length });
      return Response.json({ error: "Unknown sender" }, { status: 403 });
    }
    number = { channel: message.channel, address: message.from, ownerId: claimants[0], verifiedAt: at };
    await store.saveChannelNumber(number);
  }
  if (!(await store.claimChannelDelivery(message.channel, message.deliveryId, at))) return provider.acknowledgement();

  deps.defer(async () => {
    try {
      let text = message.text;
      if (!text) {
        const voiceNote = message.media?.find((media) => media.contentType.startsWith("audio/"));
        if (!voiceNote || !deps.transcriber || !provider.downloadMedia) {
          await provider.send(message.from, TEXT_ONLY_REPLY);
          return;
        }
        try {
          const audio = await provider.downloadMedia(voiceNote);
          text = (await deps.transcriber.transcribe({ audio, filename: `voice-note.${audioExtension(voiceNote.contentType)}`, trace: { purpose: `${message.channel}_voice_note` } })).text.trim();
        } catch (error) {
          deps.logger?.log("warn", "channels.voice_note_failed", { channel: message.channel, message: errorMessage(error) });
          await provider.send(message.from, VOICE_NOTE_FAILED_REPLY);
          return;
        }
        if (!text) {
          await provider.send(message.from, VOICE_NOTE_FAILED_REPLY);
          return;
        }
      }
      const reply = await deps.conversations().converse({ ownerId: number.ownerId, channel: message.channel, text, ...(number.lastProjectId ? { lastProjectId: number.lastProjectId } : {}) });
      if (reply.project && reply.project.id !== number.lastProjectId) await store.saveChannelNumber({ ...number, lastProjectId: reply.project.id });
      await provider.send(message.from, reply.text);
    } catch (error) {
      deps.logger?.log("error", "channels.reply_failed", { channel: message.channel, message: errorMessage(error) });
    }
  });
  return provider.acknowledgement();
}
