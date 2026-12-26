import type { CouncilLogger } from "@/lib/council/logger";
import { EXECUTE_ANSWER_DECISION_TOOL, EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL, EXECUTE_APPROVE_RELEASE_TOOL, EXECUTE_MERGE_TOOL, runOwnerExecuteTool, type AssistantToolService, type ExecuteToolResult, type LaterTask } from "../assistant";
import { ALREADY_HANDLED } from "../assistant-wire";
import type { ControlService } from "../service";
import type { ControlStore } from "../store/store";
import type { TelegramBotConfig, TelegramBotProvider, TelegramUpdate } from "./telegram";
import { decodeTelegramAction, RETRY_LABEL, TELEGRAM_DECISION_KINDS, telegramActionToken, type TelegramAction } from "./telegram-attention";
import { errorMessage } from "@/lib/error-message";

/**
 * A press on one of an attention card's Telegram buttons (Mission #476), as
 * the webhook hands it over once the sender is a linked owner (an unlinked
 * Telegram id gets no answer at all). In order:
 *
 * 1. a press outside the owner's own chat with the bot is ignored, with no
 *    answer; a button that is not an action's is only acknowledged;
 * 2. the first press on a message claims it (`claimChannelDelivery`, keyed by
 *    bot, chat and message): any later one, a double tap or another button of
 *    the same card, is told it is handled already and runs nothing;
 * 3. the card's buttons are taken off (`editMessageReplyMarkup`);
 * 4. the action runs through Veqi's execute tool for it (`runOwnerExecuteTool`),
 *    on the project and the decision the button names, found again among the
 *    owner's own: the same service call, checks and record as the web's
 *    button;
 * 5. a confirmation goes back to the chat; a failure says why, under a Retry
 *    button that runs the same action again (a new message, claimed anew).
 */

export interface TelegramActionDeps {
  service: AssistantToolService & Pick<ControlService, "listProjects">;
  store: Pick<ControlStore, "claimChannelDelivery">;
  now?: () => string;
  logger?: CouncilLogger;
}

/** What the pressed button gets while the action runs, and once another press of the card claimed it. */
export const ACTION_RUNNING = "Working on it…";
export const ACTION_CLAIMED = "This card was answered already.";

/** An action's outcome, as the chat is told it. */
export type TelegramActionOutcome = ExecuteToolResult & { label: string; title?: string };

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** The message a done, handled or failed action sends back. */
export function actionReplyText(outcome: TelegramActionOutcome): string {
  const about = outcome.title ? ` (${outcome.title})` : "";
  if (outcome.status === "done") return `${sentence(outcome.message)}\n"${outcome.label}"${about}: done by you, from Telegram.`;
  if (outcome.status === "already_handled") return `${sentence(outcome.message)}\nNothing was changed.`;
  return `Could not "${outcome.label}"${about}: ${sentence(outcome.message)}\nPress ${RETRY_LABEL} to try again.`;
}

function failed(label: string, message: string, title?: string): TelegramActionOutcome {
  return { status: "error", message, label, ...(title ? { title } : {}) };
}

export class TelegramActionHandler {
  constructor(private readonly deps: TelegramActionDeps) {}

