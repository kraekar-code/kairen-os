import {
  AUTH_PROVIDER_LABEL,
  EMAIL_PROVIDER_LABEL,
  SAAS_SETTING_LABEL,
  type AgencyProfile,
  type AuthProvider,
  type EmailProvider,
  type LegalEntity,
  type PricingPlan,
  type ResolvedSaasSettings,
  type SaasSettingKey,
  type StripeConnection,
} from "./agency";
import type { ISODateTime, MissionType } from "./types";

/**
 * "Get SaaS ready": turns a prototype only its owner uses into an app ready
 * to sell. The button freezes the project's SaaS settings as they resolve at
 * that moment (`freezeSaasLaunch`), so a later change to the agency does not
 * reach missions already at work, then creates one mission per step of
 * `SAAS_LAUNCH_STEPS`, each waiting on the steps it builds on. Each mission
 * goes through the ordinary intake: its Product Owner reads the repository
 * and keeps to what is still missing.
 *
 * Kairen holds no payment or email secret: the missions read keys from the
 * environment, which the owner fills in through the host (`SAAS_OWNER_STEPS`).
 */

/** The settings a launch freezes, with the entity and Stripe account written out. */
export interface SaasLaunchConfig {
  entity: LegalEntity;
  stripe: StripeConnection;
  authProvider: AuthProvider;
  emailProvider: EmailProvider;
  senderEmail?: string;
  plans: PricingPlan[];
  termsTemplate?: string;
  privacyTemplate?: string;
}

export const SAAS_LAUNCH_STEP_KEYS = ["multi_user", "legal", "emails", "auth", "billing", "admin", "pricing", "hardening"] as const;
export type SaasLaunchStepKey = (typeof SAAS_LAUNCH_STEP_KEYS)[number];

export interface SaasLaunchStepDefinition {
  key: SaasLaunchStepKey;
  title: string;
  type: MissionType;
  /** Earlier steps only. */
  dependsOn: readonly SaasLaunchStepKey[];
  /** What the step delivers, as the mission's request states it. */
  brief: string;
}

