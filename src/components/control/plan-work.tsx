import { Card, WorkingDot } from "./ui";

/** What the project waits for on the owner's Claude plan: each result lands on its own screen by itself. */
export function PlanWork({ work }: { work: readonly { label: string; message: string }[] }) {
  if (work.length === 0) return null;
  return (
    <Card>
      <ul role="status" className="divide-y divide-surface-border">
        {work.map((item, index) => (
          <li key={`${item.label}-${index}`} className="flex items-center gap-2 px-5 py-3 text-sm text-accent-strong">
            <WorkingDot />
            <span>
              <span className="font-medium">{item.label}</span> · {item.message}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
