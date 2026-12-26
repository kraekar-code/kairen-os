"use client";

import { startTransition, useEffect, useState } from "react";
import type { ActionState } from "./action-state";
import { CHANNEL_LABELS, effectivePriorityChannel, PRIORITY_LABELS, TELEGRAM_NOTIFICATION_LABELS, telegramNotificationSettings } from "@/lib/control-plane/agents/communication-preferences";
import { COMMUNICATION_CHANNELS, NOTIFICATION_PRIORITIES, TELEGRAM_NOTIFICATION_TYPES, type CommunicationChannel, type CommunicationPreferences, type NotificationPriority, type PreferredChannel } from "@/lib/control-plane/domain/types";
import { useFormActionState } from "./forms";
import { buttonClass, Card, CardHeader, cx } from "./ui";

export type NumberStatus = "not_connected" | "pending" | "verified";

const STATUS: Record<NumberStatus, { label: string; tone: string }> = {
  not_connected: { label: "Not connected", tone: "bg-surface-alt text-muted-foreground" },
  pending: { label: "Pending", tone: "bg-warning-soft text-warning-strong" },
  verified: { label: "Verified", tone: "bg-success-soft text-success-strong" },
};

const CHANNEL_STATUS: Record<CommunicationChannel, string> = {
  whatsapp: "Messages and voice notes on WhatsApp",
  sms: "Text messages, as a fallback for important notifications",
  phone: "Calls to your number",
};

