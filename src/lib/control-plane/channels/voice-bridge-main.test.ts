import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";

test("the voice bridge starts on the OpenAI key entered in Settings, and stays off without any", async () => {
  // The control plane is the process's own: set before it is first read.
  Object.assign(process.env, { KAIREN_STORE: "memory", VEQI_STORE: "memory", AUTH_SECRET: "a-server-secret" });
  delete process.env.OPENAI_API_KEY;
  const { startVoiceBridge } = await import("./voice-bridge-main");
  const { getControlPlane } = await import("../runtime");
  const env = { FEATURE_FLAG_REN_MULTI_CHANNEL: "true", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_VOICE_STREAM_URL: "wss://bridge.example/twilio/stream", KAIREN_VOICE_BRIDGE_PORT: "48787" } as unknown as NodeJS.ProcessEnv;

  assert.equal(await startVoiceBridge(env), undefined);

  await getControlPlane().connection.setKey("openai", "sk-entered-in-settings");
  const server = await startVoiceBridge(env);
  assert.ok(server);
  if (!server.listening) await once(server, "listening");
  server.close();
});
