import type { Member } from "@/lib/auth/membership";
import type { CouncilLogger } from "@/lib/council/logger";
import { errorMessage } from "@/lib/error-message";
import { secretMatches } from "./recommendations-api";
import type { ControlService } from "./service";
import type { ControlStore } from "./store/store";

/** Erasing an account, where accounts are separate. What is on GitHub (repositories, issues, the workflow, the secret, the app) is the person's own and stays. */

export interface AccountDeletionDeps {
  store: ControlStore;
  service: Pick<ControlService, "archiveProject" | "deleteProject">;
  /** Reads the accounts' keys again, so that this process forgets the erased ones. */
  forgetKeys: () => Promise<unknown>;
  /** The owner's account with Veqi, when they have one. */
  veqiAccountId: (ownerId: string) => Promise<string | undefined>;
  /** Erases what Veqi keeps under this account of its own: conversations, memory, profile. */
  deleteVeqiAccount: (veqiAccountId: string) => Promise<void>;
  /** Removes every file the account uploaded. */
  deleteUploads: (ownerId: string) => Promise<void>;
  now?: () => Date;
}

/** Longer than any request lives (5 minutes) and than an upload's permission (10): after it, nothing started before a deletion still writes. */
export const SWEEP_AFTER_MS = 20 * 60_000;

const nowOf = (deps: AccountDeletionDeps) => (deps.now ?? (() => new Date()))();

/**
 * Every step can be run again: one that fails stops the deletion, and the
 * next attempt picks up what is left. The projects go first, through the
 * service, which stops their missions; all are archived before any is
 * deleted, so that nothing runs on in those a cut-off deletion left. What a
 * request already running writes behind it is `finishDeletions`'s.
 */
export async function eraseAccount(ownerId: string, host: boolean, deps: AccountDeletionDeps): Promise<void> {
  const note = async (veqiAccountId?: string) => deps.store.saveErasure({ ownerId, host, at: nowOf(deps).toISOString(), ...(veqiAccountId ? { veqiAccountId } : {}) });
  const veqiAccountId = await deps.veqiAccountId(ownerId);
  await note(veqiAccountId);
  const projects = await deps.store.listProjects(ownerId);
  for (const project of projects) await deps.service.archiveProject(ownerId, project.slug);
  for (const project of projects) await deps.service.deleteProject(ownerId, project.slug);
  await deps.deleteUploads(ownerId);
  if (veqiAccountId) await deps.deleteVeqiAccount(veqiAccountId);
  await deps.store.deleteOwner(ownerId);
  await deps.forgetKeys();
  await note();
}

/**
 * Erases an invited person's account, then their invitation. They are locked
 * out first; the invitation stays until the end, so that a deletion cut off
 * is finished by a host or by `finishDeletions`.
 */
export async function removePerson(member: Member, deps: AccountDeletionDeps): Promise<void> {
  if (member.joinedAt) {
    await deps.store.setMemberLeaving(member.ownerId, nowOf(deps).toISOString());
    await eraseAccount(member.ownerId, false, deps);
  }
  await deps.store.removeMember(member.ownerId);
}

/**
 * Ends the deletions, some time after: runs those cut off again, then removes
 * what a request still running at the time wrote afterwards (Veqi's answer, a
 * model call, an upload). Someone who came back since, invited again or as a
 * host, keeps the account they have now: only their former Veqi account, whose
 * id nobody has any more, is swept.
 */
export async function finishDeletions(deps: AccountDeletionDeps): Promise<{ finished: number; swept: number; failed: number }> {
  const result = { finished: 0, swept: 0, failed: 0 };
  const due = (at: string) => nowOf(deps).getTime() - Date.parse(at) >= SWEEP_AFTER_MS;
  const attempt = async (counter: "finished" | "swept", work: () => Promise<void>) => {
    try {
      await work();
      result[counter] += 1;
    } catch {
      result.failed += 1;
    }
  };
  for (const member of await deps.store.listMembers()) if (member.leavingAt && due(member.leavingAt)) await attempt("finished", () => removePerson(member, deps));
  const members = await deps.store.listMembers();
  for (const { ownerId, at, host, veqiAccountId } of await deps.store.listErasures()) {
    const member = members.find((candidate) => candidate.ownerId === ownerId);
    if (!due(at) || member?.leavingAt) continue;
    await attempt("swept", async () => {
      if (veqiAccountId) await deps.deleteVeqiAccount(veqiAccountId);
      if (!host && !member) {
        await deps.deleteUploads(ownerId);
        await deps.store.deleteOwner(ownerId);
      }
      await deps.store.deleteErasure(ownerId);
    });
  }
  return result;
}

/** The HTTP side of `finishDeletions` (`/api/cron/accounts`). `deps` is undefined with shared accounts. */
export async function deletionSweepResponse(deps: (() => AccountDeletionDeps) | undefined, secret: string | undefined, authorization: string | null, logger?: CouncilLogger): Promise<Response> {
  if (!secret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretMatches(secret, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!deps) return Response.json({ finished: 0, swept: 0, failed: 0 });
  try {
    const result = await finishDeletions(deps());
    if (result.finished + result.swept + result.failed > 0) logger?.log(result.failed ? "warn" : "info", "control.account_deletions", result);
    return Response.json(result);
  } catch (error) {
    logger?.log("error", "control.account_deletions_failed", { message: errorMessage(error) });
    return Response.json({ error: "Couldn’t finish the deletions." }, { status: 500 });
  }
}
