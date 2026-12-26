import type { CouncilLogger } from "@/lib/council/logger";
import { secretMatches } from "@/lib/control-plane/recommendations-api";
import type { Analyst } from "./analyst";
import { analysisEmbeddingText, type EmbeddedAnalysis, type Embedder } from "./embeddings";
import { MAX_KEY_FRAMES, type KeyFrameDeps } from "./key-frames";
import type { DownloadedMedia, InstagramPost } from "./media";
import { MAX_ANALYSIS_ATTEMPTS, type IdeaLabStore, type Inspiration, type PostDetails } from "./store";
import { errorMessage } from "@/lib/error-message";

/**
 * Idea Lab's processing queue (`/api/cron/idea-lab`, every 5 minutes): takes
 * the inspirations in status received, and the failed ones tried fewer than
 * three times, one at a time. For each it reads the post's caption and
 * author, downloads and transcribes the video when it can, reads the text on
 * the downloaded video's key frames (`keyFrames`, flag `idea-lab-launch`),
 * and runs the Analyst. With a transcript the inspiration ends analyzed; without one
 * (no video, download or transcription failed) the Analyst works from the
 * caption and the note and it ends partial; when the Analyst or the store
 * fails it ends failed, its attempt counted and the error kept.
 */

export interface InspirationProcessorDeps {
  store: IdeaLabStore;
  /** The post's public page; may throw. */
  fetchPost: (url: string) => Promise<InstagramPost>;
  /** The video, or undefined when there is none to download; may throw. */
  downloadMedia: (post: InstagramPost) => Promise<DownloadedMedia | undefined>;
  /** The audio's transcript; undefined when no transcription service is configured. May throw. */
  transcribe?: (media: DownloadedMedia) => Promise<string>;
  analyst: Analyst;
  /** Reads on-screen text on a downloaded video's key frames; undefined while the flag `idea-lab-launch` is off (`key-frames.ts`). */
  keyFrames?: KeyFrameDeps;
  /** Embeds each new analysis and backfills those without one, for the semantic search; undefined when no embedding model is configured (`embeddings.ts`). */
  embed?: Embedder;
  logger?: CouncilLogger;
  now?: () => Date;
  /** Most inspirations one run processes. */
  batchSize?: number;
  /** Once a run has spent this long, it claims no more (the route's maxDuration is 300 s). */
  budgetMs?: number;
}

export interface ProcessingSummary {
  analyzed: number;
  partial: number;
  failed: number;
}

const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_BUDGET_MS = 180_000;

function message(error: unknown): string {
  return errorMessage(error);
}

/** The downloaded video, and the transcript of its audio (empty when there is none). */
async function transcriptOf(inspiration: Inspiration, post: InstagramPost, deps: InspirationProcessorDeps): Promise<{ media?: DownloadedMedia; transcript: string }> {
  let media: DownloadedMedia | undefined;
  try {
    media = await deps.downloadMedia(post);
    if (!media) {
      deps.logger?.log("info", "idea_lab.no_video", { inspirationId: inspiration.id });
      return { transcript: "" };
    }
    if (!deps.transcribe) {
      deps.logger?.log("info", "idea_lab.no_transcriber", { inspirationId: inspiration.id });
      return { media, transcript: "" };
    }
    return { media, transcript: (await deps.transcribe(media)).trim() };
  } catch (error) {
    deps.logger?.log("warn", "idea_lab.transcript_unavailable", { inspirationId: inspiration.id, message: message(error) });
    return { media, transcript: "" };
  }
}

/** What the multimodal model reads on the downloaded video's key frames; empty without a video, without `keyFrames` or when it fails. */
async function onScreenTextOf(inspiration: Inspiration, post: InstagramPost, media: DownloadedMedia | undefined, deps: InspirationProcessorDeps): Promise<string> {
  if (!media || !deps.keyFrames) return "";
  try {
    const frames = (await deps.keyFrames.extractKeyFrames(media, post)).slice(0, MAX_KEY_FRAMES);
    if (!frames.length) {
      deps.logger?.log("info", "idea_lab.no_key_frames", { inspirationId: inspiration.id });
      return "";
    }
    return (await deps.keyFrames.readOnScreenText(frames)).trim();
  } catch (error) {
    deps.logger?.log("warn", "idea_lab.on_screen_text_unavailable", { inspirationId: inspiration.id, message: message(error) });
    return "";
  }
}

/** The analysis's embedding for the semantic search; null without `embed` or when it fails (the queue's backfill retries it). */
async function embeddingOf(inspiration: Inspiration, output: EmbeddedAnalysis, deps: InspirationProcessorDeps): Promise<number[] | null> {
  if (!deps.embed) return null;
  try {
    return (await deps.embed([analysisEmbeddingText(output)]))[0] ?? null;
  } catch (error) {
    deps.logger?.log("warn", "idea_lab.embedding_unavailable", { inspirationId: inspiration.id, message: message(error) });
    return null;
  }
}

