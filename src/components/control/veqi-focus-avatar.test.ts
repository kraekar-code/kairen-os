import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { missingVoiceKey } from "@/components/speech/useVeqiVoice";

const avatar = readFileSync(join(process.cwd(), "src/components/control/veqi-focus-avatar.tsx"), "utf8");
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

test("Veqi Focus draws the face canvas with no mask, fade or opacity class", () => {
  const canvas = avatar.match(/<canvas[^>]*className="([^"]*)"/)?.[1] ?? "";
  assert.notEqual(canvas, "");
  assert.doesNotMatch(canvas, /opacity|mask|veil|fade|stage/);
});

test("the avatar button carries the sidebar's graduated black shadow on all four sides, with no size change", () => {
  assert.match(avatar, /"veqi-avatar-depth group relative block shrink-0 rounded-full/);
  const rule = css.match(/\.veqi-avatar-depth \{([^}]*)\}/)?.[1] ?? "";
  for (const offset of ["0 -12px", "0 12px", "-12px 0", "12px 0"]) assert.ok(rule.includes(`${offset} 32px -18px var(--depth-shadow-color)`), offset);
  assert.match(css, /\.app-sidebar-glass \{[^}]*0 12px 32px -18px var\(--depth-shadow-color\)/);
  assert.match(avatar, /h-12 w-12/); // compact size unchanged
});

test("the status label sits under the conversation button in a row of fixed height that is always rendered", () => {
  const status = avatar.match(/<p role="status"[^>]*className="([^"]*)"/);
  assert.ok(status, "the status row exists");
  assert.match(status[1], /\bh-5\b/); // one line reserved, empty or not
  assert.match(status[1], /text-muted-foreground/); // the themed token, readable in light and dark
  assert.ok(avatar.indexOf('role="status"') > avatar.indexOf("End conversation"), "label comes after the button");
  assert.ok(avatar.indexOf('role="status"') > avatar.indexOf("veqi-focus-avatar-clearance"), "label comes after the face");
  assert.doesNotMatch(avatar, /compact \|\| !status/); // not conditionally mounted
});

test("Veqi Focus draws no halo around the face, and the face is at a 1.5 scale (it was 0.6)", () => {
  assert.ok(!avatar.includes("veqi-focus-halo"));
  assert.ok(!css.includes("veqi-focus-halo"));
  assert.ok(!/shadow-\[/.test(avatar.match(/<span[^>]*radial-gradient[^>]*>/)?.[0] ?? ""));
  const scale = Number(avatar.match(/FOCUS_FACE_SCALE = ([\d.]+)/)?.[1]);
  assert.equal(scale, 1.5);
  assert.match(avatar, /FOCUS_FACE_SCALE/); // every non-compact avatar, on desktop and phone widths, uses it
  assert.match(avatar, /absolute inset-x-\[-25%\] inset-y-\[-70%\] h-\[240%\] w-\[150%\]/); // same width and centre as before, taller
});

test("Veqi Focus canvas is taller than wide so the forehead and chin are not cropped, with the same width", () => {
  const canvas = avatar.match(/<canvas[^>]*className="([^"]*)"/)?.[1] ?? "";
  const width = Number(canvas.match(/ w-\[(\d+)%\]/)?.[1]);
  const height = Number(canvas.match(/ h-\[(\d+)%\]/)?.[1]);
  const inset = Number(canvas.match(/inset-y-\[-(\d+)%\]/)?.[1]);
  assert.equal(width, 150); // horizontal proportions unchanged
  // The face is min(width, height) * 1.5 = 2.25 button widths; it spans about 1.04 of that vertically.
  assert.ok(height >= 1.04 * 2.25 * 100, "canvas must hold the whole face vertically");
  assert.equal(height, 100 + 2 * inset); // centred on the button, as before
});

test("Veqi Focus avatar is 160% of its former size alone and 120% beside the thread, with a width transition", () => {
  const alone = avatar.match(/AVATAR_ALONE_SIZE = "([^"]*)"/)?.[1] ?? "";
  const beside = avatar.match(/AVATAR_BESIDE_THREAD_SIZE = "([^"]*)"/)?.[1] ?? "";
  assert.match(alone, /^w-\[max\(4rem,min\(100%,14\.4rem,.*\)\)\] sm:w-\[max\(4rem,min\(100%,22\.4rem,.*\)\)\]$/); // 80% of w-72 and 28rem, at most
  assert.match(beside, /^w-\[min\(100%,31\.2rem,calc\(\(100cqh-11rem\)\/2\.34\)\)\]$/); // 80% of 39rem, at most
  assert.match(avatar, /size === "md" \? AVATAR_ALONE_SIZE : AVATAR_BESIDE_THREAD_SIZE/);
  assert.match(avatar, /transition-\[width\] duration-500/);
});

