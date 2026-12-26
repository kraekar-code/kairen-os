"use client";

import { speechCodeFromResponse } from "@/lib/speech/client";
import { SpeechError, type SpeechErrorCode } from "@/lib/speech/errors";
import { encodeAudioChunk } from "@/lib/speech/pcm";
import {
  REALTIME_CLIENT_EVENTS,
  REALTIME_SAMPLE_RATE,
  REALTIME_SESSION_ENDPOINT,
  realtimeSubprotocols,
  type RealtimeSessionResponse,
} from "@/lib/speech/realtime-contract";
import { FinishGate } from "@/lib/speech/finish-gate";
import { parseRealtimeEvent, realtimeEventDiagnostic, type RealtimeEvent } from "@/lib/speech/realtime-events";

/**
 * The streaming half of dictation (#109): microphone in, transcript deltas
 * out, while the user is still speaking.
 *
 * Audio is captured in an `AudioWorklet` — on the audio thread, so a busy
 * render never stutters the recording — converted to the PCM the provider
 * wants, and pushed onto a socket the provider terminates. Kairen is not on
 * that path: it only minted the single-session credential that opened it, so
 * no audio is ever buffered, stored or logged by this deployment.
 *
 * Everything here is browser-only and lifecycle: the decisions worth testing
 * — what an event means, where its text lands, how an edit reconciles with it
 * — live in `src/lib/speech/`, which has no DOM in it at all.
 */

const WORKLET_NAME = "kairen-pcm-recorder";

/**
 * Blocks of ~2048 frames (about 85 ms at 24 kHz) keep the socket steadily fed
 * without a message per render quantum. The worklet only buffers and forwards;
 * the conversion to PCM16 is a tested pure function on the main thread.
 */
const WORKLET_SOURCE = `
class KairenPcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blocks = [];
    this.frames = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length) {
      this.blocks.push(new Float32Array(channel));
      this.frames += channel.length;
      if (this.frames >= 2048) {
        const out = new Float32Array(this.frames);
        let at = 0;
        for (const block of this.blocks) { out.set(block, at); at += block.length; }
        this.blocks = [];
        this.frames = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}
registerProcessor(${JSON.stringify(WORKLET_NAME)}, KairenPcmRecorder);
`;

/** Long enough for a slow handshake, short enough to fall back before the user gives up. */
const OPEN_TIMEOUT_MS = 10_000;
/** How long we wait for the provider's last word after the audio stops. */
const FINALIZE_GRACE_MS = 2_500;
/** Two quick attempts; a third would be waiting, not reconnecting. */
const RECONNECT_DELAYS_MS = [400, 1_200];

/**
 * What the field hears from a dictation: words, live or settled, and the
 * provider's commits, whose `previous_item_id` chain puts segments back in
 * speech order.
 */
export type TranscriptEvent = Extract<RealtimeEvent, { type: "delta" | "final" | "committed" }>;

export interface LiveTranscriberHandlers {
  /** Words for the field, live or settled, and the commits that order them. */
  onTranscript: (event: TranscriptEvent) => void;
  /** The socket dropped; the microphone stays open and the text stays put. */
  onInterrupted: () => void;
  /** A replacement session is live again. */
  onResumed: () => void;
  /** Nothing more will arrive. Whatever is already in the field is kept. */
  onFailed: (code: SpeechErrorCode) => void;
}

export interface LiveTranscriber {
  /** Stop sending audio, let the last segment land, then close. */
  finish: () => Promise<void>;
  /** Tear down now, discarding anything in flight. */
  close: () => void;
}

/**
 * Whether this browser can stream at all. Without a worklet or a socket the
 * microphone still works — it records and transcribes on stop — so this is a
 * choice of transport, never a loss of the feature.
 */
export function liveTranscriptionSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.WebSocket === "function" &&
    typeof window.AudioContext === "function" &&
    typeof window.AudioWorkletNode === "function"
  );
}

async function mintSession(signal?: AbortSignal): Promise<RealtimeSessionResponse> {
  let response: Response;
  try {
    response = await fetch(REALTIME_SESSION_ENDPOINT, { method: "POST", cache: "no-store", signal });
  } catch (error) {
    if (signal?.aborted) throw new SpeechError("Dictation cancelled", { code: "cancelled", cause: error });
    throw new SpeechError("Could not reach Kairen", { code: "network_error", retryable: true, cause: error });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    throw new SpeechError(`Realtime session request failed with HTTP ${response.status}`, {
      code: speechCodeFromResponse(response.status, payload),
      status: response.status,
    });
  }
  const session = payload as RealtimeSessionResponse | undefined;
  if (!session?.token || !session.url) {
    throw new SpeechError("The session response was unusable", { code: "provider_error" });
  }
  return session;
}

function openSocket(session: RealtimeSessionResponse): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(session.url, realtimeSubprotocols(session.token));
    } catch (error) {
      reject(new SpeechError("The transcription socket could not be created", { code: "connection_failed", cause: error }));
      return;
    }
    socket.binaryType = "arraybuffer";

    const timer = setTimeout(() => {
      socket.close();
      reject(new SpeechError(`The transcription socket did not open in ${OPEN_TIMEOUT_MS}ms`, { code: "connection_failed" }));
    }, OPEN_TIMEOUT_MS);

    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve(socket);
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new SpeechError("The transcription socket failed to open", { code: "connection_failed" }));
      },
      { once: true },
    );
  });
}

