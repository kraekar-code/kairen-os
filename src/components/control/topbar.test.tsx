import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import React, { type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NotificationCenter, allReadFor, openNotification,snapshotKey, unreadAfter, type NotificationItem } from "./notification-center";
import { PushToggle } from "./push-toggle";
import { AccountMenu } from "./topbar";

/**
 * The notifications bell (Mission #100) and the account menu, which sit in
 * the desktop sidebar and the mobile header now that the desktop header is
 * gone: the bell lists the stored notifications, the account menu is real
 * and must keep working.
 */

async function noop() {}

const newest: NotificationItem = { id: "n2", title: "Approve the release", href: "/projects/alpha/releases", createdAt: "2026-10-02T10:00:00.000Z" };
const older: NotificationItem = { id: "n1", title: "Answer the decision", href: "/projects/alpha/missions/1", createdAt: "2026-10-01T10:00:00.000Z", readAt: "2026-10-01T11:00:00.000Z" };

function render(notifications: NotificationItem[], unread: number) {
  return renderToStaticMarkup(
    <>
      <NotificationCenter notifications={notifications} unread={unread} markReadAction={noop} markAllReadAction={noop} />
      <AccountMenu initial="K" firstName="Kairen" handle="kairen@example.com" signOutAction={noop} />
    </>,
  );
}

test("below lg the notifications panel spans the viewport under the 48 px header instead of overflowing it; from lg it keeps its anchored w-80 (Mission #241)", () => {
  const html = renderToStaticMarkup(<NotificationCenter notifications={[newest]} unread={1} markReadAction={noop} markAllReadAction={noop} />);
  const panel = html.match(/<div class="(absolute right-0 top-full[^"]*)"/)?.[1] ?? "";
  for (const cls of ["max-lg:fixed", "max-lg:inset-x-4", "max-lg:top-12", "max-lg:w-auto", "max-lg:max-w-none"]) assert.ok(panel.split(" ").includes(cls), cls);
  for (const cls of ["absolute", "right-0", "top-full", "w-80", "max-w-[calc(100vw-2rem)]"]) assert.ok(panel.split(" ").includes(cls), cls);
});

test("the bell shows the unread count, and none when it is zero", () => {
  const withUnread = render([newest, older], 1);
  assert.match(withUnread, /<summary[^>]*aria-label="Notifications, 1 unread"/);
  assert.ok(withUnread.includes("data-unread-count"), "a count badge");
  const none = render([older], 0);
  assert.match(none, /<summary[^>]*aria-label="Notifications"/);
  assert.ok(!none.includes("data-unread-count"), "no badge at zero");
});

test("the bell is a focusable summary with touch-target sizing", () => {
  const html = render([], 0);
  assert.match(html, /<summary[^>]*pointer-coarse:h-11[^>]*pointer-coarse:w-11/);
});

test("the push toggle is disabled with an explanation without a VAPID key, enabled with one, and absent without push controls", () => {
  const withPush = (publicKey: string | null) =>
    renderToStaticMarkup(<NotificationCenter notifications={[]} unread={0} markReadAction={noop} markAllReadAction={noop} push={{ publicKey, subscribeAction: async () => true, hasSubscriptionAction: async () => false, unsubscribeAction: noop }} />);
  const off = withPush(null);
  assert.match(off, /<input[^>]*type="checkbox"[^>]*disabled=""/);
  assert.ok(off.includes("not configured on this server"));
  const on = withPush("BPublicKey");
  assert.ok(on.includes("Browser notifications") && !/<input[^>]*disabled=""/.test(on));
  assert.ok(!render([], 0).includes("Browser notifications"));
});

test("the panel lists notifications in the given (newest first) order with links and read state", () => {
  const html = render([newest, older], 1);
  assert.ok(html.indexOf("Approve the release") < html.indexOf("Answer the decision"), "newest first");
  assert.ok(html.includes('href="/projects/alpha/releases"') && html.includes('href="/projects/alpha/missions/1"'), "each links to its target");
  assert.match(html, /data-read="false"[^>]*bg-accent-soft[^>]*>[\s\S]*?Approve the release/, "unread is highlighted");
  assert.match(html, /data-read="true"[^>]*text-muted-foreground[^>]*>[\s\S]*?Answer the decision/, "read is muted");
  assert.ok(html.includes("Mark all as read"), "the mark-all action");
});

