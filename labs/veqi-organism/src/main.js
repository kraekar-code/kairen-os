import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import GUI from 'lil-gui';
import { vertexShader, fragmentShader } from './shaders.js';
import { VoiceInput } from './audio.js';

// --- State targets ---------------------------------------------------------
// Every value here is eased toward, never snapped, so transitions stay fluid.
const STATES = {
  idle:      { motion: 0.35, open: 0.35, density: 0.6, speed: 0.55, emissive: 0.85, pulse: 0.0,  focus: 0.0,  voiceGain: 0.0, label: 'Idle',      hint: 'Veqi is resting…' },
  listening: { motion: 0.55, open: 0.75, density: 0.8, speed: 0.8,  emissive: 1.05, pulse: 0.15, focus: 0.0,  voiceGain: 0.7, label: 'Listening', hint: 'Veqi is hearing you…' },
  thinking:  { motion: 0.3,  open: 0.05, density: 2.2, speed: 0.4,  emissive: 0.95, pulse: 0.35, focus: 1.0,  voiceGain: 0.0, label: 'Thinking',  hint: 'Veqi is reflecting…' },
  speaking:  { motion: 0.75, open: 1.0,  density: 1.0, speed: 0.95, emissive: 1.25, pulse: 1.0,  focus: 0.1,  voiceGain: 1.0, label: 'Speaking',  hint: 'Veqi is answering…' },
};

// Per-state colour sets (deep, violet, magenta, pink, indigo), blended on transition.
const PALETTES = {
  idle:      ['#1a0b4a', '#5b2bd6', '#a43cff', '#e89dff', '#2f3cff'],
  listening: ['#06134a', '#1f4dff', '#3c8cff', '#8ff0ff', '#2a5cff'],
  thinking:  ['#3a2002', '#c98a12', '#ffb21e', '#ffe38a', '#e0961a'],
  speaking:  ['#4a0828', '#e0207a', '#ff3a6e', '#ffc4d0', '#b01fd0'],
};
const PALETTE_KEYS = ['uDeep', 'uViolet', 'uMagenta', 'uPink', 'uIndigo'];
const paletteColors = Object.fromEntries(
  Object.entries(PALETTES).map(([k, hexes]) => [k, hexes.map(h => new THREE.Color(h))]),
);

const params = {
  state: 'idle',
  intensity: 1.0,
  speed: 1.0,
  emissive: 1.0,
  transparency: 0.55,
  bloom: 0.55,
  voice: 0.0,
  voiceSource: 'simulated',
  autoRotate: true,
};

// --- Renderer / scene ------------------------------------------------------
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x000000, 1);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
camera.position.set(0, 0.3, 7.6);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.enablePan = false;
controls.target.set(0, -0.15, 0);
controls.minDistance = 3.5;
controls.maxDistance = 14;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.25;


const shared = {
  uTime: { value: 0 },
  uOpen: { value: 0.35 },
  uMotion: { value: 0.35 },
  uDensity: { value: 0.6 },
  uVoice: { value: 0 },
  uBreath: { value: 0 },
  uEmissive: { value: 1 },
  uOpacity: { value: 1 },
  uPulse: { value: 0 },
  uFocus: { value: 0 },
};
PALETTE_KEYS.forEach((key, i) => (shared[key] = { value: paletteColors.idle[i].clone() }));

// Ribbon layout: a handful of wide silk bands of varied sweep and size,
// interleaved so they read as one folded volume rather than separate limbs.
const RIBBONS = [
  { seed: 0.00, sweep: 4.2, width: 0.95, radius: 1.05, tilt: 0.25 },
  { seed: 0.17, sweep: 3.6, width: 0.80, radius: 0.85, tilt: -0.45 },
  { seed: 0.31, sweep: 4.8, width: 1.05, radius: 1.20, tilt: 0.65 },
  { seed: 0.46, sweep: 3.2, width: 0.70, radius: 0.70, tilt: -0.15 },
  { seed: 0.58, sweep: 4.4, width: 0.90, radius: 1.10, tilt: 0.9 },
  { seed: 0.72, sweep: 3.9, width: 0.85, radius: 0.95, tilt: -0.8 },
  { seed: 0.86, sweep: 5.0, width: 0.60, radius: 0.60, tilt: 0.4 },
];

