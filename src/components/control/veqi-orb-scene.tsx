"use client";

import { Canvas, useFrame } from "@react-three/fiber";
import { useRef } from "react";
import { AdditiveBlending, type Group, type Mesh } from "three";
import { EYE_FORM, EYE_SHAPE, MAX_TURN, type VeqiMood } from "./veqi-orb-model";

const RIM_VERTEX = `
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec4 position4 = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-position4.xyz);
  gl_Position = projectionMatrix * position4;
}`;

// The warm glowing edge of the glass, brightest where the surface turns away from the eye.
const RIM_FRAGMENT = `
varying vec3 vNormal;
varying vec3 vView;
void main() {
  float edge = pow(1.0 - abs(dot(vNormal, vView)), 2.6);
  gl_FragColor = vec4(vec3(1.0, 0.82, 0.52) * edge * 1.8, edge);
}`;

function Eye({ side, mood }: { side: -1 | 1; mood: VeqiMood }) {
  const dot = useRef<Mesh>(null);
  const bar = useRef<Mesh>(null);
  useFrame(({ clock }, delta) => {
    const shape = EYE_SHAPE[mood];
    const form = EYE_FORM[mood];
    // Both eyes blink together at rest, every 4.3 s.
    const closed = mood === "idle" && clock.elapsedTime % 4.3 < 0.12;
    const ease = 1 - Math.exp(-delta * 14);
    // The dot and the bar swap by scaling: the one not in use shrinks to nothing.
    if (dot.current) {
      const target = form === "dot" ? { x: shape.x, y: closed ? 0.012 : shape.y } : { x: 0.0001, y: 0.0001 };
      dot.current.scale.x += (target.x - dot.current.scale.x) * ease;
      dot.current.scale.y += (target.y - dot.current.scale.y) * ease;
    }
    if (bar.current) {
      const target = form === "bar" ? shape : { x: 0.0001, y: 0.0001 };
      bar.current.scale.x += (target.x - bar.current.scale.x) * ease;
      bar.current.scale.y += (target.y - bar.current.scale.y) * ease;
    }
  });
  const start = EYE_FORM[mood];
  return (
    <group position={[side * 0.27, 0.12, 0.97]}>
      <mesh ref={dot} scale={start === "dot" ? [EYE_SHAPE[mood].x, EYE_SHAPE[mood].y, 0.04] : [0.0001, 0.0001, 0.04]}>
        <sphereGeometry args={[1, 24, 16]} />
        <meshBasicMaterial color="#fff4d6" toneMapped={false} />
      </mesh>
      <mesh ref={bar} scale={start === "bar" ? [EYE_SHAPE[mood].x, EYE_SHAPE[mood].y, 0.03] : [0.0001, 0.0001, 0.03]}>
        <boxGeometry args={[2, 2, 1]} />
        <meshBasicMaterial color="#fff4d6" toneMapped={false} />
      </mesh>
    </group>
  );
}

function Orb({ mood, look }: { mood: VeqiMood; look: { current: { x: number; y: number } } }) {
  const head = useRef<Group>(null);
  useFrame(({ clock }, delta) => {
    const group = head.current;
    if (!group) return;
    const ease = 1 - Math.exp(-delta * 6);
    group.rotation.y += (look.current.x * MAX_TURN - group.rotation.y) * ease;
    group.rotation.x += (look.current.y * MAX_TURN - group.rotation.x) * ease;
    // Breathing: 2 % every 4 s at rest.
    const breath = mood === "idle" ? 1 + 0.01 * (1 - Math.cos((clock.elapsedTime * Math.PI) / 2)) : 1;
    group.scale.setScalar(breath);
  });
  return (
    <group ref={head}>
      <mesh>
        <sphereGeometry args={[1, 64, 48]} />
        <meshPhysicalMaterial color="#0c0b0a" roughness={0.12} metalness={0.25} clearcoat={1} clearcoatRoughness={0.05} />
      </mesh>
      <mesh scale={1.012}>
        <sphereGeometry args={[1, 64, 48]} />
        <shaderMaterial vertexShader={RIM_VERTEX} fragmentShader={RIM_FRAGMENT} transparent depthWrite={false} blending={AdditiveBlending} />
      </mesh>
      <Eye side={-1} mood={mood} />
      <Eye side={1} mood={mood} />
    </group>
  );
}

/** Veqi as a real 3D glass orb: the head turns toward `look`, the eyes take the mood's shape. Loaded on the client only. */
export default function VeqiOrbScene({ mood, look, size }: { mood: VeqiMood; look: { current: { x: number; y: number } }; size: number }) {
  return (
    <Canvas style={{ width: size, height: size }} camera={{ position: [0, 0, 3.4], fov: 40 }} dpr={[1, 2]} gl={{ alpha: true, antialias: true }}>
      <ambientLight intensity={0.25} />
      <pointLight position={[-2.5, 2.5, 3]} intensity={30} color="#ffe2b0" />
      <pointLight position={[2.5, -1.5, 2]} intensity={10} color="#d9a85a" />
      <Orb mood={mood} look={look} />
    </Canvas>
  );
}
