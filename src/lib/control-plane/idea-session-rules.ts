import type { StreamToolDefinition } from "@/lib/council/providers";
import { FORMATTING_RULES } from "./agents/answer-format";
import { ASSISTANT_TOOL_NAMES, assistantToolDefinitions, DRAW_MOCKUP_TOOL, EXECUTE_TOOLS, isProposalTool } from "./assistant";
import {
  applyBriefUpdate,
  applyStackProposal,
  BRIEF_EMPTY_LABEL,
  BRIEF_MAX_MILESTONES,
  BRIEF_MIN_MILESTONES,
  briefPromptSection,
  EMPTY_BRIEF,
  parseProposeStack,
  parseUpdateBrief,
  PROPOSE_STACK_PARAMETERS,
  PROPOSE_STACK_TOOL,
  STACK_CATEGORIES,
  STACK_DATABASE_RULE,
  STACK_DEFAULTS,
  UPDATE_BRIEF_PARAMETERS,
  UPDATE_BRIEF_TOOL,
  type BriefSectionKey,
  type ProjectBrief,
} from "./project-brief";
import { NotFoundError } from "./service";
import type { ControlStore } from "./store/store";

/**
 * Kairen's rules and tools for Veqi in an idea session (the "New idea with
 * Veqi" conversation), served by the Kairen connector. Before the launch the
 * session has no project: Veqi plays a product partner, reads no project or
 * repository, fills the session's live brief through `update_brief` and
 * proposes its stack through `propose_stack` (`project-brief.ts`). Once the
 * project is launched from it, the session is the project's thread during the
 * build (`veqi-thread.ts`), and Veqi answers about the build with the
 * project's read tools. Who Veqi is, and its honesty rules, come from Veqi
 * Core's identity, never from here.
 */

export type IdeaSessionStore = Pick<ControlStore, "getIdeaSession" | "saveIdeaSessionBrief">;

/** Veqi's role in an idea session: a product partner, not a project's assistant. */
export const IDEA_PARTNER_PERSONA = `In this conversation you are the owner's product partner. The owner is presenting a new idea; no project exists yet, and you have no repository or project data to read. Like a co-founder in a chat:
- Restate the idea briefly in your own words, so the owner sees what you understood.
- Challenge it: name the weakest assumption, the riskiest part or what is missing (target users, problem, value, competitors, business model), honestly but kindly.
- Ask one or two questions at a time, never a long list, the most useful first.
- Keep answers short and conversational.
- Reply in the language the owner writes in.`;

export const IDEA_BRIEF_RULE = `Beside the conversation, the owner sees a live project brief. After each of the owner's messages, call '${UPDATE_BRIEF_TOOL}' once per section the message lets you fill or improve (only what the owner said or agreed to, never your own guesses), then answer. A section marked [edited by the owner] is theirs: your update is shown to them as a proposal they may apply, so never say you changed it. If '${UPDATE_BRIEF_TOOL}' returns an error, fix the arguments and call it again. Use the sections still '${BRIEF_EMPTY_LABEL}' to choose your next questions.`;

export const IDEA_STACK_RULE = `Once Vision, Target and MVP scope are filled, propose the stack with '${PROPOSE_STACK_TOOL}' (it fills the brief's Stack section) and tell the owner they can validate it with 'Validate stack' or ask for a change here. Cover these categories, one choice each, each with a one-sentence justification tied to the MVP scope:
- framework: ${STACK_DEFAULTS.framework} by default;
- hosting: ${STACK_DEFAULTS.hosting} by default;
- database: ${STACK_DEFAULTS.database} by default. ${STACK_DATABASE_RULE}
- authentication: ${STACK_DEFAULTS.authentication} by default;
- payment: only if the business model requires taking payments in the product.
Any choice that departs from these defaults must say in its justification why the default does not fit this scope. When the owner asks for a change, call '${PROPOSE_STACK_TOOL}' again with the whole updated stack: the owner then validates it again. Never validate the stack yourself.`;

/** Kairen's rules for a session not launched yet: the product-partner role, the brief and stack rules, the brief, then the answer format. */
export function ideaSessionRules(brief?: ProjectBrief): string {
  return `${IDEA_PARTNER_PERSONA}\n\n${IDEA_BRIEF_RULE}\n\n${IDEA_STACK_RULE}\n\n${briefPromptSection(brief)}\n\n${FORMATTING_RULES}`;
}

/** The project read tools a launched session offers: every tool but the cards, the drawing and the actions. */
export const LAUNCHED_SESSION_TOOL_NAMES: readonly string[] = ASSISTANT_TOOL_NAMES.filter((name) => !isProposalTool(name) && !EXECUTE_TOOLS.has(name) && name !== DRAW_MOCKUP_TOOL);

