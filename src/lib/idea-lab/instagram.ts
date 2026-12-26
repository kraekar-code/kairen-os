/**
 * Finds the Instagram reel or post in a message the owner shared to the Idea
 * Lab bot. The link is kept in one canonical form
 * (`https://www.instagram.com/reel/<code>/`) so the same video shared twice,
 * from another app or with another `?igsh=` share id, is recognised as the
 * same inspiration.
 */

const INSTAGRAM_URL = /(?<![A-Za-z0-9.-])(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/(?:[A-Za-z0-9._]+\/)?(reels?|p|tv)\/([A-Za-z0-9_-]+)\/?(?:[?#][^\s]*)?/i;

export interface SharedInstagramLink {
  /** The canonical link: https://www.instagram.com/<reel|p|tv>/<code>/ */
  url: string;
  /** The rest of the message, trimmed; undefined when nothing else was written. */
  note: string | undefined;
}

export function findInstagramLink(text: string): SharedInstagramLink | undefined {
  const match = INSTAGRAM_URL.exec(text);
  if (!match) return undefined;
  const kind = match[1].toLowerCase() === "reels" ? "reel" : match[1].toLowerCase();
  const url = `https://www.instagram.com/${kind}/${match[2]}/`;
  const note = `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/[ \t]+/g, " ").trim();
  return { url, note: note || undefined };
}
