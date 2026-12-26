import type { VeqiPhase } from "../voice-phase";

/**
 * How Veqi's face moves, apart from drawing it: blinks, where the eyes look,
 * the head's tilts and nods, and the mouth while Veqi speaks. Every move is
 * random within ranges tuned to look natural, and eased so nothing snaps.
 * `random` is injectable so tests can pin the choices.
 */

/** The portrait variants blended over the open-eyed face: gaze aside, down, into a top corner, a frown, raised brows. */
export const EXPRESSIONS = ["lookA", "lookB", "down", "frown", "cornerA", "cornerB", "raise"] as const;
export type Expression = (typeof EXPRESSIONS)[number];
type Pose = Partial<Record<Expression, number>>;

/** Where the lips meet in the portrait, and the corners of the mouth, as fractions of the image. */
export const LIP_SEAM = 0.734;
const MOUTH_LEFT = 0.36;
const MOUTH_RIGHT = 0.64;

export class FaceMotion {
  /** 0 (open) to 1 (closed). */
  blink = 0;
  /** Weight of each expression, 0..1. */
  readonly weights: Record<Expression, number> = { lookA: 0, lookB: 0, down: 0, frown: 0, cornerA: 0, cornerB: 0, raise: 0 };
  /** Head tilt (radians) and nod (fraction of the image, positive is down). */
  roll = 0;
  nod = 0;
  /** Mouth opening 0..~1.1 and width -1..1. */
  open = 0;
  wide = 0;
  /** The lips' shape beyond opening and width, 0..1: pushed into a ring (o, ou), pressed (m, b, p), biting (f, v). */
  round = 0;
  press = 0;
  bite = 0;
  /** A smile and a surprise, 0..1: drawn by warping the portrait, since there is no photo of either. */
  smile = 0;
  surprise = 0;
  /** A tiny shift of the irises (portrait fractions): the small moves the eyes make while they rest on you. */
  glanceX = 0;
  glanceY = 0;
  /** Values that win over the chosen ones while set, to try an expression by hand (the preview page). */
  readonly hold: Partial<Record<Expression | "smile" | "surprise", number>> = {};

  private phase: VeqiPhase = "idle";
  private blinkAt = 2;
  private target: Pose = {};
  private poseUntil = 3;
  private away = false;
  private head = { roll: 0, nod: 0, vRoll: 0, vNod: 0, next: 4, back: Infinity, nods: [] as [number, number][] };
  private mouth = { target: 0, wideTarget: 0, next: 0, vOpen: 0, vWide: 0 };
  private feeling = { smile: 0, surprise: 0, until: 0 };
  private glance = { x: 0, y: 0, next: 0.5, side: 1 };
  /** A small involuntary move of the face, now and then: which, how much, and when it starts and ends. */
  private tic = { kind: "", amount: 0, start: 0, end: 0, next: 5 };

  constructor(private random: () => number = Math.random) {}

  /** Advances every move to time `t` (seconds); `level` is the loudness of whoever speaks, 0..1. */
  step(t: number, dt: number, phase: VeqiPhase, level: number) {
    if (phase !== this.phase) {
      this.phase = phase;
      this.poseUntil = t + 0.3;
    }
    this.stepBlink(t);
    this.stepPose(t, dt);
    this.stepHead(t, dt);
    this.stepFeeling(t, dt);
    this.stepGlance(t, dt);
    this.stepMouth(t, dt, level);
    this.stepTics(t);
  }

  // Every 4 to 12 seconds while she is not speaking, one small involuntary move, over in under a second or two: lips
  // pressed or bitten, lips parting a hair, a corner of the mouth twitching, a flicker of a frown or of raised brows,
  // eyes narrowing a little. Each rises and falls smoothly, and only ever adds to what the face already does.
  private stepTics(t: number) {
    const tic = this.tic;
    if (t > tic.next) {
      tic.next = t + 4 + this.random() * 8;
      if (this.phase !== "speaking") {
        const kinds = ["press", "bite", "part", "corner", "frown", "raise", "squint"];
        tic.kind = kinds[Math.floor(this.random() * kinds.length)];
        tic.amount = 0.6 + this.random() * 0.4;
        tic.start = t;
        tic.end = t + (tic.kind === "frown" || tic.kind === "squint" ? 1.2 : 0.6) + this.random() * 0.8;
      }
    }
    if (t >= tic.end || t < tic.start) return;
    const k = Math.sin((Math.PI * (t - tic.start)) / (tic.end - tic.start)) * tic.amount;
    switch (tic.kind) {
      case "press":
        this.press = Math.max(this.press, 0.5 * k);
        break;
      case "bite":
        this.bite = Math.max(this.bite, 0.55 * k);
        break;
      case "part":
        this.open = Math.max(this.open, 0.07 * k);
        break;
      case "corner":
        this.smile = Math.max(this.smile, 0.18 * k);
        break;
      case "frown":
        this.weights.frown = Math.max(this.weights.frown, 0.3 * k);
        break;
      case "raise":
        this.weights.raise = Math.max(this.weights.raise, 0.25 * k);
        break;
      case "squint":
        this.blink = Math.max(this.blink, 0.22 * k);
    }
  }

