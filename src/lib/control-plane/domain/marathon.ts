import type { Exploration, MissionSpec } from "./types";

/**
 * Marathons: a large,
 * new piece of work — bootstrapping an app, a massive feature — built by one
 * strong model over long runs, from a brief the human read, challenged and
 * edited in an exploration. No Product Owner, no QA or review rounds: the
 * brief is the specification, its milestones carry their own checks, and
 * CI validates the whole before it joins the merge queue.
 *
 * The brief travels as a file committed on the marathon's branch
 * (`docs/marathon/<n>/BRIEF.md`) before the first run, so the agent can read
 * it again after its context is compacted and nothing hits GitHub's comment
 * limit. The agent keeps PLAN.md and PROGRESS.md beside it; PROGRESS.md ends
 * with `Status: done` once every milestone is in, and until then each run's
 * end starts a continuation, up to the number the human allowed.
 */

export const MARATHON_SECTIONS = [
  { key: "vision", title: "Vision", hint: "What is built, for whom, and why: the outcome once the marathon is merged." },
  { key: "current_state", title: "Current state", hint: "What the repository holds today that the work starts from (or that it is empty)." },
  { key: "scope", title: "Scope", hint: "Everything the marathon delivers, as a list." },
  { key: "out_of_scope", title: "Out of scope", hint: "What it leaves out, so the agent does not build it." },
  { key: "architecture", title: "Architecture", hint: "Stack, structure, data model, main modules and how they talk." },
  { key: "milestones", title: "Milestones", hint: "Ordered milestones, each with its acceptance criteria and the commands that verify it." },
  { key: "definition_of_done", title: "Definition of done", hint: "The observable checks that say the whole marathon is finished, one per line." },
  { key: "conventions", title: "Conventions", hint: "Code style, naming, tests, commits." },
  { key: "ci", title: "CI", hint: "The checks that run on every pull request and must pass." },
  { key: "risks", title: "Risks", hint: "What could go wrong and how to avoid it." },
] as const;

export type MarathonSectionKey = (typeof MARATHON_SECTIONS)[number]["key"];

/** Characters per section, and the whole brief: about 60,000, far below what a model reads and GitHub stores. */
export const MARATHON_SECTION_CHARS = 8000;
export const MARATHON_BRIEF_CHARS = 60_000;
export const MARATHON_FINDINGS = 12;

export const MARATHON_MIN_TURNS = 10;
export const MARATHON_MAX_TURNS = 200;
export const MARATHON_DEFAULT_TURNS = 200;
export const MARATHON_MAX_CONTINUATIONS = 10;
export const MARATHON_DEFAULT_CONTINUATIONS = 3;
/** The runner's own limit per run, below its step's 160 minutes; a marathon may only set less. */
export const MARATHON_MAX_MINUTES = 150;
export const MARATHON_MIN_MINUTES = 10;
export const MARATHON_MAX_HOURS = 72;
export const MARATHON_DEFAULT_HOURS = 24;

export interface MarathonSection {
  key: MarathonSectionKey;
  title: string;
  body: string;
  /** The human wrote it: the Explorer never rewrites it without being asked to revise it. */
  edited?: boolean;
}

/** A brief as an exploration keeps it, before a marathon is launched from it. */
export interface MarathonBrief {
  sections: MarathonSection[];
  /** The critic's last reading: gaps, contradictions and milestones too big for a run. */
  challenge?: { findings: string[]; at: string };
  /**
   * A revision the Explorer proposed for one section, shown as a diff
   * against the section as it stands: it replaces the section only when the
   * owner accepts it. One at a time; a new one replaces it.
   */
  revision?: { key: MarathonSectionKey; body: string; instruction: string; at: string };
  /** The marathon launched from this brief. */
  mission?: { id: string; number: number };
  at: string;
}

/** What the human confirms at launch. */
export interface MarathonSettings {
  /** The developer's model for every run (a Claude model id); absent: the seat's. */
  model?: string;
  /** Claude Code's turn ceiling per run. */
  maxTurns: number;
  /** Runs started after the first one while PROGRESS.md is not done. */
  continuations: number;
  /** Each run's time limit, in minutes: at it, the runner delivers what was committed, as at the turn limit. Absent: the runner's 150. */
  maxMinutes?: number;
  /** The whole marathon's time budget from its start, in hours: past it, no continuation starts and it goes to its reconciliation. Absent: none. */
  maxHours?: number;
}

