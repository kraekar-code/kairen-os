import assert from "node:assert/strict";
import test from "node:test";
import type { Project } from "./domain/types";
import { createMissionResponse, missionsApiConfig, readMissionsResponse, trackOfMode, type MissionsApiConfig } from "./missions-api";
import type { ProjectSettingsInput } from "./service";
import { createHarness, OWNER, type Harness } from "./test-harness";

const CONFIG: MissionsApiConfig = { token: "s3cret-token", ownerId: OWNER };
const AUTH = `Bearer ${CONFIG.token}`;

function post(body: unknown): Request {
  return new Request("http://kairen.test/api/missions", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
}

async function saveSettings(harness: Harness, project: Project, changes: Partial<ProjectSettingsInput>): Promise<Project> {
  const current = (await harness.store.getProject(project.id))!;
  const repository = current.repository ? `${current.repository.owner}/${current.repository.name}` : "";
  return harness.service.updateProject(OWNER, current.slug, { ...current, repository, previewUrl: "", productionUrl: "", techStack: "", ...changes });
}

type Created = { kind: "mission"; mission: { id: string; number: number; title: string; status: string; mode: string }; href: string };

test("the API reads its token and owner from the environment, and stays unconfigured without both", () => {
  assert.deepEqual(missionsApiConfig({ KAIREN_API_TOKEN: " t ", KAIREN_API_OWNER_ID: " o " }), { token: "t", ownerId: "o" });
  assert.equal(missionsApiConfig({ KAIREN_API_TOKEN: "t" }), undefined);
  assert.equal(missionsApiConfig({ KAIREN_API_OWNER_ID: "o" }), undefined);
  assert.equal(missionsApiConfig({ KAIREN_API_TOKEN: " ", KAIREN_API_OWNER_ID: "o" }), undefined);
});

test("a mode maps to the composer's track: guided is none, absent is the project's default", () => {
  assert.equal(trackOfMode(undefined), undefined);
  assert.equal(trackOfMode("guided"), null);
  assert.equal(trackOfMode("autopilot"), "autopilot");
  assert.equal(trackOfMode("pair"), "pair");
});

test("POST /api/missions creates the mission in the inbox as the composer does, then advances its project", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const advanced: string[] = [];
  const response = await createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "Add a dark mode toggle to the settings page", mode: "autopilot" }), {
    advance: (projectId) => advanced.push(projectId),
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as Created;
  assert.equal(body.kind, "mission");
  assert.equal(body.mission.number, 1);
  assert.equal(body.mission.status, "inbox");
  assert.equal(body.mission.mode, "autopilot");
  assert.equal(body.href, `/projects/${project.slug}/missions/1`);

  const stored = await harness.store.getMissionByNumber(project.id, 1);
  assert.ok(stored);
  assert.equal(stored.request, "Add a dark mode toggle to the settings page");
  assert.equal(stored.track, "autopilot");
  assert.equal(stored.createdBy, OWNER);
  assert.deepEqual(advanced, [project.id], "the project advances once, so the Product Owner picks the mission up");
});

test("POST /api/missions follows the project's default track without a mode, and none with guided", async () => {
  const harness = createHarness();
  const project = await saveSettings(harness, await harness.createProject(), { defaultTrack: "autopilot" });

  const byDefault = (await (await createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "Show the build number in the footer" }))).json()) as Created;
  assert.equal(byDefault.mission.mode, "autopilot");
  assert.equal((await harness.store.getMissionByNumber(project.id, byDefault.mission.number))?.track, "autopilot");

  const guided = (await (await createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "Rename the Costs page to Spend", mode: "guided" }))).json()) as Created;
  assert.equal(guided.mission.mode, "guided");
  assert.equal((await harness.store.getMissionByNumber(project.id, guided.mission.number))?.track, undefined);
});

test("POST /api/missions is shut without configuration and refuses a missing or wrong token", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const body = { project: project.slug, request: "Add a dark mode toggle" };
  assert.equal((await createMissionResponse(harness.service, undefined, AUTH, post(body))).status, 503);
  assert.equal((await createMissionResponse(harness.service, CONFIG, null, post(body))).status, 401);
  assert.equal((await createMissionResponse(harness.service, CONFIG, "Bearer wrong", post(body))).status, 401);
  assert.equal((await createMissionResponse(harness.service, CONFIG, CONFIG.token, post(body))).status, 401);
  assert.deepEqual(await harness.store.listMissions(project.id), [], "no mission is created when the call is refused");
});

test("POST /api/missions refuses a malformed body, an unknown mode and a project that is not the owner's", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const advanced: string[] = [];
  const call = (body: unknown, config = CONFIG) => createMissionResponse(harness.service, config, `Bearer ${config.token}`, post(body), { advance: (id) => advanced.push(id) });
  assert.equal((await call("not json")).status, 400);
  assert.equal((await call([])).status, 400);
  assert.equal((await call({ request: "Add a toggle" })).status, 400);
  assert.equal((await call({ project: project.slug })).status, 400);
  assert.equal((await call({ project: project.slug, request: "   " })).status, 400);
  const mode = await call({ project: project.slug, request: "Add a toggle", mode: "auto" });
  assert.equal(mode.status, 400);
  assert.match(((await mode.json()) as { error: string }).error, /autopilot, pair, guided/);
  assert.equal((await call({ project: "nope", request: "Add a toggle" })).status, 404);
  assert.equal((await call({ project: project.slug, request: "Add a toggle" }, { ...CONFIG, ownerId: "someone-else" })).status, 404);
  assert.deepEqual(await harness.store.listMissions(project.id), []);
  assert.deepEqual(advanced, [], "nothing advances when nothing was created");
});

