import type { HqRole, RoomId } from "./config";

/**
 * What the pointer is over in the scene, and where: a tiny store outside
 * React state, so the tooltip follows the pointer without re-rendering the
 * scene on every move.
 */
export type HoverTarget = ({ kind: "room"; id: RoomId } | { kind: "agent"; id: HqRole }) & { x: number; y: number };

export interface HoverStore {
  get(): HoverTarget | null;
  set(target: HoverTarget | null): void;
  subscribe(listener: () => void): () => void;
}

export function createHoverStore(): HoverStore {
  let value: HoverTarget | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(target) {
      if (value === target || (value && target && value.kind === target.kind && value.id === target.id && value.x === target.x && value.y === target.y)) return;
      value = target;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
