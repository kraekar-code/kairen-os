"use client";

import { useEffect, useState, type ComponentPropsWithRef } from "react";
import { cx } from "./ui";

/** The visible part of an image, as fractions of its natural width and height. */
export type ContentBox = { left: number; top: number; right: number; bottom: number };

/** An alpha at or under this counts as the transparent margin many exported icons carry. */
const TRANSPARENT_ALPHA = 16;

/** The longest side an image is sampled at to find its margins: enough precision, little work. */
const SAMPLE_SIZE = 128;

/** The furthest a margin is zoomed away, so a tiny mark in a wide canvas is not blown up past recognition. */
const MAX_ZOOM = 4;

/**
 * The box around an image's non-transparent pixels, from its RGBA data, or
 * `undefined` when every pixel is transparent.
 */
export function contentBox(data: ArrayLike<number>, width: number, height: number): ContentBox | undefined {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= TRANSPARENT_ALPHA) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return undefined;
  return { left: left / width, top: top / height, right: (right + 1) / width, bottom: (bottom + 1) / height };
}

/**
 * The CSS transform that, applied to an `object-cover` image in a square
 * box, makes its visible content cover the box: the transparent margin is
 * zoomed past the edges and cropped. `undefined` when the content already
 * covers it.
 */
export function fillTransform(box: ContentBox, naturalWidth: number, naturalHeight: number): string | undefined {
  // object-cover scales the shorter side to the box and centres the longer one: in box units (the box is 1 × 1).
  const shorter = Math.min(naturalWidth, naturalHeight);
  const shownWidth = naturalWidth / shorter;
  const shownHeight = naturalHeight / shorter;
  const left = box.left * shownWidth - (shownWidth - 1) / 2;
  const right = box.right * shownWidth - (shownWidth - 1) / 2;
  const top = box.top * shownHeight - (shownHeight - 1) / 2;
  const bottom = box.bottom * shownHeight - (shownHeight - 1) / 2;
  const scale = Math.min(MAX_ZOOM, 1 / Math.min(right - left, bottom - top));
  if (scale <= 1.01) return undefined;
  // Scale from the centre, after moving the content's centre to the box's centre.
  const shiftX = 0.5 - (left + right) / 2;
  const shiftY = 0.5 - (top + bottom) / 2;
  const percent = (value: number) => `${Number((value * 100).toFixed(2))}%`;
  return `scale(${Number(scale.toFixed(3))}) translate(${percent(shiftX)}, ${percent(shiftY)})`;
}

/** The transform each source needs, measured once per page. */
const measured = new Map<string, Promise<string | undefined>>();

function measure(src: string): Promise<string | undefined> {
  let pending = measured.get(src);
  if (!pending) {
    pending = new Promise((resolve) => {
      // A separate, CORS-enabled copy to read pixels from: the shown image stays as is if the host refuses.
      const probe = new Image();
      probe.crossOrigin = "anonymous";
      probe.onerror = () => resolve(undefined);
      probe.onload = () => {
        try {
          const ratio = Math.min(1, SAMPLE_SIZE / Math.max(probe.naturalWidth, probe.naturalHeight));
          const width = Math.max(1, Math.round(probe.naturalWidth * ratio));
          const height = Math.max(1, Math.round(probe.naturalHeight * ratio));
          const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
          if (!context) return resolve(undefined);
          context.canvas.width = width;
          context.canvas.height = height;
          context.drawImage(probe, 0, 0, width, height);
          const box = contentBox(context.getImageData(0, 0, width, height).data, width, height);
          resolve(box ? fillTransform(box, probe.naturalWidth, probe.naturalHeight) : undefined);
        } catch {
          resolve(undefined);
        }
      };
      probe.src = src;
    });
    measured.set(src, pending);
  }
  return pending;
}

/**
 * An uploaded project image (logo or favicon) that fills its square slot
 * edge to edge: `object-cover` crops an image whose ratio differs from the
 * slot, and a transparent margin inside the file is zoomed away too. Size,
 * rounding and border go on the slot through `className`; the other props
 * go on the `<img>`.
 */
export function FilledImage({ src, alt, className, style, ...image }: Omit<ComponentPropsWithRef<"img">, "src" | "alt"> & { src: string; alt: string }) {
  const [fit, setFit] = useState<{ src: string; transform?: string }>();

  useEffect(() => {
    let current = true;
    void measure(src).then((transform) => {
      if (current) setFit({ src, transform });
    });
    return () => {
      current = false;
    };
  }, [src]);

  const transform = fit?.src === src ? fit.transform : undefined;
  return (
    <span data-filled-image="" className={cx("relative block shrink-0 overflow-hidden", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a user upload on the Blob host, shown as is */}
      <img src={src} alt={alt} {...image} className="h-full w-full object-cover" style={transform ? { ...style, transform } : style} />
    </span>
  );
}
