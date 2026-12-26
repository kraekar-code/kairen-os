import { providerKey } from "../ai-providers";
import { readEnvValue } from "../env";

/** The ElevenLabs account Veqi's voice runs on, when Veqi's settings pick ElevenLabs (`elevenlabs-agent.ts`). */

export const ELEVENLABS_ENV = {
  url: "KAIREN_ELEVENLABS_URL",
} as const;

export const DEFAULT_ELEVENLABS_URL = "https://api.elevenlabs.io";

export interface ElevenLabsConfiguration {
  apiKey?: string;
  url: string;
}

export function readElevenLabsConfiguration(env: NodeJS.ProcessEnv): ElevenLabsConfiguration {
  const apiKey = providerKey(env, "elevenlabs");
  return { ...(apiKey ? { apiKey } : {}), url: (readEnvValue(env, ELEVENLABS_ENV.url) ?? DEFAULT_ELEVENLABS_URL).replace(/\/+$/, "") };
}
