import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { contentBox, FilledImage, fillTransform } from "./filled-image";

/** Mission #309: uploaded logos and favicons fill their slot edge to edge, cropping rather than padding. */

/** RGBA pixels of a `width` × `height` image, opaque inside the given rectangle and transparent elsewhere. */
function pixels(width: number, height: number, opaque: { x0: number; y0: number; x1: number; y1: number }) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = opaque.y0; y < opaque.y1; y++) for (let x = opaque.x0; x < opaque.x1; x++) data[(y * width + x) * 4 + 3] = 255;
  return data;
}

test("contentBox finds the opaque part of an image, and nothing in a blank one", () => {
  assert.deepEqual(contentBox(pixels(10, 10, { x0: 2, y0: 2, x1: 8, y1: 8 }), 10, 10), { left: 0.2, top: 0.2, right: 0.8, bottom: 0.8 });
  assert.deepEqual(contentBox(pixels(4, 2, { x0: 0, y0: 0, x1: 4, y1: 2 }), 4, 2), { left: 0, top: 0, right: 1, bottom: 1 });
  assert.equal(contentBox(new Uint8ClampedArray(16), 2, 2), undefined);
});

test("fillTransform zooms a transparent margin past the slot's edges", () => {
  assert.equal(fillTransform({ left: 0.2, top: 0.2, right: 0.8, bottom: 0.8 }, 100, 100), "scale(1.667) translate(0%, 0%)");
  // Off-centre content is moved to the centre before the zoom.
  assert.equal(fillTransform({ left: 0, top: 0, right: 0.5, bottom: 0.5 }, 100, 100), "scale(2) translate(25%, 25%)");
});

test("fillTransform leaves an image whose content already covers the slot, whatever its ratio", () => {
  assert.equal(fillTransform({ left: 0, top: 0, right: 1, bottom: 1 }, 100, 100), undefined);
  // A wide image with no margin: object-cover alone crops its sides.
  assert.equal(fillTransform({ left: 0, top: 0, right: 1, bottom: 1 }, 200, 100), undefined);
  // A wide image whose opaque part spans the full height still covers once its sides are cropped.
  assert.equal(fillTransform({ left: 0.1, top: 0, right: 0.9, bottom: 1 }, 200, 100), undefined);
});

test("fillTransform caps the zoom for a tiny mark", () => {
  assert.equal(fillTransform({ left: 0.45, top: 0.45, right: 0.55, bottom: 0.55 }, 100, 100), "scale(4) translate(0%, 0%)");
});

test("a filled image covers a clipped slot: object-cover, never object-contain or a padded background", () => {
  const html = renderToStaticMarkup(<FilledImage src="https://blob.example/logo.png" alt="" className="h-14 w-14 rounded-2xl" />);
  assert.match(html, /<span[^>]*class="relative block shrink-0 overflow-hidden h-14 w-14 rounded-2xl"><img src="https:\/\/blob.example\/logo.png" alt="" class="h-full w-full object-cover"\/><\/span>$/);
});

test("every place an uploaded logo or favicon shows uses the filled image", () => {
  const read = (file: string) => readFileSync(path.join(process.cwd(), "src/components/control", file), "utf8");
  for (const file of ["navigation.tsx", "control-center/projects.tsx", "ProjectForm.tsx", "project-overview.tsx", "project-mark.tsx"]) {
    const source = read(file);
    assert.match(source, /<FilledImage /, `${file} renders the filled image`);
    assert.doesNotMatch(source, /object-contain/, `${file} does not letterbox an upload`);
  }
});
