"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { portraitHeight, RoleAvatar } from "./role-avatar";
import { lookToward, ringFor, type VeqiMood } from "./veqi-orb-model";
import { cx } from "./ui";

// three.js only loads in the browser, and only where Veqi is shown; the portrait stands in meanwhile.
const VeqiOrbScene = dynamic(() => import("./veqi-orb-scene"), { ssr: false });

function canRender3d(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  try {
    return Boolean(document.createElement("canvas").getContext("webgl2"));
  } catch {
    return false;
  }
}

const noSubscription = () => () => {};

/** The ring around Veqi, drawn in CSS outside the 3D scene so it stays crisp and shows over the fallback portrait too. */
export function VeqiRing({ mood, card = false }: { mood: VeqiMood; card?: boolean }) {
  const ring = ringFor(mood);
  const round = card ? "rounded-[8px]" : "rounded-full";
  if (ring === "attention")
    return (
      <>
        <span data-veqi-ring="attention" aria-hidden className={`pointer-events-none absolute -inset-1 ${round} ring-2 ring-amber-400/70`} />
        <span aria-hidden className={`pointer-events-none absolute -inset-1 animate-veqi-ring-grow ${round} ring-2 ring-amber-400`} />
        <span aria-hidden className="pointer-events-none absolute right-0 top-0 h-3 w-3 rounded-full border-2 border-background bg-amber-500" />
      </>
    );
  if (ring === "thinking") return <span data-veqi-ring="thinking" aria-hidden className={`veqi-arc pointer-events-none absolute -inset-1 ${round}`} />;
  return null;
}

/**
 * Veqi in 3D, looking toward the pointer, with its mood's eyes and ring; the flat portrait when WebGL or motion is off.
 * `portrait`: Veqi as a portrait card (`size` px wide, 5 px corners) with its mood's ring around the card, never the 3D orb.
 */
export function VeqiOrb({ mood, size = 56, className, portrait = false }: { mood: VeqiMood; size?: number; className?: string; portrait?: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const look = useRef({ x: 0, y: 0 });
  const threeD = useSyncExternalStore(noSubscription, canRender3d, () => false);
  useEffect(() => {
    if (!threeD) return;
    const onMove = (event: PointerEvent) => {
      const rect = box.current?.getBoundingClientRect();
      if (!rect) return;
      look.current = lookToward(event.clientX - (rect.left + rect.width / 2), event.clientY - (rect.top + rect.height / 2));
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [threeD]);
  if (portrait)
    return (
      <span data-veqi-mood={mood} className={cx("relative inline-flex shrink-0 rounded-[5px] [&>img]:block", className)} style={{ width: size, height: portraitHeight(size) }}>
        <RoleAvatar role="assistant" size={size} />
        <VeqiRing key={mood} mood={mood} card />
      </span>
    );
  return (
    <span ref={box} data-veqi-mood={mood} className={cx("relative inline-flex shrink-0 items-center justify-center rounded-full [&>img]:block", className)} style={{ width: size, height: size }}>
      {threeD ? <VeqiOrbScene mood={mood} look={look} size={size} /> : <RoleAvatar role="assistant" size={Math.round((size * 2) / 3)} />}
      <VeqiRing key={mood} mood={mood} />
    </span>
  );
}