const organism = new THREE.Group();
scene.add(organism);
const geometry = new THREE.PlaneGeometry(1, 1, 320, 64);
geometry.translate(0.5, 0.5, 0); // uv and position both in [0,1]

for (const r of RIBBONS) {
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      ...shared,
      uSeed: { value: r.seed },
      uSweep: { value: r.sweep },
      uWidth: { value: r.width },
      uRadius: { value: r.radius },
      uTilt: { value: r.tilt },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,          // premultiplied, additive-ish
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // shader moves vertices outside the plane bounds
  organism.add(mesh);
}
organism.scale.setScalar(0.85);

// Faint dust of light far behind, kept sparse so the organism stays the subject.
{
  const n = 220, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = 6 + Math.random() * 10, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
    pos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0x8a5cff, size: 0.025, transparent: true, opacity: 0.35, depthWrite: false })));
}

// --- Post ------------------------------------------------------------------
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.1, 0.35);
composer.addPass(bloom);
composer.addPass(new OutputPass());

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.position.setLength(w < h ? 10 : 7.6);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// --- UI --------------------------------------------------------------------
const labelEl = document.getElementById('stateLabel');
const hintEl = document.getElementById('stateHint');
const waveBars = [...document.querySelectorAll('#wave i')];
const buttons = [...document.querySelectorAll('#states button')];

function setState(name) {
  params.state = name;
  buttons.forEach(b => b.classList.toggle('active', b.dataset.state === name));
  labelEl.textContent = STATES[name].label;
  hintEl.textContent = STATES[name].hint;
  gui.controllersRecursive().forEach(c => c.updateDisplay());
}
buttons.forEach(b => b.addEventListener('click', () => setState(b.dataset.state)));
window.addEventListener('keydown', e => {
  const map = { 1: 'idle', 2: 'listening', 3: 'thinking', 4: 'speaking' };
  if (map[e.key]) setState(map[e.key]);
});

const gui = new GUI({ title: 'Organism' });
gui.add(params, 'state', Object.keys(STATES)).name('State').onChange(setState);
gui.add(params, 'intensity', 0, 2, 0.01).name('Movement');
gui.add(params, 'speed', 0.1, 3, 0.01).name('Speed');
gui.add(params, 'emissive', 0.2, 2.5, 0.01).name('Emissive');
gui.add(params, 'transparency', 0, 1, 0.01).name('Transparency');
gui.add(params, 'bloom', 0, 2, 0.01).name('Bloom');
const voiceFolder = gui.addFolder('Voice');
const voiceInput = new VoiceInput();
const fileInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*' });
fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;
  params.voiceSource = 'audio file';
  setState('speaking');
  await voiceInput.playFile(file, () => {
    if (params.voiceSource === 'audio file') setState('idle');
  });
});
const voiceActions = {
  loadAudio: () => fileInput.click(),
};
voiceFolder.add(params, 'voiceSource', ['simulated', 'microphone', 'audio file', 'manual']).name('Source').listen()
  .onChange(async src => {
    voiceInput.stop();
    if (src === 'microphone') {
      try {
        await voiceInput.useMicrophone();
        setState('listening');
      } catch (err) {
        console.warn('Microphone unavailable', err);
        params.voiceSource = 'simulated';
      }
    } else if (src === 'audio file') {
      fileInput.click();
    }
  });
voiceFolder.add(voiceActions, 'loadAudio').name('Play audio file (Veqi speaks)…');
voiceFolder.add(params, 'voice', 0, 1, 0.01).name('Amplitude').listen();
gui.add(params, 'autoRotate').name('Auto rotate').onChange(v => (controls.autoRotate = v));
if (window.innerWidth < 640) gui.close();

