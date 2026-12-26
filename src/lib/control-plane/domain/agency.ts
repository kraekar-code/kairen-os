import type { ISODateTime } from "./types";

/**
 * The agency profile: what a Kairen account sells its apps with — its legal
 * entities, its Stripe accounts and the defaults every one of its projects
 * starts a SaaS launch from. A project inherits each default and may set its
 * own value instead (`ProjectSaasOverrides`); `resolveSaasSettings` says which
 * value applies and where it comes from. Pricing plans are the exception:
 * each app has its own offer, so the agency holds none.
 *
 * The profile belongs to a workspace, not to a person: today each account is
 * its own workspace (`workspaceIdOf`), and a team mode will later let several
 * accounts share one without moving the profile.
 *
 * No secret is ever kept here: a Stripe account is named by its public id,
 * and its keys reach each app through the host's Stripe integration.
 */

/** The workspace an account works in. One per account until workspaces can be shared. */
export function workspaceIdOf(ownerId: string): string {
  return ownerId;
}

export const AUTH_PROVIDERS = ["authjs", "neon_auth", "clerk", "supabase"] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];
export const AUTH_PROVIDER_LABEL: Record<AuthProvider, string> = { authjs: "Auth.js", neon_auth: "Neon Auth", clerk: "Clerk", supabase: "Supabase Auth" };

export const EMAIL_PROVIDERS = ["resend", "postmark", "sendgrid"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];
export const EMAIL_PROVIDER_LABEL: Record<EmailProvider, string> = { resend: "Resend", postmark: "Postmark", sendgrid: "SendGrid" };

export interface LegalEntity {
  id: string;
  /** The registered company name (raison sociale). */
  name: string;
  /** SAS, SARL, LLC… */
  legalForm?: string;
  /** SIREN, company number… */
  registrationNumber?: string;
  vatNumber?: string;
  /** Registered address, one or several lines. */
  address?: string;
  /** ISO 3166-1 alpha-2, upper case. */
  country?: string;
  supportEmail?: string;
  /** Who users write to about their personal data. */
  privacyEmail?: string;
  /** Who hosts the apps, as the legal notice names it. */
  hostingProvider?: string;
}

export interface StripeConnection {
  id: string;
  /** How the owner tells their accounts apart: "Agency", "Client X". */
  label: string;
  /** The account's public id (`acct_…`); absent until the owner fills it in. */
  accountId?: string;
  /** ISO 4217, lower case, as Stripe writes it. */
  currency: string;
  /** Stripe Tax computes and collects the tax on each sale. */
  automaticTax: boolean;
  /** Free trial on new subscriptions; absent: none. */
  trialDays?: number;
}

export interface PricingPlan {
  name: string;
  /** In the currency's major unit (19.9 is 19.90 €); 0 is a free plan. */
  monthlyPrice: number;
  /** Absent: no yearly price. */
  yearlyPrice?: number;
  /** What the plan includes or caps, in one line. */
  limits?: string;
}

/** Every setting a project inherits from its agency, each optional: absent is "not set". */
export interface SaasSettings {
  legalEntityId?: string;
  stripeConnectionId?: string;
  authProvider?: AuthProvider;
  emailProvider?: EmailProvider;
  /** The address the app's emails come from. */
  senderEmail?: string;
  /** The app's own offer: set on the project only, never an agency default. */
  plans?: PricingPlan[];
  /** Markdown the terms of service start from. */
  termsTemplate?: string;
  /** Markdown the privacy policy starts from. */
  privacyTemplate?: string;
}

export type SaasSettingKey = keyof SaasSettings;

/** In the order the screens show them. */
export const SAAS_SETTING_KEYS = ["legalEntityId", "stripeConnectionId", "authProvider", "emailProvider", "senderEmail", "plans", "termsTemplate", "privacyTemplate"] as const satisfies readonly SaasSettingKey[];

export const SAAS_SETTING_LABEL: Record<SaasSettingKey, string> = {
  legalEntityId: "Legal entity",
  stripeConnectionId: "Stripe account",
  authProvider: "Sign-in provider",
  emailProvider: "Email provider",
  senderEmail: "Sender address",
  plans: "Pricing plans",
  termsTemplate: "Terms of service template",
  privacyTemplate: "Privacy policy template",
};

/** A project's own values: each one present replaces the agency's. */
export type ProjectSaasOverrides = SaasSettings;

export interface AgencyProfile {
  workspaceId: string;
  /** The agency's name as the owner calls it. */
  name: string;
  entities: LegalEntity[];
  stripeConnections: StripeConnection[];
  /** Never holds `plans`. */
  defaults: SaasSettings;
  updatedAt: ISODateTime;
  /** Optimistic concurrency: incremented by every save; 0 until the first one. */
  revision: number;
}

