/**
 * A filled Kairen to look at: four invented apps, their missions at every
 * stage, agents at work, an exploration, releases and costs. Every name,
 * figure and message here is made up.
 *
 *   node scripts/demo/seed.mjs <data folder> [owner id]
 *
 * It writes `<data folder>/control.json`, the file store's format, and
 * refuses a folder that already holds one. Start Kairen on it with
 * KAIREN_STORE=file and KAIREN_DATA_DIR=<data folder>.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const [folder, OWNER = "demo_owner"] = process.argv.slice(2);
if (!folder) {
  console.error("Usage: node scripts/demo/seed.mjs <data folder> [owner id]");
  process.exit(1);
}
const file = path.resolve(folder, "control.json");
if (existsSync(file)) {
  console.error(`${file} already exists: choose an empty folder.`);
  process.exit(1);
}

const NOW = Date.now();
const MINUTE = 60_000;
const ago = (minutes) => new Date(NOW - minutes * MINUTE).toISOString();

/** A project's mark: a white glyph on its own color, as an image Kairen can show anywhere. */
const mark = (from, to, glyph) =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#g)"/><g fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`).toString("base64")}`;

const AGENT = {
  coordinator: ["kairen", undefined],
  product_owner: ["claude", "claude.opus-5-5"],
  product_design: ["claude", "claude.opus-5-5"],
  developer: ["claude-code", "claude-opus-5-5"],
  qa: ["claude", "claude.sonnet-5-5"],
  code_review: ["claude", "claude.opus-5-5"],
  merge: ["kairen", undefined],
  release_manager: ["kairen", undefined],
  explorer: ["claude", "claude.opus-5-5"],
  business_coach: ["claude", "claude.sonnet-5-5"],
  assistant: ["claude", "claude.opus-5-5"],
};
const seat = (role) => ({ role, agentId: AGENT[role][0], ...(AGENT[role][1] ? { model: AGENT[role][1] } : {}) });

const PROJECTS = [
  {
    slug: "fernhouse", name: "Fernhouse", version: "2.4.0", stack: ["Next.js", "Postgres", "Expo"],
    description: "Plant care that remembers for you.",
    logo: mark("#22A06B", "#0B6E4F", '<path d="M32 50V26"/><path d="M32 34c-12 0-16-7-16-16 11 0 16 6 16 16Z"/><path d="M32 28c0-8 5-14 16-14 0 9-5 14-16 14Z"/>'),
  },
  {
    slug: "pantrio", name: "Pantrio", version: "1.8.2", stack: ["React Native", "Supabase"],
    description: "Dinner ideas from what is already in your kitchen.",
    logo: mark("#FF8A3D", "#E0482F", '<path d="M16 30h32c0 10-6 18-16 18S16 40 16 30Z"/><path d="M26 22c0-3 3-3 3-6M36 22c0-3 3-3 3-6"/>'),
  },
  {
    slug: "trailmint", name: "Trailmint", version: "0.9.0", stack: ["Next.js", "Mapbox"],
    description: "Weekend hikes matched to your level.",
    logo: mark("#2AB7CA", "#1D5FA8", '<path d="M12 46 27 20l9 15 5-8 11 19Z"/>'),
  },
  {
    slug: "clockwell", name: "Clockwell", version: "3.1.0", stack: ["Remix", "Stripe"],
    description: "Shift planning for small teams.",
    logo: mark("#8B6CF0", "#4F35B8", '<circle cx="32" cy="32" r="17"/><path d="M32 22v10l7 5"/>'),
  },
];

const FLOW = ["inbox", "refining", "ready", "in_progress", "testing", "review", "ready_to_merge", "merged", "ready_for_release", "released"];
const REASON = {
  inbox: "Request received", refining: "Handed to the Product Owner", ready: "Specification ready", in_progress: "Assigned to Claude Code",
  testing: "Pull request opened", review: "QA passed", ready_to_merge: "Review approved", merged: "Merged into main", ready_for_release: "Added to the next release", released: "Released",
};

