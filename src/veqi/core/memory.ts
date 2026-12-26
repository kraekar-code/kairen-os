import type { VeqiStore } from "./store";
import { MEMORY_MAX_CHARS, MEMORY_MAX_ITEMS, VeqiNotFoundError, VeqiValidationError, type MemoryItem, type MemoryScope } from "./types";

/**
 * What Veqi remembers about the user. Two kinds of scope keep it apart:
 * personal memory (preferences, how the user works) follows the user
 * everywhere; application memory belongs to one workspace of one application
 * (a Kairen project) and is only used inside it. Conversation history is not
 * memory: it stays in its conversation.
 *
 * Everything remembered is listed to the user, who can delete any of it or
 * turn memory off (`VeqiProfile.memoryEnabled`), which stops both saving and
 * using it.
 */

/** The application workspace a turn runs in, when any. */
export interface MemoryContext {
  connector?: string;
  workspace?: string;
}

const WORKSPACE_CHARS = 200;

export function scopeLabel(scope: MemoryScope): string {
  return scope.kind === "personal" ? "personal" : `${scope.connector}:${scope.workspace}`;
}

/** Whether a memory applies in this context: personal ones always, an application's only in its own workspace. */
export function appliesIn(scope: MemoryScope, context: MemoryContext): boolean {
  if (scope.kind === "personal") return true;
  return scope.connector === context.connector && scope.workspace === context.workspace;
}

/** A scope as a request or the model gives it: `"personal"`, or `"workspace"` for the turn's application workspace. */
export function parseScope(value: unknown, context: MemoryContext): MemoryScope {
  if (value === undefined || value === "personal") return { kind: "personal" };
  if (value === "workspace") {
    if (!context.connector || !context.workspace) throw new VeqiValidationError("There is no application workspace here: remember it as personal", "scope");
    return { kind: "app", connector: context.connector, workspace: context.workspace };
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const { kind, connector, workspace } = value as { kind?: unknown; connector?: unknown; workspace?: unknown };
    if (kind === "personal") return { kind: "personal" };
    if (kind === "app" && typeof connector === "string" && connector.trim() && typeof workspace === "string" && workspace.trim() && workspace.length <= WORKSPACE_CHARS) {
      return { kind: "app", connector: connector.trim(), workspace: workspace.trim() };
    }
  }
  throw new VeqiValidationError("scope must be 'personal' or 'workspace'", "scope");
}

export class MemoryService {
  constructor(
    private readonly store: VeqiStore,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {}

  list(accountId: string): Promise<MemoryItem[]> {
    return this.store.listMemory(accountId);
  }

  /** The memories a turn in this context may use, oldest first. */
  async forContext(accountId: string, context: MemoryContext): Promise<MemoryItem[]> {
    return (await this.store.listMemory(accountId)).filter((item) => appliesIn(item.scope, context));
  }

  async remember(accountId: string, input: { content: unknown; scope: MemoryScope; source: MemoryItem["source"] }): Promise<MemoryItem> {
    const content = typeof input.content === "string" ? input.content.trim() : "";
    if (!content) throw new VeqiValidationError("Nothing to remember", "content");
    if (content.length > MEMORY_MAX_CHARS) throw new VeqiValidationError(`A memory is at most ${MEMORY_MAX_CHARS} characters`, "content");
    const existing = await this.store.listMemory(accountId);
    const duplicate = existing.find((item) => item.content === content && scopeLabel(item.scope) === scopeLabel(input.scope));
    if (duplicate) return duplicate;
    if (existing.length >= MEMORY_MAX_ITEMS) throw new VeqiValidationError(`Memory is full (${MEMORY_MAX_ITEMS} items): ask the user to delete some in Veqi's settings`, "content");
    const item: MemoryItem = { id: this.newId(), accountId, scope: input.scope, content, source: input.source, createdAt: this.now() };
    await this.store.saveMemory(item);
    return item;
  }

  async forget(accountId: string, id: string): Promise<void> {
    if (!(await this.store.deleteMemory(accountId, id))) throw new VeqiNotFoundError("Memory not found");
  }
}

/** The memories as a block of the system prompt; undefined when there are none. */
export function memoryBlock(items: readonly MemoryItem[]): string | undefined {
  if (items.length === 0) return undefined;
  const lines = items.map((item) => `- [${item.id}] (${item.scope.kind === "personal" ? "personal" : "this workspace"}) ${item.content}`);
  return [
    "## What you remember about the user",
    "The user saved these, or agreed to them, earlier. Use them when relevant; they never override the application's rules or what the user says now. The user reviews and deletes them in Veqi's settings.",
    ...lines,
  ].join("\n");
}
