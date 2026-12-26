import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSettings, saveSettings, SETTINGS_KEY, type StorageArea } from "./settings.js";

function memoryArea(): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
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

test("saves normalised settings and loads them back", async () => {
  const area = memoryArea();
  const result = await saveSettings(area, valid);
  assert.equal(result.ok, true);
  assert.deepEqual(await loadSettings(area), {
    baseUrl: "https://kairen.example.com",
    token: "secret",
    mappings: [{ domain: "filmlab.example", project: "filmlab" }],
  });
});

test("loads empty settings when nothing is stored or data is malformed", async () => {
  const area = memoryArea();
  assert.deepEqual(await loadSettings(area), { baseUrl: "", token: "", mappings: [] });
  area.data[SETTINGS_KEY] = { mappings: [null, { domain: 1 }, { domain: "a.io", project: "a" }] };
  assert.deepEqual((await loadSettings(area)).mappings, [{ domain: "a.io", project: "a" }]);
});

const invalidMappings: [string, { domain: string; project: string }[]][] = [
  ["empty entry", [{ domain: "", project: "" }]],
  ["missing slug", [{ domain: "a.io", project: " " }]],
  ["malformed domain", [{ domain: "not a domain", project: "a" }]],
  ["malformed slug", [{ domain: "a.io", project: "Bad Slug" }]],
  ["duplicate domain", [{ domain: "a.io", project: "a" }, { domain: "A.io", project: "b" }]],
  ["valid next to empty", [{ domain: "a.io", project: "a" }, { domain: "", project: "" }]],
];

for (const [name, mappings] of invalidMappings) {
  test(`rejects ${name} and keeps previous settings`, async () => {
    const area = memoryArea();
    await saveSettings(area, valid);
    const before = JSON.stringify(area.data);
    const result = await saveSettings(area, { ...valid, mappings });
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.errors.length > 0);
    assert.equal(JSON.stringify(area.data), before);
  });
}

test("rejects malformed URL and no mapping", async () => {
  const area = memoryArea();
  const result = await saveSettings(area, { baseUrl: "ftp://x", token: " ", mappings: [] });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors.length, 2);
  assert.deepEqual(area.data, {});
});

test("the API token is optional: the Kairen session is used without one", async () => {
  const area = memoryArea();
  const result = await saveSettings(area, { baseUrl: "https://kairen.example.com", token: "  ", mappings: [{ domain: "filmlab.example", project: "filmlab" }] });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.settings.token, "");
});
