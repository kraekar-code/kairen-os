import assert from "node:assert/strict";
import test from "node:test";
import {
  applyTranscriptCommit,
  applyTranscriptDelta,
  applyTranscriptFinal,
  applyUserEdit,
  beginLiveTranscript,
  endLiveTranscript,
  interimRange,
  interimRanges,
  placeCursor,
  spliceBetween,
  textSplice,
  type LiveTranscriptState,
} from "./live-transcript";

function delta(state: LiveTranscriptState, segment: string, text: string, language?: string) {
  return applyTranscriptDelta(state, { segment, text, language });
}

function final(state: LiveTranscriptState, segment: string, text: string, language?: string) {
  return applyTranscriptFinal(state, { segment, text, language });
}

/** The text the UI would render with a "still unstable" mark on it. */
function interim(state: LiveTranscriptState): string {
  const range = interimRange(state);
  return range ? state.value.slice(range.start, range.end) : "";
}

test("speech appears while it is still being spoken, one fragment at a time", () => {
  let state = beginLiveTranscript("", 0);
  state = delta(state, "s1", "Bon");
  assert.equal(state.value, "Bon");
  assert.equal(interim(state), "Bon");

  state = delta(state, "s1", "jour tout");
  assert.equal(state.value, "Bonjour tout");
  assert.equal(interim(state), "Bonjour tout");
  assert.equal(state.caret, 12);

  state = final(state, "s1", "Bonjour tout le monde.");
  assert.equal(state.value, "Bonjour tout le monde.");
  assert.equal(interimRange(state), null, "a finalized segment is ordinary text");
});

test("only the unstable slice is rewritten — never the whole field", () => {
  let state = beginLiveTranscript("Note: ", 6);
  state = delta(state, "s1", "premier");
  assert.equal(state.value, "Note: premier");
  state = delta(state, "s1", " jet");
  assert.equal(state.value, "Note: premier jet");
  assert.equal(interim(state), "premier jet");
  // What the user had written before dictating is untouched throughout.
  assert.equal(state.value.slice(0, state.start), "Note: ");
});

test("dictation lands at the caret, between what is already written on both sides", () => {
  let state = beginLiveTranscript("Hello world", 5);
  state = delta(state, "s1", "there");
  assert.equal(state.value, "Hello there world");
  state = final(state, "s1", "there");
  assert.equal(state.value, "Hello there world");
});

test("a selection is replaced, the way typing over it would", () => {
  const state = delta(beginLiveTranscript("keep this drop that", 10, 19), "s1", "and this");
  assert.equal(state.value, "keep this and this");
});

test("each finalized segment settles before the next one starts", () => {
  let state = beginLiveTranscript("", 0);
  state = final(delta(state, "s1", "Bonjour"), "s1", "Bonjour.");
  state = delta(state, "s2", "Comment");
  assert.equal(state.value, "Bonjour. Comment");
  assert.equal(interim(state), "Comment");
  state = final(state, "s2", "Comment ça va ?");
  assert.equal(state.value, "Bonjour. Comment ça va ?");
});

test("a segment that never completes is settled by the one that follows it", () => {
  let state = beginLiveTranscript("", 0);
  state = delta(state, "s1", "premier");
  state = delta(state, "s2", "second");
  assert.equal(state.value, "premier second");
  assert.equal(interim(state), "second", "only the newest segment is still unstable");
  state = final(state, "s2", "second segment");
  assert.equal(state.value, "premier second segment");
});

test("correcting finalized text mid-dictation is absorbed, and dictation continues after it", () => {
  let state = final(delta(beginLiveTranscript("", 0), "s1", "Bonjour"), "s1", "Bonjour");
  state = applyUserEdit(state, "Bonsoir");
  assert.equal(state.value, "Bonsoir");

  state = delta(state, "s2", "le monde");
  assert.equal(state.value, "Bonsoir le monde");
  state = final(state, "s2", "le monde");
  assert.equal(state.value, "Bonsoir le monde", "the correction survived everything that came after");
});

test("an edit before the transcript moves it instead of confusing it", () => {
  let state = final(delta(beginLiveTranscript("", 0), "s1", "monde"), "s1", "monde");
  state = applyUserEdit(state, "Bonjour monde");
  assert.equal(state.start, 8);
  state = delta(state, "s2", "entier");
  assert.equal(state.value, "Bonjour monde entier");
});

