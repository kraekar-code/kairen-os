import Link from "next/link";
import type { MissionNotice, MissionNoticeId, MissionNoticeTone } from "@/lib/control-plane/mission-notices";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { RoleMentionAvatar } from "./role-avatar";
import { cx, relativeTime } from "./ui";

/**
 * The Mission screen's banners (`lib/control-plane/mission-notices.ts`):
 * who has the mission at this step, why, and what happens next. `actions`
 * puts a button in a banner, by notice id: merging from the merge banner.
 */

const TONE: Record<MissionNoticeTone, { box: string; title: string }> = {
  warning: { box: "border-warning-soft bg-warning-soft/40", title: "text-warning-strong" },
  info: { box: "border-accent/20 bg-accent-soft/40", title: "text-accent-strong" },
  success: { box: "border-success-soft bg-success-soft/40", title: "text-success-strong" },
  neutral: { box: "border-surface-border bg-surface-alt/60", title: "text-foreground" },
};

/** The small portrait of the role a banner names, before its text. */
function Mention({ role }: { role: AgentRole }) {
  return (
    <span className="mr-1.5 inline-block align-[-3px]" data-mention={role}>
      <RoleMentionAvatar role={role} />
    </span>
  );
}

function Asked({ asked }: { asked: NonNullable<MissionNotice["asked"]> }) {
  const list = (
    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs leading-5 text-foreground">
      {asked.items.map((item, index) => (
        <li key={index} className="whitespace-pre-wrap break-words">
          {item}
        </li>
      ))}
    </ul>
  );
  if (!asked.open) {
    return (
      <details className="mt-2">
        <summary className="cursor-pointer text-xs font-medium text-accent-strong">{asked.label}</summary>
        {list}
      </details>
    );
  }
  return (
    <div className="mt-2">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{asked.label}</p>
      {list}
    </div>
  );
}

export function MissionNoticeBanner({ notice, now, action }: { notice: MissionNotice; now: number; action?: React.ReactNode }) {
  const tone = TONE[notice.tone];
  return (
    <div className={cx("rounded-xl border px-5 py-3 text-sm", tone.box)} data-notice={notice.id}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className={cx("font-medium", tone.title)}>
            {notice.mention?.in === "title" ? <Mention role={notice.mention.role} /> : null}
            {notice.title}
            {notice.at ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">· {relativeTime(notice.at, now)}</span> : null}
          </p>
          {notice.body ? (
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {notice.mention?.in === "body" ? <Mention role={notice.mention.role} /> : null}
              {notice.body}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {notice.asked ? <Asked asked={notice.asked} /> : null}
      {notice.link ? (
        <p className="mt-2 text-xs">
          <Link href={notice.link.href} className="font-medium text-accent-strong hover:underline">
            {notice.link.label} →
          </Link>
        </p>
      ) : null}
    </div>
  );
}

export function MissionNotices({ notices, now, actions = {} }: { notices: MissionNotice[]; now: number; actions?: Partial<Record<MissionNoticeId, React.ReactNode>> }) {
  return (
    <>
      {notices.map((notice) => (
        <MissionNoticeBanner key={notice.id} notice={notice} now={now} action={actions[notice.id]} />
      ))}
    </>
  );
}
