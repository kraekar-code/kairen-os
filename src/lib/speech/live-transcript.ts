/**
 * Where live transcription lands in a field the user is still typing in
 * (#109). Streaming makes the field a shared document: the provider keeps
 * revising its hypotheses while the user corrects what came before, so the
 * two need boundaries rather than a race.
 *
 * The boundaries are ranges, one per provider item (#49). Several items can be
 * in flight at once — the provider may still be finishing the first sentence
 * while deltas for the second are already arriving — so each item owns its own
 * stretch of the value, and ranges sit in the order the words were spoken: the
 * `previous_item_id` chain from the provider's commits decides, and items it
 * says nothing about keep the order they first appeared in. Inside a range
 * only the trailing *pending* slice is ever rewritten. Everything else is the
 * user's: text they typed before dictating, text they typed after or between
 * segments, and every range the provider has already finalized. A late delta
 * cannot reach any of it, which is the guarantee the ticket asks for.
 *
 * Nothing here touches a DOM node, a socket or a provider: the whole
 * reconciliation is a pure function of a string, a caret and an event, so the
 * cases that matter — an edit landing inside live text, a final arriving after
 * the next segment's deltas, a final arriving after the user has already
 * rewritten it, deltas for a segment that never completed — are ordinary unit
 * tests.
 */

/** The stretch of the value one provider item owns. */
export interface TranscriptRange {
  /** Provider id of the item — the `segment` its deltas and finals carry. */
  item: string;
  /** Index in the value where the range begins, its leading separator included. */
  start: number;
  /** Characters from `start` that are settled: finalized, or claimed by the user. */
  settled: number;
  /** Characters after those that are still an unstable hypothesis. */
  pending: number;
  /** The hypothesis for the pending slice as the provider has sent it so far. */
  text: string;
  /** The provider has sent its final for this item. */
  final: boolean;
  /**
   * The user has edited into this range's live slice. Their version stands:
   * the provider's final for it is no longer applied, and later fragments are
   * appended after what they wrote.
   */
  claimed: boolean;
}

export interface LiveTranscriptState {
  /** The field value as this model last produced or absorbed it. */
  value: string;
  /** Where the caret belongs after a transcript-driven update: the end of the latest speech. */
  caret: number;
  /** Index in `value` where the transcript region begins. */
  start: number;
  /** One range per item heard so far, in speech order and in value order alike. */
  ranges: readonly TranscriptRange[];
  /** The committed chain: each item mapped to the item spoken just before it. */
  previous: ReadonlyMap<string, string | null>;
  /** Provider id of the item the latest event was about. */
  segment: string | null;
  /** True while the user has claimed any range still in play. */
  claimed: boolean;
  /** The language the provider last reported, when it reports one. */
  language?: string;
}

export interface TranscriptSegmentEvent {
  /** Provider id of the segment this text belongs to. */
  segment: string;
  text: string;
  language?: string;
}

/** The provider closed an item, naming the one spoken just before it. */
export interface TranscriptCommitEvent {
  item_id: string;
  previous_item_id: string | null;
}

