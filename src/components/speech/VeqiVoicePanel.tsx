"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { ActionState } from "@/components/control/action-state";
import { ProposalCard } from "@/components/control/assistant-chat";
import { cx } from "@/lib/cx";
import { VEQI_EFFORTS, type VeqiEffort } from "@/veqi/core/types";
import type { AsciiFace } from "./ascii-face/ascii-face";
import { readVoiceEffort, storeVoiceEffort, VOICE_EFFORT_COPY } from "./voice-effort";
import type { VoiceCard } from "./useVeqiVoice";
import type { VeqiPhase } from "./voice-phase";
import { PHASE_COPY, SPEAKING_LEVEL, voicePhase } from "./voice-phase";

/** The face's height as a fraction of the dock's smaller side (it was 0.8 before the close-up, then 1.8). */
export const FACE_SCALE = 1.44;

/** The server action confirming a create card, bound to the conversation's project, as the thread's. */
export type VoiceCardConfirm = (state: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The call view of the Veqi dock: while a spoken conversation runs, Veqi's
 * face fills the dock under its header, says what Veqi is doing, lets the
 * owner choose how hard Veqi thinks (voice-effort.ts), shows under the face
 * the cards Veqi proposed during the call (VoiceCards), and offers Mute,
 * and End call.
 */

export interface VoicePanelControls {
  live: boolean;
  waiting: boolean;
  muted: boolean;
  levels: () => { you: number; veqi: number };
  toggleMute: () => void;
  stop: () => void;
}

function canAnimate(): boolean {
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const noSubscription = () => () => {};
const findDock = () => document.querySelector("[data-assistant-dock]");

const ROUND_BUTTON =
  "flex h-14 w-14 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function CallButton({ label, onClick, pressed, danger, children }: { label: string; onClick: () => void; pressed?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
        className={cx(
          ROUND_BUTTON,
          danger
            ? "border-danger-border bg-danger-soft text-danger-strong hover:bg-danger hover:text-white"
            : pressed
              ? "border-accent bg-accent-soft text-accent-strong"
              : "border-surface-border-strong bg-surface-alt text-foreground hover:bg-surface",
        )}
      >
        {children}
      </button>
      <span className={cx("text-xs", danger ? "text-foreground" : "text-muted-foreground")}>{label}</span>
    </div>
  );
}

function Wave({ level }: { level: number }) {
  return (
    <span aria-hidden="true" className="flex h-8 items-center justify-center gap-1">
      {[0.35, 0.6, 0.85, 1, 0.85, 0.6, 0.35].map((shape, i) => (
        <i key={i} className="w-0.5 rounded-full bg-accent-strong transition-[height] duration-75" style={{ height: `${6 + 26 * shape * level}px` }} />
      ))}
    </span>
  );
}

/**
 * How hard Veqi thinks about the questions asked in this call: Rapide,
 * Équilibré or Approfondi. The choice is the browser's: a call view reopened
 * shows the one made last, and the voice reads it at each delegation.
 */
export function VoiceEffortSelector() {
  const [effort, setEffort] = useState<VeqiEffort>(readVoiceEffort);
  const onChange = (value: VeqiEffort) => {
    setEffort(value);
    storeVoiceEffort(value);
  };
  return (
    <div role="group" aria-label="Voice effort" className="flex items-center gap-0.5 rounded-lg border border-surface-border bg-surface-alt p-0.5">
      {VEQI_EFFORTS.map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === effort}
          onClick={() => onChange(value)}
          className={cx(
            "rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11",
            value === effort ? "bg-accent-soft text-accent-strong ring-1 ring-accent/40" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {VOICE_EFFORT_COPY[value]}
        </button>
      ))}
    </div>
  );
}

/**
 * The cards Veqi proposed during the call, under its face: the thread's own
 * cards (ProposalCard, so an attention card has the AttentionButtons and the
 * same "Already handled" once handled), confirmed here without going back to
 * the thread. No card yet, no area.
 */
export function VoiceCards({ cards, confirm, slug, onClose }: { cards: readonly VoiceCard[]; confirm: VoiceCardConfirm; slug?: string; onClose?: (key: string) => void }) {
  if (cards.length === 0) return null;
  return (
    // The call view is a portal rendered from inside the composer's <form>: React bubbles a
    // card's submit through the portal to that form, whose handler calls preventDefault and
    // so cancels the card's action. A card's submit stops here.
    <div role="region" aria-label="Veqi's cards" data-veqi-voice-cards="" onSubmit={(event) => event.stopPropagation()} className="relative mt-auto max-h-[45%] min-h-0 overflow-y-auto px-4">
      <div className="mx-auto w-full max-w-md">
        {cards.map((card) => (
          <ProposalCard key={card.key} proposal={card.proposal} action={confirm} slug={slug} onSettled={onClose && (() => onClose(card.key))} />
        ))}
      </div>
    </div>
  );
}

/** The cards still open in the call view: one whose action succeeded is closed. */
export function useOpenCards(cards: readonly VoiceCard[]) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const close = useCallback((key: string) => setClosed((prev) => new Set(prev).add(key)), []);
  const open = cards.filter((card) => !closed.has(card.key));
  return { open, close };
}

