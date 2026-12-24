// Reads a loaded export into the editor's plain data (editModel.ts): its parts, their Unity values and its materials.
import { Box3, type BufferGeometry, type Group, type Mesh, type MeshStandardMaterial, type Object3D, Quaternion, Vector3 } from "three";
import type { GlbNodeExtras } from "@shared/wave17";
import type { MaterialInfo, ModelInfo, PartInfo } from "./editModel";
import { unityMaterialOf } from "./loadModel";
import { colourToUnity, flipShine, positionToUnity, rotationToUnity, scaleToUnity } from "./unitySpace";

/** An object's own place in the Unity model (not its parent's, as partOf gives). */
export function ownPart(o: Object3D): GlbNodeExtras | null {
  const x = o.userData.loomwork as Partial<GlbNodeExtras> | undefined;
  return typeof x?.path === "string" && typeof x.index === "string" ? { path: x.path, index: x.index } : null;
}

const isMesh = (o: Object3D): o is Mesh => (o as Mesh).isMesh === true;

/** A part's meshes, one a slot: the object itself, or the unnamed pieces three.js makes of a mesh with several materials. */
export const meshesOf = (o: Object3D): Mesh[] => (isMesh(o) ? [o] : o.children.filter((c): c is Mesh => isMesh(c) && !ownPart(c)));

/** Vertex colours that do something: white ones leave the material's colour as it is. */
function isPainted(g: BufferGeometry): boolean {
  const c = g.attributes.color;
  if (!c) return false;
  for (let i = 0; i < c.count; i++) if (c.getX(i) < 0.996 || c.getY(i) < 0.996 || c.getZ(i) < 0.996) return true;
  return false;
}

export function describeModel(root: Object3D): ModelInfo {
  root.updateMatrixWorld(true);
  const parts: PartInfo[] = [];
  const materials = new Map<number, MaterialInfo>();
  const painted = new Map<BufferGeometry, boolean>();
  const height = new Box3().setFromObject(root).getSize(new Vector3());
  const span = Math.max(height.x, height.y, height.z, 0.001);
  const q = new Quaternion();
  const v = new Vector3();

  const walk = (o: Object3D, parent: PartInfo | null): void => {
    const own = ownPart(o);
    let part = parent;
    if (own) {
      const slots = meshesOf(o).map((mesh, slot) => {
        const m = mesh.material as MeshStandardMaterial;
        const unity = unityMaterialOf(m);
        const id = m.userData.materialId as number | undefined;
        let paint = painted.get(mesh.geometry);
        if (paint === undefined) painted.set(mesh.geometry, (paint = isPainted(mesh.geometry)));
        if (!unity || id === undefined) return { slot, material: null, painted: paint };
        if (!materials.has(id)) {
          materials.set(id, {
            id,
            ...unity,
            colour: colourToUnity([m.color.r, m.color.g, m.color.b]),
            smoothness: flipShine(m.roughness ?? 0.5),
            textured: !!m.map,
          });
        }
        return { slot, material: id, painted: paint };
      });
      o.parent?.getWorldQuaternion(q);
      const tilted = !!o.parent && v.set(0, 1, 0).applyQuaternion(q).y < 0.999;
      const grown = o.parent ? Math.abs(o.parent.getWorldScale(v).y) : 1;
      part = {
        ...own,
        name: typeof o.userData.name === "string" ? o.userData.name : o.name, // three.js renames repeated names
        twins: 1,
        nth: 1,
        parent: parent?.index ?? null,
        depth: parent ? parent.depth + 1 : 0,
        position: positionToUnity([o.position.x, o.position.y, o.position.z]),
        rotation: rotationToUnity([o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w]),
        scale: scaleToUnity([o.scale.x, o.scale.y, o.scale.z]),
        slots,
        visible: slots.length > 0,
        tilted,
        reach: span / 2 / (grown > 1e-6 ? grown : 1),
      };
      parts.push(part);
    }
    for (const c of (o as Group).children) walk(c, part);
  };
  walk(root, null);

  const byIndex = new Map(parts.map((p) => [p.index, p]));
  const byPath = new Map<string, PartInfo[]>();
  for (const p of parts) byPath.set(p.path, [...(byPath.get(p.path) ?? []), p]);
  for (const same of byPath.values()) same.forEach((p, i) => Object.assign(p, { twins: same.length, nth: i + 1 }));
  // A group is visible when anything inside it is.
  for (const p of [...parts].reverse()) {
    const up = p.visible && p.parent !== null ? byIndex.get(p.parent) : undefined;
    if (up) up.visible = true;
  }
  return { parts, materials: [...materials.values()].sort((a, b) => a.id - b.id) };
}
