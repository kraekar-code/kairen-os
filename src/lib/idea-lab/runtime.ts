import { createNeonSqlClient } from "@/lib/council/neon-sql";
import { aiEnvironment, controlDatabaseUrl, getControlPlane, ideaLabConceptsUrlFromEnv } from "@/lib/control-plane/runtime";
import { PostgresControlStore } from "@/lib/control-plane/store/postgres-store";
import { transcriptionServiceFromEnv } from "@/lib/speech/transcription";
import { recordServiceCall } from "@/lib/control-plane/service-calls";
import { analystModelId, createGatewayAnalyst } from "./analyst";
import type { DigestDeps } from "./digest";
import { embedderFromEnv } from "./embeddings";
import { keyFrameDeps } from "./key-frames";
import { conceptLink, createGatewayLauncher, launcherModelId, type LaunchDeps } from "./launcher";
import { downloadInstagramMedia, fetchInstagramPost } from "./media";
import { createGatewayPreferenceDeriver, preferenceModelId, type PreferenceDeps } from "./preferences";
import type { InspirationProcessorDeps } from "./processor";
import { MemoryInspirationStore, PostgresInspirationStore, type IdeaLabStore } from "./store";
import { createGatewayStrategist, strategistModelId } from "./strategist";
import type { SynthesisDeps } from "./synthesis";
import { MemorySynthesisStore, PostgresSynthesisStore, type SynthesisStore } from "./synthesis-store";
import { MemoryThemeStore, PostgresThemeStore, type ThemeStore } from "./themes";
import { ideaLabTelegramConfig } from "./webhook";

/**
 * Idea Lab's store, once per process: Kairen's Postgres database when the
 * control plane runs on it (its schema, applied by the control store,
 * creates the idea_lab_ tables), else memory for local development.
 */

const KEY = "__kairenIdeaLabStore";

export function getIdeaLabStore(): IdeaLabStore {
  const holder = globalThis as typeof globalThis & { [KEY]?: IdeaLabStore };
  if (!holder[KEY]) {
    const { store } = getControlPlane();
    const url = controlDatabaseUrl(process.env);
    holder[KEY] = store instanceof PostgresControlStore && url ? new PostgresInspirationStore(createNeonSqlClient(url), () => store.ensureSchema()) : new MemoryInspirationStore();
  }
  return holder[KEY];
}

const SYNTHESIS_KEY = "__kairenIdeaLabSynthesisStore";

/** The syntheses, concepts and preferences, once per process: on the same database as the inspirations, else in memory over them. */
export function getIdeaLabSynthesisStore(): SynthesisStore {
  const holder = globalThis as typeof globalThis & { [SYNTHESIS_KEY]?: SynthesisStore };
  if (!holder[SYNTHESIS_KEY]) {
    const { store } = getControlPlane();
    const url = controlDatabaseUrl(process.env);
    holder[SYNTHESIS_KEY] = store instanceof PostgresControlStore && url ? new PostgresSynthesisStore(createNeonSqlClient(url), () => store.ensureSchema()) : new MemorySynthesisStore(getIdeaLabStore());
  }
  return holder[SYNTHESIS_KEY];
}

const THEME_KEY = "__kairenIdeaLabThemeStore";

/** The Analyst's theme list, once per process: on the same database as the inspirations, else in memory. */
export function getIdeaLabThemeStore(): ThemeStore {
  const holder = globalThis as typeof globalThis & { [THEME_KEY]?: ThemeStore };
  if (!holder[THEME_KEY]) {
    const { store } = getControlPlane();
    const url = controlDatabaseUrl(process.env);
    holder[THEME_KEY] = store instanceof PostgresControlStore && url ? new PostgresThemeStore(createNeonSqlClient(url), () => store.ensureSchema()) : new MemoryThemeStore();
  }
  return holder[THEME_KEY];
}

