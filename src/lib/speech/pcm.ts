import { REALTIME_SAMPLE_RATE } from "./realtime-contract";

/**
 * Turning what the microphone gives a browser into what a realtime
 * transcription socket takes (#109).
 *
 * `AudioContext` hands out mono float samples at whatever rate the hardware
 * runs — 44.1 or 48 kHz, not something a page chooses — and the socket wants
 * signed 16-bit little-endian PCM at 24 kHz, base64 in a JSON frame. That is
 * three small conversions, and they are here rather than inside the hook so
 * they can be checked against known values instead of against a microphone.
 *
 * No `Buffer`, no `btoa`: the same code runs in the browser and under the test
 * runner, so what ships is what is tested.
 */

/**
 * Linear interpolation. A microphone feed is bandlimited well below 12 kHz of
 * speech content, and the provider's own model does the real work, so a
 * resampler that is cheap and allocation-free per block is the right one here.
 */
export function resampleTo(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (!Number.isFinite(fromRate) || fromRate <= 0 || fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const length = Math.max(0, Math.floor(samples.length / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, samples.length - 1);
    const weight = position - left;
    out[i] = samples[left]! * (1 - weight) + samples[right]! * weight;
  }
  return out;
}

/** Float samples in [-1, 1] as signed 16-bit, clipping rather than wrapping. */
export function floatToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    // Asymmetric on purpose: 32767 is the largest positive value a signed
    // 16-bit sample can hold, and -32768 the smallest negative one.
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

/** Little-endian bytes, which is what PCM16 means on the wire. */
export function pcm16Bytes(pcm: Int16Array): Uint8Array {
  const bytes = new Uint8Array(pcm.length * 2);
  for (let i = 0; i < pcm.length; i += 1) {
    const sample = pcm[i]!;
    bytes[i * 2] = sample & 0xff;
    bytes[i * 2 + 1] = (sample >> 8) & 0xff;
  }
  return bytes;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += BASE64_ALPHABET[a >> 2];
    out += BASE64_ALPHABET[((a & 0x03) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[((b & 0x0f) << 2) | (c >> 6)] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[c & 0x3f] : "=";
  }
  return out;
}

/** One block of captured audio, ready to be appended to the input buffer. */
export function encodeAudioChunk(
  samples: Float32Array,
  fromRate: number,
  toRate: number = REALTIME_SAMPLE_RATE,
): string {
  return bytesToBase64(pcm16Bytes(floatToPcm16(resampleTo(samples, fromRate, toRate))));
}
