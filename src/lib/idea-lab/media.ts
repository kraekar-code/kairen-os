/**
 * What Idea Lab reads of an Instagram post, without any Instagram account:
 * the public page's Open Graph tags (the ones link previews use) give the
 * caption, the author and, when Instagram exposes it, the video's file. No
 * credential or cookie is stored or sent. Everything here is best effort:
 * Instagram often answers with a login page, and the analysis then runs on
 * what is left.
 */

export interface InstagramPost {
  caption: string | null;
  author: string | null;
  /** The video file's URL, when the page names one. */
  videoUrl: string | null;
  /** The video's cover frame (`og:image`), when the page names one; a key frame for reading on-screen text (`key-frames.ts`). */
  imageUrl?: string | null;
}

export interface DownloadedMedia {
  media: Blob;
  /** Transcription providers route on the extension. */
  filename: string;
}

/** Link-preview crawlers get the Open Graph tags without signing in. */
const PREVIEW_USER_AGENT = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

/** The largest video downloaded for transcription: the transcription provider's own upload ceiling. */
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const point = code[1].toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }
    return ENTITIES[code.toLowerCase()] ?? entity;
  });
}

/** The `content` of every `<meta property|name="…">` tag, by lower-cased property. */
export function metaTags(html: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attribute = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    const key = attribute("property") ?? attribute("name");
    const content = attribute("content");
    if (!key || !content) continue;
    const property = (key[1] ?? key[2]).toLowerCase();
    if (!tags.has(property)) tags.set(property, decodeHtmlEntities(content[1] ?? content[2]));
  }
  return tags;
}

/**
 * Reads caption and author from the Open Graph tags. Instagram writes
 * `og:description` as `12 likes, 3 comments - author on May 1, 2026: "caption"`
 * and `og:title` as `Name on Instagram: "caption"`.
 */
export function parseInstagramPage(html: string): InstagramPost {
  const tags = metaTags(html);
  const description = tags.get("og:description") ?? tags.get("description") ?? "";
  const title = tags.get("og:title") ?? "";
  const quoted = (value: string) => /:\s*["“]([\s\S]*)["”]\s*\.?\s*$/.exec(value)?.[1]?.trim();
  const caption = quoted(description) ?? quoted(title) ?? null;
  const author = /\s-\s@?([A-Za-z0-9._]+) on /.exec(description)?.[1] ?? /^@?([A-Za-z0-9._]+) on Instagram/.exec(title)?.[1] ?? null;
  const video = tags.get("og:video:secure_url") ?? tags.get("og:video") ?? tags.get("og:video:url") ?? null;
  const image = tags.get("og:image:secure_url") ?? tags.get("og:image") ?? null;
  const https = (url: string | null) => (url && /^https:\/\//i.test(url) ? url : null);
  return { caption: caption || null, author, videoUrl: https(video), imageUrl: https(image) };
}

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${ms}ms`)), ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Fetches the post's public page; throws when it cannot be read. */
export async function fetchInstagramPost(url: string, fetchImpl: typeof fetch = fetch): Promise<InstagramPost> {
  return withTimeout(15_000, async (signal) => {
    const response = await fetchImpl(url, { headers: { "user-agent": PREVIEW_USER_AGENT, accept: "text/html" }, redirect: "follow", signal });
    if (!response.ok) throw new Error(`Instagram answered ${response.status}`);
    return parseInstagramPage(await response.text());
  });
}

/** Downloads the post's video for transcription; undefined when there is none or it is too large. Throws when the download fails. */
export async function downloadInstagramMedia(post: InstagramPost, fetchImpl: typeof fetch = fetch): Promise<DownloadedMedia | undefined> {
  if (!post.videoUrl) return undefined;
  const videoUrl = post.videoUrl;
  return withTimeout(60_000, async (signal) => {
    const response = await fetchImpl(videoUrl, { headers: { "user-agent": PREVIEW_USER_AGENT }, signal });
    if (!response.ok) throw new Error(`The video download answered ${response.status}`);
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_MEDIA_BYTES) return undefined;
    const media = await response.blob();
    if (media.size === 0 || media.size > MAX_MEDIA_BYTES) return undefined;
    return { media, filename: "video.mp4" };
  });
}
