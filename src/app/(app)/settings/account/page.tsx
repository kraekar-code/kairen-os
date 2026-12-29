import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DeleteAccountForm } from "@/components/control/people";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";
import { accountLimits } from "@/lib/account-limits";
import { attachmentsEnabled, uploadedBytes } from "@/lib/attachments/blob";
import { isHost } from "@/lib/auth/membership";
import { openMissions } from "@/lib/control-plane/account-usage";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, loadSidebar } from "../../data";
import { deleteAccountAction } from "./actions";

export const metadata: Metadata = { title: "Account — Kairen" };
export const dynamic = "force-dynamic";
/** Deleting an account stops its missions on GitHub, one by one. */
export const maxDuration = 300;

/** Settings, Account: what the account may use here, and how to leave. Only where accounts are separate. */
export default async function AccountPage() {
  const user = await currentUser();
  const limits = accountLimits();
  if (!limits) notFound();
  const [projects, open, bytes] = await Promise.all([loadSidebar(user.id), openMissions(getControlPlane().store, user.id), attachmentsEnabled() ? uploadedBytes(user.id).catch(() => undefined) : undefined]);
  const usage: Array<[string, string]> = [
    ["Active projects", `${projects.length} of ${limits.projects}`],
    ["Open missions, over all your projects", `${open} of ${limits.missions}`],
    ...(attachmentsEnabled() ? [["Files", `${bytes === undefined ? "" : `${Math.ceil(bytes / (1024 * 1024))} of `}${limits.storageMb} MB`] as [string, string]] : []),
  ];
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Settings" title="Account" description={`Signed in with GitHub, as ${user.handle}`} />
      <Card labelledBy="account-limits">
        <CardHeader id="account-limits" title="What you can use here" description="Models and GitHub Actions run on your own accounts, with no limit from Kairen" />
        <dl className="divide-y divide-surface-border border-t border-surface-border">
          {usage.map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
              <dt className="min-w-0 text-muted-foreground">{label}</dt>
              <dd className="shrink-0 font-medium tabular-nums text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card labelledBy="account-deletion">
        <CardHeader id="account-deletion" title="Delete your account" description="For good: nothing can be brought back" />
        <DeleteAccountForm login={user.handle} host={isHost(user.login)} action={deleteAccountAction} />
      </Card>
    </div>
  );
}