const missions = [];
const runs = [];
const activities = [];
const decisions = [];
const branchEvents = [];
let serial = 0;
const id = (prefix) => `${prefix}-${String(++serial).padStart(4, "0")}`;

const usage = (costUsd, calls = 3) => ({ calls, inputTokens: Math.round(costUsd * 42_000), outputTokens: Math.round(costUsd * 9_000), cacheReadTokens: Math.round(costUsd * 310_000), cacheWriteTokens: Math.round(costUsd * 24_000), costUsd, unpricedCalls: 0 });

function run(projectId, mission, role, minutesAgo, lasted, activity, extra = {}) {
  const [agentId, model] = AGENT[role];
  const entry = { id: id("run"), projectId, missionId: mission?.id, role, agentId, ...(model ? { model } : {}), status: "succeeded", activity, startedAt: ago(minutesAgo), finishedAt: ago(minutesAgo - lasted), ...extra };
  if (entry.status === "running" || entry.status === "dispatched") delete entry.finishedAt;
  runs.push(entry);
  return entry;
}

function say(projectId, mission, actor, minutesAgo, message, tone = "progress") {
  activities.push({ id: id("activity"), projectId, ...(mission ? { missionId: mission.id, missionNumber: mission.number } : {}), actor, message, tone, at: ago(minutesAgo) });
}

/**
 * One mission taken to `status`: its history, its runs and its pull request
 * follow from it. `age` is how long ago it was asked, in minutes.
 */
