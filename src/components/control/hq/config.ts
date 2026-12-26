import type { AgentRole } from "@/lib/control-plane/domain/types";
import { ROLE_INFO, TEAM_ROLES } from "@/lib/control-plane/agents/catalog";

/**
 * Kairen HQ, as plain data: the three floors of the building, its rooms, the
 * furniture in them, the seats the agents use and the walkable graph between
 * them. Distances are in metres; `x` runs left to right, `z` back (-8) to
 * front (+8), `y` up. The building is cut away toward +x and +z, so the
 * camera looks in from the front right.
 *
 * Nothing here knows three.js or React: the scene draws it, the navigation
 * walks it, the tests check it.
 */

/** The agents with a place in the building; Veqi (the assistant) lives in the app, not in HQ. */
export type HqRole = Exclude<AgentRole, "assistant">;

export type FloorId = 0 | 1 | 2;
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/** A rectangle on a floor: its x and z extents. */
export interface Rect {
  x: Vec2;
  z: Vec2;
}

const rect = (x0: number, x1: number, z0: number, z1: number): Rect => ({ x: [x0, x1], z: [z0, z1] });

/** The top of each floor's slab. */
export const FLOOR_Y: Record<FloorId, number> = { 0: 0, 1: 3.4, 2: 6.8 };
export const FLOOR_IDS: readonly FloorId[] = [0, 1, 2];
export const SLAB_THICKNESS = 0.24;

export interface FloorDef {
  id: FloorId;
  /** N0, N1, N2. */
  code: string;
  name: string;
  slabs: Rect[];
}

export const FLOORS: readonly FloorDef[] = [
  { id: 0, code: "N0", name: "Operations", slabs: [rect(-12, 12, -8, 8)] },
  // An L around the atrium void, and the landing where the atrium stair arrives.
  { id: 1, code: "N1", name: "Engineering", slabs: [rect(-12, 12, -8, -3), rect(4, 12, -3, 3), rect(-12, -4, -3, 0), rect(-4, -2.2, -3, -1.6)] },
  { id: 2, code: "N2", name: "Product & Strategy", slabs: [rect(-12, 12, -8, -4), rect(-12, -5, -4, 0.6), rect(10, 11.2, -4, -3.3)] },
];

export type RoomId =
  | "reception"
  | "atrium"
  | "exploration"
  | "business"
  | "security"
  | "operations"
  | "development"
  | "qa"
  | "shared"
  | "strategy"
  | "meeting"
  | "product"
  | "lounge";

export interface RoomDef {
  id: RoomId;
  name: string;
  floor: FloorId;
  rect: Rect;
  /** One line for the tooltip: what happens there. */
  purpose: string;
}

export const ROOMS: readonly RoomDef[] = [
  { id: "reception", name: "Entrance & Reception", floor: 0, rect: rect(-4, 4, 3.5, 8), purpose: "Where new work comes in" },
  { id: "atrium", name: "Atrium", floor: 0, rect: rect(-4, 4, -3, 3.5), purpose: "The open heart of HQ, stairs up to Engineering" },
  { id: "exploration", name: "Exploration & Ideas", floor: 0, rect: rect(-12, -5, 1, 8), purpose: "The Explorer's lounge: explorations and new ideas" },
  { id: "business", name: "Business & Growth", floor: 0, rect: rect(-12, -5, -8, -2), purpose: "The Business Coach's round table" },
  { id: "security", name: "Security & Compliance", floor: 0, rect: rect(5.2, 12, 3.6, 8), purpose: "CISO and DPO reviews" },
  { id: "operations", name: "Operations & Release", floor: 0, rect: rect(5, 12, -8, -2), purpose: "Merges and releases" },
  { id: "development", name: "Development", floor: 1, rect: rect(2, 12, -8, -3), purpose: "Where missions are built" },
  { id: "qa", name: "QA & Code Review", floor: 1, rect: rect(4, 10, -3, 3), purpose: "Tests and pull-request reviews" },
  { id: "shared", name: "Shared space", floor: 1, rect: rect(-12, -4, -8, 0), purpose: "High table and a sofa over the atrium" },
  { id: "strategy", name: "Strategy", floor: 2, rect: rect(-12, -5, -8, -4), purpose: "The Coordinator's desk" },
  { id: "meeting", name: "Meeting Room", floor: 2, rect: rect(-12, -5, -4, 0.6), purpose: "Where the team gathers to explore" },
  { id: "product", name: "Product & Design", floor: 2, rect: rect(-5, 4, -8, -4), purpose: "Product Owner and Product Design" },
  { id: "lounge", name: "Lounge", floor: 2, rect: rect(4, 12, -8, -4), purpose: "A break between missions" },
];

export function roomById(id: RoomId): RoomDef {
  return ROOMS.find((room) => room.id === id)!;
}

