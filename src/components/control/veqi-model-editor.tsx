"use client";

import Link from "next/link";
import { useState } from "react";
import type { ActionState } from "./action-state";
import { ChoiceCard } from "./ai-connection";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass } from "./ui";

export interface VeqiModelProvider {
  /** The agent that answers ("claude", "openai", "compatible"). */
  id: string;
  label: string;
  models: { id: string; label: string }[];
  /** What to add before Veqi can answer on it ("an Anthropic API key"); absent once it is there. */
  missing?: string;
}

const TAGLINES: Record<string, string> = {
  claude: "Claude models, on an Anthropic API key.",
  openai: "GPT models, on an OpenAI API key. The same key gives Veqi a voice.",
  compatible: "The models of another service. No web search.",
};

/** The model Veqi's conversations run on. A provider without a key stays visible, with the key it needs. */
export function VeqiModelEditor({ action, providers, current, revision, pinned }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; providers: VeqiModelProvider[]; current?: { provider: string; model?: string }; revision: number; pinned?: string }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [picked, setPicked] = useState(current?.provider ?? providers.find((provider) => !provider.missing)?.id ?? providers[0]?.id);
  const provider = providers.find((candidate) => candidate.id === picked);
  if (pinned) {
    return (
      <p className="border-t border-surface-border px-5 py-4 text-sm text-muted-foreground">
        This deployment sets Veqi&apos;s model: <span className="font-mono text-foreground">{pinned}</span>. Remove <span className="font-mono">VEQI_MODEL</span> to choose it here.
      </p>
    );
  }
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-4 border-t border-surface-border px-5 py-4" data-field="veqi-model">
      <input type="hidden" name="revision" value={revision} />
      <div role="radiogroup" aria-label="Conversation provider" className="grid gap-2 sm:grid-cols-3">
        {providers.map((option) => (
          <ChoiceCard
            key={option.id}
            selected={option.id === picked}
            onSelect={() => setPicked(option.id)}
            label={option.label}
            tagline={TAGLINES[option.id] ?? ""}
            {...(option.missing ? { note: `Needs ${option.missing}` } : {})}
          />
        ))}
      </div>
      {provider?.missing ? (
        <p className="text-sm text-muted-foreground">
          Add {provider.missing} in{" "}
          <Link href="/settings/connection" className="font-medium text-accent-strong hover:underline">
            AI connection
          </Link>{" "}
          to let Veqi answer on it.
        </p>
      ) : provider ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <label htmlFor="veqi-model" className="text-xs font-medium text-foreground">
              Model
            </label>
            <select
              key={provider.id}
              id="veqi-model"
              name="choice"
              defaultValue={current?.provider === provider.id && current.model ? `${provider.id}:${current.model}` : undefined}
              className="block w-full max-w-md rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
            >
              {provider.models.map((model) => (
                <option key={model.id} value={`${provider.id}:${model.id}`}>
                  {model.label}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
            {pending ? "Saving…" : "Save model"}
          </button>
        </div>
      ) : null}
      <ActionResult state={state} />
    </form>
  );
}