export function launchedSessionToolDefinitions(): StreamToolDefinition[] {
  return assistantToolDefinitions().filter((definition) => LAUNCHED_SESSION_TOOL_NAMES.includes(definition.name));
}

/** Veqi's role in a session whose project is launched: the project's thread during the build. */
export function launchedSessionPersona(projectName: string): string {
  return `In this conversation you are the owner's product partner. The owner launched the project ${JSON.stringify(projectName)} from this conversation and Kairen's agents are building it: this conversation is now the project's thread. You post its milestones, blockers, previews and releases here, and the owner asks you how the build is going ("where is login at?").
- To answer a question about the project, call the read tools (${LAUNCHED_SESSION_TOOL_NAMES.join(", ")}) rather than guessing or relying on the conversation: they show the project's current state.
- Never say that something is done, merged, deployed or released unless a tool shows it.
- You act on nothing: the owner answers a blocker with the buttons of its card in this thread.
- Keep answers short and conversational, in the language the owner writes in.`;
}

/** Kairen's rules for a launched session: its role, then the answer format. */
export function launchedSessionRules(projectName: string): string {
  return `${launchedSessionPersona(projectName)}\n\n${FORMATTING_RULES}`;
}

export const PROPOSE_STACK_DEFINITION: StreamToolDefinition = {
  name: PROPOSE_STACK_TOOL,
  description: `Propose (or revise) the whole stack of the brief's Stack section: one choice per category among ${STACK_CATEGORIES.join(", ")}, each with a name and a one-sentence justification tied to the scope. framework and hosting are required; database only if the scope stores data; payment only if the business model requires it. A new proposal waits for the owner's validation again.`,
  parameters: PROPOSE_STACK_PARAMETERS as unknown as StreamToolDefinition["parameters"],
};

export const UPDATE_BRIEF_DEFINITION: StreamToolDefinition = {
  name: UPDATE_BRIEF_TOOL,
  description: `Fill or update one section of the project brief. Text sections take 'content'; mvpScope, outOfScope, selectedScreens and openQuestions take 'items'; longTermPlan takes 'milestones' (${BRIEF_MIN_MILESTONES} to ${BRIEF_MAX_MILESTONES}). A section the owner edited by hand is not overwritten: the change is proposed to them.`,
  parameters: UPDATE_BRIEF_PARAMETERS as unknown as StreamToolDefinition["parameters"],
};

/** Runs one `propose_stack` call on the owner's session: validates the choices (a `BriefValidationError` goes back to the model), then replaces the Stack section, which waits for the owner's validation. */
export async function runProposeStack(store: IdeaSessionStore, ownerId: string, sessionId: string, args: unknown, at: string): Promise<{ outcome: "applied" | "unchanged"; choices: number; validated: boolean }> {
  const choices = parseProposeStack(args);
  const session = await store.getIdeaSession(ownerId, sessionId);
  if (!session) throw new NotFoundError("Idea session not found");
  const result = applyStackProposal(session.brief ?? EMPTY_BRIEF, choices, at);
  if (result.outcome !== "unchanged" && !(await store.saveIdeaSessionBrief(ownerId, sessionId, result.brief, at))) throw new NotFoundError("Idea session not found");
  return { outcome: result.outcome, choices: choices.length, validated: result.brief.stack?.validated ?? false };
}

/**
 * Runs one `update_brief` call on the owner's session: validates the
 * arguments (a `BriefValidationError` goes back to the model as the tool's
 * error, nothing changed), then writes the section, or proposes the change
 * when the owner edited the section by hand.
 */
export async function runUpdateBrief(
  store: IdeaSessionStore,
  ownerId: string,
  sessionId: string,
  args: unknown,
  at: string,
  newId: () => string,
): Promise<{ outcome: "applied" | "proposed" | "unchanged"; section: BriefSectionKey; note?: string }> {
  const update = parseUpdateBrief(args);
  const session = await store.getIdeaSession(ownerId, sessionId);
  if (!session) throw new NotFoundError("Idea session not found");
  const result = applyBriefUpdate(session.brief ?? EMPTY_BRIEF, update, at, newId);
  if (result.outcome !== "unchanged" && !(await store.saveIdeaSessionBrief(ownerId, sessionId, result.brief, at))) throw new NotFoundError("Idea session not found");
  if (result.outcome === "proposed") {
    return { outcome: "proposed", section: update.section, note: "The owner edited this section by hand: it keeps their text, and your change is shown to them in the thread as a proposal to apply. Do not say it was changed." };
  }
  return { outcome: result.outcome, section: update.section };
}