/**
 * Who each agent is in the building: the outfit they wear (shirt colour from
 * the identity colours the app already gave each role) and their hair.
 */
export interface AgentIdentity {
  role: HqRole;
  /** The name shown in HQ: the agent's first name in Kairen. */
  name: string;
  shirt: string;
  pants: string;
  skin: string;
  hair: string;
  hairStyle: "short" | "long" | "bun" | "hat" | "buzz";
}

export const AGENTS: Record<HqRole, AgentIdentity> = {
  coordinator: { role: "coordinator", name: ROLE_INFO.coordinator.firstName, shirt: "#f5b942", pants: "#2f2f36", skin: "#c99a74", hair: "#2b211c", hairStyle: "short" },
  product_owner: { role: "product_owner", name: ROLE_INFO.product_owner.firstName, shirt: "#f08a4b", pants: "#3a3f4b", skin: "#f1c7a4", hair: "#5a3a22", hairStyle: "long" },
  product_design: { role: "product_design", name: ROLE_INFO.product_design.firstName, shirt: "#e86aa8", pants: "#2c2c34", skin: "#8d5a3b", hair: "#151313", hairStyle: "bun" },
  developer: { role: "developer", name: ROLE_INFO.developer.firstName, shirt: "#8b5cf6", pants: "#30343c", skin: "#e8b995", hair: "#3b2a20", hairStyle: "hat" },
  qa: { role: "qa", name: ROLE_INFO.qa.firstName, shirt: "#22c55e", pants: "#383a40", skin: "#b07850", hair: "#1c1612", hairStyle: "short" },
  code_review: { role: "code_review", name: ROLE_INFO.code_review.firstName, shirt: "#3b82f6", pants: "#2a2e36", skin: "#f3d1b5", hair: "#9a6a3a", hairStyle: "long" },
  merge: { role: "merge", name: ROLE_INFO.merge.firstName, shirt: "#eab308", pants: "#34363d", skin: "#d6a57f", hair: "#4a4a4a", hairStyle: "buzz" },
  release_manager: { role: "release_manager", name: ROLE_INFO.release_manager.firstName, shirt: "#ef4444", pants: "#2f3238", skin: "#a46a46", hair: "#201a17", hairStyle: "short" },
  explorer: { role: "explorer", name: ROLE_INFO.explorer.firstName, shirt: "#06b6d4", pants: "#3b3a36", skin: "#efc2a0", hair: "#c48a4a", hairStyle: "hat" },
  business_coach: { role: "business_coach", name: ROLE_INFO.business_coach.firstName, shirt: "#f59e0b", pants: "#2b2d33", skin: "#7c4b30", hair: "#121010", hairStyle: "bun" },
  ciso: { role: "ciso", name: ROLE_INFO.ciso.firstName, shirt: "#10b981", pants: "#25282e", skin: "#d9a882", hair: "#2a2a2a", hairStyle: "short" },
  dpo: { role: "dpo", name: ROLE_INFO.dpo.firstName, shirt: "#a8a29e", pants: "#33353b", skin: "#f0caa8", hair: "#6b4a2f", hairStyle: "long" },
  architect: { role: "architect", name: ROLE_INFO.architect.firstName, shirt: "#3a3e4a", pants: "#2a2d33", skin: "#e8b894", hair: "#40291f", hairStyle: "short" },
};

export const HQ_ROLES = (Object.keys(AGENTS) as HqRole[]).filter((role) => TEAM_ROLES.includes(role));

export function isHqRole(role: string): role is HqRole {
  return Object.hasOwn(AGENTS, role);
}

// ----- navigation graph --------------------------------------------------------

/** A link is walked at 1.3 m/s, a stair at 0.85 m/s. */
export type LinkKind = "walk" | "stair";

export interface NavNode {
  id: string;
  floor: FloorId;
  position: Vec3;
}

export interface NavLink {
  from: string;
  to: string;
  kind: LinkKind;
}

