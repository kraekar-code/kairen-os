/** Veqi's three moods: at rest, something waits for the owner, or Veqi is thinking (a reply streams, an analysis runs). */
export type VeqiMood = "idle" | "attention" | "thinking";

/** The eyes' form per mood: round dots at rest and on attention, flat bars while thinking. No mouth, on purpose. */
export const EYE_FORM: Record<VeqiMood, "dot" | "bar"> = { idle: "dot", attention: "dot", thinking: "bar" };

/** The eyes' half-size on the sphere (x, y), per mood: round at rest, wide open on attention, a thin straight bar while thinking. */
export const EYE_SHAPE: Record<VeqiMood, { x: number; y: number }> = {
  idle: { x: 0.085, y: 0.13 },
  attention: { x: 0.1, y: 0.17 },
  thinking: { x: 0.11, y: 0.022 },
};

/** How far, in radians, Veqi turns its head at most toward the pointer. */
export const MAX_TURN = 0.45;

/** Where Veqi looks, each axis in -1..1, for a pointer at (dx, dy) px from its centre: toward it, fully once 400 px away. */
export function lookToward(dx: number, dy: number): { x: number; y: number } {
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return { x: 0, y: 0 };
  const reach = Math.min(1, distance / 400);
  return { x: (dx / distance) * reach, y: (dy / distance) * reach };
}

/** The ring drawn around the orb, outside the 3D scene: none at rest, gold on attention, a spinning violet arc while thinking. */
export function ringFor(mood: VeqiMood): "none" | "attention" | "thinking" {
  return mood === "idle" ? "none" : mood;
}
