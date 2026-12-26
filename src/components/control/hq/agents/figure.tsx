"use client";

import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { MeshBasicMaterial, MeshStandardMaterial, type Group, type Mesh } from "three";
import { AGENTS, HQ_ROLES, type FloorId, type HqRole } from "../config";
import { stateColor, type SceneColors } from "../palette";
import { GEOMETRY } from "../scene/materials";
import type { HqWorld } from "../world";
import { blendJoints, poseJoints, standingJoints } from "./poses";

/**
 * One agent as a low-poly person, about 1.75 m tall: capsule limbs and torso,
 * a sphere head with its hair, the outfit of its identity. A ring on the
 * floor and a dot above the head carry its state's colour; the ring pulses
 * while blocked and bursts on a success.
 */

interface FigureProps {
  role: HqRole;
  world: RefObject<HqWorld>;
  colors: SceneColors;
  /** The highest floor shown: an agent above it is hidden. */
  topFloor: RefObject<FloorId>;
  /** The clock the world's celebrations use, in ms. */
  clock: () => number;
  onHover: (role: HqRole | null, event?: ThreeEvent<PointerEvent>) => void;
  onSelect: (role: HqRole) => void;
  selected: boolean;
}

/** A limb segment: a capsule hanging down from its joint. */
function Limb({ length, radius, material }: { length: number; radius: number; material: MeshStandardMaterial }) {
  return <mesh geometry={GEOMETRY.capsule} material={material} position={[0, -length / 2, 0]} scale={[radius * 2, length / 2, radius * 2]} castShadow />;
}

