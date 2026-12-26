import Link from "next/link";
import type { Activity, ActivityActor, ActivityTone, AgentRole } from "@/lib/control-plane/domain/types";
import { isRoleActor, RoleAvatar } from "../role-avatar";
import { ACTOR_LABEL, cx, EmptyState, shortRelativeTime } from "../ui";

/** The activity feed. */

/** Who acted, when it is not one of the roles: those show their portrait. */
const ACTOR_MARK: Record<Exclude<ActivityActor, AgentRole>, string> = {
  kairen: "K",
  human: "You",
  github: "GH",
};

const TONE_MARK: Record<ActivityTone, string> = {
  info: "bg-surface-alt text-muted-foreground",
  progress: "bg-accent-soft text-accent-strong",
  success: "bg-success-soft text-success-strong",
  warning: "bg-warning-soft text-warning-strong",
  attention: "bg-danger-soft text-danger-strong",
};

/** The event's tone around a portrait, which has no fill to carry it. */
const TONE_RING: Record<ActivityTone, string> = {
  info: "ring-surface-border",
  progress: "ring-accent",
  success: "ring-success",
  warning: "ring-warning",
  attention: "ring-danger",
};

/** One line per event: who, what, where, when. */
export function CompactActivity({ activity, now }: { activity: Array<Activity & { projectName?: string; projectSlug?: string }>; now: number }) {
  if (activity.length === 0) return <EmptyState title="No activity yet">Agent work, GitHub events and your decisions appear here.</EmptyState>;
  return (
    <ol className="divide-y divide-surface-border">
      {activity.map((entry) => (
        <li key={entry.id} className="flex items-center gap-2.5 px-5 py-2">
          {isRoleActor(entry.actor) ? (
            <RoleAvatar role={entry.actor} size={24} className={cx("h-6 w-6 rounded-full ring-2", TONE_RING[entry.tone])} />
          ) : (
            <span className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[9px] font-bold", TONE_MARK[entry.tone])} aria-hidden="true">
              {ACTOR_MARK[entry.actor]}
            </span>
          )}
          <p className="min-w-0 flex-1 truncate text-[13px] text-foreground" title={`${ACTOR_LABEL[entry.actor]} · ${entry.message}`}>
            <span className="font-semibold">{ACTOR_LABEL[entry.actor]}</span> <span className="text-foreground/90">{entry.message}</span>
          </p>
          {entry.projectSlug ? (
            <Link
              href={entry.missionNumber ? `/projects/${entry.projectSlug}/missions/${entry.missionNumber}` : `/projects/${entry.projectSlug}`}
              className="hidden shrink-0 text-[11px] text-muted-foreground hover:text-foreground hover:underline sm:inline"
            >
              {entry.projectName}
              {entry.missionNumber ? ` #${entry.missionNumber}` : ""}
            </Link>
          ) : null}
          <time dateTime={entry.at} title={new Date(entry.at).toLocaleString("en")} className="w-9 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
            {shortRelativeTime(entry.at, now)}
          </time>
        </li>
      ))}
    </ol>
  );
}
