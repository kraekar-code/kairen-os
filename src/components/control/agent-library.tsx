"use client";

import Link from "next/link";
import { useState } from "react";
import type { ActionState } from "./action-state";
import { ROLE_INFO, roleNoun } from "@/lib/control-plane/agents/catalog";
import { ARTICLE_MAX_CHARS, ARTICLE_TITLE_MAX_CHARS, articleRoles } from "@/lib/control-plane/agents/library";
import { type ArticleEffect, effectLine } from "@/lib/control-plane/agents/article-effect";
import type { AgentArticle, AgentArticleKind, AgentRole, SkillSuggestion } from "@/lib/control-plane/domain/types";
import { ActionButton, ActionResult, useFormActionState } from "./forms";
import { buttonClass, Card, CardHeader, cx } from "./ui";

/**
 * One agent's skills, or its knowledge articles, from the owner's library
 * (`agents/library.ts`): written and edited in place, given to several
 * agents, turned on or off for this one.
 */

export interface AgentLibraryProps {
  role: AgentRole;
  /** The whole library, both kinds: what other agents have can be turned on here. */
  library: readonly AgentArticle[];
  /** The team's revision the page was read at: a save over a newer one is refused. */
  revision: number;
  /** What each article changed on this agent's missions, by id; absent when it could not be read. */
  effects?: Readonly<Record<string, ArticleEffect>>;
  save: (state: ActionState, form: FormData) => Promise<ActionState>;
  setRole: (id: string, role: AgentRole, given: boolean, revision: number) => Promise<ActionState>;
  remove: (id: string, revision: number) => Promise<ActionState>;
}

const COPY: Record<AgentArticleKind, { title: string; description: (name: string) => string; add: string; noun: string; empty: (name: string) => string; contentLabel: string; contentHint: string }> = {
  skill: {
    title: "Skills",
    description: (name) => `Ways of working ${name} follows`,
    add: "Add a skill",
    noun: "skill",
    empty: (name) => `No skill yet. Write down how you want ${name} to work, like a checklist to go through every time.`,
    contentLabel: "What to do, step by step",
    contentHint: "Say when it applies, then the steps.",
  },
  knowledge: {
    title: "Knowledge",
    description: (name) => `Articles ${name} reads before every answer`,
    add: "Add an article",
    noun: "article",
    empty: (name) => `No article yet. Write what ${name} should know in every project: your customers, your vocabulary, your technical choices.`,
    contentLabel: "What to know",
    contentHint: "Facts, not orders: how to work belongs in a skill.",
  },
};

const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field";
const LABEL = "mb-1 block text-xs font-medium text-muted-foreground";

