import type { JsonSchema } from "@/lib/council/providers";

/** JSON schemas, readers of a model's answer and prompt sections several roles use. */

export class AgentOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentOutputError";
  }
}

// ----- schema helpers -----------------------------------------------------------------------

export const string = { type: "string" } as const;

export const strings = { type: "array", items: { type: "string" } } as const;

export function object(properties: Record<string, JsonSchema>): JsonSchema {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new AgentOutputError("expected an object");
  return value as Record<string, unknown>;
}

export function text(source: Record<string, unknown>, key: string, max = 4000): string {
  const value = source[key];
  if (typeof value !== "string") throw new AgentOutputError(`${key}: expected a string`);
  return value.trim().slice(0, max);
}

/** A string a model may leave out: absent reads as empty rather than failing the run. */
export function optionalText(source: Record<string, unknown>, key: string, max = 4000): string {
  return typeof source[key] === "string" ? text(source, key, max) : "";
}

/** A list a model may leave out: absent reads as empty rather than failing the run. */
export function optionalList(source: Record<string, unknown>, key: string): string[] {
  return Array.isArray(source[key]) ? list(source, key) : [];
}

export function list(source: Record<string, unknown>, key: string, maxItems = 12): string[] {
  const value = source[key];
  if (!Array.isArray(value)) throw new AgentOutputError(`${key}: expected an array`);
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, maxItems);
}

export function oneOf<T extends string>(source: Record<string, unknown>, key: string, values: readonly T[], fallback: T): T {
  const value = source[key];
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : fallback;
}
