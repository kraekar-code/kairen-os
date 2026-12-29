import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { signOut } from "@/auth";
import { Logo, LogoMark } from "@/components/Logo";
import { AssistantDock } from "@/components/control/assistant-dock";
import { AssistantProvider } from "@/components/control/assistant-provider";
import { DesktopRefresh } from "@/components/control/desktop-refresh";
import { ATTENTION_SERVER_ACTIONS } from "@/components/control/attention-actions";
import { FlashProvider } from "@/components/control/flash";
import { APP_SHELL_CLASS, APP_SIDEBAR_CLASS, MobileHeader, MobileHomeLink, MobileNav, SidebarNav, SidebarScrollArea, TabCountsProvider } from "@/components/control/navigation";
import { NotificationCenter, type NotificationCenterProps } from "@/components/control/notification-center";
import { OwnerActivity } from "@/components/control/owner-activity";
import { AccountMenu } from "@/components/control/topbar";
import { VeqiFocusLayer } from "@/components/control/veqi-focus-layer";
import { IDEA_LAB_FLAG, ideaLabEnabled, isFeatureBeta } from "@/lib/feature-flags";
import { separateAccounts } from "@/lib/accounts";
import { uploadFolder } from "@/lib/attachments/folder";
import { UPLOAD_FOLDER_META } from "@/lib/control-plane/domain/attachments";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { isHost } from "@/lib/auth/membership";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { OwnerThemeSync } from "@/lib/hooks/useTheme";
import { confirmAssistantProposalAction, hasPushSubscriptionAction, markAllNotificationsReadAction, markNotificationReadAction, subscribePushAction, unsubscribePushAction } from "./actions";
import { loadAgencySeats, loadAssistantSeats, loadDockAttention, loadNotifications, loadPushPublicKey, loadSidebar, loadSidebarExpanded, loadSidebarTabCounts } from "./data";
import { reportOwnerActivityAction, saveSidebarExpandedAction } from "./sidebar-actions";

export const metadata: Metadata = {
  title: "Kairen — AI Engineering Control Center",
  description: "Manage your software projects and the AI team that builds them.",
  // Installed from here (Add to Dock), Kairen opens on the dashboard, not on Pocket's /m.
  manifest: "/desktop.webmanifest",
};

export const dynamic = "force-dynamic";

/** The authenticated shell: projects on the left, the work on the right. */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const user = await getAuthenticatedIdentity();
  if (!user) redirect("/login");

  const features = { hidden: ideaLabEnabled() ? [] : ["/idea-lab"], beta: isFeatureBeta(IDEA_LAB_FLAG) ? ["/idea-lab"] : [] };
  // Independent reads, side by side: every page waits for them.
  const [nav, tabCounts, expandedSlug, { notifications, unread }, seats, agency, attention] = await Promise.all([
    loadSidebar(user.id),
    // Every project's tab counters, from a few aggregated queries: never the whole workspace.
    loadSidebarTabCounts(user.id),
    loadSidebarExpanded(user.id),
    loadNotifications(user.id),
    loadAssistantSeats(user.id),
    loadAgencySeats(user.id),
    // Re-read on every render of the shell, so the auto-refresh updates it with the bell.
    loadDockAttention(user.id),
  ]);
  const dockProjects = nav.map(({ slug, name }) => ({ slug, name }));

  const signOutAction = async () => {
    "use server";
    await signOut({ redirectTo: "/login" });
  };

  const initial = (user.name || user.handle).trim().charAt(0).toUpperCase() || "?";
  const firstName = user.name?.split(" ")[0] || user.handle;
  const notificationCenter: NotificationCenterProps = {
    notifications,
    unread,
    markReadAction: markNotificationReadAction,
    markAllReadAction: markAllNotificationsReadAction,
    push: { publicKey: loadPushPublicKey(), subscribeAction: subscribePushAction, hasSubscriptionAction: hasPushSubscriptionAction, unsubscribeAction: unsubscribePushAction },
  };

  const separate = separateAccounts();
  const folder = uploadFolder(user.id);

  return (
    <AssistantProvider>
    {folder ? <meta name={UPLOAD_FOLDER_META} content={folder} /> : null}
    <TabCountsProvider>
    <OwnerThemeSync />
    <div className={APP_SHELL_CLASS}>
      <aside className={APP_SIDEBAR_CLASS}>
        <div className="flex items-start justify-between gap-2">
          <Link href="/" className="min-w-0 px-2.5" aria-label="Kairen dashboard">
            <Logo />          </Link>
          <NotificationCenter {...notificationCenter} align="start" />
        </div>
        <SidebarScrollArea>
          <SidebarNav features={features} projects={nav} counts={tabCounts} initiallyExpanded={expandedSlug ? [expandedSlug] : []} saveExpanded={saveSidebarExpandedAction} />
        </SidebarScrollArea>
        <div className="mt-3 border-t border-surface-border pt-3">
          <AccountMenu placement="above" initial={initial} firstName={firstName} handle={user.handle} signOutAction={signOutAction} agency={agency} macApp={!separate} account={separate} people={isHost(user.login)} />
        </div>
      </aside>

      <div className="app-workspace flex min-w-0 flex-1 flex-col bg-background">
        <MobileHeader
          home={
            <MobileHomeLink>
              <LogoMark className="h-7 w-7" />
            </MobileHomeLink>
          }
          nav={<MobileNav projects={nav} features={features} />}
          controls={
            <>
              <NotificationCenter {...notificationCenter} />
              <AccountMenu compact initial={initial} handle={user.handle} signOutAction={signOutAction} agency={agency} macApp={!separate} account={separate} people={isHost(user.login)} />
            </>
          }
        />
        <main className="flex-1">
          <FlashProvider>{children}</FlashProvider>
        </main>
      </div>
      <DesktopRefresh />
      <OwnerActivity reportAction={reportOwnerActivityAction} />
      <VeqiFocusLayer projects={dockProjects} initial={initial} confirmAction={confirmAssistantProposalAction} attentionActions={ATTENTION_SERVER_ACTIONS} attachments={attachmentsEnabled()} />
      <AssistantDock projects={dockProjects} seats={seats} confirmAction={confirmAssistantProposalAction} attentionActions={ATTENTION_SERVER_ACTIONS} attention={attention ?? undefined} />
    </div>
    </TabCountsProvider>
    </AssistantProvider>
  );
}
