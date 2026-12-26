// Starts Veqi's phone-call bridge (src/lib/control-plane/channels/voice-bridge-main.ts)
// as a persistent process: Twilio's Media Streams hold a WebSocket for the
// whole call, which the serverless app cannot. Run with `npm run voice-bridge`
// where the app's environment is set (TWILIO_*, the store's, AUTH_SECRET, and
// OPENAI_API_KEY unless the key is entered in Settings).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const { startVoiceBridge } = await jiti.import(path.join(root, "src/lib/control-plane/channels/voice-bridge-main.ts"));

if (!(await startVoiceBridge(process.env))) {
  console.error("The voice bridge is off: turn on ren-multi-channel and set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VOICE_STREAM_URL and an OpenAI key (OPENAI_API_KEY, or Settings, AI connection).");
  process.exit(1);
}
