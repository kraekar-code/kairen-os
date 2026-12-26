"use client";

import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AgentFigure } from "./agents/figure";
import { CAMERA, FLOOR_Y, HQ_ROLES, type FloorId, type HqRole, type RoomId } from "./config";
import type { HoverStore } from "./hover";
import { mix, sceneColors, type HqPalette } from "./palette";
import { CameraRig, type CameraApi } from "./scene/camera";
import { Building } from "./scene/building";
import { applyColors, createMaterials } from "./scene/materials";
import { HqLookContext } from "./scene/primitives";
import type { HqWorld } from "./world";

/**
 * Kairen HQ in 3D, loaded in the browser only: the building, the agents
 * walking the world's paths, the warm lights, the isometric camera.
 */

export interface HqSceneProps {
  world: RefObject<HqWorld>;
  palette: HqPalette;
  topFloor: FloorId;
  litDesks: ReadonlySet<string>;
  selected: HqRole | null;
  hover: HoverStore;
  /** Receives the camera's controls once the scene is up (null when it goes). */
  onCamera: (api: CameraApi | null) => void;
  onSelectAgent: (role: HqRole) => void;
  onSelectRoom: (room: RoomId) => void;
  /** The viewer dragged: the camera stopped following. */
  onUserMove: () => void;
}

/** Steps the world once per frame, before the figures read it. */
function WorldClock({ world }: { world: RefObject<HqWorld> }) {
  useFrame((_, delta) => world.current.step(Math.min(delta, 0.1)));
  return null;
}

export default function HqScene({ world, palette, topFloor, litDesks, selected, hover, onCamera, onSelectAgent, onSelectRoom, onUserMove }: HqSceneProps) {
  const colors = useMemo(() => sceneColors(palette), [palette]);
  const [materials] = useState(createMaterials);
  // The shared materials are repainted in place: every mesh using one follows the theme at once.
  useEffect(() => applyColors(materials, colors), [materials, colors]);
  useEffect(() => () => Object.values(materials).forEach((material) => material.dispose()), [materials]);
  const look = useMemo(() => ({ materials, colors }), [materials, colors]);

  const top = useRef<FloorId>(topFloor);
  useEffect(() => {
    top.current = topFloor;
  }, [topFloor]);
  const [hoveredRoom, setHoveredRoom] = useState<RoomId | null>(null);

  const hoverRoom = (room: RoomId | null, event?: ThreeEvent<PointerEvent>) => {
    setHoveredRoom(room);
    hover.set(room && event ? { kind: "room", id: room, x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY } : null);
  };
  const hoverAgent = (role: HqRole | null, event?: ThreeEvent<PointerEvent>) => {
    if (role) setHoveredRoom(null);
    hover.set(role && event ? { kind: "agent", id: role, x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY } : null);
  };

  const [cx, , cz] = CAMERA.target;
  return (
    <Canvas
      orthographic
      flat
      shadows
      dpr={[1, 2]}
      camera={{ position: [cx + CAMERA.offset[0], CAMERA.offset[1], cz + CAMERA.offset[2]], zoom: 25, near: 0.1, far: 400 }}
      gl={{ antialias: true }}
      className="absolute! inset-0"
      onPointerMissed={() => hover.set(null)}
      onPointerLeave={() => {
        setHoveredRoom(null);
        hover.set(null);
      }}
    >
      <color attach="background" args={[colors.background]} />
      <hemisphereLight args={[mix(colors.surface, colors.light, 0.3), colors.floor, colors.dark ? 1.5 : 1.5]} />
      <ambientLight intensity={colors.dark ? 0.5 : 0.55} color={colors.light} />
      <directionalLight
        position={[16, 26, 14]}
        intensity={colors.dark ? 1.6 : 1.9}
        color={mix(colors.light, colors.surface, 0.5)}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-20}
        shadow-camera-right={20}
        shadow-camera-top={20}
        shadow-camera-bottom={-20}
        shadow-camera-near={1}
        shadow-camera-far={80}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
      />
      <HqLookContext.Provider value={look}>
        <WorldClock world={world} />
        <Building topFloor={topFloor} litDesks={litDesks} hoveredRoom={hoveredRoom} onRoomHover={hoverRoom} onRoomSelect={onSelectRoom} />
        {HQ_ROLES.map((role) => (
          <AgentFigure key={role} role={role} world={world} colors={colors} topFloor={top} clock={Date.now} onHover={hoverAgent} onSelect={onSelectAgent} selected={selected === role} />
        ))}
      </HqLookContext.Provider>
      <CameraRig onReady={onCamera} world={world} onUserMove={onUserMove} />
      {/* A ground beyond the footprint catches the building's shadow. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, FLOOR_Y[0] - 0.31, 0]} receiveShadow>
        <planeGeometry args={[90, 90]} />
        <shadowMaterial transparent opacity={colors.dark ? 0.35 : 0.12} />
      </mesh>
    </Canvas>
  );
}
