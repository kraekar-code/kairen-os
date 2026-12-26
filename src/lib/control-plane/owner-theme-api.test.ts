import assert from "node:assert/strict";
import test from "node:test";
import { OWNER_THEME_SAVE_FAILED, getOwnerThemeResponse, saveOwnerThemeResponse } from "./owner-theme-api";
import { MemoryControlStore } from "./store/store";

const NOW = "2026-10-14T09:00:00.000Z";

function post(body: unknown): Request {
  return new Request("http://localhost/api/owner/theme", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const NONE = { mode: null, lightThemeId: null, darkThemeId: null, themeId: null };
const JADE_AT_NIGHT = { mode: "system", lightThemeId: "champagne", darkThemeId: "slate-jade" };

test("GET answers nulls before the owner saved a theme", async () => {
  const response = await getOwnerThemeResponse(new MemoryControlStore(), "owner-1");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), NONE);
});

test("POST stores the mode and both palettes on the owner's record and GET returns them", async () => {
  const store = new MemoryControlStore();
  const saved = await saveOwnerThemeResponse(store, "owner-1", post(JADE_AT_NIGHT), { now: () => NOW });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { ...JADE_AT_NIGHT, themeId: "champagne" });
  assert.deepEqual(await store.getOwnerSettings("owner-1"), {
    ownerId: "owner-1",
    themeId: "champagne",
    themeMode: "system",
    lightThemeId: "champagne",
    darkThemeId: "slate-jade",
    updatedAt: NOW,
  });

  assert.deepEqual(await (await getOwnerThemeResponse(store, "owner-1")).json(), { ...JADE_AT_NIGHT, themeId: "champagne" });
  assert.deepEqual(await (await getOwnerThemeResponse(store, "owner-2")).json(), NONE, "another owner's theme is not shared");

  await saveOwnerThemeResponse(store, "owner-1", post({ ...JADE_AT_NIGHT, mode: "dark" }), { now: () => NOW });
  assert.deepEqual(await (await getOwnerThemeResponse(store, "owner-1")).json(), { ...JADE_AT_NIGHT, mode: "dark", themeId: "slate-jade" });
});

test("a record saved before modes existed reads as its theme's fixed mode", async () => {
  const store = new MemoryControlStore();
  await store.saveOwnerSettings({ ownerId: "owner-1", themeId: "midnight-ink", updatedAt: NOW });
  assert.deepEqual(await (await getOwnerThemeResponse(store, "owner-1")).json(), { mode: "dark", lightThemeId: "light", darkThemeId: "midnight-ink", themeId: "midnight-ink" });
});

test("POST still takes the { themeId } a page loaded before modes existed sends", async () => {
  const store = new MemoryControlStore();
  const saved = await saveOwnerThemeResponse(store, "owner-1", post({ themeId: "champagne" }), { now: () => NOW });
  assert.equal(saved.status, 200);
  assert.deepEqual(await (await getOwnerThemeResponse(store, "owner-1")).json(), { mode: "light", lightThemeId: "champagne", darkThemeId: "dark", themeId: "champagne" });
});

test("GET answers the built-in palette when a stored one names a preset deleted since", async () => {
  const store = new MemoryControlStore();
  await store.saveOwnerSettings({ ownerId: "owner-1", themeId: "a-preset-since-deleted", updatedAt: NOW });
  assert.deepEqual(await (await getOwnerThemeResponse(store, "owner-1")).json(), { mode: "light", lightThemeId: "light", darkThemeId: "dark", themeId: "light" });
  await store.saveOwnerSettings({ ownerId: "owner-1", themeId: "light", themeMode: "system", lightThemeId: "light", darkThemeId: "a-preset-since-deleted", updatedAt: NOW });
  assert.deepEqual(await (await getOwnerThemeResponse(store, "owner-1")).json(), { mode: "system", lightThemeId: "light", darkThemeId: "dark", themeId: "light" });
});

test("POST refuses a malformed body with 400 and an unknown mode or palette with 422, saving nothing", async () => {
  const store = new MemoryControlStore();
  assert.equal((await saveOwnerThemeResponse(store, "owner-1", post("not json"))).status, 400);
  assert.equal((await saveOwnerThemeResponse(store, "owner-1", post({}))).status, 400);
  assert.equal((await saveOwnerThemeResponse(store, "owner-1", post({ themeId: 3 }))).status, 400);
  assert.equal((await saveOwnerThemeResponse(store, "owner-1", post({ mode: "system", lightThemeId: "light" }))).status, 400);
  const cases: Array<[unknown, string]> = [
    [{ themeId: "neon" }, "themeId"],
    [{ ...JADE_AT_NIGHT, mode: "sepia" }, "mode"],
    [{ ...JADE_AT_NIGHT, lightThemeId: "midnight-ink" }, "lightThemeId"],
    [{ ...JADE_AT_NIGHT, darkThemeId: "neon" }, "darkThemeId"],
  ];
  for (const [payload, field] of cases) {
    const response = await saveOwnerThemeResponse(store, "owner-1", post(payload));
    assert.equal(response.status, 422, field);
    assert.equal(((await response.json()) as { field: string }).field, field);
  }
  assert.equal(await store.getOwnerSettings("owner-1"), undefined);
});

test("POST answers 500 and logs when the store fails", async () => {
  const logged: string[] = [];
  const failing = {
    getOwnerSettings: async () => undefined,
    saveOwnerSettings: async () => {
      throw new Error("database down");
    },
  };
  const response = await saveOwnerThemeResponse(failing, "owner-1", post({ mode: "dark", lightThemeId: "light", darkThemeId: "dark" }), { logger: { log: (_level, event) => void logged.push(event) } });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: OWNER_THEME_SAVE_FAILED });
  assert.deepEqual(logged, ["control.owner_theme_save_failed"]);
});
