import { BoxGeometry, CapsuleGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, IcosahedronGeometry, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { SceneColors } from "../palette";

/**
 * The geometries and materials every piece of HQ shares: unit shapes scaled
 * per mesh, one material per surface. The materials are created once and
 * their colours re-applied from the theme whenever it changes.
 */

export const GEOMETRY = {
  box: new BoxGeometry(1, 1, 1),
  cylinder: new CylinderGeometry(0.5, 0.5, 1, 20),
  cylinderLow: new CylinderGeometry(0.5, 0.5, 1, 10),
  cone: new ConeGeometry(0.5, 1, 20, 1, true),
  sphere: new SphereGeometry(0.5, 16, 12),
  /** The top half of a sphere: a hair cap. */
  cap: new SphereGeometry(0.5, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2),
  blob: new IcosahedronGeometry(0.5, 1),
  capsule: new CapsuleGeometry(0.5, 1, 4, 10),
  plane: new PlaneGeometry(1, 1),
  disc: new CircleGeometry(0.5, 32),
  ring: new RingGeometry(0.42, 0.5, 40),
};

const standard = (roughness: number, metalness = 0) => new MeshStandardMaterial({ roughness, metalness });

export function createMaterials() {
  return {
    floor: standard(0.85),
    slabEdge: standard(0.7),
    wall: standard(0.92),
    wood: standard(0.65),
    woodLight: standard(0.6),
    steel: standard(0.4, 0.6),
    glass: new MeshStandardMaterial({ roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.16, depthWrite: false, side: DoubleSide }),
    railGlass: new MeshStandardMaterial({ roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.12, depthWrite: false, side: DoubleSide }),
    fabric: standard(0.95),
    fabricDark: standard(0.95),
    leaf: standard(0.8),
    leafLight: standard(0.8),
    planter: standard(0.7),
    deskTop: standard(0.55),
    screenOff: standard(0.35, 0.2),
    screenFrame: standard(0.4, 0.3),
    board: standard(0.4),
    light: new MeshBasicMaterial({ toneMapped: false }),
    accent: standard(0.6),
    info: standard(0.6),
    /** The room under the pointer: a faint tint over its floor. */
    roomHover: new MeshBasicMaterial({ transparent: true, opacity: 0.1, depthWrite: false }),
    pick: new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
  };
}

export type HqMaterials = ReturnType<typeof createMaterials>;

/** Paints every shared material with the theme's colours. */
export function applyColors(materials: HqMaterials, colors: SceneColors): void {
  const set = (material: MeshStandardMaterial | MeshBasicMaterial, color: string) => material.color.set(color);
  set(materials.floor, colors.floor);
  set(materials.slabEdge, colors.slabEdge);
  set(materials.wall, colors.wall);
  set(materials.wood, colors.wood);
  set(materials.woodLight, colors.woodLight);
  set(materials.steel, colors.steel);
  set(materials.glass, colors.glass);
  set(materials.railGlass, colors.glass);
  set(materials.fabric, colors.fabric);
  set(materials.fabricDark, colors.fabricDark);
  set(materials.leaf, colors.leaf);
  set(materials.leafLight, colors.leafLight);
  set(materials.planter, colors.planter);
  set(materials.deskTop, colors.deskTop);
  set(materials.screenOff, colors.screenOff);
  set(materials.screenFrame, colors.screenFrame);
  set(materials.board, colors.board);
  set(materials.light, colors.light);
  set(materials.accent, colors.accent);
  set(materials.info, colors.info);
  set(materials.roomHover, colors.accent);
  materials.glass.opacity = colors.dark ? 0.12 : 0.18;
  materials.railGlass.opacity = colors.dark ? 0.1 : 0.14;
}

/** The colour of a lit screen for an agent: its identity colour, glowing. */
export function screenMaterial(identity: string): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(identity).multiplyScalar(0.35), emissive: new Color(identity), emissiveIntensity: 0.7, roughness: 0.3 });
}
