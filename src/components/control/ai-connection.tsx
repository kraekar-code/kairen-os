"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { KnownProvider } from "@/lib/ai-providers";
import type { AiMode } from "@/lib/control-plane/domain/ai";
import type { ActionState } from "./action-state";
import { ActionButton, ActionResult, useFormActionState } from "./forms";
import { buttonClass, cx } from "./ui";

type FormAction = (state: ActionState, form: FormData) => Promise<ActionState>;

/** One option among a few, as a card: the choice of who pays, or of a provider. */
export function ChoiceCard({ selected, onSelect, label, tagline, note }: { selected: boolean; onSelect: () => void; label: string; tagline: string; note?: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cx("rounded-lg border px-3 py-2.5 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-accent-soft pointer-coarse:min-h-11", selected ? "border-accent bg-accent-soft" : "border-surface-border bg-surface hover:border-surface-border-strong")}
    >
      <span className="block text-[13px] font-semibold text-foreground">{label}</span>
      <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">{tagline}</span>
      {note ? <span className="mt-1 block text-[11.5px] font-medium leading-snug text-warning-strong">{note}</span> : null}
    </button>
  );
}

/** Who pays for the missions. The plan's steps show as soon as it is picked, before anything is saved. */
export function AiModeForm({ action, mode, keys, plan }: { action: FormAction; mode: AiMode; keys: ReactNode; plan: ReactNode }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [picked, setPicked] = useState<AiMode>(mode);
  return (
    <div className="border-t border-surface-border">
      <form action={formAction} onSubmit={onSubmit} className="space-y-4 px-5 py-4">
        <input type="hidden" name="mode" value={picked} />
        <div role="radiogroup" aria-label="Who pays for the missions" className="grid gap-2 sm:grid-cols-2">
          <ChoiceCard selected={picked === "api"} onSelect={() => setPicked("api")} label="API keys" tagline="Every agent answers right away. You pay each provider for what they use." />
          <ChoiceCard selected={picked === "plan"} onSelect={() => setPicked("plan")} label="Claude plan" tagline="Your Pro or Max plan, no API key. Each step runs on GitHub Actions and takes a few minutes." />
        </div>
        {picked !== mode ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-muted-foreground">{picked === "plan" ? "Follow the steps below first. Kairen checks them before it switches." : "New steps will use your API keys."}</p>
            <button type="submit" disabled={pending} className={cx(buttonClass("primary", "sm"), "shrink-0")}>
              {pending ? "Checking…" : picked === "plan" ? "Use my Claude plan" : "Use API keys"}
            </button>
          </div>
        ) : null}
        <ActionResult state={state} />
      </form>
      <div className="border-t border-surface-border">{picked === "plan" ? plan : keys}</div>
    </div>
  );
}

export interface AiKeyView {
  provider: KnownProvider;
  label: string;
  /** What the key is for, in a few words. */
  use: string;
  variable: string;
  source: "environment" | "stored" | "unreadable" | "none";
  hint?: string;
  /** Where the provider makes keys. */
  url: string;
}

/** One provider's key: where it comes from, and the field to enter one. The stored key itself never comes back. */
export function AiKeyRow({ view, canStore, save, remove }: { view: AiKeyView; canStore: boolean; save: FormAction; remove: () => Promise<ActionState> }) {
  const { provider, label, use, variable, source, hint, url } = view;
  const { state, formAction, onSubmit, pending } = useFormActionState(save);
  const [replacing, setReplacing] = useState(false);
  const entering = canStore && (source === "none" || source === "unreadable" || (source === "stored" && replacing && !state.ok));
  const id = `ai-key-${provider}`;
  return (
    <div className="space-y-2 px-5 py-4" data-provider={provider} data-source={source}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{label}</p>
          <p className="text-xs text-muted-foreground">{use}</p>
        </div>
        {source === "environment" ? (
          <span className="text-xs text-success-strong">Set on the deployment</span>
        ) : source === "stored" ? (
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-xs text-success-strong">
              Stored, ends in <span className="font-mono">{hint}</span>
            </span>
            <button type="button" onClick={() => setReplacing(!replacing)} className={buttonClass("ghost", "sm")}>
              {entering ? "Cancel" : "Replace"}
            </button>
            <ActionButton action={remove} label="Remove" pendingLabel="Removing…" variant="ghost" size="sm" confirm={`Remove the ${label} key from Kairen?`} />
          </div>
        ) : null}
      </div>
      {source === "environment" ? (
        <p className="text-[11px] text-muted-foreground">
          <span className="font-mono">{variable}</span> wins over a key entered here. Remove it from the deployment to manage the key in Kairen.
        </p>
      ) : null}
      {source === "unreadable" ? <p className="text-xs text-danger-strong">The stored key can no longer be read, because AUTH_SECRET changed. Enter it again.</p> : null}
      {!canStore && source !== "environment" ? (
        <p className="text-xs text-warning-strong">
          Kairen needs AUTH_SECRET to encrypt a key. Set it, or set <span className="font-mono">{variable}</span> on the deployment.
        </p>
      ) : null}
      {entering ? (
        <form action={formAction} onSubmit={onSubmit} className="space-y-1.5">
          <label htmlFor={id} className="block text-xs font-medium text-foreground">
            {label} API key
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id={id}
              name="key"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 rounded-lg border border-surface-border-strong bg-surface px-3 py-2 font-mono text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
            />
            <button type="submit" disabled={pending} className={cx(buttonClass("secondary"), "shrink-0")}>
              {pending ? "Testing…" : "Test and save"}
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Kairen tests the key, then stores it encrypted.{" "}
            <a href={url} target="_blank" rel="noreferrer" className="font-medium text-accent-strong hover:underline">
              Get a key
            </a>
          </p>
        </form>
      ) : null}
      <ActionResult state={state} />
    </div>
  );
}