const get = (query: string) => new URL(`http://kairen.test/api/missions?${query}`);

test("POST /api/missions keeps the verified attachments and refuses unverifiable ones", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const shot = { url: "https://store.public.blob.vercel-storage.com/missions/screenshot-abc.jpg", name: "screenshot.jpg" };
  const checked: string[] = [];
  const verifyAttachments = async (references: { url: string; name: string }[]) => {
    checked.push(...references.map((r) => r.url));
    return references.map((r) => ({ url: r.url, name: r.name, contentType: "image/jpeg", size: 1234 }));
  };
  const created = await createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "The save button overlaps the footer", attachments: [shot] }), { verifyAttachments });
  assert.equal(created.status, 201);
  assert.deepEqual(checked, [shot.url]);
  const [mission] = await harness.store.listMissions(project.id);
  assert.deepEqual(mission.attachments, [{ ...shot, contentType: "image/jpeg", size: 1234 }]);

  const call = (attachments: unknown, options = { verifyAttachments }) => createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "Another remark", attachments }), options);
  assert.equal((await call("not a list")).status, 400);
  assert.equal((await call([{ url: "https://evil.example.com/x.jpg", name: "x.jpg" }])).status, 400);
  assert.equal((await call([shot], {} as { verifyAttachments: typeof verifyAttachments })).status, 400, "no verifier configured, no attachment kept");
  assert.equal((await harness.store.listMissions(project.id)).length, 1, "a refused attachment creates no mission");
});

test("GET /api/missions lists a project's missions and returns one with its runs and activity", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "Add a dark mode toggle to the settings page" }));
  await createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "Show the build number in the footer" }));

  const list = (await (await readMissionsResponse(harness.service, CONFIG, AUTH, get(`project=${project.slug}`))).json()) as { missions: { id: string; number: number; status: string }[] };
  assert.deepEqual(list.missions.map((m) => [m.number, m.status]), [[1, "inbox"], [2, "inbox"]]);
  const stored = await harness.store.listMissions(project.id);
  assert.deepEqual(list.missions.map((m) => m.id).sort(), stored.map((m) => m.id).sort(), "each mission carries the id provide-instruction takes");

  const one = await readMissionsResponse(harness.service, CONFIG, AUTH, get(`project=${project.slug}&number=2`));
  assert.equal(one.status, 200);
  const body = (await one.json()) as { mission: { number: number; title: string }; decisions: unknown[]; runs: unknown[]; activity: unknown[] };
  assert.equal(body.mission.number, 2);
  assert.ok(Array.isArray(body.decisions) && Array.isArray(body.runs) && Array.isArray(body.activity));
});

test("GET /api/missions is shut without configuration, refuses a wrong token, a bad query and what is not the owner's", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await createMissionResponse(harness.service, CONFIG, AUTH, post({ project: project.slug, request: "Add a dark mode toggle" }));
  const call = (query: string, config: MissionsApiConfig | undefined, auth: string | null = AUTH) => readMissionsResponse(harness.service, config, auth, get(query));
  assert.equal((await call(`project=${project.slug}`, undefined)).status, 503);
  assert.equal((await call(`project=${project.slug}`, CONFIG, null)).status, 401);
  assert.equal((await call(`project=${project.slug}`, CONFIG, "Bearer wrong")).status, 401);
  assert.equal((await call("number=1", CONFIG)).status, 400);
  assert.equal((await call(`project=${project.slug}&number=abc`, CONFIG)).status, 400);
  assert.equal((await call(`project=${project.slug}&number=0`, CONFIG)).status, 400);
  assert.equal((await call(`project=${project.slug}&number=99`, CONFIG)).status, 404);
  assert.equal((await call("project=nope", CONFIG)).status, 404);
  assert.equal((await call(`project=${project.slug}`, { ...CONFIG, ownerId: "someone-else" }, AUTH)).status, 404);
});

test("without an Authorization header the missions API acts as the signed-in owner, even with no token configured", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const signedIn = { session: async () => OWNER };
  const created = await createMissionResponse(harness.service, undefined, null, post({ project: project.slug, request: "Fix the hero\n\nPage: https://filmlab.example/" }), signedIn);
  assert.equal(created.status, 201);
  const list = (await (await readMissionsResponse(harness.service, undefined, null, get(`project=${project.slug}`), signedIn)).json()) as { missions: { number: number }[] };
  assert.deepEqual(list.missions.map((m) => m.number), [1]);

  const signedOut = { session: async () => undefined };
  assert.equal((await createMissionResponse(harness.service, CONFIG, null, post({ project: project.slug, request: "Another" }), signedOut)).status, 401);
  assert.equal((await readMissionsResponse(harness.service, CONFIG, null, get(`project=${project.slug}`), signedOut)).status, 401);
  assert.equal((await createMissionResponse(harness.service, CONFIG, "Bearer wrong", post({ project: project.slug, request: "Another" }), signedIn)).status, 401, "a wrong token is never rescued by the session");
  assert.equal((await harness.store.listMissions(project.id)).length, 1);
});
