import Link from "next/link";
import { MobileItemActions } from "@/components/control/attention-actions";
import { POCKET_ATTENTION_LABEL } from "@/lib/control-plane/attention";
import { ITEM_NO_LONGER_WAITING } from "@/lib/control-plane/attention-card";
import { loadMobileEntries } from "../entries";

export const maxDuration = 300;

/** One attention item, with the actions a thumb can take; an item that is gone says so. */
export default async function MobileItemPage({ params }: PageProps<"/m/[item]">) {
  const { item: segment } = await params;
  const key = decodeURIComponent(segment);
  const entries = await loadMobileEntries();
  const entry = entries.find(({ item }) => item.key === key);

  return (
    <>
      <header className="space-y-1">
        <Link href="/m" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground">
          ← Kairen
        </Link>
        {entry ? (
          <>
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {entry.projectName} · {POCKET_ATTENTION_LABEL[entry.item.category]}
            </p>
            <h1 className="text-xl font-semibold">{entry.item.title}</h1>
          </>
        ) : null}
      </header>
      {entry ? (
        <>
          <p className="text-sm leading-6 text-muted-foreground">{entry.item.explanation}</p>
          <MobileItemActions item={entry.item} slug={entry.slug} returnTo="/m" seen={entry.seen} />
        </>
      ) : (
        <div role="status" className="space-y-3 rounded-xl border border-surface-border bg-surface px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">Already resolved</p>
          <p className="text-xs text-muted-foreground">{ITEM_NO_LONGER_WAITING}</p>
          <Link href="/m" className="inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-foreground hover:bg-accent-emphasis">
            Back to the list
          </Link>
        </div>
      )}
    </>
  );
}