export const SAAS_LAUNCH_STEPS: readonly SaasLaunchStepDefinition[] = [
  {
    key: "multi_user",
    title: "Make the app multi-user",
    type: "feature",
    dependsOn: [],
    brief: `Every record the app stores belongs to one user account, and every read and write is scoped to the signed-in user.
- Add an owner to each table that holds user data, and a role on users (\`user\` or \`admin\`).
- Assign the data that exists today to the current owner's account, which becomes the first admin. Write it as a migration that a second run leaves unchanged.
- A test signs in as two users and shows that neither can read, change or delete the other's records, through the pages and through the API.`,
  },
  {
    key: "legal",
    title: "Publish the legal pages",
    type: "feature",
    dependsOn: [],
    brief: `Public pages /terms (terms of service and of sale), /privacy (privacy policy) and /legal (legal notice), linked from the footer of every page and reachable signed out.
- Start from the templates below when given; otherwise draft them from the seller's details. Fill in the seller, its address, registration and VAT numbers, contacts and host from the launch settings: no placeholder is left on a page.
- Show a cookie consent banner only if the app sets cookies that are not strictly necessary, and record the choice.
- Say in the pull request description that a lawyer must review the texts before the app is sold.`,
  },
  {
    key: "emails",
    title: "Send transactional emails",
    type: "feature",
    dependsOn: [],
    brief: `One module sends the app's emails through the email provider of the launch settings, from the sender address, with the provider's key read from the environment.
- Templates for email verification, password reset, welcome and payment receipt or failure, in plain text and HTML.
- Without the key (local development, tests), emails are written to the log instead of sent, and a test checks it.
- Document the environment variables in the README and .env.example.`,
  },
  {
    key: "auth",
    title: "Complete sign-up and sign-in",
    type: "feature",
    dependsOn: ["multi_user", "legal", "emails"],
    brief: `Anyone can create an account and manage it, with the sign-in provider of the launch settings.
- Sign-up with email and password, email verification before first use, sign-in, sign-out, and "forgot password" with a reset link that expires.
- Sign-up requires accepting the terms of service and the privacy policy (links to /terms and /privacy), and stores when they were accepted.
- An account page to change the email and password, and to delete the account and its data after a confirmation.
- Tests cover sign-up, verification, reset and deletion.`,
  },
  {
    key: "billing",
    title: "Bill subscriptions with Stripe",
    type: "feature",
    dependsOn: ["auth"],
    brief: `Users subscribe to the plans of the launch settings and pay through Stripe; the app knows each user's plan.
- Commit the plans as a file (\`saas/plans.json\`: name, lookup key, monthly and yearly price in the launch currency, what each includes) and a script (\`npm run stripe:sync\`) that creates or updates the Stripe products and prices from it, matched by lookup key, so a second run changes nothing. It reads STRIPE_SECRET_KEY from the environment and refuses to run against live mode without an explicit flag.
- Stripe Checkout to subscribe (with the free trial and Stripe Tax as the launch settings say), the Stripe customer portal to change plan, cancel or update the card.
- A webhook route that verifies Stripe's signature (STRIPE_WEBHOOK_SECRET) and keeps a subscriptions table in sync; one helper says what the signed-in user's plan allows, and the features above the free plan use it.
- Never commit a key: they come from the host's Stripe integration. Document the variables in .env.example.`,
  },
  {
    key: "admin",
    title: "Add an admin back office",
    type: "feature",
    dependsOn: ["auth", "billing"],
    brief: `An /admin area reachable only by admin users (anyone else gets a 404).
- Users: list with search, sign-up date, plan and status; a user's page with their subscription; suspend and reactivate an account.
- Revenue: active subscriptions by plan, monthly recurring revenue, trials, cancellations this month.
- Every admin action is written to an audit log (who, what, when) shown in the back office.
- No impersonation of users.`,
  },
  {
    key: "pricing",
    title: "Add the pricing page and onboarding",
    type: "feature",
    dependsOn: ["billing"],
    brief: `A public /pricing page built from \`saas/plans.json\`, monthly and yearly, with each plan's call to action.
- A new user goes from sign-up to a first-run onboarding, then to Checkout for a paid plan or straight into the app on the free plan.
- A signed-in user sees their plan and can upgrade or downgrade from their account page.`,
  },
  {
    key: "hardening",
    title: "Harden the app for public sign-ups",
    type: "improvement",
    dependsOn: ["auth"],
    brief: `The app is safe to open to strangers.
- Rate limiting on sign-up, sign-in, password reset and email-sending routes.
- Security headers (CSP, HSTS, frame and content-type options) and secure cookie settings.
- A test walks every page and API route signed out and as another user, and each one refuses what it must.
- Errors are reported to the host's logs with the user id, never with a password, token or card detail.`,
  },
];

/** What only the owner can do, outside the repository: shown beside the launch, never automated. */
export const SAAS_OWNER_STEPS: readonly string[] = [
  "Install the Stripe integration from the Vercel Marketplace on this project's Vercel project, in sandbox mode: it adds STRIPE_SECRET_KEY and the publishable key to the app's environment.",
  "Add the webhook signing secret (STRIPE_WEBHOOK_SECRET) once the billing mission says which URL to register.",
  "Create the email provider's account, verify the sending domain and add its API key to the app's environment.",
  "Before selling: have a lawyer review the legal pages, complete the Stripe account's activation (identity, bank account), then connect it in live mode.",
];

/** The settings a launch cannot do without, and what to do about each one missing. */
const REQUIRED: readonly { key: SaasSettingKey; message: string }[] = [
  { key: "legalEntityId", message: "Choose the legal entity that sells the app" },
  { key: "stripeConnectionId", message: "Choose the Stripe account the payments go to" },
  { key: "authProvider", message: "Choose a sign-in provider" },
  { key: "emailProvider", message: "Choose an email provider" },
  { key: "plans", message: "Set this app's pricing plans" },
];

export interface SaasLaunchBlocker {
  key: SaasSettingKey;
  message: string;
}

