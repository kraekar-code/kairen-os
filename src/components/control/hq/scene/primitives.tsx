"use client";

import { createContext, useContext, useEffect, useMemo } from "react";
import { DoubleSide, MeshBasicMaterial, type Material } from "three";
import type { SignIcon, StairDef, Vec2, Vec3 } from "../config";
import type { SceneColors } from "../palette";
import { GEOMETRY, screenMaterial, type HqMaterials } from "./materials";
import { canvasTexture, drawBrand, drawDashboard, drawSign, drawWhiteboard } from "./textures";

/**
 * HQ's building blocks, all procedural: slabs, walls, glass, rails, stairs and
 * the furniture. They share the unit geometries and the themed materials.
 */

interface HqLook {
  materials: HqMaterials;
  colors: SceneColors;
}

export const HqLookContext = createContext<HqLook | null>(null);

export function useLook(): HqLook {
  const look = useContext(HqLookContext);
  if (!look) throw new Error("HQ primitives need an HqLookContext");
  return look;
}

interface BoxProps {
  position: Vec3;
  size: Vec3;
  material: Material;
  rotation?: Vec3;
  cast?: boolean;
  receive?: boolean;
}

export function Box({ position, size, material, rotation, cast = true, receive = true }: BoxProps) {
  return <mesh geometry={GEOMETRY.box} material={material} position={position} scale={size} rotation={rotation} castShadow={cast} receiveShadow={receive} />;
}

function Cylinder({ position, radius, height, material, cast = true, low = false }: { position: Vec3; radius: number; height: number; material: Material; cast?: boolean; low?: boolean }) {
  return <mesh geometry={low ? GEOMETRY.cylinderLow : GEOMETRY.cylinder} material={material} position={position} scale={[radius * 2, height, radius * 2]} castShadow={cast} receiveShadow />;
}

/** A segment's midpoint, length and the yaw that lays a box's local x along it. */
function along(from: Vec2, to: Vec2) {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  return { mid: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2] as Vec2, length: Math.hypot(dx, dz), yaw: -Math.atan2(dz, dx) };
}

/** A floor slab: its top at `y`. */
export function Slab({ x, z, y, thickness }: { x: Vec2; z: Vec2; y: number; thickness: number }) {
  const { materials } = useLook();
  return <Box position={[(x[0] + x[1]) / 2, y - thickness / 2, (z[0] + z[1]) / 2]} size={[x[1] - x[0], thickness, z[1] - z[0]]} material={materials.floor} cast={y > 0} />;
}

/** A glass partition: panes between thin metal mullions, a frame top and bottom. */
export function GlassWall({ from, to, y, height }: { from: Vec2; to: Vec2; y: number; height: number }) {
  const { materials } = useLook();
  const { mid, length, yaw } = along(from, to);
  const mullions = Math.max(1, Math.round(length / 2.2));
  return (
    <group position={[mid[0], y, mid[1]]} rotation={[0, yaw, 0]}>
      <mesh geometry={GEOMETRY.box} material={materials.glass} position={[0, height / 2, 0]} scale={[length, height, 0.03]} />
      <Box position={[0, height - 0.02, 0]} size={[length, 0.04, 0.05]} material={materials.steel} cast={false} />
      <Box position={[0, 0.02, 0]} size={[length, 0.04, 0.05]} material={materials.steel} cast={false} />
      {Array.from({ length: mullions + 1 }, (_, index) => (
        <Box key={index} position={[-length / 2 + (index * length) / mullions, height / 2, 0]} size={[0.035, height, 0.04]} material={materials.steel} cast={false} />
      ))}
    </group>
  );
}

/** A glass balustrade with a steel handrail along a slab edge, a warm light strip under the edge. */
export function Rail({ from, to, y, strip }: { from: Vec2; to: Vec2; y: number; strip: boolean }) {
  const { materials } = useLook();
  const { mid, length, yaw } = along(from, to);
  const posts = Math.max(1, Math.round(length / 3));
  return (
    <group position={[mid[0], y, mid[1]]} rotation={[0, yaw, 0]}>
      <mesh geometry={GEOMETRY.box} material={materials.railGlass} position={[0, 0.52, 0]} scale={[length, 0.9, 0.02]} />
      <Box position={[0, 1.0, 0]} size={[length, 0.05, 0.06]} material={materials.steel} cast={false} />
      {Array.from({ length: posts + 1 }, (_, index) => (
        <Box key={index} position={[-length / 2 + (index * length) / posts, 0.5, 0]} size={[0.03, 1.0, 0.03]} material={materials.steel} cast={false} />
      ))}
      {strip ? <mesh geometry={GEOMETRY.box} material={materials.light} position={[0, -0.27, 0]} scale={[length, 0.03, 0.05]} /> : null}
    </group>
  );
}

