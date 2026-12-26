import { AGENTS, homeSeat, HQ_ROLES, pairingSeat, SEATS, standSeat, type HqRole } from "./config";
import type { AgentDirective, JournalEntry } from "./world";

/**
 * Simulation mode: demo activity to see HQ alive without real work. Every
 * directive it gives is marked `simulation` and every journal line it writes
 * is marked simulated; the page shows a "Simulation · demo activity" badge
 * the whole time it runs. It never reads or writes real data.
 */

export type DemoEventKind = "meeting" | "pairing" | "blocked" | "success" | "break";

/** How long each demo event lasts, in ms. */
export const DEMO_DURATION: Record<Exclude<DemoEventKind, "success">, number> = {
  meeting: 25_000,
  pairing: 15_000,
  blocked: 12_000,
  break: 15_000,
};

interface DemoEvent {
  kind: Exclude<DemoEventKind, "success">;
  roles: HqRole[];
  until: number;
  /** The seat each agent takes for the event. */
  seats: Partial<Record<HqRole, string>>;
  activity: Partial<Record<HqRole, string>>;
  reason?: string;
}

const DEMO_TOPICS = ["Pricing for teams", "Offline mode", "A referral programme", "Onboarding in 3 steps", "Usage-based billing", "A public API"];
const DEMO_TASKS = ["Checkout retry", "Search filters", "Email digest", "Audit log export", "Dark mode polish", "Rate limiter", "SSO login", "Invoice PDFs", "Webhook retries", "Data retention policy", "Release notes", "Cache warm-up"];
const BLOCK_REASONS = ["Waiting on an API key", "Tests fail on CI", "Unclear acceptance criteria", "Merge conflict on main", "Needs a design decision", "Dependency upgrade breaks the build"];
const MEETING_GUESTS: readonly HqRole[] = ["product_owner", "coordinator", "product_design", "business_coach", "developer"];
const MEETING_SEATS = SEATS.filter((seat) => seat.group === "meeting" && seat.room === "meeting").map((seat) => seat.id);
const BREAK_SEATS = SEATS.filter((seat) => seat.group === "break" && seat.kind !== "desk").map((seat) => seat.id);

/** A pseudo-random source in [0, 1). */
export type Random = () => number;

/** A seeded generator, so a test can replay the demo. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export interface DemoTick {
  directives: Record<HqRole, AgentDirective>;
  celebrations: HqRole[];
  /** The journal lines written since the last tick, newest first. */
  journal: JournalEntry[];
}

export class DemoEngine {
  private readonly random: Random;
  private events: DemoEvent[] = [];
  private next: number;
  private readonly missions = new Map<HqRole, { number: number; title: string }>();
  private serial = 0;

  constructor(random: Random = Math.random, now = 0) {
    this.random = random;
    this.next = now + 2_000;
    HQ_ROLES.forEach((role, index) => this.missions.set(role, { number: 140 + index * 3, title: DEMO_TASKS[index % DEMO_TASKS.length] }));
  }

