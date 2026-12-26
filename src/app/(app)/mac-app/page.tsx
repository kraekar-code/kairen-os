import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Card, CardHeader, EmptyState, ExternalLink, PageHeader, WorkingDot, buttonClass, cx, relativeTime } from "@/components/control/ui";
import { macAppBuildPlan, type MacAppStatus } from "@/lib/desktop/mac-app";
import { separateAccounts } from "@/lib/accounts";
import { macAppReleasesFromEnv } from "@/lib/desktop/mac-app-runtime";
import { currentUser, requestNow } from "../data";

export const metadata: Metadata = { title: "Mac app — Kairen" };

/** What the last press of "Build" did, from `/api/desktop/mac-app`'s redirect. */
const BUILD_NOTICES: Record<string, { tone: "info" | "danger"; text: string }> = {
  started: { tone: "info", text: "The build has started on GitHub. It takes about 10 minutes; reload this page to see it." },
  building: { tone: "info", text: "A build is already running. Reload this page in a few minutes." },
  current: { tone: "info", text: "The Mac app is already built for the latest Kairen release." },
  "no-release": { tone: "info", text: "Kairen has no release yet: the Mac app takes its version from the latest one." },
  unavailable: { tone: "danger", text: "Kairen is not connected to the repository that builds the Mac app. Set KAIREN_DESKTOP_REPOSITORY and the GitHub credentials." },
  failed: { tone: "danger", text: "GitHub refused to start the build. Check that Kairen's GitHub App may run workflows (Actions: read and write), then try again." },
};

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * Kairen for macOS, opened from the account menu: download the newest .dmg,
 * or build the app for the latest Kairen release (the Desktop workflow).
 */
export default async function MacAppPage({ searchParams }: PageProps<"/mac-app">) {
  await currentUser();
  const now = requestNow();
  const build = (await searchParams).build;
  const notice = typeof build === "string" ? BUILD_NOTICES[build] : undefined;
  if (separateAccounts()) notFound();
  const releases = macAppReleasesFromEnv();
  let status: MacAppStatus | undefined;
  let failed = false;
  if (releases) {
    try {
      status = await releases.status();
    } catch (error) {
      console.error("desktop.mac_app_status", error);
      failed = true;
    }
  }
  const plan = status ? macAppBuildPlan(status) : undefined;
  const latest = status?.latest;

  return (
    <div className="space-y-4 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Kairen for macOS" title="Mac app" beta description="Kairen in its own window, with the menu bar, ⌥⌘K for a quick idea and the unread count on the Dock. The app loads this site, so web releases reach it without a new download; a new build of the app is offered in the app itself." />

      {notice ? (
        <p role="status" className={cx("rounded-xl px-4 py-3 text-sm", notice.tone === "danger" ? "bg-danger-soft text-danger-strong" : "bg-info-soft text-info-strong")}>
          {notice.text}
        </p>
      ) : null}

      <Card>
        <CardHeader title="Download" description={latest ? `Version ${latest.version} · built ${relativeTime(latest.publishedAt, now)} · ${megabytes(latest.size)}` : "The newest build of the app, for Apple silicon and Intel Macs."} />
        {!releases ? (
          <EmptyState title="Not connected to GitHub">Set KAIREN_DESKTOP_REPOSITORY (owner/name) and Kairen&apos;s GitHub credentials to download and build the Mac app here.</EmptyState>
        ) : failed ? (
          <p className="m-5 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-strong">GitHub did not answer, so the builds cannot be listed. Reload the page in a minute.</p>
        ) : latest ? (
          <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-sm text-muted-foreground">
              <p className="truncate font-mono text-xs text-foreground">{latest.assetName}</p>
              <p className="mt-1 text-xs">The app is not signed by Apple yet: the first time, open it, choose Done, then System Settings → Privacy &amp; Security → Open Anyway. Once installed, it offers its own updates.</p>
            </div>
            <a href="/api/desktop/mac-app" className={cx(buttonClass("primary"), "pointer-coarse:min-h-11 shrink-0")}>
              Download Kairen {latest.version}
            </a>
          </div>
        ) : (
          <EmptyState title="No build yet">Build the app below; the download appears here when it is ready.</EmptyState>
        )}
      </Card>

      {releases && status ? (
        <Card>
          <CardHeader title="New version" description={status.kairenVersion ? `Latest Kairen release: ${status.kairenVersion}` : "Kairen has no release yet."} />
          <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-sm text-muted-foreground">
              {plan?.kind === "building" ? (
                <span className="inline-flex items-center gap-2">
                  <WorkingDot /> Building on GitHub…{" "}
                  {status.building ? <ExternalLink href={status.building.url}>Follow the build</ExternalLink> : null}
                </span>
              ) : plan?.kind === "current" ? (
                "The Mac app is up to date with the latest Kairen release."
              ) : plan?.kind === "build" ? (
                `Build the Mac app as version ${plan.version}. It takes about 10 minutes.`
              ) : (
                "A build takes its version from the latest Kairen release."
              )}
            </p>
            <form action="/api/desktop/mac-app" method="post" className="shrink-0">
              <button type="submit" disabled={plan?.kind !== "build"} className={cx(buttonClass(latest ? "secondary" : "primary"), "pointer-coarse:min-h-11")}>
                {plan?.kind === "build" ? `Build version ${plan.version}` : "Build"}
              </button>
            </form>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
