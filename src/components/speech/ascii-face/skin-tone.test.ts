import assert from "node:assert/strict";
import test from "node:test";
import { SKIN_HIGHLIGHT, TINTS } from "./ascii-face";

/** Hue in degrees and lightness (0-1) of an RGB triple. */
function hsl([r, g, b]: number[]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  let hue = 0;
  if (d) hue = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { hue: (hue * 60 + 360) % 360, lightness: (max + min) / 2 };
}

test("every skin tone is warm: beige, gold or pink, never in the blue hue range", () => {
  for (const color of [...Object.values(TINTS), SKIN_HIGHLIGHT]) {
    const { hue } = hsl(color);
    assert.ok(hue < 180 || hue > 260, `hue ${hue} is blue`);
    assert.ok((hue >= 0 && hue <= 50) || hue >= 330, `hue ${hue} is not beige, gold or pink`);
  }
});

test("the skin tones are lighter than the former blue ones", () => {
  const former = [[120, 160, 255], [90, 200, 255], [150, 125, 255], [130, 175, 255]];
  const mean = (colors: number[][]) => colors.reduce((sum, c) => sum + hsl(c).lightness, 0) / colors.length;
  assert.ok(mean(Object.values(TINTS)) > mean(former));
});

test("the skin tones are a pale flesh-tinted white, much lighter than the previous beige/gold, with no gold hue", () => {
  const previous = [[240, 205, 170], [245, 215, 160], [244, 196, 184], [242, 208, 176], [255, 242, 228]];
  const mean = (colors: number[][]) => colors.reduce((sum, c) => sum + hsl(c).lightness, 0) / colors.length;
  const current = [...Object.values(TINTS), SKIN_HIGHLIGHT];
  assert.ok(mean(current) > mean(previous) + 0.1);
  for (const color of current) {
    const { hue, lightness } = hsl(color);
    assert.ok(hue <= 30 || hue >= 330, `hue ${hue} is golden`);
    assert.ok(lightness > 0.88, `lightness ${lightness} is not pale`);
  }
});
