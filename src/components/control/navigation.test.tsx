import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { MAIN_NAV } from "./nav-items";
import { APP_SHELL_CLASS, APP_SIDEBAR_CLASS, isTabActive,MobileHeader, MobileHomeLink, MobileNav, PROJECT_TABS, ProjectTabs, SidebarNav, SidebarScrollArea, TabCountsProvider, toggleExpanded } from "./navigation";
import { NotificationCenter } from "./notification-center";
import { AccountMenu } from "./topbar";

/**
 * Mission #8: the Agents tab duplicated what Settings already configures, so
 * it's gone from the project's tab strip — Settings is the only place left
 * for agent/model configuration.
 */

function render(pathname: string, element: ReactElement): string {
  return renderToStaticMarkup(<PathnameContext.Provider value={pathname}>{element}</PathnameContext.Provider>);
}

test("the main navigation lists Workflows instead of Missions, in the agreed order", () => {
  assert.deepEqual(
    MAIN_NAV.map((entry) => entry.label),
    ["Focus with Veqi", "Dashboard", "Agents", "Projects", "Workflows", "Idea Lab", "Customers"],
  );
  const hrefs: string[] = MAIN_NAV.map((entry) => entry.href);
  assert.ok(hrefs.includes("/workflows"));
  assert.ok(!hrefs.includes("/missions"));
});

const HIDDEN = [
  { href: "/explorations", label: "Explorations" },
  { href: "/ideas", label: "Ideas" },
  { href: "/pull-requests", label: "Pull requests" },
];
const KEPT = [
  { href: "/veqi", label: "Focus with Veqi" },
  { href: "/", label: "Dashboard" },
  { href: "/agents", label: "Agents" },
  { href: "/projects", label: "Projects" },
  { href: "/workflows", label: "Workflows" },
  { href: "/idea-lab", label: "Idea Lab" },
  { href: "/customers", label: "Customers" },
];
/** Gathered on /agency, opened from the account menu (Mission #303); the pages stay reachable by URL. */
const MOVED_TO_AGENCY = [
  { href: "/agency", label: "Agency" },
  { href: "/activity", label: "Activity" },
  { href: "/costs", label: "Costs" },
];

/** The main links (outside the projects list) of the rendered Main nav, in order. */
function mainHrefs(html: string): string[] {
  const kept = new Set(KEPT.map((entry) => entry.href));
  const nav = html.match(/<nav aria-label="Main".*?<\/nav>/)?.[0] ?? "";
  // The Veqi entry opens Focus over the current page (`<page>?veqi=new`): read as /veqi.
  return [...nav.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => (match[1].includes("?veqi=") ? "/veqi" : match[1])).filter((href) => kept.has(href));
}

test("the sidebar and the mobile header no longer link to Explorations, Ideas or Pull requests, and keep the other entries in order (Mission #274)", () => {
  for (const [name, html] of [
    ["sidebar", render("/", <SidebarNav projects={PROJECTS} />)],
    ["mobile header", mobileHeader("/")],
  ] as const) {
    for (const { href, label } of HIDDEN) {
      assert.ok(!html.includes(`href="${href}"`), `${name}: no link to ${href}`);
      assert.ok(!html.includes(`>${label}<`), `${name}: no ${label} label`);
    }
    for (const { label } of KEPT) assert.ok(html.includes(`>${label}<`), `${name}: ${label} is rendered`);
    assert.deepEqual(mainHrefs(html), KEPT.map((entry) => entry.href), `${name}: order unchanged`);
  }
});

test("each remaining main entry is the only current link on its own screen, in the sidebar and the mobile header (Mission #274)", () => {
  // Veqi is a layer over the page, never the current screen.
  for (const { href } of KEPT.filter((entry) => entry.href !== "/projects" && entry.href !== "/veqi")) {
    for (const html of [render(href, <SidebarNav projects={PROJECTS} />), render(href, <MobileNav projects={PROJECTS} />)]) {
      const active = activeLinks(html);
      assert.equal(active.length, 1, href);
      assert.match(active[0], new RegExp(`href="${href}"`));
    }
  }
});

