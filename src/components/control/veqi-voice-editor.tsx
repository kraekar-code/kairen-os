"use client";

import Link from "next/link";
import { useState } from "react";
import { LIVE_MODELS, LIVE_VOICES } from "@/lib/speech/live-voice";
import type { ActionState } from "./action-state";
import { DEFAULT_ELEVENLABS_VOICE_ID, type VeqiVoiceProvider, type VeqiVoiceSettings } from "@/veqi/core/types";
import { ChoiceCard } from "./ai-connection";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass, cx } from "./ui";

const PROVIDERS: ReadonlyArray<{ id: VeqiVoiceProvider; label: string; tagline: string }> = [
  { id: "openai", label: "OpenAI", tagline: "GPT-Live listens and speaks at once: you can interrupt Veqi." },
  { id: "elevenlabs", label: "ElevenLabs", tagline: "An ElevenLabs agent listens and speaks with a voice you pick: you can interrupt Veqi." },
];

/**
 * Who speaks for Veqi out loud, from Veqi's settings: OpenAI's GPT-Live, or
 * an ElevenLabs voice picked by its ID. What the other provider was given is
 * kept, so going back and forth to compare costs nothing. `missing` names the
 * providers without an API key: they stay visible, with the key to add.
 */
export function VeqiVoiceEditor({ action, voice, basedOn, defaults, missing = [] }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; voice?: VeqiVoiceSettings; basedOn: string; defaults: { model: string; voice: string }; missing?: readonly VeqiVoiceProvider[] }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [provider, setProvider] = useState<VeqiVoiceProvider>(voice?.provider ?? "openai");
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-4 border-t border-surface-border px-5 py-4" data-field="veqi-voice">
      <input type="hidden" name="basedOn" value={basedOn} />
      <input type="hidden" name="provider" value={provider} />
      <div role="radiogroup" aria-label="Voice provider" className="grid gap-2 sm:grid-cols-2">
        {PROVIDERS.map((option) => (
          <ChoiceCard key={option.id} selected={option.id === provider} onSelect={() => setProvider(option.id)} label={option.label} tagline={option.tagline} {...(missing.includes(option.id) ? { note: `Needs an ${option.label} API key` } : {})} />
        ))}
      </div>
      {missing.includes(provider) ? (
        <p className="text-sm text-muted-foreground">
          Add your {provider === "openai" ? "OpenAI" : "ElevenLabs"} API key in{" "}
          <Link href="/settings/connection" className="font-medium text-accent-strong hover:underline">
            AI connection
          </Link>{" "}
          to hear Veqi. Until then, you can still write to Veqi.
        </p>
      ) : null}
      <div className={cx("grid gap-3 sm:grid-cols-2", provider !== "openai" && "hidden")}>
        <NameField name="openAiModel" label="Voice model" value={voice?.openAiModel} fallback={defaults.model} options={LIVE_MODELS.map((name) => ({ name }))} invalid={state.field === "openAiModel"} />
        <NameField name="openAiVoice" label="Voice" value={voice?.openAiVoice} fallback={defaults.voice} options={LIVE_VOICES} invalid={state.field === "openAiVoice"} />
        <p className="text-[11px] text-muted-foreground sm:col-span-2">Pick one from the list or type another OpenAI name. Empty: the name shown in grey.</p>
      </div>
      <div className={cx("space-y-1", provider !== "elevenlabs" && "hidden")}>
        <label htmlFor="veqi-elevenlabs-voice" className="text-xs font-medium text-foreground">
          ElevenLabs voice ID
        </label>
        <input
          id="veqi-elevenlabs-voice"
          name="elevenLabsVoiceId"
          defaultValue={voice?.elevenLabsVoiceId ?? DEFAULT_ELEVENLABS_VOICE_ID}
          autoComplete="off"
          spellCheck={false}
          placeholder={DEFAULT_ELEVENLABS_VOICE_ID}
          aria-invalid={state.field === "elevenLabsVoiceId" || undefined}
          className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 font-mono text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
        />
        <p className="text-[11px] text-muted-foreground">Empty: Veqi&apos;s default ElevenLabs voice. In ElevenLabs, open a voice and copy its ID. The API key needs access to Text to Speech and ElevenLabs Agents; the agent is created on the first conversation.</p>
      </div>
      <div className="flex justify-end">
        <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
          {pending ? "Saving…" : "Save voice"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

function NameField({ name, label, value, fallback, options, invalid }: { name: string; label: string; value?: string; fallback: string; options: ReadonlyArray<{ name: string; label?: string }>; invalid: boolean }) {
  const id = `veqi-${name}`;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs font-medium text-foreground">
        {label}
      </label>
      <input
        id={id}
        name={name}
        list={`${id}-options`}
        defaultValue={value ?? ""}
        placeholder={fallback}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid || undefined}
        className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 font-mono text-sm text-foreground placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
      />
      <datalist id={`${id}-options`}>
        {options.map((option) => (
          <option key={option.name} value={option.name}>
            {option.label ?? option.name}
          </option>
        ))}
      </datalist>
    </div>
  );
}
