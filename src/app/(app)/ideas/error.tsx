"use client";

import { Card, CardHeader, PageHeader, buttonClass } from "@/components/control/ui";

/** The list could not be read: say so and offer a retry, rather than an empty list that would look like "no ideas". */
export default function IdeasError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Ideas" description="Explorations saved for later." />
      <Card>
        <CardHeader title="Saved ideas" />
        <div role="alert" className="px-5 py-10 text-center">
          <h2 className="text-sm font-semibold text-foreground">Couldn’t load ideas</h2>
          <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">Your ideas are safe; Kairen could not read them just now.</p>
          <button type="button" onClick={() => retry()} className={`${buttonClass("secondary", "sm")} mt-4`}>
            Try again
          </button>
        </div>
      </Card>
    </div>
  );
}