export interface CompatibleView {
  source: "environment" | "stored" | "unreadable" | "none";
  url?: string;
  models: string[];
  keyed: boolean;
  hint?: string;
}

const FIELD = "block w-full min-w-0 rounded-lg border border-surface-border-strong bg-surface px-3 py-2 font-mono text-sm text-foreground placeholder:text-muted-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft";

/** Another service that speaks OpenAI's API: its address, its key when it has one, and the models to offer. Each model is tested before it is saved. */
export function CompatibleService({ view, canStore, save, remove }: { view: CompatibleView; canStore: boolean; save: FormAction; remove: () => Promise<ActionState> }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(save);
  const { source, url, models, keyed, hint } = view;
  if (source === "environment") {
    return (
      <div className="space-y-2 px-5 py-4" data-source={source}>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 truncate font-mono text-sm text-foreground">{url ?? "Address not usable"}</p>
          <span className={cx("shrink-0 text-xs", url ? "text-success-strong" : "text-danger-strong")}>Set on the deployment</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {models.length ? (
            <span className="break-words font-mono">{models.join(", ")}</span>
          ) : (
            <>
              No model named: list them in <span className="font-mono">KAIREN_COMPATIBLE_MODELS</span>.
            </>
          )}
        </p>
        <p className="text-[11px] text-muted-foreground">
          <span className="font-mono">KAIREN_COMPATIBLE_URL</span> wins over a service entered here, and its models are not tested. Remove it from the deployment to manage the service in Kairen.
        </p>
      </div>
    );
  }
  return (
    <div data-source={source}>
      <form action={formAction} onSubmit={onSubmit} className="space-y-4 px-5 py-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <label htmlFor="compatible-url" className="block text-xs font-medium text-foreground">
              Address
            </label>
            <input id="compatible-url" name="url" type="url" required defaultValue={url} placeholder="https://openrouter.ai/api/v1" autoComplete="off" spellCheck={false} className={FIELD} />
            <p className="text-[11px] text-muted-foreground">The base address from the service&apos;s documentation. It usually ends in /v1.</p>
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor="compatible-key" className="block text-xs font-medium text-foreground">
              API key
            </label>
            <input id="compatible-key" name="key" type="password" disabled={!canStore} autoComplete="off" spellCheck={false} className={cx(FIELD, "disabled:opacity-60")} />
            {source === "unreadable" ? (
              <p className="text-xs text-danger-strong">The stored key can no longer be read, because AUTH_SECRET changed. Enter it again.</p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                {!canStore ? (
                  "Kairen needs AUTH_SECRET to encrypt a key. Only a service without a key can be added."
                ) : keyed ? (
                  <>
                    Stored, ends in <span className="font-mono">{hint}</span>. Leave empty to keep it.
                  </>
                ) : (
                  "Leave empty if the service has none, such as Ollama."
                )}
              </p>
            )}
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="compatible-models" className="block text-xs font-medium text-foreground">
            Models
          </label>
          <textarea id="compatible-models" name="models" required rows={3} defaultValue={models.join("\n")} placeholder="mistralai/mistral-large" autoComplete="off" spellCheck={false} className={FIELD} />
          <p className="text-[11px] text-muted-foreground">One per line, named as the service names them. Kairen tests each one with a few short calls: a structured answer and a tool. If one fails, nothing is saved.</p>
        </div>
        <button type="submit" disabled={pending} className={buttonClass("secondary")}>
          {pending ? "Testing the models…" : "Test and save"}
        </button>
        {pending ? null : <ActionResult state={state} />}
      </form>
      {source !== "none" ? (
        <div className="flex flex-col gap-2 border-t border-surface-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">Seats on this service need another model once it is removed.</p>
          <ActionButton action={remove} label="Remove" pendingLabel="Removing…" variant="ghost" size="sm" confirm="Remove this service, its key and its models from Kairen?" />
        </div>
      ) : null}
    </div>
  );
}

/** What to do once, outside Kairen, for the missions to run on a Claude plan. */
export function PlanSteps({ readiness }: { readiness: ReactNode }) {
  return (
    <div className="space-y-4 px-5 py-4">
      <ol className="list-decimal space-y-3 pl-5 text-sm text-foreground marker:text-muted-foreground">
        <li>
          On your computer, run <code className="rounded bg-surface-alt px-1.5 py-0.5 font-mono text-xs">claude setup-token</code> in a terminal, and sign in with your Claude plan.
        </li>
        <li>
          In your private runner repository on GitHub, open Settings, Secrets and variables, Actions. Create the secret <code className="rounded bg-surface-alt px-1.5 py-0.5 font-mono text-xs">CLAUDE_CODE_OAUTH_TOKEN</code> and paste the token there.
        </li>
        <li>Come back here and check.</li>
      </ol>
      <p className="rounded-xl bg-info-soft px-4 py-3 text-xs text-info-strong">Never paste this token into Kairen. It stays in GitHub: Kairen only checks that the secret exists. Kairen never falls back on an API key either: at your plan&apos;s limit, the missions wait and say so.</p>
      {readiness}
    </div>
  );
}

/** The Settings overlay's AI connection tab: what it is, and the page where it is set. */
export function ConnectionTab({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground">Choose who pays for your missions, API keys or your Claude plan, and add Veqi&apos;s keys.</p>
      <Link href="/settings/connection" onClick={onNavigate} className={buttonClass("secondary")}>
        Open AI connection
      </Link>
    </div>
  );
}
