"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { branchesAt, branchEventText, compressedScale, type BranchAt, type BranchMapData, type BranchState } from "@/lib/control-plane/branch-map";
import { buttonClass, EmptyState, relativeTime, StatusToneBadge, type StatusTone } from "./ui";

/**
 * The branch map (lib/control-plane/branch-map.ts): one line per project, the
 * branches of its repository leaving `main` and merging back, on a timeline
 * whose idle stretches are squeezed. It sits on the page, with no panel behind
 * it. It refreshes while on screen and animates only what a new event added;
 * the slider or a drag travels back in time.
 */

const POLL_MS = 15_000;
const HOUR = 3_600_000;
const LABEL_W = 128;
const RIGHT = 56;

const COLOR: Record<BranchState, string> = {
  running: "var(--accent)",
  waiting: "var(--warning)",
  conflict: "var(--danger)",
  merged: "var(--success)",
  closed: "var(--surface-border-strong)",
};
const LABEL: Record<BranchState, [StatusTone, string]> = {
  running: ["in_progress", "Running"],
  waiting: ["warning", "Your turn"],
  conflict: ["failed", "Conflict"],
  merged: ["success", "Merged"],
  closed: ["pending", "Closed"],
};

export const DEFAULT_ZOOM = 1.8;

/** How much the zoom scales the height, the points and the lines: 1 at the default zoom, growing with it. */
export function zoomScale(zoom: number): number {
  return Math.min(4, Math.max(0.6, zoom / DEFAULT_ZOOM));
}

const keyOf = (branch: { projectId: string; name: string }) => `${branch.projectId}\u0000${branch.name}`;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const subscribeReducedMotion = (onChange: () => void) => {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};


const hashOf = (text: string) => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7);


