"use client";

import { buttonClass } from "@/components/control/ui";

/** The sessions could not be read: say so and offer a retry, rather than an empty list that would look like "no ideas". */
export default function NewIdeaWithVeqiError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div role="alert" className="px-5 py-16 text-center">
      <h1 className="text-sm font-semibold text-foreground">Couldn’t load your ideas</h1>
      <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">Your conversations with Veqi are safe; Kairen could not read them just now.</p>
      <button type="button" onClick={() => retry()} className={`${buttonClass("secondary", "sm")} mt-4`}>
        Try again
      </button>
    </div>
  );
}
