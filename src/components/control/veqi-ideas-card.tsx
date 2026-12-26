import Link from "next/link";
import { NEW_IDEA_WITH_VEQI_HREF, type LaunchedSessionRow } from "@/lib/control-plane/idea-sessions";
import { RoleAvatar } from "./role-avatar";
import { ButtonLink, Card, CardHeader, relativeTime } from "./ui";

/**
 * The dashboard's way in (M7): "New idea with Veqi", above the projects. A
 * project starts as a conversation with Veqi, and each launched one stays its
 * thread during the build: its row shows Veqi's latest message there.
 */
export function VeqiIdeasCard({ sessions, now }: { sessions: readonly LaunchedSessionRow[]; now: number }) {
  return (
    <Card id="new-idea-with-veqi">
      <CardHeader
        title="New idea with Veqi"
        description="Start a project by talking it through with Veqi: idea, mockups, brief, then launch. Veqi keeps you posted here during the build."
        action={
          <ButtonLink href={NEW_IDEA_WITH_VEQI_HREF} variant="primary" size="sm">
            Start a new idea
          </ButtonLink>
        }
      />
      {sessions.length === 0 ? null : (
        <ul aria-label="Launched with Veqi" className="flex flex-col gap-1 p-2">
          {sessions.map((session) => (
            <li key={session.id} data-launched-session={session.id}>
              <Link href={session.href} className="flex items-start gap-3 rounded-xl px-3 py-2.5 hover:bg-surface-alt pointer-coarse:min-h-11">
                <RoleAvatar role="assistant" size={28} className="h-7 w-7 shrink-0 rounded-full" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium text-foreground">{session.title}</span>
                    {session.latestVeqi ? <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(session.latestVeqi.createdAt, now)}</span> : null}
                  </span>
                  <span className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{session.latestVeqi?.text ?? "No message from Veqi yet."}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
