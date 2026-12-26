// The side panel's state machine, free of the DOM so the tests drive it:
// loading -> signed out -> (login tab open, watching) -> signed in, with a
// failed check shown as an error of its own, never as "signed out". Two states
// are exclusive: the sign-in screen and Veqi's voice. Only an answered session
// check ("signed-out") takes the voice away; a failed check or a voice error
// leaves a signed-in panel as it is, so a live call is never cut by a hiccup.
import { MISSING_URL } from "./kairen.js";
import { SessionCheckError, type LoginOutcome, type SessionStatus } from "./session.js";

export type View = "loading" | "signed-out" | "signed-in" | "error";

export interface PanelView {
  render(view: View): void;
  setWaiting(waiting: boolean): void;
  showError(detail: string, needsOptions: boolean): void;
}

export interface PanelDeps {
  view: PanelView;
  loadBaseUrl(): Promise<string>;
  check(baseUrl: string): Promise<SessionStatus>;
  openLogin(baseUrl: string): { done: Promise<LoginOutcome>; cancel(): void };
}

export function createPanel({ view, loadBaseUrl, check, openLogin }: PanelDeps) {
  /** Bumped by every new check: a slower, older answer never overwrites a newer one. */
  let generation = 0;
  let login: { cancel(): void } | undefined;
  let baseUrl = "";
  let current: View | undefined;

  function show(next: View): void {
    current = next;
    view.render(next);
  }

  async function refresh(): Promise<void> {
    const mine = ++generation;
    login?.cancel();
    login = undefined;
    view.setWaiting(false);
    // A signed-in panel keeps its voice while the session is checked again.
    if (current !== "signed-in") show("loading");
    baseUrl = (await loadBaseUrl()).trim();
    if (mine !== generation) return;
    if (!baseUrl) {
      view.showError(MISSING_URL, true);
      show("error");
      return;
    }
    let status: SessionStatus;
    try {
      status = await check(baseUrl);
    } catch (error) {
      if (mine !== generation || current === "signed-in") return;
      view.showError(error instanceof SessionCheckError ? error.message : String(error), false);
      show("error");
      return;
    }
    if (mine !== generation || status === current) return;
    show(status);
  }

  function startLogin(): void {
    if (login || !baseUrl) return;
    const mine = generation;
    view.setWaiting(true);
    const flow = openLogin(baseUrl);
    login = flow;
    flow.done.then(
      (outcome) => {
        if (mine !== generation || login !== flow) return;
        login = undefined;
        view.setWaiting(false);
        if (outcome === "signed-in") show("signed-in");
        // The owner closed the tab: check again rather than assume.
        else void refresh();
      },
      (error: unknown) => {
        if (mine !== generation || login !== flow) return;
        login = undefined;
        view.setWaiting(false);
        view.showError(error instanceof Error ? error.message : String(error), false);
        show("error");
      },
    );
  }

  /** The panel became visible again: check afresh, unless a login is being watched. */
  function reopened(): void {
    if (!login) void refresh();
  }

  return { refresh, startLogin, reopened };
}