/** Hubs: the corridors and doors between rooms. Seats join the graph through one of them. */
const HUBS: Array<[string, FloorId, number, number]> = [
  // N0
  ["n0_door", 0, 0, 7.4],
  ["n0_lobby", 0, 0, 4.4],
  ["n0_center", 0, 0, 2.4],
  ["n0_w", 0, -3.2, 2.4],
  ["n0_lounge", 0, -6.2, 3.2],
  ["n0_lounge_in", 0, -9.8, 3.3],
  ["n0_wcorr", 0, -4.5, -0.6],
  ["n0_bg_out", 0, -6.15, -1.2],
  ["n0_bg_in", 0, -6.15, -3.0],
  ["n0_e", 0, 3.0, 2.2],
  ["n0_sec_out", 0, 6.8, 2.9],
  ["n0_sec_in", 0, 6.8, 4.6],
  ["n0_sec_mid", 0, 9.0, 4.6],
  ["n0_stair_app", 0, 4.4, -1.4],
  ["n0_stair_foot", 0, 3.4, -2.3],
  ["n0_ops_in", 0, 6.4, -3.2],
  ["n0_ops_e", 0, 9.0, -3.2],
  // N1
  ["n1_stair_top", 1, -2.2, -2.3],
  ["n1_landing", 1, -3.2, -2.3],
  ["n1_sofa_front", 1, -4.4, -1.0],
  ["n1_bw", 1, -3.2, -4.2],
  ["n1_shared", 1, -7.2, -4.2],
  ["n1_bm", 1, 0.8, -4.0],
  ["n1_dev_w", 1, 3.3, -4.3],
  ["n1_dev_m", 1, 5.8, -4.3],
  ["n1_dev_e", 1, 8.3, -4.3],
  ["n1_dev_ee", 1, 10.6, -4.3],
  ["n1_wing", 1, 6.9, -1.4],
  ["n1_wing_e", 1, 9.6, -1.4],
  ["n1_s2_side", 1, 9.6, 2.7],
  ["n1_s2_foot", 1, 10.6, 2.7],
  // N2
  ["n2_s2_top", 2, 10.6, -3.5],
  ["n2_landing", 2, 10.6, -4.5],
  ["n2_lounge", 2, 8.0, -5.0],
  ["n2_mid", 2, 4.0, -4.6],
  ["n2_pd", 2, 2.0, -4.6],
  ["n2_po", 2, -1.4, -4.6],
  ["n2_west", 2, -4.2, -4.6],
  ["n2_strat", 2, -6.9, -4.7],
  ["n2_meet_in", 2, -6.9, -3.2],
  ["n2_meet_e", 2, -5.6, -1.7],
  ["n2_meet_se", 2, -6.2, -0.1],
];

const HUB_LINKS: Array<[string, string, LinkKind?]> = [
  ["n0_door", "n0_lobby"],
  ["n0_lobby", "n0_center"],
  ["n0_center", "n0_w"],
  ["n0_center", "n0_e"],
  ["n0_w", "n0_lounge"],
  ["n0_lounge", "n0_lounge_in"],
  ["n0_w", "n0_wcorr"],
  ["n0_wcorr", "n0_bg_out"],
  ["n0_bg_out", "n0_bg_in"],
  ["n0_e", "n0_sec_out"],
  ["n0_sec_out", "n0_sec_in"],
  ["n0_sec_in", "n0_sec_mid"],
  ["n0_e", "n0_stair_app"],
  ["n0_stair_app", "n0_stair_foot"],
  ["n0_stair_app", "n0_ops_in"],
  ["n0_ops_in", "n0_ops_e"],
  ["n0_stair_foot", "n1_stair_top", "stair"],
  ["n1_stair_top", "n1_landing"],
  ["n1_landing", "n1_sofa_front"],
  ["n1_landing", "n1_bw"],
  ["n1_bw", "n1_shared"],
  ["n1_bw", "n1_bm"],
  ["n1_bm", "n1_dev_w"],
  ["n1_dev_w", "n1_dev_m"],
  ["n1_dev_m", "n1_dev_e"],
  ["n1_dev_e", "n1_dev_ee"],
  ["n1_dev_m", "n1_wing"],
  ["n1_wing", "n1_wing_e"],
  ["n1_dev_e", "n1_wing_e"],
  ["n1_wing_e", "n1_s2_side"],
  ["n1_s2_side", "n1_s2_foot"],
  ["n1_s2_foot", "n2_s2_top", "stair"],
  ["n2_s2_top", "n2_landing"],
  ["n2_landing", "n2_lounge"],
  ["n2_lounge", "n2_mid"],
  ["n2_mid", "n2_pd"],
  ["n2_pd", "n2_po"],
  ["n2_po", "n2_west"],
  ["n2_west", "n2_strat"],
  ["n2_strat", "n2_meet_in"],
  ["n2_meet_in", "n2_meet_e"],
  ["n2_meet_e", "n2_meet_se"],
];

// ----- desks and seats -------------------------------------------------------------

/**
 * A desk: its centre and the way its user faces (`yaw`, 0 = toward +z). The
 * monitor stands on the far side, its screen toward the user; the chair, the
 * spot beside it (where a colleague pairs) and the spot behind it (where its
 * user stands up to think) derive from it.
 */
export interface DeskDef {
  id: string;
  room: RoomId;
  floor: FloorId;
  position: Vec2;
  yaw: number;
  monitors: 1 | 2;
  /** The agent whose home seat it is; an unowned desk stays empty. */
  owner?: HqRole;
  /** The hub its seats join the graph through. */
  hub: string;
  /** A wider top for the Boss. */
  wide?: boolean;
  /** A colleague can stand beside it to pair. */
  pairing?: boolean;
}

