import type { GatewayModelResponse, ModelGateway, StructuredOutputSpec } from "@/lib/council/providers";
import { errorMessage } from "@/lib/error-message";
import { agreedCriteria, uncoveredAgreedCriteria, uncoveredAgreedCriteriaNote, vagueCriteria, vagueCriteriaNote } from "../../acceptance-criteria";
import { missionModeAdvice } from "../../autopilot";
import { MARATHON_FINDINGS, MARATHON_SECTION_CHARS } from "../../domain/marathon";
import { MOCKUP_HTML_CHARS, MOCKUP_TITLE_CHARS, type MockupDraft, normalizeMockup } from "../../domain/mockups";
import { errorText, type RefinementCallPurpose, type RefinementDiagnostics, refinementFailureKind, type RefinementStepLog } from "../../domain/run-diagnostics";
import type { AgentEffort } from "../../domain/types";
import type { ModelCallUsage } from "../../usage";
import { type AgentCallContext, type AgentProvider, type AuditInput, type BacklogAssessInput, type BusinessCoachInput, type CoordinationInput, type CoordinationOutput, type DeliverableProposalInput, type DeliverableProposalOutput, type DescriptionReviewOutput, type DesignInput, type DesignOutput, type ExplorationInput, type ExplorationOutput, EXPLORER_IMAGES, EXPLORER_MORE_FILES, type FlagAdditionProposalInput, type FlagAdditionProposalOutput, type FlagGroupingProposalInput, type FlagGroupingProposalOutput, type IdeaSummaryOutput, type LaunchQuestionOutput, type MarathonBriefOutput, type MissionDraftOutput, type MockupInput, parseDescriptionReview, parseLaunchQuestion, type PlanDraftOutput, type QaOutput, type RefinementInput, type RefinementOutput, type ReleaseNotesInput, type RepositoryFile, type ReviewOutput } from "../contracts";
import { escalationModel, isUnusableAnswer } from "../escalation";
import { withSeatInstructions } from "../seat-instructions";
import { AUDIT_SCHEMA, auditPrompt, CISO_SYSTEM, DPO_SYSTEM, parseAudit } from "./audits";
import { BACKLOG_ASSESS_SCHEMA, BACKLOG_ASSESS_SYSTEM, BACKLOG_GROOM_SCHEMA, BACKLOG_GROOM_SYSTEM, backlogAssessPrompt, backlogGroomPrompt, parseBacklogAssess, parseBacklogGroom } from "./backlog";
import { BUSINESS_COACH_SCHEMA, BUSINESS_COACH_SYSTEM, businessCoachPrompt, FRICTION_REVIEW_SCHEMA, FRICTION_REVIEW_SYSTEM, frictionReviewPrompt, LAUNCH_QUESTION_SCHEMA, LAUNCH_QUESTION_SYSTEM, launchQuestionPrompt, parseBusinessCoach, parseFrictionReview, parseSkillSuggestions, SKILL_SUGGESTION_SCHEMA, SKILL_SUGGESTION_SYSTEM, skillSuggestionPrompt } from "./business";
import { COORDINATION_SCHEMA, coordinationPrompt, COORDINATOR_SYSTEM, parseCoordination } from "./coordinator";
import { DOCUMENTATION_REVIEW_SCHEMA, DOCUMENTATION_REVIEW_SYSTEM, documentationReviewPrompt, parseDocumentationReview } from "./documentation-review";
import { answerSchema, briefSections, conversationSection, directionSection, dossierSection, EXPLORER_ANALYSIS_RULE, EXPLORER_EMPTY_ANSWER_RETRY, EXPLORER_FALLBACK_SOURCES, EXPLORER_MAX_FILES, EXPLORER_MAX_IMPORTS, EXPLORER_MAX_SOURCES, EXPLORER_MOCKUP_SYSTEM, EXPLORER_MOCKUP_TIMEOUT_MS, EXPLORER_MORE_FILES_SYSTEM, EXPLORER_PARTIAL_LAYOUT, EXPLORER_RESEARCH_SYSTEM, EXPLORER_RESEARCH_TIMEOUT_MS, EXPLORER_SYSTEM, EXPLORER_UNBLOCK_RULE, EXPLORER_WEB_SEARCHES, explorerPlanSystem, IDEA_SUMMARY_SCHEMA, IDEA_SUMMARY_SYSTEM, imagesSection, latestMockup, MARATHON_BRIEF_SCHEMA, MARATHON_BRIEF_SYSTEM, MARATHON_CHALLENGE_SYSTEM, MARATHON_OUTPUT_TOKENS, MARATHON_REVISION_SYSTEM, MISSION_DRAFT_SCHEMA, MISSION_DRAFT_SYSTEM, missionsSection, MOCKUP_SCHEMA, MORE_FILES_SCHEMA, MVP_PLAN_OUTPUT_TOKENS, MVP_PLAN_SCHEMA, MVP_PLAN_SYSTEM, parseMvpPlan, parsePlan, planSchema, previousMockupSection, rejectsImages, repositoryFilesSection, researchSection, type WebResearch } from "./explorer";
import { attachmentsSection, DESCRIPTION_REVIEW_SCHEMA, DESCRIPTION_REVIEW_SYSTEM, descriptionReviewPrompt, designSkillsSection, designSystemSection, parseRefinement, PRODUCT_OWNER_SYSTEM, projectContext, REFINEMENT_SCHEMA, refinementPrompt, refinementStableSections, SPLIT_AGAIN } from "./product-owner";
import { AgentOutputError, list, object, optionalList, optionalText, record, string, strings, text } from "./shared";
import { DELIVERABLE_PROPOSAL_SCHEMA, DELIVERABLE_PROPOSAL_SYSTEM, deliverableProposalPrompt, DESIGN_SCHEMA, DESIGN_SYSTEM, FLAG_ADDITION_SCHEMA, FLAG_ADDITION_SYSTEM, FLAG_GROUPING_SCHEMA, FLAG_GROUPING_SYSTEM, flagAdditionPrompt, flagGroupingPrompt, parseQaOutput, parseReviewOutput, QA_SCHEMA, QA_SYSTEM, RELEASE_GROUPED_SYSTEM, RELEASE_SCHEMA, RELEASE_SYSTEM, REVIEW_SCHEMA, REVIEW_SYSTEM, validationPrompt } from "./validation-and-release";

