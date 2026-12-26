"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ProjectHealth, TabCounts } from "@/lib/control-plane/views";
import { FilledImage } from "./filled-image";
import { VeqiFocusLink, useVeqiFocusOpen } from "./veqi-focus-link";
import { isTabActive, NAV_GROUPS, navEntries, type NavFeatures, type NavIconName, PROJECT_TABS, projectTabHref } from "./nav-items";
import { BetaBadge, cx, HealthDot } from "./ui";

export interface NavProject {
  slug: string;
  name: string;
  health: ProjectHealth;
  attention: number;
  /** The project's uploaded favicon, shown before its name; absent: an empty slot of the same size. */
  faviconUrl?: string;
}

/** The navigation entry that opens Veqi Focus over the page instead of going to a page. */
const VEQI_FOCUS_ENTRY = "/veqi";

const ICON_PATHS: Record<NavIconName, ReactNode> = {
  dashboard: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </>
  ),
  newIdea: <path d="M2.5 3.5A1.5 1.5 0 0 1 4 2h8a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 12 11H7l-3 2.5V11a1.5 1.5 0 0 1-1.5-1.5zM8 4.5v4M6 6.5h4" />,
  projects: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />,
  workflows: (
    <>
      <rect x="2" y="2.5" width="3.5" height="11" rx="1" />
      <rect x="6.25" y="2.5" width="3.5" height="7" rx="1" />
      <rect x="10.5" y="2.5" width="3.5" height="9" rx="1" />
    </>
  ),
  customers: (
    <>
      <circle cx="6" cy="5.5" r="2.5" />
      <path d="M1.5 13.5a4.5 4.5 0 0 1 9 0M10.5 3.2a2.5 2.5 0 0 1 0 4.6M12.5 9.6a4.5 4.5 0 0 1 2 3.9" />
    </>
  ),
  ideaLab: <path d="M6 1.5h4M6.5 1.5v4.2L2.6 12.6A1.3 1.3 0 0 0 3.7 14.5h8.6a1.3 1.3 0 0 0 1.1-1.9L9.5 5.7V1.5M4.5 10h7" />,
  agents: (
    <>
      <rect x="3" y="5" width="10" height="8" rx="2" />
      <path d="M8 2.5V5M6 9h.01M10 9h.01M1.5 8.5v2M14.5 8.5v2" />
    </>
  ),
};

function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON_PATHS[name]}
    </svg>
  );
}

/** Main screens match exactly. */
function isMainActive(pathname: string, href: string): boolean {
  return pathname === href;
}

