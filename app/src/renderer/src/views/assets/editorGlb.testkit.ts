// Test helper: a made-up model as the Unity export script writes it (mirrored x, linear colours, roughness, extras), with
// nested parts, same-named siblings, a shared material, a texture-like vertex-coloured part and a part with two materials.
import type { UnityRgb, UnityVec3 } from "@shared/wave17";

export interface TestNode {
  name: string;
  at?: UnityVec3;
  /** A Unity quaternion. */
  turn?: [number, number, number, number];
  size?: UnityVec3;
  /** Material numbers, one a submesh. */
  mats?: number[];
  painted?: boolean;
  children?: TestNode[];
}
export interface TestMaterial {
  name: string;
  file?: string;
  colour: UnityRgb;
  smoothness: number;
}

export const FROG_MATERIALS: TestMaterial[] = [
  { name: "Skin", colour: [0.3, 0.6, 0.29], smoothness: 0.15 },
  { name: "Gold", file: "Assets/Art/Gold.mat", colour: [0.89, 0.64, 0.23], smoothness: 0.7 },
  { name: "Dark", colour: [0.1, 0.11, 0.15], smoothness: 0.5 },
  { name: "Paint", colour: [1, 1, 1], smoothness: 0.2 },
];
const S = Math.SQRT1_2;
export const FROG: TestNode = {
  name: "Frog Boss",
  children: [
    {
      name: "Body",
      at: [0, 1, 0],
      size: [1.6, 1.2, 1.4],
      mats: [0],
      children: [
        { name: "Leg", at: [-0.5, -0.5, 0.2], size: [0.3, 0.5, 0.3], mats: [0] },
        { name: "Leg", at: [0.5, -0.5, 0.2], size: [0.3, 0.5, 0.3], mats: [0] },
        { name: "Belly", at: [0, -0.1, 0.45], size: [0.6, 0.6, 0.2], mats: [3], painted: true },
      ],
    },
    { name: "Head", at: [0, 1.9, 0.2], children: [{ name: "Crown", at: [0, 0.4, 0], size: [0.7, 0.25, 0.7], mats: [1, 2] }, { name: "Eye", at: [-0.3, 0.1, 0.5], size: [0.2, 0.2, 0.1], mats: [2] }] },
    // Turned 90° about x: its children's up isn't the model's.
    { name: "Staff", at: [1.2, 1, 0.3], turn: [S, 0, 0, S], children: [{ name: "Orb", at: [0, 0.6, 0], size: [0.3, 0.3, 0.3], mats: [1] }] },
    { name: "Socket", at: [0, 1, -1] },
  ],
};

// A unit cube, wound for glTF.
const P = [-0.5, 0.5].flatMap((x) => [-0.5, 0.5].flatMap((y) => [-0.5, 0.5].map((z) => [x, y, z])));
const QUADS = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

export function modelGlb(root: TestNode = FROG, materials: TestMaterial[] = FROG_MATERIALS, extras = true): Uint8Array {
  const pos = QUADS.flatMap((q) => q.flatMap((i) => P[i]));
  const normals = QUADS.flatMap((q) => {
    const c = [0, 1, 2].map((k) => q.reduce((n, i) => n + P[i][k], 0) / 2);
    return q.flatMap(() => c);
  });
  const paint = P.length ? QUADS.flatMap((_, f) => [0, 1, 2, 3].flatMap(() => (f % 2 ? [0.9, 0.8, 0.3, 1] : [0.4, 0.7, 0.9, 1]))) : [];
  const tris = QUADS.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((i) => f * 4 + i));
  const half = [tris.slice(0, 18), tris.slice(18)];
  const chunks = [new Float32Array(pos), new Float32Array(normals), new Float32Array(paint), new Uint32Array(tris), new Uint32Array(half[0]), new Uint32Array(half[1])];
  let offset = 0;
  const bufferViews = chunks.map((c) => {
    const v = { buffer: 0, byteOffset: offset, byteLength: c.byteLength };
    offset += c.byteLength;
    return v;
  });
  const accessors = [
    { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
    { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
    { bufferView: 2, componentType: 5126, count: 24, type: "VEC4" },
    ...[36, 18, 18].map((count, i) => ({ bufferView: 3 + i, componentType: 5125, count, type: "SCALAR" })),
  ];

  const nodes: object[] = [];
  const meshes: object[] = [];
  const add = (n: TestNode, path: string, index: string): number => {
    const isRoot = index === "";
    const children = (n.children ?? []).map((c, i) => add(c, isRoot ? c.name : `${path}/${c.name}`, `${isRoot ? "" : `${index}/`}${i}`));
    const [x, y, z] = n.at ?? [0, 0, 0];
    const [qx, qy, qz, qw] = n.turn ?? [0, 0, 0, 1];
    let mesh: number | undefined;
    if (n.mats) {
      const attributes = { POSITION: 0, NORMAL: 1, ...(n.painted ? { COLOR_0: 2 } : {}) };
      mesh = meshes.push({ primitives: n.mats.map((material, i) => ({ attributes, material, indices: n.mats!.length === 1 ? 3 : 4 + i })) }) - 1;
    }
    return (
      nodes.push({
        name: n.name,
        ...(isRoot ? {} : { translation: [-x, y, z], rotation: [qx, -qy, -qz, qw], scale: n.size ?? [1, 1, 1] }),
        ...(mesh === undefined ? {} : { mesh }),
        ...(children.length ? { children } : {}),
        ...(extras ? { extras: { loomwork: { path, index } } } : {}),
      }) - 1
    );
  };
  const top = add(root, "", "");
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [top] }],
    nodes,
    meshes,
    materials: materials.map((m) => ({
      name: m.name,
      pbrMetallicRoughness: { baseColorFactor: [...m.colour.map(linear), 1], metallicFactor: 0, roughnessFactor: 1 - m.smoothness },
      ...(extras ? { extras: { loomwork: { name: m.name, ...(m.file ? { file: m.file } : {}) } } } : {}),
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + offset).fill(0x20);
  const view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, jsonLength, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
  out.set(text, 20);
  view.setUint32(20 + jsonLength, offset, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true);
  let at = 28 + jsonLength;
  for (const c of chunks) {
    out.set(new Uint8Array(c.buffer), at);
    at += c.byteLength;
  }
  return out;
}
