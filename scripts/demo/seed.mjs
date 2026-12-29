/**
 * A filled Kairen to look at: four invented apps, their missions at every
 * stage, agents at work, an exploration, releases and costs. Every name,
 * figure and message here is made up. The agents have skills and knowledge of
 * their own, with what they changed, and one more skill to accept.
 *
 *   node scripts/demo/seed.mjs <data folder> [owner id]
 *
 * It writes `<data folder>/control.json`, the file store's format, and
 * refuses a folder that already holds one. Start Kairen on it with
 * KAIREN_STORE=file and KAIREN_DATA_DIR=<data folder>.
 *
 * For the film: DEMO_BUSY=1 fills the last ten hours with branches, and
 * DEMO_STAGE=<refining|in_progress|testing|review|ready_to_merge|ready_for_release|released>
 * adds a fifth app, Pawbook, from the conversation it was born in to its first
 * three missions, all at that step.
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
  // On Claude Code, QA opens the application itself.
  qa: ["claude-code", "claude-sonnet-5-5"],
  // Another maker's model checks the work: it catches more.
  code_review: ["openai", "openai.gpt-6-sol"],
  merge: ["kairen", undefined],
  release_manager: ["kairen", undefined],
  explorer: ["claude", "claude.opus-5-5"],
  business_coach: ["claude", "claude.sonnet-5-5"],
  assistant: ["claude", "claude.opus-5-5"],
  ciso: ["claude", "claude.opus-5-5"],
  dpo: ["claude", "claude.opus-5-5"],
};
const INSTRUCTIONS = { developer: "Keep pull requests small. Say in one line why you chose each solution. Ask me before adding a library." };
const seat = (role) => ({ role, agentId: AGENT[role][0], ...(AGENT[role][1] ? { model: AGENT[role][1] } : {}), ...(INSTRUCTIONS[role] ? { instructions: INSTRUCTIONS[role] } : {}) });

const PROJECTS = [
  {
    slug: "billquilt", name: "Billquilt", version: "2.4.0", stack: ["Next.js", "Postgres", "Stripe"],
    description: "Invoicing SaaS for small teams.",
    logo: mark("#22A06B", "#0B6E4F", '<path d="M20 14h24v36l-6-4-6 4-6-4-6 4Z"/><path d="M27 25h10M27 34h10"/>'),
  },
  {
    slug: "gymlark", name: "Gymlark", version: "1.8.2", stack: ["React Native", "Supabase"],
    description: "Coaching app for iOS and Android.",
    logo: mark("#FF8A3D", "#E0482F", '<path d="M22 22v20M15 26v12M42 22v20M49 26v12M22 32h20"/>'),
  },
  {
    slug: "deskori", name: "Deskori", version: "0.9.0", stack: ["Next.js", "OpenAI"],
    description: "Help desk with AI answers.",
    logo: mark("#2AB7CA", "#1D5FA8", '<path d="M14 18h36v24H32l-9 8v-8h-9Z"/><path d="M24 30h16"/>'),
  },
  {
    slug: "rotamoss", name: "Rotamoss", version: "3.1.0", stack: ["Remix", "Postgres"],
    description: "Shift planning SaaS for shops.",
    logo: mark("#8B6CF0", "#4F35B8", '<circle cx="32" cy="32" r="17"/><path d="M32 22v10l7 5"/>'),
  },
  ...(process.env.DEMO_STAGE ? [{
    slug: "pawbook", name: "Pawbook", version: "0.1.0", stack: ["Next.js", "Postgres", "Stripe"],
    description: "Booking app for dog groomers.",
    logo: mark("#F2799A", "#B8326B", '<path d="M32 33c-7 0-12 6-12 11 0 4 3 6 6 6 2 0 4-1 6-1s4 1 6 1c3 0 6-2 6-6 0-5-5-11-12-11Z"/><path d="M17 29v2M26 18v3M38 18v3M47 29v2"/>'),
  }] : []),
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
function mission(project, number, title, { status, age, type = "feature", priority = "normal", summary, criteria = [], areas = [], files = [], cost = 1.4, working, track, dependsOn = [], shots = [], ...rest }) {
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
    entry.qa = { verdict: "pass", summary: shots.length ? `Opened the application and went through all ${criteria.length} acceptance criteria: each one holds.` : `All ${criteria.length} acceptance criteria verified against the diff and CI.`, findings: [], agentId: AGENT.qa[0], at: ago(at.review), ...(shots.length ? { live: { dispatchId: `qa-${number}` } } : {}) };
    if (shots.length) entry.qaScreenshots = shots.map(([name, url]) => ({ name, url, size: 48_000, contentType: "image/png", dispatchId: `qa-${number}` }));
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

const [bill, gym, desk, clock, paw] = PROJECTS.map((project, index) => ({
  id: `project-${project.slug}`, ownerId: OWNER, slug: project.slug, name: project.name, description: project.description, brief: project.description, knowledge: "",
  repository: { owner: "acme", name: project.slug, defaultBranch: "main" }, environments: { production: `https://${project.slug}.example` }, techStack: project.stack,
  logoUrl: project.logo, faviconUrl: project.logo, currentVersion: project.version, status: "active", team: [],
  settings: { mergePolicy: index === 0 ? "manual" : "auto", maxParallelDevelopment: 3, maxCorrectionRounds: 2, missionCostLimitUsd: 12, ...(index === 4 ? { qaOpensApp: true } : {}) },
  lastSyncedAt: ago(1), createdAt: ago(index === 4 ? 75 : (90 - index * 14) * 24 * 60), updatedAt: ago(index * 2 + 1), revision: 40,
}));

// ----- Billquilt: the project the screenshots open ----------------------------------------------

const billing = mission(bill, 48, "Stripe subscriptions with a free trial", {
  status: "in_progress", age: 64, priority: "high", cost: 3.2, track: "autopilot",
  summary: "Sell a monthly and a yearly plan through Stripe Checkout, with a 14-day free trial.",
  criteria: ["A new account starts a 14-day trial without a card.", "Paying in Stripe Checkout turns the plan on within 10 seconds.", "A failed payment shows a banner and keeps the account open for 7 days."],
  areas: ["Billing page", "Stripe webhooks", "Accounts"], working: { role: "developer", since: 11, activity: "Implementing the mission", says: "started building in GitHub Actions" },
});
mission(bill, 47, "Google and Microsoft sign-in", {
  status: "review", age: 150, priority: "high", cost: 4.1,
  summary: "Let people sign in with their Google or Microsoft account.",
  criteria: ["Both buttons open a session on the first try.", "An existing email is linked to its account, never duplicated.", "A refused consent returns to the sign-in page with a message."],
  areas: ["Sign-in page", "Accounts"], files: ["src/app/login/page.tsx", "src/lib/auth/oauth.ts", "src/lib/auth/oauth.test.ts"],
  working: { role: "code_review", since: 2, activity: "Reviewing the pull request", says: "is reviewing PR #247" },
});
mission(bill, 46, "Team workspaces with roles", {
  status: "ready_to_merge", age: 260, cost: 2.6,
  summary: "Invite teammates to a workspace as admin, editor or viewer.",
  criteria: ["An invitation link adds the person with the chosen role.", "A viewer cannot change an invoice, on screen or through the API.", "An admin can change a role or remove someone."],
  areas: ["Members page", "Permissions"], files: ["src/app/settings/members/page.tsx", "src/lib/workspaces.ts", "src/lib/workspaces.test.ts", "src/lib/permissions.ts"],
  waiting: { reason: "merge_queue", message: "Position 1 in the merge queue — merges on your approval", relatedMissionIds: [] },
});
mission(bill, 49, "Dark mode for the whole app", {
  status: "testing", age: 118, type: "design", cost: 1.9,
  summary: "Follow the device's theme, with a manual choice in the settings.",
  criteria: ["With the device in dark mode, every screen uses the dark palette.", "The manual choice survives a restart."],
  areas: ["Theme", "Settings screen"], files: ["src/styles/theme.ts", "src/app/settings/page.tsx"],
  working: { role: "qa", since: 1, activity: "Checking the acceptance criteria", says: "is testing PR #249" },
});
mission(bill, 50, "Public API with keys and rate limits", { status: "refining", age: 6, summary: "Let customers create and read invoices from their own code.", working: { role: "product_owner", since: 1, activity: "Writing the specification", says: "is refining the request" } });
mission(bill, 51, "Usage limits per plan", { status: "ready", age: 40, summary: "Limit invoices and seats by plan, with a clear way to upgrade.", criteria: ["Reaching a limit shows the plans page."], areas: ["Plans"], dependsOn: [billing.id], waiting: { reason: "dependency", message: "Waits for Mission #48: Stripe subscriptions with a free trial", relatedMissionIds: [billing.id] } });
const billShipped = [
  ["Faster invoice list with 10,000 rows", "improvement"], ["Fix the webhook processed twice", "bug"], ["Export invoices as CSV", "feature"], ["PDF invoices in five languages", "feature"],
].map(([title, type], index) => mission(bill, 45 - index, title, { status: "ready_for_release", age: 700 + index * 520, type, cost: 1.7 + index * 0.35, summary: `${title}.`, criteria: ["The behaviour described in the request is visible in the app."], areas: ["Invoices"], files: ["src/lib/invoices.ts", "src/lib/invoices.test.ts"] }));

// ----- the other projects ----------------------------------------------------------------------

mission(gym, 31, "Offline mode with background sync", { status: "in_progress", age: 52, priority: "high", cost: 3.6, summary: "Use the app without a network, then send the changes when it is back.", criteria: ["In airplane mode, a workout can be opened and completed.", "Back online, it reaches the server within 10 seconds."], areas: ["Sync"], working: { role: "developer", since: 24, activity: "Implementing the mission", says: "started building in GitHub Actions" } });
mission(gym, 30, "Push notifications on iOS and Android", { status: "testing", age: 95, cost: 2.2, summary: "Tell a client when their coach publishes a session.", criteria: ["A published session sends one notification per device.", "Opening it lands on the session."], areas: ["Notifications"], files: ["src/push/register.ts", "src/push/register.test.ts"], working: { role: "qa", since: 3, activity: "Checking the acceptance criteria", says: "is testing PR #230" } });
const health = mission(gym, 32, "Apple Health and Google Fit sync", {
  status: "refining", age: 34, priority: "high", summary: "Bring heart rate and calories into each workout.",
});
askOwner(health, gym, "Sync health data in the background, or when the app opens?", "Background sync is always up to date, but needs one more permission.", [["background", "In the background"], ["open", "When the app opens"]]);
[["Onboarding in three screens", 900], ["Fix the crash on Android 15", 1500], ["Deep links to a session", 2600], ["Video player with captions", 4100]].forEach(([title, age], index) => mission(gym, 29 - index, title, { status: "released", age, type: index === 1 ? "bug" : "feature", cost: 1.9 + index * 0.4, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["App"], files: ["src/app/index.ts"] }));

mission(desk, 17, "AI answers from the help center", { status: "review", age: 130, priority: "high", cost: 3.9, summary: "Answer a customer from the published articles, with its sources.", criteria: ["Each answer links the articles it used.", "Without a matching article, the ticket goes to a person."], areas: ["Answers"], files: ["src/answers/search.ts", "src/answers/search.test.ts", "src/app/tickets/[id]/page.tsx"], working: { role: "code_review", since: 4, activity: "Reviewing the pull request", says: "is reviewing PR #217" } });
mission(desk, 18, "Live chat widget for any website", { status: "in_progress", age: 44, cost: 2.1, summary: "One script tag adds the chat to a customer's site.", criteria: ["A message shows on both sides within one second."], areas: ["Widget"], working: { role: "developer", since: 7, activity: "Implementing the mission", says: "started building in GitHub Actions" } });
[["Webhooks for new tickets", 1300], ["Fix slow search on large accounts", 2900]].forEach(([title, age], index) => mission(desk, 16 - index, title, { status: "released", age, type: index ? "bug" : "feature", cost: 1.6 + index, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["Tickets"], files: ["src/tickets/index.ts"] }));

mission(clock, 64, "Admin dashboard with live metrics", { status: "ready_to_merge", age: 210, cost: 2.8, summary: "Active accounts, revenue and errors on one page.", criteria: ["Each figure is less than one minute old."], areas: ["Admin page"], files: ["app/routes/admin.tsx", "app/models/metrics.server.ts"], waiting: { reason: "merge_queue", message: "Position 1 in the merge queue", relatedMissionIds: [] } });
mission(clock, 65, "Single sign-on for company accounts", { status: "in_progress", age: 71, cost: 3.1, summary: "Let a company sign its employees in through its own identity provider.", criteria: ["A person outside the company's domain is refused."], areas: ["Accounts"], working: { role: "developer", since: 18, activity: "Implementing the mission", says: "started building in GitHub Actions" } });
[["Audit log for admins", 1100], ["Calendar feed for each employee", 2100], ["Fix the session lost on Safari", 3300], ["Copy last week's schedule", 5200], ["Time off requests", 6900]].forEach(([title, age], index) => mission(clock, 63 - index, title, { status: "released", age, type: index === 2 ? "bug" : "feature", cost: 1.5 + index * 0.45, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["Schedule"], files: ["app/routes/schedule.tsx"] }));

// ----- Pawbook: the app the film follows ------------------------------------------------------


/** What QA photographed in the application it opened: a window 800 wide and 500 high, drawn here. */
const text = (x, y, size, value, color = "#2b1520", weight = 600, anchor = "start") => `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${value}</text>`;
const box = (x, y, width, height, fill = "#fff", stroke = "#f3cfda") => `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
const appScreen = (content) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" font-family="IBM Plex Sans, Helvetica, Arial, sans-serif"><rect width="800" height="500" fill="#fff7f9"/><rect width="800" height="64" fill="#fff"/><rect x="32" y="16" width="32" height="32" rx="9" fill="#c93d74"/>${text(76, 41, 23, "Pawbook")}${content}</svg>`).toString("base64")}`;
const PAW_SCREENS = [
  ["01-pick-a-free-slot.png", appScreen(text(32, 120, 32, "Book Bella’s next groom") + box(32, 146, 352, 74, "#fdeaf1", "#c93d74") + text(56, 191, 23, "Full groom") + text(360, 191, 23, "$65", "#7a5564", 400, "end") + box(416, 146, 352, 74) + text(440, 191, 23, "Bath and brush") + text(744, 191, 23, "$40", "#7a5564", 400, "end") + ["9:00", "10:30", "11:15", "2:00", "3:30", "4:45"].map((slot, index) => box(32 + (index % 3) * 252, 246 + (index > 2 ? 76 : 0), 232, 60, index === 1 ? "#c93d74" : "#fff", index === 1 ? "#c93d74" : "#f3cfda") + text(148 + (index % 3) * 252, 284 + (index > 2 ? 76 : 0), 23, slot, index === 1 ? "#fff" : "#2b1520", 600, "middle")).join("") + box(32, 408, 736, 64, "#c93d74", "#c93d74") + text(400, 448, 25, "Book for 10:30", "#fff", 600, "middle"))],
  ["02-booking-confirmed.png", appScreen(`<circle cx="400" cy="172" r="50" fill="#1f8a5b"/><path d="m378 173 16 16 30-32" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>${text(400, 280, 36, "See you Thursday, Bella", "#2b1520", 600, "middle")}${text(400, 322, 23, "Full groom at 10:30. A text reminds you the day before.", "#7a5564", 400, "middle")}${box(270, 366, 260, 62)}${text(400, 405, 23, "Add to my calendar", "#c93d74", 600, "middle")}`)],
  ["03-the-day-ahead.png", appScreen(text(32, 120, 32, "Thursday") + text(768, 120, 23, "4 dogs", "#7a5564", 400, "end") + [["9:00", "Milo", "Bath and brush"], ["10:30", "Bella", "Full groom"], ["2:00", "Oscar", "Nail trim"], ["3:30", "Luna", "Full groom"]].map(([hour, dog, service], index) => box(32, 146 + index * 82, 736, 68, index === 1 ? "#fdeaf1" : "#fff", index === 1 ? "#c93d74" : "#f3cfda") + text(56, 188 + index * 82, 23, hour, "#7a5564", 400) + text(156, 188 + index * 82, 23, dog) + text(744, 188 + index * 82, 23, service, "#7a5564", 400, "end")).join(""))],
];

if (paw) {
  const stage = process.env.DEMO_STAGE;
  const atWork = (number) => ({
    refining: { role: "product_owner", since: 1, activity: "Writing the specification", says: "is refining the request" },
    in_progress: { role: "developer", since: 11, activity: "Implementing the mission", says: "started building in GitHub Actions" },
    testing: { role: "qa", since: 1, activity: "Checking the acceptance criteria", says: `is testing PR #${200 + number}` },
    review: { role: "code_review", since: 1, activity: "Reviewing the pull request", says: `is reviewing PR #${200 + number}` },
  })[stage];
  [
    ["Online booking", "A dog owner picks a service and a free slot in under a minute.", ["Only free slots can be booked.", "Two people cannot take the same slot.", "The groomer sees the booking at once."], ["Booking page", "Calendar"], 2.4],
    ["Text reminders", "Send a text the day before, so nobody forgets the appointment.", ["A reminder leaves 24 hours before the appointment.", "Replying C cancels it and frees the slot.", "A cancelled appointment sends nothing."], ["Reminders"], 1.6],
    ["Payments with Stripe", "Take a deposit when booking, and the rest at the salon.", ["A booking is confirmed once its deposit is paid.", "Cancelling 24 hours before refunds the deposit.", "A failed card keeps the slot for 10 minutes."], ["Checkout", "Stripe webhooks"], 2.1],
  ].forEach(([title, summary, criteria, areas, cost], index) => mission(paw, index + 1, title, { status: stage, age: 60, priority: "high", track: "autopilot", cost, summary, criteria, areas, files: ["src/lib/bookings.ts", "src/lib/bookings.test.ts", "src/app/book/page.tsx"], working: atWork(index + 1), shots: PAW_SCREENS }));
}

