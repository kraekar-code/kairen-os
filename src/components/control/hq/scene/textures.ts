import { CanvasTexture, SRGBColorSpace } from "three";
import type { SignIcon } from "../config";
import type { SceneColors } from "../palette";

/**
 * The few textures HQ draws itself on a canvas: room signs (a name and a
 * stroked icon), the big brand letters and the wall screens' dashboards.
 * Each is redrawn in the theme's colours when the theme changes.
 */

export function canvasTexture(width: number, height: number): { texture: CanvasTexture; context: CanvasRenderingContext2D } | undefined {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, context };
}

const FONT = "Inter, ui-sans-serif, system-ui, sans-serif";

function roundRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
}

/** A simple line icon in a `size` square at (x, y). */
function drawIcon(context: CanvasRenderingContext2D, icon: SignIcon, x: number, y: number, size: number) {
  const s = size;
  const c = (fx: number, fy: number): [number, number] => [x + fx * s, y + fy * s];
  context.beginPath();
  switch (icon) {
    case "compass":
      context.arc(...c(0.5, 0.5), s * 0.42, 0, Math.PI * 2);
      context.moveTo(...c(0.68, 0.32));
      context.lineTo(...c(0.42, 0.42));
      context.lineTo(...c(0.32, 0.68));
      context.lineTo(...c(0.58, 0.58));
      context.closePath();
      break;
    case "chart":
      context.moveTo(...c(0.1, 0.9));
      context.lineTo(...c(0.9, 0.9));
      context.moveTo(...c(0.15, 0.7));
      context.lineTo(...c(0.4, 0.45));
      context.lineTo(...c(0.6, 0.6));
      context.lineTo(...c(0.88, 0.2));
      break;
    case "shield":
      context.moveTo(...c(0.5, 0.06));
      context.lineTo(...c(0.86, 0.2));
      context.quadraticCurveTo(...c(0.86, 0.75), ...c(0.5, 0.94));
      context.quadraticCurveTo(...c(0.14, 0.75), ...c(0.14, 0.2));
      context.closePath();
      break;
    case "rocket":
      context.moveTo(...c(0.5, 0.06));
      context.quadraticCurveTo(...c(0.78, 0.3), ...c(0.66, 0.72));
      context.lineTo(...c(0.34, 0.72));
      context.quadraticCurveTo(...c(0.22, 0.3), ...c(0.5, 0.06));
      context.moveTo(...c(0.42, 0.84));
      context.lineTo(...c(0.42, 0.94));
      context.moveTo(...c(0.58, 0.84));
      context.lineTo(...c(0.58, 0.94));
      break;
    case "code":
      context.moveTo(...c(0.32, 0.25));
      context.lineTo(...c(0.08, 0.5));
      context.lineTo(...c(0.32, 0.75));
      context.moveTo(...c(0.68, 0.25));
      context.lineTo(...c(0.92, 0.5));
      context.lineTo(...c(0.68, 0.75));
      break;
    case "check":
      context.arc(...c(0.5, 0.5), s * 0.42, 0, Math.PI * 2);
      context.moveTo(...c(0.3, 0.52));
      context.lineTo(...c(0.45, 0.66));
      context.lineTo(...c(0.72, 0.36));
      break;
    case "people":
      context.arc(...c(0.35, 0.32), s * 0.14, 0, Math.PI * 2);
      context.moveTo(...c(0.79, 0.36));
      context.arc(...c(0.67, 0.36), s * 0.12, 0, Math.PI * 2);
      context.moveTo(...c(0.1, 0.88));
      context.quadraticCurveTo(...c(0.35, 0.45), ...c(0.6, 0.88));
      context.moveTo(...c(0.56, 0.62));
      context.quadraticCurveTo(...c(0.8, 0.5), ...c(0.92, 0.84));
      break;
    case "target":
      context.arc(...c(0.5, 0.5), s * 0.42, 0, Math.PI * 2);
      context.moveTo(...c(0.76, 0.5));
      context.arc(...c(0.5, 0.5), s * 0.26, 0, Math.PI * 2);
      context.moveTo(...c(0.58, 0.5));
      context.arc(...c(0.5, 0.5), s * 0.08, 0, Math.PI * 2);
      break;
    case "pen":
      context.moveTo(...c(0.2, 0.8));
      context.lineTo(...c(0.25, 0.6));
      context.lineTo(...c(0.7, 0.15));
      context.lineTo(...c(0.85, 0.3));
      context.lineTo(...c(0.4, 0.75));
      context.closePath();
      break;
    case "coffee":
      context.moveTo(...c(0.15, 0.35));
      context.lineTo(...c(0.7, 0.35));
      context.lineTo(...c(0.64, 0.88));
      context.lineTo(...c(0.21, 0.88));
      context.closePath();
      context.moveTo(...c(0.7, 0.45));
      context.quadraticCurveTo(...c(0.95, 0.5), ...c(0.67, 0.72));
      context.moveTo(...c(0.35, 0.08));
      context.lineTo(...c(0.35, 0.24));
      context.moveTo(...c(0.5, 0.08));
      context.lineTo(...c(0.5, 0.24));
      break;
    case "door":
      context.rect(...c(0.25, 0.08), s * 0.5, s * 0.84);
      context.moveTo(...c(0.62, 0.52));
      context.arc(...c(0.6, 0.52), s * 0.02, 0, Math.PI * 2);
      break;
  }
  context.stroke();
}

