import { redirect } from "next/navigation";
import { auth, signIn } from "@/auth";
import { Logo } from "@/components/Logo";
import { separateAccounts } from "@/lib/accounts";
import { sanitizeCallbackPath } from "@/lib/auth/access";
import { memberStore } from "@/lib/auth/member-store";
import { isAdmitted } from "@/lib/auth/membership";
import { getAuthenticatedIdentity } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

type LoginPageProps = {
  searchParams: Promise<{
    callbackUrl?: string | string[];
    error?: string | string[];
    deleted?: string | string[];
  }>;
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** What the deployment still lacks for anyone to sign in. */
function missingVariables(github: boolean): string[] {
  const needed = {
    AUTH_SECRET: process.env.AUTH_SECRET,
    ...(github
      ? { KAIREN_GITHUB_APP_CLIENT_ID: process.env.KAIREN_GITHUB_APP_CLIENT_ID, KAIREN_GITHUB_APP_CLIENT_SECRET: process.env.KAIREN_GITHUB_APP_CLIENT_SECRET, KAIREN_HOSTS: process.env.KAIREN_HOSTS }
      : { AUTH_GOOGLE_ID: process.env.AUTH_GOOGLE_ID, AUTH_GOOGLE_SECRET: process.env.AUTH_GOOGLE_SECRET, KAIREN_ALLOWED_EMAILS: process.env.KAIREN_ALLOWED_EMAILS }),
  };
  return Object.entries(needed).flatMap(([name, value]) => (value?.trim() ? [] : [name]));
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" className="h-4 w-4" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.71v2.26h2.9c1.7-1.57 2.68-3.87 2.68-6.61z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.9-2.26c-.8.54-1.84.86-3.06.86-2.35 0-4.34-1.59-5.05-3.72H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.95 10.7A5.4 5.4 0 0 1 3.67 9c0-.59.1-1.16.28-1.7V4.97H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.03z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.51.46 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.97l2.99 2.33C4.66 5.17 6.65 3.58 9 3.58z" />
    </svg>
  );
}

function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const callbackUrl = sanitizeCallbackPath(first(params.callbackUrl));
  const error = first(params.error);
  // Separate accounts sign in with GitHub, shared ones with Google (auth.config.ts).
  const github = separateAccounts();
  const missing = missingVariables(github);
  const authConfigured = missing.length === 0;

  // Signed in, but not, or no longer, admitted here.
  let refused = false;
  let unchecked = false;
  if (authConfigured) {
    if (await getAuthenticatedIdentity()) redirect(callbackUrl);
    if (github) {
      const user = (await auth())?.user;
      // Only a member's admission is read from the store, which can be down.
      if (user?.id) refused = !(await isAdmitted({ id: user.id, login: user.login }, memberStore).catch(() => (unchecked = true)));
    }
  }

  const errorMessage =
    first(params.deleted) !== undefined
      ? null
      : unchecked
      ? "Kairen could not check your access just now. Try again in a moment."
      : error === "AccessDenied" || (refused && !error)
      ? github
        ? "This GitHub account has no invitation to this Kairen. Ask the person who runs it to invite your GitHub username."
        : "This Google account is not authorized to access Kairen."
      : error === "Desktop"
        ? "The Kairen app could not sign you in: the link expired or did not come from this app. Start again from the app."
        : error
        ? `${github ? "GitHub" : "Google"} sign-in could not be completed. Please try again.`
        : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-alt/50 px-6 py-12">
      <div className="w-full max-w-md rounded-3xl border border-surface-border bg-surface p-8 shadow-sm sm:p-10">
        <div className="flex justify-center">
          <Logo />
        </div>

        <div className="mt-8 text-center">
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">AI engineering control center</p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-foreground">Sign in to Kairen</h1>
          <p className="mx-auto mt-3 max-w-sm text-sm leading-6 text-muted-foreground">
            Continue with {github ? "your GitHub" : "an authorized Google"} account to manage your projects and the AI team that builds them.
          </p>
        </div>

        {first(params.deleted) !== undefined ? (
          <div className="mt-6 rounded-2xl border border-success/30 bg-success-soft px-4 py-3 text-sm text-success-strong" role="status">
            Your account and its data are deleted.
          </div>
        ) : null}

        {errorMessage ? (
          <div
            className="mt-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300"
            role="alert"
          >
            {errorMessage}
          </div>
        ) : null}

        {!authConfigured ? (
          <div className="mt-6 rounded-2xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-foreground" role="status">
            Signing in is not configured yet. Set {missing.join(", ")} on this deployment, then deploy it again.
          </div>
        ) : (
          <form
            className="mt-7"
            action={async () => {
              "use server";
              await signIn(github ? "github" : "google", { redirectTo: callbackUrl });
            }}
          >
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-3 rounded-full bg-navy px-5 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90"
            >
              {github ? <GitHubMark /> : <GoogleMark />}
              Continue with {github ? "GitHub" : "Google"}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-xs leading-5 text-muted-foreground">
          {github ? "Access is by invitation." : "Access is currently limited to approved Kairen accounts."}
        </p>
      </div>
    </main>
  );
}
