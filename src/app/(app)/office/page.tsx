import type { Metadata } from "next";
import { KairenHq } from "@/components/control/hq/kairen-hq";
import { hqActivity, hqItems } from "@/components/control/hq/real-data";
import { AutoRefresh } from "@/components/control/navigation";
import { ButtonLink, PageHeader } from "@/components/control/ui";
import { currentUser, loadDashboard, loadWorkflows, requestNow } from "../data";

export const metadata: Metadata = { title: "Kairen HQ — Kairen" };

/** The Atrium as Kairen HQ: a living 3D office where each agent works, meets and waits where its real work puts it. */
export default async function OfficePage() {
  const user = await currentUser();
  const now = requestNow();
  const [{ workflow, activity }, { items: active }] = await Promise.all([loadDashboard(user.id), loadWorkflows(user.id, now)]);

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      {/* Read again every 15 s: what changed moves the agents. */}
      <AutoRefresh intervalMs={15_000} />
      <PageHeader
        eyebrow="Atrium"
        title="Kairen HQ"
        beta
        description="Your agents at work in their office: who builds, who reviews, who meets, who is blocked. Click a room or an agent to look closer."
        actions={<ButtonLink href="/">Dashboard</ButtonLink>}
      />
      <KairenHq items={hqItems(workflow, active)} activity={hqActivity(activity)} />
    </div>
  );
}