/** What a decision's preference is derived on: a fast model on Kairen's gateway (IDEA_LAB_PREFERENCE_MODEL, else a fast model). undefined when no model is configured. */
export async function ideaLabPreferenceDeps(given?: NodeJS.ProcessEnv): Promise<PreferenceDeps | undefined> {
  const env = given ?? (await aiEnvironment(undefined));
  const { gateway, logger } = getControlPlane();
  const modelId = preferenceModelId(gateway.registry, env);
  if (!modelId || getControlPlane().plan.active) return undefined;
  return { store: getIdeaLabSynthesisStore(), deriver: createGatewayPreferenceDeriver(gateway, modelId), logger };
}

/** What the Monday digest sends with: the Idea Lab bot (IDEA_LAB_TELEGRAM_*), to the owner. undefined when the bot is not configured. */
export function ideaLabDigestDeps(env: NodeJS.ProcessEnv = process.env): DigestDeps | undefined {
  const telegram = ideaLabTelegramConfig(env);
  if (!telegram) return undefined;
  const { logger } = getControlPlane();
  return { store: getIdeaLabSynthesisStore(), botToken: telegram.botToken, ownerId: telegram.ownerId, conceptsUrl: ideaLabConceptsUrlFromEnv(env, logger), logger };
}

/**
 * What "Launch as a project" runs on, for `ownerId`: the Launcher on Kairen's
 * model gateway (IDEA_LAB_LAUNCHER_MODEL, else the most capable model) and the
 * control service's project creation. undefined when no model is configured.
 */
export async function ideaLabLaunchDeps(ownerId: string, given?: NodeJS.ProcessEnv): Promise<LaunchDeps | undefined> {
  const env = given ?? (await aiEnvironment(undefined));
  const { gateway, logger, service } = getControlPlane();
  const modelId = launcherModelId(gateway.registry, env);
  if (!modelId || getControlPlane().plan.active) return undefined;
  const conceptsUrl = ideaLabConceptsUrlFromEnv(env, logger);
  return {
    store: getIdeaLabSynthesisStore(),
    library: getIdeaLabStore(),
    launcher: createGatewayLauncher(gateway, modelId),
    createProject: (input) => service.createProject(ownerId, input),
    conceptUrl: (conceptId) => conceptLink(conceptsUrl, conceptId),
    logger,
  };
}

/** What the weekly synthesis runs on: the Strategist on Kairen's model gateway (IDEA_LAB_STRATEGIST_MODEL, else the most capable model). undefined when no model is configured. */
export async function ideaLabSynthesisDeps(given?: NodeJS.ProcessEnv): Promise<SynthesisDeps | undefined> {
  const env = given ?? (await aiEnvironment(undefined));
  const { gateway, logger } = getControlPlane();
  const modelId = strategistModelId(gateway.registry, env);
  if (!modelId || getControlPlane().plan.active) return undefined;
  return { store: getIdeaLabSynthesisStore(), strategist: createGatewayStrategist(gateway, modelId), logger };
}

/**
 * What the processing queue runs on: the Analyst on Kairen's model gateway
 * (IDEA_LAB_ANALYST_MODEL, else a fast model), the public Instagram page and
 * the dictation's transcription service. undefined when no model is configured.
 */
export async function ideaLabProcessorDeps(given?: NodeJS.ProcessEnv): Promise<InspirationProcessorDeps | undefined> {
  const env = given ?? (await aiEnvironment(undefined));
  const { gateway, logger } = getControlPlane();
  const modelId = analystModelId(gateway.registry, env);
  if (!modelId || getControlPlane().plan.active) return undefined;
  const transcriber = transcriptionServiceFromEnv(env, undefined, recordServiceCall);
  return {
    store: getIdeaLabStore(),
    fetchPost: (url) => fetchInstagramPost(url),
    downloadMedia: (post) => downloadInstagramMedia(post),
    transcribe: transcriber ? async (media) => (await transcriber.transcribe({ audio: media.media, filename: media.filename, trace: { purpose: "idea_lab_transcription" } })).text : undefined,
    analyst: createGatewayAnalyst(gateway, modelId, () => getIdeaLabThemeStore().getThemes()),
    keyFrames: keyFrameDeps(gateway, env),
    embed: embedderFromEnv(env, undefined, recordServiceCall),
    logger,
  };
}
