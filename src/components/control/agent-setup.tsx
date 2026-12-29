import Link from "next/link";
import type { ReactNode } from "react";
import { roleNoun, ROLE_INFO } from "@/lib/control-plane/agents/catalog";
import { type AgentNature, NATURE_INFO, roleSheet } from "@/lib/control-plane/agents/flow";
import type { RolePrompt } from "@/lib/control-plane/agents/language-model";
import { libraryChars, roleTakesArticles, SEAT_LIBRARY_MAX_CHARS } from "@/lib/control-plane/agents/library";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import type { ActionState } from "./action-state";
import { AgentLibrary, type AgentLibraryProps, SkillSuggestions, type SkillSuggestionsProps } from "./agent-library";
import { NatureBadge } from "./agent-nature";
import { SeatEditor, type SeatEditorProps } from "./seat-editor";
import { SeatInstructionsEditor } from "./seat-instructions-editor";
import { Card, CardHeader } from "./ui";

/** An agent page's Setup tab: what the agent receives and hands on, its prompt, skills and knowledge, and the engine behind it. */

/** The seat's instructions editor, when the seat takes instructions. */
export interface SeatInstructionsProps {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  instructions?: string;
  revision: number;
}

export interface AgentSetupProps {
  role: AgentRole;
  nature?: AgentNature;
  /** The model line of the seat the work really takes, when it is not the saved one (on the owner's Claude plan). */
  runsAs?: string;
  /** The role's system prompts, read-only (`rolePrompts`). */
  prompts?: readonly RolePrompt[];
  /** The Developer's task, written from a sample mission. */
  taskPreview?: string;
  /** What the owner's skills, knowledge and instructions add to each prompt, as sent; absent: nothing. */
  additions?: string;
  /** The seat's agent, model and effort editor; absent: none. */
  seatEditor?: Omit<SeatEditorProps, "role">;
  /** Absent: no editor (no seat, Merge, the rules-mode Coordinator). */
  seatInstructions?: SeatInstructionsProps;
  /** Absent: the role takes no skill or article. */
  library?: Omit<AgentLibraryProps, "role">;
  /** The skills Kairen suggests, on the Developer's page. */
  suggestions?: SkillSuggestionsProps;
  /** Veqi's settings (/veqi), on Veqi's agent page. */
  veqiHref?: string;
}

function PromptText({
  label,
  text,
  kind,
  notice,
}: {
  label: string;
  text: string;
  kind: string;
  /** Shown above the text, e.g. to say the prompt is written from a made-up mission. */
  notice?: ReactNode;
}) {
  return (
    <details
      className="group mt-2 rounded-xl border border-surface-border bg-surface"
      data-field="prompt"
    >
      <summary className="flex cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-[13px] font-medium text-foreground">
        {label}
        <em className="ml-auto text-[11px] font-normal not-italic text-muted-foreground">
          {kind}
        </em>
      </summary>
      {notice ? (
        <p
          role="note"
          className="mx-3.5 mb-2 rounded-lg bg-info-soft px-2.5 py-2 text-[11.5px] leading-snug text-info-strong"
        >
          {notice}
        </p>
      ) : null}
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-surface-border px-3.5 py-3 font-mono text-[12px] leading-5 text-muted-foreground">
        {text}
      </pre>
    </details>
  );
}