export function VeqiVoicePanel({
  controls,
  cards: proposed = [],
  confirm,
  slug,
}: {
  controls: VoicePanelControls;
  /** The cards Veqi proposed during this call (useVeqiVoice's `cards`). */
  cards?: readonly VoiceCard[];
  /** What confirms a create card, as in the thread; without it no card shows. */
  confirm?: VoiceCardConfirm;
  /** The conversation's project, as in the thread. */
  slug?: string;
}) {
  const { open: cards, close } = useOpenCards(proposed);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<AsciiFace | null>(null);
  const latest = useRef(controls);
  const [phase, setPhase] = useState<VeqiPhase>("idle");
  const [level, setLevel] = useState(0);
  // The panel lives in the dock (the <aside>), over everything under its header.
  const dock = useSyncExternalStore(noSubscription, findDock, () => null);

  useEffect(() => {
    latest.current = controls;
  });

  // Read the voices every frame: the phase, the waveform and the face follow them.
  useEffect(() => {
    let frame = 0;
    let veqiHeardAt = -Infinity;
    let shown = { phase: "idle" as VeqiPhase, level: 0 };
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const { live, waiting, levels } = latest.current;
      const { you, veqi } = levels();
      const now = performance.now();
      if (veqi > SPEAKING_LEVEL) veqiHeardAt = now;
      const next = voicePhase({ live, waiting, veqiHeardAgoMs: now - veqiHeardAt });
      const voice = next === "speaking" ? veqi : next === "listening" ? you : 0;
      if (scene.current) scene.current.state = next;
      if (next !== shown.phase || Math.abs(voice - shown.level) > 0.05) {
        shown = { phase: next, level: voice };
        setPhase(next);
        setLevel(voice);
      }
    };
    loop();
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !canAnimate()) return;
    let disposed = false;
    let observer: ResizeObserver | undefined;
    // Veqi's face loads only when a call opens; it sits above the call controls.
    void import("./ascii-face/ascii-face").then(({ AsciiFace }) => {
      if (disposed) return;
      // A close-up: 1.8 is 2.25x the former 0.8, with the eyes and the mouth still inside the dock.
      const face = new AsciiFace(element, { centerY: 0.4, scale: FACE_SCALE });
      face.level = () => {
        const { you, veqi } = latest.current.levels();
        return face.state === "speaking" ? veqi : you;
      };
      scene.current = face;
      observer = new ResizeObserver(([entry]) => face.resize(entry.contentRect.width, entry.contentRect.height));
      observer.observe(element);
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      scene.current?.dispose();
      scene.current = null;
    };
  }, [dock]);

  if (!dock) return null;
  const copy = PHASE_COPY[phase];
  return createPortal(
    <>
    {/* Shadows on both edges, the whole height of the dock, so Veqi seems to sit behind the screen. */}
    <div aria-hidden="true" data-veqi-voice-shade="left" className="pointer-events-none absolute inset-y-0 left-0 z-20 w-24 bg-gradient-to-r from-black/90 via-black/45 to-transparent" />
    <div aria-hidden="true" data-veqi-voice-shade="right" className="pointer-events-none absolute inset-y-0 right-0 z-20 w-24 bg-gradient-to-l from-black/90 via-black/45 to-transparent" />
    <section aria-label="Voice call with Veqi" data-veqi-voice-panel="" className="absolute inset-x-0 bottom-0 top-12 z-10 flex flex-col overflow-hidden bg-[color-mix(in_oklab,var(--surface)_35%,#02040a)]">
      <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-full w-full" />
      {confirm ? <VoiceCards cards={cards} confirm={confirm} slug={slug} onClose={close} /> : null}
      <div className={cx("relative flex shrink-0 flex-col items-center gap-6 px-4 pb-8 pt-4", (!confirm || cards.length === 0) && "mt-auto")}>
        <div role="status" className="flex flex-col items-center gap-1 text-center">
          <Wave level={phase === "speaking" || phase === "listening" ? level : 0.15} />
          <span className="text-base font-medium tracking-[0.3em] text-foreground">{controls.muted && phase === "listening" ? "Muted" : copy.label}</span>
          <span className="text-sm text-muted-foreground">{controls.muted && phase === "listening" ? "Veqi can't hear you" : copy.hint}</span>
        </div>
        <VoiceEffortSelector />
        <div className="flex items-start gap-6">
          <CallButton label={controls.muted ? "Unmute" : "Mute"} pressed={controls.muted} onClick={controls.toggleMute}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              {controls.muted ? <path d="M4 4l16 16" /> : null}
            </svg>
          </CallButton>
          <CallButton label="End call" danger onClick={controls.stop}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
              <path d="M3 14.5c5-4.7 13-4.7 18 0l-2.2 2.3-3.3-1.6v-2.4a9.5 9.5 0 0 0-7 0v2.4l-3.3 1.6z" />
            </svg>
          </CallButton>
        </div>
      </div>
    </section>
    </>,
    dock,
  );
}
