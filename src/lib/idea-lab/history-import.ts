import { findInstagramLink } from "./instagram";
import type { InspirationStore } from "./store";

/**
 * The one-time import of the owner's Instagram saved-post history
 * (/idea-lab/settings, flag `idea-lab-launch`). Instagram's data export lists
 * saved collections in `saved_collections.json`: one entry naming each
 * collection, followed by one entry per post saved in it, whose `href` is the
 * post's link. Posts of the "Ideas" collection become inspirations in status
 * received, through the same `addInspiration` as the Telegram bot, so a post
 * already shared (or imported) is skipped by its canonical source_url, and
 * the processing queue picks the new ones up.
 */

/** The collection whose posts are imported. */
export const IMPORTED_COLLECTION = "Ideas";

/** Largest export file read: a server action's request is capped at 1 MB (Next's default `serverActions.bodySizeLimit`). */
export const MAX_EXPORT_BYTES = 1024 * 1024;

export interface SavedPost {
  collection: string;
  /** The canonical link (`findInstagramLink`). */
  url: string;
}

interface ExportField {
  value?: unknown;
  href?: unknown;
}

/** An entry's fields, from `string_map_data` (keyed) or `label_values` (listed), in order. */
function fields(entry: unknown): ExportField[] {
  if (typeof entry !== "object" || entry === null) return [];
  const record = entry as { string_map_data?: unknown; label_values?: unknown };
  const found: ExportField[] = [];
  if (typeof record.string_map_data === "object" && record.string_map_data !== null) {
    const map = record.string_map_data as Record<string, unknown>;
    // The collection's name first: its key is "Name" in an English export.
    const keys = Object.keys(map).sort((a, b) => Number(b === "Name") - Number(a === "Name"));
    for (const key of keys) if (typeof map[key] === "object" && map[key] !== null) found.push(map[key] as ExportField);
  }
  if (Array.isArray(record.label_values)) for (const item of record.label_values) if (typeof item === "object" && item !== null) found.push(item as ExportField);
  return found;
}

function entries(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (typeof data !== "object" || data === null) return [];
  const record = data as Record<string, unknown>;
  if (Array.isArray(record.saved_saved_collections)) return record.saved_saved_collections;
  // Another key holding the list (a renamed export): the first array found.
  return Object.values(record).find(Array.isArray) ?? [];
}

/**
 * Every post of an Instagram saved-collections export with its collection,
 * in file order; undefined when the text is not such an export.
 */
export function parseSavedCollections(text: string): SavedPost[] | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const list = entries(data);
  if (!list.length) return undefined;
  const posts: SavedPost[] = [];
  let collection: string | undefined;
  for (const entry of list) {
    const entryFields = fields(entry);
    const link = entryFields.map((field) => (typeof field.href === "string" ? findInstagramLink(field.href) : undefined)).find(Boolean);
    if (link) {
      if (collection !== undefined) posts.push({ collection, url: link.url });
      continue;
    }
    const name = entryFields.find((field) => field.href === undefined && typeof field.value === "string" && field.value.trim());
    if (name) collection = String(name.value).trim();
  }
  return posts;
}

export type HistoryImportResult =
  | { ok: true; found: number; created: number; duplicates: number }
  | { ok: false; error: string };

function sameCollection(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Adds every post of the export's "Ideas" collection as an inspiration; posts already stored are counted, not added. */
export async function importSavedHistory(store: InspirationStore, text: string, collection: string = IMPORTED_COLLECTION): Promise<HistoryImportResult> {
  const posts = parseSavedCollections(text);
  if (!posts) return { ok: false, error: "This file is not an Instagram saved-collections export (saved_collections.json)." };
  const urls = [...new Set(posts.filter((post) => sameCollection(post.collection, collection)).map((post) => post.url))];
  if (!urls.length) return { ok: false, error: `No post of the “${collection}” collection in this file.` };
  let created = 0;
  for (const url of urls) if (await store.addInspiration({ sourceUrl: url, platform: "instagram" })) created += 1;
  return { ok: true, found: urls.length, created, duplicates: urls.length - created };
}
