import type { ConnectorSession, ConnectorTurn, VeqiConnector } from "./connectors";
import type { ModelSelector, VeqiModel, VeqiModelEvent, VeqiModelRequest } from "./engine";
import { createVeqiCore, type VeqiCore } from "./index";
import { MemoryVeqiStore, type VeqiStore } from "./store";

/** Test doubles for Veqi Core: a scripted model and a configurable connector. Only test files import this module. */

export type ScriptedTurn = { text?: string; calls?: Array<{ name: string; arguments?: unknown }> };

export function scriptedModel(turns: ScriptedTurn[]): VeqiModel & { requests: VeqiModelRequest[] } {
  const requests: VeqiModelRequest[] = [];
  return {
    id: "test.model",
    provider: "anthropic",
    model: "claude-test",
    label: "Test model",
    requests,
    async *stream(request): AsyncGenerator<VeqiModelEvent> {
      requests.push(structuredClone({ ...request, signal: undefined }));
      const turn = turns.shift() ?? { text: "done" };
      if (turn.text) yield { type: "text_delta", text: turn.text };
      for (const [index, call] of (turn.calls ?? []).entries()) yield { type: "tool_call", id: `call-${requests.length}-${index}`, name: call.name, arguments: call.arguments ?? {} };
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } };
      yield { type: "end_turn", stopReason: turn.calls?.length ? "tool_use" : "end_turn" };
    },
  };
}

export function fixedSelector(model: VeqiModel): ModelSelector {
  return { select: async () => ({ ok: true, model }) };
}

/** A connector whose session the test writes; it records each turn it was opened for. */
export function fakeConnector(id: string, session: (turn: ConnectorTurn) => ConnectorSession | undefined, extra: Partial<VeqiConnector> = {}): VeqiConnector & { turns: ConnectorTurn[] } {
  const turns: ConnectorTurn[] = [];
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    description: `The ${id} app`,
    turns,
    async open(turn) {
      turns.push(turn);
      return session(turn);
    },
    ...extra,
  };
}

let counter = 0;

export function testCore(options: { connectors?: VeqiConnector[]; model?: VeqiModel; store?: VeqiStore; selector?: ModelSelector } & Partial<Parameters<typeof createVeqiCore>[0]> = {}): VeqiCore {
  return createVeqiCore({
    store: options.store ?? new MemoryVeqiStore(),
    connectors: options.connectors ?? [],
    models: options.selector ?? fixedSelector(options.model ?? scriptedModel([])),
    connectorForProvider: options.connectorForProvider,
    ...(options.usage ? { usage: options.usage } : {}),
    now: options.now ?? (() => new Date(Date.UTC(2026, 9, 21, 10, 0, counter++ % 60)).toISOString()),
    newId: options.newId ?? (() => `id-${++counter}`),
  });
}

export async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const event of events) all.push(event);
  return all;
}
