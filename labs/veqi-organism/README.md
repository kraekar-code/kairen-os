# Veqi Organism Lab

Standalone Vite + Three.js prototype of Veqi's living membrane organism.
Not part of the Next.js app (excluded from its lint, typecheck and build).

```bash
cd labs/veqi-organism
npm install
npm run dev     # http://localhost:5173
```

- Drag to orbit, scroll to zoom.
- States: buttons at the bottom, keys `1`–`4`, or the panel.
- Panel: movement, speed, emissive, transparency, bloom.
- Voice → Source:
  - *simulated*: synthetic speech envelope in Listening / Speaking;
  - *microphone*: your voice drives the amplitude (switches to Listening);
  - *audio file*: plays a file you pick, switches to Speaking while it plays,
    back to Idle when it ends; the sound drives the amplitude;
  - *manual*: drag the Amplitude slider.
- Each state has its own palette (Idle violet, Listening blue, Thinking gold,
  Speaking magenta), blended during transitions.

Structure: `src/shaders.js` bends seven plane strips into silk bands
(vertex shader, layered simplex noise + travelling ripples, normals by finite
differences) and lights them with fresnel glow and filament lines; `src/main.js`
eases uniforms toward per-state targets and drives a synthetic voice envelope.
`src/audio.js` measures loudness (RMS) from the microphone or an audio element;
any future audio stream (e.g. Veqi's TTS) can be connected the same way.
