import type { ReactNode } from "react";
import { CLAUDE_APP_URL, type SetupInspection } from "@/lib/control-plane/github/setup-check";
import { RUNS_ON_VARIABLE } from "@/lib/control-plane/github/developer-setup";
import type { ActionState } from "./action-state";
import { ActionButton } from "./forms";
import { buttonClass, ButtonLink, Card, cx, relativeTime, StatusToneBadge, WorkingDot, type StatusTone } from "./ui";

type SetupAction = () => Promise<ActionState | void>;

type StepId = "workflow" | "app" | "secret" | "check";
type StepState = "done" | "todo" | "failed" | "running" | "unknown";

const BADGES: Record<StepState, { tone: StatusTone; label: string }> = {
  done: { tone: "success", label: "Done" },
  todo: { tone: "pending", label: "To do" },
  failed: { tone: "failed", label: "To fix" },
  running: { tone: "in_progress", label: "Running" },
  unknown: { tone: "pending", label: "Not checked" },
};

/** Where each step stands. The Claude App cannot be seen from Kairen: only the check settles it. */
export function setupSteps({ workflow, secret, check }: SetupInspection): Record<StepId, StepState> {
  const refused = check.status === "failed" ? check.cause : undefined;
  return {
    workflow: workflow.status === "own" ? (workflow.problem ? "failed" : "done") : workflow.status === "installed" ? "done" : "todo",
    app: check.status === "passed" ? "done" : refused === "app" ? "failed" : "unknown",
    secret: secret.status === "missing" ? "todo" : refused === "secret" ? "failed" : secret.status === "present" ? "done" : "unknown",
    check: check.status === "passed" ? "done" : check.status === "failed" ? "failed" : check.status === "running" ? "running" : check.status === "unavailable" ? "unknown" : "todo",
  };
}

/** The one step to do now, which carries the screen's only primary button. */
export function nextStep(steps: Record<StepId, StepState>): StepId | undefined {
  const open = (id: StepId) => steps[id] === "todo" || steps[id] === "failed";
  if (steps.check === "running") return undefined;
  return (["workflow", "app", "secret", "check"] as const).find(open);
}

function Code({ children }: { children: ReactNode }) {
  return <code className="break-all rounded bg-surface-alt px-1.5 py-0.5 font-mono text-xs">{children}</code>;
}

function Step({ number, title, state, children, action }: { number: number; title: string; state: StepState; children: ReactNode; action?: ReactNode }) {
  const badge = BADGES[state];
  return (
    <li className="flex gap-4 px-5 py-4">
      <span aria-hidden="true" className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums", state === "done" ? "bg-success-soft text-success-strong" : "bg-surface-alt text-foreground")}>
        {state === "done" ? "✓" : number}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          <StatusToneBadge tone={badge.tone}>{badge.label}</StatusToneBadge>
        </div>
        <div className="space-y-1.5 text-sm text-muted-foreground">{children}</div>
        {action ? <div className="pt-1">{action}</div> : null}
      </div>
    </li>
  );
}

/** Whose machines run Claude Code: GitHub's unless the repository names another provider's. */
function MachineChoice({ own, variablesUrl }: { own: boolean; variablesUrl: string }) {
  return (
    <Card>
      <details className="group" data-field="machine-choice">
        <summary className="cursor-pointer px-5 py-4 text-sm font-semibold text-foreground hover:bg-surface-alt">Avoid a large GitHub bill (optional)</summary>
        <div className="space-y-2.5 border-t border-surface-border px-5 py-4 text-sm text-muted-foreground">
          <p>Claude Code runs on GitHub&apos;s machines. On a private repository, each run uses your account&apos;s free Actions minutes, then GitHub bills the rest. Set a budget in GitHub&apos;s billing settings to cap it.</p>
          <p>
            Other providers, such as{" "}
            <a href="https://www.ubicloud.com/use-cases/github-actions" target="_blank" rel="noreferrer" className="font-medium text-accent-strong hover:underline">
              Ubicloud
            </a>
            , rent machines for less. Create an account there, connect this repository, then{" "}
            {own ? (
              <>
                put the machine&apos;s name in your workflow&apos;s <Code>runs-on</Code>.
              </>
            ) : (
              <>
                add a variable named <Code>{RUNS_ON_VARIABLE}</Code> holding the machine&apos;s name, for example <Code>ubicloud-standard-2</Code>.
              </>
            )}
          </p>
          <p>That provider&apos;s machines then see your code and your Anthropic key while Claude Code works. Choose one that gives every run a fresh machine.</p>
          <p>Run the check again afterwards. If it never starts, the name is wrong or the provider is not connected. Your project&apos;s own tests keep the machines their workflow names.</p>
          {own ? null : (
            <a href={variablesUrl} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}>
              Add the variable on GitHub
            </a>
          )}
        </div>
      </details>
    </Card>
  );
}

