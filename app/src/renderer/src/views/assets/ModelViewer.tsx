// The 3D viewer: three.js with orbit controls (drag rotates, scroll zooms, double-click resets), a soft light rig,
// and grid and wireframe toggles. Renderer tests mock this component (jsdom has no WebGL).
import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  Color,
  DirectionalLight,
  GridHelper,
  HemisphereLight,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
  type Object3D,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { bounds, disposeModel, loadModel, modelStats, setWireframe, type ModelStats } from "./loadModel";

/** Camera state shared between viewers (Before | After): position and orbit target. */
export interface OrbitView {
  position: number[];
  target: number[];
}

/** A tiny channel two viewers share so their cameras turn together. */
export interface OrbitSync {
  subscribe(fn: (v: OrbitView, from: unknown) => void): () => void;
  publish(v: OrbitView, from: unknown): void;
}

export interface ModelViewerProps {
  bytes: Uint8Array;
  ext: string;
  name: string;
  onStats?: (s: ModelStats) => void;
  /** Keeps this viewer's camera in step with others on the same channel. */
  sync?: OrbitSync;
  /** Smaller chrome for side-by-side previews: no grid/wireframe toggles or hint line. */
  compact?: boolean;
}

interface Stage {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  controls: OrbitControls;
  grid: GridHelper | null;
  model: Object3D | null;
  reset: () => void;
  render: () => void;
}

export default function ModelViewer({ bytes, ext, name, onStats, sync, compact }: ModelViewerProps): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const [grid, setGrid] = useState(true);
  const [wire, setWire] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const statsRef = useRef(onStats);
  statsRef.current = onStats;
  const wireRef = useRef(wire);
  wireRef.current = wire;
  const gridRef = useRef(grid);
  gridRef.current = grid;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setError("This computer couldn't start the 3D viewer.");
      setLoading(false);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.appendChild(renderer.domElement);
    const scene = new Scene();
    const camera = new PerspectiveCamera(40, 1, 0.01, 1000);
    // Soft light rig: sky/ground fill, a warm key and a cool rim.
    scene.add(new HemisphereLight(0xffffff, 0x8a8fa8, 1.6));
    const key = new DirectionalLight(0xfff4e6, 1.8);
    key.position.set(3, 5, 4);
    const rim = new DirectionalLight(0xdfe9ff, 0.7);
    rim.position.set(-4, 2, -3);
    scene.add(key, rim);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    // Synced orbit: publish this camera when it moves, follow the other's when it moves (without echoing it back).
    let following = false;
    const onChange = (): void => {
      if (following || !sync) return;
      sync.publish({ position: camera.position.toArray(), target: controls.target.toArray() }, controls);
    };
    controls.addEventListener("change", onChange);
    const unsync = sync?.subscribe((v, from) => {
      if (from === controls) return;
      following = true;
      camera.position.fromArray(v.position);
      controls.target.fromArray(v.target);
      controls.update();
      following = false;
    });

    const stage: Stage = {
      renderer,
      scene,
      camera,
      controls,
      grid: null,
      model: null,
      reset: () => {},
      render: () => renderer.render(scene, camera),
    };
    stageRef.current = stage;

    const resize = (): void => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    let frame = 0;
    const tick = (): void => {
      controls.update();
      stage.render();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const onDouble = (): void => stage.reset();
    renderer.domElement.addEventListener("dblclick", onDouble);

    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      renderer.domElement.removeEventListener("dblclick", onDouble);
      controls.removeEventListener("change", onChange);
      unsync?.();
      controls.dispose();
      if (stage.model) disposeModel(stage.model);
      stage.grid?.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      stageRef.current = null;
    };
    // The sync channel is fixed for a viewer's lifetime.
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let live = true;
    setLoading(true);
    setError(null);
    loadModel(bytes, ext).then(
      (model) => {
        if (!live) return disposeModel(model);
        if (stage.model) {
          stage.scene.remove(stage.model);
          disposeModel(stage.model);
        }
        if (stage.grid) {
          stage.scene.remove(stage.grid);
          stage.grid.dispose();
        }
        stage.model = model;
        stage.scene.add(model);
        const { center, radius, min } = bounds(model);
        const size = radius * 4;
        const g = new GridHelper(size, 20, new Color(0x6b7194), new Color(0xc9cee0));
        g.position.set(center.x, min.y, center.z);
        stage.grid = g;
        stage.scene.add(g);
        stage.camera.near = radius / 100;
        stage.camera.far = radius * 100;
        stage.camera.updateProjectionMatrix();
        stage.controls.minDistance = radius * 0.6;
        stage.controls.maxDistance = radius * 12;
        stage.reset = () => {
          const d = radius * 2.7;
          stage.camera.position.set(center.x + d * 0.62, center.y + d * 0.42, center.z + d * 0.66);
          stage.controls.target.copy(center);
          stage.controls.update();
        };
        stage.reset();
        setWireframe(model, wireRef.current);
        g.visible = gridRef.current;
        statsRef.current?.(modelStats(model));
        setLoading(false);
      },
      (e: unknown) => {
        if (!live) return;
        setError(e instanceof Error && e.message ? e.message : "That model couldn't be read.");
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [bytes, ext]);

  useEffect(() => {
    const s = stageRef.current;
    if (s?.model) setWireframe(s.model, wire);
  }, [wire]);
  useEffect(() => {
    const s = stageRef.current;
    if (s?.grid) s.grid.visible = grid;
  }, [grid]);

  return (
    <>
      <div className="model-canvas" ref={hostRef} role="img" aria-label={`3D view of ${name}`} />
      {compact ? (
        loading ? <div className="viewer-hint">Loading…</div> : null
      ) : (
        <div className="viewer-ctrls">
          <button type="button" className="btn small" onClick={() => stageRef.current?.reset()}>
            Reset view
          </button>
          <label>
            <input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> Grid
          </label>
          <label>
            <input type="checkbox" checked={wire} onChange={(e) => setWire(e.target.checked)} /> Wireframe
          </label>
        </div>
      )}
      {compact ? null : (
        <div className="viewer-hint">{loading ? "Loading the model…" : error ? "" : "Drag to rotate · Scroll to zoom · Double-click to reset"}</div>
      )}

      {error ? (
        <div className="viewer-message" role="alert">
          {error}
        </div>
      ) : null}
    </>
  );
}
