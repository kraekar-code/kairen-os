/** The Telegram Bot API calls the Idea Lab bot makes. */

export const TELEGRAM_API = "https://api.telegram.org";

/** Sends `text` to `chatId`; throws when Telegram does not accept it. */
export async function sendTelegramMessage(botToken: string, chatId: number | string, text: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl(`${TELEGRAM_API}/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  if (!response.ok) throw new Error(`Telegram sendMessage answered ${response.status}`);
}
