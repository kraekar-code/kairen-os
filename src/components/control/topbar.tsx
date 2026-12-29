import type { AgencySeat } from "./settings-agency";
import { DismissibleDetails, MenuLink } from "./outside-dismiss";
import { SettingsLauncher } from "./settings-panel";
import { BetaBadge } from "./ui";

/**
 * The account menu: the initial on an accent background, opening a menu with
 * the e-mail, the "Settings" entry (the Settings overlay), the "Agency" link
 * (the /agency page, Mission #303), the "Mac app" link (/mac-app, unless `macApp` is false)
 * and a "Sign out" form. Shared by the foot of the desktop
 * sidebar (`placement="above"`: the trigger spans the sidebar, shows the
 * e-mail under the first name, and the menu opens upwards) and the mobile
 * header; `compact` drops the first name and the chevron, and keeps the
 * trigger at least 44 px high on coarse pointers.
 */
export function AccountMenu({ initial, firstName, handle, signOutAction, compact = false, agency, macApp = true, account = false, people = false, placement = "below" }: { initial: string; firstName?: string; /** What they signed in with. */ handle: string; signOutAction: () => Promise<void>; compact?: boolean; agency?: readonly AgencySeat[]; macApp?: boolean; /** The account's own page, where accounts are separate. */ account?: boolean; /** Who is invited: for the hosts. */ people?: boolean; placement?: "below" | "above" }) {
  const above = placement === "above";
  return (
    <DismissibleDetails className={above ? "group relative w-full" : "group relative"}>
      <summary
        aria-label={compact ? "Account menu" : undefined}
        className={`flex cursor-pointer list-none items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-surface-alt${above ? " w-full" : ""} [&::-webkit-details-marker]:hidden${compact ? " pointer-coarse:min-h-11" : ""}`}
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-bold text-white" aria-hidden="true">
          {initial}
        </span>
        {compact ? null : (
          <>
            {above ? (
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-medium text-foreground">{firstName}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{handle}</span>
              </span>
            ) : (
              <span className="max-w-[8rem] truncate text-sm font-medium text-foreground">{firstName}</span>
            )}
            <svg viewBox="0 0 16 16" className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${above ? "rotate-180 group-open:rotate-0" : "group-open:rotate-180"}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m4 6 4 4 4-4" />
            </svg>
          </>
        )}
      </summary>
      <div className={`absolute z-30 rounded-xl border border-surface-border bg-surface-elevated p-1.5 shadow-lg ${above ? "inset-x-0 bottom-full mb-2" : "right-0 top-full mt-2 w-52"}`}>
        <p className="truncate px-2.5 py-1.5 text-xs text-muted-foreground">{handle}</p>
        <SettingsLauncher agency={agency} />
        <MenuLink href="/agency" className="block w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-surface-alt pointer-coarse:min-h-11">
          Agency
        </MenuLink>
        {macApp ? (
          <MenuLink href="/mac-app" className="block w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-surface-alt pointer-coarse:min-h-11">
            Mac app<BetaBadge show className="ml-2" />
          </MenuLink>
        ) : null}
        <MenuLink href="/settings/apps" className="block w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-surface-alt pointer-coarse:min-h-11">
          Connected apps
        </MenuLink>
        {people ? (
          <MenuLink href="/settings/people" className="block w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-surface-alt pointer-coarse:min-h-11">
            People
          </MenuLink>
        ) : null}
        {account ? (
          <MenuLink href="/settings/account" className="block w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-surface-alt pointer-coarse:min-h-11">
            Account
          </MenuLink>
        ) : null}
        <form action={signOutAction}>
          <button type="submit" className="w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-surface-alt">
            Sign out
          </button>
        </form>
      </div>
    </DismissibleDetails>
  );
}