test("an edit after the transcript leaves the transcript where it is", () => {
  let state = delta(beginLiveTranscript("", 0), "s1", "bonjour");
  state = applyUserEdit(state, "bonjour !!");
  state = delta(state, "s1", " le monde");
  assert.equal(state.value, "bonjour le monde !!");
});

test("editing the live text claims it: no later update rewrites the user's version", () => {
  let state = final(delta(beginLiveTranscript("", 0), "s1", "Bonjour"), "s1", "Bonjour");
  state = delta(state, "s2", "mnde");
  assert.equal(state.value, "Bonjour mnde");

  state = applyUserEdit(state, "Bonjour monde");
  assert.equal(state.claimed, true);
  assert.equal(interimRange(state), null, "claimed text is the user's, not a hypothesis");

  // The provider's own version of that segment arrives late and is discarded.
  state = final(state, "s2", "Bonjour monde entier");
  assert.equal(state.value, "Bonjour monde");

  // Speech that came after the correction is still appended, not lost.
  state = delta(state, "s2", " aussi");
  assert.equal(state.value, "Bonjour monde aussi");
  state = final(state, "s2", "something else entirely");
  assert.equal(state.value, "Bonjour monde aussi");
});

test("deleting the live text claims the empty span rather than resurrecting it", () => {
  let state = delta(beginLiveTranscript("", 0), "s1", "euh euh");
  state = applyUserEdit(state, "");
  assert.equal(state.value, "");
  assert.equal(state.claimed, true);
  state = final(state, "s1", "euh euh");
  assert.equal(state.value, "", "the user deleted it; the final does not bring it back");
});

test("an edit spanning finalized and live text is absorbed whole", () => {
  let state = final(delta(beginLiveTranscript("", 0), "s1", "aaa"), "s1", "aaa");
  state = delta(state, "s2", "bbb");
  assert.equal(state.value, "aaa bbb");
  state = applyUserEdit(state, "zzz");
  assert.equal(state.value, "zzz");
  assert.equal(state.claimed, true);
  state = final(state, "s2", "bbb");
  assert.equal(state.value, "zzz");
});

test("stopping keeps whatever was on screen, finalized or not", () => {
  let state = delta(beginLiveTranscript("", 0), "s1", "une phrase inachevée");
  state = endLiveTranscript(state);
  assert.equal(state.value, "une phrase inachevée");
  assert.equal(interimRange(state), null);
  assert.equal(state.segment, null);
});

test("the caret follows the words as they arrive, and stays put for text after them", () => {
  let state = beginLiveTranscript("tail", 0);
  state = delta(state, "s1", "mot");
  assert.equal(state.value, "mot tail", "a separator is written once, ahead of the text already there");
  assert.equal(state.caret, 3);
  state = delta(state, "s1", "s ajoutés");
  assert.equal(state.value, "mots ajoutés tail");
  assert.equal(state.caret, 12, "the caret sits at the end of the live words, not at the end of the field");
});

test("an empty final keeps the words the user already watched appear", () => {
  let state = delta(beginLiveTranscript("", 0), "s1", "quelque chose");
  state = final(state, "s1", "   ");
  assert.equal(state.value, "quelque chose");
});

test("the detected language is carried along when the provider reports one", () => {
  let state = delta(beginLiveTranscript("", 0), "s1", "Bonjour", "fr");
  assert.equal(state.language, "fr");
  state = final(state, "s1", "Bonjour", "fr");
  state = delta(state, "s2", "Hello", "en");
  assert.equal(state.language, "en", "switching language mid-dictation needs no setting");
});

test("the replaced span between two strings is the minimal one", () => {
  assert.deepEqual(spliceBetween("abc", "abc"), { start: 3, oldEnd: 3, newEnd: 3 });
  assert.deepEqual(spliceBetween("abc", "abXc"), { start: 2, oldEnd: 2, newEnd: 3 });
  assert.deepEqual(spliceBetween("abc", "ac"), { start: 1, oldEnd: 2, newEnd: 1 });
  assert.deepEqual(spliceBetween("", "hello"), { start: 0, oldEnd: 0, newEnd: 5 });
});

