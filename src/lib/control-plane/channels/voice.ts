import { createHmac, timingSafeEqual } from "node:crypto";
import type { CouncilLogger } from "@/lib/council/logger";
import type { CommunicationPreferences } from "../domain/types";
import type { ControlStore } from "../store/store";
import type { OutboundSender } from "./escalation";
import { TWILIO_API, TWILIO_SIGNATURE_HEADER, validTwilioSignature, whatsappAddress } from "./twilio";

/**
 * Phone calls with Veqi (Mission #363), behind the `ren-multi-channel` flag.
 *
 * Twilio rings Kairen's number and calls the voice webhook
 * (POST /api/channels/voice, `handleVoiceWebhook`); it answers with TwiML
 * that connects the call to a Media Stream on the voice bridge
 * (`voice-bridge-server.ts`, a persistent process: a serverless function
 * cannot hold a WebSocket), carrying a signed `VoiceStreamToken`. The bridge
 * checks the token, then streams the call to a GPT-Live session and hands
 * every request to Veqi's shared conversation service (`voice-bridge.ts`).
 *
 * Veqi calls the owner for a critical event through `TwilioVoiceCaller`, an
 * `OutboundSender` the escalation (`escalation.ts`) tries first when the
 * owner allows proactive calls: the call it places carries the same TwiML,
 * with the event to tell.
 *
 * Configuration, server-side only, on top of Twilio's (`twilio.ts`):
 * TWILIO_VOICE_STREAM_URL (the bridge's `wss://…` address) turns calls on;
 * TWILIO_VOICE_FROM (Kairen's phone number, E.164) turns outbound calls on;
 * TWILIO_VOICE_WEBHOOK_URL is the webhook's URL as set in Twilio, when a
 * proxy changes the one Twilio called.
 */

export interface TwilioVoiceConfig {
  accountSid: string;
  authToken: string;
  streamUrl: string;
  /** Kairen's number, E.164; absent: Veqi places no call. */
  from?: string;
  webhookUrl?: string;
}