// --- Animation -------------------------------------------------------------
const cur = { ...STATES.idle };
const clock = new THREE.Clock();
let organismTime = 0;
let voiceSmooth = 0;

// Speech-like envelope: syllables riding on phrases with short pauses.
function syntheticVoice(t, state) {
  if (state === 'speaking') {
    const phrase = Math.max(0, Math.sin(t * 0.55) + 0.35);
    const syll = Math.pow(Math.abs(Math.sin(t * 7.3 + Math.sin(t * 2.1) * 1.5)), 1.5);
    return Math.min(1, phrase * (0.25 + 0.75 * syll) * 0.85);
  }
  if (state === 'listening') {
    const burst = Math.max(0, Math.sin(t * 0.8 + Math.sin(t * 0.3) * 2.0));
    return 0.6 * burst * Math.abs(Math.sin(t * 9.1 + Math.sin(t * 3.7)));
  }
  return 0;
}

function tick() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  const target = STATES[params.state];
  const k = 1 - Math.exp(-dt * 1.4);
  for (const key of ['motion', 'open', 'density', 'speed', 'emissive', 'pulse', 'focus', 'voiceGain']) {
    cur[key] += (target[key] - cur[key]) * k;
  }

  const pal = paletteColors[params.state];
  PALETTE_KEYS.forEach((key, i) => shared[key].value.lerp(pal[i], k));

  if (params.voiceSource === 'simulated') params.voice = syntheticVoice(t, params.state);
  else if (params.voiceSource !== 'manual') params.voice = voiceInput.level();
  // Real audio always drives the organism; the simulated envelope follows the state.
  const gain = params.voiceSource === 'simulated' || params.voiceSource === 'manual' ? cur.voiceGain : Math.max(cur.voiceGain, 0.6);
  const voiceIn = params.voice * gain;
  voiceSmooth += (voiceIn - voiceSmooth) * (1 - Math.exp(-dt * (voiceIn > voiceSmooth ? 18 : 6)));

  organismTime += dt * cur.speed * params.speed;
  const breathRate = 0.9 - 0.35 * cur.focus;
  const breath = Math.sin(organismTime * breathRate) * 0.7 + Math.sin(organismTime * breathRate * 2.3 + 1.0) * 0.3;
  const pulseBeat = cur.pulse * (0.5 + 0.5 * Math.sin(organismTime * 3.2)) ;

  shared.uTime.value = organismTime;
  shared.uMotion.value = cur.motion * params.intensity;
  shared.uOpen.value = cur.open;
  shared.uDensity.value = cur.density;
  shared.uVoice.value = voiceSmooth;
  shared.uBreath.value = breath;
  shared.uPulse.value = cur.pulse;
  shared.uFocus.value = cur.focus;
  shared.uEmissive.value = cur.emissive * params.emissive * (1 + 0.08 * breath + 0.18 * pulseBeat);
  shared.uOpacity.value = 1.6 * (1 - params.transparency) + 0.15;

  // Slow drift in space; not a spin.
  organism.position.y = 0.3 + Math.sin(t * 0.31) * 0.08;
  organism.rotation.x = Math.sin(t * 0.17) * 0.12;
  organism.rotation.z = Math.sin(t * 0.13 + 1.0) * 0.1;
  organism.rotation.y += dt * 0.04 * cur.speed;

  bloom.strength = params.bloom * (0.85 + 0.25 * cur.emissive + 0.4 * voiceSmooth);

  const level = params.state === 'idle' ? 0.08 + 0.04 * (0.5 + 0.5 * breath) : params.state === 'thinking' ? 0.15 + 0.1 * pulseBeat : 0.1 + voiceSmooth;
  waveBars.forEach((b, i) => {
    const shape = 1 - Math.abs(i - 3) / 4;
    const jitter = 0.6 + 0.4 * Math.sin(t * 9 + i * 1.7);
    b.style.height = `${6 + 28 * level * shape * jitter}px`;
  });

  controls.update();
  composer.render();
  requestAnimationFrame(tick);
}
tick();