/** Calls the models for every role. */

export interface LanguageModelProviderOptions {
  maxOutputTokens?: number;
  timeoutMs?: number;
  /** Web searches the Explorer may run for one answer (`EXPLORER_WEB_SEARCHES` by default); 0 keeps it off the web. */
  explorerWebSearches?: number;
}

/**
 * Thinking draws on the same output ceiling as the answer, so a seat that
 * asks for effort gets room for it; the ceiling is a limit, not a spend.
 */
const EFFORT_OUTPUT_FLOOR: Record<AgentEffort, number> = { low: 8000, medium: 12000, high: 16000 };

/**
 * The Product Owner's refinement: a full spec, up to five split parts with
 * their own criteria, and the thinking behind them. At the 16 000 high-effort
 * floor a long request was cut off before the answer closed.
 */
const REFINEMENT_OUTPUT_TOKENS = 32_000;

/** The refinement's calls, in order: the first answer, once more on vague or missing criteria, once more to split a large mission. */
async function refineWith(input: RefinementInput, prompt: string, ask: (user: string, purpose: RefinementCallPurpose) => Promise<RefinementOutput>): Promise<RefinementOutput> {
  const first = await ask(prompt, "first");
  // Vague criteria give QA and review nothing to cite: asking once again costs far less than the correction rounds they lead to.
  const settled = first.questions.length === 0 && !first.duplicateOf;
  const vague = settled ? vagueCriteria(first.spec.acceptanceCriteria) : [];
  // An agreed criterion the specification drops never reaches the developer, QA or review: one more call to put it back.
  const uncovered = settled ? uncoveredAgreedCriteria(agreedCriteria(input.mission.request), first.agreedCriteria ?? [], first.spec.acceptanceCriteria.length) : [];
  const notes = [vague.length ? vagueCriteriaNote(vague) : "", uncovered.length ? uncoveredAgreedCriteriaNote(uncovered) : ""].filter(Boolean);
  const output = notes.length ? await ask([prompt, ...notes].join("\n\n"), "criteria_retry") : first;
  // A large mission is one developer run cut off at its limit and another round to finish it: asking again costs a fraction of that.
  if (output.spec.size !== "large" || output.split || output.questions.length > 0 || output.duplicateOf || input.splitAnswered) return output;
  const again = await ask(`${prompt}\n\n${SPLIT_AGAIN}`, "split_again");
  return again.split ? again : output;
}

/**
 * The step-level diagnostics of one refinement (prompt_built, model_called,
 * output_parsed, validation; the orchestrator adds stored), handed to
 * `context.diagnostics` whether it succeeds or fails. The validator runs
 * inside the gateway once the JSON parsed, so seeing it run tells a response
 * that is not JSON (`output_format`) from one with a rejected field
 * (`schema`). Recording never throws, and never changes what refine returns
 * or throws.
 */