test("'Focus with Veqi' opens Veqi Focus over the current page, in the sidebar and the mobile header, and no separate 'Veqi' link remains (Mission #465)", () => {
  for (const html of [render("/projects", <SidebarNav projects={PROJECTS} />), render("/projects", <MobileNav projects={PROJECTS} />)]) {
    assert.ok(html.includes('href="/projects?veqi=new"'));
    assert.ok(!html.includes('href="/veqi"'));
    assert.ok(!html.includes(">New idea with Veqi<"));
    assert.equal((html.match(/>Focus with Veqi</g) ?? []).length, 1);
    assert.ok(!html.includes(">Veqi<"), "no plain Veqi entry");
  }
});

test("the sidebar header no longer shows the 'AI Engineering Control Center' subtitle (Mission #465)", () => {
  const layout = readFileSync(path.join(process.cwd(), "src/app/(app)/layout.tsx"), "utf8");
  const sidebar = layout.slice(layout.indexOf("<aside"), layout.indexOf("</aside>"));
  assert.ok(!sidebar.includes("AI Engineering"));
});

test("on the hidden screens no main entry is marked current (Mission #274)", () => {
  for (const { href } of HIDDEN) {
    for (const html of [render(href, <SidebarNav projects={PROJECTS} />), render(href, <MobileNav projects={PROJECTS} />)]) {
      assert.equal(activeLinks(html).length, 0, href);
    }
  }
});

test("the sidebar and the mobile nav no longer list Agency, Costs or Activity, and mark no main entry current on their screens (Mission #303)", () => {
  for (const { href, label } of MOVED_TO_AGENCY) {
    for (const [name, html] of [
      ["sidebar", render(href, <SidebarNav projects={PROJECTS} />)],
      ["mobile nav", render(href, <MobileNav projects={PROJECTS} />)],
    ] as const) {
      const nav = html.match(/<nav aria-label="Main".*?<\/nav>/)?.[0] ?? html;
      assert.ok(!nav.includes(`href="${href}"`), `${name}: no link to ${href}`);
      assert.ok(!nav.includes(`>${label}<`), `${name}: no ${label} label`);
      assert.equal(activeLinks(html).length, 0, `${name}: nothing current on ${href}`);
    }
  }
});

test("the mobile header's account menu carries the Agency link, between Settings and Sign out (Mission #303)", () => {
  const html = mobileHeader("/");
  const agency = html.indexOf('href="/agency"');
  assert.ok(agency > html.indexOf(">Settings</button>"), "after Settings");
  assert.ok(agency < html.indexOf(">Sign out</button>"), "before Sign out");
});

test("the sidebar's Projects link carries no Kairen logo, keeps its folder icon and stays current on /projects (Mission #306)", () => {
  const html = render("/projects", <SidebarNav projects={PROJECTS} />);
  const link = html.match(/<a [^>]*href="\/projects"[^>]*>.*?<\/a>/)?.[0] ?? "";
  assert.match(link, /aria-current="page"/);
  assert.match(link, /class="[^"]*bg-accent-soft[^"]*"/);
  assert.ok(!link.includes("<img"), "no logo image beside Projects");
  assert.equal(link.match(/<svg/g)?.length, 1, "only its nav icon");
  assert.match(link, /<\/svg>Projects<\/a>$/);
});

test("the sidebar marks Workflows active on /workflows, and lists no Missions entry", () => {
  const html = render("/workflows", <SidebarNav projects={PROJECTS} />);
  const active = activeLinks(html);
  assert.equal(active.length, 1);
  assert.match(active[0], /href="\/workflows"/);
  assert.ok(!html.includes('href="/missions"'));
});

test("the sidebar scroll container scrolls vertically without drawing a scrollbar over the counters", () => {
  const html = render("/projects/demo", <SidebarScrollArea><SidebarNav projects={PROJECTS} /></SidebarScrollArea>);
  const container = html.match(/^<div class="([^"]*)">/);
  assert.ok(container, "the scroll container wraps the sidebar nav");
  const classes = container[1].split(" ");
  assert.ok(classes.includes("scrollbar-none"), "the scrollbar is hidden");
  assert.ok(classes.includes("overflow-y-auto"), "the container still scrolls");
  assert.match(html, /<nav aria-label="Main"/);
});

