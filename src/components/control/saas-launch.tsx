import Link from "next/link";
import { SAAS_SETTING_LABEL } from "@/lib/control-plane/domain/agency";
import { SAAS_LAUNCH_STEPS, SAAS_OWNER_STEPS } from "@/lib/control-plane/domain/saas-launch";
import type { SaasSettingsView } from "@/lib/control-plane/service";
import type { ActionState } from "./action-state";
import { ActionButton } from "./forms";
import { StatusBadge } from "./ui";

/**
 * "Get SaaS ready" under a project's SaaS settings: what still blocks it and
 * the button, then once started, each step's mission, the settings changed
 * since the launch froze them, and what only the owner can do.
 */
export function SaasLaunchPanel({ slug, view, launchAction }: { slug: string; view: SaasSettingsView; launchAction: () => Promise<ActionState> }) {
  const started = view.launch;
  const incomplete = started?.steps.some((step) => step.number === undefined);
  return (
    <div className="space-y-4 border-t border-surface-border px-5 py-4">
      {started ? (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">Get SaaS ready</h3>
              <p className="text-xs text-muted-foreground">
                Started {new Date(started.launch.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} with the settings as they were then.
              </p>
            </div>
            {incomplete ? <ActionButton action={launchAction} label="Create the remaining missions" pendingLabel="Creating missions…" variant="primary" size="sm" className="shrink-0 whitespace-nowrap" /> : null}
          </div>
          {started.drift.length > 0 ? (
            <p role="status" className="rounded-xl bg-warning-soft px-3 py-2 text-xs text-warning-strong">
              Changed since the launch: {started.drift.map((key) => SAAS_SETTING_LABEL[key]).join(", ")}. The missions keep the values frozen at launch; tell a mission in its conversation if it should use the new ones.
            </p>
          ) : null}
          <ol className="divide-y divide-surface-border rounded-xl border border-surface-border">
            {started.steps.map((step, index) => (
              <li key={step.key} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate text-sm text-foreground">
                  <span className="mr-1.5 text-xs tabular-nums text-muted-foreground">{index + 1}.</span>
                  {step.number !== undefined ? (
                    <Link href={`/projects/${slug}/missions/${step.number}`} className="hover:underline">
                      #{step.number} {step.title}
                    </Link>
                  ) : (
                    step.title
                  )}
                </span>
                {step.status ? <StatusBadge status={step.status} /> : <span className="shrink-0 text-[11px] font-semibold text-muted-foreground">Not created yet</span>}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">Get SaaS ready</h3>
              <p className="text-xs text-muted-foreground">
                Freezes the settings above and creates {SAAS_LAUNCH_STEPS.length} missions that turn this prototype into an app anyone can sign up to and pay for. Each one waits for the steps it builds on, and its Product Owner keeps to what the repository still lacks.
              </p>
            </div>
            <ActionButton
              action={launchAction}
              label="Get SaaS ready"
              pendingLabel="Creating missions…"
              variant="primary"
              disabled={view.blockers.length > 0 || !view.project.repository}
              confirm={`Create ${SAAS_LAUNCH_STEPS.length} missions with these settings?`}
              className="shrink-0 whitespace-nowrap"
            />
          </div>
          {view.blockers.length > 0 || !view.project.repository ? (
            <div role="status" className="rounded-xl bg-warning-soft px-3 py-2 text-xs text-warning-strong">
              <p className="font-semibold">Before launching</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {!view.project.repository ? <li>Connect a repository: the missions build the SaaS in it</li> : null}
                {view.blockers.map((blocker) => (
                  <li key={blocker.key}>{blocker.message}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <ol className="list-decimal space-y-0.5 pl-5 text-xs text-muted-foreground">
            {SAAS_LAUNCH_STEPS.map((step) => (
              <li key={step.key}>{step.title}</li>
            ))}
          </ol>
        </>
      )}
      <div>
        <p className="text-xs font-semibold text-foreground">What only you can do</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          {SAAS_OWNER_STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
