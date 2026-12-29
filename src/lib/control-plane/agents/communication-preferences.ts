import {
  COMMUNICATION_CHANNELS,
  NOTIFICATION_PRIORITIES,
  TELEGRAM_NOTIFICATION_TYPES,
  type CommunicationChannel,
  type CommunicationPreferences,
  type NotificationPriority,
  type PreferredChannel,
  type TelegramNotificationType,
} from "../domain/types";

/** The Communication settings an owner who never saved any has: every channel off, notifications in the app. */
export function defaultCommunicationPreferences(): CommunicationPreferences {
  return {
    channels: { whatsapp: false, sms: false },
    priorityChannels: { critical: "app", important: "app", normal: "app" },
    workingHours: { start: "09:00", end: "18:00", timezone: "UTC" },
    doNotDisturb: false,
  };
}

/** The notification types on Telegram before the owner changes any: the high-signal ones on, the low-signal ones off. */
export function defaultTelegramNotifications(): Record<TelegramNotificationType, boolean> {
  return { mission_blocked: true, correction_limit: true, agent_failure: true, pull_request_closed: true, cost_limit: true, release_ready: true, knowledge_update: true, review_send_back: false, other: false };
}

/** Whether each notification type goes to Telegram: the owner's choice, else its default. */
export function telegramNotificationSettings(preferences: Pick<CommunicationPreferences, "telegramNotifications">): Record<TelegramNotificationType, boolean> {
  return { ...defaultTelegramNotifications(), ...preferences.telegramNotifications };
}

export const TELEGRAM_NOTIFICATION_LABELS: Record<TelegramNotificationType, { label: string; hint: string }> = {
  mission_blocked: { label: "Blocked missions", hint: "A mission stopped and waits for you to unblock it" },
  correction_limit: { label: "Correction limit reached", hint: "QA or review sent a mission back too many times" },
  agent_failure: { label: "Agent failures", hint: "An agent failed and the mission cannot go on" },
  pull_request_closed: { label: "Pull requests closed after several rounds", hint: "A pull request was closed after more than 2 correction rounds" },
  cost_limit: { label: "Cost limit reached", hint: "A mission or project went over its spending limit" },
  release_ready: { label: "Releases ready to ship", hint: "A release waits for your approval" },
  knowledge_update: { label: "Documentation updates", hint: "The Product Owner proposes to update the brief and knowledge after a release" },
  review_send_back: { label: "Pull requests sent back once or twice", hint: "A pull request closed after 2 correction rounds or fewer" },
  other: { label: "All other notifications", hint: "Clarifications, product decisions, merge approvals and the rest" },
};

export const CHANNEL_LABELS: Record<PreferredChannel, string> = { app: "Kairen app", whatsapp: "WhatsApp", sms: "SMS" };
export const PRIORITY_LABELS: Record<NotificationPriority, string> = { critical: "Critical", important: "Important", normal: "Normal" };

export class CommunicationPreferencesError extends Error {
  constructor(message: string, readonly field: string) {
    super(message);
  }
}

const NUMBER_PATTERN = /^\+[1-9]\d{6,14}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A number as typed ("+33 6 12 34 56 78", "+33-6…") in E.164, or null when it is not an international number. */
export function normalizePhoneNumber(input: string): string | null {
  const compact = input.trim().replace(/[\s().-]/g, "");
  return NUMBER_PATTERN.test(compact) ? compact : null;
}

function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Settings as they were saved, in today's shape. Those saved while Veqi could
 * also phone keep a Phone channel: a priority set to it goes to WhatsApp, else
 * SMS, else the Kairen app, as it did when a call was not possible.
 */
export function savedCommunicationPreferences(saved: CommunicationPreferences | undefined): CommunicationPreferences {
  if (!saved) return defaultCommunicationPreferences();
  const { number, channels, priorityChannels, workingHours, doNotDisturb, telegramNotifications } = saved;
  const fallback: PreferredChannel = channels.whatsapp ? "whatsapp" : channels.sms ? "sms" : "app";
  const route = (choice: string): PreferredChannel => (choice === "phone" ? fallback : (choice as PreferredChannel));
  return {
    ...(number ? { number } : {}),
    channels: { whatsapp: channels.whatsapp, sms: channels.sms },
    priorityChannels: { critical: route(priorityChannels.critical), important: route(priorityChannels.important), normal: route(priorityChannels.normal) },
    workingHours,
    doNotDisturb,
    ...(telegramNotifications ? { telegramNotifications } : {}),
  };
}

