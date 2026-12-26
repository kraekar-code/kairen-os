import type { CouncilLogger } from "@/lib/council/logger";
import { secretMatches } from "@/lib/control-plane/recommendations-api";
import { synthesisPeriod } from "./synthesis";
import type { SynthesisStore } from "./synthesis-store";
import { sendTelegramMessage } from "./telegram";
import { errorMessage } from "@/lib/error-message";

/**
 * Idea Lab's Monday digest (`/api/cron/idea-lab-digest`): one Telegram
 * message to the owner about the synthesis of the period that ended on
 * Sunday 20:00 Europe/Paris, "N nouveaux concepts" with a link to the
 * Concepts screen, or a word that the week held nothing usable. Sent from
 * Monday 08:00 (Paris), twelve hours after the period ends, and at most once
 * per synthesis: the run claims the synthesis's `notified_at` before it
 * sends, and gives it back only when Telegram refuses the message, so the
 * next run tries again. A failed synthesis is not announced.
 */

export const CONCEPTS_PATH = "/idea-lab/concepts";
/** Monday 08:00 is twelve hours after Sunday 20:00: no daylight saving change falls in between. */
const DIGEST_DELAY_MS = 12 * 3_600_000;

export interface DigestDeps {
  store: SynthesisStore;
  botToken: string;
  ownerId: string;
  /** The Concepts screen's absolute address; the bare path without one. */
  conceptsUrl?: string;
  fetchImpl?: typeof fetch;
  logger?: CouncilLogger;
  now?: () => Date;
}

export interface DigestRun {
  /** sent: the message went out. too_early: before Monday 08:00. no_synthesis, failed: nothing to announce. already_sent: an earlier run announced it. */
  status: "sent" | "too_early" | "no_synthesis" | "failed" | "already_sent";
  periodStart: string;
  synthesisId: string | null;
  concepts: number;
}

/** The digest's text for a synthesis with `concepts` concepts; zero says the week held nothing usable. */
export function digestMessage(concepts: number, conceptsUrl: string): string {
  if (!concepts) return "Rien d'exploitable cette semaine : la synthèse ne propose aucun concept.";
  return `${concepts} ${concepts === 1 ? "nouveau concept" : "nouveaux concepts"} cette semaine : ${conceptsUrl}`;
}

/** Announces the last period's synthesis on Telegram, unless it is too early, there is nothing to announce or it went out already. */
export async function runDigest(deps: DigestDeps): Promise<DigestRun> {
  const now = deps.now?.() ?? new Date();
  const period = synthesisPeriod(now);
  const run = (status: DigestRun["status"], synthesisId: string | null = null, concepts = 0): DigestRun => ({ status, periodStart: period.start, synthesisId, concepts });

  if (now.getTime() < Date.parse(period.end) + DIGEST_DELAY_MS) return run("too_early");
  const synthesis = await deps.store.getSynthesis(period.start);
  if (!synthesis) return run("no_synthesis");
  if (synthesis.status === "failed") return run("failed", synthesis.id);
  if (synthesis.notifiedAt) return run("already_sent", synthesis.id);

  const concepts = synthesis.status === "empty" ? 0 : await deps.store.countSynthesisConcepts(synthesis.id);
  if (!(await deps.store.claimNotification(synthesis.id, now.toISOString()))) return run("already_sent", synthesis.id);
  try {
    await sendTelegramMessage(deps.botToken, deps.ownerId, digestMessage(concepts, deps.conceptsUrl ?? CONCEPTS_PATH), deps.fetchImpl);
  } catch (error) {
    await deps.store.releaseNotification(synthesis.id);
    throw error;
  }
  return run("sent", synthesis.id, concepts);
}

/**
 * The cron route's answer, guarded like Kairen's other cron routes: without
 * a configured CRON_SECRET the endpoint stays shut (503), a wrong or missing
 * `Authorization: Bearer` is 401. `deps` is resolved only once the call is
 * authenticated; undefined (an IDEA_LAB_TELEGRAM_* variable missing) is 503.
 * While the "idea-lab-launch" feature flag is off (`enabled` false), an
 * authenticated call answers `{ status: "disabled" }` and sends nothing.
 */
export async function ideaLabDigestResponse(deps: () => DigestDeps | undefined, secret: string | undefined, authorization: string | null, logger?: CouncilLogger, enabled = true): Promise<Response> {
  if (!secret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretMatches(secret, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!enabled) return Response.json({ status: "disabled" });
  try {
    const resolved = deps();
    if (!resolved) return Response.json({ error: "The Idea Lab Telegram bot is not configured" }, { status: 503 });
    const result = await runDigest(resolved);
    if (result.status === "sent") logger?.log("info", "idea_lab.digest_sent", { ...result });
    return Response.json(result);
  } catch (error) {
    logger?.log("error", "idea_lab.digest_failed", { message: errorMessage(error) });
    return Response.json({ error: "Couldn’t send the Idea Lab digest." }, { status: 500 });
  }
}