/** A stair: wooden treads on two steel stringers, glass balustrades either side. */
export function Stair({ stair }: { stair: StairDef }) {
  const { materials } = useLook();
  const [x0, y0, z0] = stair.from;
  const [x1, y1, z1] = stair.to;
  const run = Math.hypot(x1 - x0, z1 - z0);
  const rise = y1 - y0;
  const steps = Math.ceil(rise / 0.19);
  const yaw = Math.atan2(x1 - x0, z1 - z0);
  const slope = Math.atan2(rise, run);
  const length = Math.hypot(run, rise);
  const half = stair.width / 2;
  return (
    <group position={stair.from} rotation={[0, yaw, 0]}>
      {Array.from({ length: steps }, (_, index) => (
        <Box key={index} position={[0, ((index + 1) * rise) / steps - 0.025, ((index + 0.5) * run) / steps]} size={[stair.width, 0.05, run / steps + 0.04]} material={materials.wood} />
      ))}
      {[-1, 1].map((side) => (
        <group key={side}>
          <Box position={[side * (half + 0.03), rise / 2 - 0.12, run / 2]} size={[0.05, 0.26, length]} rotation={[-slope, 0, 0]} material={materials.steel} />
          <mesh geometry={GEOMETRY.box} material={materials.railGlass} position={[side * (half + 0.07), rise / 2 + 0.5, run / 2]} rotation={[-slope, 0, 0]} scale={[0.02, 0.85, length]} />
          <Box position={[side * (half + 0.07), rise / 2 + 0.95, run / 2]} size={[0.05, 0.05, length]} rotation={[-slope, 0, 0]} material={materials.steel} cast={false} />
        </group>
      ))}
    </group>
  );
}

/** An office chair facing `yaw`, its seat centred on `position`. */
export function Chair({ position, yaw, y }: { position: Vec2; yaw: number; y: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]} rotation={[0, yaw, 0]}>
      <Cylinder position={[0, 0.22, 0]} radius={0.03} height={0.4} material={materials.steel} />
      <Cylinder position={[0, 0.02, 0]} radius={0.26} height={0.03} material={materials.steel} low />
      <Box position={[0, 0.45, 0]} size={[0.48, 0.07, 0.46]} material={materials.fabricDark} />
      <Box position={[0, 0.78, -0.24]} size={[0.46, 0.58, 0.06]} material={materials.fabricDark} />
    </group>
  );
}

/** A desk: a wooden top on steel frames, one or two monitors whose screens light up in their user's colour. */
export function Desk({ position, yaw, y, monitors, wide, lit, identity }: { position: Vec2; yaw: number; y: number; monitors: 1 | 2; wide?: boolean; lit: boolean; identity?: string }) {
  const { materials } = useLook();
  const screen = useMemo(() => (identity ? screenMaterial(identity) : undefined), [identity]);
  useEffect(() => () => screen?.dispose(), [screen]);
  const width = wide ? 2.0 : 1.6;
  const screens = monitors === 2 ? [-0.3, 0.3] : [0];
  return (
    <group position={[position[0], y, position[1]]} rotation={[0, yaw, 0]}>
      <Box position={[0, 0.74, 0]} size={[width, 0.05, 0.8]} material={materials.deskTop} />
      {[-1, 1].map((side) => (
        <Box key={side} position={[side * (width / 2 - 0.06), 0.36, 0]} size={[0.05, 0.72, 0.7]} material={materials.steel} />
      ))}
      {screens.map((offset) => (
        <group key={offset} position={[offset, 0, 0.22]} rotation={[0, monitors === 2 ? -offset * 0.6 : 0, 0]}>
          <Box position={[0, 0.85, 0.05]} size={[0.04, 0.2, 0.04]} material={materials.steel} />
          <Box position={[0, 1.06, 0.06]} size={[0.56, 0.34, 0.03]} material={materials.screenFrame} />
          <mesh geometry={GEOMETRY.plane} material={lit && screen ? screen : materials.screenOff} position={[0, 1.06, 0.04]} rotation={[0, Math.PI, 0]} scale={[0.52, 0.3, 1]} />
        </group>
      ))}
      <Box position={[0.05, 0.775, -0.12]} size={[0.42, 0.02, 0.14]} material={materials.screenFrame} cast={false} />
    </group>
  );
}

