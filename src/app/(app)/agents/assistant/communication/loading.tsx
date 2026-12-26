import { Card, CardHeader, PageHeader } from "@/components/control/ui";

const SECTIONS = ["Connected number", "Channels", "Preferred channel per notification priority", "Working hours & Do Not Disturb", "Proactive calls"];

/** The Communication settings while they load: the same header and one skeleton card per section. */
export default function CommunicationLoading() {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Assistant" title="Communication settings" description="Where and when Veqi reaches you outside Kairen." />
      {SECTIONS.map((title) => (
        <Card key={title}>
          <CardHeader title={title} />
          <div className="space-y-2 px-5 py-4" aria-busy="true" aria-label={`Loading ${title.toLowerCase()}`}>
            <div className="h-9 animate-pulse rounded-xl bg-surface-alt" />
            <div className="h-9 animate-pulse rounded-xl bg-surface-alt" />
          </div>
        </Card>
      ))}
    </div>
  );
}
