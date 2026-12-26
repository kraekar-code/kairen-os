import { normalizeMockup, type MockupDraft } from "../domain/mockups";
import type { AgentCallContext, MockupInput } from "./contracts";
import type { Resolution } from "./runtime";

/**
 * Product Design's drawing, shared by the Explorer and the Assistant's
 * `draw_mockup` tool: the seat's `drawMockup` on a resolved Product Design
 * agent, its result bounded by `normalizeMockup`. A seat that cannot draw
 * (not seated, unavailable, or an agent without `drawMockup`) is an
 * `unavailable` result, never an exception and never an empty page.
 */

/** What a drawing gives: the bounded mockup, or why no agent could draw it. */
export type DrawMockupResult = { status: "drawn"; mockup: MockupDraft } | { status: "unavailable"; reason: string };

/** Why the resolved seat cannot draw, or undefined when it can. */
export function drawingUnavailableReason(designer: Resolution): string | undefined {
  if (!designer.ok) return `Product Design cannot draw: ${designer.reason}`;
  if (typeof designer.provider.drawMockup !== "function") return `Product Design cannot draw: ${designer.agent.label} does not draw mockups`;
  return undefined;
}

/**
 * Draws with the Product Design seat. Rejects when the agent fails or
 * returns an empty page, so the caller reports the failure as it does any
 * other agent error.
 */
export async function drawWithProductDesign(
  designer: Resolution,
  context: Omit<AgentCallContext, "assignment" | "model">,
  input: MockupInput,
): Promise<DrawMockupResult> {
  if (!designer.ok || typeof designer.provider.drawMockup !== "function") return { status: "unavailable", reason: drawingUnavailableReason(designer)! };
  const mockup = normalizeMockup(await designer.provider.drawMockup({ ...context, assignment: designer.assignment, model: designer.model }, input));
  if (!mockup) throw new Error("The mockup came back empty");
  return { status: "drawn", mockup };
}
