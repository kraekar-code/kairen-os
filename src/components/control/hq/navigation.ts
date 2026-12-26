import { NAV_LINKS, NAV_NODES, type LinkKind, type NavLink, type NavNode, type Vec3 } from "./config";

/**
 * Walking around HQ: the graph of nodes and links from the config, shortest
 * paths by breadth-first search, and a walker that moves along a path at a
 * steady pace (slower on stairs), turning toward where it goes.
 */

/** Metres per second on the flat, and on a stair. */
export const WALK_SPEED = 1.3;
export const STAIR_SPEED = 0.85;

export interface NavGraph {
  nodes: ReadonlyMap<string, NavNode>;
  /** Each node's neighbours, with the kind of link to them. */
  edges: ReadonlyMap<string, ReadonlyArray<{ to: string; kind: LinkKind }>>;
}

export function buildGraph(nodes: readonly NavNode[] = NAV_NODES, links: readonly NavLink[] = NAV_LINKS): NavGraph {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges = new Map<string, Array<{ to: string; kind: LinkKind }>>(nodes.map((node) => [node.id, []]));
  for (const link of links) {
    if (!byId.has(link.from) || !byId.has(link.to)) throw new Error(`HQ link ${link.from} → ${link.to} names a node that does not exist`);
    edges.get(link.from)!.push({ to: link.to, kind: link.kind });
    edges.get(link.to)!.push({ to: link.from, kind: link.kind });
  }
  return { nodes: byId, edges };
}

let shared: NavGraph | undefined;

/** The building's graph, built once. */
export function hqGraph(): NavGraph {
  shared ??= buildGraph();
  return shared;
}

/** The fewest-links path from `from` to `to`, both included; empty when `to` cannot be reached. */
export function findPath(graph: NavGraph, from: string, to: string): string[] {
  if (from === to) return [from];
  const previous = new Map<string, string>([[from, from]]);
  const queue = [from];
  while (queue.length) {
    const current = queue.shift()!;
    for (const { to: next } of graph.edges.get(current) ?? []) {
      if (previous.has(next)) continue;
      previous.set(next, current);
      if (next === to) {
        const path = [to];
        let step = to;
        while (step !== from) {
          step = previous.get(step)!;
          path.unshift(step);
        }
        return path;
      }
      queue.push(next);
    }
  }
  return [];
}

export function linkKind(graph: NavGraph, from: string, to: string): LinkKind {
  return graph.edges.get(from)?.find((edge) => edge.to === to)?.kind ?? "walk";
}

/** Someone walking a path: where they are, which node they head for next. */
export interface Walker {
  position: Vec3;
  yaw: number;
  /** The nodes still ahead, the next one first; empty once arrived. */
  path: string[];
  /** The last node reached (or started from). */
  at: string;
}

/**
 * Moves `walker` along its path for `dt` seconds; returns true while it is
 * still walking. It turns toward the next node as it goes.
 */
export function stepWalker(graph: NavGraph, walker: Walker, dt: number): boolean {
  let budget = dt;
  while (budget > 0 && walker.path.length) {
    const next = graph.nodes.get(walker.path[0])!;
    const kind = linkKind(graph, walker.at, next.id);
    const speed = kind === "stair" ? STAIR_SPEED : WALK_SPEED;
    const [dx, dy, dz] = [next.position[0] - walker.position[0], next.position[1] - walker.position[1], next.position[2] - walker.position[2]];
    const distance = Math.hypot(dx, dy, dz);
    if (Math.hypot(dx, dz) > 1e-3) walker.yaw = Math.atan2(dx, dz);
    const reach = speed * budget;
    if (reach >= distance) {
      walker.position = [...next.position];
      walker.at = next.id;
      walker.path.shift();
      budget -= distance / speed;
    } else {
      const k = reach / distance;
      walker.position = [walker.position[0] + dx * k, walker.position[1] + dy * k, walker.position[2] + dz * k];
      budget = 0;
    }
  }
  return walker.path.length > 0;
}

/**
 * Sends a walker somewhere else. Mid-walk, it first finishes the link it is
 * on (its next node), then follows the shortest path from there.
 */
export function routeWalker(graph: NavGraph, walker: Walker, destination: string): void {
  const from = walker.path[0] ?? walker.at;
  const path = findPath(graph, from, destination);
  if (!path.length) return;
  walker.path = walker.path.length ? path : path.slice(1);
}

/** The shortest angle from `from` to `to`, in (-π, π]. */
export function angleDelta(from: number, to: number): number {
  let delta = (to - from) % (2 * Math.PI);
  if (delta > Math.PI) delta -= 2 * Math.PI;
  if (delta <= -Math.PI) delta += 2 * Math.PI;
  return delta;
}
