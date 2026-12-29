"use client";

import { useId } from "react";
import type { Member } from "@/lib/auth/membership";
import type { ActionState } from "./action-state";
import { ActionButton, ActionResult, useFormActionState } from "./forms";
import { buttonClass, cx } from "./ui";

type FormAction = (state: ActionState, form: FormData) => Promise<ActionState>;

const FIELD = "field w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft sm:text-sm";
const LABEL = "block text-xs font-medium text-foreground";

/** Lets one more person in, by their GitHub username. */
export function InviteForm({ action }: { action: FormAction }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const id = useId();
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-3 border-t border-surface-border px-5 py-4">
      <label htmlFor={id} className={LABEL}>
        GitHub username
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input id={id} name="login" type="text" required maxLength={100} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="octocat" className={cx(FIELD, "sm:max-w-sm")} />
        <button type="submit" disabled={pending} className={cx(buttonClass("primary"), "shrink-0")}>
          {pending ? "Inviting…" : "Invite"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

const day = (at: string) => new Date(at).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** One invited person: where they are, and the way to remove them. */
export function PersonRow({ member, remove }: { member: Member; remove: () => Promise<ActionState> }) {
  const { login, invitedAt, joinedAt, leavingAt } = member;
  const confirm = joinedAt ? `Remove ${login}? Their missions stop, and their projects, files and keys on this Kairen are deleted for good.` : `Withdraw the invitation of ${login}?`;
  return (
    <li className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">{login}</p>
        <p className={cx("text-xs", leavingAt ? "text-warning-strong" : "text-muted-foreground")}>
          {leavingAt ? "Shut out. Their data is still being deleted: Kairen finishes by itself, or finish now" : joinedAt ? `Joined ${day(joinedAt)}` : `Invited ${day(invitedAt)}, not signed in yet`}
        </p>
      </div>
      <ActionButton action={remove} label={leavingAt ? "Finish deleting" : joinedAt ? "Remove" : "Withdraw"} pendingLabel="Deleting…" variant={joinedAt ? "danger" : "ghost"} size="sm" confirm={confirm} className="shrink-0" />
    </li>
  );
}

/** Leaving for good: what goes, what stays, and the username typed as the confirmation. */
export function DeleteAccountForm({ login, host, action }: { login: string; host: boolean; action: FormAction }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const id = useId();
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-4 border-t border-surface-border px-5 py-4">
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>Kairen stops your missions, closes their issues and open pull requests as long as it can reach GitHub, then deletes your projects, conversations, files and keys.</p>
        <p>What is on GitHub stays yours: your repositories, and in each the Developer&apos;s workflow and the ANTHROPIC_API_KEY secret. Remove those and uninstall the GitHub App there if you no longer want them.</p>
        <p>{host ? "You run this Kairen, so you can sign in again, to an empty account." : "To come back, you will need a new invitation."}</p>
      </div>
      <div className="space-y-2">
        <label htmlFor={id} className={LABEL}>
          Type {login} to confirm
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input id={id} name="login" type="text" required autoComplete="off" autoCapitalize="none" spellCheck={false} className={cx(FIELD, "sm:max-w-sm")} />
          <button type="submit" disabled={pending} className={cx(buttonClass("danger"), "shrink-0")}>
            {pending ? "Deleting…" : "Delete my account"}
          </button>
        </div>
      </div>
      <ActionResult state={state} />
    </form>
  );
}
