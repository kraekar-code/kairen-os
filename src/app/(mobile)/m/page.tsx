import { loadPushPublicKey } from "@/app/(app)/data";
import { hasPushSubscriptionAction, subscribePushAction } from "@/app/(app)/actions";
import { loadMobileEntries } from "./entries";
import { PocketHome } from "./pocket-home";

export const maxDuration = 300;

/** The owner's open attention items across every active project, oldest first. */
export default async function MobileHomePage({ searchParams }: PageProps<"/m">) {
  const entries = await loadMobileEntries();
  const { done } = await searchParams;
  const confirmation = typeof done === "string" && done.trim() ? done.slice(0, 300) : undefined;

  return <PocketHome entries={entries} confirmation={confirmation} notifications={{ publicKey: loadPushPublicKey(), subscribeAction: subscribePushAction, hasSubscriptionAction: hasPushSubscriptionAction }} />;
}
