import Link from "next/link";
import { setCustomersConnectionAction, testCustomersConnectionAction } from "@/app/(app)/actions";
import { CustomersConnectionSettings } from "@/components/control/customers";
import { ExtensionSlot, extensionIntegrationRows, opensIntegrations } from "@/extensions/slots";
import { archiveProjectAction, createDesignSystemMissionAction, provisionProjectAction, refreshDesignSystemAction, syncProjectAction, testGitHubAction, unarchiveProjectAction, updateProjectAction, updateProjectFaviconAction, updateProjectLogoAction, updateProjectSaasSettingsAction, launchSaasAction } from "@/app/(app)/actions";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { SaasLaunchPanel } from "@/components/control/saas-launch";
import { ProjectSaasSettings } from "@/components/control/agency";
import { DeleteProjectDialog } from "@/components/control/DeleteProjectDialog";
import { ActionButton } from "@/components/control/forms";
import { ProjectForm, ProjectImagesSettings, ProvisioningSettings } from "@/components/control/ProjectForm";
import { ArchivedProjectCard, connectionStatus, DangerZone, GitHubConnectionCard, githubIntegrationStatus, IntegrationsOverview, vercelIntegrationStatus } from "@/components/control/project-settings-sections";
import { SettingsPanel, SettingsShell } from "@/components/control/settings-sidebar";
import { Card, CardHeader, StatusToneBadge } from "@/components/control/ui";
import { createDesignSystemOffer, designSystemStatusLine } from "@/lib/control-plane/design-system";
import { isTerminal } from "@/lib/control-plane/domain/mission-machine";
import { SAAS_SETTING_KEYS, saasSettingsCompletion } from "@/lib/control-plane/domain/agency";
import { isFeatureBeta, SAAS_LAUNCH_FLAG } from "@/lib/feature-flags";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { projectSettingsFingerprint, saasOverridesFingerprint } from "@/lib/control-plane/service";
import { currentUser, loadWorkspace } from "../../../data";

