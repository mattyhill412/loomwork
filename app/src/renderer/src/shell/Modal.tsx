import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from "react";

export interface ModalProps {
  /** id of the element that names the dialog (usually its h2). */
  labelledBy: string;
  onClose: () => void;
  /** Where focus goes when the modal closes. Defaults to whatever was focused when it opened. */
  returnFocusTo?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** A modal dialog: focus moves in, Tab stays inside, Escape or the scrim closes it, focus returns to the trigger. */
export function Modal({ labelledBy, onClose, returnFocusTo, children }: ModalProps): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const [opener] = useState<Element | null>(() => (typeof document !== "undefined" ? document.activeElement : null));
  const returnRef = useRef(returnFocusTo);
  returnRef.current = returnFocusTo;

  useEffect(() => {
    const first = box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus();
    return () => {
      const target = returnRef.current?.current ?? (opener instanceof HTMLElement ? opener : null);
      // Defer so a trigger that was disabled while the modal was open can take focus once it re-enables.
      if (target) setTimeout(() => target.isConnected && target.focus(), 0);
    };
  }, [opener]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !box.current) return;
    const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={labelledBy} ref={box} tabIndex={-1} onKeyDown={onKeyDown}>
        {children}
      </div>
    </div>
  );
}
