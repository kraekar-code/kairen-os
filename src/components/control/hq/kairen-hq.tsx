"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { RoleAvatar } from "../role-avatar";
import { ACTOR_LABEL, buttonClass, cx, EmptyState, ExternalLink, relativeTime } from "../ui";
import { AGENTS, DESKS, FLOOR_FILTERS, FLOORS, roomById, type FloorId, type HqRole, type RoomId } from "./config";
import { createHoverStore, type HoverStore } from "./hover";
import { useHqPalette } from "./palette";
import { hasRealData, realCelebrations, realDirectives, realJournal, type HqActivity, type HqItem } from "./real-data";
import type { CameraApi } from "./scene/camera";
import { DemoEngine } from "./simulation";
import { HqWorld, screenLit, STATE_LABEL, type AgentState, type AgentView, type JournalEntry } from "./world";

// three.js loads in the browser only, and only on this page; the register stands in meanwhile.
const HqScene = dynamic(() => import("./hq-scene"), { ssr: false });

export type HqMode = "real" | "simulation";

/** Whether this browser can show the scene; probed once, since every probe opens a WebGL context. */
let render3d: boolean | undefined;

function canRender3d(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  if (render3d === undefined) {
    try {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("webgl2");
      render3d = Boolean(context);
      context?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      render3d = false;
    }
  }
  return render3d;
}

const noSubscription = () => () => {};

const STATE_CHIP: Record<AgentState, string> = {
  working: "bg-success-soft text-success-strong",
  idle: "bg-surface-alt text-muted-foreground",
  moving: "bg-info-soft text-info-strong",
  collaborating: "bg-accent-soft text-accent-strong",
  blocked: "bg-danger-soft text-danger-strong",
  success: "bg-warning-soft text-warning-strong",
};

const TONE_DOT: Record<JournalEntry["tone"], string> = {
  info: "bg-muted/60",
  progress: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  attention: "bg-danger",
};

/** How often, in ms, the panels read the world again. */
const PANEL_REFRESH_MS = 400;
/** How often, in ms, the demo engine advances. */
const DEMO_TICK_MS = 500;
const JOURNAL_LIMIT = 40;

function stateLabel(view: AgentView): string {
  if (view.state === "idle" && !view.directive.known) return "Idle · no signal";
  return STATE_LABEL[view.state];
}

function location(view: AgentView): string {
  const floor = FLOORS[view.floor].code;
  if (view.destination) return `${view.room ? view.room.name : "Walking"} → ${view.destination.name}`;
  return `${view.room?.name ?? "Corridor"} · ${floor}`;
}

/** The sentence the inspector leads with: what the agent is doing, or where it is going to do it. */
function activitySentence(view: AgentView): string {
  if (view.state === "moving" && view.destination) return `Walking to ${view.destination.name}: ${view.directive.activity}`;
  if (view.state === "success") return `Just finished ${view.directive.work?.label ?? "a mission"}`;
  return view.directive.activity;
}

function StateChip({ view }: { view: AgentView }) {
  return (
    <span data-state={view.state} className={cx("inline-flex shrink-0 items-center rounded-full px-2 py-px text-[11px] font-semibold", STATE_CHIP[view.state])}>
      {stateLabel(view)}
    </span>
  );
}