async function processInspiration(inspiration: Inspiration, deps: InspirationProcessorDeps): Promise<keyof ProcessingSummary> {
  let post: InstagramPost = { caption: inspiration.caption, author: inspiration.author, videoUrl: null };
  try {
    const fetched = await deps.fetchPost(inspiration.sourceUrl);
    post = { caption: fetched.caption ?? post.caption, author: fetched.author ?? post.author, videoUrl: fetched.videoUrl, imageUrl: fetched.imageUrl ?? null };
  } catch (error) {
    deps.logger?.log("warn", "idea_lab.post_unavailable", { inspirationId: inspiration.id, message: message(error) });
  }
  const details: PostDetails = { caption: post.caption, author: post.author };
  const { media, transcript } = await transcriptOf(inspiration, post, deps);
  const onScreenText = await onScreenTextOf(inspiration, post, media, deps);

  try {
    const { output, model } = await deps.analyst({
      sourceUrl: inspiration.sourceUrl,
      caption: post.caption,
      author: post.author,
      userNote: inspiration.userNote,
      transcript,
      ...(onScreenText ? { onScreenText } : {}),
    });
    const status = transcript ? "analyzed" : "partial";
    const embedding = await embeddingOf(inspiration, output, deps);
    await deps.store.completeInspiration(inspiration.id, status, details, {
      inspiration_id: inspiration.id,
      transcript,
      on_screen_text: onScreenText,
      ...output,
      // Without a transcript or on-screen text the analysis rests on the caption and the note alone.
      uncertain: output.uncertain || (!transcript && !onScreenText),
      model,
      created_at: (deps.now?.() ?? new Date()).toISOString(),
    }, embedding);
    return status;
  } catch (error) {
    deps.logger?.log("error", "idea_lab.analysis_failed", { inspirationId: inspiration.id, attempt: inspiration.attempts + 1, message: message(error) });
    await deps.store.failInspiration(inspiration.id, message(error), details);
    return "failed";
  }
}

/** Processes the inspirations due, oldest first, until none is left, the batch is full or the time budget is spent. */
export async function processInspirations(deps: InspirationProcessorDeps): Promise<ProcessingSummary> {
  const summary: ProcessingSummary = { analyzed: 0, partial: 0, failed: 0 };
  const startedAt = Date.now();
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const handled: string[] = [];
  while (handled.length < batchSize && Date.now() - startedAt < budgetMs) {
    // A failure is tried again on a later run, not straight away.
    const inspiration = await deps.store.claimNextInspiration(MAX_ANALYSIS_ATTEMPTS, handled);
    if (!inspiration) break;
    handled.push(inspiration.id);
    summary[await processInspiration(inspiration, deps)] += 1;
  }
  if (deps.embed && Date.now() - startedAt < budgetMs) {
    // Analyses stored without an embedding (before semantic search, or while the model failed) catch up here.
    try {
      const filled = await deps.store.fillMissingEmbeddings(deps.embed);
      if (filled) deps.logger?.log("info", "idea_lab.embeddings_filled", { filled });
    } catch (error) {
      deps.logger?.log("warn", "idea_lab.embeddings_unfinished", { message: message(error) });
    }
  }
  return summary;
}

/**
 * The cron route's answer. Callers send `Authorization: Bearer $CRON_SECRET`
 * like Kairen's other cron routes: without a configured secret the endpoint
 * stays shut (503), a wrong or missing one is 401. `deps` is resolved only
 * once the call is authenticated; undefined (no model configured) is 503.
 */
export async function processIdeaLabResponse(
  deps: () => InspirationProcessorDeps | undefined | Promise<InspirationProcessorDeps | undefined>,
  secret: string | undefined,
  authorization: string | null,
  logger?: CouncilLogger,
  enabled = true,
): Promise<Response> {
  if (!secret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretMatches(secret, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!enabled) return Response.json({ status: "disabled" });
  try {
    const resolved = await deps();
    if (!resolved) return Response.json({ error: "No model is configured for the Idea Lab Analyst" }, { status: 503 });
    const summary = await processInspirations(resolved);
    if (summary.analyzed + summary.partial + summary.failed > 0) logger?.log("info", "idea_lab.processed", { ...summary });
    return Response.json(summary);
  } catch (error) {
    logger?.log("error", "idea_lab.process_failed", { message: message(error) });
    return Response.json({ error: "Couldn’t process the Idea Lab inspirations." }, { status: 500 });
  }
}