// Older deliveries, so the week and the costs have a past.
const PAST = [
  [clock, 58, ["Roles for managers", "Print the schedule", "Two factor sign-in", "Faster first load", "Shift notes"]],
  [gym, 25, ["Sign in with Apple", "Metric and US units", "In-app purchases", "Fix the timer in the background"]],
  [bill, 41, ["Recurring invoices", "Sales tax by country", "Import customers from CSV", "Fix rounding on discounts"]],
  [desk, 14, ["Shared inbox", "Saved replies", "Email to ticket"]],
];
PAST.forEach(([project, first, titles], row) => titles.forEach((title, index) => mission(project, first - index, title, { status: "released", age: 5600 + row * 900 + index * 3400, type: title.startsWith("Fix") ? "bug" : "feature", cost: 1.8 + ((index * 7 + row * 5) % 6) * 0.45, summary: `${title}.`, criteria: ["Visible in the app."], areas: ["Core"], files: ["src/index.ts"] })));

// ----- what the owner taught the agents, and what it changed --------------------------------------

const article = (kind, title, minutes, roles, content) => ({ id: id("article"), kind, title, content, roles, updatedAt: ago(minutes) });
const library = [
  article("skill", "Build for the phone first", 9000, ["product_design", "developer", "qa"], "When a mission changes a screen:\n1. Lay it out at 375 px wide first.\n2. Check that nothing scrolls sideways.\n3. Keep every button at least 44 px high.\n4. Only then widen it for a desktop."),
  article("skill", "Check who owns the record", 9000, ["developer", "code_review"], "Before any read or write by id:\n1. Load the record with the account of the person signed in.\n2. Answer 404 when it belongs to someone else.\n3. Add a test with a second account."),
  article("skill", "Write criteria anyone can test", 12000, ["product_owner"], "Each acceptance criterion names one action and what is seen after it. No “works well”, no “fast”: give the value."),
  article("knowledge", "Who our customers are", 14000, ["product_owner", "product_design", "developer"], "Small businesses, one to ten people. They work standing up, on a phone, between two customers. Nobody reads a manual."),
  article("knowledge", "Our stack and its limits", 14000, ["developer", "code_review"], "Next.js, Postgres and Stripe. No new service without asking: each one is a bill and an account to manage."),
  article("skill", "Say what an error means", 5000, ["product_owner"], "An error message says what happened, and what to do next, in one sentence each."),
];