/** The channel a priority really uses: its choice while that channel is enabled, else the Kairen app. */
export function effectivePriorityChannel(preferences: Pick<CommunicationPreferences, "channels">, choice: PreferredChannel): PreferredChannel {
  return choice === "app" || preferences.channels[choice] ? choice : "app";
}

/**
 * Communication settings as submitted, checked: an E.164 number (or none),
 * booleans, a known channel per priority, `HH:MM` hours with an end after the
 * start while Do Not Disturb is on, a real timezone. Nothing is silently
 * corrected, except what the number allows: until `numberVerified`, no channel
 * is enabled and every priority goes to the Kairen app, and a priority whose
 * channel is disabled falls back to the Kairen app.
 */
export function validateCommunicationPreferences(input: unknown, numberVerified: boolean): CommunicationPreferences {
  if (typeof input !== "object" || input === null) throw new CommunicationPreferencesError("The communication settings are missing", "communication");
  const { number, channels, priorityChannels, workingHours, doNotDisturb } = input as Record<string, unknown>;
  let valid: string | undefined;
  if (typeof number === "string" && number.trim()) {
    const normalized = normalizePhoneNumber(number);
    if (!normalized) throw new CommunicationPreferencesError("Enter the number with its country code, like +33612345678", "number");
    valid = normalized;
  } else if (number !== undefined && number !== null && number !== "") {
    throw new CommunicationPreferencesError("The number must be text", "number");
  }
  if (typeof doNotDisturb !== "boolean") throw new CommunicationPreferencesError("Do Not Disturb must be on or off", "doNotDisturb");
  const enabled = {} as Record<CommunicationChannel, boolean>;
  for (const channel of COMMUNICATION_CHANNELS) {
    const value = (channels as Record<string, unknown> | undefined)?.[channel];
    if (typeof value !== "boolean") throw new CommunicationPreferencesError(`${CHANNEL_LABELS[channel]} must be on or off`, channel);
    enabled[channel] = value && numberVerified;
  }
  const hours = workingHours as { start?: unknown; end?: unknown; timezone?: unknown } | undefined;
  if (typeof hours?.start !== "string" || !TIME_PATTERN.test(hours.start)) throw new CommunicationPreferencesError("Start must be a time like 09:00", "workingHoursStart");
  if (typeof hours.end !== "string" || !TIME_PATTERN.test(hours.end)) throw new CommunicationPreferencesError("End must be a time like 18:00", "workingHoursEnd");
  if (typeof hours.timezone !== "string" || !validTimezone(hours.timezone)) throw new CommunicationPreferencesError("Pick a timezone", "workingHoursTimezone");
  if (doNotDisturb && hours.end <= hours.start) throw new CommunicationPreferencesError("The end of the working hours must be after the start for Do Not Disturb", "workingHoursEnd");
  const routes = {} as Record<NotificationPriority, PreferredChannel>;
  for (const priority of NOTIFICATION_PRIORITIES) {
    const value = (priorityChannels as Record<string, unknown> | undefined)?.[priority];
    if (typeof value !== "string" || (value !== "app" && !(COMMUNICATION_CHANNELS as readonly string[]).includes(value))) {
      throw new CommunicationPreferencesError(`Pick a channel for ${PRIORITY_LABELS[priority].toLowerCase()} notifications`, priority);
    }
    routes[priority] = effectivePriorityChannel({ channels: enabled }, value as PreferredChannel);
  }
  const { telegramNotifications } = input as Record<string, unknown>;
  let telegram: Record<TelegramNotificationType, boolean> | undefined;
  if (telegramNotifications !== undefined) {
    if (typeof telegramNotifications !== "object" || telegramNotifications === null) throw new CommunicationPreferencesError("The Telegram notifications must be on or off", "telegramNotifications");
    telegram = defaultTelegramNotifications();
    for (const type of TELEGRAM_NOTIFICATION_TYPES) {
      const value = (telegramNotifications as Record<string, unknown>)[type];
      if (value === undefined) continue;
      if (typeof value !== "boolean") throw new CommunicationPreferencesError(`${TELEGRAM_NOTIFICATION_LABELS[type].label} must be on or off`, `telegram:${type}`);
      telegram[type] = value;
    }
  }
  return {
    ...(valid ? { number: valid } : {}),
    channels: enabled,
    priorityChannels: routes,
    workingHours: { start: hours.start, end: hours.end, timezone: hours.timezone },
    doNotDisturb,
    ...(telegram ? { telegramNotifications: telegram } : {}),
  };
}