test("the Agents tab is gone from the project tab list", () => {
  assert.ok(!PROJECT_TABS.some((tab) => tab.segment === "agents"), "no tab should route to the removed agents segment");
  assert.ok(!PROJECT_TABS.some((tab) => tab.label === "Agents"), "no tab should be labeled Agents");
});

const PROJECTS = [
  { slug: "demo", name: "Demo", health: "attention" as const, attention: 2 },
  { slug: "other", name: "Other", health: "idle" as const, attention: 0 },
];

/** The `<a …>` tags of the mobile nav that carry aria-current="page". */
function activeLinks(html: string): string[] {
  return (html.match(/<a [^>]*>/g) ?? []).filter((tag) => tag.includes('aria-current="page"'));
}

test("MobileNav marks the main screen exactly, and only it", () => {
  const html = render("/workflows", <MobileNav projects={PROJECTS} />);
  const active = activeLinks(html);
  assert.equal(active.length, 1);
  assert.match(active[0], /href="\/workflows"/);
  assert.match(active[0], /bg-accent-soft/);
  assert.match(active[0], /text-accent-strong/);
  assert.match(active[0], /font-medium/);
  assert.equal((html.match(/bg-accent-soft/g) ?? []).length, 1);
});

test("MobileNav marks a project on its /projects/<slug> prefix, and only it", () => {
  const html = render("/projects/demo/missions", <MobileNav projects={PROJECTS} />);
  const active = activeLinks(html);
  assert.equal(active.length, 1);
  assert.match(active[0], /href="\/projects\/demo"/);
  assert.match(active[0], /bg-accent-soft/);
  assert.match(active[0], /text-accent-strong/);
  assert.equal((html.match(/bg-accent-soft/g) ?? []).length, 1);
});

test("MobileNav keeps main screens, projects with counters, then +, at 44 px on coarse pointers", () => {
  const html = render("/", <MobileNav projects={PROJECTS} />);
  assert.ok(html.indexOf(">Workflows<") < html.indexOf(">Demo<"));
  assert.ok(html.indexOf(">Demo<") < html.indexOf('aria-label="New project"'));
  assert.ok(html.includes(">2</span>"), "attention counter");
  assert.equal((html.match(/pointer-coarse:min-h-11/g) ?? []).length, (html.match(/<a /g) ?? []).length);
});

test("the mobile header logo link is 44 px tall on coarse pointers, content centred", () => {
  const html = render("/", <MobileHomeLink>logo</MobileHomeLink>);
  const tag = html.match(/<a [^>]*>/)?.[0] ?? "";
  assert.match(tag, /pointer-coarse:min-h-11/);
  assert.match(tag, /\bflex\b/);
  assert.match(tag, /items-center/);
});

test("the compact account menu shows the initial, the e-mail and a Sign out button", () => {
  const html = renderToStaticMarkup(<AccountMenu compact initial="K" handle="kairen@example.com" signOutAction={async () => {}} />);
  assert.match(html, /bg-accent[^>]*>K</);
  assert.ok(html.includes("bg-surface-elevated"));
  assert.ok(html.includes("kairen@example.com"));
  assert.ok(html.includes(">Sign out</button>"));
  assert.ok(html.includes("pointer-coarse:min-h-11"));
});

/** The mobile header as `src/app/(app)/layout.tsx` assembles it. */
function mobileHeader(pathname: string): string {
  return render(
    pathname,
    <MobileHeader
      home={<MobileHomeLink>logo</MobileHomeLink>}
      nav={<MobileNav projects={PROJECTS} />}
      controls={
        <>
          <NotificationCenter notifications={[]} unread={0} markReadAction={async () => {}} markAllReadAction={async () => {}} />
          <AccountMenu compact initial="K" handle="kairen@example.com" signOutAction={async () => {}} />
        </>
      }
    />,
  );
}

function classesOf(tag: string): string[] {
  return (tag.match(/class="([^"]*)"/)?.[1] ?? "").split(" ");
}

