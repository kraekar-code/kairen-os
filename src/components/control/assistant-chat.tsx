"use client";

import Link from "next/link";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { DictationButton } from "@/components/speech/DictationButton";
import { VeqiVoiceButton } from "@/components/speech/VeqiVoiceButton";
import type { VoiceSend } from "@/components/speech/useVeqiVoice";
import { useVoiceInput, VoiceTextarea } from "@/components/speech/VoiceTextarea";
import type { AssistantMockup, AssistantProposal } from "@/lib/control-plane/assistant";
import type { InstructionsProposal } from "@/veqi/core/engine";
import { ALREADY_HANDLED, ASSISTANT_MAX_MESSAGE_CHARS, mockupVersionHref, PROPOSAL_LIMITS } from "@/lib/control-plane/assistant-wire";
import { mockupScreenKey } from "@/lib/control-plane/domain/types";
import { ATTENTION_LABEL } from "@/lib/control-plane/attention";
import type { AttentionCard } from "@/lib/control-plane/attention-card";
import type { ActionState } from "./action-state";
import { RichAnswerText } from "./answer-text";
import { AttentionButtons, type AttentionActionHandlers } from "./attention-buttons";
import type { WriteProposalCard } from "@/lib/control-plane/write-proposal-card";
import { ActionButton, ActionResult, useFormActionState } from "./forms";
import { FOLLOW_THRESHOLD_PX, JumpToLatest } from "./explore";
import { MockupFrame } from "./mockup-frame";
import { RoleAvatar, VeqiBadge } from "./role-avatar";
import { buttonClass, cx, WorkingDot } from "./ui";

/**
 * The project's chat with the Assistant. The conversation lives here, in the
 * browser: each question posts the thread to /api/assistant and the answer
 * is read from the server-sent stream as it is written. Proposal cards only
 * suggest; the confirm button is what creates anything.
 */

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  proposals: AssistantProposal[];
  /** The screens Veqi drew in this answer (draw_mockup), in the order they came. */
  mockups?: AssistantMockup[];
  /** The screens being drawn: "Veqi dessine…" shows while one is, beside the text that keeps streaming. */
  drawing?: string[];
  /** An assistant message is `streaming` until the stream ends, then `done` or `failed` (`error` says why). */
  status: "streaming" | "done" | "failed";
  error?: string;
}

export type ChatAction =
  | { type: "ask"; userId: string; assistantId: string; text: string }
  | { type: "text"; text: string }
  | { type: "proposal"; proposal: AssistantProposal }
  | { type: "drawing"; screen: string }
  | { type: "drawn"; screen: string; mockup?: AssistantMockup }
  | { type: "failure"; message: string }
  | { type: "done" };

/** The screens still drawn once `screen` is: its first entry goes (the first of all when it is not there). */
function withoutDrawing(drawing: string[] | undefined, screen: string): string[] {
  const pending = drawing ?? [];
  const index = pending.indexOf(screen);
  return pending.filter((_, at) => at !== (index === -1 ? 0 : index));
}

/** Whether an agent holds the Assistant seat of a project, and why not when none does. */
export type AssistantSeat = { available: true; agent: string; /** "{Provider} · {Model label}", the Agents card's line without effort. */ modelLine?: string } | { available: false; reason: string };

export const STREAM_BROKEN = "The connection broke before the answer ended.";

function updateLast(messages: ChatMessage[], change: (message: ChatMessage) => ChatMessage): ChatMessage[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant" || last.status !== "streaming") return messages;
  return [...messages.slice(0, -1), change(last)];
}

export function chatReducer(messages: ChatMessage[], action: ChatAction): ChatMessage[] {
  switch (action.type) {
    case "ask":
      return [
        ...messages,
        { id: action.userId, role: "user", content: action.text, proposals: [], status: "done" },
        { id: action.assistantId, role: "assistant", content: "", proposals: [], status: "streaming" },
      ];
    case "text":
      return updateLast(messages, (message) => ({ ...message, content: message.content + action.text }));
    case "proposal":
      return updateLast(messages, (message) => ({ ...message, proposals: [...message.proposals, action.proposal] }));
    case "drawing":
      return updateLast(messages, (message) => ({ ...message, drawing: [...(message.drawing ?? []), action.screen] }));
    // A drawing that failed or was not kept adds no card: the indicator only goes.
    case "drawn":
      return updateLast(messages, (message) => ({
        ...message,
        drawing: withoutDrawing(message.drawing, action.screen),
        ...(action.mockup ? { mockups: [...(message.mockups ?? []), action.mockup] } : {}),
      }));
    // What was received stays; the message only says it stopped. A drawing still under way ends with it.
    case "failure":
      return updateLast(messages, (message) => ({ ...message, status: "failed", error: action.message, drawing: [] }));
    case "done":
      return updateLast(messages, (message) => ({ ...message, status: "done", drawing: [] }));
  }
}

