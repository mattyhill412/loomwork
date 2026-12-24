// Inline SVG icons, ported from the prototype. No icon fonts or CDNs (the CSP blocks them).
import type { ReactElement } from "react";
import type { ViewId } from "./views";
import type { ThemeChoice } from "./theme";

const stroke = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, "aria-hidden": true } as const;

export const VIEW_ICONS: Record<ViewId, ReactElement> = {
  doc: (
    <svg {...stroke}><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5M9 12h7M9 16h7" /></svg>
  ),
  workers: (
    <svg {...stroke}>
      <rect x="3" y="4" width="8" height="7" rx="1.5" /><rect x="13" y="4" width="8" height="7" rx="1.5" />
      <rect x="3" y="13" width="8" height="7" rx="1.5" /><rect x="13" y="13" width="8" height="7" rx="1.5" />
    </svg>
  ),
  history: (
    <svg {...stroke}>
      <circle cx="6" cy="6" r="2.2" /><circle cx="6" cy="18" r="2.2" /><circle cx="18" cy="12" r="2.2" />
      <path d="M6 8.2v7.6M8 6.5c6 0 8 2 8 3.5" />
    </svg>
  ),
  chat: (
    <svg {...stroke}>
      <path d="M5 6.5h14a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-8l-4 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V8A1.5 1.5 0 0 1 5 6.5z" />
    </svg>
  ),
  git: (
    <svg {...stroke}>
      <path d="M7 17.5h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.6 4 4 0 0 0 7 17.5z" /><path d="M10 12.5l2-2 2 2M12 10.5v5" />
    </svg>
  ),
  builds: (
    <svg {...stroke}><rect x="3" y="5" width="18" height="13" rx="2" /><path d="M10 9l5 2.5-5 2.5z" fill="currentColor" /></svg>
  ),
  code: (
    <svg {...stroke}><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" /></svg>
  ),
  assets: (
    <svg {...stroke}><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></svg>
  ),
  publish: (
    <svg {...stroke}><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></svg>
  ),
  engine: (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" />
    </svg>
  ),
  settings: (
    <svg {...stroke}><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
  ),
  // usage-view: a gauge
  usage: (
    <svg {...stroke}><path d="M4.5 17a8.5 8.5 0 1 1 15 0" /><path d="M12 13l4-4.5" /><circle cx="12" cy="13" r="1.4" fill="currentColor" /><path d="M7 17h10" /></svg>
  ),
};

/**
 * The Loomwork mark (build/icon.svg simplified for 16-40 px): a spool whose thread is a basket weave, in indigo,
 * cream and terracotta. Fixed brand colours, so it looks the same in every theme.
 */
export function BrandMark(): ReactElement {
  const indigo = "#22305C";
  const cream = "#F6EFE3";
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" data-testid="brand-mark">
      <rect x="1" y="1" width="22" height="22" rx="5.5" fill="#D9653B" />
      {/* The thread: two indigo strands woven through three cream ones, over and under. */}
      <rect x="8.4" y="6" width="2.8" height="12" fill={indigo} />
      <rect x="12.8" y="6" width="2.8" height="12" fill={indigo} />
      <rect x="7.2" y="7.7" width="9.6" height="2.3" fill={cream} />
      <rect x="7.2" y="10.85" width="9.6" height="2.3" fill={cream} />
      <rect x="7.2" y="14" width="9.6" height="2.3" fill={cream} />
      <rect x="12.8" y="7.7" width="2.8" height="2.3" fill={indigo} />
      <rect x="8.4" y="10.85" width="2.8" height="2.3" fill={indigo} />
      <rect x="12.8" y="14" width="2.8" height="2.3" fill={indigo} />
      {/* The spool's ends. */}
      <rect x="5.2" y="4" width="13.6" height="3" rx="1.1" fill={indigo} />
      <rect x="5.2" y="17" width="13.6" height="3" rx="1.1" fill={indigo} />
    </svg>
  );
}

export function ChevronDown(): ReactElement {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>;
}

export const THEME_ICONS: Record<ThemeChoice, ReactElement> = {
  system: (
    <svg {...stroke}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
  ),
  light: (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  ),
  dark: (
    <svg {...stroke}><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>
  ),
};
