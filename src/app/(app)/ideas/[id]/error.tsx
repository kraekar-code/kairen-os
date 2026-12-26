"use client";

import Link from "next/link";
import { Card, buttonClass } from "@/components/control/ui";

/** The idea could not be read: say so, with a retry and a way back, rather than an empty page. */
export default function IdeaError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <nav aria-label="Breadcrumb">
        <Link href="/ideas" className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline">
          ← Ideas
        </Link>
      </nav>
      <Card>
        <div role="alert" className="px-5 py-10 text-center">
          <h2 className="text-sm font-semibold text-foreground">Couldn’t load this idea</h2>
          <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">It is safe; Kairen could not read it just now.</p>
          <div className="mt-4 flex justify-center gap-2">
            <button type="button" onClick={() => retry()} className={buttonClass("secondary", "sm")}>
              Try again
            </button>
            <Link href="/ideas" className={buttonClass("ghost", "sm")}>
              Back to ideas
            </Link>
          </div>
        </div>
      </Card>
    </div>
  );
}
