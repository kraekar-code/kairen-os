import assert from "node:assert/strict";
import test from "node:test";
import { bytesToBase64, encodeAudioChunk, floatToPcm16, pcm16Bytes, resampleTo } from "./pcm";

test("float samples become signed 16-bit, clipping at the ends of the range", () => {
  const pcm = floatToPcm16(Float32Array.from([0, 1, -1, 0.5, 2, -2]));
  assert.deepEqual(Array.from(pcm), [0, 32767, -32768, 16383, 32767, -32768]);
});

test("PCM16 goes on the wire little-endian", () => {
  assert.deepEqual(Array.from(pcm16Bytes(Int16Array.from([1, -1, 256]))), [1, 0, 255, 255, 0, 1]);
});

test("halving the rate keeps every other sample, and a matching rate is left alone", () => {
  const samples = Float32Array.from([0, 0.25, 0.5, 0.75]);
  assert.deepEqual(Array.from(resampleTo(samples, 48_000, 24_000)), [0, 0.5]);
  assert.equal(resampleTo(samples, 24_000, 24_000), samples, "no copy when nothing changes");
});

test("resampling interpolates between samples rather than dropping to silence", () => {
  const out = resampleTo(Float32Array.from([0, 1]), 44_100, 24_000);
  assert.equal(out.length, 1);
  assert.equal(out[0], 0);
  const up = resampleTo(Float32Array.from([0, 1]), 24_000, 48_000);
  assert.equal(up.length, 4);
  assert.ok(up[1]! > 0 && up[1]! < 1, "an intermediate sample sits between its neighbours");
});

test("base64 matches the platform's own encoder, padding included", () => {
  for (const input of ["", "f", "fo", "foo", "foob", "fooba", "foobar", "les élèves ??"]) {
    const bytes = new Uint8Array(Buffer.from(input, "utf8"));
    assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"), input);
  }
  const noisy = new Uint8Array(512);
  for (let i = 0; i < noisy.length; i += 1) noisy[i] = (i * 7 + 13) % 256;
  assert.equal(bytesToBase64(noisy), Buffer.from(noisy).toString("base64"));
});

test("a captured block encodes to exactly the bytes the socket expects", () => {
  const encoded = encodeAudioChunk(Float32Array.from([0, 1, -1, 0]), 48_000, 24_000);
  // 48k → 24k halves the block; 0 and -1 survive as 0x0000 and 0x8000.
  assert.deepEqual(Array.from(Buffer.from(encoded, "base64")), [0, 0, 0, 0x80]);
});

test("an empty block encodes to nothing rather than throwing", () => {
  assert.equal(encodeAudioChunk(new Float32Array(0), 48_000), "");
});
