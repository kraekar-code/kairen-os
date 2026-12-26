"use client";

import { useId, type ReactNode } from "react";
import {
  AUTH_PROVIDER_LABEL,
  AUTH_PROVIDERS,
  EMAIL_PROVIDER_LABEL,
  EMAIL_PROVIDERS,
  MAX_PLANS,
  SAAS_SETTING_LABEL,
  saasSettingSummary,
  TEMPLATE_CHARS,
  type AgencyProfile,
  type LegalEntity,
  type PricingPlan,
  type ResolvedSaasSettings,
  type SaasSettingKey,
  type SaasSettings,
  type SaasSettingSource,
  type StripeConnection,
} from "@/lib/control-plane/domain/agency";
import type { ActionState } from "./action-state";
import { ActionButton, ActionResult, useFormActionState } from "./forms";
import { buttonClass, cx } from "./ui";

/**
 * The agency profile's forms (the Agency screen) and a project's SaaS launch
 * settings (its Settings page): each setting inherits the agency's value
 * unless the project sets its own.
 */

type FormAction = (state: ActionState, form: FormData) => Promise<ActionState>;

const INPUT = "w-full min-w-0 rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field sm:text-sm";

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
      <div className="mt-1.5">{children}</div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-danger-strong">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function SubmitButton({ pending, label, pendingLabel }: { pending: boolean; label: string; pendingLabel: string }) {
  return (
    <button type="submit" disabled={pending} className={cx(buttonClass("primary"), "pointer-coarse:min-h-11")}>
      {pending ? pendingLabel : label}
    </button>
  );
}

/** The error of `field`, when the last save failed on it. */
function fieldError(state: ActionState, field: string): string | undefined {
  return state.error && state.field === field ? state.error : undefined;
}

// ----- legal entities ------------------------------------------------------------

/** Adds a legal entity (none given) or edits one, with Delete beside Save. */
export function LegalEntityForm({ entity, revision, action, remove }: { entity?: LegalEntity; revision: number; action: FormAction; remove?: () => Promise<ActionState> }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const id = useId();
  const error = (field: string) => fieldError(state, field);
  return (
    <>
      <form action={formAction} onSubmit={onSubmit} className="space-y-4 px-5 py-4">
        <input type="hidden" name="revision" value={revision} />
        <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Field id={`${id}-name`} label="Company name" error={error("entityName")}>
            <input id={`${id}-name`} name="entityName" defaultValue={entity?.name} required className={INPUT} />
          </Field>
          <Field id={`${id}-form`} label="Legal form" hint="SAS, SARL, LLC…" error={error("entityLegalForm")}>
            <input id={`${id}-form`} name="entityLegalForm" defaultValue={entity?.legalForm} className={INPUT} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id={`${id}-registration`} label="Registration number" hint="SIREN, company number" error={error("entityRegistrationNumber")}>
            <input id={`${id}-registration`} name="entityRegistrationNumber" defaultValue={entity?.registrationNumber} className={INPUT} />
          </Field>
          <Field id={`${id}-vat`} label="VAT number" error={error("entityVatNumber")}>
            <input id={`${id}-vat`} name="entityVatNumber" defaultValue={entity?.vatNumber} className={INPUT} />
          </Field>
          <Field id={`${id}-country`} label="Country" hint="Two letters, like FR" error={error("entityCountry")}>
            <input id={`${id}-country`} name="entityCountry" defaultValue={entity?.country} maxLength={2} className={cx(INPUT, "uppercase")} />
          </Field>
        </div>
        <Field id={`${id}-address`} label="Registered address" error={error("entityAddress")}>
          <textarea id={`${id}-address`} name="entityAddress" defaultValue={entity?.address} rows={2} className={INPUT} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id={`${id}-support`} label="Support email" error={error("entitySupportEmail")}>
            <input id={`${id}-support`} name="entitySupportEmail" type="email" defaultValue={entity?.supportEmail} className={INPUT} />
          </Field>
          <Field id={`${id}-privacy`} label="Privacy contact" hint="For personal data requests" error={error("entityPrivacyEmail")}>
            <input id={`${id}-privacy`} name="entityPrivacyEmail" type="email" defaultValue={entity?.privacyEmail} className={INPUT} />
          </Field>
          <Field id={`${id}-host`} label="Hosting provider" hint="As the legal notice names it" error={error("entityHostingProvider")}>
            <input id={`${id}-host`} name="entityHostingProvider" defaultValue={entity?.hostingProvider} placeholder="Vercel Inc." className={INPUT} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton pending={pending} label={entity ? "Save entity" : "Add entity"} pendingLabel="Saving…" />
          <ActionResult state={state} />
        </div>
      </form>
      {/* Beside the form, not inside it: the button is a form of its own, and forms do not nest. */}
      {remove ? (
        <div className="border-t border-surface-border px-5 py-3">
          <ActionButton action={remove} label="Delete entity" pendingLabel="Deleting…" variant="danger" size="sm" confirm={`Delete ${entity?.name}? Projects that use it will need another entity.`} />
        </div>
      ) : null}
    </>
  );
}

