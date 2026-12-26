import { randomUUID } from "node:crypto";
import { attentionItems } from "./attention";
import { attentionCardOf, type AttentionCard } from "./attention-card";
import type { Decision, IdeaSession, IdeaSessionMessage, Mission, Project } from "./domain/types";
import type { ControlStore } from "./store/store";

/**
 * Veqi's thread during the build (M7): once a project is launched from an idea
 * session, that session stays the project's running thread, and Veqi posts a
 * short message into it at each key event of the marathon. A blocker or a
 * release to approve carries the attention card of its decision, so the
 * thread shows the same buttons as the Overview and Veqi's dock.
 */

export type VeqiThreadEvent =
  | { kind: "milestone_merged"; mission: Pick<Mission, "number" | "title">; pullRequest: { number: number; url?: string } }
  | { kind: "blocker"; card: AttentionCard }
  | { kind: "preview_deployed"; url: string }
  | { kind: "release_ready"; version: string; card?: AttentionCard };

/** The message Veqi posts for an event: Markdown, and the attention card whose buttons the thread shows. */
export function veqiThreadMessage(event: VeqiThreadEvent): Pick<IdeaSessionMessage, "author" | "content" | "attention"> {
  switch (event.kind) {
    case "milestone_merged": {
      const { mission, pullRequest } = event;
      const link = pullRequest.url ? `[PR #${pullRequest.number}](${pullRequest.url})` : `PR #${pullRequest.number}`;
      return { author: "ren", content: `Milestone merged: **${mission.title}** (Mission #${mission.number}), in ${link}.` };
    }
    case "blocker": {
      const { card } = event;
      const mission = card.missionNumber !== null ? `Mission #${card.missionNumber} is blocked` : "The build is blocked";
      return { author: "ren", content: `${mission} and needs your decision: **${card.title}**`, attention: card };
    }
    case "preview_deployed":
      return { author: "ren", content: `A preview is deployed: [${event.url}](${event.url})` };
    case "release_ready":
      return { author: "ren", content: `Release **v${event.version}** is ready: approve it to publish.`, ...(event.card ? { attention: event.card } : {}) };
  }
}

/** The attention card of an open decision, as `attentionItems` builds it for the project's decision item. */
export function decisionCard(project: Pick<Project, "slug" | "settings" | "autopilot">, decision: Decision, missions: readonly Mission[], now: string): AttentionCard | undefined {
  const item = attentionItems({ slug: project.slug, missions: [...missions], openDecisions: [decision], mergePolicy: project.settings.mergePolicy, autopilot: project.autopilot, now }).find(
    (candidate) => candidate.key === `decision:${decision.id}`,
  );
  return item ? attentionCardOf(item) : undefined;
}

/** The idea session the project was launched from (`launch.state.project`), if any. */
export async function linkedIdeaSession(store: Pick<ControlStore, "listIdeaSessions">, project: Pick<Project, "id" | "ownerId">): Promise<IdeaSession | undefined> {
  return (await store.listIdeaSessions(project.ownerId)).find((session) => session.launch?.state.project?.id === project.id);
}

/** Posts Veqi's message for the event into the session linked to the project; none linked, nothing is posted. */
export async function postToVeqiThread(
  store: Pick<ControlStore, "listIdeaSessions" | "appendIdeaSessionMessage">,
  project: Pick<Project, "id" | "ownerId">,
  event: VeqiThreadEvent,
  options: { now?: () => Date; newId?: () => string } = {},
): Promise<IdeaSessionMessage | undefined> {
  const session = await linkedIdeaSession(store, project);
  if (!session) return undefined;
  const message: IdeaSessionMessage = { id: (options.newId ?? randomUUID)(), ...veqiThreadMessage(event), createdAt: (options.now?.() ?? new Date()).toISOString() };
  return (await store.appendIdeaSessionMessage(project.ownerId, session.id, message)) ? message : undefined;
}