function refinementTrace(context: AgentCallContext, input: RefinementInput) {
  const log: RefinementDiagnostics = {
    kind: "product_owner_diagnostics",
    version: 1,
    ...(context.model ? { model: context.model } : {}),
    attempt: context.diagnostics?.attempt ?? 1,
    missionNumber: input.mission.number,
    status: "succeeded",
    steps: [],
  };
  let calls = 0;
  const add = (entry: Omit<RefinementStepLog, "at">): RefinementStepLog | undefined => {
    try {
      const step = { ...entry, at: new Date().toISOString() };
      log.steps.push(step);
      if (entry.status === "failed") {
        log.status = "failed";
        log.failureKind = entry.failureKind;
      }
      return step;
    } catch {
      return undefined;
    }
  };
  return {
    prompt(build: () => string): string {
      try {
        const prompt = build();
        add({ step: "prompt_built", status: "ok", detail: `${prompt.length} characters` });
        return prompt;
      } catch (error) {
        add({ step: "prompt_built", status: "failed", failureKind: "other", error: errorText(error) });
        throw error;
      }
    },

    async call(purpose: RefinementCallPurpose, run: (validate: (value: unknown) => RefinementOutput, onUsage: (usage: ModelCallUsage) => void) => Promise<RefinementOutput>): Promise<RefinementOutput> {
      const call = (calls += 1);
      const tokens = { inputTokens: 0, outputTokens: 0, seen: false };
      let answered: RefinementStepLog | undefined;
      let rejected = false;
      const onUsage = (usage: ModelCallUsage) => {
        tokens.inputTokens += usage.inputTokens ?? 0;
        tokens.outputTokens += usage.outputTokens ?? 0;
        tokens.seen = true;
        context.onUsage?.(usage);
      };
      const validate = (value: unknown): RefinementOutput => {
        if (!answered) {
          answered = add({ step: "model_called", status: "ok", call, purpose });
          add({ step: "output_parsed", status: "ok", call, purpose });
        }
        try {
          const output = parseRefinement(value);
          add({ step: "validation", status: "ok", call, purpose, detail: `${output.spec.acceptanceCriteria.length} acceptance criteria` });
          return output;
        } catch (error) {
          rejected = true;
          add({ step: "validation", status: "failed", call, purpose, failureKind: "schema", error: errorText(error) });
          throw error;
        }
      };
      try {
        return await run(validate, onUsage);
      } catch (error) {
        if (!rejected) {
          const failureKind = refinementFailureKind(error);
          if (answered) add({ step: "model_called", status: "failed", call, purpose, failureKind, error: errorText(error) });
          else if (failureKind === "output_format") {
            answered = add({ step: "model_called", status: "ok", call, purpose });
            add({ step: "output_parsed", status: "failed", call, purpose, failureKind, error: errorText(error) });
          } else add({ step: "model_called", status: "failed", call, purpose, failureKind, error: errorText(error) });
        }
        throw error;
      } finally {
        if (answered && tokens.seen) Object.assign(answered, { inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens });
      }
    },

    /** A failure no step recorded (the checks between calls): the run still reads as failed. */
    failed(error: unknown): void {
      if (log.status !== "failed") add({ step: "validation", status: "failed", failureKind: refinementFailureKind(error), error: errorText(error) });
    },

    report(): void {
      try {
        context.diagnostics?.onLog(log);
      } catch {
        // Diagnostics are an aid: losing them never fails the refinement.
      }
    },
  };
}