  /** A smile or a surprise that lasts a moment (seconds), as Veqi reacts. */
  feel(t: number, smile: number, surprise: number, hold: number) {
    this.feeling = { smile, surprise, until: t + hold };
  }

  // Now and then a smile comes and goes: often a faint one while listening or speaking, rarely a short surprise when
  // someone starts talking to her.
  private stepFeeling(t: number, dt: number) {
    const f = this.feeling;
    if (t > f.until) {
      const r = this.random();
      const p = this.phase;
      if (p === "listening" && r < 0.06) this.feel(t, 0, 0.6 + this.random() * 0.3, 0.7 + this.random() * 0.5);
      else if ((p === "listening" || p === "speaking") && r < 0.45) this.feel(t, 0.35 + this.random() * 0.5, 0, 1.5 + this.random() * 2.5);
      else if (p === "idle" && r < 0.3) this.feel(t, 0.2 + this.random() * 0.4, 0, 2 + this.random() * 3);
      else this.feel(t, 0, 0, 2 + this.random() * 3);
    }
    // A surprise comes fast and leaves slowly; a smile spreads in about half a second.
    const surprise = this.hold.surprise ?? (t > f.until ? 0 : f.surprise);
    const smile = this.hold.smile ?? (this.phase === "thinking" ? 0 : f.smile);
    this.surprise += (surprise - this.surprise) * (1 - Math.exp(-dt * (surprise > this.surprise ? 14 : 3)));
    this.smile += (smile - this.smile) * (1 - Math.exp(-dt * 4));
  }

  // While the gaze rests, the eyes are never quite still: every 0.4 to 1.6 s a tiny jump (a micro-saccade), back toward
  // the middle more often than further out.
  // Looking at someone, the eyes rest on one of theirs, then the other, every second or three, now and then dip to
  // the mouth, and between those make tiny jumps around where they rest. Thinking, they wander more widely instead.
  private stepGlance(t: number, dt: number) {
    const g = this.glance;
    if (t > g.next) {
      const r = this.random();
      if (this.phase === "thinking") {
        g.x = (this.random() * 2 - 1) * 0.008;
        g.y = (this.random() * 2 - 1) * 0.004;
        g.next = t + 0.4 + this.random() * 1.2;
      } else if (r < 0.35) {
        g.side = -g.side;
        g.x = g.side * 0.0045 + (this.random() * 2 - 1) * 0.001;
        g.y = (this.random() * 2 - 1) * 0.0008;
        g.next = t + 1 + this.random() * 2;
      } else if (r < 0.42) {
        g.x = (this.random() * 2 - 1) * 0.0015;
        g.y = 0.006;
        g.next = t + 0.35 + this.random() * 0.4;
      } else {
        g.x = g.side * 0.0045 + (this.random() * 2 - 1) * 0.0015;
        g.y = (this.random() * 2 - 1) * 0.001;
        g.next = t + 0.5 + this.random() * 1.2;
      }
    }
    const k = 1 - Math.exp(-dt * 30);
    this.glanceX += (g.x - this.glanceX) * k;
    this.glanceY += (g.y - this.glanceY) * k;
  }

  // Natural blinks: every 2 to 6 s, a quick close (about 80 ms) and a slower reopening (about 170 ms), sometimes twice.
  private stepBlink(t: number) {
    const since = t - this.blinkAt;
    if (since < 0) {
      this.blink = 0;
      return;
    }
    this.blink = since < 0.08 ? since / 0.08 : since < 0.1 ? 1 : since < 0.27 ? 1 - (since - 0.1) / 0.17 : 0;
    if (since > 0.27) this.blinkAt = t + (this.random() < 0.15 ? 0.15 : 2 + this.random() * 4);
  }

