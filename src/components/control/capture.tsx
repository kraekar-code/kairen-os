"use client";

import { useId, useState, useTransition } from "react";
import { DictationButton } from "@/components/speech/DictationButton";
import { useVoiceInput, VoiceTextarea } from "@/components/speech/VoiceTextarea";
import type { ActionState } from "./action-state";
import { ActionResult } from "./forms";
import { cx } from "./ui";

type SlugAction = (slug: string, previous: ActionState, form: FormData) => Promise<ActionState>;

export interface CaptureActions {
  /** startExplorationAction */
  explore: SlugAction;
  /** submitRequestAction */
  mission: SlugAction;
}

export type CaptureKind = "explore" | "mission";

/**
 * Sends the captured text through the action the button stands for. Empty or
 * whitespace-only text is refused here; the text itself goes through exactly
 * as entered, with no length limit.
 */
export async function submitCapture(kind: CaptureKind, slug: string, text: string, actions: CaptureActions): Promise<ActionState> {
  if (!text.trim()) return { error: "Write or dictate something first", field: kind === "explore" ? "question" : "request" };
  if (!slug) return { error: "Choose a project first", field: "project" };
  const form = new FormData();
  if (kind === "explore") {
    form.set("question", text);
    form.set("returnTo", "/m/capture");
    return actions.explore(slug, {}, form);
  }
  form.set("request", text);
  return actions.mission(slug, {}, form);
}

const BUTTON = "inline-flex min-h-11 flex-1 items-center justify-center rounded-xl px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed";

/** Pocket quick capture: one text field, a project, and two ways to hand it to Kairen. */
export function CaptureForm({ projects, actions }: { projects: Array<{ slug: string; name: string }>; actions: CaptureActions }) {
  const [text, setText] = useState("");
  const [slug, setSlug] = useState(projects[0]?.slug ?? "");
  const [state, setState] = useState<ActionState>({});
  const [pending, startTransition] = useTransition();
  const textId = useId();
  const projectId = useId();
  const voice = useVoiceInput({ label: "Dictate your capture" });

  const send = (kind: CaptureKind) => {
    startTransition(async () => {
      const result = await submitCapture(kind, slug, text, actions);
      if (result.ok) setText("");
      setState({ ...result, href: undefined });
    });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label htmlFor={textId} className="block text-base font-semibold text-foreground">
          What is on your mind?
        </label>
        <VoiceTextarea
          voice={voice}
          id={textId}
          name="text"
          value={text}
          onValueChange={setText}
          rows={6}
          className="w-full resize-y rounded-xl border border-surface-border-strong bg-surface px-3.5 py-3 text-base sm:text-sm leading-6 text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field"
        />
      </div>
      <div className="space-y-2">
        <label htmlFor={projectId} className="block text-sm font-semibold text-foreground">
          Project
        </label>
        <select
          id={projectId}
          name="project"
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
          className="min-h-11 w-full rounded-xl border border-surface-border-strong bg-surface px-3 text-base sm:text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field"
        >
          {projects.map((project) => (
            <option key={project.slug} value={project.slug}>
              {project.name}
            </option>
          ))}
        </select>
      </div>
      {/* The microphone sits outside the field, left of the submit actions. */}
      <div className="flex items-center gap-2">
        <DictationButton dictation={voice} />
        <button type="button" disabled={pending} onClick={() => send("explore")} className={cx(BUTTON, "border border-surface-border-strong bg-surface text-foreground hover:bg-surface-alt disabled:text-muted")}>
          Explore
        </button>
        <button type="button" disabled={pending} onClick={() => send("mission")} className={cx(BUTTON, "bg-accent text-accent-foreground hover:bg-accent-emphasis disabled:bg-disabled-fill")}>
          Launch a mission
        </button>
      </div>
      <ActionResult state={state} />
    </div>
  );
}