function mission(project, number, title, { status, age, type = "feature", priority = "normal", summary, criteria = [], areas = [], files = [], cost = 1.4, working, track, dependsOn = [], ...rest }) {
  const steps = FLOW.slice(0, FLOW.indexOf(status) + 1);
  // A step takes at most a quarter of an hour: an old mission was built in one go, back then.
  const moment = (index) => Math.max(2, Math.round(age - index * Math.min(age / steps.length, 14)));
  const at = Object.fromEntries(steps.map((step, index) => [step, moment(index)]));
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 42);
  const entry = {
    id: `${project.id}-m${number}`, projectId: project.id, number, title, request: `${title}. ${summary}`, type, priority, status, dependsOn, corrections: 0, feedback: [],
    ...(track ? { track } : {}),
    history: steps.map((to, index) => ({ from: index ? steps[index - 1] : null, to, at: ago(at[to]), reason: REASON[to] })),
    createdBy: OWNER, createdAt: ago(age), updatedAt: ago(at[status]), revision: steps.length * 2,
    ...rest,
  };
  const reached = (step) => steps.includes(step);
  if (reached("ready")) {
    entry.spec = { summary, acceptanceCriteria: criteria, impactedAreas: areas, designRequired: areas.some((area) => /screen|page/i.test(area)), strategy: "One focused change behind the existing screens, with tests for the new behaviour.", outOfScope: ["Unrelated refactoring"], size: "medium" };
    run(project.id, entry, "product_owner", at.refining, Math.min(3, at.refining), "Writing the specification", { summary: `${criteria.length} acceptance criteria`, usage: usage(cost * 0.09, 2) });
  }
  if (reached("in_progress")) {
    entry.branch = `kairen/mission-${number}-${slug}`;
    entry.dispatch = { round: 0, at: ago(at.in_progress), mode: "external", externalUrl: `https://github.com/acme/${project.slug}/actions/runs/90${number}` };
    branchEvents.push({ id: id("branch"), projectId: project.id, branch: entry.branch, kind: "created", at: ago(at.in_progress), actor: "claude" });
    for (let commit = 0; commit < 3; commit++) branchEvents.push({ id: id("branch"), projectId: project.id, branch: entry.branch, kind: "commit", at: ago(Math.max(1, at.in_progress - 4 - commit * 5)), sha: `${number}a${commit}f0c9e`, message: ["Add the data model", "Build the screen", "Cover it with tests"][commit], actor: "claude" });
  }
  if (reached("testing")) {
    const open = !reached("merged");
    entry.pullRequest = { number: 200 + number, url: `https://github.com/acme/${project.slug}/pull/${200 + number}`, branch: entry.branch, title, headSha: `${number}c4e21d`, state: open ? "open" : "merged", draft: false, mergeable: true, behind: false, checks: status === "testing" ? "pending" : "passing", files, validatedSha: `${number}c4e21d` };
    run(project.id, entry, "developer", at.in_progress, Math.max(2, at.in_progress - at.testing), "Implementing the mission", { summary: `${files.length} files changed` });
    entry.developerUsage = { checkedAt: ago(at.testing), reports: [{ commentId: serial, url: "", at: ago(at.testing), model: "claude-opus-5-5", ...(({ calls: _calls, unpricedCalls: _unpriced, ...rest }) => rest)(usage(cost * 0.72)), billing: "api", status: "succeeded", turns: 34 + (number % 19), durationMs: 13 * MINUTE }] };
    branchEvents.push({ id: id("branch"), projectId: project.id, branch: entry.branch, kind: "pr_opened", at: ago(at.testing), message: title, actor: "claude", pullRequest: { number: 200 + number, url: entry.pullRequest.url } });
  }
  if (reached("review")) {
    entry.qa = { verdict: "pass", summary: `All ${criteria.length} acceptance criteria verified against the diff and CI.`, findings: [], agentId: AGENT.qa[0], at: ago(at.review) };
    run(project.id, entry, "qa", at.testing, 2, "Checking the acceptance criteria", { summary: "Passed", usage: usage(cost * 0.07, 2) });
  }
  if (reached("ready_to_merge")) {
    entry.review = { verdict: "approve", summary: "Small, well-tested change that follows the existing patterns.", findings: [], agentId: AGENT.code_review[0], at: ago(at.ready_to_merge) };
    run(project.id, entry, "code_review", at.review, 2, "Reviewing the pull request", { summary: "Approved", usage: usage(cost * 0.12, 2) });
    say(project.id, entry, "code_review", at.ready_to_merge, `approved PR #${200 + number}`, "success");
  }
  if (reached("merged")) {
    say(project.id, entry, "merge", at.merged, `merged PR #${200 + number}`, "success");
    branchEvents.push({ id: id("branch"), projectId: project.id, branch: entry.branch, kind: "merged", at: ago(at.merged), message: title, actor: "kairen", pullRequest: { number: 200 + number, url: entry.pullRequest.url } });
    branchEvents.push({ id: id("branch"), projectId: project.id, branch: entry.branch, kind: "lines", at: ago(at.merged), lines: { additions: 120 + number * 7, deletions: 18 + number * 2 } });
  }
  if (working) {
    const live = run(project.id, entry, working.role, working.since, 0, working.activity, { status: working.role === "developer" ? "dispatched" : "running", ...(working.role === "developer" ? { externalUrl: entry.dispatch.externalUrl } : {}) });
    if (working.role !== "developer") entry.activeRun = { runId: live.id, role: working.role, startedAt: live.startedAt };
    say(project.id, entry, working.role, working.since, working.says, "progress");
  }
  missions.push(entry);
  return entry;
}

const [fern, pantry, trail, clock] = PROJECTS.map((project, index) => ({
  id: `project-${project.slug}`, ownerId: OWNER, slug: project.slug, name: project.name, description: project.description, brief: project.description, knowledge: "",
  repository: { owner: "acme", name: project.slug, defaultBranch: "main" }, environments: { production: `https://${project.slug}.example` }, techStack: project.stack,
  logoUrl: project.logo, faviconUrl: project.logo, currentVersion: project.version, status: "active", team: [],
  settings: { mergePolicy: index === 0 ? "manual" : "auto", maxParallelDevelopment: 3, maxCorrectionRounds: 2, missionCostLimitUsd: 12 },
  lastSyncedAt: ago(1), createdAt: ago((90 - index * 14) * 24 * 60), updatedAt: ago(index * 2 + 1), revision: 40,
}));

