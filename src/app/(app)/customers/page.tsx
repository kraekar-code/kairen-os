import type { Metadata } from "next";
import { CustomersOverviewView } from "@/components/control/customers";
import { PageHeader } from "@/components/control/ui";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "../data";

export const metadata: Metadata = { title: "Customers — Kairen" };

/**
 * Every application's customers, read from each project's customers route at
 * page load (docs/control-center/customers.md): one card per active project,
 * connected or not, then every customer in one list.
 */
export default async function CustomersPage() {
  const user = await currentUser();
  const overview = await getControlPlane().service.customersOverview(user.id);
  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Customers" description="Who uses each application, what they pay and what needs following up, read live from the applications themselves." />
      <CustomersOverviewView overview={overview} generatedAt={new Date().toISOString()} />
    </div>
  );
}
