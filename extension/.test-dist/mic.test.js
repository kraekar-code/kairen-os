"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const mic_js_1 = require("./mic.js");
function memoryArea() {
    const data = {};
    return {
        data,
        async get(keys) {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]]));
        },
        async set(items) {
            Object.assign(data, items);
        },
    };
}
const state = (value) => async () => value;
(0, node_test_1.test)("first use: no stored flag means the panel is not ready", async () => {
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(memoryArea(), state("granted")), false);
});
(0, node_test_1.test)("a granted request stores the flag, then the panel starts without a prompt", async () => {
    const storage = memoryArea();
    let stopped = 0;
    const result = await (0, mic_js_1.requestMic)(storage, async () => ({ getTracks: () => [{ stop: () => void (stopped += 1) }] }));
    strict_1.default.deepEqual(result, { ok: true });
    strict_1.default.equal(stopped, 1);
    strict_1.default.equal(storage.data[mic_js_1.MIC_GRANTED_KEY], true);
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(storage, state("granted")), true);
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(storage, state(undefined)), true);
});
(0, node_test_1.test)("a refused request leaves the flag false with a message", async () => {
    const storage = memoryArea();
    const denied = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    const result = await (0, mic_js_1.requestMic)(storage, async () => {
        throw denied;
    });
    strict_1.default.equal(result.ok, false);
    strict_1.default.equal(storage.data[mic_js_1.MIC_GRANTED_KEY], false);
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(storage, state("granted")), false);
});
(0, node_test_1.test)("a permission the browser took back sends the owner to onboarding again", async () => {
    const storage = memoryArea();
    storage.data[mic_js_1.MIC_GRANTED_KEY] = true;
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(storage, state("prompt")), false);
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(storage, state("denied")), false);
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(storage, async () => Promise.reject(new Error("unsupported"))), true);
    await (0, mic_js_1.clearMicGranted)(storage);
    strict_1.default.equal(await (0, mic_js_1.isMicReady)(storage, state("granted")), false);
});