// ----- Fernhouse: the project the screenshots open ---------------------------------------------

const reminders = mission(fern, 48, "Watering reminders that follow the weather", {
  status: "in_progress", age: 64, priority: "high", cost: 3.2, track: "autopilot",
  summary: "Skip or bring forward a plant's reminder when rain or a heat wave is forecast at its owner's location.",
  criteria: ["With rain forecast within 12 hours, an outdoor plant's reminder moves to the next day.", "Above 30 °C, a reminder is sent one day earlier.", "The plant's page says why its reminder moved."],
  areas: ["Reminders", "Plant screen", "Weather service"], files: [],
  working: { role: "developer", since: 11, activity: "Implementing the mission", says: "started building in GitHub Actions" },
});
mission(fern, 47, "Identify a plant from a photo", {
  status: "review", age: 150, priority: "high", cost: 4.1,
  summary: "Take a photo of a plant and get its name, its light needs and its watering rhythm.",
  criteria: ["A clear photo shows up to three matches with their confidence.", "Choosing one fills the plant's care sheet.", "A blurry photo says so and offers a new try."],
  areas: ["Add a plant screen", "Care sheets"], files: ["src/app/plants/new/photo.tsx", "src/lib/identify.ts", "src/lib/identify.test.ts"],
  working: { role: "code_review", since: 2, activity: "Reviewing the pull request", says: "is reviewing PR #247" },
});
mission(fern, 46, "Share a plant's care with a friend", {
  status: "ready_to_merge", age: 260, cost: 2.6,
  summary: "Give someone temporary access to your plants while you travel.",
  criteria: ["A share link opens the plants for the chosen dates only.", "The friend can mark a plant as watered.", "The owner can end the share at any time."],
  areas: ["Sharing page", "Permissions"], files: ["src/app/share/[token]/page.tsx", "src/lib/sharing.ts", "src/lib/sharing.test.ts", "src/lib/permissions.ts"],
  waiting: { reason: "merge_queue", message: "Position 1 in the merge queue — merges on your approval", relatedMissionIds: [] },
});
mission(fern, 49, "Dark mode for the whole app", {
  status: "testing", age: 118, type: "design", cost: 1.9,
  summary: "Follow the device's theme, with a manual choice in the settings.",
  criteria: ["With the device in dark mode, every screen uses the dark palette.", "The manual choice survives a restart."],
  areas: ["Theme", "Settings screen"], files: ["src/styles/theme.ts", "src/app/settings/page.tsx"],
  working: { role: "qa", since: 1, activity: "Checking the acceptance criteria", says: "is testing PR #249" },
});
mission(fern, 50, "Weekly summary of plants that need attention", { status: "refining", age: 6, summary: "One message on Sunday evening with the plants to check.", working: { role: "product_owner", since: 1, activity: "Writing the specification", says: "is refining the request" } });
mission(fern, 51, "Widget with today's plants", { status: "ready", age: 40, summary: "A home screen widget listing the plants to water today.", criteria: ["The widget lists up to four plants due today."], areas: ["Widget"], dependsOn: [reminders.id], waiting: { reason: "dependency", message: "Waits for Mission #48: Watering reminders that follow the weather", relatedMissionIds: [reminders.id] } });
const fernShipped = [
  ["Faster plant list with 200 plants or more", "improvement"], ["Fix the reminder sent twice after a time zone change", "bug"], ["Export care history as CSV", "feature"], ["Fertilizer schedule per plant", "feature"],
].map(([title, type], index) => mission(fern, 45 - index, title, { status: "ready_for_release", age: 700 + index * 520, type, cost: 1.7 + index * 0.35, summary: `${title}.`, criteria: ["The behaviour described in the request is visible in the app."], areas: ["Plants"], files: ["src/lib/plants.ts", "src/lib/plants.test.ts"] }));

// ----- the other projects ----------------------------------------------------------------------

