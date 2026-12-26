import type { Pose } from "../world";

/**
 * The figure's joints and the procedural poses that drive them. Angles are in
 * radians; a negative shoulder or hip angle swings the limb forward, a
 * positive knee bends the shin back, a positive torso or head pitch leans
 * forward. Kept free of three.js so the poses can be checked in tests.
 */
export interface Joints {
  /** How far the body sits below standing height (0 standing, about -0.43 seated). */
  bodyY: number;
  torsoPitch: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  hipL: number;
  hipR: number;
  kneeL: number;
  kneeR: number;
  shoulderLX: number;
  shoulderLZ: number;
  shoulderRX: number;
  shoulderRZ: number;
  elbowL: number;
  elbowR: number;
  /** 1 while the figure holds a coffee cup. */
  cup: number;
}

export const JOINT_KEYS = ["bodyY", "torsoPitch", "headPitch", "headYaw", "headRoll", "hipL", "hipR", "kneeL", "kneeR", "shoulderLX", "shoulderLZ", "shoulderRX", "shoulderRZ", "elbowL", "elbowR", "cup"] as const satisfies ReadonlyArray<keyof Joints>;

/** Hips this far below standing put the figure on a 0.47 m seat. */
export const SEATED_DROP = -0.43;

const STANDING: Joints = {
  bodyY: 0,
  torsoPitch: 0,
  headPitch: 0,
  headYaw: 0,
  headRoll: 0,
  hipL: 0,
  hipR: 0,
  kneeL: 0,
  kneeR: 0,
  shoulderLX: 0,
  shoulderLZ: 0.08,
  shoulderRX: 0,
  shoulderRZ: -0.08,
  elbowL: -0.15,
  elbowR: -0.15,
  cup: 0,
};

export function standingJoints(): Joints {
  return { ...STANDING };
}

const seated = (joints: Partial<Joints>): Joints => ({ ...STANDING, bodyY: SEATED_DROP, hipL: -Math.PI / 2, hipR: -Math.PI / 2, kneeL: Math.PI / 2, kneeR: Math.PI / 2, ...joints });

/** The joints of `pose` at time `t` (s); `phase` offsets each agent so they do not move in step. */
export function poseJoints(pose: Pose, t: number, phase: number): Joints {
  const s = t + phase;
  switch (pose) {
    case "walk": {
      const p = s * 2 * Math.PI * 1.7;
      const swing = Math.sin(p);
      return {
        ...STANDING,
        bodyY: 0.025 * Math.abs(Math.cos(p)),
        torsoPitch: 0.04,
        hipL: 0.45 * swing,
        hipR: -0.45 * swing,
        kneeL: 0.1 + 0.55 * Math.max(0, -Math.cos(p)),
        kneeR: 0.1 + 0.55 * Math.max(0, Math.cos(p)),
        shoulderLX: -0.4 * swing,
        shoulderRX: 0.4 * swing,
        elbowL: -0.3,
        elbowR: -0.3,
      };
    }
    case "type": {
      const tap = Math.sin(s * 14);
      return seated({ torsoPitch: 0.12, headPitch: 0.18 + 0.03 * Math.sin(s * 0.7), shoulderLX: -0.55, shoulderRX: -0.55, shoulderLZ: 0.05, shoulderRZ: -0.05, elbowL: -1.0 + 0.05 * tap, elbowR: -1.0 - 0.05 * tap });
    }
    case "meet": {
      const gesture = Math.max(0, Math.sin(s * 0.9)) ** 2;
      return seated({
        torsoPitch: 0.05,
        headYaw: 0.4 * Math.sin(s * 0.5),
        headPitch: 0.05,
        shoulderLX: -0.5,
        shoulderRX: -0.5 - 0.6 * gesture,
        shoulderRZ: -0.05 - 0.2 * gesture,
        elbowL: -0.9,
        elbowR: -0.9 + 0.3 * Math.sin(s * 5) * gesture,
      });
    }
    case "sit":
      return seated({ torsoPitch: -0.12, headPitch: 0.05 * Math.sin(s * 0.4), shoulderLX: -0.35, shoulderRX: -0.35, shoulderLZ: 0.1, shoulderRZ: -0.1, elbowL: -0.6, elbowR: -0.6 });
    case "coffee": {
      const sip = Math.max(0, Math.sin(s * 1.05)) ** 8;
      return { ...STANDING, hipL: 0.04, hipR: -0.04, headPitch: -0.15 * sip, shoulderRX: -0.35 - 0.2 * sip, shoulderRZ: -0.12, elbowR: -1.7 - 0.6 * sip, cup: 1 };
    }
    case "stand":
      return { ...STANDING, headYaw: 0.15 * Math.sin(s * 0.3), shoulderLZ: 0.08 + 0.02 * Math.sin(s), shoulderRZ: -0.08 };
    case "pair": {
      const point = Math.max(0, Math.sin(s * 0.8)) ** 2;
      return { ...STANDING, torsoPitch: 0.12, headPitch: 0.12, shoulderRX: -0.25 - 0.8 * point, shoulderRZ: -0.1, elbowR: -0.5, shoulderLZ: 0.35, elbowL: -1.4 };
    }
    case "blocked": {
      const sway = Math.sin(s * 0.8);
      return { ...STANDING, headPitch: 0.15, headRoll: 0.22 + 0.05 * sway, headYaw: 0.1 * sway, shoulderRX: -2.5, shoulderRZ: -0.55, elbowR: -1.9, shoulderLZ: 0.1 };
    }
    case "cheer": {
      const bounce = Math.abs(Math.sin(s * 8));
      return { ...STANDING, bodyY: 0.05 * bounce, headPitch: -0.2, shoulderLX: -2.9, shoulderRX: -2.9, shoulderLZ: 0.25, shoulderRZ: -0.25, elbowL: -0.2, elbowR: -0.2 };
    }
  }
}

/** Moves `current` toward `target`, by `k` (0 to 1) of the way. */
export function blendJoints(current: Joints, target: Joints, k: number): void {
  for (const key of JOINT_KEYS) current[key] += (target[key] - current[key]) * k;
}