// ----- Stripe accounts -------------------------------------------------------------

export function StripeConnectionForm({ connection, revision, action, remove }: { connection?: StripeConnection; revision: number; action: FormAction; remove?: () => Promise<ActionState> }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const id = useId();
  const error = (field: string) => fieldError(state, field);
  return (
    <>
      <form action={formAction} onSubmit={onSubmit} className="space-y-4 px-5 py-4">
        <input type="hidden" name="revision" value={revision} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${id}-label`} label="Label" hint="How you tell your accounts apart" error={error("stripeLabel")}>
            <input id={`${id}-label`} name="stripeLabel" defaultValue={connection?.label} placeholder="Agency" required className={INPUT} />
          </Field>
          <Field id={`${id}-account`} label="Account ID" hint="acct_… from Stripe's Settings → Business. Never an API key." error={error("stripeAccountId")}>
            <input id={`${id}-account`} name="stripeAccountId" defaultValue={connection?.accountId} placeholder="acct_…" autoComplete="off" spellCheck={false} className={cx(INPUT, "font-mono")} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${id}-currency`} label="Currency" error={error("stripeCurrency")}>
            <input id={`${id}-currency`} name="stripeCurrency" defaultValue={(connection?.currency ?? "eur").toUpperCase()} maxLength={3} className={cx(INPUT, "uppercase")} />
          </Field>
          <Field id={`${id}-trial`} label="Free trial (days)" hint="Empty: no trial" error={error("stripeTrialDays")}>
            <input id={`${id}-trial`} name="stripeTrialDays" type="number" min={0} step={1} defaultValue={connection?.trialDays} className={INPUT} />
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm text-foreground pointer-coarse:min-h-11">
          <input type="checkbox" name="stripeAutomaticTax" defaultChecked={connection?.automaticTax ?? true} className="mt-1 h-3.5 w-3.5" />
          <span>
            Collect tax with Stripe Tax
            <span className="block text-xs text-muted-foreground">Stripe computes and collects VAT or sales tax on each sale.</span>
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton pending={pending} label={connection ? "Save account" : "Add account"} pendingLabel="Saving…" />
          <ActionResult state={state} />
        </div>
      </form>
      {/* Beside the form, not inside it: the button is a form of its own, and forms do not nest. */}
      {remove ? (
        <div className="border-t border-surface-border px-5 py-3">
          <ActionButton action={remove} label="Delete account" pendingLabel="Deleting…" variant="danger" size="sm" confirm={`Delete ${connection?.label}? Projects that use it will need another Stripe account.`} />
        </div>
      ) : null}
    </>
  );
}

// ----- SaaS settings fields ----------------------------------------------------------

