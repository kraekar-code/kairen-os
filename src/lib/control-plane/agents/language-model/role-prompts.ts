import type { AgentRole } from "../../domain/types";
import { CISO_SYSTEM, DPO_SYSTEM } from "./audits";
import { BACKLOG_ASSESS_SYSTEM, BACKLOG_GROOM_SYSTEM } from "./backlog";
import { ASSISTANT_SYSTEM, BUSINESS_COACH_SYSTEM, FRICTION_REVIEW_SYSTEM, LAUNCH_QUESTION_SYSTEM, SKILL_SUGGESTION_SYSTEM } from "./business";
import { COORDINATOR_SYSTEM } from "./coordinator";
import { DOCUMENTATION_REVIEW_SYSTEM } from "./documentation-review";
import { EXPLORER_ANALYSIS_RULE, EXPLORER_MOCKUP_SYSTEM, EXPLORER_MORE_FILES_SYSTEM, EXPLORER_RESEARCH_SYSTEM, EXPLORER_SYSTEM, explorerPlanSystem, IDEA_SUMMARY_SYSTEM, MARATHON_BRIEF_SYSTEM, MARATHON_CHALLENGE_SYSTEM, MARATHON_REVISION_SYSTEM, MISSION_DRAFT_SYSTEM, MVP_PLAN_SYSTEM } from "./explorer";
import { PRODUCT_OWNER_SYSTEM, SPLIT_AGAIN } from "./product-owner";
import { DELIVERABLE_PROPOSAL_SYSTEM, DESIGN_SYSTEM, FLAG_ADDITION_SYSTEM, FLAG_GROUPING_SYSTEM, QA_SYSTEM, RELEASE_GROUPED_SYSTEM, RELEASE_SYSTEM, REVIEW_SYSTEM } from "./validation-and-release";

/** Every role's prompts, as the agent pages show them. */

/** One system prompt a role's calls send, as the agent page shows it. */
export interface RolePrompt {
  label: string;
  text: string;
}

/**
 * Every system prompt each role's language-model calls send, built from the
 * same constants `invoke` sends so the two cannot drift. The Developer's task
 * is a template (`developmentInstructions`), and Merge decides by Kairen's
 * rules: neither sends a system prompt.
 */
const ROLE_PROMPTS: Record<AgentRole, readonly RolePrompt[]> = {
  coordinator: [{ label: "Merge order and release cut", text: COORDINATOR_SYSTEM }],
  product_owner: [
    { label: "Mission refinement", text: PRODUCT_OWNER_SYSTEM },
    { label: "Asking again to split a large mission (added to the request)", text: SPLIT_AGAIN },
    { label: "Documentation review after a release", text: DOCUMENTATION_REVIEW_SYSTEM },
    { label: "Backlog grooming", text: BACKLOG_GROOM_SYSTEM },
    { label: "Friction review", text: FRICTION_REVIEW_SYSTEM },
    { label: "Skills from repeated defects", text: SKILL_SUGGESTION_SYSTEM },
    { label: "Critical question before an Autopilot launch", text: LAUNCH_QUESTION_SYSTEM },
  ],
  product_design: [
    { label: "Design specification", text: DESIGN_SYSTEM },
    { label: "Exploration mockup", text: EXPLORER_MOCKUP_SYSTEM },
  ],
  developer: [],
  qa: [{ label: "QA verdict", text: QA_SYSTEM }],
  code_review: [{ label: "Code review", text: REVIEW_SYSTEM }],
  merge: [],
  release_manager: [
    { label: "Release notes", text: RELEASE_SYSTEM },
    { label: "Deliverable regrouping", text: DELIVERABLE_PROPOSAL_SYSTEM },
    { label: "Flag grouping", text: FLAG_GROUPING_SYSTEM },
    { label: "Missing flags analysis (Refresh feature flags)", text: FLAG_ADDITION_SYSTEM },
    { label: "Release notes (patch-release-cadence flag on)", text: RELEASE_GROUPED_SYSTEM },
  ],
  explorer: [
    { label: "Plan: files to read, web research and mockup", text: explorerPlanSystem(true, true) },
    { label: "More files to read", text: EXPLORER_MORE_FILES_SYSTEM },
    { label: "Web research", text: EXPLORER_RESEARCH_SYSTEM },
    { label: "Answer", text: EXPLORER_SYSTEM },
    { label: "Answer: deep analysis rule (added when an analysis can run)", text: EXPLORER_ANALYSIS_RULE.trim() },
    { label: "Mission draft", text: MISSION_DRAFT_SYSTEM },
    { label: "MVP plan", text: MVP_PLAN_SYSTEM },
    { label: "Marathon brief", text: MARATHON_BRIEF_SYSTEM },
    { label: "Marathon brief: revise a section", text: MARATHON_REVISION_SYSTEM },
    { label: "Marathon brief: challenge", text: MARATHON_CHALLENGE_SYSTEM },
    { label: "Idea summary", text: IDEA_SUMMARY_SYSTEM },
  ],
  business_coach: [
    { label: "Business advice", text: BUSINESS_COACH_SYSTEM },
    { label: "Backlog valuation", text: BACKLOG_ASSESS_SYSTEM },
  ],
  assistant: [{ label: "Kairen's rules for a project", text: ASSISTANT_SYSTEM }],
  ciso: [{ label: "Security audit", text: CISO_SYSTEM }],
  dpo: [{ label: "Legal compliance audit", text: DPO_SYSTEM }],
  // Its analyses run on Kairen's runner with the brief of analyses.ts: no system prompt of its own.
  architect: [],
};

/** The role's system prompts, as { label, text } entries; empty for a role that sends none. */
export function rolePrompts(role: AgentRole): readonly RolePrompt[] {
  return ROLE_PROMPTS[role];
}
