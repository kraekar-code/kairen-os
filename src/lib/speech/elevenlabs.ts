import { readEnvValue } from "../council/provider-config";

/** The ElevenLabs account Veqi's voice runs on, when Veqi's settings pick ElevenLabs (`elevenlabs-agent.ts`). */

export const ELEVENLABS_ENV = {
  apiKey: "ELEVENLABS_API_KEY",
  url: "KAIREN_ELEVENLABS_URL",
} as const;

export const DEFAULT_ELEVENLABS_URL = "https://api.elevenlabs.io";

export interface ElevenLabsConfiguration {
  apiKey?: string;
  url: string;
}

export function readElevenLabsConfiguration(env: NodeJS.ProcessEnv = process.env): ElevenLabsConfiguration {
  const apiKey = readEnvValue(env, ELEVENLABS_ENV.apiKey);
  return { ...(apiKey ? { apiKey } : {}), url: (readEnvValue(env, ELEVENLABS_ENV.url) ?? DEFAULT_ELEVENLABS_URL).replace(/\/+$/, "") };
}