/** A sofa `length` long, facing `yaw`. */
export function Sofa({ position, yaw, y, length }: { position: Vec2; yaw: number; y: number; length: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]} rotation={[0, yaw, 0]}>
      <Box position={[0, 0.2, 0]} size={[length, 0.4, 0.85]} material={materials.fabric} />
      <Box position={[0, 0.62, -0.34]} size={[length, 0.5, 0.18]} material={materials.fabric} />
      {[-1, 1].map((side) => (
        <Box key={side} position={[side * (length / 2 - 0.08), 0.5, 0]} size={[0.16, 0.26, 0.85]} material={materials.fabric} />
      ))}
    </group>
  );
}

export function CoffeeTable({ position, size, y }: { position: Vec2; size: Vec2; y: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]}>
      <Box position={[0, 0.4, 0]} size={[size[0], 0.05, size[1]]} material={materials.woodLight} />
      <Box position={[0, 0.2, 0]} size={[size[0] * 0.8, 0.36, size[1] * 0.7]} material={materials.steel} />
    </group>
  );
}

export function RoundTable({ position, radius, y, height = 0.74 }: { position: Vec2; radius: number; y: number; height?: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]}>
      <Cylinder position={[0, height, 0]} radius={radius} height={0.05} material={materials.woodLight} />
      <Cylinder position={[0, height / 2, 0]} radius={0.05} height={height} material={materials.steel} />
      <Cylinder position={[0, 0.02, 0]} radius={radius * 0.5} height={0.04} material={materials.steel} />
    </group>
  );
}

export function MeetingTable({ position, size, y }: { position: Vec2; size: Vec2; y: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]}>
      <Box position={[0, 0.74, 0]} size={[size[0], 0.06, size[1]]} material={materials.wood} />
      {[-1, 1].map((side) => (
        <Box key={side} position={[side * size[0] * 0.3, 0.36, 0]} size={[0.12, 0.72, size[1] * 0.6]} material={materials.steel} />
      ))}
    </group>
  );
}

export function Stool({ position, y }: { position: Vec2; y: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]}>
      <Cylinder position={[0, 0.74, 0]} radius={0.18} height={0.06} material={materials.fabricDark} />
      <Cylinder position={[0, 0.37, 0]} radius={0.025} height={0.72} material={materials.steel} />
    </group>
  );
}

export function Bench({ position, yaw, y, length }: { position: Vec2; yaw: number; y: number; length: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]} rotation={[0, yaw, 0]}>
      <Box position={[0, 0.43, 0]} size={[length, 0.06, 0.45]} material={materials.wood} />
      {[-1, 1].map((side) => (
        <Box key={side} position={[side * (length / 2 - 0.12), 0.2, 0]} size={[0.06, 0.4, 0.4]} material={materials.steel} />
      ))}
    </group>
  );
}

export function Reception({ position, yaw, y }: { position: Vec2; yaw: number; y: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]} rotation={[0, yaw, 0]}>
      <Box position={[0, 0.55, 0]} size={[2.6, 1.1, 0.7]} material={materials.woodLight} />
      <Box position={[0, 1.12, 0.05]} size={[2.7, 0.04, 0.85]} material={materials.wood} />
      <Box position={[0, 0.06, 0]} size={[2.62, 0.12, 0.72]} material={materials.steel} cast={false} />
    </group>
  );
}

export function Plant({ position, y, size }: { position: Vec2; y: number; size: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]} scale={size}>
      <Cylinder position={[0, 0.22, 0]} radius={0.22} height={0.44} material={materials.planter} />
      <mesh geometry={GEOMETRY.blob} material={materials.leaf} position={[0, 0.72, 0]} scale={[0.62, 0.7, 0.62]} castShadow />
      <mesh geometry={GEOMETRY.blob} material={materials.leafLight} position={[0.12, 0.98, 0.05]} scale={[0.4, 0.46, 0.4]} castShadow />
    </group>
  );
}

/** The atrium's tree, in a wide planter that doubles as a seat edge. */
export function Tree({ position, y }: { position: Vec2; y: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y, position[1]]}>
      <Cylinder position={[0, 0.22, 0]} radius={0.8} height={0.44} material={materials.planter} />
      <Cylinder position={[0, 0.45, 0]} radius={0.74} height={0.03} material={materials.leaf} cast={false} />
      <Cylinder position={[0, 1.6, 0]} radius={0.07} height={2.4} material={materials.wood} />
      <mesh geometry={GEOMETRY.blob} material={materials.leaf} position={[0, 3.0, 0]} scale={[1.9, 1.5, 1.9]} castShadow />
      <mesh geometry={GEOMETRY.blob} material={materials.leafLight} position={[0.45, 3.5, 0.2]} scale={[1.2, 1.0, 1.2]} castShadow />
      <mesh geometry={GEOMETRY.blob} material={materials.leafLight} position={[-0.4, 2.6, -0.3]} scale={[1.1, 0.9, 1.1]} castShadow />
    </group>
  );
}

