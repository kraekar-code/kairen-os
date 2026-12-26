import { redirect } from "next/navigation";
import { auth, signIn } from "@/auth";
import { Logo } from "@/components/Logo";
import { isAllowedEmail, sanitizeCallbackPath } from "@/lib/auth/access";

export const dynamic = "force-dynamic";

type LoginPageProps = {
  searchParams: Promise<{
    callbackUrl?: string | string[];
    error?: string | string[];
  }>;
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const callbackUrl = sanitizeCallbackPath(first(params.callbackUrl));
  const error = first(params.error);
  const authConfigured = Boolean(
    process.env.AUTH_SECRET &&
      process.env.AUTH_GOOGLE_ID &&
      process.env.AUTH_GOOGLE_SECRET &&
      process.env.KAIREN_ALLOWED_EMAILS,
  );

  if (authConfigured) {
    const session = await auth();
    if (session?.user?.id && isAllowedEmail(session.user.email, process.env.KAIREN_ALLOWED_EMAILS)) {
      redirect(callbackUrl);
    }
  }

  const errorMessage =
    error === "AccessDenied"
      ? "This Google account is not authorized to access Kairen."
      : error === "Desktop"
        ? "The Kairen app could not sign you in: the link expired or did not come from this app. Start again from the app."
        : error
        ? "Google sign-in could not be completed. Please try again."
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
            Continue with an authorized Google account to manage your projects and the AI team that builds them.
          </p>
        </div>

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
            Google authentication is not configured for this environment yet. Add the Auth.js and Google OAuth environment variables first.
          </div>
        ) : (
          <form
            className="mt-7"
            action={async () => {
              "use server";
              await signIn("google", { redirectTo: callbackUrl });
            }}
          >
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-3 rounded-full bg-navy px-5 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90"
            >
              <svg viewBox="0 0 18 18" className="h-4 w-4" aria-hidden="true">
                <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.71v2.26h2.9c1.7-1.57 2.68-3.87 2.68-6.61z" />
                <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.9-2.26c-.8.54-1.84.86-3.06.86-2.35 0-4.34-1.59-5.05-3.72H.96v2.33A9 9 0 0 0 9 18z" />
                <path fill="#FBBC05" d="M3.95 10.7A5.4 5.4 0 0 1 3.67 9c0-.59.1-1.16.28-1.7V4.97H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.03z" />
                <path fill="#EA4335" d="M9 3.58c1.32 0 2.51.46 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.97l2.99 2.33C4.66 5.17 6.65 3.58 9 3.58z" />
              </svg>
              Continue with Google
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-xs leading-5 text-muted-foreground">
          Access is currently limited to approved Kairen accounts.
        </p>
      </div>
    </main>
  );
}
