import type { ReactNode } from "react";
import type { FrictionReviewView } from "@/lib/control-plane/service";
import { Card, CardHeader, EmptyState, relativeTime } from "./ui";

/**
 * The /friction page: the Product Owner seat's state, the launch button
 * (`launch`) and the latest review's leads. The launch is offered only when a
 * review can run: usage data to review, no review running, a seat that can.
 */
export function FrictionReviewPanel({ latest, enoughData, running, seat, launch, leadActions, now }: FrictionReviewView & { launch: ReactNode; leadActions?: (reviewId: string, index: number) => ReactNode; now: number }) {
  const blocked = !seat.available ? `The review can't run: ${seat.reason}. Seat a Product Owner on the Agents screen.` : running ? "A friction review is already running." : !enoughData ? "There is not enough usage data yet to review friction." : undefined;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Friction review"
          description={
            seat.available
              ? `${seat.agent} reads where your projects lost time over the last 30 days and proposes 3 to 5 leads for improving Kairen.`
              : `The Product Owner can't run: ${seat.reason}. Seat a Product Owner on the Agents screen.`
          }
          action={blocked ? undefined : launch}
        />
        {blocked && seat.available ? (
          <p className="px-5 pb-4 text-sm text-muted-foreground" role="status" data-field="friction-blocked">
            {blocked}
          </p>
        ) : null}
      </Card>
      <Card>
        <CardHeader title="Latest leads" count={latest?.leads.length} description={latest ? `Reviewed ${relativeTime(latest.createdAt, now)}.` : undefined} />
        {latest ? (
          <ol className="space-y-3 px-5 py-4">
            {latest.leads.map((lead, index) => (
              <li key={`${index}-${lead.title}`} className="rounded-xl border border-surface-border px-4 py-3" data-field="friction-lead">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-muted-foreground">#{index + 1}</span>
                  <span className="text-sm font-semibold text-foreground">{lead.title}</span>
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  <span className="font-semibold text-foreground">Friction observed: </span>
                  {lead.friction}
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs leading-5 text-muted-foreground">
                  {lead.signals.map((signal) => (
                    <li key={signal}>{signal}</li>
                  ))}
                </ul>
                <p className="mt-1 text-xs leading-5 text-foreground">
                  <span className="font-semibold">Proposed improvement: </span>
                  {lead.improvement}
                </p>
                {leadActions ? <div className="mt-3 flex flex-wrap items-center gap-2">{leadActions(latest.id, index)}</div> : null}
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState title="No friction review yet">
            {enoughData ? "Launch it to get 3 to 5 leads, each with the signals it rests on." : "There is not enough usage data yet: use Kairen on your projects for a while, then come back."}
          </EmptyState>
        )}
      </Card>
    </div>
  );
}
