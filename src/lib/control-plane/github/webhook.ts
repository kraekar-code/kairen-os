import { createHmac, timingSafeEqual } from "node:crypto";
import type { BranchEvent, BranchEventKind, Project } from "../domain/types";
import type { ControlStore } from "../store/store";

/**
 * GitHub's repository webhook, for the branch map: branches created and
 * deleted, commits pushed, pull requests opened, merged, closed or in
 * conflict. Each delivery becomes `BranchEvent`s of every project connected
 * to the repository. GitHub signs the body with GITHUB_WEBHOOK_SECRET
 * (`X-Hub-Signature-256`); an unsigned or wrongly signed call is refused.
 */

/** Commits of one push kept as events: a larger push shows as its latest ones. */
const MAX_COMMITS_PER_PUSH = 20;

/** A branch event before it is given to a project. */
export type RepositoryBranchEvent = Omit<BranchEvent, "id" | "projectId">;

export interface ParsedDelivery {
  repository: { owner: string; name: string };
  events: RepositoryBranchEvent[];
}

/** Whether `signature` (`sha256=<hex>`) is the HMAC of `body` with `secret`, compared in constant time. */
export function verifyGithubSignature(secret: string, body: string, signature: string | null): boolean {
  if (!signature?.startsWith("sha256=")) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

function firstLine(text: string | undefined): string | undefined {
  return text?.split("\n")[0].trim() || undefined;
}

/**
 * The branch events a delivery reports, or undefined when it reports none
 * (another event, a tag, the default branch's own pushes). `receivedAt`
 * dates the events GitHub does not date itself.
 */
export function parseGithubDelivery(eventName: string, payload: unknown, receivedAt: string): ParsedDelivery | undefined {
  const body = obj(payload);
  const repository = obj(body.repository);
  const owner = str(obj(repository.owner).login);
  const name = str(repository.name);
  if (!owner || !name) return undefined;
  const defaultBranch = str(repository.default_branch);
  const actor = str(obj(body.sender).login);
  const events: RepositoryBranchEvent[] = [];
  const push = (branch: string, kind: BranchEventKind, at: string, extra: Partial<RepositoryBranchEvent> = {}) => {
    if (branch === defaultBranch) return;
    events.push({ branch, kind, at, ...(actor ? { actor } : {}), ...extra });
  };

  if ((eventName === "create" || eventName === "delete") && body.ref_type === "branch" && str(body.ref)) {
    push(str(body.ref)!, eventName === "create" ? "created" : "deleted", receivedAt);
  } else if (eventName === "push") {
    const ref = str(body.ref);
    if (!ref?.startsWith("refs/heads/") || body.deleted === true) return undefined;
    const branch = ref.slice("refs/heads/".length);
    const commits = Array.isArray(body.commits) ? body.commits.map(obj) : [];
    for (const commit of commits.slice(-MAX_COMMITS_PER_PUSH)) {
      const sha = str(commit.id);
      if (!sha) continue;
      const author = str(obj(commit.author).username);
      push(branch, "commit", str(commit.timestamp) ?? receivedAt, { sha, message: firstLine(str(commit.message)), ...(author ? { actor: author } : {}) });
    }
  } else if (eventName === "pull_request") {
    const pr = obj(body.pull_request);
    const branch = str(obj(pr.head).ref);
    const number = typeof pr.number === "number" ? pr.number : undefined;
    const url = str(pr.html_url);
    if (!branch || number === undefined || !url) return undefined;
    const extra = { pullRequest: { number, url }, message: str(pr.title) };
    const action = body.action;
    if (action === "opened" || action === "reopened") push(branch, "pr_opened", str(pr.updated_at) ?? receivedAt, extra);
    else if (action === "closed") {
      const lines = pr.merged === true && typeof pr.additions === "number" && typeof pr.deletions === "number" ? { lines: { additions: pr.additions, deletions: pr.deletions } } : {};
      push(branch, pr.merged === true ? "merged" : "closed", str(pr.merged_at) ?? str(pr.closed_at) ?? receivedAt, { ...extra, ...lines });
    }
    // GitHub computes mergeability after the event; when it already knows, a pull request that no longer merges is in conflict.
    if ((action === "opened" || action === "reopened" || action === "synchronize") && (pr.mergeable === false || pr.mergeable_state === "dirty")) push(branch, "conflict", receivedAt, extra);
  }
  return events.length ? { repository: { owner, name }, events } : undefined;
}

export interface GithubWebhookDeps {
  secret: string | undefined;
  store: Pick<ControlStore, "findProjectsByRepository" | "appendBranchEvents">;
  now?: () => Date;
  /** Whether the project may still read this repository; every one may without it. */
  allowed?: (project: Project) => Promise<boolean>;
}

/** Verifies, parses and stores one delivery. */
export async function handleGithubWebhook(request: Request, deps: GithubWebhookDeps): Promise<Response> {
  if (!deps.secret) return Response.json({ error: "GITHUB_WEBHOOK_SECRET is not set" }, { status: 503 });
  const body = await request.text();
  if (!verifyGithubSignature(deps.secret, body, request.headers.get("x-hub-signature-256"))) return Response.json({ error: "Invalid signature" }, { status: 401 });
  const eventName = request.headers.get("x-github-event") ?? "";
  const delivery = request.headers.get("x-github-delivery") ?? "";
  if (eventName === "ping") return Response.json({ ok: true });
  if (!delivery) return Response.json({ error: "Missing X-GitHub-Delivery" }, { status: 400 });
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return Response.json({ error: "The body is not JSON" }, { status: 400 });
  }
  const parsed = parseGithubDelivery(eventName, payload, (deps.now?.() ?? new Date()).toISOString());
  if (!parsed) return Response.json({ stored: 0 });
  const named = await deps.store.findProjectsByRepository(parsed.repository.owner, parsed.repository.name);
  const allowed = await Promise.all(named.map((project) => deps.allowed?.(project) ?? true));
  const projects = named.filter((_, index) => allowed[index]);
  const events: BranchEvent[] = projects.flatMap((project) => parsed.events.map((event, index) => ({ ...event, id: `${delivery}:${project.id}:${index}`, projectId: project.id })));
  await deps.store.appendBranchEvents(events);
  return Response.json({ stored: events.length });
}