/** A pendant lamp hanging `drop` below `height`: a cord and a shade glowing underneath. */
export function Pendant({ position, y, height, drop }: { position: Vec2; y: number; height: number; drop: number }) {
  const { materials } = useLook();
  return (
    <group position={[position[0], y + height, position[1]]}>
      <Cylinder position={[0, -drop / 2, 0]} radius={0.006} height={drop} material={materials.steel} cast={false} />
      <mesh geometry={GEOMETRY.cone} material={materials.screenFrame} position={[0, -drop - 0.12, 0]} scale={[0.42, 0.26, 0.42]} />
      <mesh geometry={GEOMETRY.disc} material={materials.light} position={[0, -drop - 0.24, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={0.36} />
    </group>
  );
}

export function Beam({ from, to, y, height }: { from: Vec2; to: Vec2; y: number; height: number }) {
  const { materials } = useLook();
  const { mid, length, yaw } = along(from, to);
  return <Box position={[mid[0], y + height, mid[1]]} rotation={[0, yaw, 0]} size={[length, 0.12, 0.1]} material={materials.steel} />;
}

/** A material showing a canvas drawn by `draw`; drawn again (a new texture) when the theme's colours change. */
function useCanvas(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void, colors: SceneColors) {
  const material = useMemo(() => {
    const surface = typeof document === "undefined" ? undefined : canvasTexture(width, height);
    if (surface) draw(surface.context);
    return new MeshBasicMaterial({ map: surface?.texture, transparent: true, toneMapped: false, side: DoubleSide });
    // `draw` is a new closure every render; what it draws only changes with the colours.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height, colors]);
  useEffect(
    () => () => {
      material.map?.dispose();
      material.dispose();
    },
    [material],
  );
  return material;
}

/** A whiteboard: on legs in a room, or hung on a wall. */
export function Whiteboard({ position, yaw, y, width, wall, seed = 1 }: { position: Vec2; yaw: number; y: number; width: number; wall?: boolean; seed?: number }) {
  const { materials, colors } = useLook();
  const face = useCanvas(512, 320, (context) => drawWhiteboard(context, colors, seed), colors);
  const height = width * 0.6;
  const centre = wall ? 1.45 : 1.25;
  return (
    <group position={[position[0], y, position[1]]} rotation={[0, yaw, 0]}>
      <Box position={[0, centre, 0]} size={[width + 0.06, height + 0.06, 0.04]} material={materials.steel} />
      <mesh geometry={GEOMETRY.plane} material={face} position={[0, centre, 0.025]} scale={[width, height, 1]} />
      {wall
        ? null
        : [-1, 1].map((side) => <Box key={side} position={[side * (width / 2), 0.55, 0]} size={[0.04, 1.1, 0.04]} material={materials.steel} />)}
    </group>
  );
}

/** A big wall screen showing a calm dashboard. */
export function WallScreen({ position, yaw, size, seed }: { position: Vec3; yaw: number; size: Vec2; seed: number }) {
  const { materials, colors } = useLook();
  const face = useCanvas(512, 256, (context) => drawDashboard(context, colors, seed), colors);
  return (
    <group position={position} rotation={[0, yaw, 0]}>
      <Box position={[0, 0, 0]} size={[size[0] + 0.08, size[1] + 0.08, 0.05]} material={materials.screenFrame} cast={false} />
      <mesh geometry={GEOMETRY.plane} material={face} position={[0, 0, 0.03]} scale={[size[0], size[1], 1]} />
    </group>
  );
}

export function Partition({ from, to, y, height }: { from: Vec2; to: Vec2; y: number; height: number }) {
  const { materials } = useLook();
  const { mid, length, yaw } = along(from, to);
  return <Box position={[mid[0], y + height / 2, mid[1]]} rotation={[0, yaw, 0]} size={[length, height, 0.08]} material={materials.fabric} />;
}

/** A room's sign: its name and a line icon. */
export function Sign({ text, icon, position, yaw, width }: { text: string; icon: SignIcon; position: Vec3; yaw: number; width: number }) {
  const { colors } = useLook();
  const face = useCanvas(640, 128, (context) => drawSign(context, text, icon, colors), colors);
  return <mesh geometry={GEOMETRY.plane} material={face} position={position} rotation={[0, yaw, 0]} scale={[width, width / 5, 1]} />;
}

export function Brand({ text, position, width }: { text: string; position: Vec3; width: number }) {
  const { colors } = useLook();
  const face = useCanvas(1024, 256, (context) => drawBrand(context, text, colors), colors);
  return <mesh geometry={GEOMETRY.plane} material={face} position={position} scale={[width, width / 4, 1]} />;
}