mission(pantry, 31, "Suggest dinners from the fridge photo", { status: "in_progress", age: 52, priority: "high", cost: 3.6, summary: "Turn a photo of the fridge into three dinner ideas.", criteria: ["A photo gives three recipes using at least two visible ingredients."], areas: ["Suggestions"], working: { role: "developer", since: 24, activity: "Implementing the mission", says: "started building in GitHub Actions" } });
mission(pantry, 30, "Shopping list shared in real time", { status: "testing", age: 95, cost: 2.2, summary: "Two people tick the same list at once.", criteria: ["An item ticked on one phone is ticked on the other within 2 seconds."], areas: ["Lists"], files: ["src/lists/sync.ts", "src/lists/sync.test.ts"], working: { role: "qa", since: 3, activity: "Checking the acceptance criteria", says: "is testing PR #230" } });
const allergies = mission(pantry, 32, "Filter recipes by allergy", {
  status: "refining", age: 34, priority: "high", summary: "Hide recipes that contain an allergen of the household.",
});
askOwner(allergies, pantry, "Should an allergy hide a recipe, or show it with a warning?", "Both are common. Hiding is safer; a warning keeps recipes people can adapt.", [["hide", "Hide the recipe"], ["warn", "Show it with a warning"]]);
[["Plan the week in one tap", 900], ["Fix portions rounding to zero", 1500], ["Recipe import from a link", 2600], ["Offline recipe book", 4100]].forEach(([title, age], index) => mission(pantry, 29 - index, title, { status: "released", age, type: index === 1 ? "bug" : "feature", cost: 1.9 + index * 0.4, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["Recipes"], files: ["src/recipes/index.ts"] }));

mission(trail, 17, "Offline maps for saved hikes", { status: "review", age: 130, priority: "high", cost: 3.9, summary: "Keep a saved hike's map on the phone.", criteria: ["In airplane mode, a saved hike shows its map and its position."], areas: ["Maps"], files: ["src/maps/offline.ts", "src/maps/offline.test.ts", "src/app/hikes/[id]/page.tsx"], working: { role: "code_review", since: 4, activity: "Reviewing the pull request", says: "is reviewing PR #217" } });
mission(trail, 18, "Difficulty score from elevation", { status: "in_progress", age: 44, cost: 2.1, summary: "Score each hike from its distance and climb.", criteria: ["Each hike shows a score from 1 to 5."], areas: ["Hikes"], working: { role: "developer", since: 7, activity: "Implementing the mission", says: "started building in GitHub Actions" } });
[["Sunset time on each hike", 1300], ["Fix the map zoom on tablets", 2900]].forEach(([title, age], index) => mission(trail, 16 - index, title, { status: "released", age, type: index ? "bug" : "feature", cost: 1.6 + index, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["Maps"], files: ["src/maps/index.ts"] }));

mission(clock, 64, "Swap a shift in two taps", { status: "ready_to_merge", age: 210, cost: 2.8, summary: "Offer a shift to a teammate, who accepts it from the notification.", criteria: ["An accepted swap updates both schedules."], areas: ["Schedule"], files: ["app/routes/swap.tsx", "app/models/shift.server.ts"], waiting: { reason: "merge_queue", message: "Position 1 in the merge queue", relatedMissionIds: [] } });
mission(clock, 65, "Payroll export for accountants", { status: "in_progress", age: 71, cost: 3.1, summary: "A monthly file with hours and overtime.", criteria: ["The export's totals equal the schedule's."], areas: ["Exports"], working: { role: "developer", since: 18, activity: "Implementing the mission", says: "started building in GitHub Actions" } });
[["Overtime alert before publishing", 1100], ["Team calendar feed", 2100], ["Fix breaks longer than the shift", 3300], ["Copy last week's schedule", 5200], ["Time off requests", 6900]].forEach(([title, age], index) => mission(clock, 63 - index, title, { status: "released", age, type: index === 2 ? "bug" : "feature", cost: 1.5 + index * 0.45, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["Schedule"], files: ["app/routes/schedule.tsx"] }));

