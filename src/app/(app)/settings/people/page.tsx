import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { invitePersonAction, removePersonAction } from "@/app/(app)/actions";
import { InviteForm, PersonRow } from "@/components/control/people";
import { Card, CardHeader, EmptyState, PageHeader } from "@/components/control/ui";
import { isHost } from "@/lib/auth/membership";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "../../data";

export const metadata: Metadata = { title: "People — Kairen" };
export const dynamic = "force-dynamic";
/** Removing someone stops their missions on GitHub, one by one. */
export const maxDuration = 300;

/** Settings, People: who the hosts invited. Nobody else can tell the page exists. */
export default async function PeoplePage() {
  const user = await currentUser();
  if (!isHost(user.login)) notFound();
  const members = await getControlPlane().store.listMembers();
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Settings" title="People" description="Who can use this Kairen. Each has an account of their own: you never see their projects or keys here." />
      <Card labelledBy="people-invite">
        <CardHeader id="people-invite" title="Invite someone" description="With their GitHub username" />
        <InviteForm action={invitePersonAction} />
      </Card>
      <Card labelledBy="people-list">
        <CardHeader id="people-list" title="Invited" count={members.length} />
        {members.length === 0 ? (
          <EmptyState title="Nobody yet">Invite someone above: they can sign in right away.</EmptyState>
        ) : (
          <ul className="divide-y divide-surface-border border-t border-surface-border">
            {members.map((member) => (
              <PersonRow key={member.ownerId} member={member} remove={removePersonAction.bind(null, member.ownerId, Boolean(member.joinedAt))} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