function Handoff({ role, nature }: { role: AgentRole; nature?: AgentNature }) {
  const sheet = roleSheet(role, nature);
  const steps = [
    { label: "Receives", text: sheet.receives },
    { label: "Produces", text: sheet.produces },
    { label: "Hands to", text: sheet.handsTo },
  ];
  return (
    <Card>
      <dl className="grid divide-y divide-surface-border sm:grid-cols-3 sm:divide-x sm:divide-y-0" data-field="handoff">
        {steps.map((step) => (
          <div key={step.label} className="px-5 py-3.5">
            <dt className="text-xs text-muted-foreground">{step.label}</dt>
            <dd className="mt-0.5 text-[13px] font-medium leading-5 text-foreground">{step.text}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function PromptCard({ role, prompts = [], taskPreview, additions, seatInstructions, veqiHref }: Pick<AgentSetupProps, "role" | "prompts" | "taskPreview" | "additions" | "seatInstructions" | "veqiHref">) {
  const info = ROLE_INFO[role];
  const name = roleNoun(role);
  return (
    <Card id="prompt">
      <CardHeader title="Prompt" description={`What ${name} is told, in this order`} />
      <div className="px-5 py-4">
        <h3 className="text-[13px] font-semibold text-foreground">Kairen&apos;s role for {name}</h3>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
          {prompts.length || taskPreview ? "Locked: the flow depends on it. Your instructions are added after it." : role === "assistant" ? "Veqi's prompt is written for each conversation, from its profile and what it may use." : `No prompt: ${name} decides by Kairen's rules and sends none to a model.`}
        </p>
        {prompts.map((prompt) => (
          <PromptText key={prompt.label} label={prompt.label} text={prompt.text} kind="Read-only" />
        ))}
        {taskPreview ? (
          <PromptText
            label="Task template (preview with a sample mission)"
            text={taskPreview}
            kind="Read-only"
            notice={
              <>
                <span className="font-semibold">Example: a made-up mission.</span> This text is never sent. For a real mission, the {info.label} receives its title, specification and branch, followed by your instructions for this seat.
              </>
            }
          />
        ) : null}
      </div>
      {seatInstructions ? (
        <SeatInstructionsEditor action={seatInstructions.action} instructions={seatInstructions.instructions} revision={seatInstructions.revision} />
      ) : role === "assistant" && veqiHref ? (
        <p className="border-t border-surface-border px-5 py-4 text-xs leading-5 text-muted-foreground" data-field="veqi-profile-note">
          Veqi&apos;s personality and instructions are its own, the same in Kairen, your browser and your messages: set them on{" "}
          <Link href={veqiHref} className="font-medium text-accent-strong underline-offset-2 hover:underline">
            Veqi&apos;s page
          </Link>
          .
        </p>
      ) : (
        <p className="border-t border-surface-border px-5 py-4 text-xs leading-5 text-muted-foreground">This seat takes no instructions: {name} follows Kairen&apos;s rules and prompts alone.</p>
      )}
      {additions ? (
        <div className="border-t border-surface-border px-5 pb-4 pt-2">
          <PromptText label="What your settings add, as sent" text={additions} kind="After Kairen's role" />
        </div>
      ) : null}
    </Card>
  );
}

function ToolsCard({ role, nature }: { role: AgentRole; nature?: AgentNature }) {
  const sheet = roleSheet(role, nature);
  const list = (items: string[], allowed: boolean) => (
    <ul className="mt-1.5 space-y-1.5">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-2 text-[13px] leading-5 text-foreground">
          <svg viewBox="0 0 12 12" className={`mt-1 h-3 w-3 shrink-0 ${allowed ? "text-success-strong" : "text-muted-foreground"}`} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={allowed ? "m2 6.5 2.5 2.5L10 3.5" : "M3 3l6 6M9 3l-6 6"} />
          </svg>
          {item}
        </li>
      ))}
    </ul>
  );
  return (
    <Card id="limits">
      <CardHeader title="Tools and limits" description="Fixed by Kairen, whatever the prompt says" />
      <div className="space-y-4 px-5 py-4">
        <div>
          <h3 className="text-xs text-muted-foreground">Can</h3>
          {list(sheet.can, true)}
        </div>
        <div>
          <h3 className="text-xs text-muted-foreground">Cannot</h3>
          {list(sheet.cannot, false)}
        </div>
      </div>
    </Card>
  );
}

/** What the skills and articles weigh: they are part of every call. */
function LibraryWeight({ chars, name }: { chars: number; name: string }) {
  if (chars === 0) return null;
  return (
    <p className="px-1 text-xs leading-5 text-muted-foreground" data-field="library-weight">
      {name} carries {chars.toLocaleString("en")} of {SEAT_LIBRARY_MAX_CHARS.toLocaleString("en")} characters of skills and knowledge: about {Math.ceil(chars / 4).toLocaleString("en")} tokens added to each call.
    </p>
  );
}

export function AgentSetup({ role, nature, runsAs, prompts, taskPreview, additions, seatEditor, seatInstructions, library, suggestions, veqiHref }: AgentSetupProps) {
  const name = roleNoun(role);
  // Rules and stand-ins send nothing to a model: what is written here waits for one.
  const unused = nature === "rules" || nature === "simulated";
  return (
    <div className="space-y-5">
      <Handoff role={role} nature={nature} />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="min-w-0 space-y-5">
          <PromptCard role={role} prompts={prompts} taskPreview={taskPreview} additions={additions} seatInstructions={seatInstructions} veqiHref={veqiHref} />
          {library && roleTakesArticles(role) ? (
            <>
              {unused ? (
                <p role="note" className="rounded-xl bg-warning-soft px-4 py-3 text-xs leading-5 text-warning-strong">
                  {name} runs on {nature === "rules" ? "Kairen's rules" : "the simulation"} for now, so skills and knowledge are not used. Choose an AI model in Engine to use them.
                </p>
              ) : null}
              {suggestions ? <SkillSuggestions {...suggestions} /> : null}
              <AgentLibrary kind="skill" role={role} {...library} />
              <AgentLibrary kind="knowledge" role={role} {...library} />
              {role === "developer" ? (
                <p className="px-1 text-xs leading-5 text-muted-foreground" data-field="developer-note">
                  {name}&apos;s task is written on the mission&apos;s GitHub issue, with these skills, articles and instructions: whoever can read the repository can read them.
                </p>
              ) : null}
              <LibraryWeight chars={libraryChars(library.library, role)} name={name} />
            </>
          ) : null}
        </div>
        <div className="min-w-0 space-y-5">
          <Card id="seat">
            <CardHeader title="Engine" description={`What runs behind ${name}, in every project`} action={<NatureBadge nature={nature} />} />
            {nature ? <p className="px-5 pt-4 text-xs leading-5 text-muted-foreground">{NATURE_INFO[nature].description}.</p> : null}
            {runsAs ? (
              <p role="note" className="mx-5 mt-3 rounded-lg bg-accent-soft px-2.5 py-2 text-xs leading-5 text-accent-strong" data-field="runs-as">
                Your missions run on your Claude plan, so {name} works on {runsAs} for now. The choice below applies with API keys.
              </p>
            ) : null}
            {seatEditor ? <SeatEditor role={role} {...seatEditor} /> : null}
          </Card>
          <ToolsCard role={role} nature={nature} />
        </div>
      </div>
    </div>
  );
}
