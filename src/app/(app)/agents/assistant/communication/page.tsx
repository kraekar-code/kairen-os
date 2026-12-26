import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CommunicationSettings } from "@/components/control/communication-settings";
import { Card, EmptyState, PageHeader, buttonClass } from "@/components/control/ui";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { isFeatureBeta, VEQI_MULTI_CHANNEL_FLAG, veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { updateCommunicationAction } from "../../../actions";
import { currentUser } from "../../../data";

export const metadata: Metadata = { title: "Communication settings — Kairen" };

/** Veqi's Communication settings (/agents/assistant/communication): behind the `ren-multi-channel` flag, not found while it is off. */
export default async function CommunicationPage() {
  if (!veqiMultiChannelEnabled()) notFound();
  const user = await currentUser();
  const settings = await getControlPlane().service.communicationSettings(user.id).catch(() => undefined);

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Assistant" title="Communication settings" beta={isFeatureBeta(VEQI_MULTI_CHANNEL_FLAG)} description="Where and when Veqi reaches you outside Kairen." />
      {settings ? (
        <CommunicationSettings key={settings.revision} action={updateCommunicationAction} {...settings} />
      ) : (
        <Card>
          <EmptyState title="The communication settings could not be loaded">
            <Link href="/agents/assistant/communication" className={buttonClass("secondary", "sm")}>
              Retry
            </Link>
          </EmptyState>
        </Card>
      )}
    </div>
  );
}