test("the app shell has no desktop header: the bell sits beside the logo and the account menu at the foot of the sidebar; the mobile header keeps both", () => {
  const shell = readFileSync("src/app/(app)/layout.tsx", "utf8");
  assert.ok(!shell.includes("<TopBar") && !shell.includes("<header"), "no desktop header");
  const sidebar = shell.slice(shell.indexOf("<aside"), shell.indexOf("</aside>"));
  assert.ok(sidebar.includes('<NotificationCenter {...notificationCenter} align="start" />'), "the bell, its panel opening rightwards");
  assert.ok(sidebar.indexOf("<AccountMenu placement=\"above\"") > sidebar.indexOf("<SidebarScrollArea>"), "the account menu below the navigation");
  assert.ok(!existsSync("src/components/control/header-search.tsx"), "searching goes through Veqi");
  assert.match(shell, /<AccountMenu compact initial=\{initial\} handle=\{user\.handle\} signOutAction=\{signOutAction\} agency=\{agency\} macApp=\{!separate\} account=\{separate\} people=\{isHost\(user\.login\)\} \/>/, "the mobile header keeps its own account menu");
});

test("the sidebar's account menu spans its width, shows the e-mail under the name and opens upwards; the bell's panel can open rightwards", () => {
  const menu = renderToStaticMarkup(<AccountMenu placement="above" initial="K" firstName="Kairen" handle="kairen@example.com" signOutAction={noop} />);
  assert.match(menu, /<details class="group relative w-full"/);
  assert.match(menu, />Kairen<\/span><span class="[^"]*">kairen@example.com<\/span>/);
  assert.match(menu, /class="absolute z-30 [^"]*inset-x-0 bottom-full mb-2"/);
  const panel = renderToStaticMarkup(<NotificationCenter notifications={[]} unread={0} markReadAction={noop} markAllReadAction={noop} align="start" />);
  assert.match(panel, /<div class="absolute left-0 top-full/);
});

test("opening a notification marks it read through the action", async () => {
  const calls: string[] = [];
  await openNotification(async (id) => void calls.push(id), "n2");
  assert.deepEqual(calls, ["n2"]);
});

test("reading notifications lowers the unread count, never below zero", () => {
  assert.equal(unreadAfter(1, [newest, older], new Set(["n2"])), 0);
  assert.equal(unreadAfter(2, [newest, older], new Set(["n2", "n1"])), 1, "an already read one is not counted twice");
  assert.equal(unreadAfter(0, [newest], new Set(["n2"])), 0);
  assert.equal(unreadAfter(50, [newest, older], new Set()), 50, "unread beyond the loaded ones stays");
  assert.equal(unreadAfter(50, [newest, older], new Set(), true), 0, "mark all clears more unread than loaded");
});

test("mark-all only holds for the server snapshot it was made on", () => {
  const marked = snapshotKey(2, [newest, older]);
  assert.equal(allReadFor(marked, 2, [newest, older]), true, "same snapshot stays all read");
  assert.equal(allReadFor(null, 2, [newest, older]), false, "nothing marked");
  // After mark-all completes the server refreshes with new unread notifications.
  const fresh: NotificationItem = { id: "n3", title: "New", href: "/x", createdAt: "2026-05-03T10:00:00.000Z" };
  const allRead = allReadFor(marked, 3, [fresh, newest, older]);
  assert.equal(allRead, false, "a new snapshot resets the optimistic state");
  assert.equal(unreadAfter(3, [fresh, newest, older], new Set(), allRead), 3, "the new nonzero unread count shows");
});

/** Mounts a component with a tiny hook runtime (no DOM here): state and refs persist across renders. */
function mount<P>(component: (props: P) => ReactNode, extraHooks: Record<string, unknown> = {}) {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: unknown[] = [];
  let cursor = 0;
  let pending: unknown = null;
  const dispatcher = {
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next: unknown) => void (slots[index] = typeof next === "function" ? (next as (v: unknown) => unknown)(slots[index]) : next)];
    },
    useRef(initial: unknown) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useTransition: () => [false, (run: () => unknown) => void (pending = run())],
    // Effects (the app badge) do not run here: there is no DOM and no navigator.
    useEffect: () => undefined,
    // No AssistantProvider above the component unless a test gives one.
    useContext: () => null,
    ...extraHooks,
  };
  return {
    render(props: P): ReactNode {
      const previous = internals.H;
      internals.H = dispatcher;
      cursor = 0;
      try {
        return component(props);
      } finally {
        internals.H = previous;
      }
    },
    flush: async () => void (await pending),
  };
}

function findAll(node: ReactNode, match: (element: ReactElement<Record<string, unknown>>) => boolean, found: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) node.forEach((child) => findAll(child, match, found));
  else if (React.isValidElement<Record<string, unknown>>(node)) {
    if (match(node)) found.push(node);
    findAll(node.props.children as ReactNode, match, found);
  }
  return found;
}

const badgeCount = (tree: ReactNode) => findAll(tree, (el) => "data-unread-count" in el.props)[0]?.props.children;