/** The guided setup of Claude Code in the project's own repository: four steps, the last one a real try. */
export function DeveloperSetupGuide({ inspection, slug, variablesUrl, installAction, checkAction }: { inspection: SetupInspection; slug: string; variablesUrl: string; installAction: SetupAction; checkAction: SetupAction }) {
  const { workflow, secret, check, ready } = inspection;
  const steps = setupSteps(inspection);
  const next = nextStep(steps);
  const variant = (id: StepId) => (next === id ? "primary" : "secondary");
  const link = (id: StepId, href: string, label: string) => (
    <a href={href} target="_blank" rel="noreferrer" className={buttonClass(variant(id), "sm")}>
      {label}
    </a>
  );
  const blocked = steps.workflow === "todo" || steps.workflow === "failed" || steps.secret === "todo";
  return (
    <div className="space-y-4">
      {ready ? (
        <div role="status" className="flex flex-col gap-3 rounded-xl bg-success-soft px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-success-strong">{check.status === "passed" ? `Claude Code answered in this repository ${relativeTime(check.at)}.` : secret.status === "present" ? "The workflow and its key are in place." : "The workflow is in place. Kairen cannot see its key."} You can start a mission.</p>
          <ButtonLink href={`/projects/${slug}`} variant="primary" size="sm">
            Go to the project
          </ButtonLink>
        </div>
      ) : null}
      <Card>
        <ol className="divide-y divide-surface-border">
          <Step
            number={1}
            title="Kairen's workflow"
            state={steps.workflow}
            action={workflow.status === "missing" || workflow.status === "outdated" ? <ActionButton action={installAction} label={workflow.status === "outdated" ? "Update the workflow" : "Add the workflow"} pendingLabel="Writing…" variant={variant("workflow")} size="sm" /> : undefined}
          >
            {workflow.status === "own" ? (
              <>
                <p>
                  The repository has its own: <Code>{workflow.path}</Code>. Kairen leaves it as it is.
                </p>
                {workflow.problem ? <p className="text-danger-strong">{workflow.problem}</p> : null}
              </>
            ) : (
              <p>
                <Code>{workflow.path ?? ".github/workflows/claude.yml"}</Code> starts Claude Code when Kairen hands it a mission. Kairen writes it for you.
              </p>
            )}
          </Step>
          <Step number={2} title="Install the Claude GitHub App" state={steps.app} action={steps.app === "done" ? undefined : link("app", CLAUDE_APP_URL, "Install on GitHub")}>
            <p>Made by Anthropic, it lets Claude Code push its branch and open the pull request. Choose this repository when GitHub asks.</p>
            {steps.app === "unknown" && workflow.status !== "own" ? <p>Kairen cannot see whether it is installed: the check below tells.</p> : null}
          </Step>
          <Step number={3} title="Add your Anthropic API key to the repository" state={steps.secret} action={steps.secret === "done" ? undefined : link("secret", secret.url, "Add the secret on GitHub")}>
            {workflow.status === "own" && secret.names.length === 0 ? <p>Your workflow reads its credentials in a way Kairen cannot follow: check them there.</p> : <p>
              Name the secret {secret.names.length > 0 ? secret.names.map((name, index) => <span key={name}>{index > 0 ? " or " : ""}<Code>{name}</Code></span>) : <Code>ANTHROPIC_API_KEY</Code>} and paste the key on GitHub, not here. Kairen sees that it exists, never what it holds.
            </p>}
            <p>
              Claude Code spends on this key. Give it{" "}
              <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer" className="font-medium text-accent-strong hover:underline">
                a key of its own
              </a>
              , in a workspace with a spending limit.
            </p>
            {steps.secret === "unknown" && workflow.status !== "own" ? <p>Kairen cannot see this repository&apos;s secrets: the check below tells.</p> : null}
          </Step>
          <Step
            number={4}
            title="Check that it works"
            state={steps.check}
            action={
              check.status === "unavailable" || check.status === "running" ? undefined : (
                <ActionButton action={checkAction} label={check.status === "never" ? "Run the check" : "Run it again"} pendingLabel="Starting…" variant={ready ? "secondary" : variant("check")} size="sm" disabled={blocked} />
              )
            }
          >
            <p>Kairen starts Claude Code once in the repository, for one short answer. It takes about a minute and costs a few cents at most, on your key.</p>
            {check.status === "running" ? (
              <p role="status" className="flex items-center gap-2 text-foreground">
                <WorkingDot /> Claude Code is starting on GitHub…
              </p>
            ) : null}
            {check.status === "failed" || check.status === "unavailable" ? <p role="status" className={check.status === "failed" ? "text-danger-strong" : undefined}>{check.reason}</p> : null}
            {"url" in check ? (
              <p className="text-xs">
                {relativeTime(check.at)} ·{" "}
                <a href={check.url} target="_blank" rel="noreferrer" className="font-medium text-accent-strong hover:underline">
                  Open the run on GitHub
                </a>
              </p>
            ) : null}
          </Step>
        </ol>
      </Card>
      <MachineChoice own={workflow.status === "own"} variablesUrl={variablesUrl} />
    </div>
  );
}
