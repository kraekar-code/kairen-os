import { createHmac, timingSafeEqual } from "node:crypto";
import type { ChannelProvider, InboundChannelMessage } from "./provider";
import { errorMessage } from "@/lib/error-message";

/**
 * Telegram bots behind `ChannelProvider` (Mission #474). An owner can run
 * several bots (Veqi, an Idea lab bot): each is configured with its token,
 * and its webhook is set with its own secret token, so the one URL
 * (POST /api/channels/telegram) serves them all and the
 * `X-Telegram-Bot-Api-Secret-Token` header tells which bot was called.
 * Replies go out through the Bot API's `sendMessage`, from the bot that was
 * written to.
 *
 * Configuration, server-side only: TELEGRAM_BOT_TOKEN (the `veqi` bot) and
 * TELEGRAM_BOT_TOKEN_<NAME> for each other bot (TELEGRAM_BOT_TOKEN_IDEALAB:
 * the `idealab` bot). The webhook secret is TELEGRAM_WEBHOOK_SECRET (or
 * TELEGRAM_WEBHOOK_SECRET_<NAME>) when set, else derived from the bot's
 * token (`telegramWebhookSecret`): pass it as `secret_token` to `setWebhook`.
 */

export const TELEGRAM_SECRET_HEADER = "x-telegram-bot-api-secret-token";
export const TELEGRAM_API = "https://api.telegram.org";
/** The longest text `sendMessage` accepts; a longer reply goes out in parts. */
export const TELEGRAM_MAX_TEXT_CHARS = 4096;
/** How long a Mini App's init data proves the user (`GET /api/channels/telegram/me`). */
export const TELEGRAM_INIT_DATA_MAX_AGE_SECONDS = 24 * 60 * 60;

export interface TelegramBotConfig {
  /** `veqi` for TELEGRAM_BOT_TOKEN, the lower-cased name for TELEGRAM_BOT_TOKEN_<NAME>. */
  id: string;
  token: string;
  /** What Telegram sends in `X-Telegram-Bot-Api-Secret-Token`. */
  secret: string;
}

export const DEFAULT_TELEGRAM_BOT = "veqi";

/** The webhook secret derived from a bot token: 64 characters of `[A-Za-z0-9_-]`, as `setWebhook` accepts. */
export function telegramWebhookSecret(token: string): string {
  return createHmac("sha256", "kairen-telegram-webhook").update(token, "utf8").digest("base64url").slice(0, 64);
}

/** Every bot configured in the environment; empty when none is. */
export function telegramBots(env: Readonly<Record<string, string | undefined>>): TelegramBotConfig[] {
  const bots: TelegramBotConfig[] = [];
  for (const [name, value] of Object.entries(env)) {
    const match = /^TELEGRAM_BOT_TOKEN(?:_([A-Z0-9_]+))?$/.exec(name);
    const token = value?.trim();
    if (!match || !token) continue;
    const suffix = match[1];
    const id = suffix ? suffix.toLowerCase().replace(/_/g, "-") : DEFAULT_TELEGRAM_BOT;
    const secret = env[suffix ? `TELEGRAM_WEBHOOK_SECRET_${suffix}` : "TELEGRAM_WEBHOOK_SECRET"]?.trim() || telegramWebhookSecret(token);
    bots.push({ id, token, secret });
  }
  return bots.sort((a, b) => a.id.localeCompare(b.id));
}

function sameSecret(expected: string, given: string | null): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The configured bot whose webhook secret the call carries; undefined when none matches. */
export function telegramBotForRequest(bots: readonly TelegramBotConfig[], request: Request): TelegramBotConfig | undefined {
  const given = request.headers.get(TELEGRAM_SECRET_HEADER);
  return bots.find((bot) => sameSecret(bot.secret, given));
}