/** What stops a launch: each required setting not set, or set to an entity or account deleted since. */
export function saasLaunchBlockers(resolved: ResolvedSaasSettings): SaasLaunchBlocker[] {
  return REQUIRED.filter(({ key }) => resolved[key].source === "unset" || resolved[key].missing).map(({ key, message }) => ({ key, message: resolved[key].missing ? `${SAAS_SETTING_LABEL[key]} was deleted: choose another` : message }));
}

/** The launch's settings written out; undefined while a blocker remains. */
export function saasLaunchConfig(resolved: ResolvedSaasSettings, profile: Pick<AgencyProfile, "entities" | "stripeConnections">): SaasLaunchConfig | undefined {
  if (saasLaunchBlockers(resolved).length > 0) return undefined;
  const entity = profile.entities.find((candidate) => candidate.id === resolved.legalEntityId.value);
  const stripe = profile.stripeConnections.find((candidate) => candidate.id === resolved.stripeConnectionId.value);
  if (!entity || !stripe) return undefined;
  const config: SaasLaunchConfig = {
    entity,
    stripe,
    authProvider: resolved.authProvider.value!,
    emailProvider: resolved.emailProvider.value!,
    plans: resolved.plans.value!,
  };
  if (resolved.senderEmail.value) config.senderEmail = resolved.senderEmail.value;
  if (resolved.termsTemplate.value) config.termsTemplate = resolved.termsTemplate.value;
  if (resolved.privacyTemplate.value) config.privacyTemplate = resolved.privacyTemplate.value;
  return config;
}

export interface SaasLaunchStep {
  key: SaasLaunchStepKey;
  /** Set once the step's mission exists. */
  mission?: { id: string; number: number };
}

/** A project's launch, stored on the project. */
export interface SaasLaunch {
  startedAt: ISODateTime;
  config: SaasLaunchConfig;
  /** The agency profile's revision the config was frozen from. */
  agencyRevision: number;
  steps: SaasLaunchStep[];
  /**
   * Who is creating the missions and since when: one click creates them, a
   * concurrent one waits, and a click after `SAAS_LAUNCH_CLAIM_MS` resumes a
   * creation that stopped half-way.
   */
  claim?: { id: string; at: ISODateTime };
}

export const SAAS_LAUNCH_CLAIM_MS = 2 * 60_000;

export function newSaasLaunch(config: SaasLaunchConfig, agencyRevision: number, claimId: string, now: ISODateTime): SaasLaunch {
  return { startedAt: now, config, agencyRevision, steps: SAAS_LAUNCH_STEPS.map((step) => ({ key: step.key })), claim: { id: claimId, at: now } };
}

/** The launch with no creation in progress. */
export function releaseSaasLaunchClaim(launch: SaasLaunch): SaasLaunch {
  const next = { ...launch };
  delete next.claim;
  return next;
}

/** Whether every step has its mission. */
export function saasLaunchComplete(launch: SaasLaunch): boolean {
  return launch.steps.every((step) => step.mission);
}

/** Whether a click may (re)start creating the missions now: none is creating them, or the one that was stopped long ago. */
export function saasLaunchClaimable(launch: SaasLaunch, now: ISODateTime): boolean {
  if (saasLaunchComplete(launch)) return false;
  return !launch.claim || Date.parse(now) - Date.parse(launch.claim.at) >= SAAS_LAUNCH_CLAIM_MS;
}

function money(amount: number, currency: string): string {
  return `${amount} ${currency.toUpperCase()}`;
}

