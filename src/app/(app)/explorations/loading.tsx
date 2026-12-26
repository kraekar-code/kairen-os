import { Card, PageHeader } from "@/components/control/ui";

/** The Explorations screen while its list loads: the same shell, an empty card. */
export default function ExplorationsLoading() {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Explorations" description="Every conversation with the Explorer, across your projects, latest activity first." />
      <Card>
        <div className="h-40" aria-busy="true" aria-label="Loading explorations" />
      </Card>
    </div>
  );
}
