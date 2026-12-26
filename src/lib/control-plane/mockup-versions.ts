import type { MockupScreen } from "./domain/types";
import { NotFoundError, ValidationError } from "./service";
import type { ControlStore } from "./store/store";

/**
 * The screens Veqi drew in a conversation (`draw_mockup`), each with all its
 * versions (`Accueil v1`, `v2`…), and « Retenir cet écran »: the owner keeps
 * at most one version per screen. Only the owner reads or retains their
 * versions; another owner's version reads as missing (`NotFoundError`).
 */

/** The conversation's screens, each with all its versions oldest first. */
export function conversationMockups(store: Pick<ControlStore, "listMockupScreens">, ownerId: string, conversationId: string): Promise<MockupScreen[]> {
  return store.listMockupScreens(ownerId, conversationId);
}

/** The screen revision a form sends back: a non-negative integer. */
export function parseScreenRevision(raw: unknown): number {
  const value = typeof raw === "number" ? raw : Number(String(raw ?? "").trim() || Number.NaN);
  if (!Number.isInteger(value) || value < 0) throw new ValidationError("The screen's revision is missing: reload the page", "revision");
  return value;
}

/**
 * Retains the version, releasing the screen's previously retained one, or
 * releases it. `expectedRevision` is the screen's revision the owner saw: a
 * change made since is a `RevisionConflictError`, nothing written.
 */
export async function setMockupVersionRetained(
  store: Pick<ControlStore, "setMockupRetained">,
  ownerId: string,
  versionId: string,
  retained: boolean,
  expectedRevision: number,
): Promise<MockupScreen> {
  const screen = await store.setMockupRetained(ownerId, versionId, retained, expectedRevision);
  if (!screen) throw new NotFoundError("Mockup version not found");
  return screen;
}
