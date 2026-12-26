/**
 * Language-model agents (Claude, OpenAI) on the existing model gateway:
 * one prompt and one strict JSON schema per role. Schemas use the subset
 * every adapter accepts (all properties required, no additional
 * properties); "absent" is an empty string or zero, never a missing key.
 *
 * The language-model agents, in `language-model/`: each role's schema, prompt and
 * reader in its own file, and the provider that calls them.
 */

export { AgentOutputError } from "./language-model/shared";
export { DOCUMENTATION_REVIEW_PROMPT_CHARS, documentationReviewPrompt, parseDocumentationReview } from "./language-model/documentation-review";
export { descriptionReviewPrompt } from "./language-model/product-owner";
export { parseQaOutput, parseReviewOutput, validationPrompt, verdictInstructions } from "./language-model/validation-and-release";
export { dossierSection, EXPLORER_ANSWER_WORDS, EXPLORER_MAX_FILES, EXPLORER_SUMMARY_WORDS, EXPLORER_UNBLOCK_RULE, EXPLORER_WEB_SEARCHES, UNBLOCK_PLAN_SCHEMA } from "./language-model/explorer";
export { businessCoachPrompt, frictionReviewPrompt, launchQuestionPrompt } from "./language-model/business";
export { backlogAssessPrompt, backlogGroomPrompt } from "./language-model/backlog";
export { auditPrompt, parseAudit } from "./language-model/audits";
export { createLanguageModelProvider, type LanguageModelProviderOptions } from "./language-model/provider";
export { type RolePrompt, rolePrompts } from "./language-model/role-prompts";