/** A mission that is a marathon. */
export interface MissionMarathon {
  exploration: { id: string; number: number };
  settings: MarathonSettings;
  /** The brief as launched, rendered: what is committed as BRIEF.md. */
  brief: string;
  /** Set once BRIEF.md is committed on the mission's branch. */
  briefCommitted?: boolean;
  /** Continuations started so far. */
  continuationsUsed: number;
  /** Said once in the activity: the continuations ran out with PROGRESS.md not done. */
  unfinishedNoted?: boolean;
  /** The base branch when the marathon started: its head commit (when GitHub gave it) and the time. */
  start?: { sha?: string; at: string };
  /** The final reconciliation round, once started: after it, CI alone decides. */
  reconciliation?: { at: string };
  /**
   * The draft pull request Kairen opened at the start, and the head it had then (the brief's commit):
   * the first run's work arrives when the head moves past it.
   */
  draft?: { number: number; headSha?: string };
  /** Set once the merged marathon gave the missions it overlaps their extra round. */
  aftercare?: boolean;
}

/** A brief's sections in their fixed order, each trimmed to its limit; a section the model left out is empty. */
export function normalizeSections(sections: ReadonlyArray<{ key: string; body: string; edited?: boolean }>): MarathonSection[] {
  const byKey = new Map(sections.map((section) => [section.key, section]));
  return MARATHON_SECTIONS.map(({ key, title }) => {
    const source = byKey.get(key);
    const body = (source?.body ?? "").trim().slice(0, MARATHON_SECTION_CHARS);
    return { key, title, body, ...(source?.edited ? { edited: true } : {}) };
  });
}

/** Refuses a brief that cannot drive a marathon: no vision, no milestones or no definition of done. */
export function launchRefusal(brief: Pick<MarathonBrief, "sections">): string | undefined {
  const body = (key: MarathonSectionKey) => brief.sections.find((section) => section.key === key)?.body.trim() ?? "";
  const missing = (["vision", "milestones", "definition_of_done"] as const).filter((key) => !body(key));
  if (missing.length) return `The brief needs ${missing.map((key) => MARATHON_SECTIONS.find((section) => section.key === key)!.title.toLowerCase()).join(", ")} before a marathon starts`;
  if (renderBrief({ number: 0, title: "" }, brief).length > MARATHON_BRIEF_CHARS) return `The brief is longer than ${MARATHON_BRIEF_CHARS.toLocaleString("en-US")} characters: shorten it`;
  return undefined;
}

/** The launch settings within their bounds. */
export function normalizeSettings(input: { model?: string; maxTurns?: number; continuations?: number; maxMinutes?: number; maxHours?: number }, isModel: (model: string) => boolean): MarathonSettings {
  const clamp = (value: number | undefined, min: number, max: number, fallback: number) => (value === undefined || !Number.isFinite(value) ? fallback : Math.min(max, Math.max(min, Math.round(value))));
  const model = input.model?.trim();
  const maxMinutes = clamp(input.maxMinutes, MARATHON_MIN_MINUTES, MARATHON_MAX_MINUTES, MARATHON_MAX_MINUTES);
  return {
    ...(model && isModel(model) ? { model } : {}),
    maxTurns: clamp(input.maxTurns, MARATHON_MIN_TURNS, MARATHON_MAX_TURNS, MARATHON_DEFAULT_TURNS),
    continuations: clamp(input.continuations, 0, MARATHON_MAX_CONTINUATIONS, MARATHON_DEFAULT_CONTINUATIONS),
    // The runner's own limit needs no input: a runner whose workflow predates it still takes the dispatch.
    ...(maxMinutes < MARATHON_MAX_MINUTES ? { maxMinutes } : {}),
    maxHours: clamp(input.maxHours, 1, MARATHON_MAX_HOURS, MARATHON_DEFAULT_HOURS),
  };
}

/** Whether the marathon is past its time budget at `now`: hours since its start, when it has both. */
export function overTimeBudget(marathon: Pick<MissionMarathon, "start" | "settings">, now: string): boolean {
  if (!marathon.settings.maxHours || !marathon.start) return false;
  return Date.parse(now) - Date.parse(marathon.start.at) >= marathon.settings.maxHours * 3_600_000;
}

