"use client";

import { Card, CardHeader, PageHeader, buttonClass } from "@/components/control/ui";

/** The missions or projects could not be read: say so and offer a retry, rather than a blank dashboard that would look like "nothing running". */
export default function DashboardError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Welcome to" title="Kairen" description="Your AI engineering factory. Multiple agents. Real progress." />
      <Card className="theme-ink">
        <CardHeader title="AI Factory" />
        <div className="p-4">
          <p role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-danger-soft px-5 py-3 text-sm text-danger-strong">
            <span>
              <span className="font-semibold">Couldn’t load your missions and projects.</span> Nothing was lost; Kairen could not read them just now.
            </span>
            <button type="button" onClick={() => retry()} className={buttonClass("secondary", "sm")}>
              Try again
            </button>
          </p>
        </div>
      </Card>
    </div>
  );
}
