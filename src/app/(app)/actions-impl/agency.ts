import { refresh } from "next/cache";
import type { ActionState } from "@/components/control/action-state";
import { isKnownProvider, MAX_COMPATIBLE_MODELS, parseCompatibleUrl, parseModelNames, providerLabel, type KnownProvider } from "@/lib/ai-providers";
import { checkAiKey } from "@/lib/control-plane/ai-connection";
import { checkCompatibleModel } from "@/lib/control-plane/compatible-check";
import { MAX_PLANS, type PricingPlanInput, type SaasSettingsInput } from "@/lib/control-plane/domain/agency";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { parseAgencyRevision } from "@/lib/control-plane/service";
import { failure, ownerId, text } from "../action-helpers";
import { advanceLater } from "./shared";

/** Who pays for Claude, the agency's profile, Stripe, the SaaS launch and the Customers connection. */

/** The plan rows of a SaaS settings form, in order; `planName0`… up to `MAX_PLANS` rows. */
function planRows(form: FormData): PricingPlanInput[] {
  return Array.from({ length: MAX_PLANS }, (_, index) => ({
    name: text(form, `planName${index}`),
    monthlyPrice: text(form, `planMonthly${index}`),
    yearlyPrice: text(form, `planYearly${index}`),
    limits: text(form, `planLimits${index}`),
  }));
}

/** A SaaS settings form; its plans only when `withPlans` (a project's form: the agency holds none). */
function saasSettingsInput(form: FormData, withPlans: boolean): SaasSettingsInput {
  return {
    legalEntityId: text(form, "legalEntityId"),
    stripeConnectionId: text(form, "stripeConnectionId"),
    authProvider: text(form, "authProvider"),
    emailProvider: text(form, "emailProvider"),
    senderEmail: text(form, "senderEmail"),
    plans: withPlans ? planRows(form) : undefined,
    termsTemplate: text(form, "termsTemplate"),
    privacyTemplate: text(form, "privacyTemplate"),
  };
}

/** Who pays for the missions, from /settings/connection. The plan is refused until Kairen's runner can answer on it. */
export async function setAiModeAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  const mode = text(form, "mode");
  if (mode !== "api" && mode !== "plan") return { error: "Choose an API key or your Claude plan" };
  const { connections, plan, service } = getControlPlane();
  const connection = connections.of(owner);
  try {
    if (mode === "plan") {
      const readiness = await plan.readiness();
      if (readiness.status === "blocked") return { error: "Nothing changed: the runner is not ready. What it lacks is written under the steps below." };
    }
    await connection.setMode(mode);
    await service.seatConnectedAgents(owner);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: mode === "plan" ? "Your missions now run on your Claude plan" : "Your missions now run on your API keys" };
}

/** An API key, tested with its provider, then sealed. What was typed is never logged nor sent back. */
export async function saveAiKeyAction(provider: KnownProvider, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  if (!isKnownProvider(provider)) return { error: "Unknown provider" };
  const { connections, service } = getControlPlane();
  const connection = connections.of(owner);
  const key = String(form.get("key") ?? "");
  try {
    if (!connection.canStore) return { error: "Kairen cannot keep a key without AUTH_SECRET" };
    const refusal = await checkAiKey(provider, key);
    if (refusal) return { error: refusal };
    await connection.setKey(provider, key);
    await service.seatConnectedAgents(owner);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: `${providerLabel(provider)} accepted the key: it is stored encrypted` };
}

export async function removeAiKeyAction(provider: KnownProvider): Promise<ActionState> {
  const owner = await ownerId();
  if (!isKnownProvider(provider)) return { error: "Unknown provider" };
  try {
    await getControlPlane().connections.of(owner).removeKey(provider);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: `${providerLabel(provider)} key removed` };
}

/**
 * An OpenAI-compatible service: its address, its key and its models, each
 * tested first (`checkCompatibleModel`); nothing is saved when one fails. A
 * key left empty keeps the stored one, unless the address is another service's.
 */
export async function saveCompatibleAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  const { connections, service } = getControlPlane();
  const connection = connections.of(owner);
  // Kairen's server calls that address: nobody but the person who runs the server may name it.
  if (connections.separate) return { error: "Another service cannot be added on this installation" };
  const address = parseCompatibleUrl(text(form, "url"));
  if ("problem" in address) return { error: address.problem };
  const { url } = address;
  const models = parseModelNames(text(form, "models"));
  if (!models.length) return { error: "Name at least one model, as the service writes it" };
  if (models.length > MAX_COMPATIBLE_MODELS) return { error: `Name at most ${MAX_COMPATIBLE_MODELS} models` };
  const typed = text(form, "key").trim();
  if (typed && !/^[\x21-\x7e]{1,400}$/.test(typed)) return { error: "This does not look like an API key" };
  try {
    await connection.refresh(true);
    if (typed && !connection.canStore) return { error: "Kairen cannot keep a key without AUTH_SECRET" };
    const apiKey = typed || connection.compatibleKey(url);
    const endpoint = { url, models, ...(apiKey ? { apiKey } : {}) };
    const results = await Promise.all(models.map(async (model) => ({ model, problem: await checkCompatibleModel(endpoint, model) })));
    const failed = results.filter((result) => result.problem);
    if (failed.length) return { error: `Nothing saved. ${failed.map(({ model, problem }) => `${model}: ${problem}`).join(". ")}` };
    await connection.setCompatible(endpoint);
    await service.seatConnectedAgents(owner);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: `${models.length === 1 ? "1 model" : `${models.length} models`} tested and saved: choose ${models.length === 1 ? "it" : "them"} on the Agents page` };
}

