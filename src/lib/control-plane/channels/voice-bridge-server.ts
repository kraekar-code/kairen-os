import { recordServiceCall, type ServiceCallRecorder } from "@/lib/control-plane/service-calls";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import type { CouncilLogger } from "@/lib/council/logger";
import { createLiveTelephonySession, type LiveSocketSession, type LiveVoiceConfiguration } from "@/lib/speech/live-voice";
import type { BridgeLeg } from "./voice-bridge";
import { errorMessage } from "@/lib/error-message";

/**
 * The voice bridge's process: a small WebSocket server Twilio's Media Streams
 * connect to (`TWILIO_VOICE_STREAM_URL` points at it), one `VoiceCallBridge`
 * per call, each with its own GPT-Live session over a WebSocket. It runs
 * apart from the Next app, which a serverless platform does not keep alive
 * for a call's length (`scripts/voice-bridge.mjs` starts it).
 *
 * Twilio's frames are small JSON texts: the server speaks just enough of
 * RFC 6455 for them (text, close, ping and pong frames, fragments joined),
 * without a dependency.
 */

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** Twilio sends 20 ms frames of a few hundred bytes; anything far larger is not one. */
export const MAX_FRAME_BYTES = 1 << 20;

export const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** The `Sec-WebSocket-Accept` answering a client's `Sec-WebSocket-Key`. */
export function websocketAccept(key: string): string {
  return createHash("sha1").update(key + WEBSOCKET_GUID).digest("base64");
}

/** One frame from the server: final, unmasked. */
export function encodeFrame(opcode: number, payload: Buffer | string): Buffer {
  const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  const length = data.length;
  const header = length < 126 ? Buffer.alloc(2) : length < 65_536 ? Buffer.alloc(4) : Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  if (length < 126) header[1] = length;
  else if (length < 65_536) {
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, data]);
}

export interface WebSocketMessage {
  opcode: number;
  payload: Buffer;
}

/** Reads a client's frames as they arrive in chunks; a fragmented message comes out whole. Throws on a frame too large. */
export class FrameDecoder {
  private buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0;

  push(chunk: Buffer): WebSocketMessage[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: WebSocketMessage[] = [];
    for (;;) {
      if (this.buffer.length < 2) break;
      const first = this.buffer[0];
      const second = this.buffer[1];
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) break;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) break;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(MAX_FRAME_BYTES)) throw new Error("WebSocket frame too large");
        length = Number(big);
        offset = 10;
      }
      if (length > MAX_FRAME_BYTES) throw new Error("WebSocket frame too large");
      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + length) break;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length));
      if (masked) for (let index = 0; index < payload.length; index += 1) payload[index] ^= this.buffer[maskOffset + (index % 4)];
      this.buffer = this.buffer.subarray(offset + length);
      const final = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      if (opcode >= 0x8) {
        messages.push({ opcode, payload });
        continue;
      }
      if (opcode !== OPCODE.continuation) this.fragmentOpcode = opcode;
      this.fragments.push(payload);
      if (final) {
        messages.push({ opcode: this.fragmentOpcode, payload: Buffer.concat(this.fragments) });
        this.fragments = [];
      }
    }
    return messages;
  }
}

/** A call's Media Stream on the server side: sends JSON, hangs up. */
class TwilioStreamSocket implements BridgeLeg {
  private closed = false;
  constructor(private readonly socket: Duplex) {}

  send(message: Record<string, unknown>): void {
    if (!this.closed) this.socket.write(encodeFrame(OPCODE.text, JSON.stringify(message)));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.end(encodeFrame(OPCODE.close, Buffer.from([0x03, 0xe8])));
  }
}

/** One call's handlers, given its Media Stream. */
export interface StreamHandlers {
  onMessage(text: string): void;
  onClose(): void;
}

export interface VoiceBridgeServerOptions {
  /** The path Twilio connects to (`/twilio/stream`). */
  path: string;
  onStream: (telephony: BridgeLeg) => StreamHandlers;
  logger?: Pick<CouncilLogger, "log">;
}

/** The HTTP server that upgrades Twilio's Media Streams on `path`; anything else is a 404. Not listening yet. */
export function createVoiceBridgeServer(options: VoiceBridgeServerOptions): Server {
  const server = createServer((_request, response) => {
    response.writeHead(_request.url === "/health" ? 200 : 404, { "content-type": "text/plain" }).end(_request.url === "/health" ? "ok" : "Not found");
  });
  server.on("upgrade", (request: IncomingMessage, socket: Duplex) => {
    const key = request.headers["sec-websocket-key"];
    const path = (request.url ?? "").split("?")[0];
    if (path !== options.path || typeof key !== "string" || request.headers.upgrade?.toLowerCase() !== "websocket") {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${websocketAccept(key)}`, "", ""].join("\r\n"));
    const telephony = new TwilioStreamSocket(socket);
    const handlers = options.onStream(telephony);
    const decoder = new FrameDecoder();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      handlers.onClose();
    };
    socket.on("data", (chunk: Buffer) => {
      let messages: WebSocketMessage[];
      try {
        messages = decoder.push(chunk);
      } catch (error) {
        options.logger?.log("warn", "channels.voice_stream_malformed", { message: errorMessage(error) });
        telephony.close();
        finish();
        return;
      }
      for (const message of messages) {
        if (message.opcode === OPCODE.text) handlers.onMessage(message.payload.toString("utf8"));
        else if (message.opcode === OPCODE.ping) socket.write(encodeFrame(OPCODE.pong, message.payload));
        else if (message.opcode === OPCODE.close) {
          telephony.close();
          finish();
        }
      }
    });
    socket.on("close", finish);
    socket.on("error", finish);
  });
  return server;
}

/**
 * Opens a call's GPT-Live session: starts it with the API key, then connects
 * to its WebSocket (Node's own client); its JSON events go to `onEvent`.
 */
export async function connectLiveSocket(options: {
  apiKey: string;
  config: LiveVoiceConfiguration;
  instructions: string;
  onEvent: (payload: string) => void;
  onClose: () => void;
  session?: (input: { apiKey: string; config: LiveVoiceConfiguration; instructions: string }) => Promise<LiveSocketSession>;
  /** Where the call's duration is recorded; the control plane's journal by default. */
  record?: ServiceCallRecorder;
}): Promise<BridgeLeg> {
  const session = await (options.session ?? createLiveTelephonySession)({ apiKey: options.apiKey, config: options.config, instructions: options.instructions });
  // Node's WebSocket (undici) takes headers as a non-standard option.
  const init = { headers: { authorization: `Bearer ${session.token ?? options.apiKey}` } } as unknown as string[];
  const socket = new WebSocket(session.url, init);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("The live session's socket did not open")), { once: true });
  });
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") options.onEvent(event.data);
  });
  const openedAt = Date.now();
  socket.addEventListener("close", () => {
    // A phone call's audio is billed by the second it lasted: the journal records that duration.
    void (options.record ?? recordServiceCall)({ provider: "openai", model: options.config.model, purpose: "phone_voice_call", agent: "veqi", outcome: "succeeded", latencyMs: Date.now() - openedAt, units: { kind: "audio_seconds", count: Math.round((Date.now() - openedAt) / 1000) } });
    options.onClose();
  });
  return {
    send(message) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
    close() {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
    },
  };
}
