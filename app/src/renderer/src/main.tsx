import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The base styles load first, so each view's own CSS file (imported by the view) can override them at equal specificity.
import "./shell/theme.css";
import "./views/views.css";
import { App } from "./App";
import { preloadViews } from "./views";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The other views' code, once the window has nothing better to do.
requestIdleCallback(() => void preloadViews());
