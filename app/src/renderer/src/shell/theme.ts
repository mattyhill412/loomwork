import { desktopOs } from "@shared/wave16";
import { createContext, useCallback, useContext, useEffect, useState } from "react";

/** "system" follows the OS (prefers-color-scheme); "light" and "dark" force a theme. */
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];
export const THEME_LABELS: Record<ThemeChoice, string> = { system: "Match Windows", light: "Light", dark: "Dark" };
/** The labels for this platform: "Match Windows", or "Match macOS" on a Mac. */
export const themeLabels = (platform: string): Record<ThemeChoice, string> => (desktopOs(platform) === "mac" ? { ...THEME_LABELS, system: "Match macOS" } : THEME_LABELS);
const STORAGE_KEY = "greenlight.theme";

function isThemeChoice(v: unknown): v is ThemeChoice {
  return v === "system" || v === "light" || v === "dark";
}

export function loadTheme(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return isThemeChoice(v) ? v : "system";
  } catch {
    return "system";
  }
}

function saveTheme(choice: ThemeChoice): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Storage may be unavailable; the theme still applies for this session.
  }
}

/** Sets `data-theme` on <html>. "system" removes it so the CSS media query decides. */
export function applyTheme(choice: ThemeChoice, root: HTMLElement = document.documentElement): void {
  if (choice === "system") delete root.dataset["theme"];
  else root.dataset["theme"] = choice;
}

/** The next choice for the title-bar toggle: system → light → dark → system. */
export function nextTheme(choice: ThemeChoice): ThemeChoice {
  return THEME_CHOICES[(THEME_CHOICES.indexOf(choice) + 1) % THEME_CHOICES.length]!;
}

export interface ThemeState {
  theme: ThemeChoice;
  setTheme: (choice: ThemeChoice) => void;
  cycleTheme: () => void;
}

export function useThemeState(initial?: ThemeChoice): ThemeState {
  const [theme, setThemeRaw] = useState<ThemeChoice>(() => initial ?? loadTheme());
  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);
  const setTheme = useCallback((choice: ThemeChoice) => {
    if (isThemeChoice(choice)) setThemeRaw(choice);
  }, []);
  const cycleTheme = useCallback(() => setThemeRaw((t) => nextTheme(t)), []);
  return { theme, setTheme, cycleTheme };
}

export const ThemeContext = createContext<ThemeState | null>(null);

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme() must be used inside <Shell>");
  return ctx;
}