/** The profile a workspace starts with: empty, never saved. */
export function emptyAgencyProfile(workspaceId: string, now: ISODateTime): AgencyProfile {
  return { workspaceId, name: "", entities: [], stripeConnections: [], defaults: {}, updatedAt: now, revision: 0 };
}

export const AGENCY_NAME_CHARS = 120;
export const ENTITY_FIELD_CHARS = 200;
export const ENTITY_ADDRESS_CHARS = 500;
export const MAX_ENTITIES = 20;
export const MAX_STRIPE_CONNECTIONS = 20;
export const MAX_PLANS = 6;
export const PLAN_NAME_CHARS = 40;
export const PLAN_LIMITS_CHARS = 200;
export const MAX_PLAN_PRICE = 1_000_000;
export const MAX_TRIAL_DAYS = 730;
export const TEMPLATE_CHARS = 40_000;

/** A value the owner typed that cannot be kept; `field` names the form field to point at. */
export class AgencyInputError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = "AgencyInputError";
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function optionalText(value: string | undefined, max: number, field: string, label: string): string | undefined {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length > max) throw new AgencyInputError(`${label} must be at most ${max} characters`, field);
  return trimmed || undefined;
}

function optionalEmail(value: string | undefined, field: string, label: string): string | undefined {
  const email = optionalText(value, 254, field, label);
  if (email && !EMAIL.test(email)) throw new AgencyInputError(`${label} is not an email address`, field);
  return email;
}

/** Drops the keys whose value is undefined, so a stored object holds only what was set. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

export interface LegalEntityInput {
  name?: string;
  legalForm?: string;
  registrationNumber?: string;
  vatNumber?: string;
  address?: string;
  country?: string;
  supportEmail?: string;
  privacyEmail?: string;
  hostingProvider?: string;
}

/** The entity as Kairen keeps it, trimmed; throws `AgencyInputError` on a value it cannot keep. */
export function normalizeLegalEntity(id: string, input: LegalEntityInput): LegalEntity {
  const name = optionalText(input.name, ENTITY_FIELD_CHARS, "entityName", "Company name");
  if (!name) throw new AgencyInputError("Name the legal entity", "entityName");
  const country = optionalText(input.country, 2, "entityCountry", "Country")?.toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) throw new AgencyInputError("Use a two-letter country code, like FR", "entityCountry");
  return compact({
    id,
    name,
    legalForm: optionalText(input.legalForm, ENTITY_FIELD_CHARS, "entityLegalForm", "Legal form"),
    registrationNumber: optionalText(input.registrationNumber, ENTITY_FIELD_CHARS, "entityRegistrationNumber", "Registration number"),
    vatNumber: optionalText(input.vatNumber, ENTITY_FIELD_CHARS, "entityVatNumber", "VAT number"),
    address: optionalText(input.address, ENTITY_ADDRESS_CHARS, "entityAddress", "Address"),
    country,
    supportEmail: optionalEmail(input.supportEmail, "entitySupportEmail", "Support email"),
    privacyEmail: optionalEmail(input.privacyEmail, "entityPrivacyEmail", "Privacy contact"),
    hostingProvider: optionalText(input.hostingProvider, ENTITY_FIELD_CHARS, "entityHostingProvider", "Hosting provider"),
  });
}

export interface StripeConnectionInput {
  label?: string;
  accountId?: string;
  currency?: string;
  automaticTax?: boolean;
  /** Empty: no trial. */
  trialDays?: string;
}

/** The connection as Kairen keeps it; a secret or publishable key pasted as the account id is refused, never stored. */
export function normalizeStripeConnection(id: string, input: StripeConnectionInput): StripeConnection {
  const label = optionalText(input.label, 80, "stripeLabel", "Label");
  if (!label) throw new AgencyInputError("Give the Stripe account a label", "stripeLabel");
  const accountId = optionalText(input.accountId, 80, "stripeAccountId", "Account ID");
  if (accountId && /^(sk|rk|pk)_/.test(accountId)) throw new AgencyInputError("That is an API key: Kairen keeps no Stripe key. Enter the account ID (acct_…) found under Settings → Business", "stripeAccountId");
  if (accountId && !/^acct_[A-Za-z0-9]{6,}$/.test(accountId)) throw new AgencyInputError("Use the account ID, like acct_1A2b3C4d5E", "stripeAccountId");
  const currency = (input.currency?.trim() || "eur").toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) throw new AgencyInputError("Use a three-letter currency code, like EUR", "stripeCurrency");
  const trialText = input.trialDays?.trim() ?? "";
  let trialDays: number | undefined;
  if (trialText) {
    trialDays = Number(trialText);
    if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > MAX_TRIAL_DAYS) throw new AgencyInputError(`Use a whole number of days between 0 and ${MAX_TRIAL_DAYS}`, "stripeTrialDays");
    if (trialDays === 0) trialDays = undefined;
  }
  return compact({ id, label, accountId, currency, automaticTax: input.automaticTax === true, trialDays });
}

