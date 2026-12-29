import { redirect } from "next/navigation";
import { Logo } from "@/components/Logo";
import { buttonClass } from "@/components/control/ui";
import { isChallenge } from "@/lib/auth/desktop-handoff";
import { getAuthenticatedIdentity } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

/**
 * Step 2 of the macOS app's sign-in (`lib/auth/desktop-handoff.ts`), opened in
 * the browser by the app; the proxy sends a signed-out owner through /login
 * first. The owner confirms before the code is issued, so a link alone never
 * signs anything in.
 */
export default async function DesktopConnectPage({ searchParams }: PageProps<"/desktop/connect">) {
  const raw = (await searchParams).challenge;
  const challenge = Array.isArray(raw) ? raw[0] : raw;
  const identity = (await getAuthenticatedIdentity()) ?? redirect("/login");

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-alt/50 px-6 py-12">
      <div className="w-full max-w-md rounded-3xl border border-surface-border bg-surface p-8 shadow-sm sm:p-10">
        <div className="flex justify-center">
          <Logo />
        </div>
        {isChallenge(challenge) && identity.email ? (
          <>
            <h1 className="mt-8 text-center text-2xl font-bold tracking-tight text-foreground">Sign in to the Kairen app?</h1>
            <p className="mt-3 text-center text-sm leading-6 text-muted-foreground">
              The Kairen app on this Mac asked to sign in as <span className="font-medium text-foreground">{identity.email}</span>. Continue only if you just started it from the app.
            </p>
            <form method="post" action="/api/desktop/code" className="mt-7">
              <input type="hidden" name="challenge" value={challenge} />
              <button type="submit" className={buttonClass("primary", "lg")}>
                Open the Kairen app
              </button>
            </form>
          </>
        ) : (
          <p className="mt-8 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-strong" role="alert">
            This sign-in link is not valid. Start again from the Kairen app.
          </p>
        )}
      </div>
    </main>
  );
}
