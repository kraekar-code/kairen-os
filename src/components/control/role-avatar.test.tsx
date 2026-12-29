import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CARD_AVATAR_SIZE, FOCUS_AVATAR_SIZE, MENTION_AVATAR_SIZE, portraitHeight, RoleAvatar, RoleMentionAvatar, VeqiBadge } from "./role-avatar";

test("VeqiBadge is a round text badge on design tokens, with no blue fill", () => {
  const html = renderToStaticMarkup(<VeqiBadge size={28} />);
  assert.match(html, /data-veqi-badge=""/);
  assert.match(html, />V<\/span>/);
  assert.match(html, /rounded-full/);
  assert.match(html, /bg-accent-soft/);
  assert.match(html, /text-accent-strong/);
  assert.doesNotMatch(html, /blue|#|rgb\(|hsl\(/);
});

/** Mission #299: a portrait is drawn at its size in px, never stretched by a wide screen or a wide container. */

function img(html: string): string {
  const tag = html.match(/<img\b[^>]*>/)?.[0];
  assert.ok(tag, "an <img> is rendered");
  return tag;
}

for (const size of [MENTION_AVATAR_SIZE, 24, 40, 56, FOCUS_AVATAR_SIZE, CARD_AVATAR_SIZE]) {
  test(`RoleAvatar at ${size} px is a ${size} px wide portrait card, pinned inline`, () => {
    const height = portraitHeight(size);
    const tag = img(renderToStaticMarkup(<RoleAvatar role="developer" size={size} className="rounded-full" />));
    assert.match(tag, new RegExp(`style="[^"]*\\bwidth:${size}px;height:${height}px;min-width:${size}px;min-height:${height}px`));
    assert.match(tag, new RegExp(`\\bwidth="${size}"`));
    assert.match(tag, new RegExp(`\\bheight="${height}"`));
    assert.match(tag, /\brounded-\[5px\]/, "5 px corners");
    assert.doesNotMatch(tag, /\brounded-full\b/, "never a circle");
    assert.match(tag, /\bshrink-0\b/, "it never shrinks in a flex row");
    assert.doesNotMatch(tag, /\bsizes="/, "it never fills its container");
  });
}

test("RoleAvatar keeps its size inside a container far wider than itself", () => {
  const narrow = img(renderToStaticMarkup(<div style={{ width: 320 }}><RoleAvatar role="qa" size={40} /></div>));
  const wide = img(renderToStaticMarkup(<div style={{ width: 2560 }}><RoleAvatar role="qa" size={40} className="w-full h-full" /></div>));
  const style = (tag: string) => tag.match(/style="([^"]*)"/)?.[1];
  assert.equal(style(wide), style(narrow), "the inline px size wins over any width class");
});

test("RoleAvatar uses no viewport-relative or percentage size", () => {
  const tag = img(renderToStaticMarkup(<RoleAvatar role="assistant" size={56} className="rounded-full" />));
  const style = tag.match(/style="([^"]*)"/)?.[1] ?? "";
  const className = tag.match(/class="([^"]*)"/)?.[1] ?? "";
  assert.doesNotMatch(style, /vw|vh|%/);
  assert.doesNotMatch(className, /\b(w|h)-(full|screen|\[)|\b(sm|md|lg|xl|2xl):/);
});

test("only the list variant of Veqi uses the list portrait, at the same size as other roles", () => {
  const list = img(renderToStaticMarkup(<RoleAvatar role="assistant" size={112} list />));
  const other = img(renderToStaticMarkup(<RoleAvatar role="assistant" size={112} />));
  const qa = img(renderToStaticMarkup(<RoleAvatar role="qa" size={112} list />));
  assert.match(list, /veqi\.png/);
  assert.match(list, /object-position:left center/, "framed on the face: the file is a square with two of them");
  assert.match(other, /assistant-mascot\.webp/);
  assert.match(qa, /qa\.webp/);
  const style = (tag: string) => tag.match(/style="([^"]*)"/)?.[1];
  assert.equal(style(list)?.replace(";object-position:left center", ""), style(qa));
  assert.match(list, /rounded-\[5px\]/);
});

test("a mention avatar is 16 px wide", () => {
  assert.match(img(renderToStaticMarkup(<RoleMentionAvatar role="ciso" />)), /width:16px;height:24px/);
});
