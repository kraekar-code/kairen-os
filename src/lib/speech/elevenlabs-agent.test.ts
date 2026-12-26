import assert from "node:assert/strict";
import test from "node:test";
import { agentCreateRequest, ASK_VEQI_TOOL, askVeqiToolRequest, createElevenLabsAgent, elevenLabsConversationToken, readElevenLabsAgentId } from "./elevenlabs-agent";
import { SpeechError } from "./errors";

const config = { apiKey: "k", url: "https://api.elevenlabs.io" };

test("the ask_veqi tool waits for the browser's answer, with the question as its one required parameter", () => {
  const tool = askVeqiToolRequest().tool_config as Record<string, unknown>;
  assert.deepEqual([tool.type, tool.name, tool.expects_response, tool.response_timeout_secs], ["client", ASK_VEQI_TOOL, true, 120]);
  assert.deepEqual((tool.parameters as { required: string[] }).required, ["question"]);
});

test("the agent uses the tool and the voice, and lets each conversation override its prompt and voice", () => {
  const request = agentCreateRequest("voice1", "tool1") as { conversation_config: { agent: { prompt: { tool_ids: string[] } }; tts: { voice_id: string } }; platform_settings: unknown };
  assert.deepEqual(request.conversation_config.agent.prompt.tool_ids, ["tool1"]);
  assert.equal(request.conversation_config.tts.voice_id, "voice1");
  assert.deepEqual(request.platform_settings, { overrides: { conversation_config_override: { agent: { prompt: { prompt: true } }, tts: { voice_id: true } } } });
});

test("creating the agent creates the tool first, then the agent with its ID", async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (url.endsWith("/v1/convai/tools")) return Response.json({ id: "tool1" });
    assert.deepEqual(JSON.parse(String(init.body)).conversation_config.agent.prompt.tool_ids, ["tool1"]);
    return Response.json({ agent_id: "agent1" });
  }) as typeof fetch;
  assert.equal(await createElevenLabsAgent({ voiceId: "v", config, fetchImpl }), "agent1");
  assert.deepEqual(calls, ["POST https://api.elevenlabs.io/v1/convai/tools", "POST https://api.elevenlabs.io/v1/convai/agents/create"]);
});

test("a conversation token comes from the agent's token endpoint; a refused key is an authentication error", async () => {
  const ok = (async (url: string) => {
    assert.equal(url, "https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent1");
    return Response.json({ token: "t" });
  }) as typeof fetch;
  assert.equal(await elevenLabsConversationToken({ agentId: "agent1", config, fetchImpl: ok }), "t");
  const refused = (async () => new Response("{}", { status: 401 })) as typeof fetch;
  await assert.rejects(elevenLabsConversationToken({ agentId: "a", config, fetchImpl: refused }), (error: SpeechError) => error.code === "authentication");
  await assert.rejects(elevenLabsConversationToken({ agentId: "a", config: { url: "u" } }), (error: SpeechError) => error.code === "not_configured");
});

test("the agent ID can be pinned by the environment", () => {
  assert.equal(readElevenLabsAgentId({ ELEVENLABS_AGENT_ID: "agent9" } as unknown as NodeJS.ProcessEnv), "agent9");
  assert.equal(readElevenLabsAgentId({} as NodeJS.ProcessEnv), undefined);
});
