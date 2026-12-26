import { isTerminal } from "./domain/mission-machine";
import { DEFAULT_DESIGN_SYSTEM_PATH, DESIGN_SYSTEM_MAX_CHARS, type DesignSystemSnapshot, type Mission, type Project, type StaleDesignSystemPullRequest } from "./domain/types";
import type { GitHubPort } from "./github/port";

/**
 * The project's design system, read from its repository: `<path>README.md`
 * and, when present, `<path>responsive.md`, on the default branch.
 */

/** The directory as stored: relative, with a trailing `/`. Empty input is the default; undefined when it is not a repository path. */
export function normalizeDesignSystemPath(input: string | undefined): string | undefined {
  const trimmed = (input ?? "").trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_DESIGN_SYSTEM_PATH;
  if (trimmed.length > 200 || !/^[A-Za-z0-9._@ -]+(\/[A-Za-z0-9._@ -]+)*$/.test(trimmed) || trimmed.split("/").some((segment) => segment === "." || segment === "..")) return undefined;
  return `${trimmed}/`;
}

export function designSystemPathOf(project: Pick<Project, "settings">): string {
  return project.settings.designSystemPath ?? DEFAULT_DESIGN_SYSTEM_PATH;
}

/** The title of the mission that creates the design system: at most one open mission has it per project. */
export const CREATE_DESIGN_SYSTEM_TITLE = "Create the design system";

/** The predefined request of the "Create design system" mission, for the project's configured path. */
export function createDesignSystemRequest(path: string): string {
  return [
    `Create the project's design system in the repository, in the directory ${path}, with three files: ${path}README.md, ${path}responsive.md and ${path}tokens.json.`,
    "Produce them from the repository's real styles (stylesheets, theme and configuration files, components): copy the exact values you find (colors, fonts, sizes, spacing, radii, shadows) and never invent a value that the code does not contain.",
    `${path}README.md describes the visual identity and the components' conventions. ${path}tokens.json holds the tokens with their exact values.`,
    `${path}responsive.md states the rules for desktop and mobile: the breakpoints, how the navigation behaves on each, and a minimum touch target of 44 px.`,
  ].join("\n\n");
}

/** The title of the mission that brings the design system up to date after shipped style changes. */
export const UPDATE_DESIGN_SYSTEM_TITLE = "Update the design system";

/** Whether a changed file is a style file: a stylesheet, a Tailwind config or a component. */
export function isStyleFile(filename: string): boolean {
  const path = filename.replace(/\\/g, "/").replace(/^\.?\//, "");
  const base = path.split("/").pop() ?? "";
  return /\.css$/i.test(base) || /^tailwind\.config\.[^.]+$/i.test(base) || path.startsWith("src/components/");
}

/** Whether a PR left the design system behind: it changed a style file and nothing under `designSystemPath`. */
export function leavesDesignSystemStale(changedFiles: readonly string[], designSystemPath: string): boolean {
  const directory = designSystemPath.endsWith("/") ? designSystemPath : `${designSystemPath}/`;
  const normalized = changedFiles.map((file) => file.replace(/\\/g, "/").replace(/^\.?\//, ""));
  return normalized.some(isStyleFile) && !normalized.some((file) => file.startsWith(directory));
}

/** The request of the "Update the design system" mission, citing the PRs that changed styles. */
export function updateDesignSystemRequest(path: string, pullRequests: readonly StaleDesignSystemPullRequest[]): string {
  return [
    `Bring the project's design system in ${path} up to date with the style changes that shipped without it:`,
    pullRequests.map((pr) => `- PR #${pr.number}: ${pr.title}`).join("\n"),
    `Read what these pull requests changed in the stylesheets, theme and components, and update ${path}README.md, ${path}responsive.md and ${path}tokens.json to match: copy the exact values the code now contains and never invent one.`,
  ].join("\n\n");
}

/** What the design system section offers: the button (none open), the link to the open mission, or nothing (the status is not absent, or no repository). */
export function createDesignSystemOffer(
  project: Pick<Project, "repository" | "designSystem">,
  missions: readonly Pick<Mission, "number" | "title" | "status">[],
): { kind: "button" } | { kind: "open"; number: number } | undefined {
  if (!project.repository || project.designSystem?.status !== "absent") return undefined;
  const open = missions.find((mission) => mission.title === CREATE_DESIGN_SYSTEM_TITLE && !isTerminal(mission.status));
  return open ? { kind: "open", number: open.number } : { kind: "button" };
}

/** The design system the agents are given: only when one was read (found, even truncated) and has text. */
export function designSystemOf(project: Pick<Project, "designSystem">): { path: string; text: string } | undefined {
  const snapshot = project.designSystem;
  return snapshot && (snapshot.status === "found" || snapshot.status === "truncated") && snapshot.text.trim() ? { path: snapshot.path, text: snapshot.text } : undefined;
}

/** What the Knowledge & settings section says about the design system. */
export function designSystemStatusLine(project: Pick<Project, "repository" | "settings" | "designSystem">): string {
  const snapshot = project.designSystem;
  if (!project.repository || snapshot?.status === "no_repository") return "Connect a repository to use a design system";
  if (!snapshot) return "Not read yet: press Refresh";
  const readAt = `${snapshot.readAt.slice(0, 16).replace("T", " ")} UTC`;
  if (snapshot.status === "absent") return `No design system found at ${snapshot.path}`;
  const size = `${snapshot.chars.toLocaleString("en-US")} characters, read ${readAt}`;
  return snapshot.status === "truncated" ? `Found, truncated to ${DESIGN_SYSTEM_MAX_CHARS.toLocaleString("en-US")} characters (${size})` : `Found: ${size}`;
}

/** Reads the design system at `path` on `branch`; without `github` (no repository) nothing is read. Throws what GitHub throws. */
export async function readDesignSystem(github: GitHubPort | undefined, path: string, branch: string, readAt: string): Promise<DesignSystemSnapshot> {
  if (!github) return { path, text: "", chars: 0, truncated: false, readAt, status: "no_repository" };
  const readme = await github.getFile(`${path}README.md`, branch);
  if (!readme) return { path, text: "", chars: 0, truncated: false, readAt, status: "absent" };
  const responsive = await github.getFile(`${path}responsive.md`, branch);
  const combined = responsive ? `${readme.content}\n\n${responsive.content}` : readme.content;
  const truncated = combined.length > DESIGN_SYSTEM_MAX_CHARS;
  const text = truncated ? combined.slice(0, DESIGN_SYSTEM_MAX_CHARS) : combined;
  return { path, text, chars: text.length, truncated, readAt, status: truncated ? "truncated" : "found" };
}