export function AgentFigure({ role, world, colors, topFloor, clock, onHover, onSelect, selected }: FigureProps) {
  const identity = AGENTS[role];
  const outfit = useMemo(
    () => ({
      shirt: new MeshStandardMaterial({ color: identity.shirt, roughness: 0.85 }),
      pants: new MeshStandardMaterial({ color: identity.pants, roughness: 0.9 }),
      skin: new MeshStandardMaterial({ color: identity.skin, roughness: 0.7 }),
      hair: new MeshStandardMaterial({ color: identity.hair, roughness: 0.9 }),
      shoes: new MeshStandardMaterial({ color: identity.pants, roughness: 0.6 }),
    }),
    [identity],
  );
  const ring = useMemo(() => new MeshBasicMaterial({ transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false }), []);
  const burst = useMemo(() => new MeshBasicMaterial({ transparent: true, opacity: 0, toneMapped: false, depthWrite: false }), []);
  const dot = useMemo(() => new MeshBasicMaterial({ toneMapped: false }), []);
  const cup = useMemo(() => new MeshStandardMaterial({ color: colors.surface, roughness: 0.5 }), [colors.surface]);
  useEffect(
    () => () => {
      for (const material of [...Object.values(outfit), ring, burst, dot, cup]) material.dispose();
    },
    [outfit, ring, burst, dot, cup],
  );

  const root = useRef<Group>(null);
  const body = useRef<Group>(null);
  const torso = useRef<Group>(null);
  const head = useRef<Group>(null);
  const hipL = useRef<Group>(null);
  const hipR = useRef<Group>(null);
  const kneeL = useRef<Group>(null);
  const kneeR = useRef<Group>(null);
  const shoulderL = useRef<Group>(null);
  const shoulderR = useRef<Group>(null);
  const elbowL = useRef<Group>(null);
  const elbowR = useRef<Group>(null);
  const cupMesh = useRef<Mesh>(null);
  const ringMesh = useRef<Mesh>(null);
  const burstMesh = useRef<Mesh>(null);
  const dotMesh = useRef<Mesh>(null);
  const joints = useRef(standingJoints());
  const phase = HQ_ROLES.indexOf(role) * 0.83;

  useFrame(({ clock: frameClock }, delta) => {
    const now = clock();
    const view = world.current.view(role, now);
    const t = frameClock.elapsedTime;
    blendJoints(joints.current, poseJoints(view.pose, t, phase), 1 - Math.exp(-delta * 9));
    const j = joints.current;
    root.current?.position.set(...view.position);
    root.current?.rotation.set(0, view.yaw, 0);
    if (root.current) root.current.visible = view.floor <= topFloor.current;
    body.current?.position.set(0, j.bodyY, 0);
    torso.current?.rotation.set(j.torsoPitch, 0, 0);
    head.current?.rotation.set(j.headPitch, j.headYaw, j.headRoll);
    hipL.current?.rotation.set(j.hipL, 0, 0);
    hipR.current?.rotation.set(j.hipR, 0, 0);
    kneeL.current?.rotation.set(j.kneeL, 0, 0);
    kneeR.current?.rotation.set(j.kneeR, 0, 0);
    shoulderL.current?.rotation.set(j.shoulderLX, 0, j.shoulderLZ);
    shoulderR.current?.rotation.set(j.shoulderRX, 0, j.shoulderRZ);
    elbowL.current?.rotation.set(j.elbowL, 0, 0);
    elbowR.current?.rotation.set(j.elbowR, 0, 0);
    if (cupMesh.current) cupMesh.current.visible = j.cup > 0.5;

    // The materials are reached through their meshes: three.js objects are changed in place, frame by frame.
    const color = stateColor(colors, view.state);
    const ringMaterial = ringMesh.current?.material as MeshBasicMaterial | undefined;
    const burstMaterial = burstMesh.current?.material as MeshBasicMaterial | undefined;
    const dotMaterial = dotMesh.current?.material as MeshBasicMaterial | undefined;
    ringMaterial?.color.set(color);
    dotMaterial?.color.set(color);
    const pulse = view.state === "blocked" ? 1 + 0.18 * Math.sin(t * 5) : 1;
    ringMesh.current?.scale.setScalar((selected ? 1.15 : 0.95) * pulse);
    if (ringMaterial) ringMaterial.opacity = view.state === "blocked" ? 0.55 + 0.35 * Math.sin(t * 5) : 0.85;
    // The success burst: a ring that widens and fades, again and again while the celebration lasts.
    if (burstMaterial) {
      const progress = (t * 0.9) % 1;
      burstMaterial.color.set(color);
      burstMaterial.opacity = view.state === "success" ? 0.7 * (1 - progress) : 0;
      burstMesh.current?.scale.setScalar(1 + 2.2 * progress);
    }
  });

  const hover = (event: ThreeEvent<PointerEvent>) => {
    if (!root.current?.visible) return;
    event.stopPropagation();
    onHover(role, event);
  };

  return (
    <group ref={root}>
      <mesh ref={ringMesh} geometry={GEOMETRY.ring} material={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]} scale={0.95} renderOrder={2} />
      <mesh ref={burstMesh} geometry={GEOMETRY.ring} material={burst} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.035, 0]} renderOrder={2} />
      <group ref={body}>
        {/* Legs: hip → thigh → knee → shin → shoe. */}
        {([
          [hipL, kneeL, 0.1],
          [hipR, kneeR, -0.1],
        ] as const).map(([hip, knee, x]) => (
          <group key={x} ref={hip} position={[x, 0.9, 0]}>
            <Limb length={0.45} radius={0.075} material={outfit.pants} />
            <group ref={knee} position={[0, -0.45, 0]}>
              <Limb length={0.43} radius={0.065} material={outfit.pants} />
              <mesh geometry={GEOMETRY.box} material={outfit.shoes} position={[0, -0.44, 0.05]} scale={[0.11, 0.07, 0.24]} castShadow />
            </group>
          </group>
        ))}
        <mesh geometry={GEOMETRY.box} material={outfit.pants} position={[0, 0.92, 0]} scale={[0.32, 0.14, 0.2]} castShadow />
        <group ref={torso} position={[0, 0.92, 0]}>
          <mesh geometry={GEOMETRY.capsule} material={outfit.shirt} position={[0, 0.3, 0]} scale={[0.36, 0.22, 0.22]} castShadow />
          {([
            [shoulderL, elbowL, 0.22],
            [shoulderR, elbowR, -0.22],
          ] as const).map(([shoulder, elbow, x]) => (
            <group key={x} ref={shoulder} position={[x, 0.5, 0]}>
              <Limb length={0.3} radius={0.055} material={outfit.shirt} />
              <group ref={elbow} position={[0, -0.29, 0]}>
                <Limb length={0.27} radius={0.048} material={outfit.skin} />
                <mesh geometry={GEOMETRY.sphere} material={outfit.skin} position={[0, -0.29, 0]} scale={0.1} />
                {x < 0 ? <mesh ref={cupMesh} geometry={GEOMETRY.cylinder} material={cup} position={[0, -0.32, 0.06]} scale={[0.08, 0.1, 0.08]} visible={false} /> : null}
              </group>
            </group>
          ))}
          <mesh geometry={GEOMETRY.cylinder} material={outfit.skin} position={[0, 0.57, 0]} scale={[0.09, 0.08, 0.09]} />
          <group ref={head} position={[0, 0.6, 0]}>
            <mesh geometry={GEOMETRY.sphere} material={outfit.skin} position={[0, 0.13, 0.01]} scale={[0.22, 0.25, 0.23]} castShadow />
            <Hair style={identity.hairStyle} hair={outfit.hair} hat={outfit.pants} />
          </group>
        </group>
        <mesh ref={dotMesh} geometry={GEOMETRY.sphere} material={dot} position={[0, 2.08, 0]} scale={0.11} />
      </group>
      {/* A generous invisible target, easier to hover and click than the thin figure. */}
      <mesh
        geometry={GEOMETRY.capsule}
        position={[0, 0.95, 0]}
        scale={[0.7, 0.75, 0.7]}
        onPointerOver={hover}
        onPointerMove={hover}
        onPointerOut={() => onHover(null)}
        onClick={(event) => {
          if (!root.current?.visible) return;
          event.stopPropagation();
          onSelect(role);
        }}
      >
        <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </mesh>
    </group>
  );
}

function Hair({ style, hair, hat }: { style: (typeof AGENTS)[HqRole]["hairStyle"]; hair: MeshStandardMaterial; hat: MeshStandardMaterial }) {
  const cap = <mesh geometry={GEOMETRY.cap} material={hair} position={[0, 0.15, 0]} scale={style === "buzz" ? [0.235, 0.24, 0.24] : [0.245, 0.27, 0.25]} rotation={[-0.25, 0, 0]} castShadow />;
  switch (style) {
    case "long":
      return (
        <>
          {cap}
          <mesh geometry={GEOMETRY.box} material={hair} position={[0, 0.02, -0.09]} scale={[0.22, 0.3, 0.07]} castShadow />
        </>
      );
    case "bun":
      return (
        <>
          {cap}
          <mesh geometry={GEOMETRY.sphere} material={hair} position={[0, 0.27, -0.09]} scale={0.11} castShadow />
        </>
      );
    case "hat":
      return (
        <>
          {cap}
          <mesh geometry={GEOMETRY.cylinder} material={hat} position={[0, 0.25, 0]} scale={[0.32, 0.02, 0.32]} castShadow />
          <mesh geometry={GEOMETRY.cylinder} material={hat} position={[0, 0.3, 0]} scale={[0.22, 0.1, 0.22]} castShadow />
        </>
      );
    default:
      return cap;
  }
}
