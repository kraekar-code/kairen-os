// The seam between the side panel (plain TypeScript) and Veqi's voice (the
// app's React components, bundled apart into voice.js and loaded when the
// session is detected).
import type { SendResult } from "./kairen.js";
import type { MissionDraft, TabContext } from "./tab-context.js";

/** What the voice does in the browser and in Kairen (voice-tools.ts), injected so voice.js holds no extension API. */
export type VoiceTools = {
  /** The current tab: URL, title, mapped project, the element picked in Comment mode. */
  tabContext(): Promise<TabContext>;
  createMission(draft: MissionDraft, context: TabContext, withScreenshot: boolean): Promise<SendResult>;
  addInstruction(number: number, instruction: string, context: TabContext, withScreenshot: boolean): Promise<SendResult>;
};

/** Mounts Veqi's voice in `target`; the returned function unmounts it and ends the call. */
export type MountVoice = (target: HTMLElement, options: { baseUrl: string; tools: VoiceTools }) => () => void;

export const VOICE_MODULE = "./voice.js";

export async function loadMountVoice(): Promise<MountVoice> {
  const voice = (await import(/* @vite-ignore */ VOICE_MODULE)) as { mountVoice: MountVoice };
  return voice.mountVoice;
}