export const DESKS: readonly DeskDef[] = [
  { id: "sec_1", room: "security", floor: 0, position: [7.6, 6.2], yaw: Math.PI, monitors: 1, owner: "ciso", hub: "n0_sec_in" },
  { id: "sec_2", room: "security", floor: 0, position: [10.2, 6.2], yaw: Math.PI, monitors: 1, owner: "dpo", hub: "n0_sec_mid" },
  { id: "ops_1", room: "operations", floor: 0, position: [7.0, -5.2], yaw: Math.PI, monitors: 2, owner: "release_manager", hub: "n0_ops_in", pairing: true },
  { id: "ops_2", room: "operations", floor: 0, position: [9.8, -5.2], yaw: Math.PI, monitors: 2, owner: "merge", hub: "n0_ops_e" },
  { id: "dev_1", room: "development", floor: 1, position: [4.5, -6.2], yaw: Math.PI, monitors: 2, owner: "architect", hub: "n1_dev_m" },
  { id: "dev_2", room: "development", floor: 1, position: [7.0, -6.2], yaw: Math.PI, monitors: 2, owner: "developer", hub: "n1_dev_e", pairing: true },
  { id: "dev_3", room: "development", floor: 1, position: [9.5, -6.2], yaw: Math.PI, monitors: 2, hub: "n1_dev_ee" },
  { id: "qa_1", room: "qa", floor: 1, position: [5.6, 0.8], yaw: Math.PI, monitors: 1, owner: "qa", hub: "n1_wing" },
  { id: "qa_2", room: "qa", floor: 1, position: [8.3, 0.8], yaw: Math.PI, monitors: 2, owner: "code_review", hub: "n1_wing_e", pairing: true },
  { id: "boss", room: "strategy", floor: 2, position: [-9.0, -6.4], yaw: Math.PI, monitors: 1, owner: "coordinator", hub: "n2_strat", wide: true },
  { id: "prod_1", room: "product", floor: 2, position: [-2.6, -6.3], yaw: Math.PI, monitors: 1, owner: "product_owner", hub: "n2_po" },
  { id: "prod_2", room: "product", floor: 2, position: [0.9, -6.3], yaw: Math.PI, monitors: 2, owner: "product_design", hub: "n2_pd", pairing: true },
];

/** How an agent uses a seat once there. */
export type SeatKind = "desk" | "meeting" | "sofa" | "stool" | "stand";

/** What a seat is for: an agent's own place, a meeting, pairing at a colleague's desk, a break. */
export type SeatGroup = "home" | "stand" | "meeting" | "pairing" | "break";

export interface SeatDef {
  id: string;
  room: RoomId;
  floor: FloorId;
  /** Where the agent's feet are (seated: the front edge of the seat). */
  position: Vec2;
  /** The way the agent faces once there. */
  yaw: number;
  kind: SeatKind;
  group: SeatGroup;
  /** The hub (or approach node) it joins the graph through. */
  via: string;
  /** For a home or stand seat, whose it is; for a pairing spot, whose desk it stands by. */
  owner?: HqRole;
  /** A chair is drawn there (meeting and round-table seats). */
  chair?: boolean;
  /** The desk it belongs to. */
  desk?: string;
}

const forward = (yaw: number): Vec2 => [Math.sin(yaw), Math.cos(yaw)];
const add = (a: Vec2, b: Vec2, k = 1): Vec2 => [round(a[0] + b[0] * k), round(a[1] + b[1] * k)];
const round = (value: number) => Math.round(value * 1000) / 1000;
/** The yaw that faces from `from` toward `to`. */
export function yawToward(from: Vec2, to: Vec2): number {
  return Math.atan2(to[0] - from[0], to[1] - from[1]);
}

/** The chair, approach, stand and pairing spots of a desk. */
export function deskSpots(desk: DeskDef) {
  const ahead = forward(desk.yaw);
  // Across the desk, toward the user's left when seated.
  const side: Vec2 = [Math.cos(desk.yaw), -Math.sin(desk.yaw)];
  const chair = add(desk.position, ahead, -0.75);
  const approach = add(chair, side, -1.05);
  const stand = add(desk.position, ahead, -1.3);
  const pair = add(add(desk.position, side, 1.2), ahead, -0.35);
  const monitor = add(desk.position, ahead, 0.2);
  return { chair, approach, stand, pair, monitor };
}

function seat(id: string, room: RoomId, floor: FloorId, position: Vec2, yaw: number, kind: SeatKind, group: SeatGroup, via: string, extra: Partial<SeatDef> = {}): SeatDef {
  return { id, room, floor, position, yaw, kind, group, via, ...extra };
}

