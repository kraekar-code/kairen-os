import type { Metadata } from "next";
import { AgencyDefaultsForm, LegalEntityForm, StripeConnectionForm } from "@/components/control/agency";
import { ActivitySection, AgentsSection, BillingSection, CostsSection } from "@/components/control/agency-overview";
import { Card, CardHeader, EmptyState, PageHeader } from "@/components/control/ui";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { isFeatureBeta, SAAS_LAUNCH_FLAG, saasLaunchEnabled } from "@/lib/feature-flags";
import { deleteLegalEntityAction, deleteStripeConnectionAction, saveLegalEntityAction, saveStripeConnectionAction, updateAgencyDefaultsAction } from "../actions";
import { currentUser, loadActivityFeed, loadAgencySeats, loadDashboard, requestNow } from "../data";

export const metadata: Metadata = { title: "Agency — Kairen" };

const SUMMARY = "cursor-pointer list-none px-5 py-3 pointer-coarse:min-h-11 hover:bg-surface-alt [&::-webkit-details-marker]:hidden";

/** A read that leaves its section in an error state instead of failing the page. */
async function settle<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch {
    return undefined;
  }
}

/**
 * The agency, on one page opened from the account menu (Mission #303), in
 * stacked sections: Billing (what the agents spent, then the legal entities
 * and Stripe accounts the owner sells their apps with and the defaults each
 * project's SaaS launch inherits, where the `saas-launch` flag is on), the AI team, Costs and Activity. /costs and
 * /activity stay as they were for direct links.
 */
export default async function AgencyPage() {
  const user = await currentUser();
  const now = requestNow();
  const [profile, dashboard, seats, activity] = await Promise.all([
    getControlPlane().service.agencyProfile(user.id),
    settle(loadDashboard(user.id)),
    loadAgencySeats(user.id),
    settle(loadActivityFeed(user.id)),
  ]);
  const { revision } = profile;
  const beta = isFeatureBeta(SAAS_LAUNCH_FLAG);

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Agency" title="Agency" description={profile.name && saasLaunchEnabled() ? `${profile.name}: billing, your AI team, costs and activity.` : "Billing, your AI team, costs and activity."} />

      <BillingSection usage={dashboard?.usage} now={now}>
      {saasLaunchEnabled() ? (
        <>
      <Card>
        <CardHeader beta={beta} title="Legal entities" count={profile.entities.length} description="The companies your apps are sold by: named in their terms, privacy policy and legal notice." />
        {profile.entities.length === 0 ? (
          <EmptyState title="No legal entity yet">Add the company that sells your apps. Add one per client when a client sells their own.</EmptyState>
        ) : (
          <ul className="divide-y divide-surface-border">
            {profile.entities.map((entity) => (
              <li key={entity.id}>
                <details>
                  <summary className={SUMMARY}>
                    <span className="block truncate text-sm font-medium text-foreground">{entity.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{[entity.legalForm, entity.registrationNumber, entity.country].filter(Boolean).join(" · ") || "Details to complete"}</span>
                  </summary>
                  <div className="border-t border-surface-border">
                    <LegalEntityForm entity={entity} revision={revision} action={saveLegalEntityAction.bind(null, entity.id)} remove={deleteLegalEntityAction.bind(null, entity.id, revision)} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
        <details className="border-t border-surface-border">
          <summary className={`${SUMMARY} text-sm font-medium text-accent-strong`}>+ Add a legal entity</summary>
          <div className="border-t border-surface-border">
            <LegalEntityForm revision={revision} action={saveLegalEntityAction.bind(null, undefined)} />
          </div>
        </details>
      </Card>

      <Card>
        <CardHeader
          title="Stripe accounts"
          beta={beta}
          count={profile.stripeConnections.length}
          description="Kairen keeps each account's ID and preferences, never its keys: the keys reach each app through Vercel's Stripe integration."
        />
        {profile.stripeConnections.length === 0 ? (
          <EmptyState title="No Stripe account yet">Add the account your apps&apos; payments go to, with its currency and tax setting.</EmptyState>
        ) : (
          <ul className="divide-y divide-surface-border">
            {profile.stripeConnections.map((connection) => (
              <li key={connection.id}>
                <details>
                  <summary className={SUMMARY}>
                    <span className="block truncate text-sm font-medium text-foreground">{connection.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      <span className="font-mono">{connection.accountId ?? "No account ID"}</span> · {connection.currency.toUpperCase()}
                      {connection.automaticTax ? " · Stripe Tax" : ""}
                      {connection.trialDays ? ` · ${connection.trialDays}-day trial` : ""}
                    </span>
                  </summary>
                  <div className="border-t border-surface-border">
                    <StripeConnectionForm connection={connection} revision={revision} action={saveStripeConnectionAction.bind(null, connection.id)} remove={deleteStripeConnectionAction.bind(null, connection.id, revision)} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
        <details className="border-t border-surface-border">
          <summary className={`${SUMMARY} text-sm font-medium text-accent-strong`}>+ Add a Stripe account</summary>
          <div className="border-t border-surface-border">
            <StripeConnectionForm revision={revision} action={saveStripeConnectionAction.bind(null, undefined)} />
          </div>
        </details>
      </Card>

      <Card>
        <CardHeader beta={beta} title="Defaults for every project" description="What a project launches its SaaS with unless its settings say otherwise. Pricing plans are set on each project." />
        <AgencyDefaultsForm profile={profile} action={updateAgencyDefaultsAction} />
      </Card>
        </>
      ) : null}
      </BillingSection>

      <AgentsSection seats={seats} />
      <CostsSection usage={dashboard?.usage} now={now} />
      <ActivitySection activity={activity} now={now} />
    </div>
  );
}
