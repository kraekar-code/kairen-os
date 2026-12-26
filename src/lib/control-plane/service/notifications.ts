import { errorMessage } from "@/lib/error-message";
import { autoApplyDocUpdatesEnabled } from "@/lib/feature-flags";
import { type AttentionItem, attentionItems } from "../attention";
import { dispatchProactiveNotifications } from "../channels/escalation";
import { dispatchTelegramNotifications } from "../channels/telegram-notifications";
import { type Mission, MISSION_STATUSES, type Notification, type UsageOutcome, type UsageTarget } from "../domain/types";
import { listNotifications, markResolvedNotificationsRead, type NotificationList, syncNotifications } from "../notifications";
import { PlanPendingError } from "../plan-tasks";
import { isPushServiceUrl, pushNotifications } from "../push";
import { ReleaseService } from "./releases";
import { PLAN_COMMANDS, type PlanCommand, ValidationError } from "./shared";

/**
 * A page view advances its project at most this often (per instance): open
 * screens re-render every few seconds, and each pass reads the whole project
 * and syncs it, which kept the database busy for as long as a tab was open.
 * Commands still advance right away (`advance`).
 */
const HEARTBEAT_INTERVAL_MS = 15_000;

/** The missions the notification sync reads in bulk: every status but the finished ones. */
const NOTIFICATION_MISSION_STATUSES = MISSION_STATUSES.filter((status) => status !== "released" && status !== "cancelled");

