import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AttentionItem } from "@/lib/control-plane/attention";
import type { MobileEntry } from "./entries";
import { NotificationCard } from "./notification-optin";
import { PocketHome } from "./pocket-home";

const now = Date.parse("2026-10-03T12:00:00.000Z");
const notifications = { publicKey: "BKey", subscribeAction: async () => true, hasSubscriptionAction: async () => false };

function entry(overrides: Partial<AttentionItem> = {}): MobileEntry {
  const item: AttentionItem = { key: "decision:d1", category: "release_decision", title: "Release ready to approve", explanation: "Three merged missions wait for your approval.", at: "2026-10-03T10:00:00.000Z", href: "/projects/kairen", ...overrides };
  return { item, slug: "kairen", projectName: "Kairen" };
}

const render = (props: Partial<React.ComponentProps<typeof PocketHome>> = {}) => renderToStaticMarkup(<PocketHome entries={[]} notifications={notifications} now={now} {...props} />);
const count = (html: string, text: string) => html.split(text).length - 1;

test("a filled list shows one link per item with project, English pill, age, title, clamped explanation and chevron", () => {
  const html = render({ entries: [entry(), entry({ key: "decision:d2", category: "blocked_mission", title: "x".repeat(200) })] });
  assert.equal(count(html, 'href="/m/decision%3Ad1"'), 1);
  assert.match(html, /class="flex min-h-11 items-center[^"]*"/);
  assert.match(html, /uppercase[^>]*>Kairen</);
  assert.match(html, /bg-warning-soft[^>]*text-warning-strong[^>]*>Release decision</);
  assert.match(html, />Blocked mission</);
  assert.match(html, />2 h ago</);
  assert.match(html, /line-clamp-2/);
  assert.match(html, /›/);
  assert.match(html, /min-w-0[^"]*break-words/);
  assert.match(html, /<span class="text-xl font-semibold tabular-nums text-warning-strong">2<\/span><span[^>]*>waiting<\/span><span[^>]*>all projects</);
  assert.equal(count(html, "Nothing waiting"), 0);
});

test("the count is text-foreground at zero", () => {
  assert.match(render(), /tabular-nums text-foreground">0</);
});

test("the empty state shows 'Nothing waiting' once and keeps the safe-area capture bar", () => {
  const html = render();
  assert.equal(count(html, "Nothing waiting"), 1);
  assert.match(html, /fixed inset-x-0 bottom-0[^"]*border-t[^"]*bg-surface[^"]*env\(safe-area-inset-bottom\)/);
  assert.match(html, /<a class="[^"]*bg-accent text-sm font-semibold text-accent-foreground hover:bg-accent-emphasis" href="\/m\/capture"><span[^>]*>\+<\/span> Capture an idea/);
  assert.match(html, /h-\[calc\(4\.5rem\+env\(safe-area-inset-bottom\)\)\]/);
});

test("the ?done= confirmation is a success status banner", () => {
  const html = render({ confirmation: "Brief update accepted" });
  assert.match(html, /<p role="status" class="[^"]*bg-success-soft[^"]*text-success-strong[^"]*">Brief update accepted<\/p>/);
  assert.equal(count(render(), "bg-success-soft"), 0);
});

test("an existing subscription shows 'Notifications enabled' and no enable button", () => {
  const html = renderToStaticMarkup(<NotificationCard iosHint={false} subscribed status="idle" disabled={false} onEnable={() => {}} />);
  assert.match(html, /Notifications enabled/);
  assert.match(html, /bg-success/);
  assert.doesNotMatch(html, /Enable notifications/);
  assert.doesNotMatch(html, /<button/);
});

test("the opt-in card is in English with the iOS hint outside standalone mode", () => {
  const html = renderToStaticMarkup(<NotificationCard iosHint subscribed={false} status="denied" disabled={false} onEnable={() => {}} />);
  assert.match(html, /Enable notifications/);
  assert.match(html, /Permission denied/);
  assert.match(html, /bg-info-soft[^"]*text-info-strong[^>]*>On iPhone, first add Kairen to your home screen/);
  assert.match(renderToStaticMarkup(<NotificationCard iosHint={false} subscribed={false} status="error" disabled={false} onEnable={() => {}} />), /Activation failed/);
  assert.doesNotMatch(renderToStaticMarkup(<NotificationCard iosHint={false} subscribed={false} status="idle" disabled={false} onEnable={() => {}} />), /On iPhone/);
});