export interface PricingPlanInput {
  name?: string;
  monthlyPrice?: string;
  yearlyPrice?: string;
  limits?: string;
}

function price(value: string, field: string, label: string): number {
  const parsed = Number(value.replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_PLAN_PRICE) throw new AgencyInputError(`${label} must be a price between 0 and ${MAX_PLAN_PRICE}`, field);
  return Math.round(parsed * 100) / 100;
}

/** The plans as Kairen keeps them, in order: a row without a name or price is skipped, a row with a name needs a monthly price. */
export function normalizePlans(rows: readonly PricingPlanInput[]): PricingPlan[] {
  const plans: PricingPlan[] = [];
  rows.forEach((row, index) => {
    const name = optionalText(row.name, PLAN_NAME_CHARS, `planName${index}`, "Plan name");
    const monthly = row.monthlyPrice?.trim() ?? "";
    const yearly = row.yearlyPrice?.trim() ?? "";
    const limits = optionalText(row.limits, PLAN_LIMITS_CHARS, `planLimits${index}`, "Plan limits");
    if (!name && !monthly && !yearly && !limits) return;
    if (!name) throw new AgencyInputError("Name the plan, or empty its row", `planName${index}`);
    if (!monthly) throw new AgencyInputError(`Give ${name} a monthly price (0 for a free plan)`, `planMonthly${index}`);
    if (plans.some((plan) => plan.name.toLowerCase() === name.toLowerCase())) throw new AgencyInputError(`Two plans are named ${name}`, `planName${index}`);
    plans.push(compact({ name, monthlyPrice: price(monthly, `planMonthly${index}`, "Monthly price"), yearlyPrice: yearly ? price(yearly, `planYearly${index}`, "Yearly price") : undefined, limits }));
  });
  if (plans.length > MAX_PLANS) throw new AgencyInputError(`Keep at most ${MAX_PLANS} plans`, `planName${MAX_PLANS}`);
  return plans;
}

/**
 * Settings as a form gives them. For each key, absent leaves it out of the
 * result (not set, or inherited for a project); a list of plans that ends up
 * empty is left out too.
 */
export interface SaasSettingsInput {
  legalEntityId?: string;
  stripeConnectionId?: string;
  authProvider?: string;
  emailProvider?: string;
  senderEmail?: string;
  plans?: readonly PricingPlanInput[];
  termsTemplate?: string;
  privacyTemplate?: string;
}

/**
 * The settings as Kairen keeps them. An entity or Stripe account must be one
 * of the profile's; an empty value means "not set" and is dropped.
 */
export function normalizeSaasSettings(input: SaasSettingsInput, profile: Pick<AgencyProfile, "entities" | "stripeConnections">): SaasSettings {
  const legalEntityId = input.legalEntityId?.trim() || undefined;
  if (legalEntityId && !profile.entities.some((entity) => entity.id === legalEntityId)) throw new AgencyInputError("Choose a legal entity from the list", "legalEntityId");
  const stripeConnectionId = input.stripeConnectionId?.trim() || undefined;
  if (stripeConnectionId && !profile.stripeConnections.some((connection) => connection.id === stripeConnectionId)) throw new AgencyInputError("Choose a Stripe account from the list", "stripeConnectionId");
  const authText = input.authProvider?.trim() || undefined;
  const authProvider = AUTH_PROVIDERS.find((provider) => provider === authText);
  if (authText && !authProvider) throw new AgencyInputError("Choose a sign-in provider from the list", "authProvider");
  const emailText = input.emailProvider?.trim() || undefined;
  const emailProvider = EMAIL_PROVIDERS.find((provider) => provider === emailText);
  if (emailText && !emailProvider) throw new AgencyInputError("Choose an email provider from the list", "emailProvider");
  const plans = input.plans ? normalizePlans(input.plans) : [];
  return compact({
    legalEntityId,
    stripeConnectionId,
    authProvider,
    emailProvider,
    senderEmail: optionalEmail(input.senderEmail, "senderEmail", "Sender address"),
    plans: plans.length ? plans : undefined,
    termsTemplate: optionalText(input.termsTemplate, TEMPLATE_CHARS, "termsTemplate", "Terms of service template"),
    privacyTemplate: optionalText(input.privacyTemplate, TEMPLATE_CHARS, "privacyTemplate", "Privacy policy template"),
  });
}

