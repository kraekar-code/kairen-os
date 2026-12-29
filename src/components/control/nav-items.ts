/**
 * The control center's screens, in the order the human reads the state of things: the sidebar and the mobile header.
 * Explorations, Ideas and Pull requests are left out to lighten the sidebar (Mission #274); their pages stay reachable by URL.
 * Agency, Costs and Activity are gathered on /agency, opened from the account menu (Mission #303); /costs and /activity stay reachable by URL.
 */
export const MAIN_NAV = [
  // Opens Veqi Focus (Mission #465): the sidebar draws it as the field at its top.
  { href: "/veqi", label: "Focus with Veqi", icon: "newIdea", group: "veqi" },
  { href: "/", label: "Dashboard", icon: "dashboard", group: "Workspace" },
  { href: "/agents", label: "Agents", icon: "agents", group: "Workspace" },
  { href: "/projects", label: "Projects", icon: "projects", group: "Workspace" },
  { href: "/workflows", label: "Workflows", icon: "workflows", group: "Workspace" },
  { href: "/idea-lab", label: "Idea Lab", icon: "ideaLab", group: "Studio" },
  // Every application's customers, read from the applications (docs/control-center/customers.md).
  { href: "/customers", label: "Customers", icon: "customers", group: "Studio" },
] as const;

/** What this deployment's flags change in the navigation: the entries it leaves out, and those marked as beta, by address. */
export interface NavFeatures {
  hidden?: readonly string[];
  beta?: readonly string[];
}

/** The entries shown under `features`, in order. */
export function navEntries({ hidden = [] }: NavFeatures = {}) {
  return MAIN_NAV.filter((entry) => !hidden.includes(entry.href));
}

/** The sidebar's titled groups, in order; "veqi" is the field above them. */
export const NAV_GROUPS = ["Workspace", "Studio"] as const;

export type NavIconName = (typeof MAIN_NAV)[number]["icon"];

/** The project's screens, in order: the header's tab strip, the sidebar's sub-list and the breadcrumb all read it. */
export const PROJECT_TABS = [
  { segment: "", label: "Overview" },
  { segment: "missions", label: "Missions" },
  { segment: "explore", label: "Explore" },
  { segment: "backlog", label: "Backlog" },
  { segment: "merge-queue", label: "Merge queue" },
  { segment: "releases", label: "Releases" },
  { segment: "flags", label: "Flags" },
  { segment: "customers", label: "Customers" },
  { segment: "coach", label: "Coach" },
  { segment: "settings", label: "Knowledge & settings" },
];

export function projectTabHref(slug: string, segment: string): string {
  const base = `/projects/${slug}`;
  return segment ? `${base}/${segment}` : base;
}

/** Overview matches /projects/<slug> exactly; every other tab its own path and everything under it. */
export function isTabActive(pathname: string, slug: string, segment: string): boolean {
  const href = projectTabHref(slug, segment);
  return segment ? pathname === href || pathname.startsWith(`${href}/`) : pathname === href;
}
