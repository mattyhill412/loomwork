// One shared offscreen three.js renderer for model thumbnails (loaded on demand by thumbs.ts).
import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { bounds, disposeModel, loadModel } from "./loadModel";

const SIZE = 112;
let renderer: WebGLRenderer | null | undefined;

function thumbRenderer(): WebGLRenderer | null {
  if (renderer !== undefined) return renderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(SIZE, SIZE, false);
  } catch {
    renderer = null;
  }
  return renderer;
}

/** Renders the model once and returns a PNG data URL, or null when WebGL isn't available. */
export async function renderModelThumb(bytes: Uint8Array, ext: string): Promise<string | null> {
  const r = thumbRenderer();
  if (!r) return null;
  const model = await loadModel(bytes, ext);
  try {
    const scene = new Scene();
    scene.add(new HemisphereLight(0xffffff, 0x8a8fa8, 1.6));
    const key = new DirectionalLight(0xfff4e6, 1.8);
    key.position.set(3, 5, 4);
    scene.add(key, model);
    const { center, radius } = bounds(model);
    const camera = new PerspectiveCamera(40, 1, radius / 100, radius * 100);
    const d = radius * 2.6;
    camera.position.set(center.x + d * 0.62, center.y + d * 0.42, center.z + d * 0.66);
    camera.lookAt(center);
    r.render(scene, camera);
    return r.domElement.toDataURL("image/png");
  } finally {
    disposeModel(model);
    r.renderLists.dispose(); // each thumbnail has its own scene
  }
}