export function createLanguageModelProvider(gateway: ModelGateway, options: LanguageModelProviderOptions = {}): AgentProvider {
  const explorerWebSearches = Math.max(0, Math.trunc(options.explorerWebSearches ?? EXPLORER_WEB_SEARCHES));

  async function invoke<T>(
    context: AgentCallContext,
    request: {
      system: string;
      user: string;
      response?: StructuredOutputSpec<T>;
      maxOutputTokens?: number;
      timeoutMs?: number;
      webSearch?: { maxSearches: number };
      images?: readonly string[];
      /** The prompt shows the brief and knowledge itself: the context leaves them out. */
      withoutDocuments?: boolean;
      /** Stable sections appended to the project context, so they sit in its cached prefix rather than in the request. */
      contextSuffix?: string;
      /** Marks the context for prompt caching on every call (`ModelRequest.cacheContext`). */
      cacheContext?: boolean;
    },
  ): Promise<GatewayModelResponse<T>> {
    if (!context.model) throw new AgentOutputError("No model is configured for this agent");
    // A model that takes no effort level would reject the call; it runs at its default instead.
    const effort = context.assignment.effort && gateway.registryFor(context.project.ownerId).get(context.model)?.capabilities.reasoningEffort ? context.assignment.effort : undefined;
    const ceiling = request.maxOutputTokens ?? options.maxOutputTokens ?? 4000;
    const ask = (model: string, escalatedFrom?: string) => gateway.invoke<T>(model, {
      system: withSeatInstructions(request.system, context.assignment),
      context: [projectContext(context, !request.withoutDocuments), request.contextSuffix].filter(Boolean).join("\n\n"),
      user: request.user,
      ...(request.cacheContext ? { cacheContext: true } : {}),
      response: request.response,
      webSearch: request.webSearch,
      ...(request.images?.length ? { images: request.images } : {}),
      reasoningEffort: effort,
      maxOutputTokens: effort ? Math.max(ceiling, EFFORT_OUTPUT_FLOOR[effort]) : ceiling,
      timeoutMs: request.timeoutMs ?? options.timeoutMs ?? 240_000,
      signal: context.signal,
      trace: { ownerId: context.project.ownerId, projectId: context.project.id, role: context.assignment.role, ...(escalatedFrom ? { escalatedFrom } : {}) },
      onAttempt: ({ response, error }) => {
        // An attempt counts once billed: its answer, or the tokens of an unusable one.
        const billed = response ? { provider: response.provider, model: response.model, ...response.usage } : error?.usage && error.provider && error.model ? { provider: error.provider, model: error.model, ...error.usage } : undefined;
        if (!billed) return;
        const { provider, model, inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens } = billed;
        context.onUsage?.({ provider, model, inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens, webSearches: response?.usage.webSearches });
      },
    });
    try {
      return await ask(context.model);
    } catch (error) {
      const stronger = isUnusableAnswer(error) && !context.signal?.aborted ? escalationModel(gateway.registryFor(context.project.ownerId), context.model) : undefined;
      if (!stronger) throw error;
      return ask(stronger, context.model);
    }
  }

  async function call<T>(context: AgentCallContext, system: string, user: string, response: StructuredOutputSpec<T>, maxOutputTokens?: number, images?: readonly string[]): Promise<T> {
    return (await invoke(context, { system, user, response, maxOutputTokens, images })).output;
  }

  /** The web research the plan asked for. A search that fails leaves the answer to say so, rather than failing it. */
  async function researchWeb(context: AgentCallContext, input: ExplorationInput, brief: string): Promise<WebResearch> {
    const question = input.messages.filter((message) => message.author === "human").at(-1)?.content ?? "";
    try {
      const response = await invoke<string>(context, {
        system: EXPLORER_RESEARCH_SYSTEM,
        user: [`## The human's question\n${question}`, `## Research brief\n${brief}`].join("\n\n"),
        webSearch: { maxSearches: explorerWebSearches },
        maxOutputTokens: 4000,
        timeoutMs: EXPLORER_RESEARCH_TIMEOUT_MS,
      });
      return { brief, notes: response.output.trim().slice(0, 12_000), sources: (response.sources ?? []).slice(0, EXPLORER_MAX_SOURCES) };
    } catch (error) {
      if (context.signal?.aborted) throw error;
      return { brief, notes: "", sources: [], failure: errorMessage(error) };
    }
  }

  /** Product Design draws the mockup the Explorer promised, after the answer so it follows the answer's choices. */
  async function drawMockup(context: AgentCallContext, input: MockupInput): Promise<MockupDraft> {
    const response = await invoke<MockupDraft>(context, {
      system: EXPLORER_MOCKUP_SYSTEM,
      user: [
        `## Mockup brief\n${input.brief}`,
        repositoryFilesSection(input.files, true),
        designSystemSection(input.designSystem, "mockup"),
        designSkillsSection(input.skills),
        previousMockupSection(latestMockup(input)),
        `## The Explorer's answer\n${input.answer}`,
        conversationSection(input),
      ]
        .filter(Boolean)
        .join("\n\n"),
      response: {
        name: "exploration_mockup",
        schema: MOCKUP_SCHEMA,
        validate: (value) => {
          const source = record(value);
          const mockup = normalizeMockup({ title: text(source, "title", MOCKUP_TITLE_CHARS), html: text(source, "html", MOCKUP_HTML_CHARS), width: source.width as number, height: source.height as number });
          if (!mockup) throw new AgentOutputError("html: empty");
          return mockup;
        },
      },
      maxOutputTokens: 20_000,
      timeoutMs: EXPLORER_MOCKUP_TIMEOUT_MS,
    });
    return response.output;
  }

  /**
   * The second pass: the Explorer picks, among the files the first read
   * imports, those it still needs, seeing their paths only, and they are
   * read after the first. A choice that fails leaves the first read alone.
   */
  async function readImports(context: AgentCallContext, input: ExplorationInput, conversation: string, first: RepositoryFile[]): Promise<RepositoryFile[]> {
    if (!input.importedPaths || !input.readMoreFiles || !first.length) return first;
    const candidates = input.importedPaths(first).slice(0, EXPLORER_MAX_IMPORTS);
    if (!candidates.length) return first;
    const offered = new Set(candidates);
    let chosen: string[];
    try {
      chosen = (
        await call(
          context,
          EXPLORER_MORE_FILES_SYSTEM,
          [conversation, `## Files read\n${first.map((file) => file.path).join("\n")}`, `## Files they import, not read\n${candidates.join("\n")}`].join("\n\n"),
          {
            name: "exploration_more_files",
            schema: MORE_FILES_SCHEMA,
            validate: (value) => [...new Set(list(record(value), "files", EXPLORER_MORE_FILES * 2).filter((path) => offered.has(path)))].slice(0, EXPLORER_MORE_FILES),
          },
          1000,
        )
      );
    } catch (error) {
      if (context.signal?.aborted) throw error;
      return first;
    }
    if (!chosen.length) return first;
    return [...first, ...(await input.readMoreFiles(chosen))];
  }

  async function explore(context: AgentCallContext, input: ExplorationInput): Promise<ExplorationOutput> {
    const conversation = conversationSection(input);
    const repository = Boolean(input.readFiles && input.repositoryPaths.length);
    const web = explorerWebSearches > 0;
    const draw = input.canDraw === true;
    // The plan says what to read, what to look up, and whether the human asked for a screen Product Design should draw.
    const known = new Set(repository ? input.repositoryPaths : []);
    const partial = repository && Boolean(input.repositoryPathsTruncated);
    // The file choice and the answer both look at the images; once the provider refuses them, both go on without.
    const images = (input.images ?? []).slice(0, EXPLORER_IMAGES);
    let rejected: string | undefined;
    const seeing = async <T>(run: (section: string, urls: string[]) => Promise<T>): Promise<T> => {
      if (images.length && rejected === undefined) {
        try {
          return await run(imagesSection(images), images.map((image) => image.url));
        } catch (error) {
          if (!rejectsImages(error)) throw error;
          rejected = error.message.slice(0, 300);
        }
      }
      return run(imagesSection(images, rejected), []);
    };
    const plan = await seeing((section, urls) =>
      call(
        context,
        explorerPlanSystem(web, draw),
        [dossierSection(input), conversation, section, `## Repository layout${partial ? `\n${EXPLORER_PARTIAL_LAYOUT}` : ""}\n${repository ? input.repositoryPaths.join("\n") : "(no repository is connected)"}`].filter(Boolean).join("\n\n"),
        { name: "exploration_plan", schema: planSchema(web, draw), validate: (value) => parsePlan(value, known, web, draw) },
        2000,
        urls,
      ),
    );
    // The files and the web are read side by side; with no file chosen, `readFiles` still reads those the question names.
    const [files, research] = await Promise.all([
      input.readFiles ? input.readFiles(plan.files).then((first) => readImports(context, input, conversation, first)) : Promise.resolve([]),
      plan.research ? researchWeb(context, input, plan.research) : Promise.resolve(undefined),
    ]);
    const read = new Set(files.map((file) => file.path));
    const pages = new Map((research?.sources ?? []).map((page) => [page.url, page]));
    const repositorySection = [repositoryFilesSection(files, Boolean(input.readFiles)), partial ? EXPLORER_PARTIAL_LAYOUT : ""].filter(Boolean).join("\n\n");
    const mockupSection = plan.design
      ? `## Mockup\nProduct Design will draw a mockup of this screen right after your answer, shown under it: ${plan.design}\nDescribe the design choices it must follow in a collapsed section of your answer — layout, hierarchy, sections, states — and refer to "the mockup below" in the key points. Do not write the mockup's HTML in the answer.`
      : "";
    const analyze = input.canAnalyze === true;
    const unblock = input.unblockPlan === true && Boolean(input.dossier);
    // A model that returns an empty answer (seen with Claude when a mockup is promised) gets one more try, told so; a second empty one fails.
    const answerOnce = (last: boolean) => seeing((section, urls) =>
      call(
        context,
        `${EXPLORER_SYSTEM}${analyze ? EXPLORER_ANALYSIS_RULE : ""}${unblock ? EXPLORER_UNBLOCK_RULE : ""}`,
        [missionsSection(input), dossierSection(input), repositorySection, research ? researchSection(research) : "", mockupSection, conversation, section, last ? EXPLORER_EMPTY_ANSWER_RETRY : ""].filter(Boolean).join("\n\n"),
        {
          name: "exploration_answer",
          schema: answerSchema(analyze, unblock),
          validate: (value) => {
            const source = record(value);
            const answerText = text(source, "answer", 12_000);
            if (!answerText && last) throw new AgentOutputError("answer: empty");
            // Optional: a proposal the model leaves out, or gets wrong, is no reason to lose the answer.
            const proposed = analyze && source.analysis && typeof source.analysis === "object" && !Array.isArray(source.analysis) ? (source.analysis as Record<string, unknown>) : {};
            const question = optionalText(proposed, "question");
            return {
              answer: answerText,
              ...(question ? { analysis: { question, angles: optionalList(proposed, "angles").slice(0, 8) } } : {}),
              // Raw: `parseUnblockPlan` checks it strictly, and a plan it rejects is no reason to lose the answer.
              ...(unblock && source.unblockPlan !== undefined ? { unblockPlan: source.unblockPlan } : {}),
              files: list(source, "files", EXPLORER_MAX_FILES + EXPLORER_MORE_FILES).filter((path) => read.has(path)),
              sources: [...new Set(list(source, "sources", EXPLORER_MAX_SOURCES))].flatMap((url) => pages.get(url) ?? []),
              title: "",
            };
          },
        },
        6000,
        urls,
      ),
    );
    const first = await answerOnce(false);
    const answer = first.answer ? first : await answerOnce(true);
    // What the answer names, else what was read for it (the pages cited by the research first): the human sees what the answer rests on.
    const cited = answer.sources.length ? answer.sources : [...pages.values()].slice(0, EXPLORER_FALLBACK_SOURCES);
    // Whatever the model wrote, the human learns the images were not seen.
    const unseen = rejected === undefined ? "" : `\n\n*The images could not be shown to the model (${rejected}): this answer does not take them into account.*`;
    return {
      answer: `${answer.answer}${unseen}`,
      ...(answer.analysis ? { analysis: answer.analysis } : {}),
      ...(answer.unblockPlan !== undefined ? { unblockPlan: answer.unblockPlan } : {}),
      files: answer.files.length ? answer.files : [...read],
      ...(cited.length ? { sources: cited } : {}),
      ...(plan.design ? { design: plan.design } : {}),
      title: plan.title || undefined,
    };
  }

  return {
    explore,
    drawMockup,

    draftMission: (context, input) =>
      call<MissionDraftOutput>(context, MISSION_DRAFT_SYSTEM, [missionsSection(input), previousMockupSection(latestMockup(input)), conversationSection(input), directionSection(input, "mission")].filter(Boolean).join("\n\n"), {
        name: "mission_draft",
        schema: MISSION_DRAFT_SCHEMA,
        validate: (value) => {
          const source = record(value);
          const request = source.request;
          if (typeof request !== "string") throw new AgentOutputError("request: expected a string");
          if (!request.trim()) throw new AgentOutputError("request: empty");
          return {
            title: text(source, "title", 120),
            request,
            acceptanceCriteria: list(source, "acceptanceCriteria"),
            impactedAreas: list(source, "impactedAreas", 10),
            outOfScope: list(source, "outOfScope", 8),
            ...missionModeAdvice(source),
          };
        },
      }),

    draftPlan: (context, input) =>
      call<PlanDraftOutput>(context, MVP_PLAN_SYSTEM, [missionsSection(input), previousMockupSection(latestMockup(input)), conversationSection(input), directionSection(input, "plan")].filter(Boolean).join("\n\n"), {
        name: "mvp_plan",
        schema: MVP_PLAN_SCHEMA,
        validate: parseMvpPlan,
      }, Math.max(options.maxOutputTokens ?? 0, MVP_PLAN_OUTPUT_TOKENS)),

    draftMarathonBrief: (context, input) =>
      call<MarathonBriefOutput>(
        context,
        MARATHON_BRIEF_SYSTEM,
        [
          `## Repository layout\n${input.repositoryPaths.length ? input.repositoryPaths.slice(0, 400).join("\n") : "(empty repository)"}`,
          missionsSection(input),
          previousMockupSection(latestMockup(input)),
          conversationSection(input),
          directionSection(input, "plan"),
        ]
          .filter(Boolean)
          .join("\n\n"),
        {
          name: "marathon_brief",
          schema: MARATHON_BRIEF_SCHEMA,
          validate: (value) => {
            const source = record(value);
            if (!Array.isArray(source.sections)) throw new AgentOutputError("sections: expected an array");
            const sections = source.sections.map((entry) => {
              const section = record(entry);
              return { key: text(section, "key", 40), body: text(section, "body", MARATHON_SECTION_CHARS) };
            });
            if (!sections.some((section) => section.body)) throw new AgentOutputError("sections: all empty");
            return { sections };
          },
        },
        Math.max(options.maxOutputTokens ?? 0, MARATHON_OUTPUT_TOKENS),
      ),

    reviseMarathonSection: (context, input) =>
      call<{ body: string }>(
        context,
        MARATHON_REVISION_SYSTEM,
        [`## The brief (Exploration #${input.exploration.number})`, briefSections(input), `## Section to rewrite\n${input.key}`, `## Owner's instruction\n${input.instruction}`].join("\n\n"),
        {
          name: "marathon_section",
          schema: object({ body: string }),
          validate: (value) => {
            const body = text(record(value), "body", MARATHON_SECTION_CHARS);
            if (!body) throw new AgentOutputError("body: empty");
            return { body };
          },
        },
        Math.max(options.maxOutputTokens ?? 0, 8000),
      ),

    challengeMarathonBrief: (context, input) =>
      call<{ findings: string[] }>(context, MARATHON_CHALLENGE_SYSTEM, [`## The brief (Exploration #${input.exploration.number})`, briefSections(input)].join("\n\n"), {
        name: "marathon_challenge",
        schema: object({ findings: strings }),
        validate: (value) => ({ findings: list(record(value), "findings", MARATHON_FINDINGS) }),
      }),

    summarizeIdea: (context, input) =>
      call<IdeaSummaryOutput>(context, IDEA_SUMMARY_SYSTEM, [conversationSection(input), directionSection(input, "idea")].filter(Boolean).join("\n\n"), {
        name: "idea_summary",
        schema: IDEA_SUMMARY_SCHEMA,
        validate: (value) => {
          const source = record(value);
          const summary = text(source, "summary", 1200);
          if (!summary) throw new AgentOutputError("summary: empty");
          return { title: text(source, "title", 120), summary };
        },
      }),

    async refine(context, input) {
      const trace = refinementTrace(context, input);
      try {
        const prompt = trace.prompt(() => refinementPrompt(input));
        const stable = refinementStableSections(input);
        const ceiling = Math.max(options.maxOutputTokens ?? 0, REFINEMENT_OUTPUT_TOKENS);
        const ask = (user: string, purpose: RefinementCallPurpose) =>
          trace.call(purpose, async (validate, onUsage) => {
            const request = { system: PRODUCT_OWNER_SYSTEM, user, response: { name: "mission_refinement", schema: REFINEMENT_SCHEMA, validate }, maxOutputTokens: ceiling, contextSuffix: stable, cacheContext: true };
            return (await invoke({ ...context, onUsage }, request)).output;
          });
        return await refineWith(input, prompt, ask);
      } catch (error) {
        trace.failed(error);
        throw error;
      } finally {
        trace.report();
      }
    },

    launchQuestion: (context, input) =>
      call<LaunchQuestionOutput>(context, LAUNCH_QUESTION_SYSTEM, launchQuestionPrompt(input), { name: "launch_question", schema: LAUNCH_QUESTION_SCHEMA, validate: parseLaunchQuestion }),

    reviewProjectDocumentation: async (context, input) =>
      (
        await invoke(context, {
          system: DOCUMENTATION_REVIEW_SYSTEM,
          user: documentationReviewPrompt(input),
          response: { name: "documentation_review", schema: DOCUMENTATION_REVIEW_SCHEMA, validate: (value) => parseDocumentationReview(value, input) },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 8000),
          withoutDocuments: true,
        })
      ).output,

    reviewMissionDescription: (context, input) =>
      call<DescriptionReviewOutput>(context, DESCRIPTION_REVIEW_SYSTEM, descriptionReviewPrompt(input), {
        name: "description_review",
        schema: DESCRIPTION_REVIEW_SCHEMA,
        validate: (value) => {
          try {
            return parseDescriptionReview(value);
          } catch (error) {
            throw new AgentOutputError(errorMessage(error));
          }
        },
      }),

    groomBacklog: async (context, input) =>
      (
        await invoke(context, {
          system: BACKLOG_GROOM_SYSTEM,
          user: backlogGroomPrompt(input),
          response: { name: "backlog_grooming", schema: BACKLOG_GROOM_SCHEMA, validate: (value) => parseBacklogGroom(value, input) },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 8000),
          withoutDocuments: true,
        })
      ).output,

    reviewFriction: async (context, input) =>
      (
        await invoke(context, {
          system: FRICTION_REVIEW_SYSTEM,
          user: frictionReviewPrompt(input),
          response: { name: "friction_review", schema: FRICTION_REVIEW_SCHEMA, validate: parseFrictionReview },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 4000),
          withoutDocuments: true,
        })
      ).output,

    suggestSkills: async (context, input) =>
      (
        await invoke(context, {
          system: SKILL_SUGGESTION_SYSTEM,
          user: skillSuggestionPrompt(input),
          response: { name: "skill_suggestions", schema: SKILL_SUGGESTION_SCHEMA, validate: parseSkillSuggestions },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 4000),
          withoutDocuments: true,
        })
      ).output,

    design: (context, input: DesignInput) =>
      call<DesignOutput>(
        context,
        DESIGN_SYSTEM,
        [
          `## Mission #${input.mission.number}: ${input.mission.title}`,
          input.mission.request,
          attachmentsSection(input.mission.attachments),
          `## Specification\n${input.spec.summary}`,
          `## Acceptance criteria\n${input.spec.acceptanceCriteria.map((c) => `- ${c}`).join("\n")}`,
          designSystemSection(input.designSystem, "specify"),
          designSkillsSection(input.skills),
        ]
          .filter(Boolean)
          .join("\n\n"),
        {
          name: "design_specification",
          schema: DESIGN_SCHEMA,
          validate: (value) => {
            const source = record(value);
            return { userFlow: list(source, "userFlow"), uiRequirements: list(source, "uiRequirements"), notes: text(source, "notes") };
          },
        },
      ),

    validate: (context, input) =>
      call<QaOutput>(context, QA_SYSTEM, validationPrompt(input), {
        name: "qa_verdict",
        schema: QA_SCHEMA,
        validate: parseQaOutput,
      }),

    review: (context, input) =>
      call<ReviewOutput>(context, REVIEW_SYSTEM, validationPrompt(input), {
        name: "code_review",
        schema: REVIEW_SCHEMA,
        validate: parseReviewOutput,
      }),

    releaseNotes: (context, input: ReleaseNotesInput) =>
      call(
        context,
        input.completedDeliverables ? RELEASE_GROUPED_SYSTEM : RELEASE_SYSTEM,
        [
          `## Release ${input.release.version}`,
          ...(input.completedDeliverables
            ? ["Completed deliverables (JSON):", JSON.stringify(input.completedDeliverables.map((deliverable) => ({ name: deliverable.name, summary: deliverable.summary })), null, 2)]
            : []),
          "Missions (JSON; `deliverable` is null for a mission outside any deliverable):",
          JSON.stringify(
            input.missions.map((mission) => ({ type: mission.type, title: mission.title, summary: mission.spec?.summary ?? mission.request, deliverable: mission.deliverableName ?? null })),
            null,
            2,
          ),
        ].join("\n\n"),
        { name: "release_notes", schema: RELEASE_SCHEMA, validate: (value) => ({ notes: text(record(value), "notes", 8000) }) },
      ),

    proposeDeliverables: (context, input: DeliverableProposalInput) =>
      call<DeliverableProposalOutput>(context, DELIVERABLE_PROPOSAL_SYSTEM, deliverableProposalPrompt(input), {
        name: "deliverable_proposal",
        schema: DELIVERABLE_PROPOSAL_SCHEMA,
        // Shape only: Kairen's parser (deliverables.ts) judges the content and rejects the proposal whole; it also drops a release flag proposal that does not qualify.
        validate: (value) => {
          const source = record(value);
          if (!Array.isArray(source.deliverables)) throw new AgentOutputError("deliverables: expected an array");
          return { deliverables: source.deliverables as DeliverableProposalOutput["deliverables"] };
        },
      }),

    proposeFlagGroupings: (context, input: FlagGroupingProposalInput) =>
      call<FlagGroupingProposalOutput>(context, FLAG_GROUPING_SYSTEM, flagGroupingPrompt(input), {
        name: "flag_grouping_proposal",
        schema: FLAG_GROUPING_SCHEMA,
        // Shape only: Kairen's parser (flag-groups.ts) judges the content and rejects the proposal whole.
        validate: (value) => {
          const source = record(value);
          if (!Array.isArray(source.groups)) throw new AgentOutputError("groups: expected an array");
          return { groups: source.groups as FlagGroupingProposalOutput["groups"], rationale: typeof source.rationale === "string" ? source.rationale : "" };
        },
      }),

    proposeFlagAdditions: (context, input: FlagAdditionProposalInput) =>
      call<FlagAdditionProposalOutput>(context, FLAG_ADDITION_SYSTEM, flagAdditionPrompt(input), {
        name: "flag_addition_proposal",
        schema: FLAG_ADDITION_SCHEMA,
        // Shape only: Kairen's parser (flag-additions.ts) judges the content and rejects the proposal whole.
        validate: (value) => {
          const source = record(value);
          if (!Array.isArray(source.changes)) throw new AgentOutputError("changes: expected an array");
          return { changes: source.changes as FlagAdditionProposalOutput["changes"], rationale: typeof source.rationale === "string" ? source.rationale : "" };
        },
      }),

    coach: async (context, input: BusinessCoachInput) =>
      (
        await invoke(context, {
          system: BUSINESS_COACH_SYSTEM,
          user: businessCoachPrompt(input),
          response: { name: "business_coach", schema: BUSINESS_COACH_SCHEMA, validate: parseBusinessCoach },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 6000),
          withoutDocuments: true,
        })
      ).output,

    assessBacklog: async (context, input: BacklogAssessInput) =>
      (
        await invoke(context, {
          system: BACKLOG_ASSESS_SYSTEM,
          user: backlogAssessPrompt(input),
          response: { name: "backlog_assessment", schema: BACKLOG_ASSESS_SCHEMA, validate: parseBacklogAssess },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 6000),
          withoutDocuments: true,
        })
      ).output,

    auditSecurity: async (context, input: AuditInput) =>
      (
        await invoke(context, {
          system: CISO_SYSTEM,
          user: auditPrompt(input, { business: false }),
          response: { name: "security_audit", schema: AUDIT_SCHEMA, validate: parseAudit },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 8000),
        })
      ).output,

    auditCompliance: async (context, input: AuditInput) =>
      (
        await invoke(context, {
          system: DPO_SYSTEM,
          user: auditPrompt(input, { business: true }),
          response: { name: "compliance_audit", schema: AUDIT_SCHEMA, validate: parseAudit },
          maxOutputTokens: Math.max(options.maxOutputTokens ?? 0, 8000),
        })
      ).output,

    coordinate: (context, input: CoordinationInput) =>
      call<CoordinationOutput>(
        context,
        COORDINATOR_SYSTEM,
        coordinationPrompt(input),
        { name: "coordination", schema: COORDINATION_SCHEMA, validate: (value) => parseCoordination(value, input) },
        Math.max(options.maxOutputTokens ?? 0, 8000),
      ),
  };
}
