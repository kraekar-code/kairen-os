import { createHash } from "node:crypto";
import { errorMessage } from "@/lib/error-message";
import { saasLaunchEnabled } from "@/lib/feature-flags";
import { AGENCY_NAME_CHARS, AgencyInputError, type AgencyProfile, emptyAgencyProfile, type LegalEntityInput, MAX_ENTITIES, MAX_STRIPE_CONNECTIONS, normalizeLegalEntity, normalizeSaasSettings, normalizeStripeConnection, resolveSaasSettings, type SaasSettingsInput, type StripeConnectionInput, upsertById, withoutEntity, withoutStripeConnection, workspaceIdOf } from "../domain/agency";
import { type ReleaseReadiness, releaseReadiness } from "../domain/release";
import { newSaasLaunch, releaseSaasLaunchClaim, SAAS_LAUNCH_STEPS, type SaasLaunch, saasLaunchBlockers, saasLaunchClaimable, saasLaunchComplete, saasLaunchConfig, saasLaunchDrift, saasLaunchRequest, type SaasLaunchStepKey } from "../domain/saas-launch";
import type { Mission, Project, Release } from "../domain/types";
import { RevisionConflictError } from "../store/store";
import { ServiceBase } from "./base";
import { NotFoundError, stableJson, ValidationError } from "./shared";
import type { SaasSettingsView } from "./views";

/** The project's own SaaS launch settings as a SaaS settings form loads them: what `updateProjectSaasOverrides` checks a save against. */
export function saasOverridesFingerprint(project: Pick<Project, "saasOverrides">): string {
  return createHash("sha256").update(stableJson(project.saasOverrides ?? {})).digest("hex").slice(0, 16);
}

/** The agency's profile, its legal entities, Stripe and the SaaS launch. */
export abstract class AgencyService extends ServiceBase {
  /** The owner's workspace's agency profile; an empty one at revision 0 before the first save. */
  async agencyProfile(ownerId: string): Promise<AgencyProfile> {
    const workspaceId = workspaceIdOf(ownerId);
    return (await this.store.getAgencyProfile(workspaceId)) ?? emptyAgencyProfile(workspaceId, this.now());
  }

  /**
   * One change to the profile, applied to the stored one only when it is
   * still at the revision the form was loaded at: anything else is someone
   * else's newer save, refused rather than overwritten.
   */
  private async changeAgencyProfile(ownerId: string, expectedRevision: number, change: (profile: AgencyProfile) => AgencyProfile): Promise<AgencyProfile> {
    const current = await this.agencyProfile(ownerId);
    if (current.revision !== expectedRevision) throw new RevisionConflictError("agency", current.workspaceId);
    let next: AgencyProfile;
    try {
      next = change(current);
    } catch (error) {
      if (error instanceof AgencyInputError) throw new ValidationError(error.message, error.field);
      throw error;
    }
    return this.store.saveAgencyProfile({ ...next, workspaceId: current.workspaceId, revision: current.revision, updatedAt: this.now() });
  }

  /** The agency's name and the defaults every project inherits; pricing plans are left out. */
  async updateAgencyDefaults(ownerId: string, input: { name: string; defaults: SaasSettingsInput }, expectedRevision: number): Promise<AgencyProfile> {
    return this.changeAgencyProfile(ownerId, expectedRevision, (profile) => {
      const name = input.name.trim();
      if (name.length > AGENCY_NAME_CHARS) throw new AgencyInputError(`The agency name must be at most ${AGENCY_NAME_CHARS} characters`, "agencyName");
      // Pricing plans are each app's own: an agency keeps none.
      return { ...profile, name, defaults: normalizeSaasSettings({ ...input.defaults, plans: undefined }, profile) };
    });
  }

  /** Adds a legal entity (no `entityId`) or replaces the one with that id. */
  async saveLegalEntity(ownerId: string, entityId: string | undefined, input: LegalEntityInput, expectedRevision: number): Promise<AgencyProfile> {
    return this.changeAgencyProfile(ownerId, expectedRevision, (profile) => {
      if (entityId && !profile.entities.some((entity) => entity.id === entityId)) throw new NotFoundError("This legal entity was deleted");
      if (!entityId && profile.entities.length >= MAX_ENTITIES) throw new AgencyInputError(`An agency keeps at most ${MAX_ENTITIES} legal entities`, "entityName");
      return { ...profile, entities: upsertById(profile.entities, normalizeLegalEntity(entityId ?? this.newId(), input)) };
    });
  }