/** BRIEF.md: the sections with something in them, under their headings. */
export function renderBrief(exploration: Pick<Exploration, "number" | "title">, brief: Pick<MarathonBrief, "sections">): string {
  const heading = `# Marathon brief${exploration.title ? `: ${exploration.title}` : ""}`;
  const origin = exploration.number ? `_Agreed in Kairen Exploration #${exploration.number}._` : "";
  const sections = brief.sections.filter((section) => section.body.trim()).map((section) => `## ${section.title}\n\n${section.body.trim()}`);
  return [heading, origin, ...sections].filter(Boolean).join("\n\n") + "\n";
}

/** Where a marathon's files live on its branch. */
export function marathonPaths(missionNumber: number): { dir: string; brief: string; plan: string; progress: string } {
  const dir = `docs/marathon/${missionNumber}`;
  return { dir, brief: `${dir}/BRIEF.md`, plan: `${dir}/PLAN.md`, progress: `${dir}/PROGRESS.md` };
}

/** Whether PROGRESS.md says the marathon is finished: a `Status: done` line. */
export function progressDone(progress: string | undefined): boolean {
  return Boolean(progress && /^\s*(?:[-*]\s*)?\**status\**\s*:\s*\**\s*done\b/im.test(progress));
}

/** The lines of a list section: bullets or numbered items, else non-empty lines. */
function listItems(body: string): string[] {
  return body
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "").trim())
    .filter(Boolean);
}

/**
 * The specification a marathon carries instead of the Product Owner's: the
 * vision as its summary and the definition of done as its acceptance
 * criteria, so the mission page, the issue and the release notes read it as
 * they read any mission's.
 */
export function marathonSpec(brief: Pick<MarathonBrief, "sections">, title: string): MissionSpec {
  const body = (key: MarathonSectionKey) => brief.sections.find((section) => section.key === key)?.body.trim() ?? "";
  const vision = body("vision");
  const summary = vision.split(/\n\s*\n/)[0]?.slice(0, 1000) || title;
  return {
    summary,
    acceptanceCriteria: listItems(body("definition_of_done")).slice(0, 20),
    impactedAreas: [],
    designRequired: false,
    strategy: [`Follow the marathon brief, milestone by milestone.`, body("architecture").slice(0, 4000)].filter(Boolean).join("\n\n"),
    outOfScope: listItems(body("out_of_scope")).slice(0, 12),
    size: "large",
  };
}

/** How a marathon works, the opening of every run's instructions. */
export function marathonRules(paths: { brief: string; plan: string; progress: string }, baseBranch: string): string[] {
  return [
    `Read \`${paths.brief}\` first, whole: it is the specification, agreed with the owner. Read it again whenever your context was compacted.`,
    `Keep \`${paths.plan}\` (the milestones broken into steps) and \`${paths.progress}\` (what is done, what is left, the decisions you took) up to date, and commit them with the work.`,
    "Work milestone by milestone, in the brief's order: implement it, run its verification commands and the project's checks, fix what fails, then commit it before the next one. Every commit leaves the project building and its tests passing.",
    `End \`${paths.progress}\` with a line \`Status: done\` once every milestone and the definition of done are met, \`Status: in progress\` otherwise. Kairen reads that line: while it is not done, it starts another run that continues from \`${paths.progress}\`.`,
    `Stay within the brief's scope. Do not merge anything into \`${baseBranch}\` yourself.`,
  ];
}

/** The final reconciliation needs less room than a milestone: the work is done, it is fitted to what merged meanwhile. */
export const MARATHON_RECONCILE_TURNS = 80;
const RECONCILE_COMMITS = 50;
const RECONCILE_MISSIONS = 20;
const RECONCILE_FILES = 30;
const RECONCILE_CRITERIA = 8;

/** A mission merged on the base branch while the marathon ran, as the reconciliation round is told of it. */
export interface MergedMeanwhile {
  number: number;
  title: string;
  summary?: string;
  acceptanceCriteria: readonly string[];
  files: readonly string[];
}

/**
 * What changed on the base branch since the marathon started, for its final
 * reconciliation round: the commits (`git log <start>..<base>`, as GitHub
 * listed them) and every mission merged meanwhile with its specification and
 * files, each list bounded. The round keeps their behaviour.
 */