test("beside the thread, the avatar and its talk button fit their column, so the button never lands on the composer", () => {
  const beside = avatar.match(/AVATAR_BESIDE_THREAD_SIZE = "([^"]*)"/)?.[1] ?? "";
  const [, reserved, ratio] = beside.match(/100cqh-(\d+)rem\)\/([\d.]+)/)?.map(Number) ?? [];
  const clearance = Number(avatar.match(/clearance="" className="aspect-\[100\/(\d+)\]/)?.[1]) / 100;
  assert.ok(ratio >= 1 + 2 * clearance - 1e-9, "the height of the button and its two clearances, in widths");
  // pt-4, gap-4 and mt-6, the waves' h-10 row, gap-4 less -mt-2, the h-5 status and pb-6, in rem.
  assert.ok(reserved >= 1 + 1 + 1.5 + 2.75 + 0.5 + 1.25 + 1.5);
  const focus = readFileSync(join(process.cwd(), "src/components/control/veqi-focus.tsx"), "utf8");
  assert.match(focus, /data-veqi-focus-display-area="" className="hidden [^"]*\[container-type:size\]/); // what cqh measures
});

test("alone, the talk button shows without scrolling: the avatar is held to the height of the thread area", () => {
  const alone = avatar.match(/AVATAR_ALONE_SIZE = "([^"]*)"/)?.[1] ?? "";
  const limits = [...alone.matchAll(/100cqh-(\d+)rem\)\/([\d.]+)/g)].map((match) => match.slice(1).map(Number));
  assert.equal(limits.length, 2, "on a phone and from sm");
  // As beside the thread, plus the area's own py-4.
  for (const [reserved, ratio] of limits) assert.ok(reserved >= 9.5 + 2 && ratio >= 2.34);
  const focus = readFileSync(join(process.cwd(), "src/components/control/veqi-focus.tsx"), "utf8");
  assert.match(focus, /empty && "\[container-type:size\]"/); // what cqh measures
});

test("Veqi Focus says a voice key is missing before the owner tries to talk", () => {
  assert.equal(missingVoiceKey({ provider: "openai", ready: false }), "OpenAI");
  assert.equal(missingVoiceKey({ provider: "elevenlabs", ready: false }), "ElevenLabs");
  for (const payload of [{ provider: "openai", ready: true }, { provider: "openai" }, undefined]) assert.equal(missingVoiceKey(payload), undefined);
  assert.match(avatar, /href="\/settings\/connection"[^>]*>\s*<MicrophoneIcon \/>\s*Add a key to talk/);
});

test("Veqi Focus styles keep no mask rule over the face", () => {
  assert.ok(!css.includes(".veqi-focus-stage"));
  assert.ok(!avatar.includes("veqi-focus-stage"));
});

test("Veqi Focus shows no listening caption, keeps the end button lower, and leaves room above the avatar", () => {
  assert.match(avatar, /phase === "listening" \? undefined/);
  assert.match(avatar, /gap-4 pt-4 pb-6/);
  assert.match(avatar, /<div className="mt-6 flex max-w-full items-center justify-center gap-3">/);
  assert.match(avatar, /"End conversation"/);
});