/** A room sign: a name and its icon on a plaque. */
export function drawSign(context: CanvasRenderingContext2D, text: string, icon: SignIcon, colors: SceneColors) {
  const { width, height } = context.canvas;
  context.clearRect(0, 0, width, height);
  roundRect(context, 4, 4, width - 8, height - 8, 18);
  context.fillStyle = colors.surface;
  context.fill();
  context.lineWidth = 3;
  context.strokeStyle = colors.border;
  context.stroke();
  context.strokeStyle = colors.accent;
  context.lineWidth = 7;
  context.lineCap = "round";
  context.lineJoin = "round";
  const iconSize = height * 0.5;
  drawIcon(context, icon, height * 0.28, (height - iconSize) / 2, iconSize);
  context.fillStyle = colors.foreground;
  context.textBaseline = "middle";
  let size = height * 0.36;
  context.font = `600 ${size}px ${FONT}`;
  const room = width - height * 1.1;
  while (context.measureText(text).width > room && size > 12) {
    size -= 2;
    context.font = `600 ${size}px ${FONT}`;
  }
  context.fillText(text, height * 0.95, height / 2 + 2);
}

/** The brand letters, on nothing. */
export function drawBrand(context: CanvasRenderingContext2D, text: string, colors: SceneColors) {
  const { width, height } = context.canvas;
  context.clearRect(0, 0, width, height);
  context.fillStyle = colors.dark ? colors.light : colors.surface;
  context.textBaseline = "middle";
  context.textAlign = "center";
  context.font = `700 ${height * 0.78}px ${FONT}`;
  context.fillText(text, width / 2, height / 2 + height * 0.04);
}

/** A calm dashboard: a title bar, a few bars and a line, in the theme's status colours. */
export function drawDashboard(context: CanvasRenderingContext2D, colors: SceneColors, seed: number) {
  const { width, height } = context.canvas;
  context.fillStyle = colors.screenOff;
  context.fillRect(0, 0, width, height);
  context.fillStyle = colors.accent;
  context.fillRect(width * 0.05, height * 0.08, width * 0.3, height * 0.06);
  const bars = 7;
  for (let index = 0; index < bars; index += 1) {
    const value = 0.25 + 0.6 * Math.abs(Math.sin(seed * 3.1 + index * 1.7));
    context.fillStyle = index === bars - 1 ? colors.success : colors.info;
    const barWidth = (width * 0.5) / bars;
    context.fillRect(width * 0.05 + index * barWidth * 1.15, height * (0.9 - value * 0.6), barWidth * 0.8, height * value * 0.6);
  }
  context.strokeStyle = colors.warning;
  context.lineWidth = height * 0.02;
  context.beginPath();
  for (let index = 0; index <= 10; index += 1) {
    const x = width * (0.65 + index * 0.03);
    const y = height * (0.7 - 0.35 * Math.abs(Math.sin(seed + index * 0.6)));
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.stroke();
}

/** Marker strokes on a whiteboard. */
export function drawWhiteboard(context: CanvasRenderingContext2D, colors: SceneColors, seed: number) {
  const { width, height } = context.canvas;
  context.fillStyle = colors.board;
  context.fillRect(0, 0, width, height);
  context.lineWidth = 5;
  context.lineCap = "round";
  const strokes = [colors.accent, colors.info, colors.success, colors.muted];
  for (let row = 0; row < 4; row += 1) {
    context.strokeStyle = strokes[(row + seed) % strokes.length];
    context.beginPath();
    const y = height * (0.2 + row * 0.18);
    context.moveTo(width * 0.08, y);
    context.lineTo(width * (0.3 + 0.4 * Math.abs(Math.sin(seed + row))), y);
    context.stroke();
  }
  context.strokeStyle = colors.accent;
  context.strokeRect(width * 0.66, height * 0.18, width * 0.24, height * 0.36);
}
