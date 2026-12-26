import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RichAnswerText } from "./answer-text";

/** The Explorer's answers: a colored verdict, key points, and the detail in sections folded until opened. */

const render = (text: string) => renderToStaticMarkup(<RichAnswerText text={text} />);

test("a collapsible section becomes a folded <details> with its summary as title and its Markdown as content", () => {
  const html = render(":success[Feasible] The upload already streams.\n\n**Key points**\n- :warning[Risk]: the limit is 10 MB\n\n<details>\n<summary>How it works today</summary>\n\nThe route `src/app/upload/route.ts` reads the body.\n\n- one\n- two\n\n</details>\n\nAfter.");
  assert.match(html, /<span class="font-medium text-success-strong">Feasible<\/span> The upload already streams\./);
  assert.match(html, /<span class="font-medium text-warning-strong">Risk<\/span>: the limit is 10 MB/);
  assert.match(html, /<details class="my-2 rounded-xl border border-surface-border px-3\.5 py-2\.5"><summary class="[^"]*cursor-pointer[^"]*">How it works today<\/summary><div class="mt-2 [^"]*"><p class="mb-2 last:mb-0"><span>The route <code[^>]*>src\/app\/upload\/route\.ts<\/code> reads the body\.<\/span><\/p><ul[^>]*><li>one<\/li><li>two<\/li><\/ul><\/div><\/details><p class="mb-2 last:mb-0"><span>After\.<\/span><\/p>/);
  assert.doesNotMatch(html, /<details[^>]*open/, "folded by default");
  assert.doesNotMatch(html, /&lt;details|&lt;summary|&lt;\/details/, "the section's own tags never show as text");
});

test("the summary may sit on the opening line, with Markdown in it, and <details open> starts open", () => {
  const html = render("<details open><summary>Options (`2`)</summary>\n| Option | Size |\n|---|---|\n| A | small |\n</details>");
  assert.match(html, /<details open="" class="[^"]*"><summary class="[^"]*">Options \(<code[^>]*>2<\/code>\)<\/summary>/);
  assert.match(html, /<table class="w-full border-collapse">.*<td[^>]*>A<\/td><td[^>]*>small<\/td>/);
});

test("a section without summary is titled Details, and one still unclosed (streaming) shows what it has", () => {
  const html = render("<details>\nStill writing…");
  assert.match(html, /<summary class="[^"]*">Details<\/summary><div class="mt-2 [^"]*"><p class="mb-2 last:mb-0"><span>Still writing…<\/span><\/p><\/div><\/details>/);
});

test("sections nest, and a stray closing tag is ignored", () => {
  const html = render("<details>\n<summary>Outer</summary>\n<details>\n<summary>Inner</summary>\ndeep\n</details>\nback outside\n</details>\n</details>\nend");
  assert.match(html, /Outer<\/summary><div class="mt-2 [^"]*"><details[^>]*><summary class="[^"]*">Inner<\/summary><div class="mt-2 [^"]*"><p class="mb-2 last:mb-0"><span>deep<\/span><\/p><\/div><\/details><p class="mb-2 last:mb-0"><span>back outside<\/span><\/p><\/div><\/details><p class="mb-2 last:mb-0"><span>end<\/span><\/p>/);
  assert.doesNotMatch(html, /&lt;\/details/);
});

test("any other HTML stays text: it is never rendered", () => {
  const html = render("<script>alert(1)</script> and <b>bold</b>\n<details><summary>x</summary><script>alert(2)</script></details>");
  assert.doesNotMatch(html, /<script>|<b>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; and &lt;b&gt;bold&lt;\/b&gt;/);
  assert.match(html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
});

test("a details line interrupts a paragraph instead of being joined to it", () => {
  const html = render("Verdict line\n<details>\n<summary>More</summary>\nbody\n</details>");
  assert.match(html, /<p class="mb-2 last:mb-0"><span>Verdict line<\/span><\/p><details/);
});