/** What the composer says of a message over `max` characters. */
export function messageTooLong(max: number): string {
  return `This message is over ${max} characters, which is more than Veqi takes. Shorten it, or split it into several messages, then send again.`;
}

export const MESSAGE_TOO_LONG = messageTooLong(ASSISTANT_MAX_MESSAGE_CHARS);

/** A 'Sending…' state with no text yet. */
export function isThinking(messages: ChatMessage[]): boolean {
  const last = messages[messages.length - 1];
  return last?.role === "assistant" && last.status === "streaming" && !last.content;
}

const FIELD = "w-full rounded-lg border border-surface-border bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none field";

/**
 * The Server Actions an attention card's buttons call, provided by
 * `AssistantThread` (its attentionActions); the app shell always passes
 * them. Without them a card shows only the link to its page.
 */
const AttentionCardActions = createContext<AttentionActionHandlers | null>(null);
export const AttentionCardActionsProvider = AttentionCardActions.Provider;

/** What an attention card says when its item was handled before the click. */
export { ALREADY_HANDLED };
/** What answerDecision answers, answering nothing, on a decision no longer open. */
const ALREADY_DECIDED = "Already decided";
/** What executeMergeStep answers, merging nothing, on a mission that left the merge queue (merged already). */
const NOT_IN_MERGE_QUEUE = "This mission is not in the merge queue";

/** Whether an action's result says the item was handled before: the click changed nothing. */
export function isAlreadyHandled(result: ActionState): boolean {
  return (result.ok === true && result.message === ALREADY_DECIDED) || result.error === NOT_IN_MERGE_QUEUE;
}

/** Unblock-flow blockers (a failed, stalled or closed development) also link to the mission page, where the unblock flow is. */
function isUnblockBlocker(card: AttentionCard): boolean {
  return card.category === "blocked_mission" && card.decision !== null && card.decision.options.length > 0;
}

const CARD = "my-3 flex flex-col gap-2 rounded-xl border border-l-2 border-surface-border border-l-accent bg-surface p-4";
const EYEBROW = "text-[11px] font-semibold uppercase tracking-widest text-muted-foreground";

/**
 * An attention item Veqi shows (show_attention_item): its category, mission,
 * title and explanation, and the item's own buttons. Veqi acts on nothing: the
 * owner's click does. Once a click settles the item (answered, merged, or
 * found handled already: "Already handled"), the buttons give way to the result.
 */
