import { checkDeveloperAction, installDeveloperAction } from "@/app/(app)/actions";
import { DeveloperSetupGuide } from "@/components/control/developer-setup";
import { AutoRefresh } from "@/components/control/navigation";
import { ButtonLink, EmptyState, ExternalLink, PageHeader } from "@/components/control/ui";
import { newVariableUrl } from "@/lib/control-plane/github/developer-setup";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "../../../data";

/** What the Developer needs in the project's own repository, read from GitHub at each visit. */
export default async function DeveloperSetupPage({ params }: PageProps<"/projects/[slug]/setup">) {
  const { slug } = await params;
  const user = await currentUser();
  const { project, inspection, problem, installUrl } = await getControlPlane().service.developerSetup(user.id, slug);
  const repository = project.repository ? `${project.repository.owner}/${project.repository.name}` : undefined;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Set up the Developer" description={repository ? `Claude Code writes the code in ${repository}, on GitHub's machines and on your own Anthropic key.` : "Claude Code writes the code in the project's repository."} />
      {inspection && project.repository ? (
        <DeveloperSetupGuide inspection={inspection} slug={slug} variablesUrl={newVariableUrl(project.repository)} installAction={installDeveloperAction.bind(null, slug)} checkAction={checkDeveloperAction.bind(null, slug)} />
      ) : (
        <EmptyState title="Nothing to set up yet">
          <p>{problem}</p>
          <p className="mt-3 flex flex-wrap items-center justify-center gap-3">
            {installUrl ? <ExternalLink href={installUrl}>Install the Kairen GitHub App</ExternalLink> : null}
            <ButtonLink href={`/projects/${slug}/settings`} size="sm">
              Project settings
            </ButtonLink>
          </p>
        </EmptyState>
      )}
      {/* A check takes about a minute; the page follows it. */}
      <AutoRefresh intervalMs={inspection?.check.status === "running" ? 5_000 : undefined} maxIntervalMs={10_000} />
    </div>
  );
}
