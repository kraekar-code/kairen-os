import type { CouncilLogger } from "@/lib/council/logger";
import { secretMatches } from "@/lib/control-plane/recommendations-api";
import { OWNER_PROFILE, parseStrategistOutput, type Strategist, type StrategistConcept, type StrategistTrend, type SynthesisStatus } from "./strategist";
import type { SynthesisStore } from "./synthesis-store";
import { errorMessage } from "@/lib/error-message";

/**
 * Idea Lab's weekly synthesis (`/api/cron/idea-lab-strategist`). A period
 * runs from one Sunday 20:00 Europe/Paris to the next; a run synthesises the
 * last period that has ended. Without an analysed inspiration in it the
 * synthesis is empty and the model is not called; otherwise the Strategist
 * reads the period's inspirations, the themes of the last 90 days, all
 * preferences, the 20 latest decisions and the owner's profile. A period has
 * one synthesis: a run finding one completed or empty does nothing, and only
 * a failed one is tried again.
 */

export const SYNTHESIS_TIME_ZONE = "Europe/Paris";
/** Local hour, on Sunday, at which a period ends. */
const PERIOD_END_HOUR = 20;
const THEME_WINDOW_DAYS = 90;
export const LATEST_DECISIONS = 20;
const DAY_MS = 86_400_000;

const zoneFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: SYNTHESIS_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** How far Paris's wall clock is ahead of UTC at `at`, in milliseconds. */
function zoneOffsetMs(at: number): number {
  const parts = zoneFormat.formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((candidate) => candidate.type === type)?.value);
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return wall - Math.floor(at / 1000) * 1000;
}

/** The instant Paris's wall clock reads `day` (UTC fields of a date, days may overflow) at `hour`:00. */
function zoneInstant(year: number, month: number, day: number, hour: number): number {
  const wall = Date.UTC(year, month, day, hour);
  return wall - zoneOffsetMs(wall - zoneOffsetMs(wall));
}

export interface SynthesisPeriod {
  start: string;
  end: string;
}

/** The last period that has ended at `now`: from the Sunday 20:00 (Paris) before the latest one, to the latest one. */
export function synthesisPeriod(now: Date): SynthesisPeriod {
  const local = new Date(now.getTime() + zoneOffsetMs(now.getTime()));
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  let sunday = local.getUTCDate() - local.getUTCDay();
  if (zoneInstant(year, month, sunday, PERIOD_END_HOUR) > now.getTime()) sunday -= 7;
  return {
    start: new Date(zoneInstant(year, month, sunday - 7, PERIOD_END_HOUR)).toISOString(),
    end: new Date(zoneInstant(year, month, sunday, PERIOD_END_HOUR)).toISOString(),
  };
}

export interface SynthesisDeps {
  store: SynthesisStore;
  strategist: Strategist;
  logger?: CouncilLogger;
  now?: () => Date;
  ownerProfile?: string;
}

export interface SynthesisRun {
  /** skipped: the period had its synthesis already. */
  status: SynthesisStatus | "skipped";
  periodStart: string;
  periodEnd: string;
  synthesisId: string | null;
  concepts: number;
}

function message(error: unknown): string {
  return errorMessage(error);
}

/** Writes the synthesis of the last period that has ended, unless it has one already. */
export async function runSynthesis(deps: SynthesisDeps): Promise<SynthesisRun> {
  const now = deps.now?.() ?? new Date();
  const period = synthesisPeriod(now);
  const run = (status: SynthesisRun["status"], synthesisId: string | null = null, concepts = 0): SynthesisRun => ({ status, periodStart: period.start, periodEnd: period.end, synthesisId, concepts });

  const existing = await deps.store.getSynthesis(period.start);
  if (existing && existing.status !== "failed") return run("skipped", existing.id);

  const inspirations = await deps.store.listPeriodInspirations(period.start, period.end);
  const inspirationIds = inspirations.map((inspiration) => inspiration.id);
  const save = async (status: SynthesisStatus, trends: StrategistTrend[] = [], concepts: StrategistConcept[] = []) => {
    const saved = await deps.store.saveSynthesis({ periodStart: period.start, periodEnd: period.end, trends, inspirationIds, status, createdAt: now.toISOString() }, concepts);
    return saved ? run(status, saved.id, concepts.length) : run("skipped");
  };
  if (!inspirations.length) return save("empty");

  const [themes, preferences, decisions] = await Promise.all([
    deps.store.listThemeCounts(new Date(Date.parse(period.end) - THEME_WINDOW_DAYS * DAY_MS).toISOString(), period.end),
    deps.store.listPreferences(),
    deps.store.listLatestDecisions(LATEST_DECISIONS),
  ]);
  try {
    const result = await deps.strategist({ periodStart: period.start, periodEnd: period.end, inspirations, themes, preferences, decisions, ownerProfile: deps.ownerProfile ?? OWNER_PROFILE });
    const output = parseStrategistOutput(result.output, inspirationIds);
    deps.logger?.log("info", "idea_lab.synthesis_answered", { periodStart: period.start, model: result.model, concepts: output.concepts.length });
    return save(output.concepts.length ? "completed" : "empty", output.trends, output.concepts);
  } catch (error) {
    deps.logger?.log("error", "idea_lab.synthesis_failed", { periodStart: period.start, message: message(error) });
    return save("failed");
  }
}

/**
 * The cron route's answer. Callers send `Authorization: Bearer $CRON_SECRET`
 * like Kairen's other cron routes: without a configured secret the endpoint
 * stays shut (503), a wrong or missing one is 401. `deps` is resolved only
 * once the call is authenticated; undefined (no model configured) is 503.
 */
export async function synthesizeIdeaLabResponse(deps: () => SynthesisDeps | undefined | Promise<SynthesisDeps | undefined>, secret: string | undefined, authorization: string | null, logger?: CouncilLogger, enabled = true): Promise<Response> {
  if (!secret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretMatches(secret, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!enabled) return Response.json({ status: "disabled" });
  try {
    const resolved = await deps();
    if (!resolved) return Response.json({ error: "No model is configured for the Idea Lab Strategist" }, { status: 503 });
    const result = await runSynthesis(resolved);
    if (result.status !== "skipped") logger?.log("info", "idea_lab.synthesized", { ...result });
    return Response.json(result);
  } catch (error) {
    logger?.log("error", "idea_lab.synthesis_run_failed", { message: message(error) });
    return Response.json({ error: "Couldn’t write the Idea Lab synthesis." }, { status: 500 });
  }
}
