import { classifyRequest, contentTokens, findSimilar } from "../domain/intake";
import type { MockupDraft } from "../domain/mockups";
import { buildReleaseNotes, renderReleaseNotes } from "../domain/release";
import type { MissionPriority, MissionSpec, MissionSplitProposal, MissionType, Project } from "../domain/types";
import type { AgentProvider, CoordinationInput, CoordinationOutput, DocumentationReviewInput, DocumentationReviewOutput, ExplorationInput, ExplorationOutput, IdeaSummaryOutput, LaunchQuestionInput, LaunchQuestionOutput, MarathonBriefOutput, MissionDraftOutput, PlanDraftOutput, RefinementInput, RefinementOutput, ReleaseNotesInput } from "./contracts";

/**
 * The Simulation agent: deterministic stand-ins for every role, so the whole
 * loop — refinement to release — runs without a model key or a repository.
 * Nothing it produces is presented as real: simulated pull requests are
 * flagged, and QA says plainly that no test ran.
 */

export interface SimulationOptions {
  /** Pause per call, so a demo shows agents working. 0 in tests. */
  delayMs?: number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** The template notes: grouped by completed deliverable when the input carries them (the "patch-release-cadence" flag). */
function templateNotes(project: Pick<Project, "name">, input: ReleaseNotesInput): string {
  if (input.completedDeliverables) return buildReleaseNotes(project, input.release, input.missions, input.completedDeliverables);
  return renderReleaseNotes(project, input.release, input.missions, input.deliverables);
}

/** Repository paths whose segments share words with the request. */
function guessAreas(request: string, paths: readonly string[]): string[] {
  const words = contentTokens(request);
  const scored = paths
    .map((path) => {
      const segments = path.toLowerCase().split(/[/._-]+/).filter(Boolean);
      const score = segments.filter((segment) => words.has(segment) || words.has(segment.replace(/s$/, ""))).length;
      return { path, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  return scored.slice(0, 3).map(({ path }) => path);
}

function criteriaFrom(request: string): string[] {
  const sentences = request
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim().replace(/[.!?]+$/, ""))
    .filter((sentence) => sentence.length > 3);
  const criteria = sentences.map((sentence) => `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`);
  criteria.push("Existing behaviour keeps working (no regressions in related flows).");
  return criteria;
}

/**
 * A request that lists its deliverables as "Part: …" lines (two or more) is proposed as that many
 * missions, unless the human already chose to keep it whole. "(after part 2)" on a line makes that
 * part wait for an earlier one.
 */
function simulateSplit(input: RefinementInput): MissionSplitProposal | undefined {
  if (input.answers.some((answer) => /keep one mission/i.test(answer.answer))) return undefined;
  const lines = [...input.mission.request.matchAll(/^\s*Part:\s*(.+)$/gim)].map((match) => match[1].trim());
  if (lines.length < 2 || lines.length > 5) return undefined;
  const parts = lines.map((line, index) => {
    const after = [...line.matchAll(/\(after part (\d+)\)/gi)].map((match) => Number.parseInt(match[1], 10)).filter((position) => position >= 1 && position <= index);
    const request = line.replace(/\(after part \d+\)/gi, "").trim();
    const classification = classifyRequest(request);
    return {
      title: classification.title,
      type: classification.type,
      priority: classification.priority,
      spec: {
        summary: request,
        acceptanceCriteria: criteriaFrom(request),
        impactedAreas: guessAreas(request, input.repositoryPaths),
        designRequired: false,
        strategy: "Keep the change focused on this part; add or update tests for the new behaviour.",
        outOfScope: ["The other parts of the original request"],
      },
      dependsOn: [...new Set(after)],
    };
  });
  // "Ship together" in the request: the parts reach production together, from a feature branch.
  const shipTogether = /\bship (?:them |it )?together\b/i.test(input.mission.request);
  return { reason: `The request lists ${parts.length} deliverables that can each be merged on its own.`, parts, ...(shipTogether ? { shipTogether: true } : {}) };
}

export function simulateRefinement(input: RefinementInput): RefinementOutput {
  const request = [input.mission.request, ...input.answers.map((answer) => answer.answer)].join("\n");
  // A request too vague to title ("Fix it") takes its title from the human's answer.
  const vague = contentTokens(input.mission.request).size < 2;
  const classification = classifyRequest(vague && input.answers.length ? input.answers[0].answer : input.mission.request);

  const candidates: Array<{ text: string; item: { kind: "mission" | "issue"; number: number; title: string } }> = [
    ...input.otherMissions
      .filter((other) => other.status !== "cancelled" && other.status !== "released")
      .map((other) => ({ text: other.title, item: { kind: "mission" as const, number: other.number, title: other.title } })),
    ...input.openIssues.map((issue) => ({ text: issue.title, item: { kind: "issue" as const, number: issue.number, title: issue.title } })),
  ];
  const duplicate = input.answers.length === 0 ? findSimilar(input.mission.request, candidates, 0.6, 1)[0] : undefined;

  const questions =
    vague && input.answers.length === 0
      ? ["What should change for the user, and how will you know it works? A sentence or two is enough."]
      : [];

  const dependsOn = [...request.matchAll(/\b(?:after|depends on|once|following)\s+(?:mission\s+)?#(\d+)/gi)]
    .map((match) => Number.parseInt(match[1], 10))
    .filter((number) => number !== input.mission.number && input.otherMissions.some((other) => other.number === number));

  const designRequired = classification.type === "design" || /\b(ui|ux|screen|page|layout|navigation|design|visual)\b/i.test(request);
  const spec: MissionSpec = {
    summary: request.trim(),
    acceptanceCriteria: criteriaFrom(request),
    impactedAreas: guessAreas(request, input.repositoryPaths),
    designRequired,
    strategy: "Keep the change focused on the request; add or update tests for the new behaviour.",
    outOfScope: ["Unrelated refactoring"],
  };

  return {
    title: classification.title,
    type: classification.type,
    priority: classification.priority,
    spec,
    questions,
    dependsOn: [...new Set(dependsOn)],
    duplicateOf: duplicate
      ? { kind: duplicate.item.kind, number: duplicate.item.number, reason: `Very similar to ${duplicate.item.kind === "mission" ? "Mission" : "issue"} #${duplicate.item.number}: “${duplicate.item.title}”` }
      : undefined,
    split: simulateSplit(input),
  };
}

/**
 * The documentation stays as it is, unless a delivered mission's spec carries
 * "Knowledge: …" lines not in the knowledge yet: those are appended, the one
 * targeted edit the simulation makes. Labelled as simulated.
 */
export function simulateDocumentationReview(input: DocumentationReviewInput): DocumentationReviewOutput {
  const lines = input.missions.flatMap((mission) => [...(mission.spec?.summary ?? "").matchAll(/^\s*Knowledge:\s*(.+)$/gim)].map((match) => `- ${match[1].trim()}`));
  const added = [...new Set(lines)].filter((line) => !input.knowledge.includes(line));
  if (!added.length) {
    return { changed: false, summary: `Simulated documentation review: ${input.missions.length} delivered mission${input.missions.length === 1 ? "" : "s"} read, brief and knowledge left as they are.` };
  }
  const knowledge = [input.knowledge.trimEnd(), added.join("\n")].filter(Boolean).join("\n");
  return { changed: true, knowledge, summary: `Simulated documentation review: ${added.length} line${added.length === 1 ? "" : "s"} added to the knowledge.` };
}

const PRIORITY_RANK:Record<MissionPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const TYPE_RANK: Record<MissionType, number> = { bug: 0, chore: 1, improvement: 2, design: 3, feature: 4 };

/**
 * A deterministic Coordinator: fixes and urgent work first, then the
 * smallest changes; the release waits for urgent or high-priority work
 * already in flight and is versioned from what it ships. Labelled as
 * simulated wherever it speaks.
 */
export function simulateCoordination(input: CoordinationInput): CoordinationOutput {
  const queue = [...input.queue].sort(
    (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || TYPE_RANK[a.type] - TYPE_RANK[b.type] || a.files.length - b.files.length || a.rulesPosition - b.rulesPosition,
  );
  const mergeOrder = queue.map((entry) => ({
    missionNumber: entry.missionNumber,
    rationale: `Simulated: ${entry.priority} ${entry.type}, ${entry.files.length} file${entry.files.length === 1 ? "" : "s"} changed.`,
  }));
  let release: CoordinationOutput["release"];
  if (input.release) {
    const waitFor = input.inFlight.filter((mission) => mission.started && !mission.inRelease && (mission.priority === "urgent" || mission.priority === "high")).map((mission) => mission.missionNumber);
    const types = [...input.release.included.map((mission) => mission.type), ...input.inFlight.filter((mission) => waitFor.includes(mission.missionNumber)).map((mission) => mission.type)];
    const bump = types.some((type) => type === "feature" || type === "design") ? "minor" : types.length > 0 ? "patch" : "minor";
    release = {
      bump,
      bumpReason: bump === "minor" ? "Simulated: ships new functionality." : "Simulated: fixes and improvements only.",
      waitFor,
      cutNow: true,
      summary: `Simulated plan: ship ${input.release.included.length + waitFor.length} change${input.release.included.length + waitFor.length === 1 ? "" : "s"}${waitFor.length ? ` once #${waitFor.join(", #")} ${waitFor.length === 1 ? "is" : "are"} merged` : " as soon as everything included is merged"}.`,
      risks: [],
      checklist: ["Open the product and exercise every change listed in the release notes."],
      rollback: "Redeploy the previous production version.",
    };
  }
  return {
    summary: `Simulated coordination: ${mergeOrder.length} pull request${mergeOrder.length === 1 ? "" : "s"} sequenced${release ? `, release planned as a ${release.bump} version` : ""}.`,
    mergeOrder,
    mergeWarnings: [],
    release,
  };
}

/** Where a simulated change lands: the predicted areas, as files. */
function simulatedFiles(spec: MissionSpec, missionNumber: number): string[] {
  const files = spec.impactedAreas.map((area) => (area.endsWith("/") ? `${area}index.ts` : area.replace(/\*.*$/, "index.ts")));
  return files.length > 0 ? files : [`src/missions/mission-${missionNumber}.ts`];
}

/** A request that names a budget or a deadline without settling it gets one question before an Autopilot launch; any other gets none. */
export function simulateLaunchQuestion(input: LaunchQuestionInput): LaunchQuestionOutput {
  if (input.answers.length > 0) return { question: null };
  if (/\bbudget\b/i.test(input.mission.request)) return { question: { topic: "budget", text: "How much may this mission cost at most? (simulated question)" } };
  if (/\bdeadline\b/i.test(input.mission.request)) return { question: { topic: "deadline", text: "By what date must this ship? (simulated question)" } };
  return { question: null };
}

export function createSimulationProvider(options: SimulationOptions = {}): AgentProvider {
  const delay = options.delayMs ?? 0;
  return {
    async refine(context, input) {
      await sleep(delay, context.signal);
      return simulateRefinement(input);
    },
    async launchQuestion(context, input) {
      await sleep(delay, context.signal);
      return simulateLaunchQuestion(input);
    },
    async reviewProjectDocumentation(context, input) {
      await sleep(delay, context.signal);
      return simulateDocumentationReview(input);
    },
    async reviewMissionDescription(context) {
      await sleep(delay, context.signal);
      return { outcome: "approved", reason: "Simulated review: the edited description is accepted as written.", developerInstructions: "" };
    },
    async reviewFriction(context) {
      await sleep(delay, context.signal);
      return {
        leads: [1, 2, 3].map((index) => ({
          title: `Simulated lead ${index}`,
          friction: "Simulated friction: no real usage was analysed.",
          signals: ["Simulated signal from the digest"],
          improvement: "Simulated improvement: nothing was proposed by a real agent.",
        })),
      };
    },
    async suggestSkills(context, input) {
      await sleep(delay, context.signal);
      return {
        skills: [
          {
            title: "Simulated skill",
            content: "Simulated: no model read what was sent back.",
            reason: "Simulated suggestion: connect an AI model to get real ones.",
            missions: input.missions.slice(0, 2).map((mission) => mission.ref),
          },
        ],
      };
    },
    async design(context, input) {
      await sleep(delay, context.signal);
      return {
        userFlow: ["User opens the affected screen", "User completes the task in as few steps as possible", "User sees clear confirmation"],
        uiRequirements: ["Follow the existing design system", "Keyboard and screen-reader accessible", "Works at phone width"],
        notes: `Simulated design pass for Mission #${input.mission.number}: no mockups were produced.`,
      };
    },
    async develop(context, input) {
      await sleep(delay, context.signal);
      const number = 1000 + input.mission.number;
      const round = input.mission.corrections;
      return {
        mode: "completed",
        message: round > 0 ? `Applied ${input.feedback.length} correction${input.feedback.length === 1 ? "" : "s"} (simulated)` : "Implementation completed (simulated)",
        pullRequest: {
          number,
          url: "",
          branch: input.branch,
          title: input.mission.title,
          headSha: `sim-${input.mission.number}-${round}`,
          state: "open",
          draft: false,
          mergeable: true,
          behind: false,
          checks: "passing",
          files: input.pullRequest?.files.length ? input.pullRequest.files : simulatedFiles(input.spec, input.mission.number),
          simulated: true,
        },
      };
    },
    async validate(context, input) {
      await sleep(delay, context.signal);
      return {
        verdict: "pass",
        summary: `Simulated QA: ${input.spec.acceptanceCriteria.length} acceptance criteria assumed met. No tests were run.`,
        findings: [],
      };
    },
    async review(context) {
      await sleep(delay, context.signal);
      return { verdict: "approve", summary: "Simulated review: no code was read.", findings: [] };
    },
    async releaseNotes(context, input) {
      await sleep(delay, context.signal);
      return { notes: templateNotes(context.project, input) };
    },
    async coordinate(context, input) {
      await sleep(delay, context.signal);
      return simulateCoordination(input);
    },
    async explore(context, input) {
      await sleep(delay, context.signal);
      return simulateExploration(input);
    },
    async drawMockup(context, input) {
      await sleep(delay, context.signal);
      return simulateMockup(input.messages.filter((message) => message.author === "human").at(-1)?.content ?? input.brief);
    },
    async draftMission(context, input) {
      await sleep(delay, context.signal);
      return simulateMissionDraft(input);
    },
    async draftMarathonBrief(context, input) {
      await sleep(delay, context.signal);
      return simulateMarathonBrief(input);
    },
    async reviseMarathonSection(context, input) {
      await sleep(delay, context.signal);
      const current = input.sections.find((section) => section.key === input.key)?.body ?? "";
      return { body: `${current}\n\nSimulated revision: ${input.instruction.trim()}`.trim() };
    },
    async challengeMarathonBrief(context, input) {
      await sleep(delay, context.signal);
      const empty = input.sections.filter((section) => !section.body.trim()).map((section) => `Simulated finding: the ${section.title} section is empty.`);
      return { findings: empty };
    },
    async draftPlan(context, input) {
      await sleep(delay, context.signal);
      return simulatePlan(input);
    },
    async summarizeIdea(context, input) {
      await sleep(delay, context.signal);
      return simulateIdeaSummary(input);
    },
  };
}

function humanWords(input: Pick<ExplorationInput, "messages">): string {
  return input.messages
    .filter((message) => message.author === "human")
    .map((message) => message.content)
    .join("\n");
}

/** A question that asks what a screen would look like, in the languages Kairen's humans write in. */
const ASKS_FOR_MOCKUP = /\b(mock-?ups?|maquettes?|wireframes?|designs?|prototypes?)\b/i;
/** A question that asks for a deep analysis, in the same languages. */
const ASKS_FOR_ANALYSIS = /\b(analy[sz]es?|analysis|approfondie?|in depth|en profondeur)\b/i;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A placeholder screen, so the exploration shows where a real Explorer's mockup would go. */
export function simulateMockup(question: string): MockupDraft {
  const ask = question.replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    title: "Simulated mockup",
    width: 1280,
    height: 720,
    html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Simulated mockup</title>
<style>
body{margin:0;font-family:ui-sans-serif,system-ui,sans-serif;background:#f3f6fc;color:#101828}
main{box-sizing:border-box;width:1280px;height:720px;padding:40px;display:flex;flex-direction:column;gap:20px}
header{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border:1px solid #d6dbe6;border-radius:12px;background:#fff}
.grid{flex:1;display:grid;grid-template-columns:2fr 1fr;gap:20px}
.card{border:1px solid #d6dbe6;border-radius:16px;background:#fff;padding:20px;display:flex;flex-direction:column;gap:12px}
.bar{height:12px;border-radius:6px;background:#e6e9f0}
.note{font-size:14px;color:#5b6474}
</style>
</head>
<body>
<main>
<header><strong>Simulated mockup</strong><span class="note">no model drew this screen</span></header>
<div class="grid">
<section class="card"><h1 style="margin:0;font-size:20px">${escapeHtml(ask)}</h1><div class="bar" style="width:70%"></div><div class="bar" style="width:55%"></div><div class="bar" style="width:62%"></div></section>
<aside class="card"><div class="bar" style="width:40%"></div><div class="bar" style="width:80%"></div><div class="bar" style="width:65%"></div></aside>
</div>
<p class="note">Assign a Claude or OpenAI agent to the Product Design seat for a real mockup, drawn from the project's own styles.</p>
</main>
</body>
</html>`,
  };
}

/** Reads the files whose names share words with the question and says plainly that no model looked at them. */
export async function simulateExploration(input: ExplorationInput): Promise<ExplorationOutput> {
  const question = input.messages.at(-1)?.content ?? "";
  const areas = guessAreas(question, input.repositoryPaths).filter((path) => !path.endsWith("/"));
  // Called even with no guess: the files the question names are read regardless.
  const files = input.readFiles ? await input.readFiles(areas) : [];
  const read = files.map((file) => file.path);
  // A drawing is asked for only when a Product Design seat can draw one, an analysis only when Kairen's runner can run one.
  const mockup = input.canDraw === true && ASKS_FOR_MOCKUP.test(question);
  const analysis = input.canAnalyze === true && ASKS_FOR_ANALYSIS.test(question);
  const answer = [
    "Simulated answer: no model read this question.",
    read.length ? `Files that look related: ${read.map((path) => `\`${path}\``).join(", ")}.` : "No repository file looked related.",
    mockup ? "The mockup below is a placeholder: a real Product Design agent draws the screen from the project's own styles." : "",
    analysis ? "The deep analysis proposed below runs Claude Code on Kairen's runner for real, if you launch it." : "",
    "Assign a Claude or OpenAI agent to the Explorer seat for a real answer.",
  ]
    .filter(Boolean)
    .join("\n\n");
  const asked = question.replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    answer,
    files: read,
    ...(mockup ? { design: `The screen the question asks about: ${asked}` } : {}),
    ...(analysis ? { analysis: { question: asked, angles: read.slice(0, 3).map((path) => `What \`${path}\` does today`) } } : {}),
    title: input.messages.length <= 1 ? classifyRequest(question).title : undefined,
  };
}

function wordPairs(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.slice(1).map((word, index) => `${words[index]} ${word}`));
}

/** The conversation sentences that share no pair of consecutive words with the direction: what it leaves for later. */
function deferredByDirection(direction: string, conversation: string): string[] {
  const selected = wordPairs(direction);
  const sentences = conversation.match(/[^.!?\n]+[.!?]?/g) ?? [];
  return sentences
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter((sentence) => sentence && ![...wordPairs(sentence)].some((pair) => selected.has(pair)))
    .map((sentence) => `Deferred for later: ${sentence}`);
}

export function simulateMissionDraft(input: Pick<ExplorationInput, "messages" | "direction">): MissionDraftOutput {
  const direction = input.direction?.trim();
  const request = direction || humanWords(input) || "Build what the exploration discussed.";
  // A short request reads as a small, bounded change the agents can take all the way; anything longer keeps the human in the loop.
  const small = request.length <= 200;
  return {
    title: classifyRequest(request).title,
    request,
    acceptanceCriteria: criteriaFrom(request),
    impactedAreas: [],
    outOfScope: direction ? deferredByDirection(direction, humanWords(input)) : [],
    recommendedMode: small ? "autopilot" : "guided",
    modeRationale: small ? "Simulated advice: a short, bounded request the agents can take all the way." : "Simulated advice: a larger request, so you answer the agents' questions and approve the merge.",
  };
}

/** A fixed brief around the human's words, every section filled, said plainly to be no model's brief. */
export function simulateMarathonBrief(input: Pick<ExplorationInput, "messages" | "direction">): MarathonBriefOutput {
  const idea = (input.direction?.trim() || humanWords(input)).replace(/\s+/g, " ").trim() || "the work the exploration discussed";
  const gist = idea.length > 240 ? `${idea.slice(0, 239).trimEnd()}…` : idea;
  return {
    sections: [
      { key: "vision", body: `Simulated brief for: ${gist}` },
      { key: "current_state", body: "The repository as it is today." },
      { key: "scope", body: `- ${gist}` },
      { key: "out_of_scope", body: "- Anything the exploration left for later" },
      { key: "architecture", body: "The project's existing stack." },
      { key: "milestones", body: "### 1. Skeleton\n- The home page answers 200\n- Verify: `npm test`\n\n### 2. Main screen\n- The main screen lists the stored items\n- Verify: `npm test`" },
      { key: "definition_of_done", body: "- The home page answers 200\n- The main screen lists the stored items\n- `npm test` exits 0" },
      { key: "conventions", body: "The repository's own." },
      { key: "ci", body: "- `npm test`" },
      { key: "risks", body: "- A milestone too large for one run" },
    ],
  };
}

/** A fixed three-step MVP around the human's words: a foundation, then two slices built on it, said plainly to be no model's plan. */
export function simulatePlan(input: Pick<ExplorationInput, "messages" | "direction">): PlanDraftOutput {
  const idea = (input.direction?.trim() || humanWords(input)).replace(/\s+/g, " ").trim() || "the product the exploration discussed";
  const gist = idea.length > 240 ? `${idea.slice(0, 239).trimEnd()}…` : idea;
  return {
    summary: `Simulated plan for: ${gist}`,
    items: [
      { title: "Set up the app skeleton", request: `Create the application's skeleton for: ${gist}. A home page, the build and the CI.`, acceptanceCriteria: ["The home page answers 200", "CI runs lint, tests and build on every pull request"], dependsOn: [] },
      { title: "Build the main screen", request: `The main screen of: ${gist}.`, acceptanceCriteria: ["The main screen lists the items stored"], dependsOn: [1] },
      { title: "Add creating an item", request: `A form to create an item for: ${gist}.`, acceptanceCriteria: ["Submitting the form adds the item to the main screen"], dependsOn: [1, 2] },
    ],
  };
}

/** The human's first question, cut to a sentence or two, said plainly to be no model's summary. */
export function simulateIdeaSummary(input: Pick<ExplorationInput, "messages" | "direction">): IdeaSummaryOutput {
  const words = (input.direction?.trim() || humanWords(input)).replace(/\s+/g, " ").trim() || "An idea from an exploration.";
  const gist = words.length > 240 ? `${words.slice(0, 239).trimEnd()}…` : words;
  return { title: classifyRequest(words).title, summary: `Simulated summary: ${gist}` };
}

/** Kairen's own rules: template release notes, nothing else needs a provider. */
export function createRulesProvider(): AgentProvider {
  return {
    async releaseNotes(context, input) {
      return { notes: templateNotes(context.project, input) };
    },
  };
}