/** After these, a transcript needs no separating space. */
const OPEN_PUNCTUATION = /[\s(["'«¿¡\-–—/]$/u;
/** Before these, a transcript needs no separating space either. */
const CLOSE_PUNCTUATION = /^[\s)\]"'».,;:!?]/u;

function clamp(value: number, max: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.trunc(value), max);
}

function rangeEnd(range: TranscriptRange): number {
  return range.start + range.settled + range.pending;
}

/** The caret and the claim flag follow from the ranges; nothing else does. */
function withRanges(state: LiveTranscriptState, ranges: readonly TranscriptRange[]): LiveTranscriptState {
  let caret = state.start;
  for (const range of ranges) if (range.settled + range.pending > 0) caret = rangeEnd(range);
  return { ...state, ranges, caret, claimed: ranges.some((range) => range.claimed) };
}

/**
 * A dictation anchored where the user's caret is. A selection is replaced, as
 * typing would replace it, so speaking over a highlighted phrase does what the
 * user expects.
 */
export function beginLiveTranscript(
  value: string,
  selectionStart: number = value.length,
  selectionEnd: number = selectionStart,
): LiveTranscriptState {
  const start = clamp(selectionStart, value.length);
  const end = Math.max(start, clamp(selectionEnd, value.length));
  const next = start === end ? value : value.slice(0, start) + value.slice(end);
  return { value: next, caret: start, start, ranges: [], previous: new Map(), segment: null, claimed: false };
}

/** Whether the committed chain says `later` was spoken after `earlier`. */
function spokenAfter(previous: ReadonlyMap<string, string | null>, later: string, earlier: string): boolean {
  const seen = new Set<string>([later]);
  let item = previous.get(later) ?? null;
  while (item !== null && !seen.has(item)) {
    if (item === earlier) return true;
    seen.add(item);
    item = previous.get(item) ?? null;
  }
  return false;
}

/**
 * The provider closed an item. Only the chain is recorded: a range is placed
 * when its first text arrives, before the first range the chain says was
 * spoken after it. Text already on screen is never moved.
 */
export function applyTranscriptCommit(state: LiveTranscriptState, event: TranscriptCommitEvent): LiveTranscriptState {
  if (state.previous.get(event.item_id) === event.previous_item_id) return state;
  const previous = new Map(state.previous);
  previous.set(event.item_id, event.previous_item_id);
  return { ...state, previous };
}

/**
 * The range for `item`, opened empty if this is the first we hear of it. A
 * new range goes just before the earliest range spoken after it; with no such
 * range — or no chain at all — it goes after every range already there, which
 * is the order the items first appeared in.
 */
function openRange(state: LiveTranscriptState, item: string): { state: LiveTranscriptState; index: number } {
  const found = state.ranges.findIndex((range) => range.item === item);
  if (found >= 0) return { state, index: found };
  let index = state.ranges.findIndex((range) => spokenAfter(state.previous, range.item, item));
  if (index < 0) index = state.ranges.length;
  const at = index < state.ranges.length ? state.ranges[index]!.start : index > 0 ? rangeEnd(state.ranges[index - 1]!) : state.start;
  const range: TranscriptRange = { item, start: at, settled: 0, pending: 0, text: "", final: false, claimed: false };
  return { state: { ...state, ranges: [...state.ranges.slice(0, index), range, ...state.ranges.slice(index)] }, index };
}

/**
 * Replace one range's pending slice with `spoken`, spacing it against its
 * neighbours, and slide every later range by what that added or removed. Only
 * this slice is ever rewritten — `before` holds the user's text, settled text
 * and earlier ranges, `after` whatever follows, later ranges included.
 */
function writeRange(
  state: LiveTranscriptState,
  index: number,
  spoken: string,
  patch: Partial<TranscriptRange>,
): LiveTranscriptState {
  const range = state.ranges[index]!;
  const pendingStart = range.start + range.settled;
  const before = state.value.slice(0, pendingStart);
  const after = state.value.slice(pendingStart + range.pending);
  let body = "";
  let trail = "";
  if (spoken) {
    body = (before && !OPEN_PUNCTUATION.test(before) ? " " : "") + spoken;
    // The separator before the text that follows is written once: from then
    // on it sits in `after`, where the next rewrite leaves it alone.
    trail = after && !CLOSE_PUNCTUATION.test(after) ? " " : "";
  }
  const shift = body.length + trail.length - range.pending;
  const ranges = state.ranges.map((other, at) => {
    if (at < index) return other;
    if (at > index) return { ...other, start: other.start + shift };
    return { ...range, ...patch, pending: body.length };
  });
  return withRanges({ ...state, value: before + body + trail + after }, ranges);
}

function settleRange(range: TranscriptRange): TranscriptRange {
  return { ...range, settled: range.settled + range.pending, pending: 0, text: "", final: true };
}

/** A fragment of an item's hypothesis, shown immediately and still unstable. */
export function applyTranscriptDelta(state: LiveTranscriptState, event: TranscriptSegmentEvent): LiveTranscriptState {
  const language = event.language ?? state.language;
  const { state: open, index } = openRange(state, event.segment);
  const range = open.ranges[index]!;
  // A finalized item is settled text; a straggling fragment of it would only
  // duplicate words already on screen. A claimed one keeps listening, so speech
  // after the user's correction is appended rather than lost.
  if (range.final && !range.claimed) return { ...open, segment: event.segment, language };
  const text = range.text + event.text;
  const next = writeRange(open, index, text.trim(), { text, final: false });
  return { ...next, segment: event.segment, language };
}

/**
 * The provider's settled version of an item. It replaces the hypothesis in
 * that item's own range, wherever the range sits and whatever later items have
 * already written after it, and becomes ordinary text — unless the user has
 * already edited that text, in which case theirs is what stays.
 */
export function applyTranscriptFinal(state: LiveTranscriptState, event: TranscriptSegmentEvent): LiveTranscriptState {
  const language = event.language ?? state.language;
  const { state: open, index } = openRange(state, event.segment);
  const range = open.ranges[index]!;
  if (range.final && !range.claimed) return { ...open, segment: event.segment, language };
  if (range.claimed) {
    // The range stays claimed rather than closing, so a provider that sends
    // more of it after its final still appends instead of replaying the whole
    // segment over text the user has already rewritten.
    const ranges = open.ranges.map((other, at) => (at === index ? settleRange(other) : other));
    return { ...withRanges(open, ranges), segment: event.segment, language };
  }
  // An empty final for an item we did hear is a provider hiccup, not an
  // instruction to erase what the user already watched appear.
  const spoken = event.text.trim() || range.text.trim();
  const written = writeRange(open, index, spoken, {});
  const ranges = written.ranges.map((other, at) => (at === index ? settleRange(other) : other));
  return { ...withRanges(written, ranges), segment: event.segment, language };
}

/**
 * Dictation stopped. Whatever hypothesis was still on screen stays exactly
 * where it is and becomes ordinary text: stopping never costs the user words
 * they have already seen and can already read back.
 */
export function endLiveTranscript(state: LiveTranscriptState): LiveTranscriptState {
  return { ...state, ranges: [], segment: null, claimed: false };
}

/** The single replaced span between two strings: their common prefix and suffix. */
export function spliceBetween(from: string, to: string): { start: number; oldEnd: number; newEnd: number } {
  const shortest = Math.min(from.length, to.length);
  let prefix = 0;
  while (prefix < shortest && from[prefix] === to[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shortest - prefix && from[from.length - 1 - suffix] === to[to.length - 1 - suffix]) suffix += 1;
  return { start: prefix, oldEnd: from.length - suffix, newEnd: to.length - suffix };
}

/**
 * One range's answer to an edit replacing `[editStart, oldEnd)` with text
 * ending at `newEnd`. Text the edit replaces is attributed to the earliest
 * range it touches, so ranges never overlap.
 */
function editRange(range: TranscriptRange, editStart: number, oldEnd: number, newEnd: number): TranscriptRange {
  const end = rangeEnd(range);
  const shift = newEnd - oldEnd;
  // Beyond the range: it keeps its place.
  if (editStart >= end) return range;
  // Before the range: it slides by exactly what the edit added or removed.
  if (oldEnd <= range.start) return { ...range, start: range.start + shift };

  const start = range.start <= editStart ? range.start : newEnd;
  const nextEnd = Math.max(start, end <= oldEnd ? newEnd : end + shift);
  if (range.pending > 0 && oldEnd > range.start + range.settled) {
    // Into the live slice: the user has taken a position on words the
    // provider was still revising, so the provider stops revising them.
    return { ...range, start, settled: nextEnd - start, pending: 0, text: "", claimed: true };
  }
  // Inside settled text only: absorbed. This is the correction the ticket asks
  // for — the user rewrites a settled sentence and keeps dictating, and nothing
  // arriving later touches what they wrote.
  return { ...range, start, settled: nextEnd - start - range.pending };
}

/**
 * The user typed, pasted or deleted while dictation was running. Every range
 * moves with their edit; what they wrote is never recomputed from it.
 *
 * An edit that reaches into a live slice claims that range — any of them, not
 * only the newest — and leaves the other pending ranges live.
 */
export function applyUserEdit(state: LiveTranscriptState, nextValue: string): LiveTranscriptState {
  if (nextValue === state.value) return state;
  const { start: editStart, oldEnd, newEnd } = spliceBetween(state.value, nextValue);
  const ranges = state.ranges.map((range) => editRange(range, editStart, oldEnd, newEnd));
  const last = state.ranges[state.ranges.length - 1];
  const regionEnd = last ? rangeEnd(last) : state.start;
  let start = state.start;
  if (editStart < regionEnd) start = oldEnd <= state.start ? state.start + newEnd - oldEnd : Math.min(state.start, editStart);
  return withRanges({ ...state, value: nextValue, start: clamp(start, nextValue.length) }, ranges);
}

/**
 * Every span the UI marks as still unstable, in speech order, with leading
 * separators left out so each highlight starts on a word.
 */
export function interimRanges(state: LiveTranscriptState): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  for (const range of state.ranges) {
    if (range.pending <= 0) continue;
    const end = rangeEnd(range);
    let start = range.start + range.settled;
    while (start < end && /\s/u.test(state.value[start]!)) start += 1;
    if (start < end) spans.push({ start, end });
  }
  return spans;
}

/** The newest span still unstable, the one speech is landing in. `null` once everything is settled. */
export function interimRange(state: LiveTranscriptState): { start: number; end: number } | null {
  const spans = interimRanges(state);
  return spans[spans.length - 1] ?? null;
}

export interface TextSelection {
  start: number;
  end: number;
}

/** Characters `removed` at `at` replaced by `inserted` new ones. */
export interface TextSplice {
  at: number;
  removed: number;
  inserted: number;
}

/** The splice that turns `from` into `to`, as a transcript update changes the field. */
export function textSplice(from: string, to: string): TextSplice {
  const { start, oldEnd, newEnd } = spliceBetween(from, to);
  return { at: start, removed: oldEnd - start, inserted: newEnd - start };
}

function shiftPosition(position: number, splices: readonly TextSplice[]): number {
  let next = position;
  for (const splice of splices) {
    // Text changed at or after the position leaves it where it is.
    if (splice.at >= next) continue;
    if (splice.at + splice.removed <= next) next += splice.inserted - splice.removed;
    // The position sat inside replaced text: it stays within the replacement.
    else next = Math.min(next, splice.at + splice.inserted);
  }
  return next;
}

/**
 * Where the user's selection goes after live transcription changed the field.
 *
 * The caret follows the words only when it sits exactly where live
 * transcription last placed it: the user is watching dictation, not working
 * elsewhere. Any other selection is the user's own and stays on the text it
 * was on — shifted by the characters `splices` inserted (or removed) before
 * it, applied in order.
 */
export function placeCursor(
  selection: TextSelection,
  lastPlaced: number | null,
  placed: number,
  splices: readonly TextSplice[],
): TextSelection {
  if (lastPlaced !== null && selection.start === lastPlaced && selection.end === lastPlaced) {
    return { start: placed, end: placed };
  }
  return { start: shiftPosition(selection.start, splices), end: shiftPosition(selection.end, splices) };
}