// The ten missions merged since the first two skills, against the ten before: fewer came back.
const merged = missions.filter((entry) => entry.pullRequest?.state === "merged").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const [before, since] = [merged.slice(-20, -10), merged.slice(-10)];
for (const entry of [...[0, 2, 5, 6, 9].map((index) => before[index]), ...[3, 7].map((index) => since[index])]) {
  const at = entry.history.findIndex((change) => change.to === "testing");
  const later = (minutes) => new Date(Date.parse(entry.history[at].at) + minutes * MINUTE).toISOString();
  entry.history.splice(at + 1, 0, { from: "testing", to: "in_progress", at: later(1), reason: "QA found a criterion that does not hold", event: "qa_failed" }, { from: "in_progress", to: "testing", at: later(4), reason: "Corrections pushed" });
  entry.corrections = 1;
}
const taught = library.filter((entry) => entry.roles.includes("developer"));
for (const entry of runs) if (entry.role === "developer" && (since.some((mission) => mission.id === entry.missionId) || !merged.some((mission) => mission.id === entry.missionId))) entry.articles = taught.map(({ id: articleId, updatedAt }) => ({ id: articleId, version: updatedAt }));
const seenOn = (project, number) => ({ projectSlug: project.slug, projectName: project.name, missionNumber: number, missionTitle: missions.find((entry) => entry.projectId === project.id && entry.number === number).title });
const learning = {
  suggestions: [{
    id: "skill-empty", title: "Design the empty list too", reason: "Three missions came back for the same reason: a new account opened the screen and saw nothing, not even what to do first.",
    content: "When a screen shows a list:\n1. Show what to do first when it is empty.\n2. Give the button that adds the first item.\n3. Test it with a new account.",
    evidence: [seenOn(bill, 46), seenOn(gym, 29), seenOn(desk, 16)], createdAt: ago(20),
  }],
  dismissed: [], reviewedAt: ago(20),
};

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
  release(bill, "2.5.0", "planned", billShipped.map((entry) => entry.id)),
  release(bill, "2.4.0", "released", released(bill), { releasedAt: ago(4300), approvedBy: OWNER, notes: "Recurring invoices, sales tax by country and customer import." }),
  release(gym, "1.9.0", "planned", []),
  release(gym, "1.8.2", "released", released(gym), { releasedAt: ago(400), approvedBy: OWNER, notes: "A shorter onboarding, deep links and captions on videos." }),
  release(desk, "0.10.0", "planned", []),
  release(desk, "0.9.0", "released", released(desk), { releasedAt: ago(900), approvedBy: OWNER, notes: "Webhooks and a faster search." }),
  release(clock, "3.2.0", "planned", []),
  release(clock, "3.1.0", "released", released(clock), { releasedAt: ago(600), approvedBy: OWNER, notes: "An audit log and a calendar feed for each employee." }),
];
if (paw) releases.push(release(paw, "1.0.0", process.env.DEMO_STAGE === "released" ? "released" : process.env.DEMO_STAGE === "ready_for_release" ? "ready" : "planned", missions.filter((entry) => entry.projectId === paw.id && FLOW.indexOf(entry.status) >= FLOW.indexOf("ready_for_release")).map((entry) => entry.id), process.env.DEMO_STAGE === "released" ? { releasedAt: ago(1), approvedBy: OWNER, notes: "Online booking, text reminders and payments." } : { notes: "Online booking, text reminders and payments." }));
for (const entry of missions) {
  const holder = releases.find((candidate) => candidate.missionIds.includes(entry.id));
  if (holder) entry.releaseId = holder.id;
}
billShipped.forEach((entry) => say(bill.id, entry, "release_manager", 300, "added to v2.5.0", "info"));