  private setPose(t: number, pose: Pose, hold: number) {
    this.target = pose;
    this.poseUntil = t + hold;
  }

  private stepPose(t: number, dt: number) {
    if (t > this.poseUntil) this.choosePose(t);
    // Eyes move quickly (a saccade), the brows more slowly.
    for (const key of EXPRESSIONS) {
      const speed = key === "frown" || key === "raise" ? 3 : 9;
      this.weights[key] += ((this.hold[key] ?? this.target[key] ?? 0) - this.weights[key]) * (1 - Math.exp(-dt * speed));
    }
  }

  private choosePose(t: number) {
    const rnd = this.random;
    const r = rnd();
    const side: Expression = rnd() < 0.5 ? "lookA" : "lookB";
    switch (this.phase) {
      case "thinking": {
        // The gaze wanders aside, up into a corner as if recalling, or down, often with a light frown.
        const pose: Pose = r < 0.35 ? { [side]: 0.6 + rnd() * 0.4 } : r < 0.6 ? { [rnd() < 0.5 ? "cornerA" : "cornerB"]: 0.6 + rnd() * 0.4 } : r < 0.8 ? { down: 0.5 + rnd() * 0.4 } : {};
        if (rnd() < 0.55) pose.frown = 0.35 + rnd() * 0.45;
        this.setPose(t, pose, 1.2 + rnd() * 2);
        return;
      }
      case "speaking":
        this.setPose(t, r < 0.25 ? { down: 0.4 } : r < 0.4 ? { [side]: 0.35 } : {}, 1.5 + rnd() * 2.5);
        return;
      case "listening":
        // Small signs of attention: one or two little nods, brows lifting as the eyes open a touch, a light frown.
        if (r < 0.35) {
          this.setPose(t, {}, 1.8 + rnd() * 2);
          this.nodHead(t, rnd() < 0.6 ? 1 : 2);
        } else if (r < 0.6) this.setPose(t, { raise: 0.35 + rnd() * 0.3 }, 0.9 + rnd() * 0.8);
        else if (r < 0.72) this.setPose(t, { frown: 0.25 }, 1.5 + rnd() * 1.5);
        else this.setPose(t, {}, 1.5 + rnd() * 2.5);
        return;
      default: {
        // Waiting: a while looking at you, then a short look away (1 to 2 s): down toward the feet, up into a corner
        // of the ceiling, or aside. Half the time the head leans with the eyes; looking up into a corner it tips the other way.
        this.away = !this.away && r < 0.6;
        if (!this.away) {
          this.setPose(t, {}, 5 + rnd() * 6);
          return;
        }
        const withHead = rnd() < 0.5;
        const kind = rnd();
        const left = rnd() < 0.5;
        const hold = 1 + rnd() * 0.9;
        if (kind < 0.4) {
          this.setPose(t, { down: 0.8 + rnd() * 0.2 }, hold);
          if (withHead) this.tiltHead(t, (left ? -1 : 1) * (2 + rnd() * 1.5), 0.02);
        } else if (kind < 0.8) {
          this.setPose(t, { [left ? "cornerA" : "cornerB"]: 0.8 + rnd() * 0.2 }, hold);
          if (withHead) this.tiltHead(t, (left ? -1 : 1) * (2 + rnd() * 2), -0.012);
        } else {
          this.setPose(t, { [left ? "lookB" : "lookA"]: 0.6 + rnd() * 0.3 }, 0.8 + rnd() * 0.8);
          if (withHead) this.tiltHead(t, (left ? 1 : -1) * (1.5 + rnd()), 0);
        }
      }
    }
  }

  /** The head follows a look: a tilt (degrees) and a nod, held until the look ends. */
  private tiltHead(t: number, degrees: number, nod: number) {
    this.head.roll = (degrees * Math.PI) / 180;
    this.head.nod = nod;
    this.head.back = this.poseUntil + 0.3;
    this.head.next = Math.max(this.head.next, this.poseUntil + 4);
  }

  private nodHead(t: number, times: number) {
    this.head.nods = [];
    for (let i = 0; i < times; i++) this.head.nods.push([t + i * 0.55, 0.009 + this.random() * 0.004], [t + i * 0.55 + 0.28, 0]);
  }

