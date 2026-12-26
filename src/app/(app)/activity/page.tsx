import type { Metadata } from "next";
import { CompactActivity } from "@/components/control/control-center";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";
import { currentUser, loadActivityFeed, requestNow } from "../data";

export const metadata: Metadata = { title: "Activity — Kairen" };

/** What happened across every project, newest first. */
export default async function ActivityPage() {
  const user = await currentUser();
  const activity = await loadActivityFeed(user.id);
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Activity" description="Agent work, GitHub events and your decisions, across every project." />
      <Card>
        <CardHeader title="Recent activity" description={activity.length >= 100 ? "The latest 100 events" : undefined} />
        <CompactActivity activity={activity} now={requestNow()} />
      </Card>
    </div>
  );
}