const TIMEZONES = ["UTC", "Europe/Paris", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Tokyo", "Asia/Singapore", "Australia/Sydney"];

const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft";
const TOGGLE = "h-4 w-4 accent-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11";

/** One toggle row: the PushToggle checkbox pattern, a name, a status line and, while disabled, why. */
function ToggleRow({ name, label, hint, checked, onChange, disabled, note }: { name: string; label: string; hint: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; note?: string }) {
  return (
    <li className={cx("flex items-start gap-3 px-5 py-3", disabled && "opacity-80")}>
      <input id={name} name={name} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className={cx("mt-0.5", TOGGLE)} />
      <label htmlFor={name} className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="block text-xs text-muted-foreground">{note ?? hint}</span>
      </label>
    </li>
  );
}

/**
 * Veqi's Communication settings: the connected number, the channels, a channel
 * per notification priority, working hours with Do Not Disturb and the
 * permission for proactive calls, saved together at the team revision they
 * were read at. Settings only: nothing here sends a message. A stale save
 * keeps the edits on screen under a conflict banner.
 */
export function CommunicationSettings({ action, preferences, numberStatus, revision }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; preferences: CommunicationPreferences; numberStatus: NumberStatus; revision: number }) {
  const { state, formAction, pending } = useFormActionState(action);
  // "Connect" saves the number alone, "Save changes" everything: the intent rides in the form data, not in a submit button's name, so Enter in any field saves.
  const submit = (form: HTMLFormElement, intent: "save" | "connect") => {
    const data = new FormData(form);
    data.set("intent", intent);
    startTransition(() => formAction(data));
  };
  const [number, setNumber] = useState(preferences.number ?? "");
  const [channels, setChannels] = useState(preferences.channels);
  const [routes, setRoutes] = useState(preferences.priorityChannels);
  const [hours, setHours] = useState(preferences.workingHours);
  const [dnd, setDnd] = useState(preferences.doNotDisturb);
  const [calls, setCalls] = useState(preferences.proactiveCalls);
  const [telegram, setTelegram] = useState(() => telegramNotificationSettings(preferences));
  const [dismissed, setDismissed] = useState<ActionState | null>(null);
  const [savedHidden, setSavedHidden] = useState<ActionState | null>(null);
  const savedShown = state.ok && savedHidden !== state;

  // The "Saved" confirmation hides itself after a few seconds.
  useEffect(() => {
    if (!state.ok) return;
    const timer = setTimeout(() => setSavedHidden(state), 3000);
    return () => clearTimeout(timer);
  }, [state]);

  const verified = numberStatus === "verified";
  const status = STATUS[numberStatus];
  const timezones = TIMEZONES.includes(hours.timezone) ? TIMEZONES : [hours.timezone, ...TIMEZONES];
  const dndInvalid = dnd && hours.end <= hours.start;
  const serverError = (...fields: string[]) => (state.error && state.field && fields.includes(state.field) ? state.error : undefined);
  const numberError = serverError("number");
  const hoursError = dndInvalid ? "The end of the working hours must be after the start for Do Not Disturb" : serverError("workingHoursStart", "workingHoursEnd", "workingHoursTimezone");
  const generalError = state.error && !state.conflict && !numberError && !serverError("workingHoursStart", "workingHoursEnd", "workingHoursTimezone") ? state.error : undefined;
  const enabled = COMMUNICATION_CHANNELS.filter((channel) => channels[channel] && verified);
  const showConflict = state.conflict && dismissed !== state;

  return (
    <form
      action={formAction}
      onSubmit={(event) => {
        event.preventDefault();
        if (!dndInvalid) submit(event.currentTarget, "save");
      }}
      className="space-y-5" data-field="communication-settings">
      <input type="hidden" name="revision" value={revision} />
      {showConflict ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-strong">
          <p>These settings changed elsewhere and must be reloaded. Your edits below are not saved.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => window.location.reload()} className={buttonClass("secondary", "sm")}>
              Reload
            </button>
            <button type="button" onClick={() => setDismissed(state)} className={buttonClass("secondary", "sm")} aria-label="Dismiss">
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <Card>
        <CardHeader title="Connected number" description="The WhatsApp / phone number Veqi reaches you on" />
        <div className="space-y-2 px-5 py-4">
          <label htmlFor="communication-number" className="block text-xs font-medium text-muted-foreground">
            WhatsApp / phone number
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="communication-number" name="number" type="tel" value={number} onChange={(event) => setNumber(event.target.value)} aria-invalid={numberError ? true : undefined} className={cx(FIELD, "max-w-xs")} />
            <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold", status.tone)}>{status.label}</span>
            <button type="button" onClick={(event) => event.currentTarget.form && submit(event.currentTarget.form, "connect")} disabled={pending || !number.trim()} className={buttonClass("secondary", "sm")}>
              {preferences.number ? "Change number" : "Connect"}
            </button>
          </div>
          {numberError ? <p className="rounded-lg bg-danger-soft px-2.5 py-1.5 text-xs text-danger-strong">{numberError}</p> : null}
          {numberStatus === "pending" ? <p className="text-xs text-muted-foreground">Waiting for the number to be verified: message Veqi from it on WhatsApp.</p> : null}
        </div>
      </Card>

      <Card>
        <CardHeader title="Channels" description="Each channel is enabled on its own" />
        <ul className="divide-y divide-surface-border">
          {COMMUNICATION_CHANNELS.map((channel) => (
            <ToggleRow
              key={channel}
              name={`channel:${channel}`}
              label={CHANNEL_LABELS[channel]}
              hint={CHANNEL_STATUS[channel]}
              checked={channels[channel] && verified}
              disabled={!verified}
              note={verified ? undefined : "Connect a verified number to enable this channel"}
              onChange={(checked) => setChannels((current) => ({ ...current, [channel]: checked }))}
            />
          ))}
        </ul>
      </Card>

      <Card>
        <CardHeader title="Preferred channel per notification priority" description="Only enabled channels are offered; the Kairen app is always available" />
        <ul className="divide-y divide-surface-border lg:grid lg:grid-cols-2 lg:divide-y-0">
          {NOTIFICATION_PRIORITIES.map((priority: NotificationPriority) => {
            const choice = routes[priority];
            const effective = effectivePriorityChannel({ channels: { ...channels, whatsapp: channels.whatsapp && verified, sms: channels.sms && verified, phone: channels.phone && verified } }, choice);
            const options: PreferredChannel[] = [...enabled, "app"];
            return (
              <li key={priority} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                <div>
                  <label htmlFor={`priority:${priority}`} className="text-sm font-medium text-foreground">
                    {PRIORITY_LABELS[priority]}
                  </label>
                  {effective !== choice ? <p className="text-xs text-muted-foreground">{CHANNEL_LABELS[choice]} is disabled: this priority uses the Kairen app.</p> : null}
                </div>
                <select id={`priority:${priority}`} name={`priority:${priority}`} aria-label={`Preferred channel for ${PRIORITY_LABELS[priority].toLowerCase()} notifications`} value={effective} onChange={(event) => setRoutes((current) => ({ ...current, [priority]: event.target.value as PreferredChannel }))} className={cx(FIELD, "w-auto min-w-40")}>
                  {options.map((option) => (
                    <option key={option} value={option}>
                      {CHANNEL_LABELS[option]}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
      </Card>

      <Card>
        <CardHeader title="Working hours & Do Not Disturb" description="When Veqi may reach you" />
        <div className="grid gap-3 px-5 py-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="communication-start" className="mb-1 block text-xs font-medium text-muted-foreground">
              Start
            </label>
            <input id="communication-start" name="start" type="time" value={hours.start} onChange={(event) => setHours((current) => ({ ...current, start: event.target.value }))} className={FIELD} />
          </div>
          <div>
            <label htmlFor="communication-end" className="mb-1 block text-xs font-medium text-muted-foreground">
              End
            </label>
            <input id="communication-end" name="end" type="time" value={hours.end} onChange={(event) => setHours((current) => ({ ...current, end: event.target.value }))} aria-invalid={hoursError ? true : undefined} className={FIELD} />
          </div>
          <div>
            <label htmlFor="communication-timezone" className="mb-1 block text-xs font-medium text-muted-foreground">
              Timezone
            </label>
            <select id="communication-timezone" name="timezone" value={hours.timezone} onChange={(event) => setHours((current) => ({ ...current, timezone: event.target.value }))} className={FIELD}>
              {timezones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </div>
          {hoursError ? (
            <p role="alert" className="text-xs text-danger-strong sm:col-span-2 lg:col-span-3">
              {hoursError}
            </p>
          ) : null}
        </div>
        <ul className="border-t border-surface-border">
          <ToggleRow name="doNotDisturb" label="Do not disturb outside working hours" hint="Veqi stays quiet outside these hours" checked={dnd} onChange={setDnd} />
        </ul>
      </Card>

      <Card>
        <CardHeader title="Proactive calls" />
        <ul>
          <ToggleRow name="proactiveCalls" label="Allow Veqi to call me when something urgent needs attention" hint="Veqi may place a phone call, within your working hours, when a critical issue needs you, such as a blocked mission or a failed release. Off, he never calls first." checked={calls} onChange={setCalls} />
        </ul>
      </Card>

      <Card>
        <CardHeader
          title="Telegram push notifications"
          description="What Veqi sends to the Telegram accounts you linked, with the same buttons as here. The bell keeps the one Kairen copy."
          action={
            <button type="button" onClick={() => setTelegram(Object.fromEntries(TELEGRAM_NOTIFICATION_TYPES.map((type) => [type, true])) as typeof telegram)} disabled={TELEGRAM_NOTIFICATION_TYPES.every((type) => telegram[type])} className={buttonClass("secondary", "sm")}>
              Send all
            </button>
          }
        />
        <ul className="divide-y divide-surface-border">
          {TELEGRAM_NOTIFICATION_TYPES.map((type) => (
            <ToggleRow key={type} name={`telegram:${type}`} label={TELEGRAM_NOTIFICATION_LABELS[type].label} hint={TELEGRAM_NOTIFICATION_LABELS[type].hint} checked={telegram[type]} onChange={(checked) => setTelegram((current) => ({ ...current, [type]: checked }))} />
          ))}
        </ul>
      </Card>

      <div className="flex flex-wrap items-center justify-end gap-3">
        {generalError ? (
          <p role="alert" className="text-xs text-danger-strong">
            {generalError}
          </p>
        ) : null}
        {savedShown ? (
          <p role="status" className="rounded-full bg-success-soft px-2.5 py-1 text-xs font-medium text-success-strong">
            Saved
          </p>
        ) : null}
        <button type="submit" disabled={pending || dndInvalid} className={buttonClass("primary", "md")}>
          {pending ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}