  private stepHead(t: number, dt: number) {
    const head = this.head;
    while (head.nods.length && t > head.nods[0][0]) head.nod = head.nods.shift()![1];
    // Now and then (every 6 to 14 s) a slight new pose of the neck, held a few seconds.
    if (t > head.next) {
      head.roll = ((this.random() < 0.5 ? -1 : 1) * (1 + this.random() * 2) * Math.PI) / 180;
      head.nod = this.random() < 0.4 ? (this.random() - 0.3) * 0.012 : 0;
      head.back = t + 2.5 + this.random() * 3;
      head.next = t + 6 + this.random() * 8;
    }
    if (t > head.back) {
      head.roll = 0;
      head.nod = 0;
      head.back = Infinity;
    }
    // A critically damped spring: the head starts and stops gently.
    const w = 2.6;
    head.vRoll += (w * w * (head.roll - this.roll) - 2 * w * head.vRoll) * dt;
    head.vNod += (w * w * (head.nod - this.nod) - 2 * w * head.vNod) * dt;
    this.roll += head.vRoll * dt;
    this.nod += head.vNod * dt;
  }

  private stepMouth(t: number, dt: number, level: number) {
    const mouth = this.mouth;
    this.round += -this.round * Math.min(1, dt * 20);
    this.press += -this.press * Math.min(1, dt * 20);
    this.bite += -this.bite * Math.min(1, dt * 20);
    if (this.phase === "speaking" && t > mouth.next) {
      const shapes: [number, number][] = [[1, 0.2], [0.7, -0.5], [0.05, 0], [0.45, 0.8], [0.85, 0.3]];
      const [open, wide] = shapes[Math.floor(this.random() * shapes.length)];
      mouth.target = open;
      mouth.wideTarget = wide;
      mouth.next = t + 0.07 + this.random() * 0.08;
    }
    if (this.phase !== "speaking") {
      mouth.target = this.phase === "listening" ? 0.06 : 0;
      mouth.wideTarget = 0;
    }
    // Surprised, the lips part in a round "o" whoever speaks.
    if (this.surprise > 0.05 && this.phase !== "speaking") {
      mouth.target = Math.max(mouth.target, this.surprise * 0.7);
      mouth.wideTarget = -0.6 * this.surprise;
      level = Math.max(level, 0.6);
    }
    // The opening follows the voice closely: silence closes the lips, loudness opens them; the shape adds the syllable.
    const w = 28;
    const voice = Math.min(1, level);
    const target = voice < 0.04 ? 0 : mouth.target * (0.15 + voice * 1.0);
    // A spring this stiff diverges in one step of a slow frame (a click in the mic at 20 fps threw the mouth open
    // down to the neck), so it advances in short sub-steps and stays within its range.
    const steps = Math.ceil(dt / 0.004);
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      mouth.vOpen += (w * w * (target - this.open) - 2 * w * mouth.vOpen) * h;
      mouth.vWide += (w * w * (mouth.wideTarget - this.wide) - 2 * w * mouth.vWide) * h;
      this.open = Math.min(1.1, Math.max(0, this.open + mouth.vOpen * h));
      this.wide = Math.min(1, Math.max(-1, this.wide + mouth.vWide * h));
    }
  }
}

/** Area of the portrait that the eye and brow variants may change (eyes and brows), 0..1. */
export function upperFaceMask(u: number, v: number): number {
  const d = ((u - 0.5) / 0.36) ** 2 + ((v - 0.35) / 0.14) ** 2;
  return Math.max(0, Math.min(1, (1 - d) * 2));
}

/** Area a blink changes (the eyes), 0..1. */
export function eyeMask(u: number, v: number): number {
  let m = 0;
  for (const x of [0.33, 0.67]) m = Math.max(m, 1 - ((u - x) / 0.13) ** 2 - ((v - 0.385) / 0.075) ** 2);
  return Math.min(1, Math.max(0, m) * 1.6);
}

const smooth = (x: number) => {
  const k = Math.max(0, Math.min(1, x));
  return k * k * (3 - 2 * k);
};

/**
 * Where to read the portrait for point (u, v) as the whole face goes along with speech, before the lips and the jaw
 * opening themselves: the lower face is drawn down with the jaw across its whole width (cheeks and jaw line too, not
 * only the chin under the lips), stretched lips lift the cheeks, rounded lips pull them in.
 */
