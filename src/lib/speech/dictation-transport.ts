import { toSpeechFailure, type SpeechErrorCode } from "./errors";

/**
 * Which transport a dictation gets (mission #40): the live session whenever
 * one can be opened, and the recording fallback otherwise — with the reason
 * kept, so the user is told they are on the fallback rather than left to
 * wonder why nothing appears while they speak.
 *
 * Pure apart from the `open` it is handed, so the choice can be tested with a
 * session that is forced to fail.
 */

export type TransportChoice<T> =
  | { transport: "live"; transcriber: T }
  | {
      transport: "recording";
      /**
       * Why streaming is not available: `unsupported` for a browser without
       * the audio worklet or socket, `not_configured` for a deployment with
       * streaming off or no key, anything else for a session that failed to open.
       */
      reason: SpeechErrorCode;
    };

export async function chooseDictationTransport<T>(options: {
  /** Whether this browser can stream at all. */
  supported: boolean;
  /** Opens the live session; throws when it cannot. */
  open: () => Promise<T>;
}): Promise<TransportChoice<T>> {
  if (!options.supported) return { transport: "recording", reason: "unsupported" };
  try {
    return { transport: "live", transcriber: await options.open() };
  } catch (error) {
    return { transport: "recording", reason: toSpeechFailure(error).code };
  }
}