/** The finished service: every area above, plus notifications, usage events and the advances they follow. */
export class ControlService extends ReleaseService {
  protected async resumeCommand(name: PlanCommand, args: (string | number | null)[]): Promise<void> {
    try {
      await (this[name] as (...args: unknown[]) => Promise<unknown>)(...args.map((arg) => arg ?? undefined));
    } catch (error) {
      if (error instanceof PlanPendingError) return;
      const message = errorMessage(error);
      this.logger?.log("warn", "control.plan_command_failed", { command: name, message });
      const [ownerId, slug, number] = args;
      if (typeof slug !== "string") return;
      const project = await this.project(String(ownerId), slug);
      await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "kairen", message: `${PLAN_COMMANDS[name]} failed: ${message}`, tone: "warning", at: this.now() });
      if (typeof number === "number") await this.orchestrator.explorations.notice(project, number, message);
    }
  }

  /** Background work after a command: sync and advance. */
  async advance(projectId: string, options: { forceSync?: boolean } = {}): Promise<void> {
    await this.orchestrator.advanceProject(projectId, options);
    await this.syncNotifications(projectId);
  }

  /** Stores a notification for each new Needs your attention item of the project. A failure is logged, never thrown: it must not stop the advance. */
  async syncNotifications(projectId: string): Promise<Notification[]> {
    try {
      const project = await this.store.getProject(projectId);
      if (!project || project.status !== "active") return [];
      const [openMissions, allDecisions, mergePlan, unread] = await Promise.all([
        this.store.listMissionsInStatuses(projectId, NOTIFICATION_MISSION_STATUSES),
        this.store.listDecisions([projectId]),
        this.orchestrator.mergePlan(project),
        this.store.listUnreadNotifications(project.ownerId),
      ]);
      const openDecisions = allDecisions.filter((decision) => decision.status === "open");
      // Released and cancelled missions are not read in bulk: only those an open decision, the suspension or an unread notification still names.
      const loaded = new Set(openMissions.map((mission) => mission.id));
      const named = new Set<string>();
      for (const decision of openDecisions) if (decision.missionId) named.add(decision.missionId);
      if (project.autopilot?.suspended?.missionId) named.add(project.autopilot.suspended.missionId);
      for (const notification of unread) {
        const missionId = /^(?:blocked|merge|queue):(.+)$/.exec(notification.itemKey)?.[1];
        if (missionId) named.add(missionId);
      }
      const others = await Promise.all([...named].filter((id) => !loaded.has(id)).map((id) => this.store.getMission(id)));
      const missions = [...openMissions, ...others.filter((mission): mission is Mission => mission?.projectId === projectId)];
      const items = attentionItems({ slug: project.slug, missions, openDecisions, mergePlan, mergePolicy: project.settings.mergePolicy, autopilot: project.autopilot, now: this.now(), autoApplyDocUpdates: autoApplyDocUpdatesEnabled() });
      const candidateKeys = [
        ...allDecisions.map((decision) => `decision:${decision.id}`),
        ...missions.flatMap((mission) => [`blocked:${mission.id}`, `merge:${mission.id}`, `queue:${mission.id}`]),
      ];
      await markResolvedNotificationsRead(this.store, project.ownerId, candidateKeys, items, this.now());
      const added = await syncNotifications({ store: this.store, ownerId: project.ownerId, items, now: this.now(), newId: this.newId });
      await pushNotifications({ store: this.store, sender: this.push?.sender, notifications: added, items, logger: this.logger });
      if (this.proactive) await this.dispatchProactive(project.ownerId, items);
      if (this.telegram) await this.dispatchTelegram(project.ownerId, items);
      return added;
    } catch (error) {
      this.logger?.log("error", "control.notifications_sync_failed", { projectId, message: errorMessage(error) });
      return [];
    }
  }

  /**
   * Sends the owner's unread notifications of these items on WhatsApp or SMS
   * as their Communication settings say (`channels/escalation.ts`), only with
   * a verified number: new ones, and those held earlier by Do Not Disturb
   * whose window has opened. A failure is logged, never thrown.
   */
  private async dispatchProactive(ownerId: string, items: readonly AttentionItem[]): Promise<void> {
    if (!this.proactive) return;
    try {
      const { preferences, numberStatus } = await this.communicationSettings(ownerId);
      if (numberStatus !== "verified") return;
      const notifications = await this.store.listNotifications(ownerId, { limit: 100 });
      const outcomes = await dispatchProactiveNotifications({ store: this.store, senders: this.proactive.senders, preferences, notifications, items, now: new Date(this.now()), baseUrl: this.proactive.baseUrl, logger: this.logger });
      for (const outcome of outcomes) {
        if (outcome.status === "sent") this.logger?.log("info", "channels.proactive_sent", { ownerId, notificationId: outcome.notificationId, channel: outcome.channel, attempts: outcome.attempts.join(",") });
        else if (outcome.status === "failed") this.logger?.log("warn", "channels.proactive_undelivered", { ownerId, notificationId: outcome.notificationId, attempts: outcome.attempts.join(",") });
      }
    } catch (error) {
      this.logger?.log("error", "channels.proactive_dispatch_failed", { ownerId, message: errorMessage(error) });
    }
  }

  /**
   * Sends the owner's unread notifications of these items to their linked
   * Telegram accounts, for the types their Communication settings route
   * there (`channels/telegram-notifications.ts`). No notification is stored
   * for it: the bell shows the one web copy. While the owner is using Kairen
   * on the web (`recordOwnerActivity`), the sends are held for a later sync.
   * A failure is logged, never thrown.
   */
  private async dispatchTelegram(ownerId: string, items: readonly AttentionItem[]): Promise<void> {
    if (!this.telegram) return;
    try {
      const accounts = await this.store.listChannelNumbers(ownerId, "telegram");
      if (accounts.length === 0) return;
      const [{ preferences }, notifications, ownerLastActiveAt] = await Promise.all([
        this.communicationSettings(ownerId),
        this.store.listNotifications(ownerId, { limit: 100 }),
        this.store.getOwnerLastActiveAt(ownerId),
      ]);
      const outcomes = await dispatchTelegramNotifications({
        store: this.store,
        sender: this.telegram.sender,
        chatIds: accounts.map((account) => account.address),
        preferences,
        notifications,
        items,
        now: new Date(this.now()),
        ownerLastActiveAt,
        baseUrl: this.telegram.baseUrl,
        logger: this.logger,
      });
      for (const outcome of outcomes) {
        if (outcome.status === "sent") this.logger?.log("info", "channels.telegram_notification_sent", { ownerId, notificationId: outcome.notificationId, chats: outcome.chats.length });
        else if (outcome.status === "failed") this.logger?.log("warn", "channels.telegram_notification_undelivered", { ownerId, notificationId: outcome.notificationId });
      }
    } catch (error) {
      this.logger?.log("error", "channels.telegram_dispatch_failed", { ownerId, message: errorMessage(error) });
    }
  }

  /** The VAPID public key the browser subscribes with; undefined when push is not configured. */
  pushPublicKey(): string | undefined {
    return this.push?.publicKey;
  }

  /** Stores (or replaces) the owner's browser subscription. Without VAPID configuration it stores nothing. */
  async subscribePush(ownerId: string, subscription: { endpoint: string; p256dh: string; auth: string }): Promise<boolean> {
    if (!this.push) return false;
    const { endpoint, p256dh, auth } = subscription;
    if (!endpoint || !p256dh || !auth) throw new ValidationError("The push subscription is incomplete", "subscription");
    if (this.repositoryAccess && !isPushServiceUrl(endpoint)) throw new ValidationError("This browser's push service is not supported", "subscription");
    await this.store.savePushSubscription({ id: this.newId(), ownerId, endpoint, p256dh, auth, createdAt: this.now() });
    return true;
  }

  /** Whether the endpoint is stored for this owner (a browser subscription is shared by every account of the browser). */
  async hasPushSubscription(ownerId: string, endpoint: string): Promise<boolean> {
    if (!this.push) return false;
    return (await this.store.listPushSubscriptions(ownerId)).some((subscription) => subscription.endpoint === endpoint);
  }

  /** Removes the owner's subscription for the endpoint. */
  async unsubscribePush(ownerId: string, endpoint: string): Promise<boolean> {
    return this.store.deletePushSubscription(ownerId, endpoint);
  }

  /** The owner's notifications, newest first, and how many are unread. */
  async notifications(ownerId: string, options: { limit?: number } = {}): Promise<NotificationList> {
    return listNotifications(this.store, ownerId, options);
  }

  /**
   * Each project's attention items (by slug), for Veqi's opening message in
   * the Assistant dock: computed with attentionItems() from the stored state,
   * as syncNotifications does, never by a model. A project whose read fails
   * is left out (no such message) and logged.
   */
  async attentionByProject(ownerId: string): Promise<Record<string, AttentionItem[]>> {
    const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived");
    const entries = await Promise.all(
      projects.map(async (project): Promise<[string, AttentionItem[]] | null> => {
        try {
          const reading = this.store.listMissions(project.id);
          const [missions, openDecisions, mergePlan] = await Promise.all([
            reading,
            this.store.listDecisions([project.id], { status: "open" }),
            reading.then((known) => this.orchestrator.mergePlan(project, known)),
          ]);
          return [project.slug, attentionItems({ slug: project.slug, missions, openDecisions, mergePlan, mergePolicy: project.settings.mergePolicy, autopilot: project.autopilot, now: this.now(), autoApplyDocUpdates: autoApplyDocUpdatesEnabled() })];
        } catch (error) {
          this.logger?.log("warn", "control.attention_read_failed", { projectId: project.id, message: errorMessage(error) });
          return null;
        }
      }),
    );
    return Object.fromEntries(entries.filter((entry) => entry !== null));
  }

  async unreadNotificationCount(ownerId: string): Promise<number> {
    return this.store.countUnreadNotifications(ownerId);
  }

  /** Whether the notification was unread and the owner's. */
  async markNotificationRead(ownerId: string, id: string): Promise<boolean> {
    return this.store.markNotificationRead(ownerId, id, this.now());
  }

  /** Returns how many notifications it marked. */
  async markAllNotificationsRead(ownerId: string): Promise<number> {
    return this.store.markAllNotificationsRead(ownerId, this.now());
  }

  /**
   * Journals one Server Action call for its owner. Takes ids, field names and
   * error kinds only. The project is found from the slug, or from the decision;
   * a failing write is logged and swallowed: the journal never breaks an action.
   */
  async recordUsageEvent(ownerId: string, call: { action: string; target: UsageTarget; outcome: UsageOutcome; durationMs: number }): Promise<void> {
    try {
      const { projectSlug, decisionId } = call.target;
      let projectId: string | undefined;
      if (projectSlug) projectId = (await this.store.getProjectBySlug(ownerId, projectSlug))?.id;
      else if (decisionId) {
        const project = await this.store.getDecision(decisionId).then((decision) => (decision ? this.store.getProject(decision.projectId) : undefined));
        if (project?.ownerId === ownerId) projectId = project.id;
      }
      await this.store.appendUsageEvent({
        id: this.newId(),
        ownerId,
        ...(projectId ? { projectId } : {}),
        action: call.action,
        target: call.target,
        outcome: call.outcome,
        durationMs: Math.max(0, Math.round(call.durationMs)),
        createdAt: this.now(),
      });
    } catch (error) {
      this.logger?.log("error", "control.usage_event_failed", { action: call.action, message: errorMessage(error) });
    }
  }

  /**
   * Background work after a page view: `advance`, unless this project was
   * already advanced on a page view less than `HEARTBEAT_INTERVAL_MS` ago.
   * Returns whether it ran.
   */
  async heartbeat(projectId: string): Promise<boolean> {
    const nowMs = Date.parse(this.now());
    const last = this.heartbeats.get(projectId);
    if (last !== undefined && nowMs - last < HEARTBEAT_INTERVAL_MS) return false;
    this.heartbeats.set(projectId, nowMs);
    await this.advance(projectId);
    return true;
  }
}
