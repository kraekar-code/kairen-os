import { ideaLabLaunchEnabled } from "@/lib/feature-flags";
import type { JsonSchema, ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { analystModelId } from "./analyst";
import type { DownloadedMedia, InstagramPost } from "./media";

/**
 * Key frames (Mission #255): for an inspiration whose video was downloaded, a
 * few frames of the video go to a multimodal model that reads the text shown
 * on screen and describes the demos; its answer is stored on the analysis
 * (`on_screen_text`) and given to the Analyst, so a music-only video whose
 * point is written on screen no longer ends uncertain. Behind the flag
 * `idea-lab-launch`: while it is off, nothing here runs and analyses keep
 * an empty `on_screen_text`.
 */

/** Most frames sent to the model for one video. */
export const MAX_KEY_FRAMES = 4;

export interface KeyFrameDeps {
  /** The video's key frames, as image URLs the model's provider can fetch (at most `MAX_KEY_FRAMES` are sent); may throw. */
  extractKeyFrames: (media: DownloadedMedia, post: InstagramPost) => Promise<string[]>;
  /** What the multimodal model reads on the frames; empty when it reads nothing. May throw. */
  readOnScreenText: (frames: readonly string[]) => Promise<string>;
}

/**
 * The frames Kairen can extract without a video decoder on its serverless
 * functions: the video's cover frame, which Instagram publishes as the post's
 * `og:image` and which usually carries the video's title text.
 */
export async function coverKeyFrames(_media: DownloadedMedia, post: InstagramPost): Promise<string[]> {
  return post.imageUrl ? [post.imageUrl] : [];
}

export const ON_SCREEN_TEXT_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["on_screen_text"],
  properties: {
    on_screen_text: { type: "string", description: "The text shown on the frames, verbatim, then a short description of any demo or interface shown; empty when the frames show neither." },
  },
};

export const ON_SCREEN_TEXT_SYSTEM_PROMPT = [
  "You read key frames of one short video about AI that the owner saved in Idea Lab.",
  "on_screen_text: first the text written on the frames (titles, captions, lists, code, interface labels), verbatim and in reading order, without repeating a line seen on several frames;",
  "then, in one or two sentences, what any demo or interface on screen shows (which tool, what it does).",
  "Invent nothing that the frames do not show. When they show no text and no demo, answer an empty string.",
].join("\n");

/** Checks the model's answer; throws when it is not `{ on_screen_text: string }`. */
export function parseOnScreenText(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("on-screen text is not an object");
  const text = (value as Record<string, unknown>).on_screen_text;
  if (typeof text !== "string") throw new Error("on-screen text.on_screen_text must be a string");
  return text.trim();
}

/** The configured multimodal model that reads the frames: IDEA_LAB_KEY_FRAMES_MODEL, else the Analyst's model. */
export function keyFramesModelId(registry: ModelRegistry, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const chosen = env.IDEA_LAB_KEY_FRAMES_MODEL?.trim();
  if (chosen) return registry.get(chosen) ? chosen : undefined;
  return analystModelId(registry, env);
}

/** Reads the frames on `modelId` through the gateway's structured output. */
export function createGatewayOnScreenTextReader(gateway: Pick<ModelGateway, "invoke">, modelId: string): KeyFrameDeps["readOnScreenText"] {
  return async (frames) => {
    const response = await gateway.invoke(modelId, {
      system: ON_SCREEN_TEXT_SYSTEM_PROMPT,
      user: `Here are ${frames.length} key frame${frames.length === 1 ? "" : "s"} of the video, in order.`,
      images: frames.slice(0, MAX_KEY_FRAMES),
      response: { name: "idea_lab_on_screen_text", schema: ON_SCREEN_TEXT_SCHEMA, strict: true, validate: parseOnScreenText },
      maxOutputTokens: 1_000,
      timeoutMs: 60_000,
    });
    return parseOnScreenText(response.output);
  };
}

/** What the processing queue reads key frames with; undefined while the flag `idea-lab-launch` is off or when no model is configured. */
export function keyFrameDeps(gateway: Pick<ModelGateway, "invoke" | "registry">, env: Readonly<Record<string, string | undefined>>): KeyFrameDeps | undefined {
  if (!ideaLabLaunchEnabled(env)) return undefined;
  const modelId = keyFramesModelId(gateway.registry, env);
  if (!modelId) return undefined;
  return { extractKeyFrames: coverKeyFrames, readOnScreenText: createGatewayOnScreenTextReader(gateway, modelId) };
}
