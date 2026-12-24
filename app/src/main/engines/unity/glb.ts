// A small GLB (binary glTF 2.0) reader and checker. Tests use it to make sure what the model export writes is valid
// and carries what the three.js viewer needs (textures, UVs, vertex colours). Pure: no Node or DOM imports.

export interface GlbFile {
  json: GltfJson;
  bin: Uint8Array;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type GltfJson = Record<string, any>;

export interface GlbSummary {
  meshes: number;
  primitives: number;
  materials: number;
  textures: number;
  /** Images embedded in the BIN chunk, with their MIME types. */
  images: { mimeType: string; bytes: Uint8Array }[];
  /** Primitives with TEXCOORD_0 / COLOR_0. */
  withUvs: number;
  withVertexColors: number;
  /** Materials with a base-colour texture. */
  texturedMaterials: number;
}

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8, 0xff];

class GlbError extends Error {
  constructor(message: string) {
    super(`Invalid GLB: ${message}`);
    this.name = "GlbError";
  }
}

const startsWith = (b: Uint8Array, magic: number[]): boolean => magic.every((m, i) => b[i] === m);

/** Splits a GLB into its JSON and BIN chunks, checking the header and chunk layout. Throws on anything malformed. */
export function readGlb(bytes: Uint8Array): GlbFile {
  if (bytes.byteLength < 20) throw new GlbError("too short");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC) throw new GlbError("no glTF magic");
  if (dv.getUint32(4, true) !== 2) throw new GlbError("not version 2");
  if (dv.getUint32(8, true) !== bytes.byteLength) throw new GlbError(`header length ${dv.getUint32(8, true)} != file length ${bytes.byteLength}`);
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== JSON_CHUNK) throw new GlbError("first chunk isn't JSON");
  if (jsonLen % 4 !== 0) throw new GlbError("JSON chunk isn't padded to 4 bytes");
  if (20 + jsonLen > bytes.byteLength) throw new GlbError("JSON chunk runs past the end");
  let json: GltfJson;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
  } catch {
    throw new GlbError("JSON chunk doesn't parse");
  }
  let bin: Uint8Array = new Uint8Array(0);
  let at = 20 + jsonLen;
  if (at < bytes.byteLength) {
    if (at + 8 > bytes.byteLength) throw new GlbError("truncated BIN chunk header");
    const binLen = dv.getUint32(at, true);
    if (dv.getUint32(at + 4, true) !== BIN_CHUNK) throw new GlbError("second chunk isn't BIN");
    if (binLen % 4 !== 0) throw new GlbError("BIN chunk isn't padded to 4 bytes");
    if (at + 8 + binLen !== bytes.byteLength) throw new GlbError("BIN chunk length doesn't match the file");
    bin = bytes.subarray(at + 8, at + 8 + binLen);
    at += 8 + binLen;
  }
  return { json, bin };
}

const arr = (j: GltfJson, key: string): any[] => (Array.isArray(j[key]) ? j[key] : []);

function checkIndex(list: any[], i: unknown, what: string): void {
  if (!Number.isInteger(i) || (i as number) < 0 || (i as number) >= list.length) throw new GlbError(`${what} points at ${String(i)}, which doesn't exist`);
}