const MEETING_TABLE: Vec2 = [-8.6, -1.7];
const ROUND_TABLE: Vec2 = [-8.5, -5.0];

function roundTableSeat(id: string, angle: number, group: SeatGroup, owner?: HqRole): SeatDef {
  const position: Vec2 = [round(ROUND_TABLE[0] + 1.15 * Math.sin(angle)), round(ROUND_TABLE[1] + 1.15 * Math.cos(angle))];
  return seat(id, "business", 0, position, yawToward(position, ROUND_TABLE), "meeting", group, "n0_bg_in", { chair: true, owner });
}

const FREE_SEATS: SeatDef[] = [
  // The Explorer's sofa in the Exploration lounge, and its two other places.
  seat("lounge0_sofa_1", "exploration", 0, [-10.5, 3.6], Math.PI / 2, "sofa", "break", "n0_lounge_in"),
  seat("lounge0_sofa_2", "exploration", 0, [-10.5, 4.5], Math.PI / 2, "sofa", "home", "n0_lounge_in", { owner: "explorer" }),
  seat("lounge0_sofa_3", "exploration", 0, [-10.5, 5.4], Math.PI / 2, "sofa", "break", "n0_lounge_in"),
  seat("explorer_stand", "exploration", 0, [-8.4, 3.3], -Math.PI / 2, "stand", "stand", "n0_lounge_in", { owner: "explorer" }),
  seat("whiteboard0", "exploration", 0, [-7.0, 2.1], Math.PI, "stand", "break", "n0_lounge"),
  // Atrium benches, either side of the tree.
  seat("bench_w", "atrium", 0, [-1.55, 0.3], Math.PI / 2, "sofa", "break", "n0_center"),
  seat("bench_e", "atrium", 0, [1.55, 0.3], -Math.PI / 2, "sofa", "break", "n0_center"),
  // The Business Coach's round table.
  roundTableSeat("bg_1", 0, "home", "business_coach"),
  roundTableSeat("bg_2", Math.PI / 2, "meeting"),
  roundTableSeat("bg_3", -Math.PI / 2, "meeting"),
  seat("business_coach_stand", "business", 0, [-6.9, -3.6], -Math.PI / 2, "stand", "stand", "n0_bg_in", { owner: "business_coach" }),
  // N1 shared space: high table, sofa over the atrium.
  seat("high_1", "shared", 1, [-8.0, -5.3], Math.PI, "stand", "break", "n1_shared"),
  seat("high_2", "shared", 1, [-7.3, -6.0], -Math.PI / 2, "stand", "break", "n1_shared"),
  seat("sofa1_1", "shared", 1, [-5.15, -1.45], Math.PI / 2, "sofa", "break", "n1_sofa_front"),
  seat("sofa1_2", "shared", 1, [-5.15, -0.55], Math.PI / 2, "sofa", "break", "n1_sofa_front"),
  // N2 lounge sofa.
  seat("lounge2_1", "lounge", 2, [7.4, -7.05], 0, "sofa", "break", "n2_lounge"),
  seat("lounge2_2", "lounge", 2, [8.6, -7.05], 0, "sofa", "break", "n2_lounge"),
  // The meeting room: three chairs along each side of the table.
  ...[-1.1, 0, 1.1].flatMap((dx, index) => [
    seat(`meet_${index + 1}`, "meeting", 2, [round(MEETING_TABLE[0] + dx), -2.75], 0, "meeting", "meeting", "n2_meet_in", { chair: true }),
    seat(`meet_${index + 4}`, "meeting", 2, [round(MEETING_TABLE[0] + dx), -0.65], Math.PI, "meeting", "meeting", "n2_meet_se", { chair: true }),
  ]),
];

function deskSeats(desk: DeskDef): { seats: SeatDef[]; approach: NavNode } {
  const spots = deskSpots(desk);
  const approach: NavNode = { id: `${desk.id}:approach`, floor: desk.floor, position: [spots.approach[0], FLOOR_Y[desk.floor], spots.approach[1]] };
  const seats: SeatDef[] = [];
  seats.push(seat(`${desk.id}:seat`, desk.room, desk.floor, spots.chair, desk.yaw, "desk", desk.owner ? "home" : "break", approach.id, { owner: desk.owner, desk: desk.id }));
  if (desk.owner) seats.push(seat(`${desk.id}:stand`, desk.room, desk.floor, spots.stand, desk.yaw, "stand", "stand", approach.id, { owner: desk.owner, desk: desk.id }));
  if (desk.pairing) seats.push(seat(`${desk.id}:pair`, desk.room, desk.floor, spots.pair, yawToward(spots.pair, spots.monitor), "stand", "pairing", desk.hub, { owner: desk.owner, desk: desk.id }));
  return { seats, approach };
}

const DESK_SEATS = DESKS.map(deskSeats);

