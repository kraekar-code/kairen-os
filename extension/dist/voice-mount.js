export const VOICE_MODULE = "./voice.js";
export async function loadMountVoice() {
    const voice = (await import(/* @vite-ignore */ VOICE_MODULE));
    return voice.mountVoice;
}