export function AttentionProposalCard({ card, slug, onSettled }: { card: AttentionCard; slug?: string; onSettled?: () => void }) {
  const actions = useContext(AttentionCardActions);
  const [settled, setSettled] = useState<{ text: string; already: boolean } | null>(null);
  const settling = useMemo<AttentionActionHandlers | null>(() => {
    if (!actions) return null;
    const settle = (result: ActionState): ActionState => {
      if (isAlreadyHandled(result)) {
        setSettled({ text: ALREADY_HANDLED, already: true });
        onSettled?.();
        return {};
      }
      if (result.ok) {
        setSettled({ text: result.message ?? "Done", already: false });
        onSettled?.();
      }
      return result;
    };
    return {
      answerDecision: async (decisionId, state, form) => settle(await actions.answerDecision(decisionId, state, form)),
      executeMerge: async (projectSlug, missionId) => settle(await actions.executeMerge(projectSlug, missionId)),
    };
  }, [actions, onSettled]);
  const desktopOnly = card.kind === "desktop_only" || !settling;
  return (
    <div data-attention-card={card.key} className={CARD}>
      <p className={EYEBROW}>{ATTENTION_LABEL[card.category]}</p>
      {card.missionNumber !== null ? <p className="text-xs text-muted-foreground">{`Mission #${card.missionNumber}`}</p> : null}
      <p className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{card.title}</p>
      <p className="text-xs text-muted-foreground">{card.explanation}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {settled ? (
          <p role="status" className={cx("text-xs", settled.already ? "text-muted-foreground" : "text-success-strong")}>
            {settled.text}
          </p>
        ) : desktopOnly ? (
          <Link href={card.href} className={buttonClass("secondary", "sm")}>
            View on desktop
          </Link>
        ) : (
          <>
            <AttentionButtons
              item={{ href: card.href, decision: card.decision ?? undefined, merge: card.merge ?? undefined, mission: card.missionNumber ?? undefined }}
              slug={slug ?? card.href.split("/")[2] ?? ""}
              actions={settling}
              allowFreeText={card.decision?.allowFreeText === true}
            />
            {isUnblockBlocker(card) ? (
              <Link href={card.href} className={buttonClass("secondary", "sm")}>
                Open mission
              </Link>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/** The form a write card's confirm sends: the card's fields, named as the UI's own form names them. */
export function writeProposalForm(card: WriteProposalCard): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(card.fields)) form.set(name, value);
  return form;
}

const WRITE_CARD_EYEBROW: Record<WriteProposalCard["action"], string> = {
  create_mission: "Proposed mission",
  create_exploration: "Proposed exploration",
  approve_release: "Proposed release approval",
  delete_mission: "Delete mission?",
  delete_exploration: "Delete exploration?",
};

/** What a write card's confirm calls, on the card's project; undefined when the thread has no such action. */
function writeCardHandler(card: WriteProposalCard, actions: AttentionActionHandlers | null): ((slug: string) => Promise<ActionState>) | undefined {
  const { releaseId, number } = card;
  switch (card.action) {
    case "approve_release":
      return actions?.approveRelease && releaseId ? (slug) => actions.approveRelease!(slug, releaseId) : undefined;
    case "delete_mission":
      return actions?.deleteMission && number ? (slug) => actions.deleteMission!(slug, number) : undefined;
    case "delete_exploration":
      return actions?.deleteExploration && number ? (slug) => actions.deleteExploration!(slug, number) : undefined;
    default: {
      const submit = card.action === "create_mission" ? actions?.submitRequest : actions?.startExploration;
      return submit && ((slug) => submit(slug, {}, writeProposalForm(card)));
    }
  }
}

/**
 * A write Veqi proposes (propose_create_mission, propose_create_exploration),
 * or a deletion the owner asked for (execute_delete_mission,
 * execute_delete_exploration): the server-built title, summary and confirm
 * copy, and one button calling the Server Action, on the card's project. Veqi
 * creates or deletes nothing: the click does, and the card then shows the action's result.
 */
export function WriteProposalCardView({ card }: { card: WriteProposalCard }) {
  const actions = useContext(AttentionCardActions);
  const [settled, setSettled] = useState<ActionState | null>(null);
  const handler = writeCardHandler(card, actions);
  const eyebrow = WRITE_CARD_EYEBROW[card.action];
  const deletes = card.action === "delete_mission" || card.action === "delete_exploration";
  return (
    <div data-write-card={card.action} className={CARD}>
      <p className={EYEBROW}>{eyebrow}</p>
      <p className="text-xs text-muted-foreground">{card.projectName}</p>
      <p className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{card.title}</p>
      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{card.summary}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {settled?.ok ? (
          <ActionResult state={settled} />
        ) : handler ? (
          <ActionButton
            action={async () => {
              const result = await handler(card.projectSlug);
              if (result?.ok) setSettled(result);
              return result;
            }}
            label={card.confirmLabel}
            pendingLabel={card.pendingLabel}
            variant={deletes ? "danger" : "primary"}
            size="sm"
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * New instructions Veqi proposes for itself (`veqi_propose_instructions`):
 * the proposed text, Accept, which saves it on Veqi's profile, and Dismiss,
 * which drops the card and saves nothing. A profile saved since the proposal
 * makes Accept a conflict, shown on the card.
 */
export function OwnInstructionsCardView({ card }: { card: InstructionsProposal }) {
  const actions = useContext(AttentionCardActions);
  const [settled, setSettled] = useState<ActionState | null>(null);
  const accept = actions?.acceptVeqiInstructions;
  return (
    <div data-write-card="update_own_instructions" className={CARD}>
      <p className={EYEBROW}>Proposed instructions for Veqi</p>
      <p className="text-xs text-muted-foreground">{card.instructions ? "Replaces Veqi's instructions, everywhere, from its next message." : "Clears Veqi's instructions, everywhere, from its next message."}</p>
      {card.instructions ? <p className="whitespace-pre-wrap text-sm text-foreground [overflow-wrap:anywhere]">{card.instructions}</p> : null}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {settled ? (
          <ActionResult state={settled} />
        ) : (
          <>
            {accept ? (
              <ActionButton
                action={async () => {
                  const result = await accept(card.instructions, card.basedOn);
                  if (result?.ok) setSettled(result);
                  return result;
                }}
                label="Accept"
                pendingLabel="Saving…"
                variant="primary"
                size="sm"
              />
            ) : null}
            <button type="button" onClick={() => setSettled({ ok: true, message: "Dismissed: Veqi's instructions are unchanged" })} className={buttonClass("secondary", "sm")}>
              Dismiss
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** One card: an attention item, a write to confirm, or the fields the owner may edit and the button that creates the exploration or the mission. */
export function ProposalCard({
  proposal,
  action,
  slug,
  onSettled,
}: {
  proposal: AssistantProposal;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  slug?: string;
  /** Called once an attention card's action succeeded (or was already handled): the voice view closes the card. */
  onSettled?: () => void;
}) {
  if (proposal.kind === "attention") return <AttentionProposalCard card={proposal.card} slug={slug} onSettled={onSettled} />;
  if (proposal.kind === "write") return <WriteProposalCardView card={proposal.card} />;
  if (proposal.kind === "instructions") return <OwnInstructionsCardView card={proposal.card} />;
  return <CreateProposalCard proposal={proposal} action={action} />;
}

function CreateProposalCard({ proposal, action }: { proposal: Extract<AssistantProposal, { kind: "exploration" | "mission" }>; action: (state: ActionState, form: FormData) => Promise<ActionState> }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const created = state.ok === true;
  return (
    <form action={formAction} onSubmit={onSubmit} className="my-3 flex flex-col gap-2 rounded-xl border border-l-2 border-surface-border border-l-accent bg-surface p-4">
      <input type="hidden" name="kind" value={proposal.kind} />
      <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">{proposal.kind === "exploration" ? "Proposed exploration" : "Proposed mission"}</p>
      {proposal.kind === "exploration" ? (
        <textarea name="question" aria-label="Question to explore" defaultValue={proposal.question} maxLength={PROPOSAL_LIMITS.question} rows={3} readOnly={created} className={FIELD} />
      ) : (
        <>
          <input name="title" aria-label="Mission title" defaultValue={proposal.title} maxLength={PROPOSAL_LIMITS.title} readOnly={created} className={FIELD} />
          <textarea name="request" aria-label="Mission request" defaultValue={proposal.request} rows={4} readOnly={created} className={FIELD} />
        </>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending || created} className={cx(buttonClass("primary", "sm"), "w-full sm:w-auto pointer-coarse:min-h-11")}>
          {pending ? "Creating…" : created ? "Created" : proposal.kind === "exploration" ? "Open this exploration" : "Create this mission"}
        </button>
        <ActionResult state={state} />
      </div>
    </form>
  );
}

/** What a mockup card names its version: "Accueil v2". */
export function mockupVersionLabel(mockup: Pick<AssistantMockup, "screen" | "version">): string {
  return `${mockup.screen} v${mockup.version}`;
}

/**
 * The versions of each mockup's screen drawn in the thread up to it, oldest
 * first, by mockup id: the card of v3 offers v1, v2 and v3.
 */
export function mockupHistory(messages: readonly ChatMessage[]): Map<string, AssistantMockup[]> {
  const byScreen = new Map<string, AssistantMockup[]>();
  const history = new Map<string, AssistantMockup[]>();
  for (const mockup of messages.flatMap((message) => message.mockups ?? [])) {
    const key = mockupScreenKey(mockup.screen);
    const versions = [...(byScreen.get(key) ?? []), mockup];
    byScreen.set(key, versions);
    history.set(mockup.id, versions);
  }
  return history;
}

/**
 * A screen Veqi drew: the version in a sandboxed frame (no permission at all,
 * served under the mockup CSP), "Ouvrir en grand" to open it on its own tab,
 * and, once the screen has several versions, a switch back to an earlier one.
 */
export function MockupCard({ mockup, versions = [mockup] }: { mockup: AssistantMockup; versions?: readonly AssistantMockup[] }) {
  const [shownId, setShownId] = useState(mockup.id);
  const shown = versions.find((version) => version.id === shownId) ?? mockup;
  const label = mockupVersionLabel(shown);
  return (
    <div data-mockup-card={shown.id} className="my-3 rounded-xl border border-surface-border bg-surface p-3">
      <MockupFrame
        className=""
        src={mockupVersionHref(shown.id)}
        title={label}
        width={shown.width}
        height={shown.height}
        openLabel="Ouvrir en grand"
        label={<span className="text-xs font-semibold text-foreground">{label}</span>}
      />
      {versions.length > 1 ? (
        <div role="group" aria-label={`Versions de ${mockup.screen}`} className="mt-2 flex flex-wrap gap-1">
          {versions.map((version) => (
            <button
              key={version.id}
              type="button"
              aria-pressed={version.id === shown.id}
              onClick={() => setShownId(version.id)}
              className={cx(
                "rounded-md px-2 py-0.5 text-[11px] font-semibold tabular-nums pointer-coarse:min-h-11 pointer-coarse:min-w-11",
                version.id === shown.id ? "bg-accent-soft text-accent-strong" : "text-muted-foreground hover:bg-surface-alt",
              )}
            >
              {`v${version.version}`}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** While draw_mockup runs: "Veqi dessine…" over the place the mockup will take. */
export function DrawingIndicator({ screen, active }: { screen: string; active: boolean }) {
  return (
    <div data-mockup-pending="" className="my-3 rounded-xl border border-surface-border bg-surface p-3">
      <p role={active ? "status" : undefined} className="flex items-center gap-2 text-xs text-muted-foreground">
        <WorkingDot />
        Veqi dessine…
        {screen ? <span className="font-semibold text-foreground">{screen}</span> : null}
      </p>
      <div aria-hidden="true" className="mt-2 h-40 animate-pulse rounded-lg border border-surface-border bg-surface-alt" />
    </div>
  );
}

/** An owner message is a right-aligned accent bubble; an Assistant reply is full width under an author line, with no bubble. */
function Message({
  message,
  confirm,
  active,
  slug,
  history,
}: {
  message: ChatMessage;
  confirm: (state: ActionState, form: FormData) => Promise<ActionState>;
  active: boolean;
  slug?: string;
  history?: Map<string, AssistantMockup[]>;
}) {
  if (message.role === "user") {
    return (
      <li data-message-role="user" className="flex justify-end">
        <p className="min-w-0 max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-accent-soft px-3.5 py-2.5 text-[13px] leading-6 text-foreground [overflow-wrap:anywhere]">
          <span className="sr-only">You: </span>
          {message.content}
        </p>
      </li>
    );
  }
  // Waiting for the first words: one status line, no author row.
  const drawing = message.status === "streaming" ? (message.drawing ?? []) : [];
  if (message.status === "streaming" && !message.content && message.proposals.length === 0 && !message.mockups?.length && drawing.length === 0) {
    return (
      <li data-message-role="assistant" aria-busy="true" className="min-w-0 text-[13px] leading-6 text-foreground">
        <p role={active ? "status" : undefined} className="flex items-center gap-2 text-xs text-muted-foreground">
          <WorkingDot />
          Thinking…
        </p>
      </li>
    );
  }
  return (
    <li data-message-role="assistant" aria-busy={message.status === "streaming" ? "true" : undefined} className="flex min-w-0 gap-3 text-[13px] leading-6 text-foreground">
      <VeqiBadge size={28} />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold leading-5 text-muted-foreground">Veqi</p>
        {message.content ? <RichAnswerText text={message.content} references={slug ? { slug } : undefined} /> : null}
        {message.proposals.map((proposal, index) => (
          <ProposalCard key={index} proposal={proposal} action={confirm} slug={slug} />
        ))}
        {message.mockups?.map((mockup) => (
          <MockupCard key={mockup.id} mockup={mockup} versions={history?.get(mockup.id)} />
        ))}
        {drawing.map((screen, index) => (
          <DrawingIndicator key={index} screen={screen} active={active} />
        ))}
        {message.status === "failed" ? (
          <p role="alert" className="mt-2 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
            {message.content ? "The answer stopped before the end. " : "No answer. "}
            {message.error}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** The first line of Veqi's opening message: how many attention items wait for the owner. */
export function attentionSummary(count: number): string {
  return count === 1 ? "You have 1 thing waiting on you" : `You have ${count} things waiting on you`;
}

/**
 * Veqi's opening message: the project's attention items as of the
 * conversation's opening, one card per item, built from attentionItems() with
 * no model call. Shown first in the thread but never one of its messages, so
 * it is neither stored nor sent to the model.
 */
export function ProactiveAttentionMessage({ cards, slug }: { cards: readonly AttentionCard[]; slug?: string }) {
  return (
    <li data-message-role="assistant" data-proactive-message="" className="flex min-w-0 gap-3 text-[13px] leading-6 text-foreground">
      <VeqiBadge size={28} />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold leading-5 text-muted-foreground">Veqi</p>
        <p>{attentionSummary(cards.length)}</p>
        {cards.map((card) => (
          <AttentionProposalCard key={card.key} card={card} slug={slug} />
        ))}
      </div>
    </li>
  );
}

/** The questions an empty conversation offers to start with: the same in the dock panel and the mobile sheet. */
export const STARTER_QUESTIONS: readonly { question: string; hint: string }[] = [
  { question: "What is the status of this project?", hint: "Where its missions stand and what changed lately." },
  { question: "What needs my attention?", hint: "Decisions, blockers and merges that need you." },
  { question: "What should I do next?", hint: "Recommended next steps from the current progress." },
];

/**
 * The starter questions of an empty conversation: one row each, and a click
 * sends its question as the first message, through the composer's own send.
 */
export function StarterQuestions({ onPick }: { onPick: (question: string) => void }) {
  return (
    <div data-starter-questions="" className="w-full text-left">
      <p id="assistant-starters-label" className={EYEBROW}>
        Start with
      </p>
      <ul aria-labelledby="assistant-starters-label" className="mt-2 flex flex-col gap-0.5 rounded-xl border border-surface-border bg-surface p-1">
        {STARTER_QUESTIONS.map(({ question, hint }) => (
          <li key={question}>
            <button
              type="button"
              onClick={() => onPick(question)}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">{question}</span>
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </span>
              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0 text-muted-foreground">
                <path d="M6 3.5L10.5 8 6 12.5" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface AssistantThreadProps {
  messages: ChatMessage[];
  /** The server action that confirms a card, bound to the conversation's project. */
  confirm: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** Only the active thread announces new messages; an inactive one is a plain log. */
  active?: boolean;
  /** The conversation's project: "Mission #N" and "Exploration #N" in replies link to its pages. */
  slug?: string;
  /** The agent holding the seat, named in the help sentence of an empty conversation. */
  agent?: string;
  /**
   * The Server Actions of its attention cards,
   * provided to every card of the thread; null leaves only the link to the
   * page, and leaving it out keeps those of an enclosing provider.
   */
  attentionActions?: AttentionActionHandlers | null;
  /** The project's attention items, for Veqi's opening message above the messages; none (or empty), no such message. */
  attention?: readonly AttentionCard[];
  /** Sends a starter question as the first message; given, an empty conversation lists `STARTER_QUESTIONS`. */
  onStart?: (question: string) => void;
}

/** The thread alone: empty, thinking, streaming, failed or partly failed. */
export function AssistantThread({
  messages,
  confirm,
  active = true,
  slug,
  agent,
  attentionActions,
  attention,
  onStart,
}: AssistantThreadProps) {
  const opening = attention && attention.length > 0 ? attention : null;
  // Veqi's opening message is not a message: the starters stay until the first real one.
  const starters = onStart && messages.length === 0 ? <StarterQuestions onPick={onStart} /> : null;
  if (messages.length === 0 && !opening) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
        <RoleAvatar role="assistant" size={40} className="h-10 w-10 rounded-full" />
        <p className="mt-1 text-sm font-semibold text-foreground">Ask Veqi anything about this project</p>
        <p className="max-w-xs text-xs text-muted-foreground">{agent ?? "Veqi"} answers from this project’s state. Nothing is created until you confirm a card.</p>
        {starters ? <div className="mt-4 w-full max-w-sm">{starters}</div> : null}
      </div>
    );
  }
  const history = mockupHistory(messages);
  const log = (
    <>
      {/* aria-busy while a reply streams, so the full reply is announced once at the end. */}
      <ol role="log" aria-label="Conversation" aria-live={active ? "polite" : "off"} aria-busy={messages.some((message) => message.status === "streaming")} className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5 sm:px-5">
        {opening ? <ProactiveAttentionMessage cards={opening} slug={slug} /> : null}
        {messages.map((message) => (
          <Message key={message.id} message={message} confirm={confirm} active={active} slug={slug} history={history} />
        ))}
      </ol>
      {starters ? <div className="mx-auto w-full max-w-3xl px-4 pb-5 sm:px-5">{starters}</div> : null}
    </>
  );
  return attentionActions === undefined ? log : <AttentionCardActionsProvider value={attentionActions}>{log}</AttentionCardActionsProvider>;
}

/** The chat page body when no agent holds the Assistant seat. */
export function UnseatedNotice({ reason }: { reason?: string }) {
  return (
    <div role="status" className="rounded-2xl border border-warning-soft bg-warning-soft p-5 text-sm text-warning-strong">
      <p className="font-semibold">Veqi’s seat is not filled.</p>
      {reason ? <p className="mt-1">{reason}</p> : null}
      <p className="mt-2">
        <Link href="/agents/assistant" className="font-semibold underline underline-offset-2">
          Seat an agent on Veqi →
        </Link>
      </p>
    </div>
  );
}

/** What Enter does in the composer: send, insert a newline, or nothing (the browser's own handling). */
export type ComposerKeyAction = "send" | "newline" | "none";

interface ComposerKey {
  key: string;
  keyCode?: number;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  isComposing: boolean;
}

/**
 * Enter sends; Shift+Enter and Cmd/Ctrl+Enter insert a newline. A confirming
 * Enter in an IME composition is left alone, and on a coarse pointer Enter is
 * a newline (the Send button sends).
 */
export function composerKeyAction(event: ComposerKey, coarsePointer: boolean): ComposerKeyAction {
  if (event.key !== "Enter") return "none";
  if (event.isComposing || event.keyCode === 229) return "none";
  if (event.shiftKey || event.metaKey || event.ctrlKey) return "newline";
  return coarsePointer ? "none" : "send";
}

/** The value with a newline replacing the selection, and the caret just after it. */
export function insertNewline(value: string, start: number, end: number): { value: string; caret: number } {
  return { value: `${value.slice(0, start)}\n${value.slice(end)}`, caret: start + 1 };
}

/** The newline edit built from the textarea's current value and selection. */
export function newlineFromField(field: { value: string; selectionStart: number; selectionEnd: number }) {
  return insertNewline(field.value, field.selectionStart, field.selectionEnd);
}

/** True on a touch screen, where there is no Shift to hold and Enter must stay a newline. */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarse, () => window.matchMedia?.(COARSE)?.matches ?? false, () => false);
}

const COARSE = "(pointer: coarse)";

function subscribeCoarse(notify: () => void): () => void {
  const query = window.matchMedia?.(COARSE);
  query?.addEventListener?.("change", notify);
  return () => query?.removeEventListener?.("change", notify);
}

function scrollToBottom(element: HTMLElement): void {
  element.scrollTop = element.scrollHeight;
}

function setFollowing(flag: { current: boolean }, value: boolean): void {
  flag.current = value;
}

/**
 * The thread part of a conversation, placed in the dock's scrolling element:
 * it follows the stream near the bottom and offers Jump to latest. Sending a
 * question (a new owner message) always goes back to the bottom.
 */
export function AssistantThreadPane(props: AssistantThreadProps) {
  const { messages } = props;
  const thread = useRef<HTMLDivElement>(null);
  /** The dock's scrolling element holding this conversation, once mounted. */
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  /** Whether the thread follows the stream: true within FOLLOW_THRESHOLD_PX of the bottom. */
  const following = useRef(true);
  const seen = useRef(0);

  useEffect(() => {
    setScroller(thread.current?.closest<HTMLElement>("[data-assistant-scroll]") ?? null);
  }, []);

  useEffect(() => {
    if (messages.slice(seen.current).some((message) => message.role === "user")) setFollowing(following, true);
    seen.current = messages.length;
    if (!following.current) return;
    if (scroller) scrollToBottom(scroller);
    else thread.current?.scrollIntoView?.({ block: "end" });
  }, [messages, scroller]);

  return (
    <>
      <div ref={thread} className="flex min-w-0 flex-1 flex-col">
        <AssistantThread {...props} />
      </div>
      {scroller ? (
        <JumpToLatest
          hasMessages={messages.length > 0}
          scrollRoot={scroller}
          threshold={FOLLOW_THRESHOLD_PX}
          onNearChange={(near) => setFollowing(following, near)}
          onJump={() => setFollowing(following, true)}
        />
      ) : null}
    </>
  );
}

/**
 * The Veqi dock's footer: audio only. The voice button starts the spoken
 * conversation; there is no text field, so a message goes only through it.
 */
export function AssistantVoiceBar({
  busy,
  notice,
  onSend,
  conversation,
  confirm,
  slug,
  attentionActions,
  leading,
}: {
  /** A control placed before the voice button (the dock's project selector). */
  leading?: ReactNode;
  busy: boolean;
  notice?: string;
  onSend: VoiceSend;
  conversation: readonly ChatMessage[];
  confirm?: (state: ActionState, form: FormData) => Promise<ActionState>;
  slug?: string;
  attentionActions?: AttentionActionHandlers | null;
}) {
  return (
    <div className="flex flex-col gap-2">
      {notice ? (
        <p role="alert" className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
          {notice}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
        <AttentionCardActionsProvider value={attentionActions ?? null}>
          <VeqiVoiceButton messages={conversation} busy={busy} onSend={onSend} confirm={confirm} slug={slug} />
        </AttentionCardActionsProvider>
      </div>
    </div>
  );
}

/**
 * The composer part of a conversation, placed by the dock in a footer outside
 * the scrolling thread. The owner of the messages decides what happens on send.
 */
export function AssistantComposer({
  busy,
  notice,
  onSend,
  maxChars = ASSISTANT_MAX_MESSAGE_CHARS,
  conversation,
  confirm,
  slug,
  attentionActions,
  leading,
}: {
  /** A control placed before the field (the dock's project selector). */
  leading?: ReactNode;
  busy: boolean;
  notice?: string;
  /** A typed message comes with no options; a question asked out loud brings its effort. */
  onSend: VoiceSend;
  /** The longest message the server takes: a project conversation's by default, an idea session raises it. */
  maxChars?: number;
  /** The thread, when the owner can also talk with Veqi out loud over it. */
  conversation?: readonly ChatMessage[];
  /** The thread's card confirm, project and attention Server Actions, for the cards the call view shows (as on `AssistantThread`). */
  confirm?: (state: ActionState, form: FormData) => Promise<ActionState>;
  slug?: string;
  attentionActions?: AttentionActionHandlers | null;
}) {
  const [draft, setDraftValue] = useState("");
  const [tooLong, setTooLong] = useState(false);
  const setDraft = (value: string) => {
    setTooLong(false);
    setDraftValue(value);
  };
  const field = useRef<HTMLTextAreaElement>(null);
  /** Where the caret goes once the draft with the inserted newline has rendered. */
  const caret = useRef<number | null>(null);
  const coarse = useCoarsePointer();
  const voice = useVoiceInput({ label: "Dictate your message" });

  // Grows from one line up to the field's max-h (6 lines), then scrolls.
  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`;
  }, [draft]);

  useEffect(() => {
    const at = caret.current;
    if (at === null) return;
    caret.current = null;
    field.current?.setSelectionRange(at, at);
  }, [draft]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    // Too long for the server: say so and keep the text to be shortened.
    if (text.length > maxChars) {
      setTooLong(true);
      return;
    }
    setDraft("");
    onSend(text);
  }

  return (
    <div className="flex flex-col gap-2">
      {notice || tooLong ? (
        <p role="alert" className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
          {tooLong ? messageTooLong(maxChars) : notice}
        </p>
      ) : null}
      <form onSubmit={submit} className="flex flex-col gap-2">
        {/* The microphone sits outside the field, left of Send. */}
        <div className="flex items-end gap-2">
          {leading ? <span className="flex shrink-0 items-center pb-0.5">{leading}</span> : null}
          <VoiceTextarea
            voice={voice}
            wrapperClassName="min-w-0 flex-1"
            value={draft}
            onValueChange={setDraft}
            aria-label="Message Veqi"
            rows={1}
            ref={field}
            aria-describedby="assistant-composer-hint"
            aria-keyshortcuts={coarse ? undefined : "Enter Shift+Enter Control+Enter Meta+Enter"}
            onKeyDown={(event) => {
              const action = composerKeyAction(
                { key: event.key, keyCode: event.nativeEvent.keyCode, shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey, isComposing: event.nativeEvent.isComposing },
                coarse,
              );
              if (action === "none") return;
              event.preventDefault();
              if (action === "send") {
                submit();
                return;
              }
              const target = event.currentTarget;
              // The textarea's own value, not `draft`: during dictation it can
              // hold text the parent has not received yet.
              const next = newlineFromField(target);
              caret.current = next.caret;
              // Enter the edit as an input event so it reaches VoiceTextarea's
              // onChange, which reconciles an active dictation (applyUserEdit)
              // before calling onValueChange.
              const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
              if (!setValue) {
                setDraft(next.value);
                return;
              }
              setValue.call(target, next.value);
              target.dispatchEvent(new Event("input", { bubbles: true }));
            }}
            // `.field` paints `--input-background`, resolved at :root: the text
            // takes the foreground resolved there too, not the ink dock's light one.
            className="max-h-[calc(6lh+1rem)] w-full resize-none overflow-y-auto rounded-xl border border-surface-border-strong bg-surface-elevated px-3.5 py-2.5 shadow-sm transition-colors text-base text-(color:--input-foreground) focus:border-accent focus:outline-none sm:text-sm field"
          />
          <span className="flex shrink-0 items-center gap-1 pb-0.5">
            {conversation ? (
              <AttentionCardActionsProvider value={attentionActions ?? null}>
                <VeqiVoiceButton messages={conversation} busy={busy} onSend={onSend} confirm={confirm} slug={slug} />
              </AttentionCardActionsProvider>
            ) : null}
            <DictationButton dictation={voice} />
            <button
              type="submit"
              aria-label={busy ? "Answering…" : "Send"}
              disabled={busy || !draft.trim()}
              className={cx(
                "inline-flex h-9 w-9 items-center justify-center rounded-full btn-primary transition-colors bg-accent text-white hover:bg-accent-emphasis disabled:bg-disabled-fill pointer-coarse:min-h-11 pointer-coarse:min-w-11",
                coarse && "min-h-11 min-w-11",
              )}
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                <path d="M10 16V4M5 9l5-5 5 5" />
              </svg>
            </button>
          </span>
        </div>
        <p id="assistant-composer-hint" className="text-xs text-muted-foreground">
          {coarse ? "Tap Send to send; Enter adds a new line." : "Enter to send · Shift+Enter or Ctrl/Cmd+Enter for a new line"}
        </p>
      </form>
    </div>
  );
}
