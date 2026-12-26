import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MockupFrame } from "./mockup-frame";

test("the mockup frame's caption and link are in English", () => {
  const html = renderToStaticMarkup(<MockupFrame src="/projects/p/explore/4/mockups/m1" title="Login screen" width={390} height={844} />);
  assert.match(html, /<figcaption[^>]*>.*Login screen.*mockup by Product Design, 390×844/);
  assert.match(html, /<a href="\/projects\/p\/explore\/4\/mockups\/m1"[^>]*>Open full size ↗<\/a>/);
  assert.doesNotMatch(html, /[àâçéèêëîïôûùœ]|maquette|Ouvrir|taille|par Product/i);
});
