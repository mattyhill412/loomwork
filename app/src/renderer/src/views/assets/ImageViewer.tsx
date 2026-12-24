// The 2D viewer: the image on a checkerboard (so transparency shows), with zoom (scroll or buttons), drag to pan and
// double-click to reset.
import { useEffect, useRef, useState, type ReactElement, type PointerEvent as ReactPointerEvent } from "react";

export interface ImageViewerProps {
  src: string;
  name: string;
  onSize?: (w: number, h: number) => void;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export default function ImageViewer({ src, name, onSize }: ImageViewerProps): ReactElement {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const reset = (): void => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };
  useEffect(reset, [src]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      setZoom((z) => clamp(z * (e.deltaY > 0 ? 1 / 1.15 : 1.15), 0.1, 32));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const down = (e: ReactPointerEvent): void => {
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const move = (e: ReactPointerEvent): void => {
    const d = drag.current;
    if (d) setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y });
  };
  const up = (): void => {
    drag.current = null;
  };

  return (
    <>
      <div
        className="image-stage checker"
        ref={stageRef}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={reset}
      >
        <img
          src={src}
          alt={name}
          draggable={false}
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
          onLoad={(e) => onSize?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
        />
      </div>
      <div className="viewer-ctrls">
        <button type="button" className="btn small" aria-label="Zoom out" onClick={() => setZoom((z) => clamp(z / 1.25, 0.1, 32))}>
          −
        </button>
        <span className="mono" aria-label="Zoom level">
          {Math.round(zoom * 100)}%
        </span>
        <button type="button" className="btn small" aria-label="Zoom in" onClick={() => setZoom((z) => clamp(z * 1.25, 0.1, 32))}>
          +
        </button>
        <button type="button" className="btn small" onClick={reset}>
          Reset view
        </button>
      </div>
      <div className="viewer-hint">Scroll to zoom · Drag to move · Double-click to reset</div>
    </>
  );
}
