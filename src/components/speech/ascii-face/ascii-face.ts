import type { VeqiPhase } from "../voice-phase";
import { EXPRESSIONS, type Expression, FaceMotion, PUPILS, eyeMask, feelingWarp, lipShapeWarp, mouthWarp, pupils, speechWarp, upperFaceMask } from "./face-motion";

/**
 * Veqi's face drawn in characters: a sculpted portrait, read as brightness,
 * picks a glyph per cell, with a soft glow of the same face underneath. The
 * portrait has variants (eyes closed, gaze aside, frown…) that FaceMotion
 * blends in; the mouth and the head move by warping where the portrait is read.
 * Set `state` and `level`, call `resize`, then `dispose`.
 */

const SIZE = 320;
const FILES: Record<"open" | "closed" | Expression, string> = {
  open: "open",
  closed: "closed",
  lookA: "look-a",
  lookB: "look-b",
  down: "down",
  frown: "frown",
  cornerA: "corner-a",
  cornerB: "corner-b",
  raise: "raise",
};

// Per state, the warm skin tone (a white lightly tinted with flesh, no gold) the darker glyphs are tinted with; the brightest go to a warm near white.
export const TINTS: Record<VeqiPhase, [number, number, number]> = {
  idle: [250, 232, 224],
  listening: [250, 235, 226],
  thinking: [250, 230, 228],
  speaking: [250, 233, 225],
};
export const SKIN_HIGHLIGHT: [number, number, number] = [255, 248, 245];

// From darkest to brightest, a few interchangeable glyphs per step: each cell picks one and swaps it now and then.
const RAMP = ["·˙.", "∙:¨‥", "-~÷⁓", "≈=∴∵", "+×⁘∷", "◦°ʘ※", "○◌∆λ", "◍Ψ╳Ω", "◐◑▒∞", "●◉▓Ø", "█◼▣#"];
const NOISE = "01<>/\\|{}[]#%&$";

const DARK_EYE = 0.24;

