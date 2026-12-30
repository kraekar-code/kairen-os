/**
 * Pawbook, the invented application of the demo: a dog groomer's booking where
 * a comb comes down a long coat to the time you want, and untangles it.
 * The same drawing serves QA's pictures (`seed.mjs`) and the film.
 */
export const PAWBOOK = { ground: "#0f3b2d", cream: "#ffe9dc", pink: "#ff8ec2", light: "#ffb9d9", ink: "#33061c", skin: "#ffc9a8" };
const COAT = ["#ffe9dc", "#ffd0b8", "#f7b58f", "#ffdfca", "#e89b72"];
/** The head in profile, on a 430-wide screen. */
export const HEAD = "M236 236C214 206 178 206 164 226C152 243 122 252 74 268C58 273 50 281 53 291C56 301 70 304 86 303C112 304 140 314 158 328C172 338 177 350 176 372L262 372L286 300Z";
/** Nose, mouth, closed eye and lashes, drawn over the head. */
export const FACE = "M66 296Q100 298 122 288M140 258Q151 266 164 257M143 261L138 267M150 263L148 271M157 262L159 269";

/**
 * The coat, as [path, color, width], back to front: `behind` hairs go under the
 * head. It is smooth above `comb` and tangled below. Self-contained, so that a
 * page can receive it as text.
 */
export function coat(comb, colors, { bottom = 900, step = 4, count = 440, sway = 0 } = {}) {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const behind = Math.round(count * 0.52);
  return Array.from({ length: count }, (_, index) => {
    const front = index >= behind;
    const size = front ? count - behind : behind;
    const u = (((front ? index - behind : index) * 97) % size) / size;
    const x0 = mix(front ? 176 : 190, 246, u) + random() * 6;
    const y0 = mix(front ? 222 : 216, 250, u) - 14 * Math.sin(u * Math.PI) + random() * 1.5;
    const x1 = mix(front ? 150 : 120, 424, u ** 0.9) + random() * 10 - 5;
    const [phase, wide, tight, drift, end] = [Math.floor(u * 17) * 1.9, mix(12, 24, random()), mix(0.045, 0.062, random()), random(), mix(740, 900, random())];
    const color = colors[Math.floor(random() * colors.length)];
    const width = mix(1.1, 2.6, random());
    let path = "";
    for (let y = y0; y < Math.min(bottom, end); y += step) {
      const fall = ease(y0, y0 + 190, y);
      const tangle = ease(comb + 4, comb + 90, y);
      const x = mix(x0, x1, fall) + (1 - fall) * Math.sin((y - y0) / 70) * 18 * u
        + tangle * (Math.sin(y * tight + phase) * wide + Math.sin(y * 0.021 + phase * 2.3 + drift * 2) * 16 + Math.sin(y * 0.13 + drift * 9) * 3)
        + (1 - tangle) * Math.sin(y * 0.012 + u * 3 + sway) * mix(3, 9, ease(y0, 800, y)) * (sway ? 1 : 0.5);
      path += `${path ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return [path, color, Number(width.toFixed(1)), front];
  });
}
export const COAT_COLORS = COAT;

const FONT = "Familjen Grotesk, IBM Plex Sans, Helvetica, Arial, sans-serif";
const words = (x, y, size, content, fill = PAWBOOK.cream, more = "") => `<text x="${x}" y="${y}" font-size="${size}" font-weight="600" letter-spacing="${(-0.035 * size).toFixed(1)}" fill="${fill}" ${more}>${content}</text>`;
const dog = (comb, bottom) => {
  const hairs = coat(comb, COAT, { bottom, step: 9, count: 300 }).map(([path, color, width, front]) => [`<path d="${path}" stroke="${color}" stroke-width="${width + 0.5}"/>`, front]);
  const side = (front) => `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${hairs.filter((hair) => hair[1] === front).map(([hair]) => hair).join("")}</g>`;
  return `${side(false)}<path d="${HEAD}" fill="${PAWBOOK.skin}"/><ellipse cx="58" cy="281" rx="11" ry="9" fill="${PAWBOOK.ink}"/><path d="${FACE}" fill="none" stroke="${PAWBOOK.ink}" stroke-width="2.6" stroke-linecap="round"/>${side(true)}`;
};
const screen = (content) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" font-family="${FONT}"><rect width="800" height="500" fill="${PAWBOOK.ground}"/>${content}</svg>`).toString("base64")}`;

/** What QA saw when it opened the application: a time picked, the booking confirmed, the groomer's day. */
export const PAW_SCREENS = [
  ["01-pick-a-free-slot.png", screen(`<g transform="translate(330 -165) scale(1.08)">${dog(425, 640)}</g><rect x="-20" y="254" width="840" height="34" rx="12" fill="${PAWBOOK.pink}"/>${Array.from({ length: 66 }, (_, index) => `<rect x="${8 + index * 12.2}" y="284" width="5" height="56" rx="2.500" fill="${PAWBOOK.pink}"/>`).join("")}<rect x="36" y="216" width="212" height="104" rx="26" fill="${PAWBOOK.ink}"/>${words(58, 291, 74, "10:30")}${words(36, 78, 50, "Comb down")}${words(36, 128, 50, "to your time")}<rect x="36" y="404" width="330" height="64" rx="16" fill="${PAWBOOK.pink}"/>${words(60, 445, 28, "Book 10:30", PAWBOOK.ink)}${words(342, 445, 28, "$65", PAWBOOK.ink, 'text-anchor="end"')}`)],
  ["02-booking-confirmed.png", screen(`<g transform="translate(330 -165) scale(1.08)">${dog(2000, 640)}</g>${words(36, 150, 84, "Booked.")}${words(36, 206, 32, "Thursday at 10:30", PAWBOOK.light)}${words(36, 246, 32, "with Lola", PAWBOOK.light)}<rect x="36" y="404" width="300" height="64" rx="16" fill="${PAWBOOK.cream}"/>${words(60, 445, 28, "Add to calendar", PAWBOOK.ink)}`)],
  ["03-the-day-ahead.png", screen(`${words(36, 84, 58, "Thursday")}${words(764, 80, 28, "4 dogs", PAWBOOK.light, 'text-anchor="end"')}${[["9:00", "Milo", "Bath and brush"], ["10:30", "Bella", "Full groom"], ["2:00", "Oscar", "Nail trim"], ["3:30", "Luna", "Full groom"]].map(([hour, name, service], index) => { const [y, on] = [120 + index * 90, index === 1]; return `<rect x="36" y="${y}" width="728" height="78" rx="18" fill="${on ? PAWBOOK.pink : "#174a39"}"/>${words(60, y + 53, 40, hour, on ? PAWBOOK.ink : PAWBOOK.cream)}${words(210, y + 50, 30, name, on ? PAWBOOK.ink : PAWBOOK.cream)}${words(740, y + 49, 26, service, on ? PAWBOOK.ink : PAWBOOK.light, 'text-anchor="end"')}`; }).join("")}`)],
];