export const SEATS: readonly SeatDef[] = [...DESK_SEATS.flatMap((entry) => entry.seats), ...FREE_SEATS];

export function seatById(id: string): SeatDef | undefined {
  return SEATS.find((candidate) => candidate.id === id);
}

/** An agent's own seat: at its desk, on its sofa, at its table. */
export function homeSeat(role: HqRole): SeatDef {
  return SEATS.find((candidate) => candidate.group === "home" && candidate.owner === role)!;
}

/** Where an agent stands up at home (to think, or while it waits). */
export function standSeat(role: HqRole): SeatDef {
  return SEATS.find((candidate) => candidate.group === "stand" && candidate.owner === role) ?? homeSeat(role);
}

/** The spot beside `role`'s desk where a colleague pairs with it, if its desk has one. */
export function pairingSeat(role: HqRole): SeatDef | undefined {
  return SEATS.find((candidate) => candidate.group === "pairing" && candidate.owner === role);
}

export const NAV_NODES: readonly NavNode[] = [
  ...HUBS.map(([id, floor, x, z]): NavNode => ({ id, floor, position: [x, FLOOR_Y[floor], z] })),
  ...DESK_SEATS.map((entry) => entry.approach),
  ...SEATS.map((candidate): NavNode => ({ id: candidate.id, floor: candidate.floor, position: [candidate.position[0], FLOOR_Y[candidate.floor], candidate.position[1]] })),
];

export const NAV_LINKS: readonly NavLink[] = [
  ...HUB_LINKS.map(([from, to, kind]): NavLink => ({ from, to, kind: kind ?? "walk" })),
  ...DESKS.map((desk): NavLink => ({ from: desk.hub, to: `${desk.id}:approach`, kind: "walk" })),
  ...SEATS.map((candidate): NavLink => ({ from: candidate.via, to: candidate.id, kind: "walk" })),
];

// ----- architecture and furniture ---------------------------------------------------

/** A straight segment on a floor: from (x0, z0) to (x1, z1). */
export interface Segment {
  floor: FloorId;
  from: Vec2;
  to: Vec2;
}

const seg = (floor: FloorId, x0: number, z0: number, x1: number, z1: number): Segment => ({ floor, from: [x0, z0], to: [x1, z1] });

/** Glass balustrades along the open slab edges; warm light strips run under the same edges. */
export const RAILS: readonly Segment[] = [
  seg(1, -2.2, -3, 4, -3),
  seg(1, -4, -1.6, -2.2, -1.6),
  seg(1, -4, -1.6, -4, 0),
  seg(1, -12, 0, -4, 0),
  seg(1, 4, -3, 4, 3),
  seg(1, 4, 3, 10, 3),
  seg(1, 11.2, 3, 12, 3),
  seg(1, 12, -8, 12, 3),
  seg(2, -5, -4, 10, -4),
  seg(2, 11.2, -4, 12, -4),
  seg(2, 12, -8, 12, -4),
];

/** Glass partitions with metal mullions; a door is a gap between two segments. */
export const GLASS_WALLS: readonly Segment[] = [
  // Security & Compliance office, door toward the atrium.
  seg(0, 5.2, 3.6, 5.2, 8),
  seg(0, 5.2, 3.6, 6.3, 3.6),
  seg(0, 7.3, 3.6, 12, 3.6),
  // Business & Growth, door on the corridor.
  seg(0, -12, -2, -6.7, -2),
  seg(0, -5.6, -2, -5, -2),
  seg(0, -5, -8, -5, -2),
  // The entrance facade, glass doors in the middle.
  seg(0, -4, 8, -1.1, 8),
  seg(0, 1.1, 8, 4, 8),
  // The Meeting Room on N2, door toward Strategy.
  seg(2, -12, -4, -7.4, -4),
  seg(2, -6.4, -4, -5, -4),
  seg(2, -5, -4, -5, 0.6),
  seg(2, -5, 0.6, -12, 0.6),
];

export interface StairDef {
  id: string;
  from: Vec3;
  to: Vec3;
  width: number;
}

export const STAIRS: readonly StairDef[] = [
  { id: "atrium", from: [3.4, 0, -2.3], to: [-2.2, 3.4, -2.3], width: 1.2 },
  { id: "wing", from: [10.6, 3.4, 2.4], to: [10.6, 6.8, -3.5], width: 1.1 },
];

/** A room's sign: its name and a simple icon, on a wall or a partition. */
export type SignIcon = "compass" | "chart" | "shield" | "rocket" | "code" | "check" | "people" | "target" | "pen" | "coffee" | "door";

export interface SignDef {
  text: string;
  icon: SignIcon;
  position: Vec3;
  yaw: number;
  width: number;
}

