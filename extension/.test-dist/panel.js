"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPanel = createPanel;
// The side panel's state machine, free of the DOM so the tests drive it:
// loading -> signed out -> (login tab open, watching) -> signed in, with a
// failed check shown as an error of its own, never as "signed out". Two states
// are exclusive: the sign-in screen and Veqi's voice. Only an answered session
// check ("signed-out") takes the voice away; a failed check or a voice error
// leaves a signed-in panel as it is, so a live call is never cut by a hiccup.
const kairen_js_1 = require("./kairen.js");
const session_js_1 = require("./session.js");
function createPanel({ view, loadBaseUrl, check, openLogin }) {
    /** Bumped by every new check: a slower, older answer never overwrites a newer one. */
    let generation = 0;
    let login;
    let baseUrl = "";
    let current;
    function show(next) {
        current = next;
        view.render(next);
    }
    async function refresh() {
        const mine = ++generation;
        login?.cancel();
        login = undefined;
        view.setWaiting(false);
        // A signed-in panel keeps its voice while the session is checked again.
        if (current !== "signed-in")
            show("loading");
        baseUrl = (await loadBaseUrl()).trim();
        if (mine !== generation)
            return;
        if (!baseUrl) {
            view.showError(kairen_js_1.MISSING_URL, true);
            show("error");
            return;
        }
        let status;
        try {
            status = await check(baseUrl);
        }
        catch (error) {
            if (mine !== generation || current === "signed-in")
                return;
            view.showError(error instanceof session_js_1.SessionCheckError ? error.message : String(error), false);
            show("error");
            return;
        }
        if (mine !== generation || status === current)
            return;
        show(status);
    }
    function startLogin() {
        if (login || !baseUrl)
            return;
        const mine = generation;
        view.setWaiting(true);
        const flow = openLogin(baseUrl);
        login = flow;
        flow.done.then((outcome) => {
            if (mine !== generation || login !== flow)
                return;
            login = undefined;
            view.setWaiting(false);
            if (outcome === "signed-in")
                show("signed-in");
            // The owner closed the tab: check again rather than assume.
            else
                void refresh();
        }, (error) => {
            if (mine !== generation || login !== flow)
                return;
            login = undefined;
            view.setWaiting(false);
            view.showError(error instanceof Error ? error.message : String(error), false);
            show("error");
        });
    }
    /** The panel became visible again: check afresh, unless a login is being watched. */
    function reopened() {
        if (!login)
            void refresh();
    }
    return { refresh, startLogin, reopened };
}