function Register({ views, selected, onSelect }: { views: AgentView[]; selected: HqRole | null; onSelect: (role: HqRole) => void }) {
  return (
    <ul className="divide-y divide-surface-border" aria-label="Agents">
      {views.map((view) => (
        <li key={view.role} data-agent={view.role} data-state={view.state}>
          <button
            type="button"
            onClick={() => onSelect(view.role)}
            aria-pressed={selected === view.role}
            className={cx("flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11", selected === view.role && "bg-accent-soft/60")}
          >
            <RoleAvatar role={view.role} size={28} className="mt-0.5 rounded-full" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold text-foreground">{AGENTS[view.role].name}</span>
                <span className="ml-auto">
                  <StateChip view={view} />
                </span>
              </span>
              <span className="block truncate text-xs text-foreground/85">{view.directive.work ? `${view.directive.work.label} ${view.directive.work.title}` : view.directive.activity}</span>
              <span className="block truncate text-[11px] text-muted-foreground">{location(view)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Inspector({ view, onClose }: { view: AgentView; onClose: () => void }) {
  const { directive } = view;
  const work = directive.work;
  return (
    <section aria-label={`${AGENTS[view.role].name} details`} className="rounded-2xl border border-surface-border bg-surface-elevated/95 p-3 text-foreground shadow-card backdrop-blur">
      <div className="flex items-start gap-2.5">
        <RoleAvatar role={view.role} size={40} className="rounded-full" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold">{AGENTS[view.role].name}</span>
            <StateChip view={view} />
          </p>
          <p className="mt-0.5 text-sm text-foreground/90">{activitySentence(view)}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close details" className={buttonClass("ghost", "sm")}>
          ✕
        </button>
      </div>
      <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Location</dt>
        <dd className="min-w-0 truncate">{location(view)}</dd>
        {work ? (
          <>
            <dt className="text-muted-foreground">{work.kind === "exploration" ? "Exploration" : "Mission"}</dt>
            <dd className="min-w-0 truncate">
              <span className="font-mono text-muted-foreground">{work.label}</span> {work.title}
              {work.projectName ? <span className="text-muted-foreground"> · {work.projectName}</span> : null}
            </dd>
          </>
        ) : null}
        {directive.reason ? (
          <>
            <dt className="text-muted-foreground">Blocked by</dt>
            <dd className="min-w-0 text-danger-strong">{directive.reason}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">With</dt>
        <dd className="min-w-0 truncate">{directive.collaborators.length ? directive.collaborators.map((role) => AGENTS[role].name).join(", ") : "No one"}</dd>
        <dt className="text-muted-foreground">Source</dt>
        <dd>{directive.source === "simulation" ? "Simulation · demo activity" : directive.known ? "Real Kairen data" : "Real mode · no live signal"}</dd>
      </dl>
      <div className="mt-3 flex flex-wrap gap-2">
        {work?.href ? (
          <Link href={work.href} className={buttonClass("primary", "sm")}>
            Open {work.kind === "exploration" ? "exploration" : "mission"}
          </Link>
        ) : null}
        {work?.pullRequest ? (
          <ExternalLink href={work.pullRequest.url} className={buttonClass("secondary", "sm")}>
            Pull request #{work.pullRequest.number} on GitHub
          </ExternalLink>
        ) : null}
        <Link href={`/agents/${view.role}`} className={buttonClass("ghost", "sm")}>
          Agent page
        </Link>
      </div>
    </section>
  );
}

function Tooltip({ hover, views }: { hover: HoverStore; views: AgentView[] }) {
  const target = useSyncExternalStore(hover.subscribe, hover.get, () => null);
  if (!target) return null;
  let title: string;
  let detail: string;
  if (target.kind === "room") {
    const room = roomById(target.id);
    const here = views.filter((view) => view.room?.id === room.id && !view.destination).map((view) => AGENTS[view.role].name);
    title = `${room.name} · ${FLOORS[room.floor].code}`;
    detail = here.length ? `${room.purpose}. Here: ${here.join(", ")}` : room.purpose;
  } else {
    const view = views.find((candidate) => candidate.role === target.id);
    title = `${AGENTS[target.id].name} · ${view ? stateLabel(view) : ""}`;
    detail = view ? activitySentence(view) : "";
  }
  return (
    <div role="tooltip" className="pointer-events-none absolute z-10 max-w-64 rounded-lg border border-surface-border bg-surface-elevated px-2.5 py-1.5 text-xs text-foreground shadow-card" style={{ left: target.x + 14, top: target.y + 14 }}>
      <p className="font-semibold">{title}</p>
      {detail ? <p className="mt-0.5 text-muted-foreground">{detail}</p> : null}
    </div>
  );
}

function Journal({ entries, mode }: { entries: JournalEntry[]; mode: HqMode }) {
  return (
    <section className="rounded-2xl border border-surface-border bg-surface shadow-card" aria-label="Activity journal">
      <header className="flex items-center justify-between gap-2 border-b border-surface-border px-4 py-2.5">
        <h2 className="text-sm font-semibold text-foreground">Activity journal</h2>
        <span className="text-[11px] text-muted-foreground">{mode === "simulation" ? "Simulated lines only" : "From Kairen's activity feed"}</span>
      </header>
      {entries.length ? (
        <ol className="max-h-64 divide-y divide-surface-border overflow-auto">
          {entries.map((entry) => (
            <li key={entry.id} data-simulated={entry.simulated} className="flex items-start gap-2.5 px-4 py-2 text-sm">
              <span className={cx("mt-1.5 h-2 w-2 shrink-0 rounded-full", TONE_DOT[entry.tone])} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="font-medium text-foreground">{entry.actor}</span> <span className="text-foreground/85">{entry.href ? <Link href={entry.href} className="hover:underline">{entry.text}</Link> : entry.text}</span>
              </span>
              {entry.simulated ? <span className="shrink-0 rounded-full bg-warning-soft px-2 py-px text-[11px] font-semibold text-warning-strong">Simulated</span> : null}
              <time className="shrink-0 text-[11px] tabular-nums text-muted-foreground" dateTime={new Date(entry.at).toISOString()}>
                {relativeTime(new Date(entry.at).toISOString())}
              </time>
            </li>
          ))}
        </ol>
      ) : (
        <div className="p-4">
          <EmptyState title={mode === "simulation" ? "The demo is warming up" : "No activity yet"}>{mode === "simulation" ? "Demo events appear here within a few seconds." : "Start a mission or an exploration: what the agents do shows up here."}</EmptyState>
        </div>
      )}
    </section>
  );
}

/**
 * Kairen HQ: the Atrium as a living 3D office. In Real mode every agent's
 * place and state comes from Kairen's own data (the board, the open
 * explorations, the activity feed); in Simulation mode a demo engine moves
 * them, under a badge that stays on screen. Without WebGL (or with reduced
 * motion) the register alone shows who does what.
 */
export function KairenHq({ items, activity }: { items: HqItem[]; activity: HqActivity[] }) {
  const threeD = useSyncExternalStore(noSubscription, canRender3d, () => false);
  const palette = useHqPalette();
  const real = useMemo(() => realDirectives(items), [items]);
  const [mode, setMode] = useState<HqMode>(() => (hasRealData(items, activity) ? "real" : "simulation"));

  // The world starts settled on the first reading: agents at their places, nobody walking in from the door.
  const [initial] = useState(() => {
    const world = new HqWorld();
    world.apply(mode === "real" ? real : new DemoEngine().directives());
    world.settle();
    return world;
  });
  const world = useRef(initial);
  const [views, setViews] = useState<AgentView[]>(() => initial.views(Date.now()));
  const [selected, setSelected] = useState<HqRole | null>(null);
  const [topFloor, setTopFloor] = useState<FloorId>(2);
  const [demoJournal, setDemoJournal] = useState<JournalEntry[]>([]);
  const camera = useRef<CameraApi | null>(null);
  const onCamera = useCallback((api: CameraApi | null) => {
    camera.current = api;
  }, []);
  const [hover] = useState(createHoverStore);

  const refreshViews = useCallback(() => {
    if (!threeD) world.current.settle();
    setViews(world.current.views(Date.now()));
  }, [threeD]);

  // Real mode: each new reading of the data moves the agents; a success in the feed since the last reading is celebrated.
  const lastSeen = useRef(Math.max(0, ...activity.map((entry) => Date.parse(entry.at))));
  useEffect(() => {
    if (mode !== "real") return;
    world.current.apply(real);
    const now = Date.now();
    for (const role of realCelebrations(activity, lastSeen.current)) world.current.celebrate(role, now);
    lastSeen.current = Math.max(lastSeen.current, ...activity.map((entry) => Date.parse(entry.at)));
    refreshViews();
  }, [mode, real, activity, refreshViews]);

  // Simulation mode: a fresh demo each time it is switched on; it stops as soon as Real mode is back.
  useEffect(() => {
    if (mode !== "simulation") return;
    const engine = new DemoEngine(Math.random, Date.now());
    const tick = () => {
      const result = engine.tick(Date.now());
      world.current.apply(result.directives);
      for (const role of result.celebrations) world.current.celebrate(role, Date.now());
      if (result.journal.length) setDemoJournal((current) => [...result.journal, ...current].slice(0, JOURNAL_LIMIT));
    };
    tick();
    const timer = window.setInterval(tick, DEMO_TICK_MS);
    return () => {
      window.clearInterval(timer);
      setDemoJournal([]);
    };
  }, [mode]);

  useEffect(() => {
    const timer = window.setInterval(refreshViews, PANEL_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refreshViews]);

  const overview = useCallback(() => {
    setSelected(null);
    setTopFloor(2);
    camera.current?.overview();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") overview();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overview]);

  const selectAgent = useCallback((role: HqRole) => {
    hover.set(null);
    setSelected(role);
    const view = world.current.view(role, Date.now());
    setTopFloor((top) => (view.floor > top ? view.floor : top));
    camera.current?.followAgent(role);
  }, [hover]);
  const selectRoom = useCallback((room: RoomId) => {
    hover.set(null);
    setTopFloor(roomById(room).floor);
    camera.current?.focusRoom(room);
  }, [hover]);

  const litDesks = useMemo(() => {
    const byRole = new Map(views.map((view) => [view.role, view]));
    return new Set(DESKS.filter((desk) => desk.owner && screenLit(byRole.get(desk.owner))).map((desk) => desk.id));
  }, [views]);
  const journal = useMemo(() => (mode === "simulation" ? demoJournal : realJournal(activity, (actor) => (actor in AGENTS ? AGENTS[actor as HqRole].name : ACTOR_LABEL[actor])).slice(0, JOURNAL_LIMIT)), [mode, demoJournal, activity]);
  const selectedView = selected ? views.find((view) => view.role === selected) : undefined;
  const realEmpty = mode === "real" && !hasRealData(items, activity);

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex rounded-lg border border-surface-border bg-surface p-0.5" role="group" aria-label="Mode">
        {(["real", "simulation"] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={mode === option}
            data-mode={option}
            onClick={() => setMode(option)}
            className={cx("rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11", mode === option ? "bg-accent-soft font-semibold text-accent-strong" : "text-muted-foreground hover:text-foreground")}
          >
            {option === "real" ? "Real" : "Simulation"}
          </button>
        ))}
      </div>
      {threeD ? (
        <>
          <button type="button" onClick={overview} className={buttonClass("secondary", "sm")}>
            Overview
          </button>
          <div className="flex rounded-lg border border-surface-border bg-surface p-0.5" role="group" aria-label="Floors shown">
            {FLOOR_FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={topFloor === filter.top}
                onClick={() => setTopFloor(filter.top)}
                className={cx("rounded-md px-2.5 py-1 text-xs font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11", topFloor === filter.top ? "bg-accent-soft font-semibold text-accent-strong" : "text-muted-foreground hover:text-foreground")}
              >
                {filter.label}
              </button>
            ))}
          </div>
        </>
      ) : null}
      {mode === "simulation" ? (
        <span role="status" data-simulation-badge className="rounded-full bg-warning-soft px-2.5 py-1 text-[11px] font-semibold text-warning-strong">
          Simulation · demo activity
        </span>
      ) : realEmpty ? (
        <span role="status" className="rounded-full bg-surface-alt px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          No live activity yet: agents shown at home
        </span>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-3" data-hq-mode={mode}>
      {toolbar}
      <div className="flex flex-col gap-3 lg:flex-row">
        {threeD ? (
          <div className="relative h-[62vh] min-h-[420px] flex-1 overflow-hidden rounded-2xl border border-surface-border bg-background lg:h-[74vh]">
            <HqScene world={world} palette={palette} topFloor={topFloor} litDesks={litDesks} selected={selected} hover={hover} onCamera={onCamera} onSelectAgent={selectAgent} onSelectRoom={selectRoom} onUserMove={() => undefined} />
            <Tooltip hover={hover} views={views} />
            {selectedView ? (
              <div className="absolute inset-x-3 bottom-3 max-h-[55%] overflow-auto sm:right-auto sm:w-96">
                <Inspector view={selectedView} onClose={() => setSelected(null)} />
              </div>
            ) : null}
            <p className="pointer-events-none absolute right-3 top-3 hidden rounded-lg bg-surface/80 px-2 py-1 text-[11px] text-muted-foreground backdrop-blur sm:block">Drag to pan · wheel to zoom · Esc for overview</p>
          </div>
        ) : null}
        <aside className={cx("overflow-hidden rounded-2xl border border-surface-border bg-surface shadow-card", threeD ? "lg:max-h-[74vh] lg:w-80 lg:overflow-auto" : "w-full")}>
          <header className="border-b border-surface-border px-3 py-2.5">
            <h2 className="text-sm font-semibold text-foreground">Agents</h2>
          </header>
          <Register views={views} selected={selected} onSelect={selectAgent} />
          {!threeD && selectedView ? (
            <div className="border-t border-surface-border p-3">
              <Inspector view={selectedView} onClose={() => setSelected(null)} />
            </div>
          ) : null}
        </aside>
      </div>
      <Journal entries={journal} mode={mode} />
    </div>
  );
}