export const SIGNS: readonly SignDef[] = [
  { text: "Exploration & Ideas", icon: "compass", position: [-11.94, 2.3, 2.6], yaw: Math.PI / 2, width: 2.2 },
  { text: "Business & Growth", icon: "chart", position: [-11.94, 2.2, -4.0], yaw: Math.PI / 2, width: 2.0 },
  { text: "Security & Compliance", icon: "shield", position: [8.6, 2.75, 3.62], yaw: 0, width: 2.2 },
  { text: "Operations & Release", icon: "rocket", position: [10.6, 2.5, -7.94], yaw: 0, width: 2.0 },
  { text: "Reception", icon: "door", position: [2.4, 1.55, 6.1], yaw: Math.PI / 2, width: 1.3 },
  { text: "Development", icon: "code", position: [5.5, 5.9, -7.94], yaw: 0, width: 2.0 },
  { text: "QA & Code Review", icon: "check", position: [4.56, 4.3, -1.2], yaw: Math.PI / 2, width: 1.6 },
  { text: "Shared space", icon: "coffee", position: [-11.94, 5.7, -4.6], yaw: Math.PI / 2, width: 1.8 },
  { text: "Strategy", icon: "target", position: [-11.94, 9.0, -6.0], yaw: Math.PI / 2, width: 1.6 },
  { text: "Meeting Room", icon: "people", position: [-5.04, 9.25, -2.2], yaw: Math.PI / 2, width: 1.7 },
  { text: "Product & Design", icon: "pen", position: [-0.9, 8.3, -7.94], yaw: 0, width: 2.0 },
  { text: "Lounge", icon: "coffee", position: [8.0, 8.6, -7.94], yaw: 0, width: 1.4 },
];

/** The big "Kairen" letters on the back wall, above N2. */
export const BRAND_SIGN = { text: "Kairen", position: [3.2, 9.45, -7.93] as Vec3, width: 4.6 };

export type FurnitureDef =
  | { kind: "sofa"; floor: FloorId; position: Vec2; yaw: number; length: number }
  | { kind: "coffeeTable"; floor: FloorId; position: Vec2; size: Vec2 }
  | { kind: "roundTable"; floor: FloorId; position: Vec2; radius: number }
  | { kind: "meetingTable"; floor: FloorId; position: Vec2; size: Vec2 }
  | { kind: "highTable"; floor: FloorId; position: Vec2; radius: number }
  | { kind: "stool"; floor: FloorId; position: Vec2 }
  | { kind: "bench"; floor: FloorId; position: Vec2; yaw: number; length: number }
  | { kind: "reception"; floor: FloorId; position: Vec2; yaw: number }
  | { kind: "plant"; floor: FloorId; position: Vec2; size: number }
  | { kind: "tree"; floor: FloorId; position: Vec2 }
  | { kind: "pendant"; floor: FloorId; position: Vec2; height: number; drop: number }
  | { kind: "beam"; floor: FloorId; from: Vec2; to: Vec2; height: number }
  | { kind: "whiteboard"; floor: FloorId; position: Vec2; yaw: number; width: number; wall?: boolean }
  | { kind: "screen"; floor: FloorId; position: Vec3; yaw: number; size: Vec2 }
  | { kind: "partition"; floor: FloorId; from: Vec2; to: Vec2; height: number };