export function reconciliationContext(input: {
  baseBranch: string;
  start?: { sha?: string; at: string };
  commits: ReadonlyArray<{ sha: string; message: string }>;
  merged: readonly MergedMeanwhile[];
}): string {
  const since = input.start ? `since the marathon started (${input.start.sha ? `\`${input.start.sha.slice(0, 7)}\`, ` : ""}${input.start.at})` : "since the marathon started";
  const sections = [`**What reached \`${input.baseBranch}\` ${since}**`];
  const range = input.start?.sha ? `\`git log ${input.start.sha.slice(0, 7)}..origin/${input.baseBranch}\` and \`git diff --stat ${input.start.sha.slice(0, 7)}...origin/${input.baseBranch}\`` : `\`git log origin/${input.baseBranch}\` since ${input.start?.at ?? "the start"}`;
  if (input.commits.length) {
    const shown = input.commits.slice(0, RECONCILE_COMMITS).map((commit) => `- \`${commit.sha.slice(0, 7)}\` ${commit.message}`);
    const more = input.commits.length > RECONCILE_COMMITS ? [`- … and ${input.commits.length - RECONCILE_COMMITS} more: see ${range}`] : [];
    sections.push(`Commits (${range} show them whole):\n${[...shown, ...more].join("\n")}`);
  } else {
    sections.push(`No commit Kairen could list; check with ${range}.`);
  }
  if (input.merged.length) {
    const missions = input.merged.slice(0, RECONCILE_MISSIONS).map((mission) => {
      const lines = [`- Mission #${mission.number}: ${mission.title}${mission.summary ? ` — ${mission.summary}` : ""}`];
      if (mission.acceptanceCriteria.length) lines.push(`  Its acceptance criteria, which must still hold:\n${mission.acceptanceCriteria.slice(0, RECONCILE_CRITERIA).map((criterion) => `  - ${criterion}`).join("\n")}`);
      if (mission.files.length) lines.push(`  Files it changed: ${mission.files.slice(0, RECONCILE_FILES).map((file) => `\`${file}\``).join(", ")}${mission.files.length > RECONCILE_FILES ? ` and ${mission.files.length - RECONCILE_FILES} more` : ""}`);
      return lines.join("\n");
    });
    const more = input.merged.length > RECONCILE_MISSIONS ? [`- … and ${input.merged.length - RECONCILE_MISSIONS} more missions`] : [];
    sections.push(`Missions merged meanwhile:\n${[...missions, ...more].join("\n")}`);
  } else {
    sections.push("No Kairen mission was merged meanwhile.");
  }
  return sections.join("\n\n");
}

/** The final round's rules: fit the marathon to what merged meanwhile, keep their behaviour, leave the record clean. */
export function reconciliationRules(paths: { brief: string; plan: string; progress: string }, baseBranch: string): string[] {
  return [
    `Merge \`${baseBranch}\` into this branch first and resolve every conflict, keeping both sides' intent: the marathon's work and every change listed below. Commit the merge before anything else.`,
    "For each mission merged meanwhile, check that its behaviour and acceptance criteria still hold on this branch; fix what the marathon broke, duplicated or bypassed (two implementations of the same thing, an API it changed under them) rather than reverting their work.",
    "Run every check and test of the project, and fix what fails.",
    `Delete \`${paths.plan}\` and \`${paths.progress}\`; keep \`${paths.brief}\` as the record of what was agreed. Commit.`,
    "Start no new milestone: this round only fits the finished marathon to the branch it merges into.",
  ];
}

/** One line of a diff: kept, added by the revision, or removed by it. */
export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** Lines past which the diff stops aligning and shows the rest as removed then added: a section holds far fewer. */
const DIFF_MAX_LINES = 600;

/**
 * The line diff between a section and its revision: the longest common
 * subsequence of their lines kept, the rest removed (from `before`) or added
 * (from `after`), in reading order. Trailing spaces do not count as changes.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n?/g, "\n").split("\n");
  const b = after.replace(/\r\n?/g, "\n").split("\n");
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) {
    return [...a.map((text) => ({ kind: "removed" as const, text })), ...b.map((text) => ({ kind: "added" as const, text }))];
  }
  const same = (x: string, y: string) => x.trimEnd() === y.trimEnd();
  // lengths[i][j]: the longest common subsequence of a[i..] and b[j..].
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) lengths[i][j] = same(a[i], b[j]) ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (same(a[i], b[j])) {
      lines.push({ kind: "same", text: b[j] });
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      lines.push({ kind: "removed", text: a[i] });
      i += 1;
    } else {
      lines.push({ kind: "added", text: b[j] });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) lines.push({ kind: "removed", text: a[i] });
  for (; j < b.length; j += 1) lines.push({ kind: "added", text: b[j] });
  return lines;
}
