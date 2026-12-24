// Wave 15 contract (v0.9.7, the Loomwork theme and UI polish). Append-only. One section per task: add your types ONLY inside your own section.
// The design spec is docs/design/loomwork-theme.md; mockups in docs/design/mockups/.

// ---------- theme-core ----------

/** The fonts the renderer bundles (renderer/src/shell/fonts.css, Latin woff2 from @fontsource). A test keeps the two in sync. */
export const THEME_FONTS = [
  { family: "Inter", pkg: "@fontsource/inter", weights: [400, 500, 600], use: "UI text" },
  { family: "Space Grotesk", pkg: "@fontsource/space-grotesk", weights: [500, 600, 700], use: "page titles and big numbers" },
  { family: "JetBrains Mono", pkg: "@fontsource/jetbrains-mono", weights: [400, 500], use: "branches, paths, worker names, costs and logs" },
] as const;

/** CSS variables the Loomwork theme adds on top of the older token set (both themes define every one). */
export const THEME_NEW_TOKENS = [
  "--inset",
  "--gold",
  "--gold-bg",
  "--gold-strong",
  "--terra",
  "--terra-text",
  "--frame",
  "--frame-2",
  "--frame-fg",
  "--frame-muted",
  "--bad-fg",
  "--line-strong",
] as const;

// ---------- research-chat ----------

// ---------- polish-a ----------

/**
 * The views polish-a restyled, each with the CSS file next to it (moved out of renderer/src/views/views.css) and the
 * component file that imports it. Paths are relative to renderer/src/views. A test keeps the imports and files in step.
 */
export const POLISH_A_VIEW_CSS = [
  { view: "workers", css: "workers/workers.css", importedBy: "workers/index.tsx" },
  { view: "doc", css: "doc/doc.css", importedBy: "doc/index.tsx" },
  { view: "context", css: "context/context.css", importedBy: "context/ContextBanner.tsx" },
  { view: "history", css: "history/history.css", importedBy: "history/index.tsx" },
  { view: "git", css: "git/git.css", importedBy: "git/index.tsx" },
  { view: "builds", css: "builds/builds.css", importedBy: "builds/index.tsx" },
  { view: "publish", css: "publish/publish.css", importedBy: "publish/index.tsx" },
] as const;

// ---------- polish-b ----------

/** Each view polish-b restyled, with the CSS file next to it (paths under renderer/src) and the module that imports it.
 *  Their blocks moved out of views/views.css; a test checks the imports and that no hard-coded colours crept in. */
export const POLISH_B_VIEW_CSS = [
  { view: "code", css: "views/code/code.css", importedBy: "views/code/index.tsx" },
  { view: "assets", css: "views/assets/assets.css", importedBy: "views/assets/index.tsx" },
  { view: "usage", css: "views/usage/usage.css", importedBy: "views/usage/index.tsx" },
  { view: "engine", css: "views/engine/engine.css", importedBy: "views/engine/index.tsx" },
  { view: "projectSetup", css: "views/projectSetup/projectSetup.css", importedBy: "views/projectSetup/SetupFlow.tsx" },
  { view: "settings", css: "views/settings/settings.css", importedBy: "views/settings/index.tsx" },
  { view: "testing", css: "views/testing/testing.css", importedBy: "views/testing/index.tsx" },
  { view: "onboarding", css: "views/onboarding/onboarding.css", importedBy: "views/onboarding/index.tsx" },
  { view: "newProject", css: "views/newProject/newProject.css", importedBy: "views/newProject/NewProjectDialog.tsx" },
  { view: "welcome", css: "shell/Welcome.css", importedBy: "shell/Welcome.tsx" },
] as const;
