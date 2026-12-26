"use client";

import { useState } from "react";
import { VeqiOrb } from "./veqi-orb";
import type { VeqiMood } from "./veqi-orb-model";
import { Card, cx } from "./ui";

const MOODS: { mood: VeqiMood; label: string; note: string }[] = [
  { mood: "idle", label: "Normal", note: "Round eyes that blink now and then, slow breathing." },
  { mood: "attention", label: "Attention", note: "Wide eyes, a gold ring that keeps growing out every 2 s, and a fixed dot." },
  { mood: "thinking", label: "Thinking", note: "Eyes as flat bars, a violet arc turning around Veqi." },
];

/** The three moods side by side, plus a large Veqi whose mood can be switched to see the transitions. */
export function VeqiLab() {
  const [mood, setMood] = useState<VeqiMood>("idle");
  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-col items-center gap-5 px-5 py-10">
          <VeqiOrb mood={mood} size={160} />
          <div role="group" aria-label="Mood" className="flex gap-2">
            {MOODS.map((option) => (
              <button
                key={option.mood}
                type="button"
                aria-pressed={mood === option.mood}
                onClick={() => setMood(option.mood)}
                className={cx("rounded-full px-3 py-1 text-xs font-medium", mood === option.mood ? "bg-foreground text-background" : "bg-muted text-muted-foreground")}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </Card>
      <div className="grid gap-4 sm:grid-cols-3">
        {MOODS.map((option) => (
          <Card key={option.mood}>
            <div className="flex flex-col items-center gap-3 px-5 py-6 text-center">
              <VeqiOrb mood={option.mood} size={56} />
              <h2 className="text-sm font-semibold text-foreground">{option.label}</h2>
              <p className="text-xs leading-5 text-muted-foreground">{option.note}</p>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
