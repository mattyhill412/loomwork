// Parses model bytes (already loaded through assetsFile) into a three.js object. No network: every loader is given the
// bytes directly. Shared by the 3D viewer and the thumbnails.
import { Box3, Mesh, type Material, type Object3D, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { ColladaLoader } from "three/addons/loaders/ColladaLoader.js";
import { PRODUCT_NAME } from "@shared/wave14";

export const VIEWABLE_MODEL_EXTS = new Set(["glb", "gltf", "obj", "fbx", "dae"]);

export interface ModelStats {
  triangles: number;
  materials: number;
}

const arrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer
    ? bytes.buffer
    : (bytes.slice().buffer as ArrayBuffer);

export async function loadModel(bytes: Uint8Array, ext: string): Promise<Object3D> {
  const e = ext.toLowerCase();
  if (e === "glb" || e === "gltf") {
    const gltf = await new GLTFLoader().parseAsync(e === "glb" ? arrayBuffer(bytes) : new TextDecoder().decode(bytes), "");
    return gltf.scene;
  }
  if (e === "obj") return new OBJLoader().parse(new TextDecoder().decode(bytes));
  if (e === "fbx") return new FBXLoader().parse(arrayBuffer(bytes), "");
  if (e === "dae") {
    const r = new ColladaLoader().parse(new TextDecoder().decode(bytes), "");
    if (!r) throw new Error("That .dae file couldn't be read.");
    return r.scene;
  }
  throw new Error(`${PRODUCT_NAME} can't preview .${e} files yet.`);
}

export function modelStats(root: Object3D): ModelStats {
  let triangles = 0;
  const mats = new Set<Material>();
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || !m.geometry) return;
    const g = m.geometry;
    triangles += Math.floor((g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3);
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) if (mat) mats.add(mat);
  });
  return { triangles, materials: mats.size };
}

/** Centre and radius of the model's bounds (radius at least a tiny bit, so an empty model doesn't break the camera). */
export function bounds(root: Object3D): { center: Vector3; radius: number; min: Vector3 } {
  const box = new Box3().setFromObject(root);
  if (box.isEmpty()) return { center: new Vector3(), radius: 1, min: new Vector3() };
  const center = box.getCenter(new Vector3());
  const radius = Math.max(box.getSize(new Vector3()).length() / 2, 0.001);
  return { center, radius, min: box.min.clone() };
}

export function setWireframe(root: Object3D, on: boolean): void {
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      if (mat && "wireframe" in mat) (mat as Material & { wireframe: boolean }).wireframe = on;
    }
  });
}

export function disposeModel(root: Object3D): void {
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.geometry?.dispose();
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mat?.dispose();
  });
}
