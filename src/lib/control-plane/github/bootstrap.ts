import type { Project } from "../domain/types";
import type { GitHubPort } from "./port";

/**
 * Starting from an empty repository. A repository created on GitHub without
 * a README has no commit and no branch: the Developer's setup cannot commit
 * its workflow, the runner has no base branch to check out, and the Explorer
 * has no tree to read. Kairen makes the first commit, a README naming the
 * project, and nothing more: the application itself is built by the first
 * missions (an MVP plan's first one sets up the skeleton).
 */

export const INITIAL_README_PATH = "README.md";
const README_BRIEF_CHARS = 2000;

/** `branch`: where GitHub put the first commit, its default branch. */
export type RepositoryBootstrap = { status: "initialized"; commitUrl: string; branch: string } | { status: "not_empty" };

/** The first README: the project's name, what it is, and that its missions build it. */
export function initialReadme(project: Pick<Project, "name" | "description" | "brief">): string {
  const about = [project.description.trim(), project.brief.trim().slice(0, README_BRIEF_CHARS).trim()].filter(Boolean);
  const unique = about.length === 2 && about[1].startsWith(about[0]) ? [about[1]] : about;
  return [`# ${project.name.trim() || "New project"}`, ...unique, "This repository was started with Kairen: its first missions set up the application."].join("\n\n") + "\n";
}

/** Makes the first commit when the repository has none; leaves any other repository untouched. */
export async function bootstrapRepository(github: GitHubPort, project: Pick<Project, "name" | "description" | "brief">): Promise<RepositoryBootstrap> {
  if (!(await github.isEmpty())) return { status: "not_empty" };
  const { commitUrl } = await github.initializeRepository({ path: INITIAL_README_PATH, content: initialReadme(project), message: "Start the project with a README" });
  const { defaultBranch } = await github.getRepository();
  return { status: "initialized", commitUrl, branch: defaultBranch };
}