  async handle(input: { ownerId: string; bot: TelegramBotConfig; update: Extract<TelegramUpdate, { kind: "callback" }>; provider: TelegramBotProvider }): Promise<void> {
    const { ownerId, bot, update, provider } = input;
    // A private chat's id is its user's: a press elsewhere is not the owner's own.
    if (update.chatId !== update.userId) return;
    const action = decodeTelegramAction(update.data);
    if (!action) {
      await provider.answerCallback(update.callbackId);
      return;
    }
    const at = (this.deps.now ?? (() => new Date().toISOString()))();
    const claim = `action:${bot.id}:${update.chatId}:${update.messageId ?? `press-${update.callbackId}`}`;
    if (!(await this.deps.store.claimChannelDelivery("telegram", claim, at))) {
      await provider.answerCallback(update.callbackId, ACTION_CLAIMED);
      return;
    }
    if (update.messageId !== undefined) await provider.removeKeyboard(update.chatId, update.messageId);
    await provider.answerCallback(update.callbackId, ACTION_RUNNING);

    const later: Array<() => Promise<void>> = [];
    const outcome = await this.run(ownerId, action, at, (task) => void later.push(task));
    const keyboard = outcome.status === "error" ? [[{ text: RETRY_LABEL, callback_data: update.data }]] : undefined;
    const sent = await provider.deliver(update.chatId, actionReplyText(outcome), keyboard ? { keyboard } : {});
    if (!sent.ok) this.deps.logger?.log("error", "channels.reply_failed", { channel: "telegram", bot: bot.id, message: sent.error });
    if (outcome.status === "error") this.deps.logger?.log("warn", "channels.telegram_action_failed", { bot: bot.id, action: action.a, message: outcome.message });
    // What the web's action runs after its response (the mission's advance), once the owner has the answer.
    for (const task of later) await task();
  }

  /** Runs the button's action for the owner; every failure is an `error` outcome with its reason. */
  async run(ownerId: string, action: TelegramAction, now: string, later: LaterTask): Promise<TelegramActionOutcome> {
    const label = action.a === "r" ? "Approve the release" : action.a === "m" ? `Merge Mission #${action.n}` : "Answer the decision";
    try {
      const project = (await this.deps.service.listProjects(ownerId)).find((candidate) => candidate.status !== "archived" && telegramActionToken(candidate.slug) === action.p);
      if (!project) return failed(label, "This project is no longer one of yours in Kairen");
      const execute = async (tool: string, args: Record<string, unknown>, labelled: string, title?: string): Promise<TelegramActionOutcome> => ({
        ...(await runOwnerExecuteTool(this.deps.service, ownerId, project.slug, tool, args, now, later)),
        label: labelled,
        ...(title ? { title } : {}),
      });
      if (action.a === "r") return await execute(EXECUTE_APPROVE_RELEASE_TOOL, {}, label, project.name);
      if (action.a === "m") return await execute(EXECUTE_MERGE_TOOL, { mission: action.n }, label, project.name);

      const view = await this.deps.service.workspace(ownerId, project.slug);
      const decision = [...view.openDecisions, ...view.resolvedDecisions].find((candidate) => candidate.projectId === project.id && telegramActionToken(candidate.id) === action.d);
      if (!decision) return failed(label, "This decision is no longer on the project");
      const option = decision.options[action.o];
      const title = decision.question;
      if (!option) return failed(label, "This option is no longer one of the decision's", title);
      if (decision.status !== "open") return { status: "already_handled", message: `${ALREADY_HANDLED}: this decision was answered already`, label: option.label, title };
      if (!TELEGRAM_DECISION_KINDS.includes(decision.kind)) return failed(option.label, `A '${decision.kind}' decision is answered in Kairen`, title);

      if (decision.kind === "release_approval") {
        if (option.id === "approve") return await execute(EXECUTE_APPROVE_RELEASE_TOOL, {}, option.label, title);
        // No execute tool keeps a release on hold: the Releases page's own answer, through the same service call.
        const { result } = await this.deps.service.answerDecision(ownerId, decision.id, { optionId: option.id });
        return result.ok ? { status: "done", message: result.message, label: option.label, title } : failed(option.label, result.message, title);
      }
      if (decision.kind === "knowledge_update") return await execute(EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL, { decision: decision.id, approve: option.id === "apply" ? "approve" : "reject" }, option.label, title);
      return await execute(EXECUTE_ANSWER_DECISION_TOOL, { decision: decision.id, option: option.id }, option.label, title);
    } catch (error) {
      return failed(label, errorMessage(error));
    }
  }
}
