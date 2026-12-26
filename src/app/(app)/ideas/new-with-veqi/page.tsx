import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { applyIdeaBriefProposalAction, createIdeaSessionAction, editIdeaBriefSectionAction, launchIdeaProjectAction, validateIdeaStackAction } from "@/app/(app)/actions";
import { ATTENTION_SERVER_ACTIONS } from "@/components/control/attention-actions";
import { IdeaSessionChat, IdeasInProgress } from "@/components/control/idea-session-chat";
import { ProjectBriefPanel } from "@/components/control/project-brief-panel";
import { LaunchedSessionStatus } from "@/components/control/project-launch-flow";
import { ButtonLink } from "@/components/control/ui";
import type { IdeaSession } from "@/lib/control-plane/domain/types";
import { launchProgress, repositoryName } from "@/lib/control-plane/idea-session-launch";
import { DEFAULT_IDEA_SESSION_TITLE, ideaSessionHref, ideaSessionPage, NEW_IDEA_WITH_VEQI_HREF, type IdeaSessionSummary } from "@/lib/control-plane/idea-sessions";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError } from "@/lib/control-plane/service";
import { currentUser, requestNow } from "../../data";

export const metadata: Metadata = { title: "New idea with Veqi — Kairen" };

/** The page's full height under the shell's header: the mobile one below lg, the TopBar from lg. */
const IDEA_PAGE_HEIGHT = "h-[calc(100dvh-3rem)] lg:h-[calc(100dvh-4rem)]";

/**
 * "New idea with Veqi": a conversation tied to no project, Veqi in the main
 * column, and beside it the live Brief Veqi fills, then "Ideas in progress". `?session=<id>` resumes one of the
 * owner's sessions; a missing one or another owner's is not found.
 */
export default async function NewIdeaWithVeqiPage({ searchParams }: PageProps<"/ideas/new-with-veqi">) {
  const { session: requested } = await searchParams;
  const user = await currentUser();
  let sessions: IdeaSessionSummary[];
  let session: IdeaSession | undefined;
  try {
    ({ sessions, session } = await ideaSessionPage(getControlPlane().store, user.id, typeof requested === "string" && requested ? requested : undefined));
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const rows = sessions.map((row) => ({ ...row, href: ideaSessionHref(row.id) }));
  const launch = launchProgress(session?.launch, requestNow());
  const launchedSlug = launch?.status === "launched" ? launch.state.project?.slug : undefined;
  // The recap proposes a repository under the GitHub owner of one of the owner's linked projects.
  const githubOwner = session ? (await getControlPlane().store.listProjects(user.id)).find((project) => project.repository)?.repository?.owner : undefined;
  return (
    <div className={`flex flex-col lg:flex-row ${IDEA_PAGE_HEIGHT}`}>
      <section aria-label="Conversation with Veqi" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-surface-border px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.3em] text-muted-foreground">New idea with Veqi</p>
            <h1 className="truncate text-lg font-bold tracking-tight text-foreground">{session?.title ?? DEFAULT_IDEA_SESSION_TITLE}</h1>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-3">
            {launchedSlug ? <LaunchedSessionStatus slug={launchedSlug} /> : null}
            {session ? (
              <ButtonLink href={NEW_IDEA_WITH_VEQI_HREF} size="sm">
                + New idea
              </ButtonLink>
            ) : null}
          </div>
        </header>
        {/* One chat per session, so following a link of the list opens that session's messages. */}
        <IdeaSessionChat
          key={session?.id ?? "new"}
          sessionId={session?.id}
          messages={session?.messages ?? []}
          createSession={createIdeaSessionAction}
          proposals={session?.brief?.proposals ?? []}
          applyProposal={session ? applyIdeaBriefProposalAction.bind(null, session.id) : undefined}
          attentionActions={ATTENTION_SERVER_ACTIONS}
          launch={
            session
              ? {
                  name: session.title,
                  brief: session.brief,
                  launch,
                  suggestedRepository: githubOwner ? `${githubOwner}/${repositoryName(session.title)}` : "",
                  start: launchIdeaProjectAction.bind(null, session.id),
                }
              : undefined
          }
        />
      </section>
      <aside className="flex max-h-72 shrink-0 flex-col overflow-y-auto border-t border-surface-border lg:max-h-none lg:w-96 lg:overflow-y-visible lg:border-t-0 lg:border-l">
        <div className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
          <ProjectBriefPanel
            brief={session?.brief}
            edit={session ? editIdeaBriefSectionAction.bind(null, session.id) : undefined}
            validateStack={session ? validateIdeaStackAction.bind(null, session.id) : undefined}
          />
        </div>
        <div className="border-t border-surface-border lg:max-h-56 lg:shrink-0 lg:overflow-y-auto">
          <IdeasInProgress sessions={rows} currentId={session?.id} now={requestNow()} />
        </div>
      </aside>
    </div>
  );
}