function formatTime(ms: number): string {
  return new Date(ms).toLocaleString("en", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}

/** A vertical slot per branch, stable over time: the nearest free one above or below `main` while it is open. */
function assignSlots(branches: BranchAt[], maxSlot: number, now: number): Map<string, number> {
  const order = [1, -1, 2, -2, 3, -3, 4, -4].filter((slot) => Math.abs(slot) <= maxSlot);
  const slots = new Map<string, number>();
  const placed: { projectId: string; from: number; to: number; slot: number }[] = [];
  for (const branch of [...branches].sort((a, b) => a.openedAt.localeCompare(b.openedAt))) {
    const from = Date.parse(branch.openedAt);
    const to = branch.endedAt ? Date.parse(branch.endedAt) : now;
    const busy = placed.filter((other) => other.projectId === branch.branch.projectId && other.from <= to && from <= other.to).map((other) => other.slot);
    const slot = order.find((candidate) => !busy.includes(candidate)) ?? order[placed.length % order.length];
    placed.push({ projectId: branch.branch.projectId, from, to, slot });
    slots.set(keyOf(branch.branch), slot);
  }
  return slots;
}

/** `refresh` reads the map again (a server action); `slug` marks a single project's map. */
export function BranchMap({ initial, refresh, slug }: { initial: BranchMapData; refresh?: () => Promise<BranchMapData>; slug?: string }) {
  const [data, setData] = useState(initial);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<number | null>(null);
  const [focus, setFocus] = useState<string>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const still = useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION).matches, () => false);
  const known = useRef(new Set(initial.events.map((event) => event.id)));

  // Refresh while on screen; the events not seen before are the ones that animate.
  useEffect(() => {
    let timer: number;
    let clear: number;
    const tick = async () => {
      if (document.visibilityState === "visible") {
        try {
          if (!refresh) return;
          const next = await refresh();
          const added = next.events.filter((event) => !known.current.has(event.id)).map((event) => event.id);
          for (const id of added) known.current.add(id);
          setData(next);
          if (added.length) {
            setFresh(new Set(added));
            window.clearTimeout(clear);
            clear = window.setTimeout(() => setFresh(new Set()), 2_500);
          }
        } catch {
          // The next tick tries again.
        }
      }
      timer = window.setTimeout(tick, POLL_MS);
    };
    timer = window.setTimeout(tick, POLL_MS);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(clear);
    };
  }, [refresh]);

  const now = Date.parse(data.now);
  const time = cursor ?? now;
  const projects = focus === "all" ? data.projects : data.projects.filter((project) => project.id === focus);
  const shown = useMemo(() => new Set(projects.map((project) => project.id)), [projects]);
  const events = useMemo(() => data.events.filter((event) => shown.has(event.projectId)), [data.events, shown]);
  const scoped = useMemo(() => ({ ...data, events, branches: data.branches.filter((branch) => shown.has(branch.projectId)) }), [data, events, shown]);
  const all = useMemo(() => branchesAt(scoped, data.now), [scoped, data.now]);
  const atTime = useMemo(() => new Map(branchesAt(scoped, new Date(time).toISOString()).map((branch) => [keyOf(branch.branch), branch])), [scoped, time]);
  const single = projects.length === 1;
  const maxSlot = single ? 5 : 3;
  const slots = useMemo(() => assignSlots(all, maxSlot, now), [all, maxSlot, now]);
  const start = events.length ? Math.min(Date.parse(events[0].at), now - HOUR) : now - 24 * HOUR;
  const [available, setAvailable] = useState(0);
  // Pinch (or ctrl + wheel) zooms around the pointer; a two-finger swipe pans natively.
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const anchor = useRef<{ time: number; offset: number } | null>(null);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setAvailable(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = useMemo(() => {
    const times = events.map((event) => Date.parse(event.at));
    const options = { start, end: now, left: 12, pxPerHour: (single ? 72 : 48) * zoom, idleMs: 2 * HOUR, idlePx: 44 };
    const base = compressedScale(times, options);
    // A short history stretches to the width there is.
    const active = base.segments.filter((segment) => !segment.idle).reduce((sum, segment) => sum + segment.x1 - segment.x0, 0);
    const room = available - RIGHT - base.width;
    return room > 0 && active > 0 ? compressedScale(times, { ...options, pxPerHour: options.pxPerHour * (1 + room / active) }) : base;
  }, [events, start, now, single, available, zoom]);
  const k = zoomScale(zoom);
  const baseGap = single ? 10 : 7;
  // Never below two label lines (name + "main · n open").
  const baseLaneH = Math.max(single ? 0 : 38, (maxSlot * 2 + 1) * baseGap + (single ? 12 : 6));
  const gap = baseGap * k;
  const laneH = baseLaneH * k;
  const lanesH = projects.length * laneH + 24;
  const height = lanesH;
  // The frame keeps the default height: a taller chart is clipped, not reflowed.
  const frameH = Math.min(height, projects.length * baseLaneH + 24);
  const width = scale.width + RIGHT;
  const X = scale.x;
  // The lines each merged branch changed, drawn as a bubble on the branch.
  const linesOf = useMemo(() => {
    const lines = new Map<string, { additions: number; deletions: number }>();
    for (const event of events) if (event.kind === "merged" && event.lines) lines.set(keyOf({ projectId: event.projectId, name: event.branch }), event.lines);
    return lines;
  }, [events]);

  // Keep "now", or the moment travelled to, in view; after a zoom, keep the moment under the pointer where it was.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (anchor.current) {
      element.scrollLeft = X(anchor.current.time) - anchor.current.offset;
      anchor.current = null;
      return;
    }
    const x = X(time);
    if (x < element.scrollLeft + 24 || x > element.scrollLeft + element.clientWidth - 24) element.scrollLeft = x - element.clientWidth * 0.75;
  }, [X, time, focus]);

  const timeAt = useRef(scale.time);
  useEffect(() => {
    timeAt.current = scale.time;
  }, [scale]);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const offset = event.clientX - element.getBoundingClientRect().left;
      anchor.current = { time: timeAt.current(element.scrollLeft + offset), offset };
      setZoom((value) => Math.min(8, Math.max(0.2, value * Math.exp(-event.deltaY * 0.01))));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const counts = { open: 0, waiting: 0, conflict: 0, merged: 0 };
  for (const branch of atTime.values()) {
    if (branch.open) counts.open += 1;
    if (branch.state === "waiting") counts.waiting += 1;
    if (branch.state === "conflict") counts.conflict += 1;
    if (branch.state === "merged") counts.merged += 1;
  }
  const chosen = selected ? atTime.get(selected) : undefined;
  const projectOf = (id: string) => data.projects.find((project) => project.id === id);
  const highlight = selected?.startsWith("release:") ? null : selected;
  const releases = useMemo(() => (data.releases ?? []).filter((release) => shown.has(release.projectId) && Date.parse(release.at) <= time), [data.releases, shown, time]);
  const chosenRelease = selected?.startsWith("release:") ? releases.find((release) => `release:${release.id}` === selected) : undefined;

  // A click anywhere but on a branch or its details brings back the whole map.
  useEffect(() => {
    if (selected === null) return;
    const onDown = (event: PointerEvent) => {
      if (!(event.target as Element).closest("[data-branch], [data-branch-detail]")) setSelected(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [selected]);

  // Drag to pan, outside a branch.
  const drag = useRef<{ x: number; left: number } | null>(null);

  if (data.branches.length === 0) {
    return (
      <section aria-labelledby="branch-map-title">
        <h2 id="branch-map-title" className="text-sm font-semibold text-foreground">
          Branches
        </h2>
        <EmptyState title="No branch activity yet">
          Branches show here as soon as a mission starts, or once the repository sends its events: in its GitHub settings, add a webhook to <span className="font-mono">/api/github/webhook</span> with the secret <span className="font-mono">GITHUB_WEBHOOK_SECRET</span>, content type JSON, for branch creation and deletion, pushes and pull requests.
        </EmptyState>
      </section>
    );
  }

  return (
    <section aria-labelledby="branch-map-title" className="min-w-0 space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <h2 id="branch-map-title" className="text-sm font-semibold text-foreground">
            Branches
          </h2>
          <p className="truncate text-xs text-muted-foreground tabular-nums">
            {counts.open} open · {counts.waiting} waiting on you · {counts.conflict} in conflict · {counts.merged} merged
          </p>
        </div>
        <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <span className={cursor === null ? "h-2 w-2 rounded-full bg-success motion-safe:animate-pulse" : "h-2 w-2 rounded-full bg-warning"} aria-hidden="true" />
          {cursor === null ? "Live from GitHub" : "Time travel"}
        </p>
      </div>

      {data.projects.length > 1 && !slug ? (
        <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Projects on the map">
          {[{ id: "all", name: "All projects" }, ...data.projects].map((project) => (
            <button
              key={project.id}
              type="button"
              role="tab"
              aria-selected={focus === project.id}
              onClick={() => {
                setFocus(project.id);
                setSelected(null);
              }}
              className={`whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11 ${focus === project.id ? "border-surface-border-strong bg-surface text-foreground" : "border-surface-border text-muted-foreground hover:text-foreground"}`}
            >
              {project.name}
            </button>
          ))}
        </div>
      ) : null}

      {cursor !== null ? (
        <div role="status" className="flex flex-col gap-2 rounded-xl bg-warning-soft px-3 py-2 text-sm text-warning-strong sm:flex-row sm:items-center sm:justify-between">
          <span suppressHydrationWarning>Showing the branches as they were on {formatTime(cursor)}. New events keep arriving.</span>
          <button type="button" className={buttonClass("secondary", "sm")} onClick={() => setCursor(null)}>
            Back to now
          </button>
        </div>
      ) : null}

      <div className="relative flex overflow-hidden" style={{ height: frameH }} data-testid="branch-map-frame">
        {/* Project names stay put while the timeline scrolls. */}
        <div className="relative shrink-0" style={{ width: LABEL_W, height }} aria-hidden="true">
          {projects.map((project, index) => {
            const y = index * laneH + laneH / 2 + 18;
            const open = [...atTime.values()].filter((branch) => branch.branch.projectId === project.id && branch.open).length;
            return (
              <div key={project.id} className="absolute left-0 right-2 -translate-y-1/2" style={{ top: y }}>
                <p className="truncate text-sm font-semibold text-foreground">{project.name}</p>
                <p className="text-[11px] text-muted-foreground">main · {open} open</p>
              </div>
            );
          })}
        </div>
        <div
          ref={scroller}
          className="branch-map-scroll relative min-w-0 flex-1 cursor-grab overflow-x-auto overflow-y-hidden [scrollbar-width:none] active:cursor-grabbing [&::-webkit-scrollbar]:hidden"
          onPointerDown={(event) => {
            if ((event.target as Element).closest("[data-branch]")) return;
            drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft };
          }}
          onPointerMove={(event) => {
            if (drag.current) event.currentTarget.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerLeave={() => (drag.current = null)}
        >
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Branches of ${projects.map((project) => project.name).join(", ")} over time`}>
            {scale.segments
              .filter((segment) => segment.idle)
              .map((segment) => (
                <g key={segment.from}>
                  <rect x={segment.x0 + 6} y={14} width={segment.x1 - segment.x0 - 12} height={lanesH - 26} rx={4} fill="var(--surface-border)" opacity={0.25} />
                  <text x={(segment.x0 + segment.x1) / 2} y={lanesH - 2} textAnchor="middle" className="fill-muted text-[10px] italic">
                    {Math.round((segment.to - segment.from) / HOUR)} h idle
                  </text>
                </g>
              ))}
            {projects.map((project, index) => {
              const y = index * laneH + laneH / 2 + 18;
              return (
                <g key={project.id}>
                  {(() => {
                    // The project's body: thick where branches lived and changed many lines, thin through quiet hours.
                    const spans = [...atTime.values()]
                      .filter((branch) => branch.branch.projectId === project.id)
                      .map((branch) => {
                        const lines = linesOf.get(keyOf(branch.branch));
                        return { x0: X(Date.parse(branch.openedAt)), x1: X(branch.endedAt ? Date.parse(branch.endedAt) : time), weight: Math.sqrt(lines ? lines.additions + lines.deletions + 100 : 100), deleted: lines && lines.additions + lines.deletions ? lines.deletions / (lines.additions + lines.deletions) : 0 };
                      });
                    const end = X(time);
                    const samples: [number, number][] = [];
                    // Along the mist, the share of lines deleted nearby: it tints the green towards red.
                    const tints: [number, number][] = [];
                    for (let x = 0; x <= end; x += 10) {
                      let level = 0;
                      let deleted = 0;
                      for (const span of spans) {
                        const distance = x < span.x0 ? span.x0 - x : x > span.x1 ? x - span.x1 : 0;
                        const near = span.weight * Math.exp(-((distance / 28) ** 2));
                        level += near;
                        deleted += near * span.deleted;
                      }
                      samples.push([x, level]);
                      tints.push([x, level ? deleted / level : 0]);
                    }
                    // Relative to the most deleting stretch in view, so even a little clean-up shows red.
                    const topShare = Math.max(0.01, ...tints.map(([, share]) => share));
                    const peak = Math.max(1, ...samples.map(([, level]) => level));
                    const half = (level: number) => 5 + (laneH / 2 - 12) * (level / peak) ** 1.2;
                    // A cloud of points: denser and wider where branches lived, each tinted by the lines deleted nearby.
                    // Deterministic per position, so a refresh does not reshuffle it. No SVG filter: browsers drop
                    // filters on very wide elements, and the zoomed map can be thousands of pixels wide.
                    const random = (seed: number) => {
                      const value = Math.sin(seed * 12.9898 + project.id.length * 78.233) * 43758.5453;
                      return value - Math.floor(value);
                    };
                    const clouds: { x: number; y: number; r: number; opacity: number; tint: string }[][] = [[], [], [], []];
                    samples.forEach(([x, level], index) => {
                      const tint = `color-mix(in oklab, var(--danger) ${Math.round(70 * (tints[index][1] / topShare) ** 0.8)}%, var(--success))`;
                      const count = Math.round(2 + 16 * (level / peak));
                      for (let dot = 0; dot < count; dot += 1) {
                        const seed = index * 17 + dot;
                        const [u1, u2, u3, u4] = [random(seed), random(seed + 0.31), random(seed + 0.57), random(seed + 0.83)];
                        const spread = Math.sqrt(-2 * Math.log(Math.max(1e-6, u2))) * Math.cos(2 * Math.PI * u3) * half(level) * 0.55;
                        clouds[dot % 4].push({ x: x + (u1 - 0.5) * 10, y: y + Math.max(-laneH / 2 - 2, Math.min(laneH / 2 + 2, spread)), r: 0.6 + u4 * 1.1, opacity: 0.45 + u4 * 0.5, tint });
                      }
                    });
                    return (
                      <g pointerEvents="none" opacity={0.85}>
                        {still ? null : <animate attributeName="opacity" values="0.8;1;0.8" keyTimes="0;0.5;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1" dur="6s" repeatCount="indefinite" />}
                        {clouds.map((dots, group) => (
                          <g key={group}>
                            {still ? null : <animateTransform attributeName="transform" type="translate" values={`0 0;${[3, -2, 2, -3][group]} ${[-2, 2, 3, -1][group]};0 0`} keyTimes="0;0.5;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1" dur={`${6 + group * 1.7}s`} repeatCount="indefinite" />}
                            {dots.map((dot, index) => (
                              <circle key={index} cx={dot.x.toFixed(1)} cy={dot.y.toFixed(1)} r={dot.r.toFixed(2)} opacity={dot.opacity.toFixed(2)} style={{ fill: dot.tint }} />
                            ))}
                          </g>
                        ))}
                      </g>
                    );
                  })()}
                  <line x1={0} x2={X(time)} y1={y} y2={y} stroke="var(--surface-border-strong)" strokeWidth={k} strokeLinecap="round" opacity={0.7} />
                  {[...atTime.values()]
                    .filter((branch) => branch.branch.projectId === project.id)
                    .map((branch) => {
                      const key = keyOf(branch.branch);
                      const slot = slots.get(key) ?? 1;
                      const xs = X(Date.parse(branch.openedAt));
                      const xe = X(branch.endedAt ? Date.parse(branch.endedAt) : time);
                      const ended = !branch.open;
                      const by = y - slot * gap;
                      const c = Math.min(22, Math.max(6, (xe - xs) / 3));
                      // Elbows as on GitHub: leave main, run along the slot, come back on merge.
                      const mx = (xs + xe) / 2;
                      let d = `M${xs},${y} C${xs + c},${y} ${xs + c * 0.3},${by} ${xs + c * 1.3},${by} L${Math.max(xs + c * 1.3, xe - (ended ? c * 1.3 : 0))},${by}`;
                      if (ended) d += ` C${xe - c * 0.3},${by} ${xe - c},${y} ${xe},${y}`;
                      const human = !branch.branch.mission;
                      const color = human && branch.state === "running" ? "var(--info)" : COLOR[branch.state];
                      // A merged branch takes green mixed with red by the share of lines deleted; its neuron grows with the lines changed (square root, capped).
                      const lines = branch.state === "merged" ? linesOf.get(key) : undefined;
                      const total = lines ? lines.additions + lines.deletions : 0;
                      const neuron = total ? Math.min(single ? 5.5 : 4, 1.4 + Math.sqrt(total) / 15) * k : 1.8 * k;
                      const tint = lines && total ? `color-mix(in oklab, var(--danger) ${Math.round((lines.deletions / total) * 100)}%, var(--success))` : undefined;
                      const isFresh = fresh.has(branch.last.id) && cursor === null;
                      const drawn = isFresh && branch.last.kind !== "commit" && Date.parse(branch.openedAt) === Date.parse(branch.last.at);
                      const dim = highlight !== null && highlight !== key;
                      return (
                        <g
                          key={key}
                          data-branch
                          className="cursor-pointer transition-opacity"
                          opacity={dim ? 0.2 : 1}
                          onClick={() => setSelected(selected === key ? null : key)}
                        >
                          <path d={d} fill="none" stroke={color} style={tint ? { stroke: tint } : undefined} strokeWidth={(highlight === key ? 2.5 : 1.6) * k} strokeLinecap="round" opacity={ended ? (highlight === key ? 1 : 0.75) : 1} pathLength={drawn ? 1 : undefined} strokeDasharray={drawn ? 1 : undefined} className={drawn ? "motion-safe:animate-branch-draw" : undefined} />
                          <path d={d} fill="none" stroke="transparent" strokeWidth={16} />
                          {ended ? null : <circle cx={xs} cy={y} r={2.5 * k} fill="var(--background)" stroke={color} strokeWidth={1.5 * k} />}
                          {ended ? (
                            // The merge is a neuron in the middle of the branch, with a soft halo.
                            <g className={isFresh ? "origin-center [transform-box:fill-box] motion-safe:animate-branch-pop" : undefined}>
                              <circle cx={mx} cy={by} r={neuron + 3} style={{ fill: tint ?? color }} opacity={0.25} />
                              <circle cx={mx} cy={by} r={neuron} style={{ fill: tint ?? color }} opacity={tint ? 1 : 0.7} />
                            </g>
                          ) : null}
                          {branch.commits.map((commit) => {
                            const cx = X(Date.parse(commit.at));
                            if (ended || cx < xs + c * 1.3) return null;
                            return <circle key={commit.id} cx={cx} cy={by} r={2 * k} fill={color} className={fresh.has(commit.id) ? "origin-center [transform-box:fill-box] motion-safe:animate-branch-pop" : undefined} />;
                          })}
                          {branch.state === "running" ? <circle cx={xe} cy={by} r={3.5 * k}fill={color} className={isFresh ? "origin-center [transform-box:fill-box] motion-safe:animate-branch-pop" : undefined} /> : null}
                          {branch.state === "waiting" ? (
                            <>
                              <circle cx={xe} cy={by} r={6 * k} fill={color} opacity={0.5} className="origin-center [transform-box:fill-box] motion-safe:animate-branch-breathe" />
                              <circle cx={xe} cy={by} r={3.5 * k} fill={color} />
                            </>
                          ) : null}
                          {branch.state === "conflict" ? (
                            <>
                              <line x1={xe} y1={by} x2={xe + 12} y2={y} stroke={color} strokeDasharray="3 3" strokeWidth={1.5 * k} />
                              <g className="origin-center [transform-box:fill-box] motion-safe:animate-branch-shake">
                                <circle cx={xe} cy={by} r={5 * k} fill={color} />
                                <path d={`M${xe - 2},${by - 2}L${xe + 2},${by + 2}M${xe + 2},${by - 2}L${xe - 2},${by + 2}`} stroke="var(--background)" strokeWidth={1.5} />
                              </g>
                            </>
                          ) : null}
                          {ended ? (
                            <>
                              {isFresh && branch.state === "merged" ? <circle cx={xe} cy={y} r={7} fill="none" stroke={color} strokeWidth={2} className="origin-center [transform-box:fill-box] motion-safe:animate-branch-ripple" /> : null}
                            </>
                          ) : null}
                        </g>
                      );
                    })}
                  <circle cx={X(time)} cy={y} r={3 * k} fill="var(--surface-border-strong)" />
                </g>
              );
            })}
            {/* Releases: an impulse that radiates from main. */}
            {releases.map((release) => {
              const x = X(Date.parse(release.at));
              const y = projects.findIndex((project) => project.id === release.projectId) * laneH + laneH / 2 + 18;
              return (
                <g
                  key={release.id}
                  data-branch
                  role="button"
                  tabIndex={0}
                  aria-label={`Release ${release.version}`}
                  className="cursor-pointer outline-none"
                  onClick={() => setSelected(selected === `release:${release.id}` ? null : `release:${release.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") setSelected(`release:${release.id}`);
                  }}
                >
                  <circle cx={x} cy={y} r={12 * k} fill="transparent" />
                  <circle cx={x} cy={y} r={9 * k} fill="var(--accent)" opacity={selected === `release:${release.id}` ? 0.35 : 0.16}>
                    {still ? null : <animate attributeName="r" values={`${7 * k};${11 * k};${7 * k}`} dur="3.2s" begin={`-${hashOf(release.id) % 3}s`} repeatCount="indefinite" />}
                  </circle>
                  <circle cx={x} cy={y} r={5 * k} fill="var(--accent)" opacity={0.4} />
                  <circle cx={x} cy={y} r={2.5 * k} fill="var(--accent)" />
                </g>
              );
            })}
            {cursor !== null ? <rect x={X(time)} y={0} width={width - X(time)} height={height} fill="var(--background)" opacity={0.7} /> : null}
            <line x1={X(time)} x2={X(time)} y1={0} y2={height} stroke={cursor === null ? "var(--accent)" : "var(--warning)"} strokeWidth={1.5} strokeDasharray={cursor === null ? undefined : "4 3"} />
            <text x={X(time) + 4} y={10} className="fill-muted text-[10px]" suppressHydrationWarning>
              {cursor === null ? "now" : formatTime(cursor)}
            </text>
          </svg>
        </div>
      </div>

      <ul className="flex flex-wrap gap-4 text-[11px] text-muted-foreground" aria-label="Legend">
        {(
          [
            ["var(--accent)", "Mission running"],
            ["var(--warning)", "Your turn"],
            ["var(--danger)", "Conflict"],
            ["var(--success)", "Merged"],
            ["var(--info)", "Branch opened outside Kairen"],
          ] as const
        ).map(([color, text]) => (
          <li key={text} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} aria-hidden="true" />
            {text}
          </li>
        ))}
      </ul>

      {chosenRelease ? (
        <div data-branch-detail className="flex flex-col gap-2 border-t border-surface-border pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <StatusToneBadge tone="ready_to_merge">Release</StatusToneBadge>
              <p className="truncate font-mono text-sm font-semibold text-foreground">{chosenRelease.version}</p>
            </div>
            <p className="mt-1 truncate text-xs text-muted-foreground" suppressHydrationWarning>
              {projectOf(chosenRelease.projectId)?.name} · {formatTime(Date.parse(chosenRelease.at))} · {chosenRelease.missions.length ? chosenRelease.missions.map((mission) => `#${mission.number} ${mission.title}`).join(" · ") : (chosenRelease.notes ?? "No mission listed")}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Link href={`/projects/${projectOf(chosenRelease.projectId)?.slug}/releases`} className={buttonClass("secondary", "sm")}>
              Open releases
            </Link>
            {chosenRelease.url ? (
              <a href={chosenRelease.url} target="_blank" rel="noreferrer" className={buttonClass("ghost", "sm")}>
                On GitHub
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
      {chosen ? (
        <div data-branch-detail className="flex flex-col gap-2 border-t border-surface-border pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <StatusToneBadge tone={LABEL[chosen.state][0]}>{LABEL[chosen.state][1]}</StatusToneBadge>
              <p className="truncate text-sm font-semibold text-foreground">{chosen.branch.mission ? chosen.branch.mission.title : chosen.branch.name}</p>
            </div>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              <span className="font-mono">{chosen.branch.name}</span> · {projectOf(chosen.branch.projectId)?.name} · {chosen.commits.length} commits · {branchEventText(chosen.last)} {relativeTime(chosen.last.at, now)}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            {chosen.branch.mission ? (
              <Link href={`/projects/${projectOf(chosen.branch.projectId)?.slug}/missions/${chosen.branch.mission.number}`} className={buttonClass(chosen.state === "waiting" || chosen.state === "conflict" ? "primary" : "secondary", "sm")}>
                Open mission #{chosen.branch.mission.number}
              </Link>
            ) : null}
            {chosen.pullRequest ? (
              <a href={chosen.pullRequest.url} target="_blank" rel="noreferrer" className={buttonClass("ghost", "sm")}>
                PR #{chosen.pullRequest.number} on GitHub
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
