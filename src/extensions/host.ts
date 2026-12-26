import type { CouncilLogger } from "@/lib/council/logger";
import type { AgentRole, ExplorationAnalysis, Project } from "@/lib/control-plane/domain/types";
import type { Orchestrator } from "@/lib/control-plane/orchestrator";
import type { ControlService } from "@/lib/control-plane/service";
import type { ControlStore } from "@/lib/control-plane/store/store";

/**
 * The server half of an extension: what Kairen gives it when the control
 * plane starts, and the analyses it can add. Types only.
 */
export interface ExtensionHost {
  store: ControlStore;
  /** `onReleasePublished` and `explorations.addAnalysisKind` are what an extension hooks into. */
  orchestrator: Orchestrator;
  service: ControlService;
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  logger: CouncilLogger;
  now(): string;
  newId(): string;
}

export interface ServerExtension {
  /** As in its manifest. */
  id: string;
  /** Hooks it into the control plane; returns its own service, which its routes, actions and screens get back with `extensionService(id)`. */
  start(host: ExtensionHost): unknown;
}

/** A kind of deep analysis an extension adds: Claude Code runs it on Kairen's runner like any other, with the extension's task and report. */
export interface AnalysisExtension {
  /** Stored on the analysis (`ExplorationAnalysis.kind`): never renamed. */
  kind: string;
  label: string;
  limits: { defaultBudgetUsd: number; maxTurns: number };
  /** The sections its report needs. */
  sections: ReadonlyArray<{ name: string; about: string }>;
  /** The team seat that runs it, and whose model it uses. */
  role: AgentRole;
  brief(project: Project, analysis: ExplorationAnalysis): string;
  /** What the analysis holds besides the question when it is launched again from its question alone. */
  fields?(question: string): Partial<ExplorationAnalysis>;
  /** The prose to show and what to store on the analysis, or why the report is refused. */
  accept(report: string, context: { project: Project; analysis: ExplorationAnalysis; commitSha?: string; now: string }): { report: string; extra: Partial<ExplorationAnalysis> } | { refused: string };
  /** Once the analysis ended, reported or failed, and was stored. */
  ended?(project: Project, explorationId: string): Promise<void>;
  /** After the runner got its answer to a report that was stored; a rejection is logged, never thrown. */
  delivered?(explorationId: string): Promise<void>;
}
