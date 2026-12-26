import { RoleAvatar } from "@/components/control/role-avatar";

/** The conversation page while the session loads: the same header, Veqi waiting in the main column. */
export default function NewIdeaWithVeqiLoading() {
  return (
    <div className="flex h-[calc(100dvh-3rem)] flex-col lg:h-[calc(100dvh-4rem)]">
      <header className="shrink-0 border-b border-surface-border px-4 py-3 sm:px-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.3em] text-muted-foreground">New idea with Veqi</p>
        <div className="mt-1 h-6 w-48 animate-pulse rounded bg-surface-alt" />
      </header>
      <div role="status" aria-label="Loading the conversation" className="flex flex-1 items-center justify-center">
        <RoleAvatar role="assistant" size={48} className="h-12 w-12 rounded-full" />
      </div>
    </div>
  );
}
