"use client";

import { useState } from "react";
import type { ModelSuggestion } from "@/lib/control-plane/agents/catalog";

/**
 * A coding agent's model: its suggested models in a list, and any other valid
 * ID typed by hand. A plain field with a datalist hid every suggestion but the
 * one already saved, since browsers only list the options matching the text
 * in the field.
 */

export const OTHER_MODEL = "__other__";

export interface CodingModelFieldProps {
  role: string;
  label: string;
  agentLabel: string;
  suggestions: readonly ModelSuggestion[];
  /** The seat's saved model ID; absent means the agent's default. */
  model?: string;
  className: string;
}

export function CodingModelField({ role, label, agentLabel, suggestions, model, className }: CodingModelFieldProps) {
  const saved = model?.trim() ?? "";
  const [choice, setChoice] = useState(saved === "" || suggestions.some((option) => option.id === saved) ? saved : OTHER_MODEL);
  const name = `model:${role}`;
  return (
    <div className="space-y-1.5">
      <label className="sr-only" htmlFor={`model-${role}`}>
        Model for {label}
      </label>
      <select id={`model-${role}`} name={choice === OTHER_MODEL ? undefined : name} value={choice} onChange={(event) => setChoice(event.target.value)} className={className}>
        <option value="">{agentLabel}&apos;s default model</option>
        {suggestions.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
        <option value={OTHER_MODEL}>Other model ID…</option>
      </select>
      {choice === OTHER_MODEL ? (
        <>
          <label className="sr-only" htmlFor={`model-id-${role}`}>
            Model ID for {label}
          </label>
          <input
            id={`model-id-${role}`}
            name={name}
            defaultValue={suggestions.some((option) => option.id === saved) ? "" : saved}
            autoComplete="off"
            spellCheck={false}
            className={className}
          />
        </>
      ) : null}
      <p className="px-1 text-[11px] leading-4 text-muted-foreground">Sent with each task; {agentLabel} runs on it.</p>
    </div>
  );
}
