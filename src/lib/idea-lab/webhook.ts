import { createHash, timingSafeEqual } from "node:crypto";
import type { CouncilLogger } from "@/lib/council/logger";
import { findInstagramLink } from "./instagram";
import type { InspirationStore } from "./store";
import { sendTelegramMessage } from "./telegram";
import { errorMessage } from "@/lib/error-message";

/**
 * The Idea Lab bot's webhook (POST /api/idea-lab/telegram). Telegram proves
 * the call with the secret token set on the webhook
 * (`X-Telegram-Bot-Api-Secret-Token`); only the owner's messages are read.
 * A message with an Instagram reel or post becomes an inspiration, the rest
 * of its text the owner's note, and the bot answers "received ✓". Anything
 * else gets a short reply saying what to send.
 */

export const SECRET_TOKEN_HEADER = "x-telegram-bot-api-secret-token";

export const REPLIES = {
  received: "received ✓",
  duplicate: "already received ✓",
  noLink: "Send me an Instagram link (reel or post), with a note if you like: nothing was saved.",
} as const;

export interface IdeaLabTelegramConfig {
  webhookSecret: string;
  ownerId: string;
  botToken: string;
}

/** The three IDEA_LAB_TELEGRAM_* variables; undefined when any is missing. */
export function ideaLabTelegramConfig(env: Readonly<Record<string, string | undefined>>): IdeaLabTelegramConfig | undefined {
  const webhookSecret = env.IDEA_LAB_TELEGRAM_WEBHOOK_SECRET?.trim();
  const ownerId = env.IDEA_LAB_TELEGRAM_OWNER_ID?.trim();
  const botToken = env.IDEA_LAB_TELEGRAM_BOT_TOKEN?.trim();
  return webhookSecret && ownerId && botToken ? { webhookSecret, ownerId, botToken } : undefined;
}

export interface TelegramWebhookDeps {
  env: Readonly<Record<string, string | undefined>>;
  /** Resolved only once the call is authenticated. */
  store: () => InspirationStore;
  fetchImpl?: typeof fetch;
  logger?: CouncilLogger;
}

interface TelegramMessage {
  chat?: { id?: number | string };
  from?: { id?: number | string };
  text?: string;
  caption?: string;
}

function sameSecret(given: string | null, expected: string): boolean {
  if (given === null) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

const ok = () => Response.json({ ok: true });

export async function handleTelegramWebhook(request: Request, deps: TelegramWebhookDeps): Promise<Response> {
  const config = ideaLabTelegramConfig(deps.env);
  if (!config) return Response.json({ error: "Idea Lab's Telegram bot is not configured" }, { status: 503 });
  if (!sameSecret(request.headers.get(SECRET_TOKEN_HEADER), config.webhookSecret)) return Response.json({ error: "Unauthorized" }, { status: 401 });

  let update: { message?: TelegramMessage };
  try {
    update = (await request.json()) as { message?: TelegramMessage };
  } catch {
    return Response.json({ error: "Expected JSON" }, { status: 400 });
  }
  const message = update?.message;
  // Telegram retries any answer but 2xx: other updates and other people's messages are acknowledged and dropped.
  if (!message || typeof message !== "object" || String(message.from?.id ?? "") !== config.ownerId) return ok();
  const chatId = message.chat?.id;
  if (chatId === undefined) return ok();

  const text = typeof message.text === "string" ? message.text : typeof message.caption === "string" ? message.caption : "";
  const link = findInstagramLink(text);
  let reply: string = REPLIES.noLink;
  if (link) {
    try {
      const created = await deps.store().addInspiration({ sourceUrl: link.url, platform: "instagram", userNote: link.note });
      reply = created ? REPLIES.received : REPLIES.duplicate;
    } catch (error) {
      deps.logger?.log("error", "idea_lab.telegram_store", { message: errorMessage(error) });
      // Telegram delivers the update again; the source_url keeps the retry from adding a second row.
      return Response.json({ error: "Could not record the inspiration" }, { status: 500 });
    }
  }
  try {
    await sendTelegramMessage(config.botToken, chatId, reply, deps.fetchImpl);
  } catch (error) {
    deps.logger?.log("warn", "idea_lab.telegram_reply", { message: errorMessage(error) });
  }
  return ok();
}
