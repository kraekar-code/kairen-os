import assert from "node:assert/strict";
import test from "node:test";
import type { VeqiEffort } from "@/veqi/core/types";
import type { AssistantProposal } from "@/lib/control-plane/assistant";
import type { WriteProposalCard } from "@/lib/control-plane/write-proposal-card";
import { delegateQuestion, sessionCards, type VoiceSendOptions, type VoiceThreadMessage } from "./useVeqiVoice";
import { voiceEffort } from "./voice-effort";

/** Mission #414: a question asked out loud goes at "simple" (Haiku) unless the owner asks for more. */

function sent(question: string, selected?: VeqiEffort) {
  const calls: Array<{ text: string; options?: VoiceSendOptions }> = [];
  delegateQuestion((text, options) => calls.push({ text, options }), question, selected);
  assert.equal(calls.length, 1);
  return calls[0];
}

test("a delegated question with no keyword and no choice made goes at effort simple", () => {
  // Node has no localStorage: the call view's choice falls back to Fast.
  assert.deepEqual(sent("Où en est la mission 12 ?"), { text: "Où en est la mission 12 ?", options: { effort: "simple" } });
  assert.equal(sent("Où en est la mission 12 ?", "simple").options?.effort, "simple");
});

test("the call view's Balanced sends balanced, Deep sends complex", () => {
  assert.equal(sent("Où en est la mission 12 ?", "balanced").options?.effort, "balanced");
  assert.equal(sent("Où en est la mission 12 ?", "complex").options?.effort, "complex");
});

test("a phrase asking for more thought wins over Fast", () => {
  assert.equal(voiceEffort("Réfléchis bien : faut-il découper la mission ?", "simple"), "balanced");
  assert.equal(voiceEffort("Fais une analyse en profondeur du dépôt", "simple"), "balanced");
  assert.equal(voiceEffort("Réfléchis vraiment à fond avant de répondre", "simple"), "complex");
  assert.equal(sent("réfléchis vraiment à fond, quel plan ?", "simple").options?.effort, "complex");
});

test("the English phrases ask for the same efforts as the French ones", () => {
  assert.equal(voiceEffort("Think carefully: should we split the mission?"), "balanced");
  assert.equal(voiceEffort("Think hard about this"), "balanced");
  assert.equal(voiceEffort("Give me an in depth analysis of the repository"), "balanced");
  assert.equal(voiceEffort("Analyze in-depth why it fails"), "balanced");
  assert.equal(voiceEffort("Think really hard before you answer"), "complex");
  assert.equal(voiceEffort("think very hard, which plan?"), "complex");
});

test("a phrase counts only as whole words", () => {
  assert.equal(voiceEffort("I think hardware is the problem"), "simple");
});

test("the phrases are found whatever the case, accents or spacing of the transcript", () => {
  assert.equal(voiceEffort("REFLECHIS  BIEN à ça"), "balanced");
  assert.equal(voiceEffort("reflechis vraiment a fond"), "complex");
  assert.equal(voiceEffort("Analyse   en profondeur"), "balanced");
});

test("without a phrase the call view's choice holds, and Fast is the default", () => {
  assert.equal(voiceEffort("Bonjour Veqi"), "simple");
  assert.equal(voiceEffort("Réfléchis à la question", "balanced"), "balanced");
  assert.equal(voiceEffort("Bien sûr, réfléchis", "complex"), "complex");
});

/** Mission #415: the cards Veqi proposes during a call also show in the call view, and a new call starts with none. */

const missionWrite: WriteProposalCard = {
  action: "create_mission",
  projectSlug: "snapnotes",
  projectName: "Snapnotes",
  title: "Offline sync",
  summary: "Make notes editable offline.",
  confirmLabel: "Create this mission",
  pendingLabel: "Creating…",
  fields: { request: "Offline sync" },
};
const missionCard: AssistantProposal = { kind: "write", card: missionWrite };
const explorationCard: AssistantProposal = { kind: "write", card: { ...missionWrite, action: "create_exploration", title: "Why do users churn?", fields: { question: "Why do users churn?" } } };

function message(id: string, role: "user" | "assistant", proposals: AssistantProposal[] = []): VoiceThreadMessage {
  return { id, role, content: "", status: "done", proposals };
}

test("no call running, or a call with no card proposed yet, gives no card", () => {
  const thread = [message("u1", "user"), message("a1", "assistant", [missionCard])];
  assert.deepEqual(sessionCards(thread, null), []);
  assert.deepEqual(sessionCards(thread, thread.length), []);
  assert.deepEqual(sessionCards([...thread, message("u2", "user"), message("a2", "assistant")], thread.length), []);
});

test("the call's cards are those of Veqi's answers since the call started, in their order, keyed by message", () => {
  const before = [message("u1", "user"), message("a1", "assistant", [missionCard])];
  const thread = [...before, message("u2", "user"), message("a2", "assistant", [missionCard, explorationCard]), message("u3", "user"), message("a3", "assistant", [explorationCard])];
  assert.deepEqual(sessionCards(thread, before.length), [
    { key: "a2:0", proposal: missionCard },
    { key: "a2:1", proposal: explorationCard },
    { key: "a3:0", proposal: explorationCard },
  ]);
});

test("a card streamed into the answer still under way shows at once", () => {
  const streaming: VoiceThreadMessage = { ...message("a1", "assistant", [missionCard]), status: "streaming" };
  assert.deepEqual(sessionCards([message("u1", "user"), streaming], 0), [{ key: "a1:0", proposal: missionCard }]);
});

test("a call reopened starts from the thread's end: the previous call's cards are gone", () => {
  const first = [message("u1", "user"), message("a1", "assistant", [missionCard])];
  assert.equal(sessionCards(first, 0).length, 1);
  // Ending the call clears its start (null); the next one starts at the thread's length.
  assert.deepEqual(sessionCards(first, null), []);
  assert.deepEqual(sessionCards(first, first.length), []);
  const second = [...first, message("u2", "user"), message("a2", "assistant", [explorationCard])];
  assert.deepEqual(sessionCards(second, first.length), [{ key: "a2:0", proposal: explorationCard }]);
});

test("a message without an id is keyed by its place in the thread", () => {
  const thread: VoiceThreadMessage[] = [{ role: "user", content: "", status: "done" }, { role: "assistant", content: "", status: "done", proposals: [missionCard] }];
  assert.deepEqual(sessionCards(thread, 0), [{ key: "1:0", proposal: missionCard }]);
});