/** `+33612345678` for a phone number Telegram shares (`33612345678`, `+33 6 12 34 56 78`). */
export function telegramPhone(value: string): string {
  const digits = value.replace(/[^\d]/g, "");
  return digits ? `+${digits}` : "";
}

/** What a Telegram update carries that Kairen reads. */
export type TelegramUpdate =
  | {
      kind: "message";
      updateId: number;
      /** The sender's Telegram user id, as text. */
      userId: string;
      /** The private chat a reply goes to. */
      chatId: string;
      text: string;
      /** A contact the sender shared: `phone` E.164, `own` when it is the sender's own number. */
      contact?: { phone: string; own: boolean };
    }
  | {
      kind: "callback";
      updateId: number;
      userId: string;
      chatId: string;
      /** The id `answerCallbackQuery` takes. */
      callbackId: string;
      /** The button's `callback_data`. */
      data: string;
      /** The message the pressed button is under; absent when Telegram leaves it out (a message too old). */
      messageId?: number;
    };

type Json = Record<string, unknown>;

function record(value: unknown): Json | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
}

function id(value: unknown): string | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : undefined;
}

/**
 * The update in a webhook call's body; undefined for one Kairen does not
 * serve (an edited message, a group chat, a bot's message, a malformed body).
 * Only private chats are read: a reply there reaches the sender alone.
 */
export function parseTelegramUpdate(body: string): TelegramUpdate | undefined {
  let update: Json | undefined;
  try {
    update = record(JSON.parse(body));
  } catch {
    return undefined;
  }
  const updateId = update?.update_id;
  if (!update || typeof updateId !== "number") return undefined;

  const message = record(update.message);
  if (message) {
    const from = record(message.from);
    const chat = record(message.chat);
    const userId = id(from?.id);
    const chatId = id(chat?.id);
    if (!from || from.is_bot === true || !userId || !chatId || chat?.type !== "private") return undefined;
    const contact = record(message.contact);
    const phone = typeof contact?.phone_number === "string" ? telegramPhone(contact.phone_number) : "";
    const text = typeof message.text === "string" ? message.text : typeof message.caption === "string" ? message.caption : "";
    return { kind: "message", updateId, userId, chatId, text, ...(phone ? { contact: { phone, own: id(contact?.user_id) === userId } } : {}) };
  }

  const callback = record(update.callback_query);
  if (callback) {
    const userId = id(record(callback.from)?.id);
    const pressed = record(callback.message);
    const chat = record(pressed?.chat);
    const chatId = id(chat?.id);
    if (!userId || !chatId || chat?.type !== "private" || typeof callback.id !== "string") return undefined;
    const messageId = typeof pressed?.message_id === "number" && Number.isSafeInteger(pressed.message_id) ? pressed.message_id : undefined;
    return { kind: "callback", updateId, userId, chatId, callbackId: callback.id, data: typeof callback.data === "string" ? callback.data : "", ...(messageId !== undefined ? { messageId } : {}) };
  }
  return undefined;
}

