/**
 * Photographs the demo Kairen (seed.mjs), already running:
 *
 *   AUTH_SECRET=<the server's> node scripts/demo/shoot.mjs <http://localhost:port> <output folder> [screen …]
 *
 * Playwright must be installed. Veqi's conversations and its call are played
 * by the browser below, not by a model: the interface is the real one, the
 * words are invented, and no key or paid call is involved.
 */
import { mkdirSync } from "node:fs";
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

const FERN = "/projects/fernhouse";
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SCREENS = {
  dashboard: { path: "/" },
  factory: { path: "/", act: (page) => scrollTo(page, "AI Factory") },
  hq: { path: "/office", wait: 7000, act: (page) => page.getByText("Drag to pan").evaluate((hint) => hint.remove()) },
  project: { path: FERN },
  missions: { path: `${FERN}/missions` },
  mission: { path: `${FERN}/missions/48` },
  "mission-live": { path: `${FERN}/missions/48`, act: (page) => scrollTo(page, "Watering reminders that follow the weather") },
  merge: { path: `${FERN}/merge-queue` },
  explore: { path: `${FERN}/explore/12`, act: (page) => scrollTo(page, "Should Fernhouse have a paid plan?") },
  releases: { path: `${FERN}/releases` },
  agents: { path: "/agents" },
  team: { path: "/agents", size: { width: 1440, height: 1500 } },
  costs: { path: "/costs" },
  veqi: { path: "/?veqi=focus:demo-0001", wait: 6000 },
  voice: { path: "/?veqi=focus:demo-0001", call: true, act: startCall },
  face: { path: "/?veqi=focus:demo-0001", size: { width: 1700, height: 1750 }, call: true, act: startCall },
  "phone-dashboard": { path: "/", size: PHONE },
  "phone-mission": { path: `${FERN}/missions/48`, size: PHONE },
  "phone-factory": { path: "/", size: PHONE, act: (page) => scrollTo(page, "AI Factory") },
  "phone-live": { path: `${FERN}/missions/48`, size: PHONE, act: (page) => scrollTo(page, "Watering reminders that follow the weather") },
  "phone-attention": { path: FERN, size: PHONE, act: (page) => scrollTo(page, "Needs your attention") },
  "phone-explore": { path: `${FERN}/explore/12`, size: PHONE, act: (page) => scrollTo(page, "Should Fernhouse have a paid plan?") },
  "phone-veqi": { path: "/?veqi=focus:demo-0001", size: PHONE, wait: 2500 },
};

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
  ["focus:demo-0001", "Morning round", "Fernhouse is the one waiting for you.", 2, ["fernhouse"], true],
  ["focus:demo-0002", "Pantrio's onboarding", "Three screens are enough.", 95, ["pantrio"], false],
  ["focus:demo-0003", "Names for the hiking app", "Trailmint reads well aloud.", 1500, ["trailmint"], false],
  ["focus:demo-0004", "What did we ship this week?", "Seventeen missions, across four projects.", 2900, [], false],
].map(([id, title, preview, age, projects, pinned]) => ({ id, title, preview, updatedAt: minutes(age), createdAt: minutes(age + 20), pinned, projects, answering: false, unread: false, awaiting: false, failed: false }));
const THREAD = [
  { id: "m1", role: "user", content: "Morning Veqi. Where are we?", createdAt: minutes(6), proposals: [] },
  { id: "m2", role: "assistant", createdAt: minutes(6), proposals: [], content: "Good morning. Your agents are working on **four projects**, and two things wait for you:\n\n- **Fernhouse**: *Share a plant's care with a friend* passed QA and review. It merges when you approve it.\n- **Pantrio**: should an allergy hide a recipe, or show it with a warning?\n\nThe weather reminders are being built right now, 2 of 5 steps done." },
  { id: "m3", role: "user", content: "Hide them. And I'd like people to get a photo diary of each plant.", createdAt: minutes(2), proposals: [] },
  { id: "m4", role: "assistant", createdAt: minutes(2), content: "I'll note *hide the recipe* for Pantrio. For the photo diary, here is the mission I would open:", proposals: [{ project: "fernhouse", proposal: { kind: "mission", title: "Photo diary for each plant", request: "Let people add a dated photo to a plant and see its growth over time. Photos stay private to the account." } }] },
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
  const screen = SCREENS[name];
  const context = await browser.newContext({ viewport: screen.size ?? DESK, deviceScaleFactor: 2, colorScheme: theme, timezoneId, permissions: ["microphone"], ...(screen.size === PHONE ? { isMobile: true, hasTouch: true } : {}) });
  await context.addCookies([{ name: cookie, value: token, url: origin }]);
  await context.route("**/api/veqi/focus/conversations", (route) => route.fulfill({ json: { conversations: CONVERSATIONS } }));
  await context.route("**/api/veqi/focus/conversations/**", (route) => route.fulfill({ json: { conversation: CONVERSATIONS[0], messages: THREAD } }));
  if (screen.call) await context.addInitScript(playCall);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + screen.path, { waitUntil: "load" });
  await page.waitForTimeout(screen.wait ?? 1200);
  if (screen.act) await screen.act(page);
  await page.screenshot({ path: path.join(out, `${name}-${theme}.png`) });
  if (process.env.FULL) await page.screenshot({ path: path.join(out, `${name}-${theme}-full.png`), fullPage: true });
  console.log(name, theme, errors.length ? `ERRORS ${errors.join(" | ").slice(0, 200)}` : "ok");
  await context.close();
}

const jobs = (only.length ? only : Object.keys(SCREENS)).flatMap((name) => ["light", "dark"].map((theme) => [name, theme]));
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(...job);
}));
await browser.close();
