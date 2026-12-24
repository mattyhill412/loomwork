// What the viewer reads back from an exported GLB: where each part sits in the Unity model, and its materials.
import { Object3D, type Mesh, type MeshStandardMaterial, Texture } from "three";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error: plain .mjs test fixture without types
import { texturedQuadGlb } from "../../../../main/engines/unity/fixtures/fake-glb.mjs";
import { disposeModel, loadModel, partOf, unityMaterialOf } from "./loadModel";

const load = async (extras: boolean): Promise<Mesh> => {
  const root = await loadModel(new Uint8Array(texturedQuadGlb({ texture: false, extras })), "glb");
  let mesh: Mesh | null = null;
  root.traverse((o) => {
    if ((o as Mesh).isMesh) mesh = o as Mesh;
  });
  return mesh!;
};

describe("exported models", () => {
  it("carry each part's place in the hierarchy and each material's file", async () => {
    const mesh = await load(true);
    expect(partOf(mesh)).toEqual({ path: "", index: "" });
    expect(unityMaterialOf(mesh.material as MeshStandardMaterial)).toEqual({ name: "Leaves", file: "Assets/Art/Leaves.mat" });
    // A piece of a part answers for the part.
    const leg = new Object3D();
    leg.userData.loomwork = { path: "Body/Leg", index: "0/3" };
    const piece = new Object3D();
    leg.add(piece);
    expect(partOf(piece)).toEqual({ path: "Body/Leg", index: "0/3" });
  });

  it("from before the extras still load", async () => {
    const mesh = await load(false);
    expect(partOf(mesh)).toBeNull();
    expect(unityMaterialOf(mesh.material as MeshStandardMaterial)).toBeNull();
  });

  it("free their textures too", async () => {
    const mesh = await load(false);
    const map = new Texture();
    const dispose = vi.spyOn(map, "dispose");
    (mesh.material as MeshStandardMaterial).map = map;
    disposeModel(mesh);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
