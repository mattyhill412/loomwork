// The one place that converts between the exported model (glTF, as three.js holds it) and Unity's own values.
// glTF is right-handed and Unity left-handed: the exporter mirrors x (LoomworkAssetExport.cs, Glb.Node), so positions
// swap the sign of x, and rotations swap the signs of y and z. Scales are the same. three.js keeps colours linear;
// Unity's Inspector and `new Color()` use sRGB. Shine is Unity smoothness, 1 - roughness.
// Everything outside this file, the user interface and the worker's brief included, speaks Unity.
import type { UnityRgb, UnityVec3 } from "@shared/wave17";

export type Quat = [number, number, number, number];

const DEG = Math.PI / 180;

/** Rounded to `digits` decimals, never -0: exported floats read 29.999998 where the game says 30. */
export function tidy(n: number, digits = 5): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f + 0;
}
const tidy3 = (x: number, y: number, z: number, digits?: number): UnityVec3 => [tidy(x, digits), tidy(y, digits), tidy(z, digits)];

/** Its own inverse. */
export const flipPosition = ([x, y, z]: UnityVec3): UnityVec3 => [-x + 0, y, z];
/** Its own inverse. */
export const flipRotation = ([x, y, z, w]: Quat): Quat => [x, -y + 0, -z + 0, w];

export const positionToUnity = (gltf: UnityVec3): UnityVec3 => tidy3(...flipPosition(gltf));
export const scaleToUnity = (gltf: UnityVec3): UnityVec3 => tidy3(...gltf);

/** Quaternion.Euler: degrees, turning about z, then x, then y. */
export function quatFromEuler([ex, ey, ez]: UnityVec3): Quat {
  const [sx, sy, sz] = [ex, ey, ez].map((a) => Math.sin((a * DEG) / 2));
  const [cx, cy, cz] = [ex, ey, ez].map((a) => Math.cos((a * DEG) / 2));
  const [x, y, z, w] = [cy * sx, sy * cx, -sy * sx, cy * cx]; // y * x
  return [x * cz + y * sz, y * cz - x * sz, z * cz + w * sz, w * cz - z * sz]; // … * z
}

/** Unity's localEulerAngles for a Unity quaternion, each angle in (-180, 180]. */
export function eulerFromQuat(q: Quat): UnityVec3 {
  const len = Math.hypot(...q) || 1;
  const [x, y, z, w] = q.map((v) => v / len);
  const sin = Math.min(1, Math.max(-1, 2 * (x * w - y * z)));
  const out =
    Math.abs(sin) > 0.999999
      ? [Math.asin(sin), Math.atan2(2 * (y * w - x * z), 1 - 2 * (y * y + z * z)), 0] // straight up or down: only one of y and z counts
      : [Math.asin(sin), Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y)), Math.atan2(2 * (x * y + z * w), 1 - 2 * (x * x + z * z))];
  return tidy3(out[0] / DEG, out[1] / DEG, out[2] / DEG, 3);
}

export const rotationToUnity = (gltf: Quat): UnityVec3 => eulerFromQuat(flipRotation(gltf));
export const rotationToGltf = (euler: UnityVec3): Quat => flipRotation(quatFromEuler(euler));

/** The same angle in (-180, 180]. */
export function wrapDegrees(a: number): number {
  const r = (((a % 360) + 360) % 360) + 0;
  return tidy(r > 180 ? r - 360 : r, 3);
}

/** How far apart two rotations are, in degrees, however their angles are written. */
export function degreesBetween(a: UnityVec3, b: UnityVec3): number {
  const p = quatFromEuler(a);
  const q = quatFromEuler(b);
  // atan2 stays exact for tiny differences, where acos doesn't.
  const dot = Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3]);
  const diff = Math.min(Math.hypot(...p.map((v, i) => v - q[i])), Math.hypot(...p.map((v, i) => v + q[i])));
  return (4 * Math.atan2(diff / 2, Math.sqrt(Math.max(0, (1 + dot) / 2)))) / DEG;
}

const toSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

export const colourToUnity = (linear: UnityRgb): UnityRgb => linear.map((c) => tidy(clamp01(toSrgb(c)), 4)) as UnityRgb;
export const colourToLinear = (srgb: UnityRgb): UnityRgb => srgb.map((c) => toLinear(clamp01(c))) as UnityRgb;

/** Smoothness from roughness, and back. */
export const flipShine = (v: number): number => tidy(clamp01(1 - v), 4);

export const hexOf = (c: UnityRgb): string => `#${c.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")).join("")}`;
export function rgbOf(hex: string): UnityRgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => tidy(v / 255, 4)) as UnityRgb;
}