export function speechWarp(u: number, v: number, open: number, wide: number, round: number, breath = 0, press = 0): { u: number; v: number } {
  let ru = u;
  let rv = v;
  // The nose: the nostrils flare a hair as she breathes in, and a touch more on a pressed m, b or p (the air goes out
  // through the nose); the base of the nose follows the upper lip down a little as the mouth opens or rounds.
  const nose = Math.exp(-(((u - 0.5) / 0.11) ** 2) - ((v - 0.635) / 0.045) ** 2);
  if (nose > 0.01) {
    const flare = (0.5 + 0.5 * breath) * 0.6 + press * 0.8;
    ru = 0.5 + (u - 0.5) * (1 - 0.07 * flare * nose);
    rv -= (open * 0.006 + round * 0.003) * Math.exp(-(((u - 0.5) / 0.08) ** 2) - ((v - 0.66) / 0.035) ** 2);
  }
  if (open < 0.01 && Math.abs(wide) < 0.01 && round < 0.01) return { u: ru, v: rv };
  // From the cheekbones down to the jaw line, more toward the bottom, fading out past the chin and the face's sides.
  const below = smooth((v - 0.5) / 0.4) * (1 - smooth((v - 0.95) / 0.08));
  const inside = Math.exp(-(Math.max(0, Math.abs(u - 0.5) / 0.36 - 0.8) ** 2) * 8);
  rv -= open * 0.007 * below * inside;
  for (const cx of [0.27, 0.73]) {
    const cheek = Math.exp(-(((u - cx) / 0.12) ** 2) - ((v - 0.62) / 0.12) ** 2);
    if (cheek < 0.01) continue;
    // Read from lower down: the cheek rises with a spread mouth; from higher up as the jaw drops: it lengthens.
    rv += cheek * (Math.max(0, wide) * 0.005 - open * 0.0025);
    // Read from further out: the cheek draws in toward the rounded lips.
    ru += (u - 0.5) * 0.045 * round * cheek;
  }
  return { u: ru, v: rv };
}

/**
 * Where to read the portrait for point (u, v) of lips rounded, pressed or biting (0..1 each), before the mouth opens.
 * Rounded, the lips are read from further out sideways (the mouth draws in) and closer to the seam (they look fuller);
 * pressed, from further from the seam (they thin); biting, the lower lip is read from lower down (it rises under the
 * upper teeth). Only around the lips: the cheeks and chin stay put.
 */
export function lipShapeWarp(u: number, v: number, round: number, press: number, bite: number): { u: number; v: number } {
  if (round < 0.01 && press < 0.01 && bite < 0.01) return { u, v };
  const mid = (MOUTH_LEFT + MOUTH_RIGHT) / 2;
  const half = (MOUTH_RIGHT - MOUTH_LEFT) / 2;
  const across = (u - mid) / half;
  const near = Math.exp(-(((v - LIP_SEAM) / 0.055) ** 2)) * Math.exp(-(Math.max(0, Math.abs(across) - 1.15) ** 2) * 6);
  let ru = u;
  let rv = v;
  if (round > 0.01) {
    ru = mid + (u - mid) * (1 + 0.5 * round * near);
    rv = LIP_SEAM + (rv - LIP_SEAM) * (1 - 0.22 * round * near);
  }
  if (press > 0.01) rv = LIP_SEAM + (rv - LIP_SEAM) * (1 + 0.7 * press * near);
  if (bite > 0.01 && v > LIP_SEAM) {
    const lower = Math.exp(-(((v - LIP_SEAM - 0.025) / 0.03) ** 2)) * Math.exp(-(Math.max(0, Math.abs(across) - 0.9) ** 2) * 6);
    rv += 0.022 * bite * lower;
  }
  return { u: ru, v: rv };
}

/**
 * Where to read the portrait for point (u, v) of a mouth opened by `open` (0..~1.1):
 * `{ v }` to read there, or `{ inside }` (0..1 across the gap) inside the open mouth.
 * The lips part as a rounded opening that closes at the corners, which never come apart; the upper lip lifts a little;
 * below the lips the whole lower face follows the jaw, spreading wider toward the chin and fading out by the jaw line.
 */