/** `inherit`: a project's form, where the empty choice is the agency's value rather than "not set". */
function ChoiceSelect({ id, name, value, options, emptyLabel, error }: { id: string; name: string; value: string | undefined; options: readonly { value: string; label: string }[]; emptyLabel: string; error?: string }) {
  return (
    <select id={id} name={name} defaultValue={value ?? ""} aria-invalid={error ? true : undefined} className={INPUT}>
      <option value="">{emptyLabel}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function PlanRows({ plans, idPrefix, state }: { plans: readonly PricingPlan[]; idPrefix: string; state: ActionState }) {
  return (
    <div className="space-y-2">
      <div className="hidden gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_6rem_6rem_minmax(0,2fr)]">
        <span>Plan</span>
        <span>Monthly</span>
        <span>Yearly</span>
        <span>Includes</span>
      </div>
      {Array.from({ length: MAX_PLANS }, (_, index) => {
        const plan = plans[index];
        return (
          <fieldset key={index} className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_6rem_6rem_minmax(0,2fr)]">
            <legend className="sr-only">Plan {index + 1}</legend>
            <input aria-label={`Plan ${index + 1} name`} id={`${idPrefix}-plan-${index}`} name={`planName${index}`} defaultValue={plan?.name} placeholder={index === 0 ? "Free" : index === 1 ? "Pro" : ""} className={cx(INPUT, "col-span-2 sm:col-span-1")} />
            <input aria-label={`Plan ${index + 1} monthly price`} name={`planMonthly${index}`} inputMode="decimal" defaultValue={plan?.monthlyPrice} placeholder={index === 0 ? "0" : ""} className={cx(INPUT, "tabular-nums")} />
            <input aria-label={`Plan ${index + 1} yearly price`} name={`planYearly${index}`} inputMode="decimal" defaultValue={plan?.yearlyPrice} placeholder={index === 0 ? "—" : ""} className={cx(INPUT, "tabular-nums")} />
            <input aria-label={`Plan ${index + 1} includes`} name={`planLimits${index}`} defaultValue={plan?.limits} placeholder={index === 0 ? "1 project, community support" : ""} className={cx(INPUT, "col-span-2 sm:col-span-1")} />
          </fieldset>
        );
      })}
      {state.error && state.field?.startsWith("plan") ? (
        <p role="alert" className="text-xs text-danger-strong">
          {state.error}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">Prices in the Stripe account&apos;s currency. Leave a row empty to drop it.</p>
    </div>
  );
}

/**
 * The fields shared by the agency's defaults and a project's own settings.
 * `inherited`: on a project, the agency's value of each setting, which an
 * empty field keeps.
 */
function SaasSettingFields({
  idPrefix,
  values,
  profile,
  state,
  inherited,
}: {
  idPrefix: string;
  values: SaasSettings;
  profile: Pick<AgencyProfile, "entities" | "stripeConnections" | "defaults">;
  state: ActionState;
  inherited: boolean;
}) {
  const error = (field: string) => fieldError(state, field);
  const empty = (key: SaasSettingKey, notSet: string) => (inherited ? `Agency default (${saasSettingSummary(key, profile.defaults[key], profile)})` : notSet);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${idPrefix}-entity`} label={SAAS_SETTING_LABEL.legalEntityId} hint="Who sells the app: named in its terms and legal notice." error={error("legalEntityId")}>
          <ChoiceSelect
            id={`${idPrefix}-entity`}
            name="legalEntityId"
            value={values.legalEntityId}
            options={profile.entities.map((entity) => ({ value: entity.id, label: entity.name }))}
            emptyLabel={empty("legalEntityId", profile.entities.length ? "None" : "Add an entity first")}
            error={error("legalEntityId")}
          />
        </Field>
        <Field id={`${idPrefix}-stripe`} label={SAAS_SETTING_LABEL.stripeConnectionId} hint="The account the app's payments go to." error={error("stripeConnectionId")}>
          <ChoiceSelect
            id={`${idPrefix}-stripe`}
            name="stripeConnectionId"
            value={values.stripeConnectionId}
            options={profile.stripeConnections.map((connection) => ({ value: connection.id, label: `${connection.label} · ${connection.currency.toUpperCase()}` }))}
            emptyLabel={empty("stripeConnectionId", profile.stripeConnections.length ? "None" : "Add an account first")}
            error={error("stripeConnectionId")}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id={`${idPrefix}-auth`} label={SAAS_SETTING_LABEL.authProvider} error={error("authProvider")}>
          <ChoiceSelect id={`${idPrefix}-auth`} name="authProvider" value={values.authProvider} options={AUTH_PROVIDERS.map((value) => ({ value, label: AUTH_PROVIDER_LABEL[value] }))} emptyLabel={empty("authProvider", "None")} error={error("authProvider")} />
        </Field>
        <Field id={`${idPrefix}-email`} label={SAAS_SETTING_LABEL.emailProvider} error={error("emailProvider")}>
          <ChoiceSelect id={`${idPrefix}-email`} name="emailProvider" value={values.emailProvider} options={EMAIL_PROVIDERS.map((value) => ({ value, label: EMAIL_PROVIDER_LABEL[value] }))} emptyLabel={empty("emailProvider", "None")} error={error("emailProvider")} />
        </Field>
        <Field id={`${idPrefix}-sender`} label={SAAS_SETTING_LABEL.senderEmail} error={error("senderEmail")}>
          <input id={`${idPrefix}-sender`} name="senderEmail" type="email" defaultValue={values.senderEmail} placeholder={inherited ? (profile.defaults.senderEmail ?? "Agency default: not set") : "hello@example.com"} className={INPUT} />
        </Field>
      </div>
    </>
  );
}

function TemplateFields({ idPrefix, values, state, inheritedFrom }: { idPrefix: string; values: SaasSettings; state: ActionState; inheritedFrom?: SaasSettings }) {
  const error = (field: string) => fieldError(state, field);
  const placeholder = (key: "termsTemplate" | "privacyTemplate") => (inheritedFrom ? (inheritedFrom[key] ? "Empty: the agency's template" : "Empty: no template") : "Markdown your apps' legal pages start from");
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Field id={`${idPrefix}-terms`} label={SAAS_SETTING_LABEL.termsTemplate} error={error("termsTemplate")}>
        <textarea id={`${idPrefix}-terms`} name="termsTemplate" defaultValue={values.termsTemplate} rows={6} maxLength={TEMPLATE_CHARS} placeholder={placeholder("termsTemplate")} className={cx(INPUT, "leading-6")} />
      </Field>
      <Field id={`${idPrefix}-privacy`} label={SAAS_SETTING_LABEL.privacyTemplate} error={error("privacyTemplate")}>
        <textarea id={`${idPrefix}-privacy`} name="privacyTemplate" defaultValue={values.privacyTemplate} rows={6} maxLength={TEMPLATE_CHARS} placeholder={placeholder("privacyTemplate")} className={cx(INPUT, "leading-6")} />
      </Field>
    </div>
  );
}

/** The agency's name and the defaults every project inherits. */
export function AgencyDefaultsForm({ profile, action }: { profile: AgencyProfile; action: FormAction }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const id = useId();
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-5 px-5 py-4">
      <input type="hidden" name="revision" value={profile.revision} />
      <Field id={`${id}-name`} label="Agency name" error={fieldError(state, "agencyName")}>
        <input id={`${id}-name`} name="agencyName" defaultValue={profile.name} className={cx(INPUT, "max-w-md")} />
      </Field>
      <SaasSettingFields idPrefix={id} values={profile.defaults} profile={profile} state={state} inherited={false} />
      <TemplateFields idPrefix={id} values={profile.defaults} state={state} />
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={pending} label="Save defaults" pendingLabel="Saving…" />
        <ActionResult state={state} />
      </div>
    </form>
  );
}

// ----- a project's settings ---------------------------------------------------------

const SOURCE_LABEL: Record<SaasSettingSource, string> = { project: "This project", agency: "From agency", unset: "Not set" };
const SOURCE_CLASS: Record<SaasSettingSource, string> = {
  project: "bg-accent-soft text-accent-strong",
  agency: "border border-surface-border bg-surface-alt text-muted-foreground",
  unset: "bg-warning-soft text-warning-strong",
};

export function SaasSourceBadge({ source, missing }: { source: SaasSettingSource; missing?: boolean }) {
  return (
    <span className={cx("inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", missing ? "bg-danger-soft text-danger-strong" : SOURCE_CLASS[source])}>
      {missing ? "Deleted — choose again" : SOURCE_LABEL[source]}
    </span>
  );
}

/** Each setting the project launches with, where it comes from, and the form that sets the project's own values. */
export function ProjectSaasSettings({
  profile,
  overrides,
  resolved,
  fingerprint,
  action,
  keys,
}: {
  profile: AgencyProfile;
  overrides: SaasSettings;
  resolved: ResolvedSaasSettings;
  fingerprint: string;
  action: FormAction;
  keys: readonly SaasSettingKey[];
}) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const id = useId();
  return (
    <div>
      <ul className="divide-y divide-surface-border">
        {keys.map((key) => {
          const setting = resolved[key];
          return (
            <li key={key} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-muted-foreground">{SAAS_SETTING_LABEL[key]}</p>
                <p className="truncate text-sm text-foreground">{saasSettingSummary(key, setting.value, profile)}</p>
              </div>
              <SaasSourceBadge source={setting.source} missing={setting.missing} />
            </li>
          );
        })}
      </ul>
      <details className="group border-t border-surface-border" open={state.error ? true : undefined}>
        <summary className="cursor-pointer list-none px-5 py-3 text-sm font-medium text-accent-strong hover:underline pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
          <span className="group-open:hidden">Change for this project</span>
          <span className="hidden group-open:inline">Close</span>
        </summary>
        <form action={formAction} onSubmit={onSubmit} className="space-y-5 border-t border-surface-border px-5 py-4">
          <input type="hidden" name="saasFingerprint" value={fingerprint} />
          <p className="text-xs text-muted-foreground">An empty field keeps the agency&apos;s value, and follows it when the agency changes it. Pricing plans are set here only.</p>
          <SaasSettingFields idPrefix={id} values={overrides} profile={profile} state={state} inherited />
          <div>
            <p className="text-sm font-medium text-foreground">{SAAS_SETTING_LABEL.plans}</p>
            <p className="mt-0.5 mb-1.5 text-xs text-muted-foreground">This app&apos;s own offer: the agency sets no plans.</p>
            <PlanRows plans={overrides.plans ?? []} idPrefix={id} state={state} />
          </div>
          <TemplateFields idPrefix={id} values={overrides} state={state} inheritedFrom={profile.defaults} />
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton pending={pending} label="Save SaaS settings" pendingLabel="Saving…" />
            <ActionResult state={state} />
          </div>
        </form>
      </details>
    </div>
  );
}