  private pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.random() * list.length) % list.length];
  }

  private busy(): Set<HqRole> {
    return new Set(this.events.flatMap((event) => event.roles));
  }

  private line(now: number, text: string, tone: JournalEntry["tone"], role?: HqRole): JournalEntry {
    this.serial += 1;
    return { id: `sim:${this.serial}`, at: now, role, actor: role ? AGENTS[role].name : "HQ", text, tone, simulated: true };
  }

  /** Advances the demo to `now`: ends the events that are over, starts a new one every few seconds. */
  tick(now: number): DemoTick {
    const journal: JournalEntry[] = [];
    const celebrations: HqRole[] = [];
    for (const event of this.events.filter((candidate) => candidate.until <= now)) {
      if (event.kind === "meeting") journal.push(this.line(now, "The exploration meeting ends; everyone back to their desk", "info", "explorer"));
      if (event.kind === "blocked") journal.push(this.line(now, "Unblocked, back to work", "progress", event.roles[0]));
    }
    this.events = this.events.filter((event) => event.until > now);

    if (now >= this.next) {
      const started = this.start(now);
      if (started) {
        journal.push(started.line);
        if (started.celebrate) celebrations.push(started.celebrate);
      }
      this.next = now + 3_000 + this.random() * 4_000;
    }
    return { directives: this.directives(), celebrations, journal: journal.reverse() };
  }

  /** Starts one event among those whose agents are free; nothing when none can start. */
  private start(now: number): { line: JournalEntry; celebrate?: HqRole } | undefined {
    const busy = this.busy();
    const free = HQ_ROLES.filter((role) => !busy.has(role));
    const kinds: DemoEventKind[] = [];
    const guests = MEETING_GUESTS.filter((role) => !busy.has(role));
    if (!busy.has("explorer") && guests.length >= 2 && !this.events.some((event) => event.kind === "meeting")) kinds.push("meeting");
    if (!busy.has("code_review") && !busy.has("developer")) kinds.push("pairing");
    if (free.length) kinds.push("blocked", "success", "break");
    if (!kinds.length) return undefined;
    const kind = this.pick(kinds);

    if (kind === "meeting") {
      const count = Math.min(guests.length, 2 + Math.floor(this.random() * 2));
      const chosen = [...guests].sort(() => this.random() - 0.5).slice(0, count);
      const topic = this.pick(DEMO_TOPICS);
      const roles: HqRole[] = ["explorer", ...chosen];
      const seats = Object.fromEntries(roles.map((role, index) => [role, MEETING_SEATS[index]]));
      const activity = Object.fromEntries(roles.map((role) => [role, role === "explorer" ? `Leading an exploration meeting on "${topic}"` : `In an exploration meeting on "${topic}"`]));
      this.events.push({ kind, roles, until: now + DEMO_DURATION.meeting, seats, activity });
      return { line: this.line(now, `Exploration meeting on "${topic}" with ${chosen.map((role) => AGENTS[role].name).join(", ")}`, "progress", "explorer") };
    }
    if (kind === "pairing") {
      const mission = this.missions.get("developer")!;
      const pair = pairingSeat("code_review")!;
      this.events.push({
        kind,
        roles: ["code_review", "developer"],
        until: now + DEMO_DURATION.pairing,
        seats: { code_review: homeSeat("code_review").id, developer: pair.id },
        activity: { code_review: `Reviewing the pull request for #${mission.number} with the Developer`, developer: `Pairing with the Code Reviewer on #${mission.number}` },
      });
      return { line: this.line(now, `Code review pairing on #${mission.number} ${mission.title}`, "progress", "code_review") };
    }
    const role = this.pick(free);
    if (kind === "blocked") {
      const reason = this.pick(BLOCK_REASONS);
      this.events.push({ kind, roles: [role], until: now + DEMO_DURATION.blocked, seats: { [role]: standSeat(role).id }, activity: {}, reason });
      return { line: this.line(now, `Blocked on #${this.missions.get(role)!.number}: ${reason}`, "attention", role) };
    }
    if (kind === "success") {
      const done = this.missions.get(role)!;
      const nextMission = { number: done.number + 1, title: this.pick(DEMO_TASKS) };
      this.missions.set(role, nextMission);
      return { line: this.line(now, `#${done.number} done → next #${nextMission.number} ${nextMission.title}`, "success", role), celebrate: role };
    }
    const taken = new Set(this.events.flatMap((event) => Object.values(event.seats)));
    const spot = BREAK_SEATS.filter((seat) => !taken.has(seat));
    if (!spot.length) return undefined;
    const seat = this.pick(spot);
    this.events.push({ kind: "break", roles: [role], until: now + DEMO_DURATION.break, seats: { [role]: seat }, activity: { [role]: "On a coffee break" } });
    return { line: this.line(now, "Takes a coffee break", "info", role) };
  }

  /** What every agent does now: its demo mission at home, unless an event holds it. */
  directives(): Record<HqRole, AgentDirective> {
    const directives = {} as Record<HqRole, AgentDirective>;
    for (const role of HQ_ROLES) {
      const mission = this.missions.get(role)!;
      const work = { kind: "demo" as const, label: `#${mission.number}`, title: mission.title, projectName: "Demo" };
      directives[role] = { role, state: "working", seat: homeSeat(role).id, activity: `Working on #${mission.number} ${mission.title}`, work, collaborators: [], known: true, source: "simulation" };
    }
    for (const event of this.events) {
      for (const role of event.roles) {
        const others = event.roles.filter((other) => other !== role);
        const seat = event.seats[role] ?? homeSeat(role).id;
        const activity = event.activity[role] ?? directives[role].activity;
        if (event.kind === "blocked") directives[role] = { ...directives[role], state: "blocked", seat, reason: event.reason, activity: `Blocked: ${event.reason}` };
        else if (event.kind === "break") directives[role] = { ...directives[role], state: "idle", seat, activity, work: undefined };
        else directives[role] = { ...directives[role], state: "collaborating", seat, activity, collaborators: others };
      }
    }
    return directives;
  }
}