export function mouthWarp(u: number, v: number, open: number, wide: number): { v: number; inside?: number } {
  const amount = open * 0.03;
  if (amount <= 0.0005 || v <= LIP_SEAM - 0.06) return { v };
  const mid = (MOUTH_LEFT + MOUTH_RIGHT) / 2;
  const half = ((MOUTH_RIGHT - MOUTH_LEFT) / 2) * (1 + wide * 0.15);
  const du = (u - mid) / (half * 0.72);
  const lens = Math.pow(Math.max(0, 1 - du * du), 1.1);
  const up = amount * 0.3 * lens;
  const gap = up + amount * lens;
  if (v <= LIP_SEAM) return { v: v + up * Math.max(0, 1 - (LIP_SEAM - v) / 0.06) };
  if (v < LIP_SEAM + gap) return { v: LIP_SEAM, inside: (v - LIP_SEAM) / gap };
  const below = v - LIP_SEAM - gap;
  const across = (u - mid) / half;
  const width = 0.75 + below * 9;
  const fade = Math.max(0, 1 - Math.max(0, v - 0.9) / 0.08);
  const jaw = amount * 0.85 * Math.exp(-(across * across) / (width * width)) * fade;
  const blend = Math.min(1, below / 0.07);
  return { v: v - (gap + (jaw - gap) * blend * blend * (3 - 2 * blend)) };
}

// Where each pupil sits in the portrait, and how far each expression moves it (measured on the portraits).
export const PUPILS = [
  { x: 0.312, y: 0.371 },
  { x: 0.682, y: 0.369 },
];
const PUPIL_SHIFT: Partial<Record<Expression, [number, number][]>> = {
  lookA: [[-0.025, 0.004], [-0.055, 0.008]],
  lookB: [[0.055, 0.006], [0.021, 0.006]],
  down: [[0.012, 0.039], [-0.006, 0.041]],
  cornerA: [[-0.021, -0.012], [-0.045, -0.008]],
  cornerB: [[0.049, -0.01], [0.021, -0.012]],
  raise: [[0, -0.006], [0, -0.006]],
};

/**
 * The two pupils for the current expression, as portrait fractions, and how visible
 * a light in them is (0..1): it goes out as the eyes close or look down under the lids.
 */
export function pupils(motion: Pick<FaceMotion, "weights" | "blink"> & Partial<Pick<FaceMotion, "glanceX" | "glanceY">>): { x: number; y: number; visible: number }[] {
  const visible = Math.max(0, (1 - motion.blink * 1.4) * (1 - motion.weights.down * 0.75));
  return PUPILS.map((pupil, eye) => {
    // The eyes' small moves (from one of yours to the other) turn the iris only: the lids stay where they are.
    let x = pupil.x + (motion.glanceX ?? 0);
    let y = pupil.y + (motion.glanceY ?? 0);
    for (const [key, shifts] of Object.entries(PUPIL_SHIFT) as [Expression, [number, number][]][]) {
      x += shifts[eye][0] * motion.weights[key];
      y += shifts[eye][1] * motion.weights[key];
    }
    return { x, y, visible };
  });
}

/**
 * Where to read the portrait for point (u, v) to show a smile and a surprise. Smiling, the mouth corners and the
 * cheeks lift and the lower lids rise a little; surprised, the eyes open wider. Returns the point to read and how much
 * the eyes narrow (0..1, blended like a blink).
 */
export function feelingWarp(u: number, v: number, smile: number, surprise: number): { u: number; v: number; squint: number } {
  let rv = v;
  let squint = 0;
  if (smile > 0.01) {
    const mid = (MOUTH_LEFT + MOUTH_RIGHT) / 2;
    const half = (MOUTH_RIGHT - MOUTH_LEFT) / 2;
    const across = (u - mid) / half;
    // Near the lips, the corners lift more than the middle: a curve upward toward each side.
    const nearLips = Math.exp(-(((v - LIP_SEAM) / 0.05) ** 2));
    const corners = Math.min(1, across * across) * Math.exp(-Math.max(0, Math.abs(across) - 1.1) * 4);
    rv += smile * 0.022 * corners * nearLips;
    // The cheeks rise toward the eyes.
    for (const x of [0.32, 0.68]) rv += smile * 0.012 * Math.exp(-(((u - x) / 0.1) ** 2) - ((v - 0.58) / 0.08) ** 2);
    squint = smile * 0.28;
  }
  if (surprise > 0.01) {
    // The eyes open wider: the area around each one is read nearer its centre, so it shows larger.
    for (const x of [0.33, 0.67]) {
      const m = Math.max(0, 1 - ((u - x) / 0.13) ** 2 - ((rv - 0.385) / 0.09) ** 2);
      rv = 0.385 + (rv - 0.385) / (1 + surprise * 0.35 * Math.min(1, m * 2));
    }
  }
  return { u, v: rv, squint };
}
