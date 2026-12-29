import { buttonClass } from "./ui";

/** Who the person is on GitHub, which they signed in with, and the way to choose the repositories Kairen may open. */
export function GitHubAccount({ login, installUrl }: { login: string; /** The Kairen GitHub App's own page, when its address is known. */ installUrl?: string }) {
  return (
    <div className="space-y-3 border-t border-surface-border px-5 py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 truncate text-sm text-foreground">
          Signed in as <span className="font-medium">{login}</span>
        </p>
        {installUrl ? (
          <a href={installUrl} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}>
            Choose repositories on GitHub
          </a>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">Kairen works on the repositories its GitHub App is installed on. It keeps your GitHub name, never a token of yours.</p>
    </div>
  );
}