export async function removeCompatibleAction(): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().connections.of(owner).removeCompatible();
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Service removed" };
}

/** Forgets who the account's owner is on GitHub: Kairen then opens none of their repositories. */
export async function disconnectGitHubAction(): Promise<ActionState> {
  const owner = await ownerId();
  const { store } = getControlPlane();
  try {
    await store.deleteGitHubIdentity(owner);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "GitHub disconnected" };
}

/** The agency's name and the defaults its projects inherit. */
export async function updateAgencyDefaultsAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.updateAgencyDefaults(owner, { name: text(form, "agencyName"), defaults: saasSettingsInput(form, false) }, parseAgencyRevision(form.get("revision")));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Agency defaults saved" };
}

/** Adds a legal entity (no `entityId`) or saves the one with that id. */
export async function saveLegalEntityAction(entityId: string | undefined, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.saveLegalEntity(
      owner,
      entityId,
      {
        name: text(form, "entityName"),
        legalForm: text(form, "entityLegalForm"),
        registrationNumber: text(form, "entityRegistrationNumber"),
        vatNumber: text(form, "entityVatNumber"),
        address: text(form, "entityAddress"),
        country: text(form, "entityCountry"),
        supportEmail: text(form, "entitySupportEmail"),
        privacyEmail: text(form, "entityPrivacyEmail"),
        hostingProvider: text(form, "entityHostingProvider"),
      },
      parseAgencyRevision(form.get("revision")),
    );
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: entityId ? "Legal entity saved" : "Legal entity added" };
}

export async function deleteLegalEntityAction(entityId: string, revision: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.deleteLegalEntity(owner, entityId, revision);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Legal entity deleted" };
}

/** Adds a Stripe account (no `connectionId`) or saves the one with that id. */
export async function saveStripeConnectionAction(connectionId: string | undefined, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.saveStripeConnection(
      owner,
      connectionId,
      {
        label: text(form, "stripeLabel"),
        accountId: text(form, "stripeAccountId"),
        currency: text(form, "stripeCurrency"),
        automaticTax: form.get("stripeAutomaticTax") === "on",
        trialDays: text(form, "stripeTrialDays"),
      },
      parseAgencyRevision(form.get("revision")),
    );
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: connectionId ? "Stripe account saved" : "Stripe account added" };
}

export async function deleteStripeConnectionAction(connectionId: string, revision: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.deleteStripeConnection(owner, connectionId, revision);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Stripe account deleted" };
}

/** The SaaS launch settings a project sets itself; every field left empty inherits the agency's. */
export async function updateProjectSaasSettingsAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.updateProjectSaasOverrides(owner, slug, saasSettingsInput(form, true), text(form, "saasFingerprint"));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "SaaS settings saved" };
}

/** "Get SaaS ready": freezes the project's SaaS settings and creates the launch's missions. */
export async function launchSaasAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  let message: string;
  try {
    const { project, created } = await getControlPlane().service.launchSaas(owner, slug);
    message = created.length ? `${created.length} missions created` : "Get SaaS ready already has its missions";
    advanceLater(project.id);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message };
}

/** Sets the project's customers connection (the application's URL and a name in KAIREN_CUSTOMERS_TOKENS), or clears it. */
export async function setCustomersConnectionAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const project = await getControlPlane().service.setCustomersConnection(owner, slug, { url: text(form, "customersUrl"), connection: text(form, "customersConnection") });
    refresh();
    const { customersUrl: url, customersConnection: connection } = project.settings;
    return { ok: true, message: url && connection ? `Customers read from ${url} through “${connection}”` : "Customers connection saved" };
  } catch (error) {
    return failure(error);
  }
}

/** `GET {url}/api/kairen/customers` with the project's connection: which application answers. */
export async function testCustomersConnectionAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const result = await getControlPlane().service.testCustomersConnection(owner, slug);
    if (!result.ok) return { error: result.message };
    return { ok: true, message: `“${result.app}” answers with ${result.customers} customer${result.customers === 1 ? "" : "s"}${result.commercial ? "" : " (not selling yet)"}.` };
  } catch (error) {
    return failure(error);
  }
}
