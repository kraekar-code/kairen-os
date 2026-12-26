"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const panel_js_1 = require("./panel.js");
const session_js_1 = require("./session.js");
const BASE = "https://kairen.example.com";
function harness(checks) {
    const views = [];
    const waiting = [];
    const errors = [];
    let finish;
    let opened = 0;
    const deps = {
        view: {
            render: (view) => views.push(view),
            setWaiting: (value) => waiting.push(value),
            showError: (detail) => errors.push(detail),
        },
        loadBaseUrl: async () => BASE,
        check: async () => {
            const next = checks.shift();
            if (next === undefined)
                throw new Error("unexpected check");
            if (next instanceof Error)
                throw next;
            return next;
        },
        openLogin: () => {
            opened += 1;
            return { done: new Promise((resolve) => (finish = resolve)), cancel: () => undefined };
        },
    };
    return { panel: (0, panel_js_1.createPanel)(deps), views, waiting, errors, finish: (outcome) => finish(outcome), opened: () => opened };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
(0, node_test_1.test)("signed out: the sign-in screen only, the voice is never shown", async () => {
    const { panel, views } = harness(["signed-out"]);
    await panel.refresh();
    strict_1.default.deepEqual(views, ["loading", "signed-out"]);
});
(0, node_test_1.test)("session detected: the panel swaps to the voice (signed-in) view once the check resolves", async () => {
    const { panel, views } = harness(["signed-in"]);
    await panel.refresh();
    strict_1.default.deepEqual(views, ["loading", "signed-in"]);
});
(0, node_test_1.test)("after the login tab reports a session the panel shows the voice without a reload", async () => {
    const { panel, views, waiting, finish, opened } = harness(["signed-out"]);
    await panel.refresh();
    panel.startLogin();
    panel.startLogin();
    strict_1.default.equal(opened(), 1);
    strict_1.default.deepEqual(waiting, [false, true]);
    finish("signed-in");
    await settle();
    strict_1.default.deepEqual(views, ["loading", "signed-out", "signed-in"]);
    strict_1.default.deepEqual(waiting, [false, true, false]);
});
(0, node_test_1.test)("a closed login tab checks the session again instead of assuming", async () => {
    const { panel, views, finish } = harness(["signed-out", "signed-out"]);
    await panel.refresh();
    panel.startLogin();
    finish("closed");
    await settle();
    strict_1.default.deepEqual(views, ["loading", "signed-out", "loading", "signed-out"]);
});
(0, node_test_1.test)("reopening a signed-in panel keeps the voice mounted while the session is checked", async () => {
    const { panel, views } = harness(["signed-in", "signed-in"]);
    await panel.refresh();
    panel.reopened();
    await settle();
    strict_1.default.deepEqual(views, ["loading", "signed-in"]);
});
(0, node_test_1.test)("a lost session (signed out) brings the sign-in screen back", async () => {
    const { panel, views } = harness(["signed-in", "signed-out"]);
    await panel.refresh();
    panel.reopened();
    await settle();
    strict_1.default.deepEqual(views, ["loading", "signed-in", "signed-out"]);
});
(0, node_test_1.test)("a failed session check never evicts the voice nor shows the sign-in screen", async () => {
    const { panel, views, errors } = harness(["signed-in", new session_js_1.SessionCheckError("offline")]);
    await panel.refresh();
    panel.reopened();
    await settle();
    strict_1.default.deepEqual(views, ["loading", "signed-in"]);
    strict_1.default.deepEqual(errors, []);
});
(0, node_test_1.test)("a failed first check is an error of its own, not signed out", async () => {
    const { panel, views, errors } = harness([new session_js_1.SessionCheckError("offline")]);
    await panel.refresh();
    strict_1.default.deepEqual(views, ["loading", "error"]);
    strict_1.default.deepEqual(errors, ["offline"]);
});
