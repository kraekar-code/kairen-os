import { readFileSync } from "node:fs";
import path from "node:path";
import registry from "../../feature-flags.json";
import { separateAccounts } from "./accounts";
import { flagEnabledIn } from "./control-plane/domain/flag-value";
import { flagOverrideVariable } from "./control-plane/domain/release";

/** The flags the legacy `feature-flags.json` registers, by name. */
const FLAGS: Readonly<Record<string, { enabled?: unknown }>> = registry;

/** What a flag's own file holds: whether it is on, and whether the feature behind it is in beta. */
interface FlagFile {
  enabled?: unknown;
  beta?: unknown;
}

/** Each flag's own file (`feature-flags/<name>.json`) as read once, or null when it has none. */
const ownFiles = new Map<string, FlagFile | null>();

function ownFlagFile(flagName: string): FlagFile | null {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(flagName)) return null;
  const known = ownFiles.get(flagName);
  if (known !== undefined) return known;
  let entry: FlagFile | null = null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(process.cwd(), "feature-flags", `${flagName}.json`), "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) entry = parsed as FlagFile;
  } catch {
    // No file of its own (or an unreadable one): the legacy registry decides.
  }
  ownFiles.set(flagName, entry);
  return entry;
}

/**
 * Whether a feature flag is on: `FEATURE_FLAG_<NAME>` (`true` or `false`)
 * wins; else the flag's own `feature-flags/<name>.json`; else its entry of the
 * legacy `feature-flags.json`, its value for the environment Kairen runs in
 * (`runtimeFlagEnvironment`). A flag registered nowhere is off. `readOwn` is
 * for tests.
 */
export function isFeatureEnabled(
  flagName: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  readOwn: (flagName: string) => { enabled?: unknown } | null = ownFlagFile,
): boolean {
  const override = env[flagOverrideVariable(flagName)]?.trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;
  const own = readOwn(flagName);
  if (own) return flagEnabledIn(own.enabled, env);
  return flagEnabledIn(FLAGS[flagName]?.enabled, env);
}

/** Whether the feature behind a flag is in beta (`"beta": true` in the flag's own file): its screens then say so. */
export function isFeatureBeta(flagName: string, readOwn: (flagName: string) => { beta?: unknown } | null = ownFlagFile): boolean {
  return readOwn(flagName)?.beta === true;
}

/** Veqi's release-approval write tool (propose_approve_release), its execute tools (execute_create_mission, execute_create_exploration, execute_answer_decision, execute_provide_instruction, execute_raise_cost_limit, execute_resume_auto_merge, execute_merge, execute_approve_release, execute_answer_exploration, execute_relaunch_exploration_analysis): off, Veqi offers none of them. Its key keeps the name it shipped under, while the assistant was called Ren: renaming it would orphan its release history and its `FEATURE_FLAG_` override. */
export const VEQI_WRITE_ACCESS_FLAG = "ren-write-access";

export function veqiWriteAccessEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(VEQI_WRITE_ACCESS_FLAG, env);
}

/** The structured unblock plan of a diagnosis exploration and its Apply button (Mission #217), its automatic application on Autopilot (Mission #219), and a diagnosis's deep analysis on the pull request's head (Mission #218). */
export const UNBLOCK_PLAN_FLAG = "unblock-plan";

/** Veqi's opening message in the Assistant dock: the project's attention items, one action card each (Missions #234, #242). Its key keeps the name it shipped under, while the assistant was called Ren: renaming it would orphan its release history and its `FEATURE_FLAG_` override. */
export const VEQI_ATTENTION_CARDS_FLAG = "ren-attention-cards";

export function veqiAttentionCardsEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(VEQI_ATTENTION_CARDS_FLAG, env);
}

export function unblockPlanEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(UNBLOCK_PLAN_FLAG, env);
}

/** The MVP plan of an exploration: the Explorer cuts the agreed product into ordered missions, created together. */
export const MVP_PLAN_FLAG = "mvp-plan";

export function mvpPlanEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(MVP_PLAN_FLAG, env);
}

/** Idea Lab as a whole: its screens, its Telegram bot and its scheduled analyses. */
export const IDEA_LAB_FLAG = "idea-lab";

/** Off with separate accounts: its library is one for the whole deployment, nobody's in particular. */
export function ideaLabEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return !separateAccounts(env) && isFeatureEnabled(IDEA_LAB_FLAG, env);
}

/** Idea Lab's launch, only where Idea Lab is on: the Monday Telegram digest of the weekly synthesis (Mission #261), and "Launch as a project" on a Go concept (Mission #254). */
export const IDEA_LAB_LAUNCH_FLAG = "idea-lab-launch";

export function ideaLabLaunchEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return ideaLabEnabled(env) && isFeatureEnabled(IDEA_LAB_LAUNCH_FLAG, env);
}

/** The Marathon track: a brief written in an exploration, then long runs on the marathon's own branch. */
export const MARATHON_FLAG = "marathon";

export function marathonEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(MARATHON_FLAG, env);
}

/** The Release Manager's proposed flag grouping on the Flags page, with its Accept and Dismiss (Mission #290). */
export const FEATURE_FLAG_HIERARCHY_FLAG = "feature-flag-hierarchy";

export function featureFlagHierarchyEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(FEATURE_FLAG_HIERARCHY_FLAG, env);
}

/** Veqi on messaging channels (Mission #360): the WhatsApp webhook, and the project thread the web Assistant shares with it. Its key keeps the name it shipped under, while the assistant was called Ren: renaming it would orphan its release history and its `FEATURE_FLAG_` override. */
export const VEQI_MULTI_CHANNEL_FLAG = "ren-multi-channel";

export function veqiMultiChannelEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(VEQI_MULTI_CHANNEL_FLAG, env);
}

/** A release's documentation review writes the Product Owner's brief and knowledge changes straight to the project, with no knowledge_update decision (Mission #436), and Needs your attention lists none and offers no accept/reject buttons for one, so a decision left open from before the switch waits, unanswerable, until the flag is off again. Off, it proposes them as a decision to accept or dismiss. */
export const AUTO_APPLY_DOC_UPDATES_FLAG = "auto-apply-doc-updates";

export function autoApplyDocUpdatesEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(AUTO_APPLY_DOC_UPDATES_FLAG, env);
}

/** "Get SaaS ready" on a project's settings: the frozen launch settings and the missions that make a prototype sellable. */
export const SAAS_LAUNCH_FLAG = "saas-launch";

export function saasLaunchEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(SAAS_LAUNCH_FLAG, env);
}

/**
 * The Modern Light Tech look: the project Overview's Next outcome, In motion and Since your last visit (Mission #354),
 * and the restyle of the Missions list, Releases, Backlog and Workflows screens (Mission #355). Off, they keep their previous look.
 */
export const MODERN_LIGHT_TECH_FLAG = "modern-light-tech";

export function modernLightTechEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(MODERN_LIGHT_TECH_FLAG, env);
}

/** The Instrument skin: the whole app in the lab-instrument look (gray, one signal blue, IBM Plex, flat panels), same screens. Off, Modern Light Tech. */
export const INSTRUMENT_SKIN_FLAG = "instrument-skin";

export function instrumentSkinEnabled(env?: Readonly<Record<string, string | undefined>>): boolean {
  return isFeatureEnabled(INSTRUMENT_SKIN_FLAG, env);
}
