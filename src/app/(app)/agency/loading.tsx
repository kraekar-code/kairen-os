import { AGENCY_SECTIONS } from "@/components/control/agency-overview";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";

/** The Agency page while its sections load: the same header and one empty card per section, in order. */
export default function AgencyLoading() {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Agency" title="Agency" />
      {AGENCY_SECTIONS.map((section) => (
        <Card key={section.id}>
          <CardHeader title={section.title} />
          <div className="h-32 animate-pulse bg-surface-alt" aria-busy="true" aria-label={`Loading ${section.title.toLowerCase()}`} />
        </Card>
      ))}
    </div>
  );
}