  /** Deletes a legal entity; the agency default that named it is cleared, and projects that chose it are asked to choose again. */
  async deleteLegalEntity(ownerId: string, entityId: string, expectedRevision: number): Promise<AgencyProfile> {
    return this.changeAgencyProfile(ownerId, expectedRevision, (profile) => withoutEntity(profile, entityId));
  }

  /** Adds a Stripe account (no `connectionId`) or replaces the one with that id. */
  async saveStripeConnection(ownerId: string, connectionId: string | undefined, input: StripeConnectionInput, expectedRevision: number): Promise<AgencyProfile> {
    return this.changeAgencyProfile(ownerId, expectedRevision, (profile) => {
      if (connectionId && !profile.stripeConnections.some((connection) => connection.id === connectionId)) throw new NotFoundError("This Stripe account was deleted");
      if (!connectionId && profile.stripeConnections.length >= MAX_STRIPE_CONNECTIONS) throw new AgencyInputError(`An agency keeps at most ${MAX_STRIPE_CONNECTIONS} Stripe accounts`, "stripeLabel");
      return { ...profile, stripeConnections: upsertById(profile.stripeConnections, normalizeStripeConnection(connectionId ?? this.newId(), input)) };
    });
  }

  async deleteStripeConnection(ownerId: string, connectionId: string, expectedRevision: number): Promise<AgencyProfile> {
    return this.changeAgencyProfile(ownerId, expectedRevision, (profile) => withoutStripeConnection(profile, connectionId));
  }

  /**
   * The SaaS launch settings of a project: each one resolved from its own
   * value or its agency's, what still blocks "Get SaaS ready", and once it
   * started, its missions and the settings changed since it froze them.
   */
  async projectSaasSettings(ownerId: string, slug: string): Promise<SaasSettingsView> {
    const [project, profile] = await Promise.all([this.project(ownerId, slug), this.agencyProfile(ownerId)]);
    const resolved = resolveSaasSettings(profile, project.saasOverrides);
    const view: SaasSettingsView = { project, profile, resolved, blockers: saasLaunchBlockers(resolved), launchEnabled: saasLaunchEnabled() };
    const launch = project.saasLaunch;
    if (launch) {
      const missions = new Map((await this.store.listMissions(project.id)).map((mission) => [mission.id, mission]));
      view.launch = {
        launch,
        drift: saasLaunchDrift(launch, resolved, profile),
        steps: SAAS_LAUNCH_STEPS.map((definition) => {
          const ref = launch.steps.find((step) => step.key === definition.key)?.mission;
          const mission = ref ? missions.get(ref.id) : undefined;
          return { key: definition.key, title: definition.title, ...(ref ? { number: ref.number } : {}), ...(mission ? { status: mission.status } : {}) };
        }),
      };
    }
    return view;
  }

  /**
   * "Get SaaS ready": freezes the project's SaaS settings and creates one
   * mission per launch step, each depending on the steps it builds on. A
   * second click returns the launch already made; a click while another is
   * creating the missions is refused; a click after a creation stopped
   * half-way creates the missing ones with the settings frozen the first time.
   */
  async launchSaas(ownerId: string, slug: string): Promise<{ project: Project; created: Mission[] }> {
    if (!saasLaunchEnabled()) throw new ValidationError("Get SaaS ready is not enabled", "saasLaunch");
    let project = await this.project(ownerId, slug);
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "saasLaunch");
    if (!project.repository) throw new ValidationError("Connect a repository first: the missions build the SaaS in it", "saasLaunch");