/** A project matches its own page and everything under /projects/<slug>. */
export function isProjectActive(pathname: string, slug: string): boolean {
  const href = `/projects/${slug}`;
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The compact navigation row of the mobile header: one horizontally scrolling line. */
/** The logo link at the left of the mobile header; 44 px tall on coarse pointers. */
/**
 * The compact 48 px header that replaces the sidebar and the TopBar below
 * `lg:`. Only `MobileNav` (`min-w-0 flex-1`) gives up width: the logo and the
 * `controls` (bell, account menu) keep theirs, so a long nav scrolls instead
 * of squeezing them into each other or past the viewport's edge.
 */
export function MobileHeader({ home, nav, controls }: { home: ReactNode; nav: ReactNode; controls: ReactNode }) {
  return (
    <header className="sticky top-0 z-30 flex h-12 w-full min-w-0 items-center gap-3 border-b border-surface-border bg-surface px-4 lg:hidden">
      {home}
      {nav}
      <div className="flex shrink-0 items-center gap-1">{controls}</div>
    </header>
  );
}

export function MobileHomeLink({ children }: { children: ReactNode }) {
  return (
    <Link href="/" aria-label="Kairen dashboard" className="flex shrink-0 items-center pointer-coarse:min-h-11">
      {children}
    </Link>
  );
}

/** A mission or an exploration's own page: it already shows that item's state. */
export function isItemDetailPath(pathname: string | null): boolean {
  return /^\/projects\/[^/]+\/(missions|explore)\/[^/]+\/?$/.test(pathname ?? "");
}

/** The project header's "Needs you" pill: on lists and dashboards only, not on a mission or exploration page. */
export function NeedsYouPill() {
  if (isItemDetailPath(usePathname())) return null;
  return <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-warning-soft px-2 py-px text-[11px] font-semibold text-warning-strong">Needs you</span>;
}

export function MobileNav({ projects, features = {} }: { projects: NavProject[]; features?: NavFeatures }) {
  const pathname = usePathname();
  const item = (active: boolean) =>
    cx(
      "flex shrink-0 items-center rounded-md px-2 py-1 text-xs pointer-coarse:min-h-11",
      active ? "bg-accent-soft font-medium text-accent-strong" : "text-muted-foreground hover:bg-surface-alt hover:text-foreground",
    );
  return (
    <nav aria-label="Main" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
      {navEntries(features).map((entry) => {
        const active = isMainActive(pathname, entry.href);
        return (
          entry.href === VEQI_FOCUS_ENTRY ? (
            <VeqiFocusLink key={entry.href} className={cx(item(false), "font-medium")}>
              {entry.label}
            </VeqiFocusLink>
          ) : (
            <Link key={entry.href} href={entry.href} aria-current={active ? "page" : undefined} className={cx(item(active), "font-medium")}>
              {entry.label}
              <BetaBadge show={features.beta?.includes(entry.href)} className="ml-1" />
            </Link>
          )
        );
      })}
      {projects.map((project) => {
        const active = isProjectActive(pathname, project.slug);
        return (
          <Link key={project.slug} href={`/projects/${project.slug}`} aria-current={active ? "page" : undefined} className={item(active)}>
            {project.name}
            {project.attention ? <span className="ml-1 rounded-full bg-warning px-1 text-[10px] font-bold text-navy">{project.attention}</span> : null}
          </Link>
        );
      })}
      <Link href="/projects/new" className={item(false)} aria-label="New project">
        +
      </Link>
    </nav>
  );
}

export type { TabCounts };
/** The open project's tab counters, by segment. */
export interface PublishedTabCounts {
  slug: string;
  counts: TabCounts;
}
const TabCountsContext = createContext<{ published: PublishedTabCounts | null; publish: (value: PublishedTabCounts | null) => void }>({
  published: null,
  publish: () => {},
});

/**
 * Carries the project header's tab counters up to the sidebar, so a refresh
 * of the project's page updates both together; until the header publishes,
 * the sidebar shows the counters its own loader read (`SidebarNav`'s `counts`),
 * as it does for every other project.
 */
export function TabCountsProvider({ children }: { children: ReactNode }) {
  const [published, publish] = useState<PublishedTabCounts | null>(null);
  const value = useMemo(() => ({ published, publish }), [published]);
  return <TabCountsContext.Provider value={value}>{children}</TabCountsContext.Provider>;
}

/** The tabs that carry a counter in the sidebar: the header's pills for Missions, Explore and Merge queue. */
export const SIDEBAR_COUNTED_TABS: readonly string[] = ["missions", "explore", "merge-queue"];

/** The header's pill, shown by the same rule: nothing for zero or a missing value. */
function SidebarTabCount({ count }: { count: number | undefined }) {
  return count ? <span className="shrink-0 rounded-full bg-surface-alt px-1.5 text-[11px] font-semibold text-muted-foreground">{count}</span> : null;
}

/** The chevron: opens a closed project's tabs, closing the one that was open, or closes the open one. At most one project is open. */
export function toggleExpanded(expanded: string | null, slug: string): string | null {
  return expanded === slug ? null : slug;
}

/**
 * The authenticated shell's row (`(app)/layout.tsx`): sidebar, page, dock. At
 * least one dynamic viewport tall (`dvh`, so a phone's collapsing toolbars do
 * not add a scroll below the content), and `overflow-y: clip` so a positioned
 * or transformed descendant cannot stretch the document past the content's
 * end. `clip`, never `hidden`, which would make it a scroll container and
 * break the sticky sidebar and dock.
 */
export const APP_SHELL_CLASS = "app-canvas flex min-h-dvh flex-1 overflow-y-clip";

/** The desktop sidebar: pinned and exactly one dynamic viewport tall; its project list scrolls inside. */
export const APP_SIDEBAR_CLASS =
  "sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-surface-border bg-surface px-3 py-4 theme-ink app-sidebar-glass lg:flex";

/** The sidebar's scroll container: it scrolls without a visible scrollbar, which would cover the tab counters. */
export function SidebarScrollArea({ children }: { children: ReactNode }) {
  return <div className="scrollbar-none mt-7 min-h-0 flex-1 overflow-y-auto">{children}</div>;
}

/**
 * `counts`: every project's tab counters from the sidebar's loader, by slug;
 * shown under each project's tabs, active or not. `initiallyExpanded`: the
 * project the owner left open (saved on their record; the first entry counts),
 * open on the first render; without one the active project opens, and with
 * neither every project starts collapsed. `saveExpanded` persists each change
 * (null: none open).
 */
export function SidebarNav({
  projects,
  counts = {},
  initiallyExpanded = [],
  saveExpanded,
  features = {},
}: {
  projects: NavProject[];
  counts?: Partial<Record<string, TabCounts>>;
  initiallyExpanded?: readonly string[];
  saveExpanded?: (slug: string | null) => Promise<void>;
  features?: NavFeatures;
}) {
  const pathname = usePathname();
  const focusOpen = useVeqiFocusOpen();
  const activeSlug = projects.find((project) => isProjectActive(pathname, project.slug))?.slug;
  // One project open at a time; the saved one wins on load, then the active one, which opens on arrival.
  const [expandedSlug, setExpandedSlug] = useState<string | null>(() => initiallyExpanded[0] ?? activeSlug ?? null);
  const [arrivedAt, setArrivedAt] = useState(activeSlug);
  const open = (slug: string | null) => {
    setExpandedSlug(slug);
    saveExpanded?.(slug).catch(() => undefined);
  };
  if (activeSlug !== arrivedAt) {
    setArrivedAt(activeSlug);
    if (activeSlug && expandedSlug !== activeSlug) {
      setExpandedSlug(activeSlug);
      saveExpanded?.(activeSlug).catch(() => undefined);
    }
  }
  const toggle = (slug: string) => open(toggleExpanded(expandedSlug, slug));
  const { published } = useContext(TabCountsContext);
  // The open project's header's latest counters once it has published them, the loader's before and for every other project.
  const countsOf = (slug: string): TabCounts | undefined => (published && published.slug === slug ? published.counts : counts[slug]);
  const item = (active: boolean) =>
    cx(
      "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors",
      active ? "bg-accent-soft font-medium text-accent-strong" : "text-muted-foreground hover:bg-surface-alt hover:text-foreground",
    );
  return (
    <nav aria-label="Main" className="space-y-5">
      {navEntries(features).filter((entry) => entry.group === "veqi").map((entry) => {
        // Focus opens as a layer over the page the owner is on, so the field is current while it is open.
        return (
          <VeqiFocusLink
            key={entry.href}
            className={cx(
              "flex h-9 items-center gap-2 rounded-lg border px-2.5 text-sm transition-colors pointer-coarse:min-h-11",
              focusOpen ? "border-accent bg-accent-soft font-medium text-accent-strong" : "border-surface-border bg-surface-alt text-muted-foreground hover:border-surface-border-strong hover:text-foreground",
            )}
          >
            <span className="text-accent">
              <NavIcon name={entry.icon} />
            </span>
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
          </VeqiFocusLink>
        );
      })}
      <NeedsYou projects={projects} />
      {NAV_GROUPS.map((group) => (
        <div key={group}>
          <p className="px-2.5 text-[11px] font-semibold uppercase tracking-widest text-muted">{group}</p>
          <ul className="mt-1 space-y-0.5">
            {navEntries(features).filter((entry) => entry.group === group).map((entry) => {
              const active = isMainActive(pathname, entry.href);
              return (
                <li key={entry.href}>
                  {entry.href === VEQI_FOCUS_ENTRY ? (
                    // Veqi opens as a layer over the page the owner is on.
                    <VeqiFocusLink className={item(focusOpen)}>
                      <NavIcon name={entry.icon} />
                      {entry.label}
                    </VeqiFocusLink>
                  ) : (
                    <Link href={entry.href} aria-current={active ? "page" : undefined} className={item(active)}>
                      <NavIcon name={entry.icon} />
                      {entry.label}
                      <BetaBadge show={features.beta?.includes(entry.href)} className="ml-auto" />
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div>
        <div className="flex items-center justify-between px-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-muted">Projects</p>
          <Link href="/projects/new" className="rounded-md px-1.5 text-base leading-none text-muted-foreground hover:bg-surface-alt hover:text-foreground" aria-label="New project" title="New project">
            +
          </Link>
        </div>
        <ul className="mt-2 space-y-0.5">
          {projects.map((project) => {
            const href = `/projects/${project.slug}`;
            const active = project.slug === activeSlug;
            const isOpen = expandedSlug === project.slug;
            const tabsId = `sidebar-tabs-${project.slug}`;
            return (
              <li key={project.slug}>
                <div className="flex items-center gap-0.5">
                  {/* The active project's row stays emphasised; the current page is its tab below. */}
                  <Link
                    href={href}
                    onClick={() => {
                      if (!isOpen) open(project.slug);
                    }}
                    className={cx(
                      "flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors",
                      active ? "font-medium text-foreground hover:bg-surface-alt" : "text-muted-foreground hover:bg-surface-alt hover:text-foreground",
                    )}
                  >
                    {project.faviconUrl ? (
                      <FilledImage src={project.faviconUrl} alt="" className="h-4 w-4 rounded-sm" />
                    ) : (
                      // The project's initial in a tile of the favicon's size, so every name lines up.
                      <span
                        className={cx(
                          "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-[10px] font-bold uppercase",
                          active ? "bg-accent-soft text-accent-strong" : "bg-surface-alt text-muted-foreground",
                        )}
                        aria-hidden="true"
                      >
                        {project.name.trim().charAt(0)}
                      </span>
                    )}
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="truncate">{project.name}</span>
                      {/* Right after the name, only while something is going on: an idle project shows no dot (Mission #311). */}
                      {project.health === "idle" ? null : <HealthDot health={project.health} />}
                    </span>
                    {project.attention > 0 ? (
                      <span className="rounded-full bg-warning px-1.5 text-[10px] font-bold text-navy" aria-label={`${project.attention} waiting for you`}>
                        {project.attention}
                      </span>
                    ) : null}
                  </Link>
                  <button
                    type="button"
                    onClick={() => toggle(project.slug)}
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? tabsId : undefined}
                    aria-label={`${isOpen ? "Hide" : "Show"} ${project.name} tabs`}
                    className="flex shrink-0 items-center justify-center rounded-md p-1.5 text-muted transition-colors hover:bg-surface-alt hover:text-foreground"
                  >
                    <svg viewBox="0 0 12 12" className={cx("h-3 w-3 transition-transform", isOpen && "rotate-90")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
                    </svg>
                  </button>
                </div>
                {isOpen ? (
                  <ul id={tabsId} aria-label={project.name} className="mb-1.5 ml-7 mt-0.5 space-y-px border-l border-surface-border pl-2">
                    {PROJECT_TABS.map((tab) => {
                      const tabActive = isTabActive(pathname, project.slug, tab.segment);
                      const count = SIDEBAR_COUNTED_TABS.includes(tab.segment) ? countsOf(project.slug)?.[tab.segment] : undefined;
                      return (
                        <li key={tab.segment}>
                          <Link
                            href={projectTabHref(project.slug, tab.segment)}
                            aria-current={tabActive ? "page" : undefined}
                            className={cx(
                              "flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] transition-colors",
                              tabActive ? "bg-accent-soft font-medium text-accent-strong" : "text-muted-foreground hover:bg-surface-alt hover:text-foreground",
                            )}
                          >
                            <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                            <SidebarTabCount count={count} />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            );
          })}
          {projects.length === 0 ? <li className="px-2.5 text-xs text-muted">No projects yet</li> : null}
        </ul>
      </div>
    </nav>
  );
}

/**
 * What waits on the human across every project, above the navigation: one row
 * per project with something waiting, the most waiting first, opening the
 * overview at its attention section. Nothing waits:
 * the block is not drawn.
 */
function NeedsYou({ projects }: { projects: NavProject[] }) {
  const waiting = projects.filter((project) => project.attention > 0).sort((a, b) => b.attention - a.attention);
  if (waiting.length === 0) return null;
  const total = waiting.reduce((sum, project) => sum + project.attention, 0);
  return (
    <section aria-label="Needs you" className="rounded-xl bg-warning-soft p-2">
      <div className="flex items-center justify-between px-1.5 pb-1">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-warning-strong">Needs you</p>
        <span className="rounded-full bg-warning px-1.5 text-[11px] font-bold tabular-nums text-navy">{total}</span>
      </div>
      <ul>
        {waiting.map((project) => (
          <li key={project.slug}>
            <Link href={`/projects/${project.slug}#attention`} className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[13px] text-foreground transition-colors hover:bg-surface/60 pointer-coarse:min-h-11">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              <span className="shrink-0 text-[11px] tabular-nums text-warning-strong">{project.attention} waiting</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export { isTabActive, PROJECT_TABS, projectTabHref };

export function ProjectTabs({ slug, counts }: { slug: string; counts: TabCounts }) {
  const pathname = usePathname();
  const { publish } = useContext(TabCountsContext);
  const countsKey = JSON.stringify(counts);
  useEffect(() => {
    publish({ slug, counts: JSON.parse(countsKey) as TabCounts });
    return () => publish(null);
  }, [publish, slug, countsKey]);
  return (
    <nav aria-label="Project" className="flex gap-0.5 overflow-x-auto border-t border-surface-border px-1">
      {PROJECT_TABS.map((tab) => {
        const href = projectTabHref(slug, tab.segment);
        const active = isTabActive(pathname, slug, tab.segment);
        const count = counts[tab.segment];
        return (
          <Link
            key={tab.segment}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cx(
              "flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2.5 text-sm transition-colors",
              active ? "border-accent font-medium text-accent-strong" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
            {count ? <span className="rounded-full bg-surface-alt px-1.5 text-[11px] font-semibold text-muted-foreground">{count}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * Keeps a screen current while agents work: re-renders it from the server
 * every `intervalMs` (Kairen's own agents) or every half minute (waiting on
 * GitHub or CI), and not at all when nothing is moving.
 *
 * Every refresh re-renders the whole screen on the server, reading the
 * database, so while nothing changes the pace slows down — half again as long
 * each time, up to `maxIntervalMs` — and comes back to `intervalMs` as soon as
 * `version` (anything that changes with what the screen shows) moves. A hidden
 * tab is not refreshed.
 */
export function AutoRefresh({ intervalMs, maxIntervalMs, version }: { intervalMs?: number; maxIntervalMs?: number; version?: string | number }) {
  const router = useRouter();
  useEffect(() => {
    if (!intervalMs) return;
    const max = Math.max(intervalMs, maxIntervalMs ?? intervalMs * 4);
    let delay = intervalMs;
    let timer: number;
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
      delay = Math.min(max, Math.round(delay * 1.5));
      timer = window.setTimeout(tick, delay);
    };
    timer = window.setTimeout(tick, delay);
    return () => window.clearTimeout(timer);
    // `version` restarts the pace: what the screen shows just changed.
  }, [intervalMs, maxIntervalMs, version, router]);
  return null;
}
