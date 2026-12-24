import type { ReactElement } from "react";
import { useProjects } from "../state/projects";
import { BrandMark } from "./icons";
import { PRODUCT_NAME } from "@shared/wave14";
import "./Welcome.css";

const STEPS = [
  { title: "Open your game's folder", text: `${PRODUCT_NAME} finds the engine and checks the project.` },
  { title: "Write a design doc", text: "Describe the game, or the next part of it, in plain words." },
  { title: "Let the commander plan", text: "It splits the work into waves and runs workers on them in parallel." },
];

/** Shown instead of the views while there are no projects yet. */
export function Welcome(): ReactElement {
  const { openFolder, opening, openError } = useProjects();
  return (
    <section className="view pad" aria-labelledby="welcome-title">
      <div className="welcome">
        <div className="welcome-mark">
          <BrandMark />
        </div>
        <span className="eyebrow">Welcome</span>
        <h2 id="welcome-title">Welcome to {PRODUCT_NAME}</h2>
        <p className="muted">Open the folder of a game project to start.</p>
        <ol className="welcome-steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="welcome-n" aria-hidden="true">
                {i + 1}
              </span>
              <span>
                <b>{s.title}</b>
                <span className="muted small">{s.text}</span>
              </span>
            </li>
          ))}
        </ol>
        <button type="button" className="btn primary large" onClick={() => void openFolder()} disabled={opening}>
          {opening ? "Opening the folder" : "Open a project folder"}
        </button>
        {openError ? (
          <p className="error" role="alert">
            {openError}
          </p>
        ) : null}
        <p className="muted small welcome-foot">Powered by Claude. {PRODUCT_NAME} runs your own Claude Code, signed in with your own account.</p>
      </div>
    </section>
  );
}