const conversation = (author, minutes, content) => ({ id: id("message"), author, content, at: ago(minutes) });
const explorations = [
  {
    id: `${bill.id}-e12`, projectId: bill.id, number: 12, title: "Which plans should Billquilt sell?", status: "open", createdBy: OWNER, createdAt: ago(75), updatedAt: ago(9), revision: 6,
    messages: [
      conversation("human", 75, "Stripe is coming. Which plans should we sell, and what goes in each?"),
      conversation("explorer", 73, "Two plans are enough to start. From the code, three limits are cheap to add because the data is already there:\n\n1. **Seats**: Mission #46 already counts the members of a workspace.\n2. **Invoices per month**: one check when an invoice is created.\n3. **API access**: Mission #50, the one that costs you servers.\n\nI would sell seats and the API, and keep invoices unlimited. Nobody likes to be blocked while billing a customer."),
      conversation("human", 12, "Good. Seats and the API in the Team plan, invoices stay unlimited."),
      conversation("explorer", 9, "Then one mission is enough: a **Team** plan with two rights, checked in one place. The draft is ready on the right. Existing accounts keep every member they already have."),
    ],
    draft: {
      title: "Team plan: more seats and the API", request: "Add a Team plan that allows more than 3 members and opens the API. Invoices stay unlimited on every plan.",
      acceptanceCriteria: ["On the Solo plan, inviting a 4th member shows the plans page.", "API keys can be created on the Team plan only.", "An account with more than 3 members today keeps all of them."],
      impactedAreas: ["Plans", "Members", "API"], outOfScope: ["Custom contracts", "Discount codes"], recommendedMode: "autopilot", modeRationale: "The scope is clear and every rule can be tested.", at: ago(9),
    },
  },
  { id: `${gym.id}-e7`, projectId: gym.id, number: 7, title: "Tablet layout or web app first?", status: "open", createdBy: OWNER, createdAt: ago(400), updatedAt: ago(220), revision: 2, messages: [conversation("human", 400, "Tablet layout or web app first?"), conversation("explorer", 220, "Tablet first: the screens already adapt, and a third of coaches use one.")] },
];

