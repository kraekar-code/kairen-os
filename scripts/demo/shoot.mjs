/**
 * Photographs the demo Kairen (seed.mjs), already running:
 *
 *   AUTH_SECRET=<the server's> node scripts/demo/shoot.mjs <http://localhost:port> <output folder> [screen …]
 *
 * Named only, the `film-…` screens shoot the material of a film:
 * Veqi's face and the branch map frame by frame, whole pages, and pieces of
 * the interface up close. The film's pages come in the dark theme, or in the
 * one THEME names. With VOICE=<file>, a JSON list of loudnesses, one per
 * picture, the face speaks along with them.
 *
 * Playwright must be installed. Veqi's conversations and its call are played
 * by the browser below, not by a model: the interface is the real one, the
 * words are invented, and no key or paid call is involved.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { encode } from "next-auth/jwt";

const { chromium } = createRequire(import.meta.url)("playwright");
const [origin, out, ...only] = process.argv.slice(2);
const secret = process.env.AUTH_SECRET;
if (!origin || !out || !secret) {
  console.error("Usage: AUTH_SECRET=… node scripts/demo/shoot.mjs <origin> <output folder> [screen …]");
  process.exit(1);
}
mkdirSync(out, { recursive: true });

const MAIN = "/projects/billquilt";
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SCREENS = {
  dashboard: { path: "/" },
  factory: { path: "/", act: (page) => scrollTo(page, "AI Factory") },
  hq: { path: "/office", wait: 7000, act: (page) => page.getByText("Drag to pan").evaluate((hint) => hint.remove()) },
  project: { path: MAIN },
  missions: { path: `${MAIN}/missions` },
  mission: { path: `${MAIN}/missions/48` },
  "mission-live": { path: `${MAIN}/missions/48`, act: (page) => scrollTo(page, "Stripe subscriptions with a free trial") },
  merge: { path: `${MAIN}/merge-queue` },
  explore: { path: `${MAIN}/explore/12`, act: (page) => scrollTo(page, "Which plans should Billquilt sell?") },
  releases: { path: `${MAIN}/releases` },
  agents: { path: "/agents" },
  team: { path: "/agents", size: { width: 1440, height: 1500 } },
  // Marcus: what he is told, the skill Kairen suggests, his skills and his knowledge.
  agent: { path: "/agents/developer", size: { width: 1440, height: 1240 }, act: (page) => scrollTo(page, "Suggested skills") },
  costs: { path: "/costs" },
  // QA's pictures of the application it opened: needs a DEMO_STAGE past the tests.
  qa: { path: "/projects/pawbook/missions/1", wait: 3000, act: async (page) => { await openVerdict(page); await scrollTo(page, "Progress"); } },
  veqi: { path: "/?veqi=focus:demo-0001", wait: 6000 },
  voice: { path: "/?veqi=focus:demo-0001", call: true, act: startCall },
  face: { path: "/?veqi=focus:demo-0001", size: { width: 1700, height: 1750 }, call: true, act: startCall },
  "phone-dashboard": { path: "/", size: PHONE },
  "phone-mission": { path: `${MAIN}/missions/48`, size: PHONE },
  "phone-factory": { path: "/", size: PHONE, act: (page) => scrollTo(page, "AI Factory") },
  "phone-live": { path: `${MAIN}/missions/48`, size: PHONE, act: (page) => scrollTo(page, "Stripe subscriptions with a free trial") },
  "phone-pawbook": { path: "/projects/pawbook/missions/1", size: PHONE, act: (page) => scrollTo(page, "Online booking") },
  "phone-attention": { path: MAIN, size: PHONE, act: (page) => scrollTo(page, "Needs your attention") },
  "phone-explore": { path: `${MAIN}/explore/12`, size: PHONE, act: (page) => scrollTo(page, "Which plans should Billquilt sell?") },
  "phone-veqi": { path: "/?veqi=focus:demo-0001", size: PHONE, wait: 2500 },
};

const PART = { width: 620, height: 1100 };
/** The app the film follows, there when the seed had a DEMO_STAGE. */
const APP = "/projects/pawbook";
const FILM = {
  "film-face": { path: "/?veqi=focus:demo-0001", size: { width: 1700, height: 1750 }, scale: 3, call: true, act: filmFace },
  "film-rows": { path: "/", size: PART, scale: 3, act: (page) => shootParts(page, "row", page.locator("section,div,li,a").filter({ hasText: /^#\d+/ })) },
  "film-attention": { path: MAIN, size: { width: 480, height: 1100 }, scale: 3, act: (page) => shootParts(page, "attention", page.locator("section").filter({ has: page.getByRole("heading", { name: "Needs your attention" }) })) },
  "film-idea": { path: "/ideas/new-with-veqi?session=idea-pawbook", size: { width: 1100, height: 1500 }, scale: 3, wait: 2500, act: (page) => shootParts(page, "brief", page.locator("[data-brief-section]")) },
  "film-plan": { path: `${APP}/explore/1`, size: { width: 480, height: 1500 }, scale: 4, wait: 2500, act: async (page) => { await shootParts(page, "plan", page.locator("#plan li")); await shootParts(page, "create", page.getByRole("button", { name: "Create 3 missions" })); } },
};

Object.assign(FILM, {
  "film-map": { path: "/", scale: 5, wait: 2500, dark: true, act: filmMap },
  // Taken once per DEMO_STAGE of the seed, into a folder of its own.
  "film-mission": { path: `${APP}/missions/1`, scale: 4.5, wait: 6000, dark: true, act: (page) => scrollTo(page, "Online booking") },
  "film-lane-1": { path: `${APP}/missions/1`, scale: 4, wait: 4000, act: (page) => shootLane(page, 1) },
  "film-lane-2": { path: `${APP}/missions/2`, scale: 4, wait: 4000, act: (page) => shootLane(page, 2) },
  "film-lane-3": { path: `${APP}/missions/3`, scale: 4, wait: 4000, act: (page) => shootLane(page, 3) },
});

// The pages the camera moves over, sharp enough for its closest shots in 4K.
for (const [name, path, heading] of [
  ["dashboard", "/"], ["factory", "/", "AI Factory"], ["workflows", "/workflows"], ["agents", "/agents"], ["costs", "/costs"], ["project", MAIN], ["missions", `${MAIN}/missions`],
  ["explore", `${MAIN}/explore/12`, "Which plans should Billquilt sell?"], ["merge", `${MAIN}/merge-queue`], ["releases", `${MAIN}/releases`], ["flags", `${MAIN}/flags`],
  ["backlog", `${APP}/backlog`], ["publish", `${APP}/releases`],
]) FILM[`film-page-${name}`] = { path, scale: 5, ...(name === "backlog" ? { size: { width: 1440, height: 1500 } } : {}), wait: 6000, dark: true, ...(heading ? { act: (page) => scrollTo(page, heading) } : {}) };

// The Developer's page is clicked, so its data changes: take it last.
FILM["film-page-qa"] = { path: `${APP}/missions/1`, scale: 5, size: { width: 1440, height: 1300 }, wait: 4000, dark: true, act: openVerdict };
FILM["film-page-agent"] = { path: "/agents/developer", scale: 4, size: { width: 1440, height: 2150 }, wait: 4000, dark: true, act: filmAgent };

const TYPED_FRAMES = 16;
/** The Developer's page as its owner sets it up: instructions being typed, another model, then the suggested skill accepted (`film-page-agent-after`). `agent.json` says where each thing is, in the page's pixels. */
async function filmAgent(page) {
  const theme = await page.evaluate(() => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const save = (locator, name) => locator.screenshot({ path: path.join(out, `film-${name}-${theme}.png`) });
  const form = page.locator("[data-field=seat-instructions]");
  const field = form.locator("textarea");
  const model = page.locator("select").nth(1);
  const accept = page.getByRole("button", { name: "Give it to Marcus" });
  const card = (id) => page.locator(id).boundingBox();
  const [first, words] = [await model.inputValue(), await field.inputValue()];
  const boxes = { instructions: await form.boundingBox(), model: await model.boundingBox(), accept: await accept.boundingBox(), suggested: await card("#suggested-skills"), skills: await card("#skills") };
  for (let frame = 0; frame <= TYPED_FRAMES; frame += 1) {
    await field.fill(words.slice(0, Math.round((words.length * frame) / TYPED_FRAMES)));
    await field.blur();
    await save(form, `typed-${String(frame).padStart(2, "0")}`);
  }
  await save(model, "model-0");
  await model.selectOption({ label: "Claude Sonnet 5.5" });
  await model.blur();
  await save(model, "model-1");
  await model.selectOption(first);
  await model.blur();
  await page.screenshot({ path: path.join(out, `film-page-agent-before-${theme}.png`) });
  await accept.click();
  await accept.waitFor({ state: "detached" });
  await page.waitForTimeout(2500);
  boxes.after = await card("#skills");
  writeFileSync(path.join(out, "agent.json"), JSON.stringify(boxes));
}

const MAP_FRAMES = 150;
/**
 * The dashboard's branch map over its last ten hours, one picture per frame:
 * a time-lapse of what the live map shows. The map keeps the moment it draws
 * in its third state; the page is asked for each moment in turn.
 */
async function filmMap(page) {
  // Its refresh would put the stored data back.
  await page.route("**/*", (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()));
  await page.addStyleTag({ content: '*{transition:none!important}[aria-labelledby=branch-map-title] p[role=status]{visibility:hidden}[role=status].bg-warning-soft{display:none!important}svg line[stroke="var(--warning)"]{stroke:var(--accent)!important;stroke-dasharray:none!important}' });
  await page.evaluate(() => {
    const section = document.querySelector("[aria-labelledby=branch-map-title]");
    let fiber = section[Object.keys(section).find((key) => key.startsWith("__reactFiber"))];
    while (typeof fiber.type !== "function") fiber = fiber.return;
    const [data, , cursor] = [fiber.memoizedState, fiber.memoizedState.next, fiber.memoizedState.next.next];
    window.__cursor = cursor.queue.dispatch;
    // The busy day's branches belong to no stored mission: say which ones Kairen opened.
    const branches = data.memoizedState.branches.map((branch) => (/^kairen\/mission-/.test(branch.name) && !branch.mission ? { ...branch, mission: { number: 300, title: "Mission" } } : branch));
    data.queue.dispatch({ ...data.memoizedState, branches });
    for (const svg of section.querySelectorAll("svg")) svg.pauseAnimations();
  });
  const box = await page.getByTestId("branch-map-frame").boundingBox();
  writeFileSync(path.join(out, "map.json"), JSON.stringify(box));
  mkdirSync(path.join(out, "map"), { recursive: true });
  for (let frame = 0; frame < MAP_FRAMES; frame += 1) {
    const x = frame / (MAP_FRAMES - 1);
    const at = Date.now() - (1 - x) * 600 * 60_000;
    await page.evaluate((moment) => { window.__cursor(moment); return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); }, frame === MAP_FRAMES - 1 ? null : at);
    await page.screenshot({ path: path.join(out, "map", `${String(frame).padStart(3, "0")}.jpg`), type: "jpeg", quality: 88 });
  }
}

/** Opens the QA step of a mission. */
async function openVerdict(page) {
  await page.getByRole("tablist", { name: "Stages" }).getByRole("tab").nth(2).click();
  await page.waitForTimeout(1500);
}

/** A mission's six steps, from the picture of its page. */
const shootLane = (page, number) => shootParts(page, `lane-${number}`, page.getByRole("tablist", { name: "Stages" }));

/** One picture per element the locator finds. */
async function shootParts(page, name, parts) {
  await page.addStyleTag({ content: "*{animation:none!important;transition:none!important}" });
  const theme = await page.evaluate(() => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const count = await parts.count();
  console.log(name, theme, count);
  for (let index = 0; index < Math.min(count, 8); index += 1) await parts.nth(index).screenshot({ path: path.join(out, `film-${name}-${index}-${theme}.png`) });
}

const FACE_FRAMES = 590;
/** In the page: time stops for the animation, and moves 1/30 s each time `__step` is called. `voice` is how loud Veqi speaks in each picture; without it, a made-up phrase after 4.5 s. */
function stopTime(voice) {
  const realFrame = window.requestAnimationFrame.bind(window);
  const realNow = performance.now.bind(performance);
  const waiting = [];
  let now = 0;
  let start = 0;
  window.requestAnimationFrame = (callback) => (start ? waiting.push(callback) : realFrame((time) => (start ? waiting.push(callback) : callback(time))));
  performance.now = () => (start ? now : realNow());
  const hear = AnalyserNode.prototype.getFloatTimeDomainData;
  AnalyserNode.prototype.getFloatTimeDomainData = function (samples) {
    if (!start) return hear.call(this, samples);
    const t = (now - start) / 1000 - 4.5;
    const syllables = Math.max(0, Math.sin(t * 15)) * 0.6 + Math.max(0, Math.sin(t * 9.3 + 1)) * 0.4;
    const phrase = Math.sin(t * 2.1) > -0.75 ? 1 : 0;
    samples.fill(voice ? (voice[Math.round((t + 4.5) * 30)] ?? 0) : t > 0 ? 0.012 + 0.19 * syllables * phrase : 0);
  };
  window.__stop = () => (start = now = realNow());
  window.__step = () => {
    now += 1000 / 30;
    for (const callback of waiting.splice(0)) callback(now);
  };
}
async function filmFace(page) {
  await startCall(page);
  await page.evaluate(() => window.__stop());
  await page.waitForTimeout(100);
  mkdirSync(path.join(out, "face"), { recursive: true });
  for (let first = 0; first < FACE_FRAMES; first += 10) {
    const frames = await page.evaluate(() => {
      const canvas = [...document.querySelectorAll("canvas")].sort((a, b) => b.width * b.height - a.width * a.height)[0];
      return Array.from({ length: 10 }, () => (window.__step(), canvas.toDataURL("image/jpeg", 0.9)));
    });
    frames.forEach((frame, index) => writeFileSync(path.join(out, "face", `${String(first + index).padStart(3, "0")}.jpg`), Buffer.from(frame.split(",")[1], "base64")));
  }
}

/** Opens the spoken conversation and waits for Veqi's voice. */
async function startCall(page) {
  await page.getByText("Talk to Veqi", { exact: true }).click();
  await page.waitForTimeout(5000);
}

/** Brings a heading to the top of the picture. */
async function scrollTo(page, heading) {
  await page.getByRole("heading", { name: heading }).last().evaluate((element) => {
    window.scrollTo({ top: element.getBoundingClientRect().top + window.scrollY - 90, behavior: "instant" });
  });
  await page.waitForTimeout(400);
}

const minutes = (count) => new Date(Date.now() - count * 60_000).toISOString();
const CONVERSATIONS = [
  ["focus:demo-0001", "Morning round", "Billquilt is the one waiting for you.", 2, ["billquilt"], true],
  ["focus:demo-0002", "Gymlark's onboarding", "Three screens are enough.", 95, ["gymlark"], false],
  ["focus:demo-0003", "Pricing for the help desk", "Per seat reads better than per ticket.", 1500, ["deskori"], false],
  ["focus:demo-0004", "What did we ship this week?", "Seventeen missions, across four projects.", 2900, [], false],
].map(([id, title, preview, age, projects, pinned]) => ({ id, title, preview, updatedAt: minutes(age), createdAt: minutes(age + 20), pinned, projects, answering: false, unread: false, awaiting: false, failed: false }));
const THREAD = [
  { id: "m1", role: "user", content: "Morning Veqi. Where are we?", createdAt: minutes(6), proposals: [] },
  { id: "m2", role: "assistant", createdAt: minutes(6), proposals: [], content: "Good morning. Your agents are working on **four projects**, and two things wait for you:\n\n- **Billquilt**: *Team workspaces with roles* passed QA and review. It merges when you approve it.\n- **Gymlark**: sync health data in the background, or when the app opens?\n\nThe Stripe subscriptions are being built right now, 2 of 5 steps done." },
  { id: "m3", role: "user", content: "In the background. And I'd like customers to get real-time notifications.", createdAt: minutes(2), proposals: [] },
  { id: "m4", role: "assistant", createdAt: minutes(2), content: "I'll note *in the background* for Gymlark. For the notifications, here is the mission I would open:", proposals: [{ project: "billquilt", proposal: { kind: "mission", title: "Real-time notifications in the app", request: "Tell people at once when an invoice is viewed or paid, in the app and by email. Each person chooses what they receive." } }] },
];

/** In the page: answers Veqi's call from a second peer connection, with a hummed tone for a voice. */
function playCall() {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes("/voice") || init?.method !== "POST" || !String(init.body).includes("sdp")) return real(input, init);
    const answerer = new RTCPeerConnection();
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    const swell = audio.createOscillator();
    const depth = audio.createGain();
    tone.frequency.value = 180;
    volume.gain.value = 0.35;
    swell.frequency.value = 2.3;
    depth.gain.value = 0.25;
    swell.connect(depth).connect(volume.gain);
    const sink = audio.createMediaStreamDestination();
    tone.connect(volume).connect(sink);
    tone.start();
    swell.start();
    sink.stream.getTracks().forEach((track) => answerer.addTrack(track, sink.stream));
    answerer.ondatachannel = ({ channel }) => {
      channel.onopen = () => channel.send(JSON.stringify({ type: "session.started" }));
    };
    await answerer.setRemoteDescription({ type: "offer", sdp: JSON.parse(init.body).sdp });
    await answerer.setLocalDescription(await answerer.createAnswer());
    await new Promise((done) => (answerer.iceGatheringState === "complete" ? done() : answerer.addEventListener("icegatheringstatechange", () => answerer.iceGatheringState === "complete" && done())));
    window.__answerer = answerer;
    return Response.json({ sdp: answerer.localDescription.sdp });
  };
}

// Mid-morning in the pictures, whenever they are taken: start the server with the same TZ.
const timezoneId = process.env.TZ || "UTC";
const cookie = "authjs.session-token";
const token = await encode({ token: { name: "Alex Martin", email: "alex@example.com", sub: "1", kairenUserId: process.env.DEMO_OWNER || "demo_owner" }, secret, salt: cookie });
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

async function shoot(name, theme) {
  const screen = SCREENS[name] ?? FILM[name];
  const context = await browser.newContext({ viewport: screen.size ?? DESK, deviceScaleFactor: screen.scale ?? (screen.size === PHONE ? 3 : 2), colorScheme: theme, timezoneId, permissions: ["microphone"], ...(screen.size === PHONE ? { isMobile: true, hasTouch: true } : {}) });
  await context.addCookies([{ name: cookie, value: token, url: origin }]);
  await context.route("**/api/veqi/focus/conversations", (route) => route.fulfill({ json: { conversations: CONVERSATIONS } }));
  await context.route("**/api/veqi/focus/conversations/**", (route) => route.fulfill({ json: { conversation: CONVERSATIONS[0], messages: THREAD } }));
  if (screen.call) await context.addInitScript(playCall);
  if (name === "film-face") await context.addInitScript(stopTime, process.env.VOICE ? JSON.parse(readFileSync(process.env.VOICE, "utf8")) : undefined);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + screen.path, { waitUntil: "load" });
  await page.waitForTimeout(screen.wait ?? 1200);
  // Not in the film: the beta HQ, and Veqi's floating button, which lies over the page.
  if (FILM[name]) await page.addStyleTag({ content: 'a[href="/office"],button.fixed.bottom-20.right-6{display:none!important}' });
  if (screen.act) await screen.act(page);
  await page.screenshot({ path: path.join(out, `${name}-${theme}.png`) });
  if (process.env.FULL) await page.screenshot({ path: path.join(out, `${name}-${theme}-full.png`), fullPage: true });
  console.log(name, theme, errors.length ? `ERRORS ${errors.join(" | ").slice(0, 200)}` : "ok");
  await context.close();
}

const jobs = (only.length ? only : Object.keys(SCREENS)).flatMap((name) => (process.env.THEME ? [process.env.THEME] : name === "film-face" || FILM[name]?.dark ? ["dark"] : ["light", "dark"]).map((theme) => [name, theme]));
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(...job);
}));
await browser.close();
