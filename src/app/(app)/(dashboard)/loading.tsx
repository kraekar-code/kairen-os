import { FactoryRowsSkeleton } from "@/components/control/dashboard";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";

/** The dashboard while its data loads: the same shell, the AI Factory's rows shaped like the final ones. */
export default function DashboardLoading() {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Welcome to" title="Kairen" description="Your AI engineering factory. Multiple agents. Real progress." />
      <Card className="theme-ink">
        <CardHeader title="AI Factory" description="Loading the missions in motion…" />
        <FactoryRowsSkeleton />
      </Card>
    </div>
  );
}
