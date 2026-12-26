import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { VeqiService } from "./app";

/**
 * Veqi's service on a plain Node HTTP server: each request becomes a Web
 * `Request`, each `Response` (event streams included) is piped back as it is
 * produced. Any host that runs Node (a container, Render, Fly) runs it.
 */

const BODY_LIMIT = 1_000_000;

export async function toRequest(incoming: IncomingMessage, base: string): Promise<Request> {
  const url = new URL(incoming.url ?? "/", base);
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  const method = incoming.method ?? "GET";
  let body: Buffer | undefined;
  if (method !== "GET" && method !== "HEAD") {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of incoming) {
      size += (chunk as Buffer).length;
      if (size > BODY_LIMIT) throw new Error("Request body too large");
      chunks.push(chunk as Buffer);
    }
    body = Buffer.concat(chunks);
  }
  const abort = new AbortController();
  incoming.once("close", () => {
    if (!incoming.complete || incoming.destroyed) abort.abort();
  });
  return new Request(url, { method, headers, ...(body ? { body: new Uint8Array(body) } : {}), signal: abort.signal });
}

export async function sendResponse(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.statusCode = response.status;
  response.headers.forEach((value, name) => outgoing.setHeader(name, value));
  if (!response.body) {
    outgoing.end();
    return;
  }
  const stream = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>);
  outgoing.once("close", () => stream.destroy());
  stream.pipe(outgoing);
}

export function serve(service: VeqiService, options: { port: number; publicUrl?: string; log?: (line: string) => void }): Server {
  const log = options.log ?? ((line: string) => console.log(line));
  const server = createServer((incoming, outgoing) => {
    const base = options.publicUrl || `http://${incoming.headers.host ?? "localhost"}`;
    void (async () => {
      try {
        await sendResponse(await service.handle(await toRequest(incoming, base)), outgoing);
      } catch (error) {
        log(JSON.stringify({ level: "error", component: "veqi-service", message: error instanceof Error ? error.message : String(error) }));
        if (!outgoing.headersSent) {
          outgoing.statusCode = 500;
          outgoing.setHeader("content-type", "application/json");
        }
        outgoing.end(JSON.stringify({ error: "Internal error" }));
      }
    })();
  });
  server.listen(options.port, () => log(JSON.stringify({ level: "info", component: "veqi-service", message: `listening on ${options.port}` })));
  return server;
}