// Pawbook's beginning, and what its agents found in its code since.
const ideaSessions = [];
const backlogItems = [];
if (paw) {
  const section = (value) => ({ ...(Array.isArray(value) ? { items: value } : { text: value }), updatedAt: ago(80) });
  ideaSessions.push({
    id: "idea-pawbook", ownerId: OWNER, title: "A booking app for dog groomers", status: "active", createdAt: ago(90), updatedAt: ago(80),
    messages: [
      { id: "idea-1", author: "human", content: "I have a new idea. A booking app for dog groomers.", createdAt: ago(90) },
      { id: "idea-2", author: "ren", content: "Love it. Booking first, then reminders and payments.", createdAt: ago(89) },
    ],
    brief: {
      proposals: [],
      sections: {
        vision: section("Every dog groomer runs their salon from a phone."), problem: section("Bookings come by phone and by message, and one in five is forgotten."),
        target: section("Independent groomers, one to three people."), valueProposition: section("Open to bookings day and night, with no missed appointment."),
        businessModel: section("$29 a month for each salon."), mvpScope: section(["Online booking", "Text reminders", "Payments with Stripe"]),
        outOfScope: section(["Selling products"]), selectedScreens: section(["Booking page", "Groomer's day"]), longTermPlan: section(["Several salons", "Loyalty card", "Mobile app"]),
      },
    },
  });
  const plan = missions.filter((entry) => entry.projectId === paw.id).map((entry) => ({ title: entry.title, request: entry.request.slice(entry.title.length + 2), acceptanceCriteria: entry.spec?.acceptanceCriteria ?? ["Visible in the app."], dependsOn: [] }));
  explorations.push({
    id: `${paw.id}-e1`, projectId: paw.id, number: 1, title: "Pawbook's first version", status: "open", createdBy: OWNER, createdAt: ago(75), updatedAt: ago(70), revision: 2,
    messages: [conversation("human", 75, "Plan the first version."), conversation("explorer", 70, "Three missions are enough, and none waits for another: they can be built in parallel.")],
    plan: { summary: "A booking app for dog groomers: book online, get a reminder, pay a deposit.", items: plan, at: ago(70) },
  });
  [
    ["Limit booking attempts per visitor", "Anyone can hold every free slot with a script.", "P1", 1.2, 420, "ciso", "Booking API", "OWASP API4:2023"],
    ["Load the calendar 3 times faster", "The page reads every booking of the year to show one week.", "P2", 0.9, 120],
    ["Suggest the next appointment", "Dogs come back every six weeks: offer the slot before they leave.", "P2", 1.8, 260],
    ["Delete old phone numbers", "Numbers stay after a customer leaves the salon.", "P2", 0.8, 40, "dpo", "Customers", "GDPR art. 5"],
    ["Remove the calendar's duplicated code", "Two files compute free slots, and they already disagree on Sundays.", "P3", 0.7, 30],
  ].forEach(([title, summary, priority, cost, value, role, area, reference], index) => backlogItems.push({
    id: `${paw.id}-b${index + 1}`, projectId: paw.id, title, summary, size: "small", files: ["src/lib/bookings.ts"], estimatedCostUsd: cost, defaultEstimate: false, monthlyValueUsd: value,
    valueRationale: summary, priority, roi: Math.round(value / cost), status: "active", createdAt: ago(3), updatedAt: ago(3),
    ...(role ? { audit: { role, auditId: `audit-${role}`, priority, severity: priority === "P1" ? "high" : "medium", confidence: "high", area, reference, recommendation: summary, acceptanceCriteria: ["The rule is covered by a test."] } } : {}),
  }));
}