/** The four portrait pixels around (u, v) (red channel of RGBA) and how much each counts. */
type Texel = { i: number; right: number; down: number; fx: number; fy: number };
function texel(u: number, v: number): Texel {
  const x = Math.max(0, Math.min(SIZE - 1, u * SIZE - 0.5));
  const y = Math.max(0, Math.min(SIZE - 1, v * SIZE - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  return { i: (y0 * SIZE + x0) * 4, right: x0 < SIZE - 1 ? 4 : 0, down: y0 < SIZE - 1 ? SIZE * 4 : 0, fx: x - x0, fy: y - y0 };
}
function sample(map: Uint8ClampedArray, { i, right, down, fx, fy }: Texel): number {
  const top = map[i] + (map[i + right] - map[i]) * fx;
  const bottom = map[i + down] + (map[i + down + right] - map[i + down]) * fx;
  return top + (bottom - top) * fy;
}

function hash(a: number, b: number) {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export interface AsciiFaceOptions {
  /** Where the face's centre sits, as a fraction of the canvas height (0.5 by default). */
  centerY?: number;
  /** The face's height as a fraction of the canvas's smaller side (0.78 by default). */
  scale?: number;
}

export class AsciiFace {
  state: VeqiPhase = "idle";
  level: () => number = () => 0;

  private ctx: CanvasRenderingContext2D;
  private glow = document.createElement("canvas");
  private images: Partial<Record<keyof typeof FILES, Uint8ClampedArray>> = {};
  private motion = new FaceMotion();
  /** Where each pupil sits now, and how far from where it sits in the open-eyed portrait. */
  private irises: { x: number; y: number; dx: number; dy: number }[] = [];
  private tint: [number, number, number] = [...TINTS.idle];
  private think = 0;
  private width = 0;
  private height = 0;
  private frame = 0;
  private last = 0;
  private disposed = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private options: AsciiFaceOptions = {},
  ) {
    this.ctx = canvas.getContext("2d")!;
    for (const [key, file] of Object.entries(FILES) as [keyof typeof FILES, string][]) {
      const image = new Image();
      image.onload = () => {
        if (this.disposed) return;
        const scratch = document.createElement("canvas");
        scratch.width = scratch.height = SIZE;
        const context = scratch.getContext("2d", { willReadFrequently: true })!;
        context.drawImage(image, 0, 0, SIZE, SIZE);
        this.images[key] = context.getImageData(0, 0, SIZE, SIZE).data;
      };
      image.src = `/veqi/face/${file}.webp`;
    }
    this.frame = requestAnimationFrame(this.tick);
  }

  resize(width: number, height: number) {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
  }

  private tick = (ms: number) => {
    this.frame = requestAnimationFrame(this.tick);
    const t = ms / 1000;
    const dt = Math.min(0.05, this.last ? t - this.last : 0.016);
    this.last = t;
    const target = TINTS[this.state];
    this.tint = this.tint.map((value, i) => value + (target[i] - value) * 0.06) as [number, number, number];
    this.think += ((this.state === "thinking" ? 1 : 0) - this.think) * 0.05;
    const level = Math.min(1, Math.max(0, this.level()));
    // The mouth takes the level as it is, unsmoothed, so the lips close as soon as the voice drops.
    this.motion.step(t, dt, this.state, level);
    this.irises = pupils(this.motion).map((pupil, eye) => ({ ...pupil, dx: pupil.x - PUPILS[eye].x, dy: pupil.y - PUPILS[eye].y }));
    this.draw(t);
  };

  /** Brightness of the portrait at (u, v), with the expressions and the blink blended in. */
  private brightness(u: number, v: number, squint = 0): number {
    const open = this.images.open;
    if (!open || u < 0 || v < 0 || u >= 1 || v >= 1) return 0;
    const eyes = eyeMask(u, v);
    // Read between the portrait's pixels, not the nearest one: a tilted head otherwise turned the nearest pixel's stair
    // steps into diagonals that crept across the face.
    const at = texel(u, v);
    const base = sample(open, at);
    let value = base / 255;
    const upper = upperFaceMask(u, v);
    if (upper > 0) {
      for (const key of EXPRESSIONS) {
        // Surprise lifts the brows as high as they go.
        const weight = key === "raise" ? Math.min(1, this.motion.weights.raise + this.motion.surprise) : this.motion.weights[key];
        const variant = this.images[key];
        if (weight > 0.01 && variant) value += ((sample(variant, at) - base) / 255) * weight * upper;
      }
    }
    // Around where each pupil now sits (a look aside, or the eyes moving from one of yours to the other), the
    // open-eyed portrait is read moved by the look, so the iris turns as one dark disc and the lids stay put. Looking
    // down, the lids cover it, so the variant shows as it is.
    const iris = (1 - this.motion.weights.down) * (1 - this.motion.surprise * 0.5);
    for (const { x, y, dx, dy } of iris > 0 ? this.irises : []) {
      const d = Math.hypot(u - x, (v - y) * 1.3);
      const m = iris * Math.max(0, Math.min(1, (0.04 - d) / 0.015));
      if (m <= 0) continue;
      const su = u - dx;
      const sv = v - dy;
      const moved = su < 0 || sv < 0 || su >= 1 || sv >= 1 ? 0 : sample(open, texel(su, sv)) / 255;
      value += (moved - value) * m;
    }
    // Smiling, only the lower lid rises: it covers the bottom of the eye and leaves the dark of the iris as it is.
    const lower = squint > 0 ? squint * Math.max(0, Math.min(1, (v - 0.392) / 0.02)) : 0;
    const lid = Math.min(1, this.motion.blink + lower);
    const closed = this.images.closed;
    const blink = closed && lid > 0 ? lid * eyes : 0;
    return blink ? value + (sample(closed!, at) / 255 - value) * blink : value;
  }

  /** The face at (u, v) once the head has tilted around the neck and the mouth has moved. */
  private face(u: number, v: number, t: number): number {
    const { roll, nod, open, wide } = this.motion;
    const cos = Math.cos(roll);
    const sin = Math.sin(roll);
    const x = 0.5 + (u - 0.5) * cos - (v - 1.05) * sin + Math.sin(t * 0.35) * 0.004;
    const y = 1.05 + (u - 0.5) * sin + (v - 1.05) * cos - nod + Math.sin(t * 0.6) * 0.003;
    const feel = feelingWarp(x, y, this.motion.smile, this.motion.surprise);
    // The whole face goes along with speech (jaw, cheeks, the nostrils with the breath, about every 4 seconds), then
    // the lips take their shape (rounded, pressed, biting) and the mouth opens.
    const face = speechWarp(feel.u, feel.v, open, wide, this.motion.round, Math.sin(t * 1.55), this.motion.press);
    const lips = lipShapeWarp(face.u, face.v, this.motion.round, this.motion.press, this.motion.bite);
    const warp = mouthWarp(lips.u, lips.v, open, wide);
    if (warp.inside !== undefined) return this.brightness(lips.u, warp.v, feel.squint) * (0.1 + 0.25 * Math.pow(Math.abs(warp.inside * 2 - 1), 4));
    return this.brightness(lips.u, warp.v, feel.squint);
  }

  /** Where a canvas point (u, v) reads the portrait, with the head's tilt and nod (no mouth or expression warp). */
  private faceU(u: number, v: number) {
    return 0.5 + (u - 0.5) * Math.cos(this.motion.roll) - (v - 1.05) * Math.sin(this.motion.roll);
  }
  private faceV(u: number, v: number) {
    return 1.05 + (u - 0.5) * Math.sin(this.motion.roll) + (v - 1.05) * Math.cos(this.motion.roll) - this.motion.nod;
  }

  private draw(t: number) {
    const { ctx, width: w, height: h } = this;
    ctx.clearRect(0, 0, w, h);
    if (!w || !h || !this.images.open) return;
    const size = Math.min(w, h) * (this.options.scale ?? 0.78);
    const cx = w / 2;
    const cy = h * (this.options.centerY ?? 0.5);
    // About 100 columns across the face, whatever its size: glyphs big enough to stay bright, small enough for detail.
    const cell = Math.max(2.8, size / 100);
    const ch = cell * 1.1;
    const cols = Math.ceil(w / cell);
    const rows = Math.ceil(h / ch);
    const shade = new Float32Array(cols * rows);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const u = (gx * cell + cell / 2 - cx) / size + 0.5;
        const v = (gy * ch + ch / 2 - cy) / size + 0.5;
        const index = gy * cols + gx;
        if (u < -0.1 || u > 1.1 || v < -0.1 || v > 1.1) {
          shade[index] = -1;
          continue;
        }
        const light = this.face(u, v, t);
        // Toward the contour the face dissolves: fainter, and more and more cells left empty.
        const edge = Math.sqrt(((u - 0.5) / 0.39) ** 2 + ((v - 0.5) / 0.52) ** 2);
        const fade = Math.max(0, Math.min(1, (1.05 - edge) / 0.3));
        const keep = Math.abs((Math.sin(gx * 12.9898 + gy * 78.233) * 43758.5453) % 1);
        const s = light > 0.06 && keep < 0.15 + fade * 0.85 ? Math.min(1, (0.18 + 0.82 * Math.pow(light, 1.3)) * (0.35 + 0.65 * fade)) : -1;
        // Every lit cell is at least 0.18 bright, so the near-black of the irises came out as pale grey glyphs under
        // a grey haze, the eyes veiled: in the eyes, cells that dark stay empty and the black shows.
        shade[index] = s >= 0 && s < DARK_EYE && eyeMask(this.faceU(u, v), this.faceV(u, v)) > 0.15 ? -1 : s;
      }
    }
    const [r, g, b] = this.tint;
    this.drawGlow(shade, cols, rows, cell, ch);
    ctx.font = `500 ${cell * 1.15}px ui-monospace, "IBM Plex Mono", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tick = Math.floor(t * 14);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const s = shade[gy * cols + gx];
        if (s < 0) continue;
        // Each cell flickers on its own phase, so no stripes drift across the face.
        const v = Math.min(1, s + 0.03 * Math.sin(t * 2 + hash(gy, gx) * Math.PI * 2));
        if (v < 0.07) continue;
        const set = RAMP[Math.min(RAMP.length - 1, Math.floor(v * RAMP.length))];
        const swap = Math.floor(t * 0.4 + hash(gx, gy) * 7);
        let glyph = set[Math.floor(hash(gx + swap, gy) * set.length)];
        // Thinking, a few characters flicker through code-like glyphs.
        if (this.think > 0.3 && (gx * 7 + gy * 13 + tick) % 23 === 0) glyph = NOISE[(gx + gy + tick) % NOISE.length];
        ctx.fillStyle = `rgba(${Math.round(r + (SKIN_HIGHLIGHT[0] - r) * v)},${Math.round(g + (SKIN_HIGHLIGHT[1] - g) * v)},${Math.round(b + (SKIN_HIGHLIGHT[2] - b) * v)},${Math.min(1, 0.24 + v * 0.9)})`;
        ctx.fillText(glyph, gx * cell + cell / 2, gy * ch + ch / 2);
      }
    }
    this.drawCatchlights(t, size, cx, cy, cell);
  }

  /**
   * A small light in each eye, up and to the left of the pupil (where the portrait's light comes from). It follows
   * the gaze and the head, and goes out when Veqi blinks or looks down.
   */
  private drawCatchlights(t: number, size: number, cx: number, cy: number, cell: number) {
    const { ctx } = this;
    const { roll, nod } = this.motion;
    const cos = Math.cos(roll);
    const sin = Math.sin(roll);
    const [r, g, b] = this.tint;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const pupil of pupils(this.motion)) {
      if (pupil.visible < 0.02) continue;
      // From the portrait back to the canvas: the inverse of the tilt around the neck in face().
      const dx = pupil.x - 0.008 - 0.5;
      const dy = pupil.y - 0.009 + nod - 1.05;
      const x = cx + (dx * cos + dy * sin) * size;
      const y = cy + (1.05 - dx * sin + dy * cos - 0.5) * size;
      const radius = Math.max(cell * 0.8, size * 0.007);
      const strength = pupil.visible * (0.85 + 0.15 * Math.sin(t * 1.7));
      const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
      light.addColorStop(0, `rgba(255,255,255,${0.7 * strength})`);
      light.addColorStop(0.3, `rgba(255,244,232,${0.4 * strength})`);
      light.addColorStop(0.55, `rgba(${r},${g},${b},${0.12 * strength})`);
      light.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = light;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    ctx.restore();
  }

  /** A soft ghost of the same face under the characters, so the volume reads between them. */
  private drawGlow(shade: Float32Array, cols: number, rows: number, cell: number, ch: number) {
    const [r, g, b] = this.tint;
    this.glow.width = cols;
    this.glow.height = rows;
    const context = this.glow.getContext("2d")!;
    const image = context.createImageData(cols, rows);
    for (let i = 0; i < cols * rows; i++) {
      const v = Math.max(0, shade[i]);
      image.data[i * 4] = r * 0.5 + 120 * v;
      image.data[i * 4 + 1] = g * 0.5 + 120 * v;
      image.data[i * 4 + 2] = b * 0.6 + 100 * v;
      image.data[i * 4 + 3] = shade[i] < 0 ? 0 : 255 * Math.pow(v, 1.5) * 0.36;
    }
    context.putImageData(image, 0, 0);
    this.ctx.save();
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.filter = "blur(2px)";
    this.ctx.globalCompositeOperation = "lighter";
    this.ctx.drawImage(this.glow, 0, 0, cols * cell, rows * ch);
    this.ctx.restore();
  }
}
