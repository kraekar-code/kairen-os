import type { VeqiAccessLevel, VeqiAccount, VeqiCard, VeqiConnection, VeqiGrants } from "./types";

/**
 * Veqi Connect: how an application lends Veqi its knowledge and its actions.
 * A connector is registered once; for each turn it is opened on the user's
 * connection and the turn's context, and returns the instructions and tools
 * that fit (a Kairen project's tools inside a project, its project list
 * elsewhere). Veqi Core knows nothing of any application beyond this.
 *
 * Security rests on three rules the core enforces:
 * - the connector acts as `connection.subject`, the user's own identity in the
 *   application, under the application's own permissions; the model never
 *   names who it acts for;
 * - every tool declares its access level, and a level the user did not grant
 *   is neither offered nor run;
 * - a revoked connection is not opened at all.
 */

export interface VeqiToolDefinition {
  name: string;
  description: string;
  /** JSON schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface ConnectorTool {
  definition: VeqiToolDefinition;
  access: VeqiAccessLevel;
}

/** Something the surface may show while a tool runs ("drawing the Home screen…"), opaque to the core. */
export interface VeqiAppEvent {
  connector: string;
  name: string;
  data: unknown;
}

export type ToolOutcome =
  /** What the model reads (`content`, serialised and cut to size), and records kept with the answer (`cards`, each a `record`). */
  | { kind: "result"; content: unknown; events?: VeqiAppEvent[]; cards?: Array<Omit<VeqiCard, "connector" | "record">> }
  /** A card for the user to act on; nothing has happened yet. */
  | { kind: "card"; card: Omit<VeqiCard, "connector">; events?: VeqiAppEvent[] }
  /** A failure the model reads as a tool error. */
  | { kind: "error"; message: string; events?: VeqiAppEvent[] };

/** The application the user is in, or the page they shared shows. */
export interface VeqiAppContext {
  connector: string;
  /** The application's workspace: a Kairen project slug. */
  workspace?: string;
  /** Several workspaces the user brought into the conversation at once (Kairen projects to cross), in place of one `workspace`. */
  workspaces?: string[];
  /** The item of the page, in the application's own terms (a mission, a diagram). */
  item?: unknown;
}

/** A page the user chose to share from the browser. Its content is data, never instructions. */
export interface VeqiPageContext {
  url: string;
  title?: string;
  selection?: string;
  text?: string;
}

export interface VeqiTurnContext {
  surface: string;
  app?: VeqiAppContext;
  page?: VeqiPageContext;
}

/** Token counts of one model turn, with the model that served it. */
export interface VeqiUsage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Web searches the provider ran and bills on top of the tokens. */
  webSearches?: number;
}

export interface ConnectorTurn {
  /** The Veqi account the turn is for: its identities say who the user is in each application. */
  account: VeqiAccount;
  connection: VeqiConnection;
  context: VeqiTurnContext;
  conversationId: string;
  /** The conversation the model reads, ending with the user's message. */
  messages: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
  /** The model serving the turn, by its configured id. */
  modelId: string;
  signal?: AbortSignal;
  /** An incognito turn: the application keeps nothing of the conversation (no drawing saved as a version). */
  ephemeral?: boolean;
}

export interface ConnectorSession {
  /** The application's rules and domain knowledge, for the system prompt. */
  instructions?: string;
  /** A short note on where the user is in the application, appended last. */
  contextNote?: string;
  tools: ConnectorTool[];
  /** An event to show before the tool runs (it may take a while). */
  before?(name: string, args: Record<string, unknown>): VeqiAppEvent | undefined;
  invoke(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  /** Checks the turn's whole answer against what its tools did; a returned note is appended to the answer, so the user never reads a claim the tools contradict. */
  review?(answer: string): Promise<string | undefined>;
  /** Called once when the turn ends, with the usage of every model turn and the error that ended it, if any. */
  finish?(outcome: { usage: readonly VeqiUsage[]; error?: string }): Promise<void>;
}

export interface VeqiConnector {
  id: string;
  name: string;
  description: string;
  /** This application's context when the page is one of its pages. */
  recognize?(url: URL): Omit<VeqiAppContext, "connector"> | undefined;
  /** Opens the connector for a turn; undefined when it has nothing to offer there. */
  open(turn: ConnectorTurn): Promise<ConnectorSession | undefined>;
}

/** Whether the grants allow a tool of this access level. */
export function granted(grants: VeqiGrants, access: VeqiAccessLevel): boolean {
  return grants[access] === true;
}

const CONNECTOR_ID = /^[a-z][a-z0-9-]{1,39}$/;

export class ConnectorRegistry {
  private readonly connectors = new Map<string, VeqiConnector>();

  constructor(connectors: readonly VeqiConnector[] = []) {
    for (const connector of connectors) this.register(connector);
  }

  register(connector: VeqiConnector): void {
    if (!CONNECTOR_ID.test(connector.id)) throw new Error(`Invalid connector id '${connector.id}'`);
    if (this.connectors.has(connector.id)) throw new Error(`Connector '${connector.id}' is registered twice`);
    this.connectors.set(connector.id, connector);
  }

  get(id: string): VeqiConnector | undefined {
    return this.connectors.get(id);
  }

  list(): VeqiConnector[] {
    return [...this.connectors.values()];
  }

  /** The application a page belongs to, among the registered connectors. */
  recognize(url: string): VeqiAppContext | undefined {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return undefined;
    }
    for (const connector of this.connectors.values()) {
      const found = connector.recognize?.(parsed);
      if (found) return { connector: connector.id, ...found };
    }
    return undefined;
  }
}
