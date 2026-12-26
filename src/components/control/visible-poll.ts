/** What `pollWhileVisible` needs of the page: the document's visibility, and a timer. */
export interface PollEnvironment {
  document: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  setInterval: (handler: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
}

/**
 * Calls `read` every `ms` while the page is shown, and once as soon as a hidden
 * page is shown again. A hidden tab reads nothing, so a tab left open in the
 * background stops querying the server. Returns the function that stops it.
 */
export function pollWhileVisible(read: () => void, ms: number, env: PollEnvironment = { document, setInterval: (handler, delay) => window.setInterval(handler, delay), clearInterval: (id) => window.clearInterval(id) }): () => void {
  const tick = () => {
    if (!env.document.hidden) read();
  };
  const timer = env.setInterval(tick, ms);
  env.document.addEventListener("visibilitychange", tick);
  return () => {
    env.clearInterval(timer);
    env.document.removeEventListener("visibilitychange", tick);
  };
}