/** Project knowledge (the brief and persistent context every agent reads) and the few rules Kairen follows. */
export default async function SettingsPage({ params, searchParams }: PageProps<"/projects/[slug]/settings">) {
  const { slug } = await params;
  const query = await searchParams;
  const user = await currentUser();
  // provisioningStatus reads the project's record only: no call to Vercel, configured or not.
  const [{ project, github, missions }, saas, provisioning, { customers }, extensionRows] = await Promise.all([
    loadWorkspace(user.id, slug),
    getControlPlane().service.projectSaasSettings(user.id, slug),
    getControlPlane().service.provisioningStatus(user.id, slug),
    getControlPlane().service.customersSettings(user.id, slug),
    extensionIntegrationRows({ userId: user.id, slug }),
  ]);
  const completion = saasSettingsCompletion(saas.resolved);

  const offer = createDesignSystemOffer(project, missions);
  const hasRepository = Boolean(project.repository);
  const customersConnected = Boolean(customers.baseUrl && customers.connection && !customers.unknownConnection);
  const customersStatus = connectionStatus(customersConnected);

  // Each category's cards sit in a SettingsPanel; the one ProjectForm spreads its sections over the categories.
  return (
    <SettingsShell saasLaunch={saas.launchEnabled} initialCategory={opensIntegrations(query) ? "integrations" : "general"}>
      <SettingsPanel category="integrations">
        <IntegrationsOverview
          items={[
            { id: "github", name: "GitHub", hint: "Repository access, pull requests and releases.", status: githubIntegrationStatus({ connected: github.connected, hasRepository }) },
            { id: "provisioning", name: "Vercel & Neon", hint: "Hosting, the Postgres database and the preview and production URLs.", status: vercelIntegrationStatus(provisioning, hasRepository) },
            ...extensionRows,
            { id: "customers", name: "Customers", hint: "The application's customers, read into the Customers tab.", status: customersStatus },
          ]}
        />
        <div id="github">
          <GitHubConnectionCard
            description={github.connected ? `Kairen works on ${project.repository!.owner}/${project.repository!.name}.` : github.reason}
            hasRepository={Boolean(project.repository)}
            connected={github.connected}
            {...(getControlPlane().service.hasDeveloperSetup(project) ? { setupHref: `/projects/${project.slug}/setup` } : {})}
            testAction={testGitHubAction.bind(null, project.slug)}
            syncAction={syncProjectAction.bind(null, project.slug)}
          />
        </div>
      </SettingsPanel>
      <ProjectForm
        action={updateProjectAction.bind(null, project.slug)}
        project={project}
        settingsFingerprint={projectSettingsFingerprint(project)}
        submitLabel="Save"
        designSystemStatus={designSystemStatusLine(project)}
        githubConnected={github.connected}
      />
      <SettingsPanel category="general">
        <Card id="design-system">
          <CardHeader
            title="Design system"
            description={designSystemStatusLine(project)}
            action={
              <div className="flex flex-wrap items-center gap-2">
                {offer?.kind === "button" ? <ActionButton action={createDesignSystemMissionAction.bind(null, project.slug)} label="Create design system" pendingLabel="Creating…" size="sm" /> : null}
                {offer?.kind === "open" ? (
                  <Link href={`/projects/${project.slug}/missions/${offer.number}`} className="text-sm font-medium hover:underline">
                    Mission #{offer.number} is creating it
                  </Link>
                ) : null}
                <ActionButton action={refreshDesignSystemAction.bind(null, project.slug)} label="Refresh" pendingLabel="Reading…" size="sm" disabled={!project.repository} />
              </div>
            }
          />
        </Card>
        <ProjectImagesSettings
          project={project}
          logoAction={updateProjectLogoAction.bind(null, project.slug)}
          faviconAction={updateProjectFaviconAction.bind(null, project.slug)}
          uploadsEnabled={attachmentsEnabled()}
        />
      </SettingsPanel>
      <SettingsPanel category="deployment">
        {project.status === "archived" ? <ArchivedProjectCard unarchiveAction={unarchiveProjectAction.bind(null, project.slug)} /> : null}
        <DangerZone
          projectName={project.name}
          archived={project.status === "archived"}
          archiveAction={archiveProjectAction.bind(null, project.slug)}
          deleteControl={
            <DeleteProjectDialog slug={project.slug} projectName={project.name} hasActiveMissions={missions.some((mission) => !isTerminal(mission.status))} triggerSize="sm" />
          }
        />
      </SettingsPanel>
      <SettingsPanel category="integrations">
        <ProvisioningSettings status={provisioning} hasRepository={hasRepository} provisionAction={provisionProjectAction.bind(null, project.slug)} />
        <ExtensionSlot name="settings-integrations" userId={user.id} slug={slug} searchParams={query} />
        <Card id="customers">
          <CardHeader
            title="Customers"
            description={
              customersConnected
                ? `The Customers tab reads ${customers.baseUrl}/api/kairen/customers with “${customers.connection}”.`
                : "Where Kairen reads this application's customers: its URL, and a connection of KAIREN_CUSTOMERS_TOKENS holding the token its customers route takes."
            }
            action={<StatusToneBadge tone={customersStatus.tone}>{customersStatus.label}</StatusToneBadge>}
          />
          <CustomersConnectionSettings view={customers} saveAction={setCustomersConnectionAction.bind(null, project.slug)} testAction={testCustomersConnectionAction.bind(null, project.slug)} />
        </Card>
      </SettingsPanel>
      <SettingsPanel category="saas">
        {saas.launchEnabled ? (
          <Card id="saas">
            <CardHeader
              title="SaaS launch"
              beta={isFeatureBeta(SAAS_LAUNCH_FLAG)}
              description={
                <>
                  {completion.set} of {completion.total} settings filled in. Each one comes from your{" "}
                  <Link href="/agency" className="font-medium text-accent-strong hover:underline">
                    agency defaults
                  </Link>{" "}
                  unless this project sets its own.
                </>
              }
            />
            <ProjectSaasSettings
              profile={saas.profile}
              overrides={saas.project.saasOverrides ?? {}}
              resolved={saas.resolved}
              fingerprint={saasOverridesFingerprint(saas.project)}
              action={updateProjectSaasSettingsAction.bind(null, project.slug)}
              keys={SAAS_SETTING_KEYS}
            />
            <SaasLaunchPanel slug={project.slug} view={saas} launchAction={launchSaasAction.bind(null, project.slug)} />
          </Card>
        ) : null}
      </SettingsPanel>
    </SettingsShell>
  );
}
