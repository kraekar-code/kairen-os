"use client";

import { useState } from "react";
import type { ActionState } from "./action-state";
import { DEFAULT_VEQI_PRESET, presetDefaults, VEQI_PRESETS, SLIDER_HINTS, SLIDER_LABELS, type VeqiSliders } from "@/lib/control-plane/agents/veqi-personality";
import { VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS, VEQI_PERSONALITY_SLIDERS, type VeqiPersonality, type VeqiPersonalityPreset } from "@/lib/control-plane/domain/types";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass, cx } from "./ui";

/**
 * Veqi's personality, from Veqi's page: four preset cards, five sliders
 * that start at the chosen preset's values, and the owner's own words. Picking
 * a preset loads its defaults; "Reset sliders" puts the chosen preset's back.
 * Nothing saved: Veqi as he always was, shown on the Companion's defaults.
 * The form sends the profile's `updatedAt` it was read at (`basedOn`): a save
 * over a newer profile is refused.
 */
export function VeqiPersonalityEditor({ action, personality, basedOn }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; personality?: VeqiPersonality; basedOn: string }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [preset, setPreset] = useState<VeqiPersonalityPreset>(personality?.preset ?? DEFAULT_VEQI_PRESET);
  const [sliders, setSliders] = useState<VeqiSliders>(personality?.sliders ?? presetDefaults(personality?.preset ?? DEFAULT_VEQI_PRESET));
  const [length, setLength] = useState(personality?.customInstructions?.length ?? 0);
  const defaults = presetDefaults(preset);
  const modified = VEQI_PERSONALITY_SLIDERS.some((slider) => sliders[slider] !== defaults[slider]);

  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-4 border-t border-surface-border px-5 py-4" data-field="veqi-personality">
      <input type="hidden" name="basedOn" value={basedOn} />
      <input type="hidden" name="preset" value={preset} />
      {personality ? null : <p className="rounded-lg bg-accent-soft px-2.5 py-2 text-[11.5px] leading-snug text-accent-strong">No personality saved yet: Veqi talks as he always has. Save one to change how he sounds.</p>}
      <div role="radiogroup" aria-label="Personality" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {VEQI_PRESETS.map((option) => {
          const selected = option.id === preset;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => {
                setPreset(option.id);
                setSliders(presetDefaults(option.id));
              }}
              className={cx("rounded-lg border px-3 py-2.5 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-accent-soft", selected ? "border-accent bg-accent-soft" : "border-surface-border bg-surface hover:border-surface-border-strong")}
            >
              <span className="block text-[13px] font-semibold text-foreground">{option.label}</span>
              <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">{option.tagline}</span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {VEQI_PERSONALITY_SLIDERS.map((slider) => (
          <div key={slider}>
            <div className="flex items-baseline justify-between">
              <label htmlFor={`veqi-${slider}`} className="text-xs font-medium text-foreground">
                {SLIDER_LABELS[slider]}
              </label>
              <span className="text-[11px] tabular-nums text-muted-foreground">{sliders[slider]}</span>
            </div>
            <input
              id={`veqi-${slider}`}
              name={slider}
              type="range"
              min={0}
              max={100}
              step={1}
              value={sliders[slider]}
              onChange={(event) => setSliders((current) => ({ ...current, [slider]: Number(event.target.value) }))}
              className="w-full accent-accent"
            />
            <div className="flex justify-between text-[10.5px] text-muted-foreground">
              <span>{SLIDER_HINTS[slider][0]}</span>
              <span>{SLIDER_HINTS[slider][1]}</span>
            </div>
          </div>
        ))}
      </div>

      <div>
        <div className="mb-1 flex items-baseline justify-between">
          <label htmlFor="veqi-custom-instructions" className="text-xs font-medium text-muted-foreground">
            Custom instructions (optional)
          </label>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {length.toLocaleString("en")} / {VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS.toLocaleString("en")} characters
          </span>
        </div>
        <textarea
          id="veqi-custom-instructions"
          name="customInstructions"
          defaultValue={personality?.customInstructions ?? ""}
          maxLength={VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS}
          rows={3}
          placeholder="e.g. Keep answers short. Call me by my first name."
          onChange={(event) => setLength(event.target.value.length)}
          aria-invalid={state.field === "customInstructions" || undefined}
          className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
        />
      </div>

      <div className="flex items-center justify-end gap-2">
        <button type="button" disabled={!modified} onClick={() => setSliders(presetDefaults(preset))} className={buttonClass("secondary", "sm")}>
          Reset sliders
        </button>
        <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
          {pending ? "Saving…" : "Save personality"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}
