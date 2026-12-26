"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const settings_js_1 = require("./settings.js");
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
const valid = {
    baseUrl: " https://kairen.example.com/ ",
    token: " secret ",
    mappings: [{ domain: "FilmLab.example", project: "filmlab" }],
};
(0, node_test_1.test)("saves normalised settings and loads them back", async () => {
    const area = memoryArea();
    const result = await (0, settings_js_1.saveSettings)(area, valid);
    strict_1.default.equal(result.ok, true);
    strict_1.default.deepEqual(await (0, settings_js_1.loadSettings)(area), {
        baseUrl: "https://kairen.example.com",
        token: "secret",
        mappings: [{ domain: "filmlab.example", project: "filmlab" }],
    });
});
(0, node_test_1.test)("loads empty settings when nothing is stored or data is malformed", async () => {
    const area = memoryArea();
    strict_1.default.deepEqual(await (0, settings_js_1.loadSettings)(area), { baseUrl: "", token: "", mappings: [] });
    area.data[settings_js_1.SETTINGS_KEY] = { mappings: [null, { domain: 1 }, { domain: "a.io", project: "a" }] };
    strict_1.default.deepEqual((await (0, settings_js_1.loadSettings)(area)).mappings, [{ domain: "a.io", project: "a" }]);
});
const invalidMappings = [
    ["empty entry", [{ domain: "", project: "" }]],
    ["missing slug", [{ domain: "a.io", project: " " }]],
    ["malformed domain", [{ domain: "not a domain", project: "a" }]],
    ["malformed slug", [{ domain: "a.io", project: "Bad Slug" }]],
    ["duplicate domain", [{ domain: "a.io", project: "a" }, { domain: "A.io", project: "b" }]],
    ["valid next to empty", [{ domain: "a.io", project: "a" }, { domain: "", project: "" }]],
];
for (const [name, mappings] of invalidMappings) {
    (0, node_test_1.test)(`rejects ${name} and keeps previous settings`, async () => {
        const area = memoryArea();
        await (0, settings_js_1.saveSettings)(area, valid);
        const before = JSON.stringify(area.data);
        const result = await (0, settings_js_1.saveSettings)(area, { ...valid, mappings });
        strict_1.default.equal(result.ok, false);
        if (!result.ok)
            strict_1.default.ok(result.errors.length > 0);
        strict_1.default.equal(JSON.stringify(area.data), before);
    });
}
(0, node_test_1.test)("rejects malformed URL and no mapping", async () => {
    const area = memoryArea();
    const result = await (0, settings_js_1.saveSettings)(area, { baseUrl: "ftp://x", token: " ", mappings: [] });
    strict_1.default.equal(result.ok, false);
    if (!result.ok)
        strict_1.default.equal(result.errors.length, 2);
    strict_1.default.deepEqual(area.data, {});
});
(0, node_test_1.test)("the API token is optional: the Kairen session is used without one", async () => {
    const area = memoryArea();
    const result = await (0, settings_js_1.saveSettings)(area, { baseUrl: "https://kairen.example.com", token: "  ", mappings: [{ domain: "filmlab.example", project: "filmlab" }] });
    strict_1.default.equal(result.ok, true);
    if (result.ok)
        strict_1.default.equal(result.settings.token, "");
});
