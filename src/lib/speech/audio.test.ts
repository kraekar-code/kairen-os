import assert from "node:assert/strict";
import test from "node:test";
import { audioFilename, baseMimeType, isSupportedAudioType, pickRecordingMimeType } from "./audio";

test("codec parameters are not part of the container", () => {
  assert.equal(baseMimeType("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(baseMimeType("AUDIO/MP4"), "audio/mp4");
});

test("only containers the provider accepts pass validation", () => {
  assert.equal(isSupportedAudioType("audio/webm;codecs=opus"), true);
  assert.equal(isSupportedAudioType("audio/mp4"), true);
  assert.equal(isSupportedAudioType("video/mp4"), false);
  assert.equal(isSupportedAudioType("application/octet-stream"), false);
  assert.equal(isSupportedAudioType(""), false);
});

test("the upload is named after its container, because the provider routes on the extension", () => {
  assert.equal(audioFilename("audio/webm;codecs=opus"), "dictation.webm");
  assert.equal(audioFilename("audio/mp4"), "dictation.mp4");
  assert.equal(audioFilename("audio/mpeg"), "dictation.mp3");
  assert.equal(audioFilename("audio/unknown"), "dictation.webm");
});

test("the recorder takes the first container this browser supports", () => {
  assert.equal(pickRecordingMimeType((type) => type === "audio/webm;codecs=opus"), "audio/webm;codecs=opus");
  // Safari: no WebM, but MP4.
  assert.equal(pickRecordingMimeType((type) => type === "audio/mp4"), "audio/mp4");
  assert.equal(pickRecordingMimeType(() => false), undefined);
  // A browser with no support check lets MediaRecorder choose its default.
  assert.equal(pickRecordingMimeType(undefined), undefined);
});

test("a browser that throws on an unknown type is treated as not supporting it", () => {
  const isSupported = (type: string) => {
    if (type !== "audio/mp4") throw new TypeError("unsupported");
    return true;
  };
  assert.equal(pickRecordingMimeType(isSupported), "audio/mp4");
});
