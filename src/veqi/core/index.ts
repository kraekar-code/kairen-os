import { AccountService } from "./accounts";
import { ConnectorRegistry, type VeqiConnector } from "./connectors";
import { ConversationService } from "./conversations";
import { VeqiEngine, type ModelSelector } from "./engine";
import { MemoryService } from "./memory";
import type { VeqiStore } from "./store";
import type { VeqiUsageRecorder } from "./types";

/**
 * Veqi Core, assembled. A host (Kairen today, Veqi's own service later)
 * supplies the store, the connectors it serves, how a model is chosen and
 * where existing users' profiles are imported from; everything else is Veqi's.
 */
export interface VeqiCore {
  store: VeqiStore;
  accounts: AccountService;
  memory: MemoryService;
  conversations: ConversationService;
  connectors: ConnectorRegistry;
  engine: VeqiEngine;
}

export function createVeqiCore(options: {
  store: VeqiStore;
  connectors: readonly VeqiConnector[];
  models: ModelSelector;
  usage?: VeqiUsageRecorder;
  connectorForProvider?: Readonly<Record<string, string>>;
  now?: () => string;
  newId?: () => string;
  clock?: () => number;
}): VeqiCore {
  const { store, now, newId } = options;
  const accounts = new AccountService({ store, connectorForProvider: options.connectorForProvider, now, newId });
  const memory = new MemoryService(store, now, newId);
  const conversations = new ConversationService(store, now, newId);
  const connectors = new ConnectorRegistry(options.connectors);
  const engine = new VeqiEngine({ accounts, conversations, memory, connectors, models: options.models, ...(options.usage ? { usage: options.usage } : {}), clock: options.clock });
  return { store, accounts, memory, conversations, connectors, engine };
}
