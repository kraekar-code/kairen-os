import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { VEQI_ATTENTION_CARDS_FLAG, veqiAttentionCardsEnabled } from "@/lib/feature-flags";

/** Veqi's opening message in the dock (Missions #234, #242) is gated by ren-attention-cards. */

function registered(): unknown {
  return JSON.parse(readFileSync(path.join(process.cwd(), "feature-flags", `${VEQI_ATTENTION_CARDS_FLAG}.json`), "utf8")).enabled;
}

test("ren-attention-cards has its own file, and FEATURE_FLAG_REN_ATTENTION_CARDS wins over it either way", () => {
  // A release activates the flag by flipping its file: read the registered value.
  assert.equal(typeof registered(), "boolean");
  assert.equal(veqiAttentionCardsEnabled({}), registered());
  assert.equal(veqiAttentionCardsEnabled({ FEATURE_FLAG_REN_ATTENTION_CARDS: "true" }), true);
  assert.equal(veqiAttentionCardsEnabled({ FEATURE_FLAG_REN_ATTENTION_CARDS: "false" }), false);
});
