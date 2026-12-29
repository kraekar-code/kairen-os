import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { Logo } from "@/components/Logo";
import { buttonClass } from "@/components/control/ui";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { requestOrigin } from "@/lib/connector/origin";
import { readAuthorizationRequest } from "@/lib/connector/oauth";

export const metadata: Metadata = { title: "Connect an app — Kairen" };
export const dynamic = "force-dynamic";

const FIELDS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource"] as const;

const CAN = ["Read your projects, missions, explorations and ideas", "Create missions and explorations, which use your AI credit", "Pass on your answers to the agents' questions"];

/**
 * An app such as Claude asks to act in the person's account
 * (`lib/connector/oauth.ts`); the proxy sends a signed-out person through
 * /login first. Nothing is given before they press Allow.
 */
export default async function AuthorizePage({ searchParams }: PageProps<"/connect/authorize">) {
  const query = await searchParams;
  const param = (name: string) => {
    const value = query[name];
    return typeof value === "string" ? value : undefined;
  };
  const identity = (await getAuthenticatedIdentity()) ?? redirect("/login");
  const secret = process.env.AUTH_SECRET;
  const request = secret ? readAuthorizationRequest(param, requestOrigin(await headers()), secret) : undefined;

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-alt/50 px-6 py-12">
      <div className="w-full max-w-md rounded-3xl border border-surface-border bg-surface p-8 shadow-sm sm:p-10">
        <div className="flex justify-center">
          <Logo />
        </div>
        {request ? (
          <>
            <h1 className="mt-8 break-words text-center text-2xl font-bold tracking-tight text-foreground">{request.app.local ? "Connect an app on this computer?" : `Connect ${request.app.name} to Kairen?`}</h1>
            <p className="mt-3 break-words text-center text-sm leading-6 text-muted-foreground">
              {request.app.local ? (
                <>
                  It calls itself <span className="font-medium text-foreground">{request.app.name}</span>, which Kairen cannot check.{" "}
                </>
              ) : null}
              It will act as <span className="font-medium text-foreground">{identity.handle}</span>. Allow it only if you just started this yourself.
            </p>
            <div className="mt-6 space-y-3 rounded-xl border border-surface-border px-4 py-3 text-sm">
              <div>
                <p className="font-medium text-foreground">It can</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                  {CAN.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="font-medium text-foreground">It cannot</p>
                <p className="mt-1 text-muted-foreground">Merge, release, cancel or delete, or see your keys. A project on Autopilot still merges and releases its missions by itself.</p>
              </div>
            </div>
            <form method="post" action="/api/connect/decision" className="mt-7 space-y-2">
              {FIELDS.map((name) => {
                const value = param(name);
                return value === undefined ? null : <input key={name} type="hidden" name={name} value={value} />;
              })}
              <button type="submit" name="decision" value="allow" className={`${buttonClass("primary", "lg")} w-full`}>
                Allow
              </button>
              <button type="submit" name="decision" value="deny" className={`${buttonClass("ghost", "lg")} w-full`}>
                Cancel
              </button>
            </form>
            <p className="mt-4 text-center text-xs text-muted-foreground">Disconnect it at any time in Settings, Connected apps.</p>
          </>
        ) : (
          <p className="mt-8 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-strong" role="alert">
            This connection request is not valid. Start again from Claude.
          </p>
        )}
      </div>
    </main>
  );
}
