import type { Mission, MissionStatus, Project, PullRequestRef } from "./domain/types";

/** Builders shared by the control-plane tests. Only test files import this module. */

export const T0 = "2026-09-01T09:00:00.000Z";

export function at(minutes: number): string {
  return new Date(Date.parse(T0) + minutes * 60_000).toISOString();
}

export function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "project-1",
    ownerId: "owner-1",
    slug: "snapnotes",
    name: "Snapnotes",
    description: "Screenshot notes",
    brief: "Snapnotes turns screenshots into notes.",
    knowledge: "",
    environments: {},
    techStack: ["Next.js"],
    status: "active",
    team: [],
    settings: { mergePolicy: "manual", maxParallelDevelopment: 2, maxCorrectionRounds: 3 },
    currentVersion: "0.1.0",
    createdAt: T0,
    updatedAt: T0,
    revision: 1,
    ...overrides,
  };
}

export function makePullRequest(number: number, overrides: Partial<PullRequestRef> = {}): PullRequestRef {
  return {
    number,
    url: `https://github.com/acme/snapnotes/pull/${number}`,
    branch: `kairen/pr-${number}`,
    title: `PR ${number}`,
    headSha: `sha-${number}`,
    state: "open",
    draft: false,
    mergeable: true,
    behind: false,
    checks: "passing",
    files: [],
    ...overrides,
  };
}

export function makeMission(number: number, overrides: Partial<Mission> & { status?: MissionStatus } = {}): Mission {
  const status = overrides.status ?? "inbox";
  return {
    id: `mission-${number}`,
    projectId: "project-1",
    number,
    title: `Mission ${number}`,
    request: `Request ${number}`,
    type: "feature",
    priority: "normal",
    status,
    dependsOn: [],
    corrections: 0,
    feedback: [],
    history: [{ from: null, to: status, at: T0, reason: "fixture" }],
    createdBy: "owner-1",
    createdAt: T0,
    updatedAt: T0,
    revision: 1,
    ...overrides,
  };
}
