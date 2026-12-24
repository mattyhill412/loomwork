// rebrand: the one-time "Greenlight Studio is now Loomwork" note, shown above the view after a 0.9.5 profile was moved.
// The main process decides (marker present, not dismissed); Dismiss is stored there, so it never comes back.
import { useEffect, useState, type ReactElement } from "react";
import { RENAMED_NOTE_TEXT } from "@shared/wave14";

export function RenamedNote(): ReactElement | null {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.renamedNote) return;
    let live = true;
    api.renamedNote().then(
      (s) => live && setShow(!!s?.show),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  if (!show) return null;

  const dismiss = (): void => {
    setShow(false);
    void window.greenlight.renamedNoteDismiss().catch(() => {});
  };

  return (
    <div className="ctx-banner ok renamed-note" role="status" data-testid="renamed-note">
      <div className="ctx-text">
        <b>{RENAMED_NOTE_TEXT}</b>
      </div>
      <button type="button" className="btn small" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}
