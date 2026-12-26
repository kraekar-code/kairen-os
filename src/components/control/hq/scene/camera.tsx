"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, type RefObject } from "react";
import { Vector3, type OrthographicCamera } from "three";
import { MapControls } from "three/examples/jsm/controls/MapControls.js";
import { CAMERA, FLOOR_Y, roomById, type HqRole, type RoomId, type Vec3 } from "../config";
import type { HqWorld } from "../world";

/**
 * HQ's camera: orthographic and isometric, looking in through the open
 * cut-away. Drag pans, the wheel zooms, the right button turns a little (the
 * angles are held so the open sides always face the viewer). It flies to a
 * room or an agent in about a second, and follows an agent once it got there.
 */

export interface CameraApi {
  overview(): void;
  focusRoom(room: RoomId): void;
  /** Flies to the agent and keeps following it until the viewer drags. */
  followAgent(role: HqRole): void;
}

const OFFSET = new Vector3(...CAMERA.offset);
const AZIMUTH = Math.atan2(CAMERA.offset[0], CAMERA.offset[2]);
const POLAR = Math.acos(CAMERA.offset[1] / OFFSET.length());

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

interface Flight {
  start: number;
  fromTarget: Vector3;
  toTarget: Vector3;
  fromPosition: Vector3;
  toPosition: Vector3;
  fromZoom: number;
  toZoom: number;
}

export function CameraRig({ onReady, world, onUserMove }: { onReady: (api: CameraApi | null) => void; world: RefObject<HqWorld>; onUserMove: () => void }) {
  const get = useThree((state) => state.get);
  const size = useThree((state) => state.size);
  const controls = useRef<MapControls | null>(null);
  const flight = useRef<Flight | null>(null);
  const following = useRef<HqRole | null>(null);
  const elapsed = useRef(0);
  const sizeRef = useRef(size);
  useEffect(() => {
    sizeRef.current = size;
  }, [size]);
  const userMove = useRef(onUserMove);
  useEffect(() => {
    userMove.current = onUserMove;
  }, [onUserMove]);

  useEffect(() => {
    // Read from the store, not from a hook's return value: the camera is changed in place.
    const { camera, gl } = get();
    const ortho = camera as OrthographicCamera;
    const overviewZoom = () => Math.min(sizeRef.current.width, sizeRef.current.height * 1.25) / CAMERA.overviewSpan;
    const map = new MapControls(ortho, gl.domElement);
    map.target.set(...CAMERA.target);
    ortho.position.copy(map.target).add(OFFSET);
    ortho.zoom = overviewZoom();
    ortho.updateProjectionMatrix();
    map.enableDamping = true;
    map.dampingFactor = 0.12;
    map.screenSpacePanning = true;
    map.minZoom = overviewZoom() * 0.55;
    map.maxZoom = overviewZoom() * 6;
    map.minAzimuthAngle = AZIMUTH - 0.45;
    map.maxAzimuthAngle = AZIMUTH + 0.45;
    map.minPolarAngle = POLAR - 0.3;
    map.maxPolarAngle = POLAR + 0.2;
    map.update();
    const onStart = () => {
      flight.current = null;
      if (following.current) {
        following.current = null;
        userMove.current();
      }
    };
    map.addEventListener("start", onStart);
    controls.current = map;

    const fly = (target: Vec3, zoom: number) => {
      const toTarget = new Vector3(...target);
      // Keep the viewer's current angle: only the point looked at and the zoom change.
      const offset = ortho.position.clone().sub(map.target);
      flight.current = { start: elapsed.current, fromTarget: map.target.clone(), toTarget, fromPosition: ortho.position.clone(), toPosition: toTarget.clone().add(offset), fromZoom: ortho.zoom, toZoom: zoom };
    };
    const span = () => Math.min(sizeRef.current.width, sizeRef.current.height * 1.25);

    onReady({
      overview() {
        following.current = null;
        const toTarget = new Vector3(...CAMERA.target);
        flight.current = { start: elapsed.current, fromTarget: map.target.clone(), toTarget, fromPosition: ortho.position.clone(), toPosition: toTarget.clone().add(OFFSET), fromZoom: ortho.zoom, toZoom: overviewZoom() };
      },
      focusRoom(id) {
        following.current = null;
        const room = roomById(id);
        const width = room.rect.x[1] - room.rect.x[0];
        const depth = room.rect.z[1] - room.rect.z[0];
        fly([(room.rect.x[0] + room.rect.x[1]) / 2, FLOOR_Y[room.floor] + 1, (room.rect.z[0] + room.rect.z[1]) / 2], span() / (Math.max(width, depth) + 7));
      },
      followAgent(role) {
        const [x, y, z] = world.current.view(role, Date.now()).position;
        fly([x, y + 1, z], span() / 11);
        following.current = role;
      },
    });
    return () => {
      map.removeEventListener("start", onStart);
      map.dispose();
      controls.current = null;
      onReady(null);
    };
  }, [onReady, get, world]);

  useFrame((state, delta) => {
    elapsed.current += delta;
    const map = controls.current;
    if (!map) return;
    const ortho = state.camera as OrthographicCamera;
    const current = flight.current;
    if (current) {
      const t = Math.min(1, (elapsed.current - current.start) / CAMERA.flySeconds);
      const k = ease(t);
      map.target.lerpVectors(current.fromTarget, current.toTarget, k);
      ortho.position.lerpVectors(current.fromPosition, current.toPosition, k);
      ortho.zoom = current.fromZoom + (current.toZoom - current.fromZoom) * k;
      ortho.updateProjectionMatrix();
      if (t >= 1) flight.current = null;
    } else if (following.current) {
      const [x, y, z] = world.current.view(following.current, Date.now()).position;
      const goal = new Vector3(x, y + 1, z);
      const step = goal.sub(map.target).multiplyScalar(1 - Math.exp(-delta * 4));
      map.target.add(step);
      ortho.position.add(step);
    }
    map.update();
  });
  return null;
}
