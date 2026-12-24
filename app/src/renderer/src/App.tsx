import type { ReactElement } from "react";
import { Shell, WindowBoundary } from "./shell";

export function App(): ReactElement {
  return (
    <WindowBoundary>
      <Shell />
    </WindowBoundary>
  );
}