test("after mark-all completes, a refresh with a new nonzero unread count shows the badge again", async () => {
  const calls: string[] = [];
  const props = (notifications: NotificationItem[], unread: number) => ({
    notifications,
    unread,
    markReadAction: noop,
    markAllReadAction: async () => void calls.push("all"),
  });
  const fresh: NotificationItem = { id: "n3", title: "New", href: "/x", createdAt: "2026-10-03T10:00:00.000Z" };
  const center = mount(NotificationCenter);

  assert.equal(badgeCount(center.render(props([newest, older], 1))), 1);

  const markAll = findAll(center.render(props([newest, older], 1)), (el) => el.type === "button")[0];
  (markAll.props.onClick as () => void)();
  await center.flush();
  assert.deepEqual(calls, ["all"]);
  assert.equal(badgeCount(center.render(props([newest, older], 1))), undefined, "same snapshot: no count after mark-all");

  // The server refreshes with a new unread notification: the same mounted component shows 2 again.
  const refreshed = center.render(props([fresh, newest, older], 2));
  assert.equal(badgeCount(refreshed), 2, "the new server count returns");
  const reads = findAll(refreshed, (el) => "data-read" in el.props).map((el) => el.props["data-read"]);
  assert.deepEqual(reads, ["false", "false", "true"], "new and still-unread notifications are unread again");
});

test("clicking a notification on Veqi's page selects its project; other targets select none; both are marked read", async () => {
  const selected: string[][] = [];
  const read: string[] = [];
  const veqi: NotificationItem = { id: "r1", title: "Veqi", href: "/projects/alpha/assistant", createdAt: "2026-10-03T10:00:00.000Z" };
  const mission: NotificationItem = { id: "m1", title: "Mission", href: "/projects/alpha/missions/m1", createdAt: "2026-10-03T09:00:00.000Z" };
  const center = mount(NotificationCenter, { useContext: () => ({ selectProject: (slug: string, pathname: string) => selected.push([slug, pathname]) }) });
  const tree = center.render({ notifications: [veqi, mission], unread: 2, markReadAction: async (id: string) => void read.push(id), markAllReadAction: noop });
  const links = findAll(tree, (el) => "data-read" in el.props);
  (links[0].props.onClick as () => void)();
  (links[1].props.onClick as () => void)();
  await center.flush();
  assert.deepEqual(selected, [["alpha", "/projects/alpha/assistant"]]);
  assert.deepEqual(read, ["r1", "m1"]);
});

test("a failed save after a new browser subscription unsubscribes it and leaves the toggle off", async () => {
  const stubs: Record<string, unknown> = {
    navigator: {
      serviceWorker: {
        ready: Promise.resolve(),
        register: async () => registration,
      },
    },
    window: { PushManager: class {}, Notification: {} },
    Notification: { requestPermission: async () => "granted" },
  };
  let unsubscribed = 0;
  const created = {
    endpoint: "https://push.example/new",
    getKey: () => new ArrayBuffer(4),
    unsubscribe: async () => {
      unsubscribed += 1;
      return true;
    },
  };
  const registration = { pushManager: { getSubscription: async () => null, subscribe: async () => created } };
  const saved = Object.fromEntries(Object.keys(stubs).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(stubs)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    const toggle = mount(PushToggle, { useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(), useEffect: () => undefined });
    const props = { publicKey: "BPublicKey", subscribeAction: async () => Promise.reject(new Error("save failed")), hasSubscriptionAction: async () => false, unsubscribeAction: noop };
    const checkbox = (tree: ReactNode) => findAll(tree, (el) => el.type === "input")[0];

    const input = checkbox(toggle.render(props));
    (input.props.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    await toggle.flush();

    assert.equal(unsubscribed, 1, "the subscription created in this attempt is unsubscribed from the browser");
    const after = checkbox(toggle.render(props));
    assert.equal(after.props.checked, false, "the toggle stays off");
    assert.equal(after.props.disabled, false, "and can be retried");
    assert.ok(findAll(toggle.render(props), (el) => el.type === "p").length === 1, "an error message is shown");
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test("the account menu keeps signing out for real", () => {
  const html = render([], 0);
  assert.ok(html.includes(">K<"), "the avatar initial");
  assert.ok(html.includes(">Kairen<"), "the first name");
  assert.ok(html.includes("kairen@example.com"), "the email, in the dropdown");
  assert.ok(html.includes(">Sign out</button>"), "a real sign-out action");
  assert.ok(html.indexOf(">Settings</button>") > html.indexOf("kairen@example.com"), "a Settings entry opening the Settings overlay (Mission #294)");
  assert.ok(html.indexOf(">Settings</button>") < html.indexOf(">Sign out</button>"), "Settings comes before Sign out");
  const agency = html.match(/<a [^>]*href="\/agency"[^>]*>Agency<\/a>/)?.[0];
  assert.ok(agency, "an Agency entry, a plain link to /agency (Mission #303)");
  assert.doesNotMatch(agency, /target=/, "opening in the same tab");
  assert.ok(html.indexOf(agency) > html.indexOf(">Settings</button>") && html.indexOf(agency) < html.indexOf(">Sign out</button>"), "between Settings and Sign out");
  assert.doesNotMatch(html, /\b(undefined|NaN|\[object Object\])\b/, "nothing unrendered leaks into the header");
});
