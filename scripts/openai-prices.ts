/**
 * Compares Kairen's OpenAI prices (src/lib/control-plane/openai-prices.ts)
 * with LiteLLM's machine-readable price list, and prints what differs: a
 * price that changed, a model the table does not have, a model the table
 * has that is gone or retiring.
 *
 *   npm run prices:openai
 *   npm run prices:openai -- --from model_prices.json   # a copy downloaded beforehand
 *
 * It changes nothing. LiteLLM is a second-hand source, maintained by hand:
 * what it reports is a lead to check against OpenAI's pricing page, which is
 * what the `update-openai-prices` skill does with it. Behind a proxy, Node's
 * fetch needs NODE_USE_ENV_PROXY=1 (Node 22.21+), or download the file and
 * pass --from.
 */
import { readFileSync } from "node:fs";
import { OPENAI_ALIASES, OPENAI_PRICES, OPENAI_PRICES_CHECKED_ON, type OpenAIListPrice, type OpenAIRates } from "../src/lib/control-plane/openai-prices";
import { BUILT_IN_PRICES, lookupPrice, SNAPSHOT_SUFFIX, type ModelRates } from "../src/lib/control-plane/usage";

const SOURCE_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

/** What openai-prices.ts leaves out on purpose: fine-tunes, legacy GPT-4 and GPT-3.5 Turbo, audio, realtime, search, image and transcription. */
const LEFT_OUT = /^ft:|^gpt-(3\.5|4)(-|$)|audio|realtime|transcribe|tts|image|(^|-)search(-|$)|computer-use/;

/** A retirement closer than this is announced. */
const RETIRING_WITHIN_DAYS = 60;

interface UpstreamEntry {
  litellm_provider?: string;
  mode?: string;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
  input_cost_per_token_above_272k_tokens?: number;
  output_cost_per_token_above_272k_tokens?: number;
  cache_read_input_token_cost_above_272k_tokens?: number;
  cache_creation_input_token_cost_above_272k_tokens?: number;
  deprecation_date?: string;
}

interface Upstream {
  price: OpenAIListPrice;
  retiresOn?: string;
}

function perMillion(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 1e12) / 1e6 : undefined;
}

