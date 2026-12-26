import { floorAt, homeSeat, HQ_ROLES, roomAt, roomById, seatById, SEATS, standSeat, type FloorId, type HqRole, type RoomDef, type SeatDef, type Vec3 } from "./config";
import { angleDelta, hqGraph, routeWalker, stepWalker, type NavGraph, type Walker } from "./navigation";

/**
 * The living state of HQ, free of three.js: where each agent is, where it
 * walks, what it does there. Real data or the simulation tell it what each
 * agent should be doing (`AgentDirective`); the world reserves the seats,
 * walks the agents there and derives the pose the scene draws.
 */

/** What the register and the rings show. `moving` is derived while an agent walks; `success` is a short celebration. */
export type AgentState = "working" | "idle" | "moving" | "collaborating" | "blocked" | "success";

/** The states a directive asks for. */
export type DirectedState = "working" | "idle" | "collaborating" | "blocked";

export const STATE_LABEL: Record<AgentState, string> = {
  working: "Working",
  idle: "Idle",
  moving: "Moving",
  collaborating: "Collaborating",
  blocked: "Blocked",
  success: "Success",
};

/** The mission, exploration or demo item an agent is on. */
export interface WorkRef {
  kind: "mission" | "exploration" | "demo";
  /** `#12`. */
  label: string;
  title: string;
  projectName?: string;
  /** The page in Kairen; absent for demo work. */
  href?: string;
  pullRequest?: { number: number; url: string };
}

/** What an agent should be doing now, and where. */
export interface AgentDirective {
  role: HqRole;
  state: DirectedState;
  /** The seat it goes to (an id from the config). */
  seat: string;
  /** One sentence for the inspector: what it is doing. */
  activity: string;
  work?: WorkRef;
  collaborators: HqRole[];
  /** Why it is blocked. */
  reason?: string;
  /** False when no signal says what the agent is doing: it is shown idle at home, as unknown. */
  known: boolean;
  /** Where the directive comes from: real Kairen data or the demo engine. Never mixed. */
  source: "real" | "simulation";
}

/** How the figure holds itself. */
export type Pose = "walk" | "type" | "meet" | "sit" | "stand" | "coffee" | "pair" | "blocked" | "cheer";

/** How long, in ms, a success celebration lasts. */
export const CELEBRATION_MS = 2400;

interface AgentRuntime {
  role: HqRole;
  walker: Walker;
  /** The seat it holds: where it is, or where it walks to. */
  seat: string;
  directive: AgentDirective;
  celebrateUntil: number;
}

/** One agent as the scene and the panels read it. */
export interface AgentView {
  role: HqRole;
  state: AgentState;
  pose: Pose;
  position: Vec3;
  yaw: number;
  floor: FloorId;
  /** The room it is in now, if any (a corridor or a stair has none). */
  room?: RoomDef;
  /** The room it walks to, while it walks. */
  destination?: RoomDef;
  seat: SeatDef;
  directive: AgentDirective;
}

export function idleDirective(role: HqRole, source: AgentDirective["source"], activity = "No live signal: at home"): AgentDirective {
  return { role, state: "idle", seat: homeSeat(role).id, activity, collaborators: [], known: false, source };
}

/** The pose for an agent arrived at `seat` in `state`. */
export function poseFor(state: AgentState, seat: SeatDef): Pose {
  if (state === "moving") return "walk";
  if (state === "success") return "cheer";
  if (state === "blocked") return "blocked";
  switch (seat.kind) {
    case "desk":
      return state === "idle" ? "sit" : "type";
    case "meeting":
      return state === "collaborating" ? "meet" : "sit";
    case "sofa":
    case "stool":
      return state === "collaborating" ? "meet" : "sit";
    case "stand":
      return state === "idle" ? "coffee" : state === "working" ? "stand" : "pair";
  }
}

export class HqWorld {
  readonly graph: NavGraph;
  private readonly agents = new Map<HqRole, AgentRuntime>();
  /** Seat id → the agent holding it. */
  private readonly held = new Map<string, HqRole>();

  constructor(graph: NavGraph = hqGraph()) {
    this.graph = graph;
    for (const role of HQ_ROLES) {
      const home = homeSeat(role);
      const node = graph.nodes.get(home.id)!;
      this.agents.set(role, {
        role,
        walker: { position: [...node.position], yaw: home.yaw, path: [], at: home.id },
        seat: home.id,
        directive: idleDirective(role, "real"),
        celebrateUntil: 0,
      });
      this.held.set(home.id, role);
    }
  }