/** The profile without an entity or Stripe account, and its defaults no longer pointing at it. */
export function withoutEntity(profile: AgencyProfile, entityId: string): AgencyProfile {
  const { legalEntityId, ...defaults } = profile.defaults;
  return { ...profile, entities: profile.entities.filter((entity) => entity.id !== entityId), defaults: legalEntityId === entityId ? defaults : profile.defaults };
}

export function withoutStripeConnection(profile: AgencyProfile, connectionId: string): AgencyProfile {
  const { stripeConnectionId, ...defaults } = profile.defaults;
  return { ...profile, stripeConnections: profile.stripeConnections.filter((connection) => connection.id !== connectionId), defaults: stripeConnectionId === connectionId ? defaults : profile.defaults };
}

/** The entity or connection saved in place of the one with its id, or added at the end. */
export function upsertById<T extends { id: string }>(list: readonly T[], item: T): T[] {
  return list.some((entry) => entry.id === item.id) ? list.map((entry) => (entry.id === item.id ? item : entry)) : [...list, item];
}

export type SaasSettingSource = "project" | "agency" | "unset";

export interface ResolvedSaasSetting<K extends SaasSettingKey> {
  key: K;
  value: SaasSettings[K];
  source: SaasSettingSource;
  /** The agency's value, shown beside a project's own so the owner sees what they replaced. */
  agencyValue: SaasSettings[K];
  /**
   * The value names an entity or Stripe account the agency profile no longer
   * holds: it was deleted since. The setting then needs a new choice.
   */
  missing?: boolean;
}

export type ResolvedSaasSettings = { [K in SaasSettingKey]: ResolvedSaasSetting<K> };

/**
 * Each setting a project launches with: its own value when it set one, else
 * its agency's, else none — with where it comes from. Pricing plans come from
 * the project only.
 */
export function resolveSaasSettings(profile: Pick<AgencyProfile, "defaults" | "entities" | "stripeConnections"> | undefined, overrides: ProjectSaasOverrides | undefined): ResolvedSaasSettings {
  const defaults: SaasSettings = { ...profile?.defaults };
  delete defaults.plans;
  const own = overrides ?? {};
  const resolve = <K extends SaasSettingKey>(key: K): ResolvedSaasSetting<K> => {
    const source: SaasSettingSource = own[key] !== undefined ? "project" : defaults[key] !== undefined ? "agency" : "unset";
    const value = source === "project" ? own[key] : source === "agency" ? defaults[key] : undefined;
    const missing =
      (key === "legalEntityId" && value !== undefined && !(profile?.entities ?? []).some((entity) => entity.id === value)) ||
      (key === "stripeConnectionId" && value !== undefined && !(profile?.stripeConnections ?? []).some((connection) => connection.id === value));
    return { key, value, source, agencyValue: defaults[key], ...(missing ? { missing: true } : {}) };
  };
  return {
    legalEntityId: resolve("legalEntityId"),
    stripeConnectionId: resolve("stripeConnectionId"),
    authProvider: resolve("authProvider"),
    emailProvider: resolve("emailProvider"),
    senderEmail: resolve("senderEmail"),
    plans: resolve("plans"),
    termsTemplate: resolve("termsTemplate"),
    privacyTemplate: resolve("privacyTemplate"),
  };
}

/** The settings a project has filled in, inherited or its own, out of all of them; a missing reference does not count. */
export function saasSettingsCompletion(resolved: ResolvedSaasSettings): { set: number; total: number } {
  const set = SAAS_SETTING_KEYS.filter((key) => resolved[key].source !== "unset" && !resolved[key].missing).length;
  return { set, total: SAAS_SETTING_KEYS.length };
}

/** A setting's value as one line of text, for the screens: entity and account ids become their names. */
export function saasSettingSummary(key: SaasSettingKey, value: SaasSettings[SaasSettingKey], profile: Pick<AgencyProfile, "entities" | "stripeConnections"> | undefined): string {
  if (value === undefined) return "Not set";
  switch (key) {
    case "legalEntityId":
      return profile?.entities.find((entity) => entity.id === value)?.name ?? "Deleted entity";
    case "stripeConnectionId": {
      const connection = profile?.stripeConnections.find((candidate) => candidate.id === value);
      return connection ? `${connection.label} · ${connection.currency.toUpperCase()}` : "Deleted Stripe account";
    }
    case "authProvider":
      return AUTH_PROVIDER_LABEL[value as AuthProvider];
    case "emailProvider":
      return EMAIL_PROVIDER_LABEL[value as EmailProvider];
    case "plans":
      return (value as PricingPlan[]).map((plan) => `${plan.name} ${plan.monthlyPrice}/mo`).join(" · ");
    case "termsTemplate":
    case "privacyTemplate": {
      const text = value as string;
      return `${text.length.toLocaleString("en-US")} characters`;
    }
    default:
      return String(value);
  }
}