function ArticleForm({ kind, role, article, suggestion, revision, save, remove, close }: { kind: AgentArticleKind; role: AgentRole; article?: AgentArticle; /** The suggestion the skill is written from: saving it settles it. */ suggestion?: SkillSuggestion; close: () => void } & Pick<AgentLibraryProps, "revision" | "save"> & Partial<Pick<AgentLibraryProps, "remove">>) {
  const { state, formAction, onSubmit, pending } = useFormActionState(async (previous, form) => {
    const result = await save(previous, form);
    if (result.ok) close();
    return result;
  });
  const [length, setLength] = useState((article ?? suggestion)?.content.length ?? 0);
  const copy = COPY[kind];
  const id = `${kind}-${(article ?? suggestion)?.id ?? "new"}`;
  const given = article?.roles ?? [role];
  return (
    <div className="border-t border-surface-border bg-surface-alt/50 px-5 py-4">
      <form action={formAction} onSubmit={onSubmit} className="space-y-3" data-field={`${kind}-form`}>
        <input type="hidden" name="revision" value={revision} />
        <input type="hidden" name="kind" value={kind} />
        {article ? <input type="hidden" name="id" value={article.id} /> : null}
        {suggestion ? <input type="hidden" name="suggestion" value={suggestion.id} /> : null}
        <div>
          <label htmlFor={`${id}-title`} className={LABEL}>
            Title
          </label>
          <input id={`${id}-title`} name="title" required maxLength={ARTICLE_TITLE_MAX_CHARS} defaultValue={(article ?? suggestion)?.title} autoComplete="off" aria-invalid={state.field === "title" || undefined} className={FIELD} />
        </div>
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`${id}-content`} className={LABEL}>
              {copy.contentLabel}
            </label>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {length.toLocaleString("en")} / {ARTICLE_MAX_CHARS.toLocaleString("en")}
            </span>
          </div>
          <textarea
            id={`${id}-content`}
            name="content"
            required
            rows={8}
            maxLength={ARTICLE_MAX_CHARS}
            defaultValue={(article ?? suggestion)?.content}
            onChange={(event) => setLength(event.target.value.length)}
            aria-describedby={`${id}-hint`}
            aria-invalid={state.field === "content" || undefined}
            className={FIELD}
          />
          <p id={`${id}-hint`} className="mt-1 text-[11px] text-muted-foreground">
            {copy.contentHint}
          </p>
        </div>
        <fieldset>
          <legend className={LABEL}>Given to</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {articleRoles().map((candidate) => (
              <label key={candidate} className="inline-flex items-center gap-1.5 py-1 text-xs text-foreground pointer-coarse:min-h-11">
                <input type="checkbox" name="roles" value={candidate} defaultChecked={given.includes(candidate)} className="h-4 w-4 accent-accent" />
                {ROLE_INFO[candidate].firstName}
                <span className="text-muted-foreground">{ROLE_INFO[candidate].label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
            {pending ? "Saving…" : `Save ${copy.noun}`}
          </button>
          <button type="button" onClick={close} className={buttonClass("ghost", "sm")}>
            Cancel
          </button>
        </div>
        <ActionResult state={state} errorsOnly />
      </form>
      {article && remove ? (
        <ActionButton action={() => remove(article.id, revision)} label={`Delete ${copy.noun}`} pendingLabel="Deleting…" variant="danger" size="sm" className="mt-3" confirm={`Delete “${article.title}” for every agent it is given to?`} />
      ) : null}
    </div>
  );
}

/** Who else has it: "also Victor", "also Victor and Theo". */
function sharedWith(article: AgentArticle, role: AgentRole): string {
  const others = article.roles.filter((candidate) => candidate !== role).map(roleNoun);
  if (others.length === 0) return "";
  if (others.length > 3) return ` · also given to ${others.length} other agents`;
  return ` · also given to ${new Intl.ListFormat("en").format(others)}`;
}

const TREND = {
  better: { label: "Fewer sent back", className: "bg-success-soft text-success-strong" },
  worse: { label: "More sent back", className: "bg-warning-soft text-warning-strong" },
  same: { label: "No difference", className: "bg-surface-alt text-muted-foreground" },
} as const;

/** What the article changed on the agent's missions, once there are enough to compare. */
function EffectLine({ effect }: { effect?: ArticleEffect }) {
  if (!effect) return null;
  const { text, trend } = effectLine(effect);
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-field="article-effect">
      {trend ? <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium", TREND[trend].className)}>{TREND[trend].label}</span> : null}
      <span className="tabular-nums">{text}</span>
    </p>
  );
}

export interface SkillSuggestionsProps {
  suggestions: readonly SkillSuggestion[];
  revision: number;
  /** Why Kairen cannot look now; absent: it can. */
  unavailable?: string;
  save: AgentLibraryProps["save"];
  look: () => Promise<ActionState>;
  add: (id: string, revision: number) => Promise<ActionState>;
  dismiss: (id: string, revision: number) => Promise<ActionState>;
}

/** The skills Kairen wrote for the Developer from repeated defects (`skill-learning.ts`): each is added as it is, edited first, or dismissed. */
export function SkillSuggestions({ suggestions, revision, unavailable, save, look, add, dismiss }: SkillSuggestionsProps) {
  const [open, setOpen] = useState<string>();
  const name = roleNoun("developer");
  const reviewers = `${roleNoun("qa")} or ${roleNoun("code_review")}`;
  return (
    <Card id="suggested-skills">
      <CardHeader
        title="Suggested skills"
        description={`Written from what ${reviewers} keeps sending back`}
        count={suggestions.length || undefined}
        action={<ActionButton action={look} label="Look for repeated defects" pendingLabel="Reading…" size="sm" disabled={Boolean(unavailable)} />}
      />
      {unavailable ? <p className="px-5 pt-4 text-xs leading-5 text-muted-foreground">Kairen cannot look now: {unavailable}</p> : null}
      {suggestions.length === 0 ? (
        <p className="px-5 py-5 text-xs leading-5 text-muted-foreground">
          Nothing suggested. When {reviewers} sends back the same defect on several missions, Kairen writes a skill here for {name}. It looks by itself after every 3 missions sent back, one call to the Product Owner&apos;s model each time.
        </p>
      ) : (
        <ul className="divide-y divide-surface-border">
          {suggestions.map((suggestion) => (
            <li key={suggestion.id} data-field="skill-suggestion">
              <div className="space-y-2 px-5 py-4">
                <h3 className="text-[13px] font-semibold text-foreground">{suggestion.title}</h3>
                <p className="text-xs leading-5 text-muted-foreground">{suggestion.reason}</p>
                <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  <span className="text-muted-foreground">Seen on</span>
                  {suggestion.evidence.map((entry) => (
                    <Link key={`${entry.projectSlug}-${entry.missionNumber}`} href={`/projects/${entry.projectSlug}/missions/${entry.missionNumber}`} title={entry.missionTitle} className="font-medium text-accent-strong underline-offset-2 hover:underline">
                      {entry.projectName} #{entry.missionNumber}
                    </Link>
                  ))}
                </p>
                {open === suggestion.id ? null : <p className="whitespace-pre-wrap break-words rounded-lg bg-surface-alt px-3 py-2.5 text-[13px] leading-5 text-foreground">{suggestion.content}</p>}
                {open === suggestion.id ? null : (
                  <div className="flex flex-wrap items-start gap-2 pt-1">
                    <ActionButton action={() => add(suggestion.id, revision)} label={`Give it to ${name}`} pendingLabel="Adding…" size="sm" />
                    <button type="button" onClick={() => setOpen(suggestion.id)} className={buttonClass("ghost", "sm")}>
                      Edit first
                    </button>
                    <ActionButton action={() => dismiss(suggestion.id, revision)} label="Dismiss" pendingLabel="Dismissing…" variant="ghost" size="sm" />
                  </div>
                )}
              </div>
              {open === suggestion.id ? <ArticleForm kind="skill" role="developer" suggestion={suggestion} revision={revision} save={save} close={() => setOpen(undefined)} /> : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function AgentLibrary({ kind, role, library, revision, effects, save, setRole, remove }: AgentLibraryProps & { kind: AgentArticleKind }) {
  // The article being edited, "new" for one being written.
  const [open, setOpen] = useState<string>();
  const copy = COPY[kind];
  const name = roleNoun(role);
  const articles = library.filter((article) => article.kind === kind);
  const given = articles.filter((article) => article.roles.includes(role));
  const others = articles.filter((article) => !article.roles.includes(role));
  const close = () => setOpen(undefined);
  const form = { kind, role, revision, save, remove, close };
  return (
    <Card id={kind === "skill" ? "skills" : "knowledge"}>
      <CardHeader
        title={copy.title}
        description={copy.description(name)}
        count={given.length}
        action={
          <button type="button" onClick={() => setOpen(open === "new" ? undefined : "new")} aria-expanded={open === "new"} className={buttonClass("secondary", "sm")}>
            {copy.add}
          </button>
        }
      />
      {open === "new" ? <ArticleForm {...form} /> : null}
      {given.length === 0 && open !== "new" ? <p className="px-5 py-5 text-xs leading-5 text-muted-foreground">{copy.empty(name)}</p> : null}
      {given.length ? (
        <ul className="divide-y divide-surface-border" data-field={`${kind}-given`}>
          {given.map((article) => (
            <li key={article.id}>
              <div className="flex items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-foreground">{article.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {article.content.length.toLocaleString("en")} characters{sharedWith(article, role)}
                  </p>
                  <EffectLine effect={effects?.[article.id]} />
                </div>
                <div className="flex shrink-0 items-start gap-1.5">
                  <ActionButton action={() => setRole(article.id, role, false, revision)} label="Turn off" pendingLabel="Turning off…" variant="ghost" size="sm" />
                  <button type="button" onClick={() => setOpen(open === article.id ? undefined : article.id)} aria-expanded={open === article.id} aria-label={`Edit ${article.title}`} className={buttonClass("secondary", "sm")}>
                    Edit
                  </button>
                </div>
              </div>
              {open === article.id ? <ArticleForm {...form} article={article} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {others.length ? (
        <div className="border-t border-surface-border bg-surface-alt/50 px-5 py-3" data-field={`${kind}-others`}>
          <h3 className="text-xs font-medium text-muted-foreground">Also in your library, off for {name}</h3>
          <ul className="mt-1">
            {others.map((article) => (
              <li key={article.id} className="flex items-center justify-between gap-3 py-1">
                <span className="truncate text-[13px] text-foreground">{article.title}</span>
                <ActionButton action={() => setRole(article.id, role, true, revision)} label="Turn on" pendingLabel="Turning on…" size="sm" />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}
