// The editor's hands in the 3D view: shows edits on the loaded model, outlines the picked part and finds what was clicked.
// The file's own materials and positions are kept, and come back when editing stops.
import { Box3, BoxGeometry, type Camera, EdgesGeometry, LineBasicMaterial, LineSegments, Matrix4, type Material, type Mesh, type MeshStandardMaterial, type Object3D, Quaternion, Raycaster, Vector2, Vector3 } from "three";
import { describeModel, meshesOf, ownPart } from "./describeModel";
import { type EditView, NO_EDITS, positionOf, rotationOf, winner, type PartInfo } from "./editModel";
import { partOf } from "./loadModel";
import { colourToLinear, flipPosition, flipShine, rotationToGltf } from "./unitySpace";

interface Piece {
  mesh: Mesh;
  /** The file's material, shared between meshes. */
  original: Material;
  /** This mesh's own copy, so one part can change alone. */
  own: MeshStandardMaterial;
  material: number | null;
}

interface Part {
  info: PartInfo;
  object: Object3D;
  position: Vector3;
  rotation: Quaternion;
  scale: Vector3;
  pieces: Piece[];
}

export class EditStage {
  /** The outline: a box around the picked part, so the part's own colours stay true. Add it to the scene. */
  readonly outline: LineSegments;
  private readonly parts = new Map<string, Part>();
  private readonly behind: LineSegments;

  constructor(private readonly root: Object3D) {
    const info = new Map(describeModel(root).parts.map((p) => [p.index, p]));
    root.traverse((o) => {
      const p = info.get(ownPart(o)?.index ?? "none");
      if (!p) return;
      const pieces = meshesOf(o).map((mesh, i): Piece => {
        const original = mesh.material as Material;
        const own = original.clone() as MeshStandardMaterial;
        mesh.material = own;
        return { mesh, original, own, material: p.slots[i]?.material ?? null };
      });
      this.parts.set(p.index, { info: p, object: o, position: o.position.clone(), rotation: o.quaternion.clone(), scale: o.scale.clone(), pieces });
    });
    const box = new BoxGeometry(1, 1, 1);
    const edges = new EdgesGeometry(box);
    box.dispose();
    this.outline = new LineSegments(edges, new LineBasicMaterial());
    // The same box again, faint, where the model hides it.
    this.behind = new LineSegments(edges, new LineBasicMaterial({ transparent: true, opacity: 0.35, depthTest: false }));
    this.outline.add(this.behind);
    this.outline.matrixAutoUpdate = false;
    this.outline.visible = false;
  }

  apply(view: EditView, accent: string): void {
    const state = view.original ? NO_EDITS : view.state;
    for (const { info, object, position, rotation, scale, pieces } of this.parts.values()) {
      const e = state.parts[info.index];
      object.position.copy(position);
      object.quaternion.copy(rotation);
      object.scale.copy(scale);
      if (e) {
        if (e.x !== undefined || e.y !== undefined || e.z !== undefined) object.position.fromArray(flipPosition(positionOf(info, e)));
        if (e.rx !== undefined || e.ry !== undefined || e.rz !== undefined) object.quaternion.fromArray(rotationToGltf(rotationOf(info, e)));
        if (e.scale) object.scale.fromArray(e.scale);
      }
      for (const { original, own, material } of pieces) {
        const from = original as MeshStandardMaterial;
        if (!own.color || !from.color) continue;
        const at = { part: info, material };
        const colour = winner(state, at, "colour")?.colour;
        const smoothness = winner(state, at, "smoothness")?.smoothness;
        if (colour) own.color.setRGB(...colourToLinear(colour));
        else own.color.copy(from.color);
        own.roughness = smoothness === undefined ? from.roughness : flipShine(smoothness);
      }
    }
    this.root.updateMatrixWorld(true);
    for (const l of [this.outline, this.behind]) if (accent) (l.material as LineBasicMaterial).color.set(accent);
    this.frame(view.selected);
  }

  /** The index of the part under a point (x and y from -1 to 1), or null. */
  pick(x: number, y: number, camera: Camera): string | null {
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(x, y), camera);
    return partOf(ray.intersectObject(this.root, true)[0]?.object ?? null)?.index ?? null;
  }

  dispose(): void {
    for (const { object, position, rotation, scale, pieces } of this.parts.values()) {
      object.position.copy(position);
      object.quaternion.copy(rotation);
      object.scale.copy(scale);
      for (const { mesh, original, own } of pieces) {
        mesh.material = original;
        own.dispose(); // its textures are the original's
      }
    }
    this.outline.removeFromParent();
    this.outline.geometry.dispose();
    for (const l of [this.outline, this.behind]) (l.material as Material).dispose();
  }

  private frame(selected: string | null): void {
    const part = selected === null ? undefined : this.parts.get(selected);
    this.outline.visible = false;
    if (!part) return;
    const world = part.object.matrixWorld;
    if (Math.abs(world.determinant()) < 1e-12) return; // squashed flat: nothing to outline
    const inverse = world.clone().invert();
    const bounds = new Box3();
    part.object.traverse((o) => {
      const g = (o as Mesh).isMesh ? (o as Mesh).geometry : null;
      if (!g) return;
      if (!g.boundingBox) g.computeBoundingBox();
      if (g.boundingBox) bounds.union(g.boundingBox.clone().applyMatrix4(new Matrix4().multiplyMatrices(inverse, o.matrixWorld)));
    });
    if (bounds.isEmpty()) return;
    const size = bounds.getSize(new Vector3());
    const gap = Math.max(size.x, size.y, size.z) * 0.04;
    const box = new Matrix4().compose(bounds.getCenter(new Vector3()), new Quaternion(), size.addScalar(gap));
    this.outline.matrix.multiplyMatrices(world, box);
    this.outline.matrixWorldNeedsUpdate = true;
    this.outline.visible = true;
  }
}