/** Reads and checks a GLB: chunks, buffer views, accessors (ranges and alignment), meshes, materials, textures, images. */
export function checkGlb(bytes: Uint8Array): GlbSummary {
  const { json, bin } = readGlb(bytes);
  if (json.asset?.version !== "2.0") throw new GlbError("asset.version isn't 2.0");
  const buffers = arr(json, "buffers");
  const views = arr(json, "bufferViews");
  const accessors = arr(json, "accessors");
  const meshes = arr(json, "meshes");
  const materials = arr(json, "materials");
  const textures = arr(json, "textures");
  const images = arr(json, "images");
  const samplers = arr(json, "samplers");
  const used = new Set<string>(arr(json, "extensionsUsed"));

  if (buffers.length > 1) throw new GlbError("more than one buffer");
  if (buffers.length === 1 && (buffers[0].uri !== undefined || buffers[0].byteLength > bin.byteLength)) throw new GlbError("buffer 0 doesn't fit the BIN chunk");

  views.forEach((v, i) => {
    checkIndex(buffers, v.buffer, `bufferView ${i}`);
    const off = v.byteOffset ?? 0;
    if (!Number.isInteger(off) || off < 0 || !Number.isInteger(v.byteLength) || v.byteLength <= 0) throw new GlbError(`bufferView ${i} has a bad range`);
    if (off + v.byteLength > buffers[0].byteLength) throw new GlbError(`bufferView ${i} runs past the buffer`);
  });

  accessors.forEach((a, i) => {
    checkIndex(views, a.bufferView, `accessor ${i}`);
    const comp = COMPONENT_BYTES[a.componentType];
    const size = TYPE_SIZE[a.type];
    if (!comp || !size) throw new GlbError(`accessor ${i} has an unknown type`);
    const v = views[a.bufferView];
    const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (start % comp !== 0) throw new GlbError(`accessor ${i} isn't aligned to its component size`);
    if ((a.byteOffset ?? 0) + a.count * comp * size > v.byteLength) throw new GlbError(`accessor ${i} runs past its bufferView`);
  });

  let primitives = 0;
  let withUvs = 0;
  let withVertexColors = 0;
  meshes.forEach((m, mi) => {
    for (const p of m.primitives ?? []) {
      primitives++;
      const attrs = p.attributes ?? {};
      checkIndex(accessors, attrs.POSITION, `mesh ${mi} POSITION`);
      const pos = accessors[attrs.POSITION];
      if (pos.type !== "VEC3" || pos.componentType !== 5126 || !pos.min || !pos.max) throw new GlbError(`mesh ${mi} POSITION needs float VEC3 with min/max`);
      for (const [name, idx] of Object.entries(attrs)) {
        checkIndex(accessors, idx, `mesh ${mi} ${name}`);
        if (accessors[idx as number].count !== pos.count) throw new GlbError(`mesh ${mi} ${name} has a different vertex count`);
      }
      if (attrs.TEXCOORD_0 !== undefined) {
        if (accessors[attrs.TEXCOORD_0].type !== "VEC2") throw new GlbError(`mesh ${mi} TEXCOORD_0 isn't VEC2`);
        withUvs++;
      }
      if (attrs.COLOR_0 !== undefined) {
        const c = accessors[attrs.COLOR_0];
        if ((c.type !== "VEC3" && c.type !== "VEC4") || c.componentType !== 5126) throw new GlbError(`mesh ${mi} COLOR_0 isn't float VEC3/VEC4`);
        withVertexColors++;
      }
      if (p.indices !== undefined) {
        checkIndex(accessors, p.indices, `mesh ${mi} indices`);
        if (accessors[p.indices].type !== "SCALAR") throw new GlbError(`mesh ${mi} indices aren't SCALAR`);
      }
      if (p.material !== undefined) checkIndex(materials, p.material, `mesh ${mi} material`);
    }
  });

  let texturedMaterials = 0;
  materials.forEach((m, i) => {
    const t = m.pbrMetallicRoughness?.baseColorTexture;
    if (!t) return;
    checkIndex(textures, t.index, `material ${i} baseColorTexture`);
    if (t.extensions?.KHR_texture_transform && !used.has("KHR_texture_transform")) throw new GlbError("KHR_texture_transform used but not in extensionsUsed");
    texturedMaterials++;
  });
  textures.forEach((t, i) => {
    checkIndex(images, t.source, `texture ${i} source`);
    if (t.sampler !== undefined) checkIndex(samplers, t.sampler, `texture ${i} sampler`);
  });
  const outImages = images.map((im, i) => {
    if (im.uri !== undefined) throw new GlbError(`image ${i} isn't embedded`);
    checkIndex(views, im.bufferView, `image ${i}`);
    const v = views[im.bufferView];
    const data = bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    const ok = im.mimeType === "image/png" ? startsWith(data, PNG) : im.mimeType === "image/jpeg" ? startsWith(data, JPEG) : false;
    if (!ok) throw new GlbError(`image ${i} isn't a ${String(im.mimeType)}`);
    return { mimeType: im.mimeType as string, bytes: data };
  });

  return { meshes: meshes.length, primitives, materials: materials.length, textures: textures.length, images: outImages, withUvs, withVertexColors, texturedMaterials };
}

/** An accessor's float values (tightly packed float accessors only, as the export writes them). */
export function readFloats(file: GlbFile, accessor: number): number[] {
  const a = file.json.accessors[accessor];
  const v = file.json.bufferViews[a.bufferView];
  if (a.componentType !== 5126) throw new GlbError(`accessor ${accessor} isn't float`);
  const n = a.count * TYPE_SIZE[a.type];
  const start = file.bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const copy = file.bin.buffer.slice(start, start + n * 4);
  return Array.from(new Float32Array(copy));
}