/** The frozen settings as the missions read them. */
export function saasLaunchSettingsText(config: SaasLaunchConfig, withTemplates: boolean): string {
  const { entity, stripe } = config;
  const seller = [entity.name, entity.legalForm, entity.registrationNumber && `registration ${entity.registrationNumber}`, entity.vatNumber && `VAT ${entity.vatNumber}`, entity.country].filter(Boolean).join(", ");
  const lines = [
    `- Seller: ${seller}`,
    ...(entity.address ? [`- Registered address: ${entity.address.replace(/\s*\n\s*/g, ", ")}`] : []),
    ...(entity.supportEmail ? [`- Support email: ${entity.supportEmail}`] : []),
    ...(entity.privacyEmail ? [`- Privacy contact: ${entity.privacyEmail}`] : []),
    ...(entity.hostingProvider ? [`- Host: ${entity.hostingProvider}`] : []),
    `- Payments: Stripe account "${stripe.label}"${stripe.accountId ? ` (${stripe.accountId})` : ""}, currency ${stripe.currency.toUpperCase()}, Stripe Tax ${stripe.automaticTax ? "on" : "off"}, ${stripe.trialDays ? `${stripe.trialDays}-day free trial` : "no free trial"}`,
    `- Sign-in provider: ${AUTH_PROVIDER_LABEL[config.authProvider]}`,
    `- Email provider: ${EMAIL_PROVIDER_LABEL[config.emailProvider]}${config.senderEmail ? `, sending from ${config.senderEmail}` : ""}`,
    `- Plans:`,
    ...config.plans.map((plan) => `  - ${plan.name}: ${money(plan.monthlyPrice, stripe.currency)} a month${plan.yearlyPrice !== undefined ? `, ${money(plan.yearlyPrice, stripe.currency)} a year` : ""}${plan.limits ? ` — ${plan.limits}` : ""}`),
  ];
  if (withTemplates) {
    if (config.termsTemplate) lines.push("", "Terms of service template:", "", config.termsTemplate);
    if (config.privacyTemplate) lines.push("", "Privacy policy template:", "", config.privacyTemplate);
  }
  return lines.join("\n");
}

/** The request of one step's mission: what to deliver, and the frozen settings it must use. */
export function saasLaunchRequest(key: SaasLaunchStepKey, config: SaasLaunchConfig, projectName: string): string {
  const index = SAAS_LAUNCH_STEPS.findIndex((step) => step.key === key);
  const step = SAAS_LAUNCH_STEPS[index];
  return [
    `Step ${index + 1} of ${SAAS_LAUNCH_STEPS.length} of "Get SaaS ready": ${projectName} goes from a prototype its owner uses alone to an app anyone can sign up to and pay for.`,
    "",
    step.brief,
    "",
    "Launch settings (use these values; do not invent others):",
    saasLaunchSettingsText(config, key === "legal"),
    "",
    "If the repository already does part of this, keep it and deliver only what is missing. No key, password or secret goes in the repository: read them from the environment.",
  ].join("\n");
}

/** JSON with object keys sorted, so equal values compare equal whatever order they were built in. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The settings that read differently today than when the launch froze them:
 * the missions keep the frozen values, and the screen says which changed.
 */
export function saasLaunchDrift(launch: SaasLaunch, resolved: ResolvedSaasSettings, profile: Pick<AgencyProfile, "entities" | "stripeConnections">): SaasSettingKey[] {
  const config = launch.config;
  const entity = profile.entities.find((candidate) => candidate.id === resolved.legalEntityId.value);
  const stripe = profile.stripeConnections.find((candidate) => candidate.id === resolved.stripeConnectionId.value);
  const now: Record<SaasSettingKey, unknown> = {
    legalEntityId: entity,
    stripeConnectionId: stripe,
    authProvider: resolved.authProvider.value,
    emailProvider: resolved.emailProvider.value,
    senderEmail: resolved.senderEmail.value,
    plans: resolved.plans.value,
    termsTemplate: resolved.termsTemplate.value,
    privacyTemplate: resolved.privacyTemplate.value,
  };
  const then: Record<SaasSettingKey, unknown> = {
    legalEntityId: config.entity,
    stripeConnectionId: config.stripe,
    authProvider: config.authProvider,
    emailProvider: config.emailProvider,
    senderEmail: config.senderEmail,
    plans: config.plans,
    termsTemplate: config.termsTemplate,
    privacyTemplate: config.privacyTemplate,
  };
  return (Object.keys(then) as SaasSettingKey[]).filter((key) => stable(now[key]) !== stable(then[key]));
}
