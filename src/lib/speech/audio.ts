/**
 * Audio format knowledge shared by the recorder in the browser and the
 * validator on the server. Browsers disagree on what `MediaRecorder` can
 * produce — Chrome and Firefox record WebM/Opus, Safari records MP4/AAC — so
 * the recorder asks for the first container the running browser supports and
 * the server accepts exactly that set.
 */

/**
 * Recording containers in the order we prefer them: Opus first (small files,
 * transcribed well), then whatever Safari gives us.
 */
export const RECORDING_MIME_PREFERENCES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
] as const;

/** Container (the part before any `;codecs=…`) to the extension the provider expects. */
const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "mp4",
  "audio/mpeg": "mp3",
  "audio/mpga": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/flac": "flac",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
};

/** The MIME type without its codec parameters, lowercased. */
export function baseMimeType(mimeType: string): string {
  return mimeType.split(";")[0]!.trim().toLowerCase();
}

export function isSupportedAudioType(mimeType: string): boolean {
  return EXTENSIONS[baseMimeType(mimeType)] !== undefined;
}

/**
 * The provider routes on the file extension, not on the multipart content
 * type, so an upload named `.bin` is rejected even when the bytes are valid.
 */
export function audioFilename(mimeType: string, stem = "dictation"): string {
  return `${stem}.${EXTENSIONS[baseMimeType(mimeType)] ?? "webm"}`;
}

/**
 * The first container this browser can actually record. `isSupported` is
 * `MediaRecorder.isTypeSupported` in the browser and a stub in tests; a
 * browser that exposes no such check gets `undefined`, which tells
 * `MediaRecorder` to pick its own default.
 */
export function pickRecordingMimeType(
  isSupported: ((mimeType: string) => boolean) | undefined,
  preferences: readonly string[] = RECORDING_MIME_PREFERENCES,
): string | undefined {
  if (!isSupported) return undefined;
  for (const candidate of preferences) {
    try {
      if (isSupported(candidate)) return candidate;
    } catch {
      // A browser that throws on an unknown type simply does not support it.
    }
  }
  return undefined;
}
