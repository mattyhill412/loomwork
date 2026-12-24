import type { ReactElement } from "react";
import { UNITY_ON_MAC_NOTE } from "@shared/wave16";

/** Shown on a Mac where a Unity action would be. */
export function UnityOnMacNote(): ReactElement {
  return (
    <p className="muted small" data-testid="unity-on-mac">
      {UNITY_ON_MAC_NOTE}
    </p>
  );
}