test("a stray edit that changes nothing is not an edit", () => {
  const state = delta(beginLiveTranscript("", 0), "s1", "texte");
  assert.equal(applyUserEdit(state, state.value), state);
});

// Mission #49: several items in flight at once.

function commit(state: LiveTranscriptState, item: string, previous: string | null) {
  return applyTranscriptCommit(state, { item_id: item, previous_item_id: previous });
}

test("a final arriving after the next segment's deltas lands in its own range, in speech order", () => {
  let state = beginLiveTranscript("", 0);
  state = commit(state, "s1", null);
  state = delta(state, "s1", "bonjour tout");
  state = commit(state, "s2", "s1");
  state = delta(state, "s2", "comment");
  state = delta(state, "s2", " ça");
  assert.equal(state.value, "bonjour tout comment ça");
  assert.deepEqual(interimRanges(state).map(({ start, end }) => state.value.slice(start, end)), ["bonjour tout", "comment ça"]);

  state = final(state, "s1", "Bonjour tout le monde.");
  assert.equal(state.value, "Bonjour tout le monde. comment ça", "no duplication, s1 then s2");
  assert.equal(interim(state), "comment ça");
  assert.equal(state.caret, state.value.length, "the caret stays at the end of the latest speech");

  state = delta(state, "s2", " va");
  state = final(state, "s2", "Comment ça va ?");
  assert.equal(state.value, "Bonjour tout le monde. Comment ça va ?");
  assert.equal(interimRange(state), null);
});

test("finals arriving in reverse order still read in speech order", () => {
  let state = beginLiveTranscript("Notes: ", 7);
  state = delta(state, "a", "un");
  state = delta(state, "b", "deux");
  state = delta(state, "c", "trois");
  state = final(state, "c", "Trois.");
  state = final(state, "a", "Un.");
  state = final(state, "b", "Deux.");
  assert.equal(state.value, "Notes: Un. Deux. Trois.");
});

test("the committed chain places an item heard late before the items spoken after it", () => {
  let state = beginLiveTranscript("", 0);
  state = commit(state, "s1", null);
  state = commit(state, "s2", "s1");
  state = commit(state, "s3", "s2");
  // s3's transcript arrives first, then s2's, then s1's.
  state = delta(state, "s3", "troisième");
  state = delta(state, "s2", "deuxième");
  state = final(state, "s1", "Premier.");
  assert.equal(state.value, "Premier. deuxième troisième");
  assert.deepEqual(
    state.ranges.map((range) => range.item),
    ["s1", "s2", "s3"],
  );
});

test("without a chain, items keep the order they first appeared in", () => {
  let state = beginLiveTranscript("", 0);
  state = delta(state, "x", "premier");
  state = delta(state, "y", "second");
  state = final(state, "x", "Premier");
  assert.equal(state.value, "Premier second");
  // A chain naming other items does not move ranges it says nothing about.
  state = commit(state, "z", "unknown");
  state = delta(state, "z", "troisième");
  assert.equal(state.value, "Premier second troisième");
  assert.deepEqual(
    state.ranges.map((range) => range.item),
    ["x", "y", "z"],
  );
});

test("a straggling delta after its item's final does not duplicate the words", () => {
  let state = final(delta(beginLiveTranscript("", 0), "s1", "Bonjour"), "s1", "Bonjour.");
  state = delta(state, "s1", "Bonjour");
  assert.equal(state.value, "Bonjour.");
});

test("claiming one pending range leaves the other pending ranges live", () => {
  let state = beginLiveTranscript("", 0);
  state = delta(state, "s1", "aaa");
  state = delta(state, "s2", "bbb");
  state = delta(state, "s3", "ccc");
  assert.equal(state.value, "aaa bbb ccc");

  // The user corrects the middle segment.
  state = applyUserEdit(state, "aaa BBB ccc");
  assert.deepEqual(
    state.ranges.map((range) => range.claimed),
    [false, true, false],
  );
  assert.deepEqual(interimRanges(state).map(({ start, end }) => state.value.slice(start, end)), ["aaa", "ccc"]);

  // Every range still resolves on its own: s1 and s3 take their finals, s2 keeps the user's text.
  state = final(state, "s1", "Aaa");
  state = final(state, "s2", "bbb");
  state = final(state, "s3", "Ccc");
  assert.equal(state.value, "Aaa BBB Ccc");
});

