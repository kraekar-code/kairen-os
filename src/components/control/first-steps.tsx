import { ButtonLink, cx } from "./ui";

/** The way in for an account that starts from nothing: its key, then its first project. Only the next step has a button. */
export function FirstSteps({ aiKey }: { aiKey: boolean }) {
  const steps = [
    { done: aiKey, title: "Add your AI key", detail: "An Anthropic or OpenAI key: your missions are billed to you, by the provider.", href: "/settings/connection", action: "Add a key" },
    { done: false, title: "Create your first project", detail: "Start with a small repository of yours, with the Kairen GitHub App installed on it. Kairen then helps you set up the Developer in it.", href: "/projects/new", action: "Create a project" },
  ];
  const next = steps.findIndex((step) => !step.done);
  return (
    <ol className="divide-y divide-surface-border">
      {steps.map((step, index) => (
        <li key={step.title} aria-current={index === next ? "step" : undefined} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 gap-3">
            <span aria-hidden="true" className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums", step.done ? "bg-success-soft text-success-strong" : index === next ? "bg-accent-soft text-accent-strong" : "bg-surface-alt text-muted-foreground")}>
              {step.done ? "✓" : index + 1}
            </span>
            <div className="min-w-0">
              <p className={cx("text-sm font-medium", step.done ? "text-muted-foreground" : "text-foreground")}>
                {step.title}
                {step.done ? <span className="sr-only"> (done)</span> : null}
              </p>
              <p className="text-xs text-muted-foreground">{step.detail}</p>
            </div>
          </div>
          {index === next ? (
            <div className="shrink-0">
              <ButtonLink href={step.href} variant="secondary" size="sm">
                {step.action}
              </ButtonLink>
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
