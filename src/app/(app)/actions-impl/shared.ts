import { after } from "next/server";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { errorMessage } from "@/lib/error-message";

/** What several commands share. */

export function advanceLater(projectId: string, forceSync = false): void {
  after(async () => {
    try {
      await getControlPlane().service.advance(projectId, { forceSync });
    } catch (error) {
      getControlPlane().logger.log("error", "control.advance_failed", { projectId, message: errorMessage(error) });
    }
  });
}

/** The Explorer answers after the response: the question shows at once, the reply fills in while the screen refreshes. */
export function answerLater(owner: string, slug: string, number: number): void {
  after(async () => {
    try {
      await getControlPlane().service.answerExploration(owner, slug, number);
    } catch (error) {
      getControlPlane().logger.log("error", "control.exploration_answer_failed", { slug, number, message: errorMessage(error) });
    }
  });
}

/**
 * The mockups ticked in the mission form, when it offered a choice (it
 * marks that with `mockupsOffered`); undefined leaves the default.
 */
export function chosenMockups(form: FormData): string[] | undefined {
  if (!form.has("mockupsOffered")) return undefined;
  return form.getAll("mockups").filter((value): value is string => typeof value === "string");
}