test("an edit before a pending range slides it; an edit between ranges belongs to neither", () => {
  let state = beginLiveTranscript("", 0);
  state = delta(state, "s1", "un");
  state = delta(state, "s2", "deux");
  // Text typed right after s1 is outside every range.
  state = applyUserEdit(state, "un, et deux");
  assert.equal(state.claimed, false);
  state = final(state, "s1", "Un");
  state = final(state, "s2", "Deux");
  assert.equal(state.value, "Un, et Deux");
});

test("an edit spanning two pending ranges claims both without overlapping them", () => {
  let state = beginLiveTranscript("", 0);
  state = delta(state, "s1", "aaa");
  state = delta(state, "s2", "bbb");
  state = delta(state, "s3", "ccc");
  state = applyUserEdit(state, "aXb ccc");
  assert.deepEqual(
    state.ranges.map((range) => [range.claimed, state.value.slice(range.start, range.start + range.settled + range.pending)]),
    [
      [true, "aX"],
      [true, "b"],
      [false, " ccc"],
    ],
  );
  state = final(state, "s1", "aaa");
  state = final(state, "s2", "bbb");
  state = final(state, "s3", "Ccc");
  assert.equal(state.value, "aXb Ccc");
});

test("the cursor follows live text only from where live transcription last placed it", () => {
  const splices = [{ at: 5, removed: 0, inserted: 4 }];
  // At the last placed position: it moves to the new one.
  assert.deepEqual(placeCursor({ start: 10, end: 10 }, 10, 14, splices), { start: 14, end: 14 });
  // Anywhere else: shifted by what was inserted before it.
  assert.deepEqual(placeCursor({ start: 8, end: 8 }, 10, 14, splices), { start: 12, end: 12 });
  // Text inserted after it, or exactly at it, leaves it alone.
  assert.deepEqual(placeCursor({ start: 2, end: 5 }, 10, 14, splices), { start: 2, end: 5 });
  // A selection ending on the placed position is still the user's own.
  assert.deepEqual(placeCursor({ start: 3, end: 10 }, 10, 14, splices), { start: 3, end: 14 });
  // Nothing placed yet: only ever shifted.
  assert.deepEqual(placeCursor({ start: 10, end: 10 }, null, 14, splices), { start: 14, end: 14 });
  assert.deepEqual(placeCursor({ start: 0, end: 0 }, null, 14, splices), { start: 0, end: 0 });
});

test("the cursor shift counts removals, and splices in order", () => {
  // A hypothesis of 6 characters at 4 rewritten to 3.
  assert.deepEqual(placeCursor({ start: 20, end: 20 }, 10, 7, [{ at: 4, removed: 6, inserted: 3 }]), { start: 17, end: 17 });
  // A position inside rewritten text stays within the replacement.
  assert.deepEqual(placeCursor({ start: 9, end: 9 }, null, 7, [{ at: 4, removed: 6, inserted: 3 }]), { start: 7, end: 7 });
  assert.deepEqual(
    placeCursor({ start: 10, end: 10 }, null, 0, [
      { at: 0, removed: 0, inserted: 2 },
      { at: 1, removed: 3, inserted: 0 },
    ]),
    { start: 9, end: 9 },
  );
});

test("a transcript update's splice drives the cursor of a user working elsewhere", () => {
  let state = beginLiveTranscript("Titre\n", 6);
  state = delta(state, "s1", "premier");
  state = delta(state, "s2", "second");
  const before = state;
  state = final(state, "s1", "Premier jet complet.");
  const splice = textSplice(before.value, state.value);
  // The user was at the end of the field, which is where speech was landing.
  const end = before.value.length;
  assert.deepEqual(placeCursor({ start: end, end }, before.caret, state.caret, [splice]), {
    start: state.value.length,
    end: state.value.length,
  });
  // The user was reading the title: nothing inserted before them, nothing moves.
  assert.deepEqual(placeCursor({ start: 2, end: 2 }, before.caret, state.caret, [splice]), { start: 2, end: 2 });
});
