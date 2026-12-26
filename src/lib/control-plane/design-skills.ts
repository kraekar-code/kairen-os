import type { DesignSkill } from "./agents/contracts";
import type { Project } from "./domain/types";
import type { GitHubPort } from "./github/port";
import { MANAGED_SKILL_MARKER } from "./github/project-skills";
import { errorMessage } from "@/lib/error-message";

/**
 * The Claude Code skills Product Design follows: `.claude/skills/<name>/SKILL.md`
 * in the project's repository, on the default branch, for the skills whose
 * name marks them as design, UI or UX ones (`frontend-design`, `ui-guidelines`,
 * `ux-copy`). The same files serve Claude Code sessions on the repository; the
 * Product Design seat is a model call, not Claude Code, so Kairen reads them
 * itself and adds them to its prompt. Only SKILL.md is read: a skill's other
 * files (references, scripts) are not.
 */

export const SKILLS_DIRECTORY = ".claude/skills";
/** At most this many skills reach the prompt, in name order. */
export const DESIGN_SKILLS_MAX = 5;
/** The characters of SKILL.md text the skills may add to the prompt, all together. */
export const DESIGN_SKILLS_MAX_CHARS = 24_000;

/** Whether a skill's directory name marks it as one for Product Design: a `design`, `ui` or `ux` word in it. */
export function isDesignSkillName(name: string): boolean {
  return /(^|[-_.])(design|ui|ux)([-_.]|$)/i.test(name);
}

/** A SKILL.md split into its frontmatter's name and description and its body; without frontmatter, the whole file is the body. */
export function parseSkill(directory: string, content: string): DesignSkill {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  const field = (key: string) => {
    const line = match?.[1].split(/\r?\n/).find((entry) => entry.startsWith(`${key}:`));
    return line ? line.slice(key.length + 1).trim().replace(/^(["'])(.*)\1$/, "$2") : "";
  };
  const body = (match ? content.slice(match[0].length) : content)
    .split(/\r?\n/)
    .filter((line) => !line.startsWith(MANAGED_SKILL_MARKER))
    .join("\n");
  return { name: field("name") || directory, description: field("description"), text: body.trim() };
}

/** Reads the design skills on `branch`; none without `github` (no repository). Throws what GitHub throws. */
export async function readDesignSkills(github: GitHubPort | undefined, branch: string): Promise<DesignSkill[]> {
  if (!github) return [];
  const names = (await github.listDirectory(SKILLS_DIRECTORY, branch)).filter(isDesignSkillName).sort().slice(0, DESIGN_SKILLS_MAX);
  const skills: DesignSkill[] = [];
  let budget = DESIGN_SKILLS_MAX_CHARS;
  for (const name of names) {
    if (budget <= 0) break;
    const file = await github.getFile(`${SKILLS_DIRECTORY}/${name}/SKILL.md`, branch);
    if (!file) continue;
    const skill = parseSkill(name, file.content);
    if (!skill.text) continue;
    const text = skill.text.length > budget ? `${skill.text.slice(0, budget)}\n(truncated)` : skill.text;
    budget -= skill.text.length;
    skills.push({ ...skill, text });
  }
  return skills;
}

/**
 * The design skills for one Product Design call, from the project's default
 * branch. They are guidance, not a requirement: a read that fails is reported
 * to `onError` and the call goes ahead without them.
 */
export async function designSkillsFor(project: Pick<Project, "repository">, github: GitHubPort | undefined, onError: (message: string) => void): Promise<{ skills?: DesignSkill[] }> {
  try {
    const skills = await readDesignSkills(github, project.repository?.defaultBranch ?? "main");
    return skills.length ? { skills } : {};
  } catch (error) {
    onError(errorMessage(error));
    return {};
  }
}