    const claimId = this.newId();
    for (let attempt = 0; ; attempt += 1) {
      const now = this.now();
      let launch: SaasLaunch;
      if (project.saasLaunch) {
        if (saasLaunchComplete(project.saasLaunch)) return { project, created: [] };
        if (!saasLaunchClaimable(project.saasLaunch, now)) throw new ValidationError("Get SaaS ready is already creating its missions: reload the page in a moment", "saasLaunch");
        launch = { ...project.saasLaunch, claim: { id: claimId, at: now } };
      } else {
        const profile = await this.agencyProfile(ownerId);
        const resolved = resolveSaasSettings(profile, project.saasOverrides);
        const blockers = saasLaunchBlockers(resolved);
        const config = saasLaunchConfig(resolved, profile);
        if (blockers.length > 0 || !config) throw new ValidationError(`Before launching: ${blockers.map((blocker) => blocker.message.charAt(0).toLowerCase() + blocker.message.slice(1)).join("; ")}`, "saasLaunch");
        launch = newSaasLaunch(config, profile.revision, claimId, now);
      }
      try {
        project = await this.store.updateProject({ ...project, saasLaunch: launch, updatedAt: now });
        break;
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 3) throw error;
        project = (await this.store.getProject(project.id)) ?? project;
      }
    }

    const launch = project.saasLaunch!;
    const refs = new Map<SaasLaunchStepKey, { id: string; number: number }>(launch.steps.flatMap((step) => (step.mission ? [[step.key, step.mission] as const] : [])));
    const created: Mission[] = [];
    try {
      for (const definition of SAAS_LAUNCH_STEPS) {
        if (refs.has(definition.key)) continue;
        const dependsOn = definition.dependsOn.map((key) => refs.get(key)?.id).filter((id): id is string => Boolean(id));
        const result = await this.orchestrator.submitRequest(project, saasLaunchRequest(definition.key, launch.config, project.name), ownerId, [], { title: definition.title, type: definition.type, dependsOn });
        if (result.kind !== "mission") throw new Error(`“${definition.title}” did not become a mission`);
        const ref = { id: result.mission.id, number: result.mission.number };
        refs.set(definition.key, ref);
        created.push(result.mission);
        project = await this.changeSaasLaunch(project.id, (current) => ({ ...current, steps: current.steps.map((step) => (step.key === definition.key ? { ...step, mission: ref } : step)) }));
      }
      project = await this.changeSaasLaunch(project.id, releaseSaasLaunchClaim);
    } catch (error) {
      // Released, so the next click creates the missing missions at once.
      await this.changeSaasLaunch(project.id, releaseSaasLaunchClaim).catch(() => undefined);
      const done = created.length ? ` Created ${created.map((mission) => `#${mission.number}`).join(", ")}; click again to create the rest.` : "";
      const message = error instanceof Error && error.name === "CommandError" ? error.message : errorMessage(error);
      throw new ValidationError(`The next SaaS mission could not be created: ${message}.${done}`, "saasLaunch");
    }
    if (created.length > 0) {
      await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "human", message: `Get SaaS ready: ${created.length} missions created (${created.map((mission) => `#${mission.number}`).join(", ")})`, tone: "info", at: this.now() });
    }
    return { project, created };
  }

  /** One change to the project's launch, on its latest revision. */
  private async changeSaasLaunch(projectId: string, change: (launch: SaasLaunch) => SaasLaunch): Promise<Project> {
    for (let attempt = 0; ; attempt += 1) {
      const current = await this.store.getProject(projectId);
      if (!current?.saasLaunch) throw new NotFoundError("Project not found");
      try {
        return await this.store.updateProject({ ...current, saasLaunch: change(current.saasLaunch), updatedAt: this.now() });
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 5) throw error;
      }
    }
  }

  /**
   * The settings the project sets itself; every one left empty inherits the
   * agency's again. `expectedFingerprint` is `saasOverridesFingerprint` of the
   * project as the form was loaded: the save goes through on a newer revision
   * as long as the project's own values still read the same (only Kairen's
   * bookkeeping moved it), and is refused when they were changed meanwhile.
   */
  async updateProjectSaasOverrides(ownerId: string, slug: string, input: SaasSettingsInput, expectedFingerprint: string): Promise<Project> {
    const [loaded, profile] = await Promise.all([this.project(ownerId, slug), this.agencyProfile(ownerId)]);
    let overrides: Project["saasOverrides"];
    try {
      overrides = normalizeSaasSettings(input, profile);
    } catch (error) {
      if (error instanceof AgencyInputError) throw new ValidationError(error.message, error.field);
      throw error;
    }
    let base = loaded;
    for (let attempt = 0; ; attempt += 1) {
      if (saasOverridesFingerprint(base) !== expectedFingerprint) throw new RevisionConflictError("project", base.id);
      const next: Project = { ...base, updatedAt: this.now() };
      if (overrides && Object.keys(overrides).length > 0) next.saasOverrides = overrides;
      else delete next.saasOverrides;
      try {
        return await this.store.updateProject(next);
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 3) throw error;
        const latest = await this.store.getProject(base.id);
        if (!latest) throw new NotFoundError("Project not found");
        base = latest;
      }
    }
  }

  releaseReadiness(release: Release, missions: Mission[]): ReleaseReadiness {
    return releaseReadiness(release, missions);
  }
}