/** The TWILIO_* variables a call needs; undefined without the account, its token or the bridge's address. */
export function twilioVoiceConfig(env: Readonly<Record<string, string | undefined>>): TwilioVoiceConfig | undefined {
  const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const streamUrl = env.TWILIO_VOICE_STREAM_URL?.trim();
  if (!accountSid || !authToken || !streamUrl || !/^wss:\/\//.test(streamUrl)) return undefined;
  const from = env.TWILIO_VOICE_FROM?.trim();
  const webhookUrl = env.TWILIO_VOICE_WEBHOOK_URL?.trim();
  return { accountSid, authToken, streamUrl, ...(from ? { from: whatsappAddress(from) } : {}), ...(webhookUrl ? { webhookUrl } : {}) };
}

/** What the bridge learns from the webhook about a call: who is on it, which way, and what to tell them. */
export interface VoiceStreamToken {
  /** The owner's verified number, E.164. */
  address: string;
  direction: "inbound" | "outbound";
  /** On a call Veqi places: the event it calls about. */
  message?: string;
  /** Expiry, epoch milliseconds: a stream starts within seconds of the webhook, a placed call rings for a minute at most. */
  expiresAt: number;
}

export const VOICE_STREAM_TOKEN_TTL_MS = 5 * 60_000;
/** The longest event a placed call carries (Twilio caps the inline TwiML at 4,000 characters). */
export const CALL_MESSAGE_MAX_CHARS = 600;

function signature(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
}

export function signVoiceStreamToken(secret: string, token: VoiceStreamToken): string {
  const payload = Buffer.from(JSON.stringify(token), "utf8").toString("base64url");
  return `${payload}.${signature(secret, payload)}`;
}

/** The token's content when its signature holds and it has not expired; undefined otherwise. */
export function verifyVoiceStreamToken(secret: string, value: string | undefined, now: number): VoiceStreamToken | undefined {
  const [payload, given, extra] = (value ?? "").split(".");
  if (!payload || !given || extra !== undefined) return undefined;
  const expected = Buffer.from(signature(secret, payload));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;
  try {
    const token = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<VoiceStreamToken>;
    if (typeof token.address !== "string" || (token.direction !== "inbound" && token.direction !== "outbound") || typeof token.expiresAt !== "number" || token.expiresAt < now) return undefined;
    return { address: token.address, direction: token.direction, expiresAt: token.expiresAt, ...(typeof token.message === "string" ? { message: token.message } : {}) };
  } catch {
    return undefined;
  }
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const TWIML_HEADERS = { "content-type": "text/xml; charset=utf-8" };

/** TwiML connecting the call to the bridge's Media Stream, the signed token as its one parameter. */
export function streamTwiml(streamUrl: string, token: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="${xmlEscape(streamUrl)}"><Parameter name="token" value="${xmlEscape(token)}"/></Stream></Connect></Response>`;
}

/** TwiML refusing a call: the caller hears it busy, nothing is said. */
export function rejectTwiml(): string {
  return '<?xml version="1.0" encoding="UTF-8"?><Response><Reject reason="busy"/></Response>';
}

export interface VoiceWebhookDeps {
  /** The `ren-multi-channel` flag. */
  enabled: boolean;
  /** Undefined when Twilio or the bridge is not configured. */
  config: TwilioVoiceConfig | undefined;
  store: Pick<ControlStore, "getChannelNumber" | "claimChannelDelivery">;
  /** The owner's Communication settings: a call is taken only with the Phone channel on. */
  communication: (ownerId: string) => Promise<Pick<CommunicationPreferences, "channels">>;
  now?: () => number;
  logger?: Pick<CouncilLogger, "log">;
}

/**
 * Twilio's voice webhook, apart from Next so the Node test runner reaches it:
 * the flag off, a plain 404 as before it; not configured, 503; unsigned, 403;
 * a caller that is not a verified owner's number with the Phone channel on,
 * or a repeated delivery of a call already connected, is rejected; else the
 * call is connected to the bridge.
 */
export async function handleVoiceWebhook(request: Request, deps: VoiceWebhookDeps): Promise<Response> {
  if (!deps.enabled) return Response.json({ error: "Not found" }, { status: 404 });
  const { config, store } = deps;
  if (!config) return Response.json({ error: "Phone calls are not configured" }, { status: 503 });
  const body = await request.text();
  const params = new URLSearchParams(body);
  if (!validTwilioSignature(config.authToken, config.webhookUrl ?? request.url, params, request.headers.get(TWILIO_SIGNATURE_HEADER))) {
    deps.logger?.log("warn", "channels.voice_unsigned", {});
    return Response.json({ error: "Invalid signature" }, { status: 403 });
  }
  const reject = () => new Response(rejectTwiml(), { headers: TWIML_HEADERS });
  const callSid = (params.get("CallSid") ?? "").trim();
  const from = whatsappAddress(params.get("From") ?? "");
  if (!callSid || !from) return reject();
  const number = await store.getChannelNumber("whatsapp", from);
  if (!number || !(await deps.communication(number.ownerId)).channels.phone) {
    deps.logger?.log("warn", "channels.voice_unknown_caller", {});
    return reject();
  }
  const now = (deps.now ?? Date.now)();
  if (!(await store.claimChannelDelivery("whatsapp", `call:${callSid}`, new Date(now).toISOString()))) return reject();
  const token = signVoiceStreamToken(config.authToken, { address: number.address, direction: "inbound", expiresAt: now + VOICE_STREAM_TOKEN_TTL_MS });
  return new Response(streamTwiml(config.streamUrl, token), { headers: TWIML_HEADERS });
}

/**
 * Veqi's proactive call: places a call to the owner through Twilio's Calls
 * API, whose TwiML connects it to the bridge with the event to tell. Throws
 * when Twilio refuses it, so the escalation falls back to a message.
 */
export class TwilioVoiceCaller implements OutboundSender {
  constructor(
    private readonly config: TwilioVoiceConfig & { from: string },
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async send(to: string, text: string): Promise<void> {
    const address = whatsappAddress(to);
    const token = signVoiceStreamToken(this.config.authToken, { address, direction: "outbound", message: text.slice(0, CALL_MESSAGE_MAX_CHARS), expiresAt: this.now() + VOICE_STREAM_TOKEN_TTL_MS });
    const response = await this.fetchImpl(`${TWILIO_API}/2010-04-01/Accounts/${encodeURIComponent(this.config.accountSid)}/Calls.json`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${this.config.accountSid}:${this.config.authToken}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ From: this.config.from, To: address, Twiml: streamTwiml(this.config.streamUrl, token), Timeout: "40" }).toString(),
    });
    if (!response.ok) throw new Error(`Twilio refused the call (${response.status})`);
  }
}
