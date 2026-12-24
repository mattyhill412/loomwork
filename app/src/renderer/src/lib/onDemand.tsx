import { lazy, Suspense, useState, type ComponentType, type ReactElement } from "react";

type Loaded = { default: ComponentType };

export interface OnDemand {
  (): ReactElement;
  /** Loads the code now, so the next render shows it straight away. Never rejects: opening the view tries again. */
  preload(): Promise<void>;
}

/** Stylesheet links that failed to load. Noted as it happens: afterwards a failed link looks just like an empty one. */
const failedStyles = new Set<HTMLLinkElement>();
document.addEventListener(
  "error",
  (e) => {
    if (e.target instanceof HTMLLinkElement && e.target.rel === "stylesheet") failedStyles.add(e.target);
  },
  true, // these events don't bubble
);

/**
 * Loads any stylesheet that failed again. Vite adds a view's <link> once and then takes it as loaded, even if it wasn't,
 * so without this a view that failed because of its CSS would come back unstyled.
 */
async function reloadFailedStyles(): Promise<void> {
  const failed = [...failedStyles];
  failedStyles.clear();
  await Promise.all(
    failed.map(
      (old) =>
        new Promise<void>((resolve, reject) => {
          const link = old.cloneNode() as HTMLLinkElement;
          link.onload = () => resolve();
          link.onerror = () => reject(new Error(`Couldn't load ${link.href}`));
          old.replaceWith(link);
        }),
    ),
  );
}

/**
 * A component whose code loads the first time it's needed. Once loaded it renders at once, with no loading step;
 * until then a quiet "Loading" shows, but only if the load is slow enough to notice (.view-loading in theme.css).
 * If the load fails, the component throws (the shell's ViewBoundary shows it) and mounting it again loads again.
 */
export function onDemand(load: () => Promise<Loaded>): OnDemand {
  let loaded: ComponentType | null = null;
  let loading: Promise<Loaded> | null = null;
  let failedBefore = false;
  const get = (): Promise<Loaded> =>
    (loading ??= (failedBefore ? reloadFailedStyles().then(load) : load()).then(
      (m) => {
        loaded = m.default;
        return m;
      },
      (e: unknown) => {
        // React remembers a lazy component's failure for good, so the next mount needs a new one.
        failedBefore = true;
        loading = null;
        Lazy = lazy(get);
        throw e;
      },
    ));
  let Lazy = lazy(get);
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
  return Object.assign(View, {
    preload: () =>
      get().then(
        () => {},
        () => {},
      ),
  });
}
