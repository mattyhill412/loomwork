// Exported models keep their textures and vertex colours: the exporter script writes them, and a GLB laid out the
// same way (the fake Unity export's "textured" fixture) is valid and carries them. Fake Unity only.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createUnityBatchRunner, EXPORT_SCRIPT, exportUnityModels, readManifest } from "./assetExport";
import { UnityGate } from "./gate";
import { checkGlb, readFloats, readGlb } from "./glb";
// @ts-expect-error: plain .mjs test fixture without types
import { texturedQuadGlb } from "./fixtures/fake-glb.mjs";

const fixture = join(__dirname, "fixtures", "fake-unity-export.mjs");
const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-glb-"));

function unityProject(): string {
  const dir = temp();
  mkdirSync(join(dir, "ProjectSettings"), { recursive: true });
  writeFileSync(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.23f1\n");
  mkdirSync(join(dir, "Assets"), { recursive: true });
  return dir;
}

describe("the exporter script writes textures and vertex colours", () => {
  it("adds UVs (v flipped) and vertex colours to each primitive", () => {
    expect(EXPORT_SCRIPT).toContain("var uvs = mesh.uv;");
    expect(EXPORT_SCRIPT).toContain("var colors = mesh.colors;");
    expect(EXPORT_SCRIPT).toContain('\\"TEXCOORD_0\\":');
    expect(EXPORT_SCRIPT).toContain('\\"COLOR_0\\":');
    expect(EXPORT_SCRIPT).toContain("bw.Write(1f - F(d.y))");
    expect(EXPORT_SCRIPT).toContain('\\"type\\":\\"VEC4\\"');
  });

  it("embeds the base-colour texture (URP, built-in and HDRP names) as an image in the BIN chunk", () => {
    expect(EXPORT_SCRIPT).toContain('{ "_BaseMap", "_MainTex", "_BaseColorMap" }');
    expect(EXPORT_SCRIPT).toContain('\\"baseColorTexture\\":');
    expect(EXPORT_SCRIPT).toContain('\\"mimeType\\":');
    expect(EXPORT_SCRIPT).toContain('\\"textures\\":[');
    expect(EXPORT_SCRIPT).toContain('\\"images\\":[');
    expect(EXPORT_SCRIPT).toContain('\\"samplers\\":[');
    expect(EXPORT_SCRIPT).toContain("EncodeToPNG()");
    expect(EXPORT_SCRIPT).toContain("KHR_texture_transform");
    // Image bytes have any length: every later accessor must start 4-byte aligned, and bufferViews are written even
    // when only images use them.
    expect(EXPORT_SCRIPT).toContain("void Align4()");
    expect(EXPORT_SCRIPT.match(/Align4\(\);/g)!.length).toBeGreaterThanOrEqual(6);
    expect(EXPORT_SCRIPT).toContain('if (views.Count > 0) json.Append(",\\"bufferViews\\":[');
    expect(EXPORT_SCRIPT).not.toContain("${");
  });
});

describe("checkGlb", () => {
  it("accepts the textured, vertex-coloured fixture and reports what it carries", () => {
    const s = checkGlb(texturedQuadGlb());
    expect(s).toMatchObject({ meshes: 1, primitives: 1, materials: 1, textures: 1, withUvs: 1, withVertexColors: 1, texturedMaterials: 1 });
    expect(s.images).toHaveLength(1);
    expect(s.images[0].mimeType).toBe("image/png");
    expect(s.images[0].bytes.byteLength).toBeGreaterThan(30);
  });

  it("keeps the vertex colours and flips v", () => {
    const f = readGlb(texturedQuadGlb());
    const attrs = f.json.meshes[0].primitives[0].attributes;
    expect(readFloats(f, attrs.COLOR_0)).toEqual([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 0.5]);
    expect(readFloats(f, attrs.TEXCOORD_0)).toEqual([0, 1, 1, 1, 1, 0, 0, 0]);
  });

  it("works without a texture or vertex colours too", () => {
    expect(checkGlb(texturedQuadGlb({ texture: false, colors: false }))).toMatchObject({ textures: 0, withVertexColors: 0, images: [] });
  });

  it("rejects broken files", () => {
    const good = new Uint8Array(texturedQuadGlb());
    const broken = (edit: (b: Uint8Array, dv: DataView) => void): Uint8Array => {
      const b = good.slice();
      edit(b, new DataView(b.buffer));
      return b;
    };
    expect(() => checkGlb(broken((_b, dv) => dv.setUint32(0, 0, true)))).toThrow(/magic/);
    expect(() => checkGlb(broken((_b, dv) => dv.setUint32(8, 12, true)))).toThrow(/header length/);
    expect(() => checkGlb(good.slice(0, good.length - 4))).toThrow();

    const withJson = (edit: (j: Record<string, any>) => void): Uint8Array => {
      const { json, bin } = readGlb(good);
      edit(json);
      const jb = new TextEncoder().encode(JSON.stringify(json));
      const pad = (4 - (jb.length % 4)) % 4;
      const out = new Uint8Array(12 + 8 + jb.length + pad + 8 + bin.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, 0x46546c67, true);
      dv.setUint32(4, 2, true);
      dv.setUint32(8, out.length, true);
      dv.setUint32(12, jb.length + pad, true);
      dv.setUint32(16, 0x4e4f534a, true);
      out.set(jb, 20);
      out.fill(0x20, 20 + jb.length, 20 + jb.length + pad);
      const at = 20 + jb.length + pad;
      dv.setUint32(at, bin.length, true);
      dv.setUint32(at + 4, 0x004e4942, true);
      out.set(bin, at + 8);
      return out;
    };
    expect(() => checkGlb(withJson(() => {}))).not.toThrow();
    expect(() => checkGlb(withJson((j) => (j.bufferViews[0].byteLength = 1e9)))).toThrow(/runs past the buffer/);
    expect(() => checkGlb(withJson((j) => (j.bufferViews[2].byteOffset += 2)))).toThrow(/aligned|runs past/);
    expect(() => checkGlb(withJson((j) => (j.materials[0].pbrMetallicRoughness.baseColorTexture.index = 3)))).toThrow(/doesn't exist/);
    expect(() => checkGlb(withJson((j) => (j.images[0].mimeType = "image/jpeg")))).toThrow(/isn't a image\/jpeg/);
    expect(() => checkGlb(withJson((j) => (j.accessors[3].count = 3)))).toThrow(/different vertex count/);
  });
});

describe("a textured export through the fake Unity", () => {
  it("writes a valid GLB with its texture and vertex colours", async () => {
    const p = unityProject();
    const out = join(temp(), "out");
    const run = createUnityBatchRunner({
      platform: "win32",
      unityCommand: { path: process.execPath, prefixArgs: [fixture], env: { FAKE_EXPORT_RESULT: "textured" } },
      gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
      gitDirs: [],
      logPollMs: 20,
      killImportWorkers: async () => {},
    });
    const r = await exportUnityModels(p, out, run, { isEditorOpen: () => false, platform: "win32" });
    expect(r).toMatchObject({ ok: true, count: 1 });
    const [entry] = (await readManifest(out))!;
    const s = checkGlb(new Uint8Array(readFileSync(join(out, entry.file))));
    expect(s).toMatchObject({ textures: 1, texturedMaterials: 1, withUvs: 1, withVertexColors: 1 });
  });
});
