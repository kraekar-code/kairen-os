import { createHmac, timingSafeEqual } from "node:crypto";
import type { OutboundSender } from "./escalation";
import type { ChannelProvider, InboundChannelMessage, InboundMedia } from "./provider";

/**
 * Twilio's WhatsApp messaging behind `ChannelProvider`. Twilio signs each
 * webhook call with the account's auth token (`X-Twilio-Signature`: base64
 * HMAC-SHA1 of the URL followed by every POST parameter, sorted by name,
 * as name then value); replies go out through the Messages REST API.
 *
 * Configuration, server-side only: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
 * TWILIO_WHATSAPP_FROM (Kairen's WhatsApp sender, `+14155238886` or
 * `whatsapp:+14155238886`) and, when Kairen sits behind a proxy that changes
 * the URL Twilio called, TWILIO_WHATSAPP_WEBHOOK_URL (the URL set in Twilio).
 * TWILIO_SMS_FROM (Kairen's SMS number) turns on the SMS fallback of
 * proactive notifications.
 */

export const TWILIO_SIGNATURE_HEADER = "x-twilio-signature";
export const TWILIO_API = "https://api.twilio.com";
/** A WhatsApp message's longest body Twilio sends; a longer reply goes out in parts. */
export const TWILIO_MAX_BODY_CHARS = 1600;

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  /** E.164, without the `whatsapp:` prefix. */
  whatsappFrom: string;
  webhookUrl?: string;
  /** Kairen's SMS sender, E.164; absent: no SMS fallback. */
  smsFrom?: string;
}

const WHATSAPP_PREFIX = "whatsapp:";

/** `+33612345678` for `whatsapp:+33612345678`; the bare number as it is. */
export function whatsappAddress(value: string): string {
  const trimmed = value.trim();
  return trimmed.toLowerCase().startsWith(WHATSAPP_PREFIX) ? trimmed.slice(WHATSAPP_PREFIX.length).trim() : trimmed;
}

/** The TWILIO_* variables; undefined when one of the three required is missing. */
export function twilioConfig(env: Readonly<Record<string, string | undefined>>): TwilioConfig | undefined {
  const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const from = env.TWILIO_WHATSAPP_FROM?.trim();
  if (!accountSid || !authToken || !from) return undefined;
  const webhookUrl = env.TWILIO_WHATSAPP_WEBHOOK_URL?.trim();
  const smsFrom = env.TWILIO_SMS_FROM?.trim();
  return { accountSid, authToken, whatsappFrom: whatsappAddress(from), ...(webhookUrl ? { webhookUrl } : {}), ...(smsFrom ? { smsFrom } : {}) };
}

/** The signature Twilio sends for a call to `url` with these POST parameters. */
export function twilioSignature(authToken: string, url: string, params: URLSearchParams): string {
  const names = [...new Set(params.keys())].sort();
  let data = url;
  for (const name of names) for (const value of params.getAll(name)) data += name + value;
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

/** Whether `signature` is Twilio's for the call; compared in constant time. */
export function validTwilioSignature(authToken: string, url: string, params: URLSearchParams, signature: string | null): boolean {
  if (!signature) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The text in parts of at most `max` characters, cut at a line or a space where it can. */
export function splitMessage(text: string, max = TWILIO_MAX_BODY_CHARS): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const at = cut > max / 2 ? cut : max;
    parts.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The files of an inbound call: `NumMedia`, then `MediaUrl<n>` and `MediaContentType<n>` for each. */
export function twilioMedia(params: URLSearchParams): InboundMedia[] {
  const count = Math.min(Number.parseInt(params.get("NumMedia") ?? "0", 10) || 0, 10);
  const media: InboundMedia[] = [];
  for (let index = 0; index < count; index += 1) {
    const url = params.get(`MediaUrl${index}`)?.trim();
    if (url) media.push({ url, contentType: (params.get(`MediaContentType${index}`) ?? "").trim().toLowerCase() });
  }
  return media;
}

function basicAuthorization({ accountSid, authToken }: Pick<TwilioConfig, "accountSid" | "authToken">): string {
  return `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`;
}

/** Sends `text` through the Messages REST API, in parts of at most `TWILIO_MAX_BODY_CHARS`; throws when Twilio refuses one. */
async function sendTwilioMessages(config: Pick<TwilioConfig, "accountSid" | "authToken">, fetchImpl: typeof fetch, from: string, to: string, text: string): Promise<void> {
  for (const part of splitMessage(text)) {
    const response = await fetchImpl(`${TWILIO_API}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`, {
      method: "POST",
      headers: { authorization: basicAuthorization(config), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ From: from, To: to, Body: part }).toString(),
    });
    if (!response.ok) throw new Error(`Twilio refused the message (${response.status})`);
  }
}

/** Twilio's SMS, outbound only: the fallback of an important notification (`escalation.ts`), from TWILIO_SMS_FROM. */
export class TwilioSmsSender implements OutboundSender {
  constructor(
    private readonly config: TwilioConfig & { smsFrom: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(to: string, text: string): Promise<void> {
    await sendTwilioMessages(this.config, this.fetchImpl, this.config.smsFrom, whatsappAddress(to), text);
  }
}

export class TwilioWhatsAppProvider implements ChannelProvider {
  readonly channel = "whatsapp" as const;

  constructor(
    private readonly config: TwilioConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  authenticate(request: Request, body: string): boolean {
    return validTwilioSignature(this.config.authToken, this.config.webhookUrl ?? request.url, new URLSearchParams(body), request.headers.get(TWILIO_SIGNATURE_HEADER));
  }

  parse(body: string): InboundChannelMessage | undefined {
    const params = new URLSearchParams(body);
    const deliveryId = (params.get("MessageSid") ?? params.get("SmsMessageSid") ?? "").trim();
    const from = params.get("From") ?? "";
    // WhatsApp only: an SMS reaching this webhook is not read.
    if (!deliveryId || !from.trim().toLowerCase().startsWith(WHATSAPP_PREFIX)) return undefined;
    const media = twilioMedia(params);
    return { channel: this.channel, deliveryId, from: whatsappAddress(from), text: (params.get("Body") ?? "").trim(), ...(media.length > 0 ? { media } : {}) };
  }

  async send(to: string, text: string): Promise<void> {
    await sendTwilioMessages(this.config, this.fetchImpl, `${WHATSAPP_PREFIX}${this.config.whatsappFrom}`, `${WHATSAPP_PREFIX}${whatsappAddress(to)}`, text);
  }

  async downloadMedia(media: InboundMedia): Promise<Blob> {
    // Twilio's media URLs answer with a redirect to the file once authenticated with the account's credentials.
    const url = new URL(media.url);
    if (url.protocol !== "https:" || !(url.hostname === "api.twilio.com" || url.hostname.endsWith(".twilio.com"))) throw new Error("The media is not on Twilio");
    const response = await this.fetchImpl(url, { headers: { authorization: basicAuthorization(this.config) }, redirect: "follow" });
    if (!response.ok) throw new Error(`Twilio refused the media (${response.status})`);
    return response.blob();
  }

  acknowledgement(): Response {
    // Empty TwiML: Twilio sends nothing itself, the reply goes out through `send`.
    return new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', { headers: { "content-type": "text/xml; charset=utf-8" } });
  }
}