/** The text in parts of at most `max` characters, cut at a line or a space where it can. */
export function splitTelegramText(text: string, max = TELEGRAM_MAX_TEXT_CHARS): string[] {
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

/** An inline keyboard's rows of buttons; `data` (the `callback_data`, at most 64 bytes) comes back in a `callback_query`. */
export type TelegramKeyboard = ReadonlyArray<ReadonlyArray<{ text: string; callback_data: string }>>;

/** What sending reports: the ids of the messages Telegram posted, or why it refused. */
export type TelegramSendResult = { ok: true; messageIds: number[] } | { ok: false; error: string };

/** One bot of the owner's, as the channel adapter that receives and sends its messages. */
export class TelegramBotProvider implements ChannelProvider {
  readonly channel = "telegram" as const;

  constructor(
    readonly bot: TelegramBotConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  authenticate(request: Request): boolean {
    return sameSecret(this.bot.secret, request.headers.get(TELEGRAM_SECRET_HEADER));
  }

  parse(body: string): InboundChannelMessage | undefined {
    const update = parseTelegramUpdate(body);
    if (update?.kind !== "message") return undefined;
    return { channel: "telegram", deliveryId: telegramDeliveryId(this.bot, update), from: update.userId, text: update.text };
  }

  /**
   * Posts the text to the chat, in parts when it is long, the inline keyboard
   * under the last part; reports what Telegram answered and never throws.
   */
  async deliver(chatId: string, text: string, options: { keyboard?: TelegramKeyboard } = {}): Promise<TelegramSendResult> {
    const messageIds: number[] = [];
    const parts = splitTelegramText(text);
    for (const [index, part] of parts.entries()) {
      const keyboard = index === parts.length - 1 && options.keyboard?.length ? { reply_markup: { inline_keyboard: options.keyboard } } : {};
      try {
        const response = await this.fetchImpl(`${TELEGRAM_API}/bot${this.bot.token}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: part, ...keyboard }),
        });
        const payload = record(await response.json().catch(() => undefined));
        if (!response.ok || payload?.ok !== true) {
          const description = typeof payload?.description === "string" ? payload.description : `HTTP ${response.status}`;
          return { ok: false, error: `Telegram refused the message: ${description}` };
        }
        const messageId = record(payload.result)?.message_id;
        if (typeof messageId === "number") messageIds.push(messageId);
      } catch (error) {
        return { ok: false, error: `Telegram could not be reached: ${errorMessage(error)}` };
      }
    }
    return { ok: true, messageIds };
  }

  /** Stops the pressed button's spinner (`answerCallbackQuery`), with a short notice when `text` is given; never throws. */
  async answerCallback(callbackId: string, text?: string): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${TELEGRAM_API}/bot${this.bot.token}/answerCallbackQuery`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ callback_query_id: callbackId, ...(text ? { text: text.slice(0, 200) } : {}) }),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /** Takes the inline keyboard off a message the bot sent (`editMessageReplyMarkup`), so its buttons cannot be pressed again; never throws. */
  async removeKeyboard(chatId: string, messageId: number): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${TELEGRAM_API}/bot${this.bot.token}/editMessageReplyMarkup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async send(to: string, text: string): Promise<void> {
    const result = await this.deliver(to, text);
    if (!result.ok) throw new Error(result.error);
  }

  /** Telegram only needs a 200; the body is not read. */
  acknowledgement(): Response {
    return new Response(null, { status: 200 });
  }
}

/** A delivery's id, per bot: two bots number their updates apart. */
export function telegramDeliveryId(bot: Pick<TelegramBotConfig, "id">, update: Pick<TelegramUpdate, "updateId">): string {
  return `${bot.id}:${update.updateId}`;
}

/**
 * The Telegram user a Mini App's init data proves, checked against the bot's
 * token as Telegram documents it (HMAC-SHA256 keyed with
 * HMAC-SHA256("WebAppData", token)); undefined when the hash does not match
 * or the data is older than `maxAgeSeconds`.
 */
export function verifyTelegramInitData(initData: string, token: string, nowSeconds: number, maxAgeSeconds = TELEGRAM_INIT_DATA_MAX_AGE_SECONDS): { userId: string } | undefined {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return undefined;
  const check = [...params.entries()]
    .filter(([name]) => name !== "hash")
    .map(([name, value]) => `${name}=${value}`)
    .sort()
    .join("\n");
  const key = createHmac("sha256", "WebAppData").update(token, "utf8").digest();
  const expected = createHmac("sha256", key).update(check, "utf8").digest();
  const given = Buffer.from(hash, "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || nowSeconds - authDate > maxAgeSeconds || authDate - nowSeconds > 60) return undefined;
  let user: Json | undefined;
  try {
    user = record(JSON.parse(params.get("user") ?? ""));
  } catch {
    return undefined;
  }
  const userId = id(user?.id);
  return userId ? { userId } : undefined;
}