  /** Takes a new directive for every agent: those whose seat changes release theirs, then each takes its new one (or the nearest free alternative). */
  apply(directives: Partial<Record<HqRole, AgentDirective>>): void {
    const moving: AgentRuntime[] = [];
    for (const agent of this.agents.values()) {
      const directive = directives[agent.role] ?? idleDirective(agent.role, agent.directive.source);
      agent.directive = directive;
      if (directive.seat !== agent.seat) {
        if (this.held.get(agent.seat) === agent.role) this.held.delete(agent.seat);
        moving.push(agent);
      }
    }
    for (const agent of moving) {
      const seat = this.freeSeat(agent.role, agent.directive.seat);
      this.held.set(seat, agent.role);
      if (seat === agent.seat) continue;
      agent.seat = seat;
      routeWalker(this.graph, agent.walker, seat);
    }
  }

  /** `wanted` when it is free; else a free seat of the same kind in the same room, then anywhere; else the agent's own stand spot. */
  private freeSeat(role: HqRole, wanted: string): string {
    const isFree = (id: string) => !this.held.has(id) || this.held.get(id) === role;
    if (isFree(wanted)) return wanted;
    const want = seatById(wanted);
    if (want) {
      const alternatives = SEATS.filter((seat) => seat.group === want.group && seat.group !== "home" && seat.group !== "stand" && isFree(seat.id));
      const sameRoom = alternatives.find((seat) => seat.room === want.room);
      if (sameRoom) return sameRoom.id;
      if (alternatives[0]) return alternatives[0].id;
    }
    const stand = standSeat(role).id;
    return isFree(stand) ? stand : homeSeat(role).id;
  }

  /** Puts every agent straight at its seat, without walking: the first reading, or a page without the 3D scene. */
  settle(): void {
    for (const agent of this.agents.values()) {
      const seat = seatById(agent.seat);
      const node = this.graph.nodes.get(agent.seat);
      if (!seat || !node) continue;
      agent.walker.position = [...node.position];
      agent.walker.path = [];
      agent.walker.at = agent.seat;
      agent.walker.yaw = seat.yaw;
    }
  }

  celebrate(role: HqRole, now: number): void {
    const agent = this.agents.get(role);
    if (agent) agent.celebrateUntil = now + CELEBRATION_MS;
  }

  /** Advances every agent by `dt` seconds; the arrived ones turn to face the way their seat faces. */
  step(dt: number): void {
    for (const agent of this.agents.values()) {
      const walking = stepWalker(this.graph, agent.walker, dt);
      if (!walking) {
        const seat = seatById(agent.seat);
        if (seat) agent.walker.yaw += angleDelta(agent.walker.yaw, seat.yaw) * Math.min(1, dt * 6);
      }
    }
  }

  view(role: HqRole, now: number): AgentView {
    const agent = this.agents.get(role)!;
    const seat = seatById(agent.seat)!;
    const walking = agent.walker.path.length > 0;
    const state: AgentState = walking ? "moving" : agent.celebrateUntil > now ? "success" : agent.directive.state;
    const floor = floorAt(agent.walker.position[1]);
    return {
      role,
      state,
      pose: poseFor(state, seat),
      position: agent.walker.position,
      yaw: agent.walker.yaw,
      floor,
      room: roomAt(floor, agent.walker.position[0], agent.walker.position[2]),
      destination: walking ? roomById(seat.room) : undefined,
      seat,
      directive: agent.directive,
    };
  }

  views(now: number): AgentView[] {
    return HQ_ROLES.map((role) => this.view(role, now));
  }

  /** Who holds a seat now. */
  holder(seat: string): HqRole | undefined {
    return this.held.get(seat);
  }
}

/** A desk's screen is lit while its owner sits at it working (alone or with a colleague pairing). */
export function screenLit(view: AgentView | undefined): boolean {
  return Boolean(view && view.seat.kind === "desk" && view.pose === "type" && view.seat.owner === view.role);
}

/** A line of the activity journal. A simulated line is always marked as such. */
export interface JournalEntry {
  id: string;
  /** When it happened, in ms. */
  at: number;
  /** The agent it is about, when it is about one. */
  role?: HqRole;
  /** Who it is from, as written: an agent's name, Kairen, GitHub, you. */
  actor: string;
  text: string;
  tone: "info" | "progress" | "success" | "warning" | "attention";
  simulated: boolean;
  href?: string;
}