test("the mobile header is 48 px, hidden from lg, and only its nav gives up width: logo and controls never shrink into each other (Mission #241)", () => {
  const html = mobileHeader("/");
  const header = classesOf(html.match(/^<header [^>]*>/)?.[0] ?? "");
  for (const cls of ["sticky", "top-0", "z-30", "flex", "h-12", "w-full", "min-w-0", "items-center", "px-4", "lg:hidden"]) assert.ok(header.includes(cls), cls);
  const nav = classesOf(html.match(/<nav aria-label="Main"[^>]*>/)?.[0] ?? "");
  for (const cls of ["min-w-0", "flex-1", "overflow-x-auto"]) assert.ok(nav.includes(cls), cls);
  const home = classesOf(html.match(/<a [^>]*aria-label="Kairen dashboard"[^>]*>/)?.[0] ?? "");
  assert.ok(home.includes("shrink-0"), "the logo keeps its width");
  const controls = html.slice(html.indexOf("</nav>") + "</nav>".length);
  assert.ok(classesOf(controls.match(/^<div [^>]*>/)?.[0] ?? "").includes("shrink-0"), "the bell and the account menu keep their width");
  assert.ok(controls.indexOf('aria-label="Notifications') < controls.indexOf('aria-label="Account menu"'), "bell, then account menu, at the right edge");
});

test("inside the mobile header the current page is marked with aria-current=\"page\" and the accent-soft style, and the account menu keeps the e-mail and Sign out (Mission #241)", () => {
  const html = mobileHeader("/projects/demo/missions");
  const active = activeLinks(html);
  assert.equal(active.length, 1);
  assert.match(active[0], /href="\/projects\/demo"/);
  assert.match(active[0], /bg-accent-soft/);
  assert.match(active[0], /text-accent-strong/);
  assert.ok(html.includes("kairen@example.com"));
  assert.ok(html.includes(">Sign out</button>"));
});

const TAB_LABELS =["Overview", "Missions", "Explore", "Backlog", "Merge queue", "Releases", "Flags", "Customers", "Coach", "Knowledge & settings"];

test("no Assistant tab in the project header or the sidebar sub-list: Veqi is reached through the dock", () => {
  assert.ok(!PROJECT_TABS.some((tab) => tab.segment === "assistant" || tab.label === "Assistant"));
  const header = render("/projects/demo", <ProjectTabs slug="demo" counts={{}} />);
  assert.ok(!header.includes(">Assistant<"));
  assert.ok(!header.includes('href="/projects/demo/assistant"'));
  const sidebar = render("/projects/demo", <SidebarNav projects={PROJECTS} />);
  assert.ok(!subListLabels(sidebar, "Demo").includes("Assistant"));
  assert.ok(!sidebar.includes('href="/projects/demo/assistant"'));
});

/** Every tag of `html` that carries aria-current="page", whatever the element. */
function currentTags(html: string): string[] {
  return (html.match(/<[a-z]+ [^>]*>/g) ?? []).filter((tag) => tag.includes('aria-current="page"'));
}

/** The labels of the sidebar sub-list of a project, in order. */
function subListLabels(html: string, name: string): string[] {
  const list = html.match(new RegExp(`<ul id="[^"]*" aria-label="${name}"[^>]*>(.*?)</ul>`))?.[1] ?? "";
  return [...list.matchAll(/<a [^>]*><span[^>]*>([^<]*)<\/span>/g)].map((match) => match[1].replace("&amp;", "&"));
}

/** The counter shown beside a sidebar tab, or undefined without one. */
function sidebarCount(html: string, href: string): string | undefined {
  const entry = html.match(new RegExp(`<a [^>]*href="${href}"[^>]*><span[^>]*>(.*?)</a>`))?.[0] ?? "";
  return entry.match(/<span[^>]*>[^<]*<\/span><span[^>]*>(\d+)<\/span>/)?.[1];
}

