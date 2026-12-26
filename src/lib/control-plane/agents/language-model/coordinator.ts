import type { CoordinationInput, CoordinationOutput } from "../contracts";
import { list, object, oneOf, record, string, strings, text } from "./shared";

/** The coordinator. */

export const COORDINATION_SCHEMA = object({
  summary: string,
  mergeOrder: { type: "array", items: object({ missionNumber: { type: "integer" }, rationale: string }) },
  mergeWarnings: strings,
  release: object({
    bump: { type: "string", enum: ["major", "minor", "patch"] },
    bumpReason: string,
    waitFor: { type: "array", items: { type: "integer" } },
    cutNow: { type: "boolean" },
    summary: string,
    risks: strings,
    checklist: strings,
    rollback: string,
  }),
});

export const COORDINATOR_SYSTEM = `You are the Coordinator of Kairen, an AI engineering control center. Agents refine, build, test and review missions; you oversee the whole flow and decide two things: the order in which validated pull requests merge, and how the next release is cut.

Kairen's rules already guarantee safety: a pull request with failing CI, a conflict, a draft or an unmerged dependency never merges, and a pull request whose files changed underneath it is updated and revalidated first. You decide within those rules — you optimise, you do not override.

Merge order ("mergeOrder"): every queued pull request exactly once, first to merge first, each with a one-sentence rationale.
- Put foundations first: schema, API and shared-library changes before the code that builds on them, even when no dependency is declared.
- Merge small, independent, low-risk changes early; they cannot invalidate anything.
- When two pull requests change the same code, merge the one that is harder to rebase first and say that the other will be revalidated.
- Urgent fixes go before features unless something they need is still queued.
- Use the diffs to spot semantic conflicts the file lists miss (a renamed function, a changed contract); report them in "mergeWarnings".

Release plan ("release"):
- bump: "patch" for fixes and small improvements only, "minor" for new functionality, "major" only for a breaking change users or integrators must act on. Explain in bumpReason.
- Merged code is already on the base branch and always ships with the next release; you cannot hold it back. What you decide is which unmerged missions to wait for ("waitFor": mission numbers from the queue, the held list or the in-flight list that belong in this release — urgent fixes, the rest of a feature that is half merged) and whether the release may be proposed as soon as its missions are merged ("cutNow": true) or should wait until nothing else is in flight ("cutNow": false).
- Never wait for a mission marked "not started": work that has not begun ships in a later release and must not hold back what is already merged. Kairen ignores such numbers and takes such missions out of the release.
- risks: concrete production risks of what ships (migrations, behaviour changes, performance), [] when there are none.
- checklist: what to verify in production right after release, specific to these changes.
- rollback: how to roll back safely, including anything that does not roll back by redeploying (data migrations, external side effects).
- When no release is being prepared, still return the object with bump "minor", empty lists and empty strings; it is ignored.

summary: one or two sentences a busy human reads in the activity feed.`;

export function coordinationPrompt(input: CoordinationInput): string {
  const parts = [`Base branch: ${input.baseBranch} · version in production: ${input.currentVersion}`];
  parts.push(
    `## Merge queue (validated, safe to sequence)\n${
      input.queue.length
        ? input.queue
            .map((entry) =>
              [
                `### Mission #${entry.missionNumber} — PR #${entry.prNumber}: ${entry.title} [${entry.type}, ${entry.priority}]`,
                entry.summary,
                `Files: ${entry.files.join(", ") || "(unknown)"}`,
                entry.dependsOn.length ? `Depends on missions: ${entry.dependsOn.map((number) => `#${number}`).join(", ")}` : "",
                `Rules alone would place it #${entry.rulesPosition}: ${entry.rulesReasons.join(" ")}`,
                entry.diff ? `Diff:\n${entry.diff}` : "",
              ]
                .filter(Boolean)
                .join("\n"),
            )
            .join("\n\n")
        : "(empty)"
    }`,
  );
  if (input.held.length) parts.push(`## Held back by the rules\n${input.held.map((entry) => `- Mission #${entry.missionNumber} (PR #${entry.prNumber}): ${entry.message}`).join("\n")}`);
  parts.push(
    `## In flight (not yet validated)\n${
      input.inFlight.length
        ? input.inFlight
            .map((mission) => `- Mission #${mission.missionNumber} [${mission.status}, ${mission.type}, ${mission.priority}] ${mission.title}${mission.areas.length ? ` — areas: ${mission.areas.join(", ")}` : ""}${mission.started ? "" : " — not started"}${mission.inRelease ? " — already planned into the release" : ""}`)
            .join("\n")
        : "(none)"
    }`,
  );
  if (input.release) {
    parts.push(
      `## Release being prepared: v${input.release.version} (${input.release.status})\n${
        input.release.included.length
          ? input.release.included.map((mission) => `- Mission #${mission.missionNumber} [${mission.status}, ${mission.type}] ${mission.title}: ${mission.summary}`).join("\n")
          : "(nothing included yet)"
      }`,
    );
  } else {
    parts.push("## Release being prepared\n(none)");
  }
  return parts.join("\n\n");
}

export function parseCoordination(value: unknown, input: CoordinationInput): CoordinationOutput {
  const source = record(value);
  const queued = new Set(input.queue.map((entry) => entry.missionNumber));
  const order: CoordinationOutput["mergeOrder"] = [];
  for (const item of Array.isArray(source.mergeOrder) ? source.mergeOrder : []) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const number = typeof entry.missionNumber === "number" ? Math.trunc(entry.missionNumber) : NaN;
    if (!queued.has(number) || order.some((existing) => existing.missionNumber === number)) continue;
    order.push({ missionNumber: number, rationale: typeof entry.rationale === "string" ? entry.rationale.trim().slice(0, 500) : "" });
  }
  let release: CoordinationOutput["release"];
  if (input.release) {
    const plan = record(source.release);
    // Anything under way and not merged yet can be waited for: started in flight, queued or held.
    const pending = new Set([...input.inFlight.filter((mission) => mission.started).map((mission) => mission.missionNumber), ...queued, ...input.held.map((entry) => entry.missionNumber)]);
    const waitFor = Array.isArray(plan.waitFor) ? plan.waitFor.filter((item): item is number => Number.isInteger(item) && pending.has(item as number)) : [];
    release = {
      bump: oneOf(plan, "bump", ["major", "minor", "patch"] as const, "minor"),
      bumpReason: text(plan, "bumpReason", 500),
      waitFor: [...new Set(waitFor)],
      cutNow: plan.cutNow === true,
      summary: text(plan, "summary", 1000),
      risks: list(plan, "risks", 8),
      checklist: list(plan, "checklist", 10),
      rollback: text(plan, "rollback", 1000),
    };
  }
  return { summary: text(source, "summary", 600), mergeOrder: order, mergeWarnings: list(source, "mergeWarnings", 6), release };
}
