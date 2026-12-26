import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AiKeyRow, AiModeForm, CompatibleService, PlanSteps, type AiKeyView, type CompatibleView } from "./ai-connection";
import { VeqiModelEditor } from "./veqi-model-editor";
import { VeqiVoiceEditor } from "./veqi-voice-editor";

const nothing = async () => ({});
const VIEW: AiKeyView = { provider: "openai", label: "OpenAI", use: "Voice", variable: "OPENAI_API_KEY", source: "none", url: "https://platform.openai.com/api-keys" };
const row = (view: Partial<AiKeyView>, canStore = true) => renderToStaticMarkup(<AiKeyRow view={{ ...VIEW, ...view }} canStore={canStore} save={nothing} remove={nothing} />);

test("a key can be entered only where Kairen can keep it, and a stored one shows its last characters alone", () => {
  assert.match(row({}), /type="password"/);
  assert.match(row({}), /Test and save/);
  const stored = row({ source: "stored", hint: "9xyz" });
  assert.match(stored, /ends in <span[^>]*>9xyz/);
  assert.doesNotMatch(stored, /<input/);
  const environment = row({ source: "environment" });
  assert.match(environment, /OPENAI_API_KEY[^]*wins over a key entered here/);
  assert.doesNotMatch(environment, /<input|Remove</);
  assert.match(row({ source: "unreadable" }), /AUTH_SECRET changed[^]*type="password"/);
  assert.doesNotMatch(row({}, false), /<input/);
  assert.match(row({}, false), /needs AUTH_SECRET/);
});

test("the plan's steps never ask for the token, and the keys hide while the missions run on it", () => {
  const form = (mode: "api" | "plan") => renderToStaticMarkup(<AiModeForm action={nothing} mode={mode} keys={<p>KEYS</p>} plan={<PlanSteps readiness={<p>READY</p>} />} />);
  assert.match(form("api"), /KEYS/);
  const plan = form("plan");
  assert.match(plan, /claude setup-token[^]*CLAUDE_CODE_OAUTH_TOKEN[^]*Never paste this token into Kairen[^]*READY/);
  assert.doesNotMatch(plan, /KEYS|<input(?! type="hidden")/);
});

test("Veqi's settings keep a choice without a key visible, with the key to add", () => {
  const providers = [
    { id: "claude", label: "Claude", models: [], missing: "an Anthropic API key" },
    { id: "openai", label: "OpenAI", models: [{ id: "openai.gpt-6-luna", label: "GPT-6 Luna" }] },
  ];
  const model = renderToStaticMarkup(<VeqiModelEditor action={nothing} providers={providers} revision={1} />);
  assert.match(model, /Needs an Anthropic API key/);
  assert.match(model, /value="openai:openai\.gpt-6-luna"/);
  assert.match(renderToStaticMarkup(<VeqiModelEditor action={nothing} providers={providers} revision={1} current={{ provider: "claude" }} />), /href="\/settings\/connection"/);
  const voice = renderToStaticMarkup(<VeqiVoiceEditor action={nothing} basedOn="" defaults={{ model: "gpt-live-1", voice: "brise" }} missing={["elevenlabs"]} />);
  assert.match(voice, /Needs an ElevenLabs API key/);
  assert.match(voice, /<input[^>]*placeholder="brise"[^>]*name="openAiVoice"/);
  assert.match(voice, /value="sillage"/);
});

test("another service shows its address and models, never its key, and is read-only when the deployment sets it", () => {
  const render = (view: Partial<CompatibleView>, canStore = true) => renderToStaticMarkup(<CompatibleService view={{ source: "none", models: [], keyed: false, ...view }} canStore={canStore} save={nothing} remove={nothing} />);
  const empty = render({});
  assert.match(empty, /name="url"[^]*name="key"[^]*name="models"[^]*Test and save/);
  assert.doesNotMatch(empty, /Remove/);
  const stored = render({ source: "stored", url: "https://openrouter.ai/api/v1", models: ["a/b", "c"], keyed: true, hint: "9xyz" });
  assert.match(stored, /value="https:\/\/openrouter\.ai\/api\/v1"[^]*ends in <span[^>]*>9xyz[^]*a\/b\nc[^]*Remove/);
  assert.match(render({}, false), /name="key"[^>]*disabled|disabled[^>]*name="key"/);
  const environment = render({ source: "environment", url: "http://localhost:11434/v1", models: ["llama3.1:8b"] });
  assert.match(environment, /Set on the deployment[^]*llama3\.1:8b/);
  assert.doesNotMatch(environment, /<input|<button/);
});
