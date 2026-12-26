/** A fake `fetch` for tests of anything that calls another service. Only test files import this module. */

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

/** A fetch that answers from `answer` and keeps every call. */
export function fakeFetch(answer: (call: FetchCall) => { status: number; body?: unknown } | Error): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: FetchCall = { url: String(input), method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) }, body: typeof init?.body === "string" ? parseBody(init.body) : undefined };
    calls.push(call);
    const result = answer(call);
    if (result instanceof Error) throw result;
    return new Response(result.body === undefined ? null : typeof result.body === "string" ? result.body : JSON.stringify(result.body), { status: result.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return Object.fromEntries(new URLSearchParams(body));
  }
}