// The run GitHub answers with (github.mjs) is everyone's: one dispatch id is enough.
const building = [billing, ...missions.filter((entry) => entry.projectId === paw?.id && entry.status === "in_progress")];
const runnerProgress = building.map((entry) => ({
  missionId: entry.id, dispatchId: "demo-dispatch", startedAt: ago(11), updatedAt: ago(0), lines: 412, model: "claude-opus-5-5",
  plan: [
    { id: "1", text: "Read the accounts and their tests", status: "completed" },
    { id: "2", text: "Create the plans and Stripe Checkout", status: "completed" },
    { id: "3", text: "Handle Stripe's webhooks", active: "Handling Stripe's webhooks", status: "in_progress" },
    { id: "4", text: "Show the trial and the plan on the billing page", status: "pending" },
    { id: "5", text: "Run the whole test suite", status: "pending" },
  ],
  recent: [
    { id: "a", at: ago(4), kind: "read", text: "src/lib/accounts.ts", running: false },
    { id: "b", at: ago(3), kind: "edit", text: "src/lib/billing/checkout.ts", running: false },
    { id: "c", at: ago(2), kind: "command", text: "npm test -- checkout", running: false },
    { id: "d", at: ago(1), kind: "edit", text: "src/app/api/stripe/webhook/route.ts", running: false },
    { id: "e", at: ago(0), kind: "command", text: "npm test -- webhook", running: true },
  ],
  note: { text: "Checkout done and tested. Now turning the plan on when Stripe confirms the payment.", at: ago(1) },
  counts: { tools: 58, commands: 14, failedCommands: 1, files: ["src/lib/billing/checkout.ts", "src/lib/billing/checkout.test.ts", "src/app/api/stripe/webhook/route.ts"] }, creating: {},
}));
for (const entry of building) entry.dispatch = { ...entry.dispatch, runner: { repository: "acme/kairen", workflow: "kairen-developer.yml", ref: "main", dispatchId: "demo-dispatch", branch: entry.branch, progressTokenHash: "demo" } };

