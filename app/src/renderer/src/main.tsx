import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The base styles load first, so each view's own CSS file (imported by the view) can override them at equal specificity.
import "./shell/theme.css";
import "./views/views.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
