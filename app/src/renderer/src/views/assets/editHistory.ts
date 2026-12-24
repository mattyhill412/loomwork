// Undo and redo for the model editor. Pure, so it's testable without a screen.

export interface History<S> {
  past: S[];
  now: S;
  future: S[];
  /** The slider drag (or held arrow key) in progress: all its changes are one step. */
  gesture: string | null;
}

const LIMIT = 200;

export const newHistory = <S>(now: S): History<S> => ({ past: [], now, future: [], gesture: null });

/** A change. Changes with the same gesture, with no endGesture between them, are one undo step. */
export function change<S>(h: History<S>, next: S, gesture: string | null = null): History<S> {
  if (gesture !== null && gesture === h.gesture) return { ...h, now: next };
  if (JSON.stringify(next) === JSON.stringify(h.now)) return h.gesture === null ? h : { ...h, gesture: null };
  return { past: [...h.past, h.now].slice(-LIMIT), now: next, future: [], gesture };
}

/** The drag is over. One that came back to where it started leaves no step behind. */
export function endGesture<S>(h: History<S>): History<S> {
  if (h.gesture === null) return h;
  const before = h.past[h.past.length - 1];
  const nothing = JSON.stringify(before) === JSON.stringify(h.now);
  return { ...h, past: nothing ? h.past.slice(0, -1) : h.past, gesture: null };
}

export function undo<S>(history: History<S>): History<S> {
  const h = endGesture(history);
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future], gesture: null };
}

export function redo<S>(history: History<S>): History<S> {
  const h = endGesture(history);
  if (!h.future.length) return h;
  return { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1), gesture: null };
}
