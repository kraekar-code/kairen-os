import type { Metadata } from "next";
import { headers } from "next/headers";
import { disconnectAppAction } from "@/app/(app)/actions";
import { AppRow, ConnectorAddress } from "@/components/control/connected-apps";
import { Card, CardHeader, EmptyState, PageHeader } from "@/components/control/ui";
import { MCP_PATH } from "@/lib/connector/oauth";
import { requestOrigin } from "@/lib/connector/origin";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "../../data";

export const metadata: Metadata = { title: "Connected apps — Kairen" };
export const dynamic = "force-dynamic";

/** Settings, Connected apps: Kairen from Claude, and which apps act in the person's account. */
export default async function ConnectedAppsPage() {
  const user = await currentUser();
  const connections = await getControlPlane().store.listAppConnections(user.id);
  const address = `${requestOrigin(await headers())}${MCP_PATH}`;
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Settings" title="Connected apps" description="Use Kairen from Claude: create missions, start explorations and follow them without leaving your conversation." />
      <Card labelledBy="apps-claude">
        <CardHeader id="apps-claude" title="Connect Claude" description="The conversation runs on your Claude plan; what it starts in Kairen runs on Kairen's AI connection" />
        <ol className="list-decimal space-y-3 border-t border-surface-border py-4 pl-9 pr-5 text-sm text-foreground">
          <li>In Claude, open Settings, then Connectors, and add a custom connector.</li>
          <li>
            Paste this address:
            <ConnectorAddress address={address} />
          </li>
          <li>Press Connect, then Allow on the Kairen page that opens.</li>
          <li>Ask Claude, for example: “List my Kairen projects”.</li>
        </ol>
      </Card>
      <Card labelledBy="apps-list">
        <CardHeader id="apps-list" title="Connected" count={connections.length} description="They read your projects, create missions and explorations, and pass on your answers. They never merge, release or delete" />
        {connections.length === 0 ? (
          <EmptyState title="No app yet">Follow the steps above: Claude shows up here once you allow it.</EmptyState>
        ) : (
          <ul className="divide-y divide-surface-border border-t border-surface-border">
            {connections.map(({ id, app, createdAt, lastUsedAt }) => (
              <AppRow key={id} app={app} createdAt={createdAt} lastUsedAt={lastUsedAt} disconnect={disconnectAppAction.bind(null, id)} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