// Older deliveries, so the week and the costs have a past.
const PAST = [
  [clock, 58, ["Break rules by country", "Print the schedule", "Two managers on one team", "Faster schedule on Mondays", "Shift notes"]],
  [pantry, 25, ["Leftovers first", "Metric and US units", "Steps read aloud", "Fix the timer in the background"]],
  [fern, 41, ["Repotting reminders", "Rooms and light levels", "Import plants from a photo album", "Fix care tips in winter"]],
  [trail, 14, ["Hikes near a train station", "Water points on the map", "Pack list per season"]],
];
PAST.forEach(([project, first, titles], row) => titles.forEach((title, index) => mission(project, first - index, title, { status: "released", age: 5600 + row * 900 + index * 3400, type: title.startsWith("Fix") ? "bug" : "feature", cost: 1.8 + ((index * 7 + row * 5) % 6) * 0.45, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["Core"], files: ["src/index.ts"] })));

function askOwner(target, project, question, context, options) {
  const decision = { id: id("decision"), projectId: project.id, missionId: target.id, kind: "clarification", question, context, options: options.map(([key, label]) => ({ id: key, label })), allowFreeText: true, status: "open", createdAt: ago(8) };
  decisions.push(decision);
  target.status = "blocked";
  target.blocker = { kind: "decision", message: question, since: ago(8), resumeStatus: "refining", decisionId: decision.id };
  target.history.push({ from: "refining", to: "blocked", at: ago(8), reason: "Waiting for your answer" });
  say(project.id, target, "product_owner", 8, `asks: ${question}`, "attention");
}

// ----- releases, exploration, live progress ----------------------------------------------------

const released = (project) => missions.filter((entry) => entry.projectId === project.id && entry.status === "released").map((entry) => entry.id);
const release = (project, version, status, missionIds, extra = {}) => ({ id: `${project.id}:${version}`, projectId: project.id, version, status, missionIds, createdAt: ago(3000), revision: 1, ...extra });
const releases = [
  release(fern, "2.5.0", "planned", fernShipped.map((entry) => entry.id)),
  release(fern, "2.4.0", "released", released(fern), { releasedAt: ago(4300), approvedBy: OWNER, notes: "Seasonal care tips and a calmer home screen." }),
  release(pantry, "1.9.0", "planned", []),
  release(pantry, "1.8.2", "released", released(pantry), { releasedAt: ago(400), approvedBy: OWNER, notes: "Weekly planning, recipe import and an offline recipe book." }),
  release(trail, "0.10.0", "planned", []),
  release(trail, "0.9.0", "released", released(trail), { releasedAt: ago(900), approvedBy: OWNER, notes: "Sunset times and a steadier map." }),
  release(clock, "3.2.0", "planned", []),
  release(clock, "3.1.0", "released", released(clock), { releasedAt: ago(600), approvedBy: OWNER, notes: "Overtime alerts and the team calendar feed." }),
];
for (const entry of missions) {
  const holder = releases.find((candidate) => candidate.missionIds.includes(entry.id));
  if (holder) entry.releaseId = holder.id;
}
fernShipped.forEach((entry) => say(fern.id, entry, "release_manager", 300, "added to v2.5.0", "info"));