export const FURNITURE: readonly FurnitureDef[] = [
  // N0 — entrance and atrium
  { kind: "reception", floor: 0, position: [2.4, 5.4], yaw: -Math.PI / 2 },
  { kind: "tree", floor: 0, position: [0, 0.3] },
  { kind: "bench", floor: 0, position: [-1.75, 0.3], yaw: Math.PI / 2, length: 1.8 },
  { kind: "bench", floor: 0, position: [1.75, 0.3], yaw: -Math.PI / 2, length: 1.8 },
  { kind: "plant", floor: 0, position: [-3.4, 7.3], size: 0.9 },
  { kind: "plant", floor: 0, position: [3.5, 7.3], size: 0.8 },
  // N0 — Exploration & Ideas lounge: an L sofa, a coffee table, a whiteboard, pendants on a steel beam
  { kind: "sofa", floor: 0, position: [-10.75, 4.5], yaw: Math.PI / 2, length: 3.0 },
  { kind: "sofa", floor: 0, position: [-9.3, 6.75], yaw: Math.PI, length: 2.2 },
  { kind: "coffeeTable", floor: 0, position: [-9.0, 4.6], size: [1.1, 0.7] },
  { kind: "whiteboard", floor: 0, position: [-7.0, 1.4], yaw: 0, width: 1.8 },
  { kind: "beam", floor: 0, from: [-12, 4.6], to: [-5.5, 4.6], height: 3.3 },
  { kind: "pendant", floor: 0, position: [-9.6, 4.6], height: 3.3, drop: 1.15 },
  { kind: "pendant", floor: 0, position: [-8.4, 4.6], height: 3.3, drop: 1.15 },
  { kind: "plant", floor: 0, position: [-11.4, 7.4], size: 1.0 },
  // N0 — Business & Growth
  { kind: "roundTable", floor: 0, position: [-8.5, -5.0], radius: 0.75 },
  { kind: "plant", floor: 0, position: [-11.4, -7.4], size: 0.9 },
  { kind: "screen", floor: 0, position: [-8.5, 1.75, -7.94], yaw: 0, size: [2.0, 1.1] },
  // N0 — Security & Compliance
  { kind: "plant", floor: 0, position: [11.5, 4.1], size: 0.7 },
  // N0 — Operations & Release: the release board
  { kind: "screen", floor: 0, position: [8.4, 1.85, -7.94], yaw: 0, size: [3.2, 1.6] },
  { kind: "plant", floor: 0, position: [5.5, -7.4], size: 0.8 },
  // N1 — Development and QA
  { kind: "plant", floor: 1, position: [2.6, -7.4], size: 0.8 },
  { kind: "partition", floor: 1, from: [4.5, -2.2], to: [4.5, -0.2], height: 1.2 },
  { kind: "plant", floor: 1, position: [4.5, 2.5], size: 0.6 },
  // N1 — Shared space
  { kind: "highTable", floor: 1, position: [-8.0, -6.0], radius: 0.5 },
  { kind: "stool", floor: 1, position: [-8.7, -6.0] },
  { kind: "stool", floor: 1, position: [-8.0, -6.7] },
  { kind: "sofa", floor: 1, position: [-5.4, -1.0], yaw: Math.PI / 2, length: 1.9 },
  { kind: "plant", floor: 1, position: [-11.4, -0.5], size: 0.8 },
  { kind: "plant", floor: 1, position: [-3.6, -7.4], size: 0.7 },
  // N2 — Strategy
  { kind: "whiteboard", floor: 2, position: [-6.6, -7.93], yaw: 0, width: 2.0, wall: true },
  { kind: "plant", floor: 2, position: [-11.4, -7.4], size: 0.9 },
  // N2 — Meeting Room
  { kind: "meetingTable", floor: 2, position: MEETING_TABLE, size: [3.2, 1.3] },
  { kind: "screen", floor: 2, position: [-11.94, 8.35, -1.7], yaw: Math.PI / 2, size: [2.4, 1.3] },
  { kind: "plant", floor: 2, position: [-11.4, 0.1], size: 0.7 },
  // N2 — Product & Design
  { kind: "whiteboard", floor: 2, position: [3.0, -7.93], yaw: 0, width: 1.6, wall: true },
  // N2 — Lounge
  { kind: "sofa", floor: 2, position: [8.0, -7.35], yaw: 0, length: 2.6 },
  { kind: "sofa", floor: 2, position: [10.9, -5.9], yaw: -Math.PI / 2, length: 1.8 },
  { kind: "coffeeTable", floor: 2, position: [8.4, -5.9], size: [1.0, 0.6] },
  { kind: "plant", floor: 2, position: [5.0, -7.4], size: 0.8 },
];

/** A few warm point lights, one per main space. */
export const LAMPS: readonly Vec3[] = [
  [0, 3.0, 1.5],
  [-8.8, 2.6, 4.6],
  [8.5, 2.6, -5],
  [7, 6.1, -5.5],
  [-8.6, 9.4, -1.7],
  [-1, 9.6, -6],
];

// ----- camera ------------------------------------------------------------------------

export const CAMERA = {
  /** Where the overview looks. */
  target: [0.5, 3, -0.8] as Vec3,
  /** The camera's offset from what it looks at: in from the front right, above. */
  offset: [26, 22, 30] as Vec3,
  /** The overview frames this many metres across the narrower screen side. */
  overviewSpan: 30,
  flySeconds: 0.9,
};

/** The floors shown: everything, the lower two, the ground floor. */
export type FloorFilter = "all" | "n0n1" | "n0";

export const FLOOR_FILTERS: ReadonlyArray<{ id: FloorFilter; label: string; top: FloorId }> = [
  { id: "all", label: "All", top: 2 },
  { id: "n0n1", label: "N0–N1", top: 1 },
  { id: "n0", label: "N0", top: 0 },
];

/** The floor an agent or a point at height `y` stands on. */
export function floorAt(y: number): FloorId {
  return y >= FLOOR_Y[2] - 0.5 ? 2 : y >= FLOOR_Y[1] - 0.5 ? 1 : 0;
}

/** The room holding a point of a floor, if any. */
export function roomAt(floor: FloorId, x: number, z: number): RoomDef | undefined {
  return ROOMS.find((room) => room.floor === floor && x >= room.rect.x[0] && x <= room.rect.x[1] && z >= room.rect.z[0] && z <= room.rect.z[1]);
}
