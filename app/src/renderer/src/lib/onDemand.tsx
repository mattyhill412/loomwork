import { lazy, Suspense, useState, type ComponentType, type ReactElement } from "react";

export interface OnDemand {
  (): ReactElement;
  /** Loads the code now, so the next render shows it straight away. */
  preload(): Promise<void>;
}

/**
 * A component whose code loads the first time it's needed. Once loaded it renders at once, with no loading step;
 * until then a quiet "Loading" shows, but only if the load is slow enough to notice (.view-loading in theme.css).
 */
export function onDemand(load: () => Promise<{ default: ComponentType }>): OnDemand {
  let loaded: ComponentType | null = null;
  let loading: Promise<{ default: ComponentType }> | null = null;
  const get = (): Promise<{ default: ComponentType }> =>
    (loading ??= load().then((m) => {
      loaded = m.default;
      return m;
    }));
  const Lazy = lazy(get);
  const View = (): ReactElement => {
    // Picked once per mount: swapping components mid-life would throw the view's state away.
    const [Picked] = useState<ComponentType>(() => loaded ?? Lazy);
    return (
      <Suspense
        fallback={
          <section className="view pad">
            <p className="muted view-loading">Loading</p>
          </section>
        }
      >
        <Picked />
      </Suspense>
    );
  };
  return Object.assign(View, { preload: () => get().then(() => {}) });
}