// A busy day for the film: short branches that overlap, most of them merged.
if (process.env.DEMO_BUSY) {
  [bill, desk, gym, clock, ...(paw ? [paw] : [])].forEach((project, row) => {
    for (let index = 0; index < 13; index += 1) {
      const wobble = (index * 7 + row * 5) % 11;
      const from = 600 - index * 43 - wobble * 3 - row * 6;
      const to = Math.max(9 + row * 4, from - 55 - ((index * 13 + row * 29) % 90));
      const branch = `${index % 6 === 4 ? "alex/quick-fix" : `kairen/mission-${300 + index}`}-${row}${index}`;
      const event = (kind, minutes, extra = {}) => branchEvents.push({ id: id("branch"), projectId: project.id, branch, kind, at: ago(minutes), actor: "claude", ...extra });
      event("created", from);
      for (let commit = 1; commit <= 3; commit += 1) event("commit", Math.round(from - ((from - to) * commit) / 4), { sha: `${row}${index}b${commit}d41`, message: "Work in progress" });
      event("merged", to);
      event("lines", to, { lines: { additions: 60 + ((index * 97 + row * 41) % 900), deletions: 10 + ((index * 53 + row * 17) % 260) } });
    }
  });
}

const projects = [bill, gym, desk, clock, ...(paw ? [paw] : [])];
const bySlug = (list) => Object.fromEntries(projects.map((project) => [project.id, Math.max(0, ...list.filter((entry) => entry.projectId === project.id).map((entry) => entry.number))]));
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({
  ownerTeams: [{ ownerId: OWNER, team: Object.keys(AGENT).map(seat), library, learning, updatedAt: ago(5000), revision: 1 }],
  expandedProjects: [{ ownerId: OWNER, projectId: (paw ?? bill).id }],
  projects,
  missionSeq: bySlug(missions), missions, runs, decisions, releases, runnerProgress, branchEvents,
  activities: activities.sort((a, b) => a.at.localeCompare(b.at)),
  explorationSeq: bySlug(explorations), explorations, ideaSessions, backlogItems, backlogJobs: [],
}, null, 1));
console.log(`${missions.length} missions in ${PROJECTS.length} invented projects: ${file}`);