const conversation = (author, minutes, content) => ({ id: id("message"), author, content, at: ago(minutes) });
const explorations = [
  {
    id: `${fern.id}-e12`, projectId: fern.id, number: 12, title: "Should Fernhouse have a paid plan?", status: "open", createdBy: OWNER, createdAt: ago(75), updatedAt: ago(9), revision: 6,
    messages: [
      conversation("human", 75, "People ask for more than ten plants and for sharing. Is that enough for a paid plan?"),
      conversation("explorer", 73, "Yes, if the free app stays useful on its own. From the code, three limits are cheap to add because the data is already there:\n\n1. **More than 15 plants**: one check when a plant is added.\n2. **Sharing with a friend**: Mission #46 already isolates it.\n3. **Weather-aware reminders**: Mission #48, the one that costs you money each month.\n\nI would keep reminders free and charge for the weather part. It is the only feature with a running cost, and the easiest to explain."),
      conversation("human", 12, "Good. Start with the plant limit and the weather reminders, sharing stays free."),
      conversation("explorer", 9, "Then one mission is enough: a **Fernhouse Plus** plan with two rights, checked in one place. The draft is ready on the right. Existing users keep every plant they already have."),
    ],
    draft: {
      title: "Fernhouse Plus: a plan with two extra rights", request: "Add a Fernhouse Plus plan that allows more than 15 plants and weather-aware reminders. Sharing stays free.",
      acceptanceCriteria: ["On the free plan, adding a 16th plant shows the Plus page.", "Weather-aware reminders are on for Plus members only.", "An account with more than 15 plants today keeps all of them."],
      impactedAreas: ["Plans", "Add a plant", "Reminders"], outOfScope: ["Family accounts", "Yearly billing"], recommendedMode: "autopilot", modeRationale: "The scope is clear and every rule can be tested.", at: ago(9),
    },
  },
  { id: `${pantry.id}-e7`, projectId: pantry.id, number: 7, title: "Barcode scanning or photo first?", status: "open", createdBy: OWNER, createdAt: ago(400), updatedAt: ago(220), revision: 2, messages: [conversation("human", 400, "Barcode scanning or photo first?"), conversation("explorer", 220, "Photo first: it covers fresh food, which has no barcode.")] },
];

const runnerProgress = [{
  missionId: reminders.id, dispatchId: "demo-dispatch", startedAt: ago(11), updatedAt: ago(0), lines: 412, model: "claude-opus-5-5",
  plan: [
    { id: "1", text: "Read the reminder scheduler and its tests", status: "completed" },
    { id: "2", text: "Add a forecast client with a 3-hour cache", status: "completed" },
    { id: "3", text: "Move reminders on rain and heat", active: "Moving reminders on rain and heat", status: "in_progress" },
    { id: "4", text: "Say why a reminder moved on the plant's page", status: "pending" },
    { id: "5", text: "Run the whole test suite", status: "pending" },
  ],
  recent: [
    { id: "a", at: ago(4), kind: "read", text: "src/lib/reminders/schedule.ts", running: false },
    { id: "b", at: ago(3), kind: "edit", text: "src/lib/weather/forecast.ts", running: false },
    { id: "c", at: ago(2), kind: "command", text: "npm test -- weather", running: false },
    { id: "d", at: ago(1), kind: "edit", text: "src/lib/reminders/schedule.ts", running: false },
    { id: "e", at: ago(0), kind: "command", text: "npm test -- reminders", running: true },
  ],
  note: { text: "Forecast client done and tested. Now moving a reminder when rain is due within 12 hours.", at: ago(1) },
  counts: { tools: 58, commands: 14, failedCommands: 1, files: ["src/lib/weather/forecast.ts", "src/lib/weather/forecast.test.ts", "src/lib/reminders/schedule.ts"] }, creating: {},
}];
reminders.dispatch = { ...reminders.dispatch, runner: { repository: "acme/kairen", workflow: "kairen-developer.yml", ref: "main", dispatchId: "demo-dispatch", branch: reminders.branch, progressTokenHash: "demo" } };

const bySlug = (list) => Object.fromEntries([fern, pantry, trail, clock].map((project) => [project.id, Math.max(0, ...list.filter((entry) => entry.projectId === project.id).map((entry) => entry.number))]));
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({
  ownerTeams: [{ ownerId: OWNER, team: Object.keys(AGENT).map(seat), updatedAt: ago(5000), revision: 1 }],
  expandedProjects: [{ ownerId: OWNER, projectId: fern.id }],
  projects: [fern, pantry, trail, clock],
  missionSeq: bySlug(missions), missions, runs, decisions, releases, runnerProgress, branchEvents,
  activities: activities.sort((a, b) => a.at.localeCompare(b.at)),
  explorationSeq: bySlug(explorations), explorations,
}, null, 1));
console.log(`${missions.length} missions in ${PROJECTS.length} invented projects: ${file}`);
