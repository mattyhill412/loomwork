// Test helper for the fake Unity export: writes a GLB laid out exactly like LoomworkAssetExport.cs's Glb writer
// (positions, normals, UVs with v flipped, vertex colours, indices, an embedded PNG base-colour texture, 4-byte
// alignment after the image), so tests can check what the three.js viewer will be handed. Never starts Unity.
import { crc32, deflateSync } from "node:zlib";

/** A tiny RGBA PNG (w x h) filled from `pixel(x, y) -> [r, g, b, a]`. */
export function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) Buffer.from(pixel(x, y)).copy(raw, y * (w * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A low-poly quad (two triangles) as Unity would hand it over: Unity-space positions and UVs, per-vertex colours,
 * one material with a base colour and (optionally) a texture. `extras`: the hierarchy path and material file (wave 17).
 */
export function texturedQuadGlb({ texture = true, colors = true, extras = false } = {}) {
  const verts = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const normals = verts.map(() => [0, 0, -1]);
  const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const cols = [[1, 0, 0, 1], [0, 1, 0, 1], [0, 0, 1, 1], [1, 1, 1, 0.5]];
  const tris = [0, 2, 1, 0, 3, 2]; // Unity winding (clockwise)

  const parts = [];
  let length = 0;
  const views = [];
  const accessors = [];
  const align4 = () => {
    const pad = (4 - (length % 4)) % 4;
    if (pad) {
      parts.push(Buffer.alloc(pad));
      length += pad;
    }
  };
  const push = (buf, target) => {
    align4();
    views.push({ buffer: 0, byteOffset: length, byteLength: buf.length, ...(target ? { target } : {}) });
    parts.push(buf);
    length += buf.length;
    return views.length - 1;
  };
  const floats = (arr) => Buffer.from(new Float32Array(arr.flat()).buffer);

  const mirrored = verts.map(([x, y, z]) => [-x, y, z]);
  const min = [0, 1, 2].map((i) => Math.min(...mirrored.map((v) => v[i])));
  const max = [0, 1, 2].map((i) => Math.max(...mirrored.map((v) => v[i])));
  accessors.push({ bufferView: push(floats(mirrored), 34962), componentType: 5126, count: 4, type: "VEC3", min, max });
  accessors.push({ bufferView: push(floats(normals.map(([x, y, z]) => [-x, y, z])), 34962), componentType: 5126, count: 4, type: "VEC3" });
  accessors.push({ bufferView: push(floats(uvs.map(([u, v]) => [u, 1 - v])), 34962), componentType: 5126, count: 4, type: "VEC2" });
  const attributes = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 };
  if (colors) {
    accessors.push({ bufferView: push(floats(cols), 34962), componentType: 5126, count: 4, type: "VEC4" });
    attributes.COLOR_0 = accessors.length - 1;
  }
  const flipped = [];
  for (let i = 0; i < tris.length; i += 3) flipped.push(tris[i], tris[i + 2], tris[i + 1]);
  accessors.push({ bufferView: push(Buffer.from(new Uint32Array(flipped).buffer), 34963), componentType: 5125, count: 6, type: "SCALAR" });
  const indices = accessors.length - 1;

  const json = {
    asset: { version: "2.0", generator: "Loomwork" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Low Poly Tree", mesh: 0, ...(extras ? { extras: { loomwork: { path: "", index: "" } } } : {}) }],
    meshes: [{ name: "Quad", primitives: [{ attributes, indices, material: 0 }] }],
    materials: [{ name: "Leaves", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.5 }, ...(extras ? { extras: { loomwork: { name: "Leaves", file: "Assets/Art/Leaves.mat" } } } : {}) }],
  };
  if (texture) {
    // Like TextureFor: the image goes in after the mesh data, then the buffer is padded again.
    const image = png(3, 3, (x, y) => [x * 100, y * 100, 50, 255]); // 3x3: an image length that isn't a multiple of 4
    const view = push(image);
    align4();
    json.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
    json.textures = [{ sampler: 0, source: 0 }];
    json.images = [{ name: "LeavesTex", bufferView: view, mimeType: "image/png" }];
    json.samplers = [{ magFilter: 9728, minFilter: 9728, wrapS: 10497, wrapT: 10497 }];
  }
  json.accessors = accessors;
  json.bufferViews = views;
  const bin = Buffer.concat(parts);
  json.buffers = [{ byteLength: bin.length }];

  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad;
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonBytes.length + jsonPad, 0);
  jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(bin.length + binPad, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, jsonBytes, Buffer.alloc(jsonPad, 0x20), bh, bin, Buffer.alloc(binPad)]);
}