async function loadSource(args: string[]): Promise<Record<string, unknown>> {
  const from = args.indexOf("--from");
  if (from >= 0) {
    const file = args[from + 1];
    if (!file) throw new Error("--from needs a file");
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  }
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error(`${SOURCE_URL} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

function rates(input: unknown, cachedInput: unknown, cacheWrite: unknown, output: unknown): OpenAIRates | undefined {
  const [inputUsd, cachedUsd, writeUsd, outputUsd] = [input, cachedInput, cacheWrite, output].map(perMillion);
  if (inputUsd === undefined || outputUsd === undefined) return undefined;
  return { input: inputUsd, ...(cachedUsd !== undefined ? { cachedInput: cachedUsd } : {}), ...(writeUsd !== undefined ? { cacheWrite: writeUsd } : {}), output: outputUsd };
}

/** OpenAI's text models in the source, by model ID, with their Standard prices. */
function openAITextModels(source: Record<string, unknown>): Map<string, Upstream> {
  const models = new Map<string, Upstream>();
  for (const [model, raw] of Object.entries(source)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as UpstreamEntry;
    if (entry.litellm_provider !== "openai" || (entry.mode !== "chat" && entry.mode !== "responses") || LEFT_OUT.test(model)) continue;
    const short = rates(entry.input_cost_per_token, entry.cache_read_input_token_cost, entry.cache_creation_input_token_cost, entry.output_cost_per_token);
    if (!short) continue;
    const longContext = rates(
      entry.input_cost_per_token_above_272k_tokens,
      entry.cache_read_input_token_cost_above_272k_tokens,
      entry.cache_creation_input_token_cost_above_272k_tokens,
      entry.output_cost_per_token_above_272k_tokens,
    );
    const price: OpenAIListPrice = { ...short, ...(longContext ? { longContext } : {}) };
    models.set(model, { price, ...(typeof entry.deprecation_date === "string" ? { retiresOn: entry.deprecation_date } : {}) });
  }
  return models;
}

function sameRates(a: OpenAIRates | undefined, b: OpenAIRates | undefined): boolean {
  if (!a || !b) return a === b;
  return a.input === b.input && a.output === b.output && a.cachedInput === b.cachedInput && a.cacheWrite === b.cacheWrite;
}

function samePrice(a: OpenAIListPrice, b: OpenAIListPrice): boolean {
  return sameRates(a, b) && sameRates(a.longContext, b.longContext);
}

function listRates(rates: ModelRates): OpenAIRates {
  return {
    input: rates.inputPerMillionUsd,
    ...(rates.cacheReadPerMillionUsd !== undefined ? { cachedInput: rates.cacheReadPerMillionUsd } : {}),
    ...(rates.cacheWritePerMillionUsd !== undefined ? { cacheWrite: rates.cacheWritePerMillionUsd } : {}),
    output: rates.outputPerMillionUsd,
  };
}

/** The price Kairen applies to a model today, in the table's terms, or undefined. */
function kairenPrice(model: string): OpenAIListPrice | undefined {
  const price = lookupPrice(BUILT_IN_PRICES, "openai", model);
  if (!price) return undefined;
  return { ...listRates(price), ...(price.longContext ? { longContext: listRates(price.longContext) } : {}) };
}

function describe(price: OpenAIListPrice): string {
  const money = (value: number | undefined) => (value === undefined ? "—" : `$${value}`);
  const line = (rates: OpenAIRates) => `${money(rates.input)} in / ${money(rates.cachedInput)} cached / ${money(rates.cacheWrite)} cache write / ${money(rates.output)} out`;
  return `${line(price)}${price.longContext ? `; above 272K ${line(price.longContext)}` : ""}`;
}

function fields(rates: OpenAIRates): string {
  const list = [`input: ${rates.input}`];
  if (rates.cachedInput !== undefined) list.push(`cachedInput: ${rates.cachedInput}`);
  if (rates.cacheWrite !== undefined) list.push(`cacheWrite: ${rates.cacheWrite}`);
  list.push(`output: ${rates.output}`);
  return list.join(", ");
}

/** The line to paste into OPENAI_PRICES. */
function row(model: string, price: OpenAIListPrice): string {
  return `"${model}": { ${fields(price)}${price.longContext ? `, longContext: { ${fields(price.longContext)} }` : ""} },`;
}

async function main(): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + RETIRING_WITHIN_DAYS * 86_400_000).toISOString().slice(0, 10);
  const upstream = openAITextModels(await loadSource(process.argv.slice(2)));

  const changed: string[] = [];
  const added: string[] = [];
  const retiring: string[] = [];
  for (const [model, { price, retiresOn }] of [...upstream.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (retiresOn && retiresOn <= today) continue;
    // A snapshot priced like its model says nothing its model does not.
    const snapshotOf = model.replace(SNAPSHOT_SUFFIX, "");
    const base = snapshotOf !== model ? upstream.get(snapshotOf) : undefined;
    if (base && samePrice(base.price, price)) continue;
    const ours = kairenPrice(model);
    if (!ours) added.push(`  ${row(model, price)}${retiresOn ? `  // retires ${retiresOn}` : ""}`);
    else if (!samePrice(ours, price)) changed.push(`  ${model}\n    Kairen:  ${describe(ours)}\n    LiteLLM: ${describe(price)}\n    ${row(model, price)}`);
    if (ours && retiresOn && retiresOn <= soon && OPENAI_PRICES[model]) retiring.push(`  ${model}: retires ${retiresOn}`);
  }
  const gone = [...Object.keys(OPENAI_PRICES), ...Object.keys(OPENAI_ALIASES)]
    .filter((model) => {
      const entry = upstream.get(model);
      return !entry || (entry.retiresOn !== undefined && entry.retiresOn <= today);
    })
    .map((model) => {
      const retiredOn = upstream.get(model)?.retiresOn;
      return `  ${model}: ${retiredOn ? `retired ${retiredOn}` : "not in LiteLLM's OpenAI text models"}`;
    });

  console.log(`Kairen's OpenAI prices, checked on ${OPENAI_PRICES_CHECKED_ON}, against LiteLLM on ${today} (${upstream.size} OpenAI text models).\n`);
  const section = (title: string, lines: string[]) => console.log(`${title} (${lines.length})\n${lines.length ? lines.join("\n") : "  none"}\n`);
  section("Price differs", changed);
  section("Not in Kairen's table", added);
  section("In Kairen's table, gone upstream", gone);
  section(`Retiring within ${RETIRING_WITHIN_DAYS} days`, retiring);
  console.log("Leads, not facts: confirm each on https://developers.openai.com/api/docs/pricing before editing openai-prices.ts.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