test("PROJECT_TABS lists the nine project screens in order, and the header renders them all", () => {
  assert.deepEqual(
    PROJECT_TABS.map((tab) => tab.label),
    TAB_LABELS,
  );
  const html = render("/projects/demo", <ProjectTabs slug="demo" counts={{}} />);
  const labels = [...html.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((match) => match[1].replace("&amp;", "&"));
  assert.deepEqual(labels, TAB_LABELS);
});

test("isTabActive matches Overview exactly and the other tabs by prefix", () => {
  assert.equal(isTabActive("/projects/demo", "demo", ""), true);
  assert.equal(isTabActive("/projects/demo/missions", "demo", ""), false);
  assert.equal(isTabActive("/projects/demo/missions", "demo", "missions"), true);
  assert.equal(isTabActive("/projects/demo/missions/42", "demo", "missions"), true);
  assert.equal(isTabActive("/projects/demo/missionsx", "demo", "missions"), false);
  assert.equal(isTabActive("/projects/other/missions", "demo", "missions"), false);
});

test("the sidebar expands the active project, and marks only its matching tab as the current page", () => {
  const html = render("/projects/demo/missions/42", <SidebarNav projects={PROJECTS} />);
  assert.deepEqual(subListLabels(html, "Demo"), TAB_LABELS);
  assert.deepEqual(subListLabels(html, "Other"), [], "another project stays collapsed");
  const current = currentTags(html);
  assert.equal(current.length, 1);
  assert.match(current[0], /href="\/projects\/demo\/missions"/);
  assert.match(current[0], /bg-accent-soft/);
  assert.match(current[0], /text-accent-strong/);
  const row = html.match(/<a [^>]*href="\/projects\/demo"[^>]*>/)?.[0] ?? "";
  assert.ok(row, "the project row is rendered");
  assert.ok(!row.includes("aria-current"));
  assert.match(row, /font-medium/);
  assert.match(row, /text-foreground/);
  assert.ok(!row.includes("bg-accent-soft"));
});

test("on a project's own page, Overview alone is current", () => {
  const html = render("/projects/demo", <SidebarNav projects={PROJECTS} />);
  const current = currentTags(html);
  assert.equal(current.length, 1);
  assert.match(current[0], /href="\/projects\/demo"/);
  assert.match(current[0], /rounded-md/, "the current link is the Overview entry, not the project row");
});

test("the sub-list is an indented, bordered list of small entries", () => {
  const html = render("/projects/demo/coach", <SidebarNav projects={PROJECTS} />);
  const list = html.match(/<ul id="[^"]*" aria-label="Demo"[^>]*>/)?.[0] ?? "";
  assert.match(list, /border-l border-surface-border/);
  const entry = html.match(/<a [^>]*href="\/projects\/demo\/missions"[^>]*>/)?.[0] ?? "";
  for (const token of ["py-1", "rounded-md", "text-[13px]", "text-muted-foreground", "hover:bg-surface-alt"]) assert.ok(entry.includes(token), token);
  assert.ok(html.includes('<span class="flex min-w-0 flex-1 items-center gap-1.5"><span class="truncate">Demo<'), "long project names still truncate");
});

test("each project row has a chevron button next to its link, reflecting its expansion", () => {
  const html = render("/projects/demo", <SidebarNav projects={PROJECTS} />);
  const buttons = html.match(/<button [^>]*>/g) ?? [];
  assert.equal(buttons.length, PROJECTS.length);
  const [demo = "", other = ""] = buttons;
  assert.match(demo, /type="button"/);
  assert.match(demo, /aria-expanded="true"/);
  assert.match(demo, /aria-label="Hide Demo tabs"/);
  assert.match(other, /aria-expanded="false"/);
  assert.match(other, /aria-label="Show Other tabs"/);
  assert.ok(!/<a [^>]*>(?:(?!<\/a>).)*<button/.test(html), "the button is not inside a link");
});

test("pages outside a project expand no project", () => {
  for (const pathname of ["/", "/workflows", "/projects", "/projects/new"]) {
    const html = render(pathname, <SidebarNav projects={PROJECTS} />);
    assert.ok(!html.includes('aria-expanded="true"'), pathname);
    assert.ok(!html.includes(">Overview<"), pathname);
  }
});

test("the active project's Missions, Explore and Merge queue tabs show the header's counters, in its pill", () => {
  const counts = { missions: 4, explore: 2, "merge-queue": 3, releases: 1 };
  const sidebar = (pathname: string, slug: string) =>
    render(
      pathname,
      <TabCountsProvider>
        <SidebarNav projects={PROJECTS} counts={{ [slug]: counts }} />
      </TabCountsProvider>,
    );
  const html = sidebar("/projects/demo/missions", "demo");
  const header = render("/projects/demo/missions", <ProjectTabs slug="demo" counts={counts} />);
  const pill = '<span class="shrink-0 rounded-full bg-surface-alt px-1.5 text-[11px] font-semibold text-muted-foreground">';
  for (const [segment, label] of [["missions", "Missions"], ["explore", "Explore"], ["merge-queue", "Merge queue"]]) {
    const value = String(counts[segment as keyof typeof counts]);
    assert.equal(sidebarCount(html, `/projects/demo/${segment}`), value, segment);
    assert.ok(html.includes(`${pill}${value}</span>`), `${segment}: the sidebar's pill`);
    assert.match(header, new RegExp(`href="/projects/demo/${segment}"[^>]*>${label}<span class="rounded-full bg-surface-alt px-1.5 text-\\[11px\\] font-semibold text-muted-foreground">${value}</span>`), `${segment}: the header shows the same number in the same pill`);
  }
  assert.equal(sidebarCount(html, "/projects/demo/releases"), undefined, "Releases carries no sidebar counter");
  assert.equal(sidebarCount(html, "/projects/demo/backlog"), undefined, "no counter where the header shows none");
});

test("the sidebar's counters follow the header's zero rule and stay on their own project", () => {
  const zero = render("/projects/demo", <SidebarNav projects={PROJECTS} counts={{ demo: { missions: 0, explore: 0, "merge-queue": 0 } }} />);
  assert.equal(sidebarCount(zero, "/projects/demo/missions"), undefined, "zero shows no pill, as in the header");
  assert.ok(!/>Missions<span/.test(render("/projects/demo", <ProjectTabs slug="demo" counts={{ missions: 0 }} />)), "the header shows none for zero either");

  const other = render("/projects/demo", <SidebarNav projects={PROJECTS} counts={{ other: { missions: 4 } }} />);
  assert.equal(sidebarCount(other, "/projects/demo/missions"), undefined, "counters for another project are not shown on the active one");

  for (const html of [render("/projects/demo", <SidebarNav projects={PROJECTS} />), render("/projects/demo", <SidebarNav projects={PROJECTS} counts={{ demo: {} }} />)]) {
    assert.ok(html.includes(">Missions<"), "the tabs still render");
    assert.equal(sidebarCount(html, "/projects/demo/missions"), undefined, "no counter data, no pill");
  }
});

test("a project expanded while another is open shows its own counters, by the same rules, without being marked current", () => {
  const counts = { demo: { missions: 4, explore: 2, "merge-queue": 3 }, other: { missions: 7, explore: 5, "merge-queue": 0, releases: 1 } };
  const html = render(
    "/projects/demo/missions",
    <TabCountsProvider>
      <SidebarNav projects={PROJECTS} counts={counts} initiallyExpanded={["other"]} />
    </TabCountsProvider>,
  );
  assert.deepEqual(subListLabels(html, "Other"), TAB_LABELS, "the inactive project's tabs keep their order");
  assert.equal(sidebarCount(html, "/projects/other/missions"), "7");
  assert.equal(sidebarCount(html, "/projects/other/explore"), "5");
  assert.equal(sidebarCount(html, "/projects/other/merge-queue"), undefined, "zero shows no pill on an inactive project either");
  assert.equal(sidebarCount(html, "/projects/other/releases"), undefined, "Releases carries no sidebar counter");
  assert.equal(sidebarCount(html, "/projects/other/backlog"), undefined);
  // The saved project is the only one open: the active project's tabs are collapsed.
  assert.equal(sidebarCount(html, "/projects/demo/missions"), undefined);
  assert.equal(currentTags(html).filter((tag) => tag.includes("/projects/")).length, 0, "no tab of the collapsed active project is rendered");

  // Without a project open, an expanded one still shows its counters.
  const home = render("/", <SidebarNav projects={PROJECTS} counts={counts} initiallyExpanded={["other"]} />);
  assert.equal(sidebarCount(home, "/projects/other/missions"), "7");
  assert.equal(currentTags(home).filter((tag) => tag.includes("/projects/")).length, 0);
});

test("toggleExpanded opens a closed project, closing the one that was open, and closes an open one", () => {
  assert.equal(toggleExpanded("demo", "other"), "other");
  assert.equal(toggleExpanded("other", "other"), null);
  assert.equal(toggleExpanded(null, "demo"), "demo");
});

test("the sidebar starts collapsed away from a project, shows one project open at a time, and keeps collapsed rows' name, chevron and status dot", () => {
  const projects = PROJECTS;
  const home = render("/", <SidebarNav projects={projects} />);
  assert.ok(!home.includes('aria-expanded="true"'), "nothing is open on load");
  assert.equal((home.match(/aria-expanded="false"/g) ?? []).length, 2, "every project has a closed chevron");
  assert.ok(home.includes('<span class="truncate">Demo</span>'), "the collapsed project still shows its name");
  assert.ok(!home.includes('<ul id="sidebar-tabs-demo"'), "no tab list is rendered while collapsed");
  assert.ok(/<span class="truncate">Demo<\/span><span class="inline-flex[^>]*><span class="h-2 w-2[^>]*><\/span><span class="sr-only">/.test(home), "a project with an active status keeps its dot while collapsed");
  assert.ok(!/<span class="truncate">Other<\/span><span class="inline-flex/.test(home), "an idle project shows no dot");

  const saved = render("/", <SidebarNav projects={projects} initiallyExpanded={[projects[1].slug]} />);
  assert.equal((saved.match(/aria-expanded="true"/g) ?? []).length, 1, "the saved project is the only one open");
  assert.ok(saved.includes(`aria-label="${projects[1].name}"`));

  const both = render(`/projects/${projects[0].slug}`, <SidebarNav projects={projects} initiallyExpanded={[projects[1].slug]} />);
  assert.equal((both.match(/aria-expanded="true"/g) ?? []).length, 1, "a saved project and the active one are never both open");
});

test("ProjectTabs renders the remaining tabs, without an Agents link", () => {
  const html = render("/projects/demo", <ProjectTabs slug="demo" counts={{}} />);
  assert.ok(!html.includes(">Agents<"), "the rendered tab strip has no Agents entry");
  assert.ok(!html.includes('href="/projects/demo/agents"'), "no link points at the removed agents route");
  assert.ok(html.includes(">Knowledge &amp; settings<"), "Settings is still offered, as the home for agent configuration");
  assert.match(html, /href="\/projects\/demo\/settings"/, "Settings still links to its own route");
  assert.match(html, /href="\/projects\/demo\/missions"/, "other tabs are unaffected");
});

/** Mission #277: the page scrolled past the end of its content, leaving blank space below. */
test("the app shell bounds the page's scroll to its content without breaking the sticky sidebar", () => {
  const shell = APP_SHELL_CLASS.split(" ");
  assert.ok(shell.includes("overflow-y-clip"), "overflowing descendants cannot extend the document");
  assert.ok(!shell.some((name) => /^overflow-(y-|x-)?(hidden|auto|scroll)$/.test(name)), "the shell is not a scroll container, so sticky keeps working");
  assert.ok(shell.includes("min-h-dvh") && !shell.includes("min-h-screen"), "at least one dynamic viewport tall, never 100vh");

  const sidebar = APP_SIDEBAR_CLASS.split(" ");
  assert.ok(sidebar.includes("sticky") && sidebar.includes("top-0"), "the sidebar stays pinned");
  assert.ok(sidebar.includes("h-dvh") && !sidebar.includes("h-screen"), "the sidebar is no taller than the shell's minimum height");
});

test("a project's uploaded favicon shows beside its name in the sidebar, and a project without one keeps the default mark (Mission #284)", () => {
  const favicon = "https://abc123.public.blob.vercel-storage.com/missions/favicon-x1.png";
  const html = render("/", <SidebarNav projects={[{ ...PROJECTS[0], faviconUrl: favicon }, PROJECTS[1]]} />);
  const rows = html.split('href="/projects/').slice(1);
  const demo = rows.find((row) => row.startsWith('demo"'))!;
  const other = rows.find((row) => row.startsWith('other"'))!;
  assert.ok(demo.includes(`<img src="${favicon}"`), "the favicon in the project's row");
  assert.ok(demo.indexOf("<img") < demo.indexOf(">Demo<"), "before the name");
  assert.ok(!other.split("</a>")[0].includes("<img"), "no image without a favicon");
});

test("the sidebar's status dot sits right after the project name, never on the logo, and an idle project shows none (Mission #311)", () => {
  const favicon = "https://abc123.public.blob.vercel-storage.com/missions/favicon-x1.png";
  const projects = [
    { slug: "needs", name: "Needs", health: "attention" as const, attention: 1, faviconUrl: favicon },
    { slug: "blocked", name: "Blocked", health: "blocked" as const, attention: 0 },
    { slug: "working", name: "Working", health: "working" as const, attention: 0, faviconUrl: favicon },
    { slug: "idle", name: "Idle", health: "idle" as const, attention: 0, faviconUrl: favicon },
    { slug: "bare", name: "Bare", health: "idle" as const, attention: 0 },
  ];
  const html = render("/", <SidebarNav projects={projects} />);
  const row = (slug: string) => html.split(`href="/projects/${slug}"`)[1].split("</a>")[0];
  const dots = (markup: string) => markup.match(/rounded-full bg-(warning|danger|accent|muted\/60)"/g) ?? [];

  for (const [slug, name, color] of [["needs", "Needs", "bg-warning"], ["blocked", "Blocked", "bg-danger"], ["working", "Working", "bg-accent"]]) {
    const markup = row(slug);
    const afterName = markup.split(`>${name}</span>`)[1];
    assert.ok(afterName, `${slug}: the name is rendered`);
    assert.match(afterName, new RegExp(`^<span class="inline-flex[^"]*"><span class="h-2 w-2 shrink-0 rounded-full ${color}"`), `${slug}: its ${color} dot follows the name directly`);
    assert.equal(dots(markup).length, 1, `${slug}: one dot, none on the logo`);
    assert.ok(!markup.includes("absolute"), `${slug}: nothing overlays the logo`);
  }

  for (const slug of ["idle", "bare"]) {
    const markup = row(slug);
    assert.equal(dots(markup).length, 0, `${slug}: no dot of any color, gray included`);
    assert.ok(!markup.includes("bg-muted/60"), `${slug}: no gray dot`);
  }
  assert.ok(row("idle").includes(`<img src="${favicon}"`), "the idle project's favicon still shows");
});

test("the desktop sidebar ends with the account menu, the only one on desktop; the mobile header keeps its own", () => {
  const layout = readFileSync(path.join(process.cwd(), "src/app/(app)/layout.tsx"), "utf8");
  const sidebar = layout.slice(layout.indexOf("<aside"), layout.indexOf("</aside>"));
  assert.ok(sidebar.includes("<SidebarNav"), "the sidebar still lists the projects");
  assert.ok(sidebar.indexOf('<AccountMenu placement="above"') > sidebar.indexOf("</SidebarScrollArea>"), "after the scrolling navigation");
  assert.ok(layout.includes("<AccountMenu compact"), "the mobile header keeps its account menu");
  assert.ok(!layout.includes("<TopBar"), "no desktop header");
});

test("the sidebar's Needs you block lists each project with something waiting, most first, and is absent when nothing waits", () => {
  const projects = [
    { slug: "a", name: "Alpha", health: "attention" as const, attention: 1 },
    { slug: "b", name: "Beta", health: "attention" as const, attention: 3 },
    { slug: "c", name: "Gamma", health: "idle" as const, attention: 0 },
  ];
  const html = render("/", <SidebarNav projects={projects} />);
  const block = html.match(/<section aria-label="Needs you".*?<\/section>/)?.[0] ?? "";
  assert.match(block, />4</, "the total waiting");
  assert.deepEqual([...block.matchAll(/href="([^"]*)"/g)].map((match) => match[1]), ["/projects/b#attention", "/projects/a#attention"]);
  assert.ok(!block.includes("Gamma"));
  assert.ok(!render("/", <SidebarNav projects={[projects[2]]} />).includes('aria-label="Needs you"'));
});

test("the sidebar groups its links under Workspace and Studio, below the Veqi field, and gives a project without favicon its initial", () => {
  const html = render("/", <SidebarNav projects={PROJECTS} />);
  const veqi = html.indexOf('href="/?veqi=new"');
  assert.ok(veqi > 0 && veqi < html.indexOf(">Workspace<") && html.indexOf(">Workspace<") < html.indexOf(">Studio<"));
  const other = html.split('href="/projects/other"')[1].split("</a>")[0];
  assert.match(other, /aria-hidden="true">O<\/span>/);
});
