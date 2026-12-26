import { IdeaListSkeleton } from "@/components/control/control-center";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";

/** The Ideas screen while its list loads: the same shell, rows shaped like the final ones. */
export default function IdeasLoading() {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Ideas" description="Explorations saved for later." />
      <Card>
        <CardHeader title="Saved ideas" description="Newest first. Each one keeps the exploration it came from." />
        <IdeaListSkeleton />
      </Card>
    </div>
  );
}