test("Veqi Focus centres the face and the talk button on the display area, with symmetric bars", () => {
  // Both places that show the full avatar centre it in a full-width flex box, at every window width:
  // alone (390 and 1280 px) in the thread area, beside the thread (from lg, 1280 px) in its half column.
  const focus = readFileSync(join(process.cwd(), "src/components/control/veqi-focus.tsx"), "utf8");
  assert.match(focus, /data-veqi-focus-display-area="" className="hidden w-\[50%\] max-w-\[42rem\] shrink-0 items-center justify-center [^"]*lg:flex">\s*<VeqiFocusAvatar [^>]*\/>/);
  assert.match(focus, /data-veqi-focus-display-area="" className="flex min-h-full items-center justify-center px-4 py-4">\s*<VeqiFocusAvatar [^>]*size="md" \/>/);
  // The alone width (14.4rem = 230 px) fits a 390 px window's content box (390 - 2 x 16 px).
  assert.ok(14.4 * 16 <= 390 - 2 * 16);
  assert.match(avatar, /<Wave bars=\{leftWave\} mirrored \/>\s*\{missingKey[^?]*\? \(\s*<Link[\s\S]*<\/Link>\s*\) : \(\s*<button[\s\S]*<\/button>\s*\)\}\s*<Wave bars=\{rightWave\} \/>/);
  assert.match(avatar, /flex h-10 items-center gap-1", mirrored && "flex-row-reverse"/); // same bars, mirrored
});

test("Veqi Focus centres the face and the talk button horizontally, with or without the status label", () => {
  const root = avatar.match(/data-veqi-focus-avatar="" data-phase=\{phase\} className=\{cx\("([^"]*)"/)?.[1] ?? "";
  assert.match(root, /\bmx-auto\b/);
  assert.match(root, /\bflex-col\b/);
  assert.match(root, /\bitems-center\b/);
  assert.match(avatar, /"w-full max-w-full gap-4 pt-4 pb-6"/);
  assert.match(avatar, /className=\{cx\("mx-auto flex shrink-0 flex-col"/);
  // The status label is a centred row of its own in the flow: showing or hiding it moves nothing sideways.
  assert.match(avatar, /<p role="status" data-veqi-focus-status="" className="-mt-2 h-5 text-sm leading-5 text-muted-foreground">/);
  assert.doesNotMatch(avatar, /\b(ml-0|-translate-x|left-0)\b/);
});

test("Veqi Focus shows neither the name nor the tagline under the avatar, only a live status when there is one, and no mute button over the bar", () => {
  assert.doesNotMatch(avatar, /Your AI partner/);
  assert.match(avatar, /\{compact \? null : \(\s*<p role="status"/); // the row is hidden only in the compact avatar
  assert.doesNotMatch(avatar, />Veqi<\/p>/);
  assert.doesNotMatch(avatar, /Mute microphone/);
  const focus = readFileSync(join(process.cwd(), "src/components/control/veqi-focus/composer.tsx"), "utf8");
  assert.match(focus, /mic\.muted \? "Unmute microphone" : "Mute microphone"/);
  assert.match(focus, /\{mic \? \(\s*<button[\s\S]*?<\/button>\s*\) : null\}\s*<form/); // beside the form, not inside it
});

test("Mission #487: the face starts inside the frame, centred with the button, and the status row cannot move it", () => {
  const top = avatar.match(/data-veqi-focus-avatar-clearance-top="" className="([^"]*)"/)?.[1];
  const bottom = avatar.match(/data-veqi-focus-avatar-clearance="" className="([^"]*)"/)?.[1];
  assert.ok(top, "a clearance block above the button");
  assert.equal(top, bottom); // equal room on both sides: the face is centred on the button
  const canvas = avatar.match(/<canvas[^>]*className="([^"]*)"/)?.[1] ?? "";
  const overflow = Number(canvas.match(/inset-y-\[-(\d+)%\]/)?.[1]);
  assert.ok(67 >= overflow * 0.95, "the top clearance covers the canvas overflow above the button");
  assert.ok(avatar.indexOf("clearance-top") < avatar.indexOf("aria-label={toggleLabel}"), "the room sits above the button");
  assert.match(avatar, /flex min-w-0 flex-col items-center text-center/); // face, button and status share one centre axis
  assert.ok(avatar.indexOf('role="status"') > avatar.indexOf("clearance-top")); // the status row is below the face
  assert.match(avatar.match(/<p role="status"[^>]*className="([^"]*)"/)?.[1] ?? "", /\bh-5\b/); // fixed height: no state moves the face
});

test("Veqi Focus keeps the status and the button below the face: a clearance block follows the avatar in the column, nothing overlays it", () => {
  assert.match(avatar, /data-veqi-focus-avatar-clearance="" className="aspect-\[100\/67\] w-full"/);
  const canvas = avatar.match(/<canvas[^>]*className="([^"]*)"/)?.[1] ?? "";
  const overflow = Number(canvas.match(/inset-y-\[-(\d+)%\]/)?.[1]);
  assert.ok(67 >= overflow * 0.95, "clearance must cover the canvas overflow below the button");
  const below = avatar.slice(avatar.indexOf('data-veqi-focus-avatar-clearance=""'));
  assert.equal(below.match(/className="[^"]*\babsolute\b[^"]*"/g), null); // label, status and button are in the flow
});
