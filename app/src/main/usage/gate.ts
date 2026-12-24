// The usage launch gate (usage-plus): lets the worker manager hold NEW workers while the 5-hour window is near the
// user's line. Like the tag sink, the app's usage service plugs itself in; with nothing plugged in the gate is open,
// so the manager's own tests and runs without usage tracking are unaffected. Running workers are never touched.

export interface LaunchGate {
  /** Null when new workers may start, otherwise the plain reason they're waiting. */
  blocked(): string | null;
  /** Called whenever the gate may have opened or closed. Returns an unsubscribe. */
  onChange(listener: () => void): () => void;
}

let impl: LaunchGate | null = null;
const listeners = new Set<() => void>();
let unhook: (() => void) | null = null;

const notify = (): void => {
  for (const l of [...listeners]) {
    try {
      l();
    } catch {
      // A broken listener must not stop the others.
    }
  }
};

/** Plugs a gate in (the usage service). Returns a function that unplugs it. */
export function setLaunchGate(next: LaunchGate | null): () => void {
  unhook?.();
  unhook = null;
  impl = next;
  if (next) unhook = next.onChange(notify);
  notify();
  return () => {
    if (impl !== next) return;
    unhook?.();
    unhook = null;
    impl = null;
    notify();
  };
}

/** The app-wide gate the worker manager uses by default. */
export const appLaunchGate: LaunchGate = {
  blocked() {
    try {
      return impl?.blocked() ?? null;
    } catch {
      return null; // Usage tracking must never stop work by failing.
    }
  },
  onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