class RealtimeDictation implements LiveTranscriber {
  private context?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private worklet?: AudioWorkletNode;
  private sink?: GainNode;
  private socket?: WebSocket;
  private closed = false;
  private finishing = false;
  private attempt = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  /** What `finish` waits on: the final of the last committed segment. */
  private readonly gate = new FinishGate();

  constructor(
    private readonly stream: MediaStream,
    private readonly handlers: LiveTranscriberHandlers,
  ) {}

  async start(signal?: AbortSignal): Promise<void> {
    const context = new AudioContext({ sampleRate: REALTIME_SAMPLE_RATE });
    this.context = context;
    if (context.state === "suspended") await context.resume();

    // The worklet ships as source rather than as a public file: it is part of
    // this module, and a stale cached copy of it would be a silent microphone.
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "application/javascript" }));
    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    if (this.closed) return;

    this.source = context.createMediaStreamSource(this.stream);
    this.worklet = new AudioWorkletNode(context, WORKLET_NAME);
    this.worklet.port.onmessage = (event: MessageEvent<Float32Array>) => this.send(event.data);
    // A node with no path to the destination can be culled by the graph, so
    // the capture ends in a silent sink rather than in the user's speakers.
    this.sink = context.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.worklet);
    this.worklet.connect(this.sink);
    this.sink.connect(context.destination);

    await this.connect(signal);
  }

  private async connect(signal?: AbortSignal): Promise<void> {
    const session = await mintSession(signal);
    if (this.closed) throw new SpeechError("Dictation cancelled", { code: "cancelled" });
    const socket = await openSocket(session);
    if (this.closed) {
      socket.close();
      throw new SpeechError("Dictation cancelled", { code: "cancelled" });
    }
    this.socket = socket;
    socket.addEventListener("message", (event) => this.receive(event.data));
    socket.addEventListener("close", () => this.dropped());
  }

  private receive(data: unknown): void {
    if (this.closed) return;
    const payload = typeof data === "string" ? data : "";
    // Event names and item ids only, never text, and never in a production
    // build: the condition is inlined at build time and the call removed.
    if (process.env.NODE_ENV === "development") {
      const { name, item_id } = realtimeEventDiagnostic(payload);
      console.debug("[dictation]", name, item_id);
    }
    const event = parseRealtimeEvent(payload);
    switch (event.type) {
      case "delta":
        this.handlers.onTranscript(event);
        return;
      case "committed":
        this.handlers.onTranscript(event);
        this.gate.committed(event.item_id);
        return;
      case "final":
        this.handlers.onTranscript(event);
        // Only the last committed segment's final lets `finish` stop waiting;
        // a straggler from an earlier one does not.
        this.gate.final(event.segment);
        return;
      case "failed":
        this.handlers.onFailed(event.code);
        this.close();
        return;
      default:
        return;
    }
  }

  private send(samples: Float32Array): void {
    if (this.closed || this.finishing) return;
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const audio = encodeAudioChunk(samples, this.context?.sampleRate ?? REALTIME_SAMPLE_RATE);
    if (!audio) return;
    try {
      this.socket.send(JSON.stringify({ type: REALTIME_CLIENT_EVENTS.append, audio }));
    } catch {
      // A socket that died between the check and the send is handled by its
      // own close event; dropping this block is the whole cost.
    }
  }

  /**
   * The socket closed on its own. Audio keeps being captured and the field
   * keeps its text — a lost connection must not cost the user what they have
   * already said — while a replacement session is opened.
   */
  private dropped(): void {
    if (this.closed || this.finishing) return;
    this.socket = undefined;
    const delay = RECONNECT_DELAYS_MS[this.attempt];
    if (delay === undefined) {
      this.handlers.onFailed("connection_failed");
      this.close();
      return;
    }
    this.attempt += 1;
    this.handlers.onInterrupted();
    this.reconnectTimer = setTimeout(() => {
      void this.connect()
        .then(() => {
          if (this.closed) return;
          this.attempt = 0;
          this.handlers.onResumed();
        })
        .catch(() => this.dropped());
    }, delay);
  }

  async finish(): Promise<void> {
    if (this.closed || this.finishing) return;
    this.finishing = true;
    const socket = this.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: REALTIME_CLIENT_EVENTS.commit }));
        await this.gate.wait(FINALIZE_GRACE_MS);
      } catch {
        // Nothing left to finalize; what is on screen is already the user's.
      }
    }
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.gate.open();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.worklet) this.worklet.port.onmessage = null;
    this.worklet?.disconnect();
    this.source?.disconnect();
    this.sink?.disconnect();
    try {
      this.socket?.close();
    } catch {
      // Already gone.
    }
    this.socket = undefined;
    void this.context?.close().catch(() => undefined);
    this.context = undefined;
  }
}

/**
 * A live session over an already-granted microphone. Throws when one cannot be
 * opened — no credential, no network, a browser the provider refuses — which
 * is the caller's signal to record and transcribe on stop instead.
 */
export async function openLiveTranscription(options: {
  stream: MediaStream;
  handlers: LiveTranscriberHandlers;
  signal?: AbortSignal;
}): Promise<LiveTranscriber> {
  const dictation = new RealtimeDictation(options.stream, options.handlers);
  try {
    await dictation.start(options.signal);
  } catch (error) {
    dictation.close();
    throw error;
  }
  return dictation;
}
