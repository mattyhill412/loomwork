# Loomwork theme (v0.9.7)

Mockups: `docs/design/mockups/ThemeLight.html`, `ThemeDark.html` and `ThemeChat.html` (open them in a browser; the fonts load from Google there, but the app must bundle them).

## Intent
- Match the new logo: a spool whose thread is a basket weave, in indigo, cream and terracotta.
- Look **less like Claude**: no warm off-white page, no plain grey sidebar, no centred "Ask your Claude anything". Terracotta is a small accent only, never the main colour (terracotta on cream is Claude's own look).
- Calm, dense, tool-like. Polished but not flashy. No gradient washes, no emoji, no coloured left-border cards.

## The frame
- **Title bar** (46 px) and **rail** (76 px wide): deep indigo in both themes. Cream text and icons; muted lavender for inactive items.
- The active rail item has a soft cream-tinted pill and a **3 px gold marker** on its left edge.
- The title bar's project switcher is a translucent cream pill. The path is in the mono font, muted.
- **Play latest build** is the one gold button in the frame (indigo text on gold).
- The status bar stays light (panel colour) with a top border, 28 px.

## Tokens
Keep the existing CSS variable names (`--bg`, `--panel`, `--fg`, `--muted`, `--line`, `--accent`, `--accent-fg`, `--accent-soft`, `--ok`, `--warn`, `--bad`, `--info`, `--idle` and their `-bg`s, `--hl`, `--sel`, `--syn-*`) and add the new ones below.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#F2F3F8` | `#10132A` | page behind cards |
| `--panel` | `#FFFFFF` | `#181C37` | cards, side panels, status bar |
| `--panel-2` / `--inset` | `#F6F7FB` | `#13162E` | log boxes, inputs, code |
| `--line` | `#E0E3EE` | `#2A2F55` | borders |
| `--fg` | `#161A33` | `#E9EBF7` | text |
| `--muted` | `#5B6285` | `#9CA2C6` | secondary text |
| `--accent` | `#3949A8` | `#8E9CFF` | primary buttons, links, focus |
| `--accent-fg` | `#FFFFFF` | `#10132A` | text on accent |
| `--accent-soft` | `#E7EAF8` | `#252B57` | selected rows, soft chips |
| `--gold` (new) / `--warn` | `#B87A0E` on `#FBF0D9` | `#F2B544` on `#3A2E14` | "needs you", warnings |
| `--gold-strong` (new) | `#E3A33A` | `#E3A33A` | Play button, rail marker |
| `--ok` | `#1E7F66` on `#E1F3EC` | `#5FD0AE` on `#14342C` | ready, merged, passing |
| `--bad` | `#B83A26` on `#F9E1DC` | `#FF8E7A` on `#3D1D19` | errors, failing |
| `--info` | `#2F5FB3` on `#E3EBFA` | `#8DB1FF` on `#1B2742` | info |
| `--terra` (new) | `#D9653B` | `#E07650` | small eyebrow labels ("WAVE 31"), brand touches |
| `--frame` (new) | `#1B2147` | `#0B0D1E` | title bar |
| `--frame-2` (new) | `#232B5C` | `#141838` | rail |
| `--frame-fg` (new) | `#F4EEE3` | `#F4EEE3` | frame text and icons |
| `--frame-muted` (new) | `#A9AFD6` | `#8A90BA` | inactive frame items |

All text must meet 4.5:1 contrast (3:1 for 24 px and up). Check each pairing you add.

## Type
- **Inter** for UI text (13–14 px body, 12 px small).
- **Space Grotesk** (600/700) for page titles (28 px), section titles and big numbers.
- **JetBrains Mono** for branches, paths, worker names, costs and logs (12–13 px).
- Bundle all three locally (OFL fonts, for example from the `@fontsource` packages), never from the web: the app works offline and its CSP blocks remote fonts. Fall back to Segoe UI / Cascadia Mono.

## Shapes and spacing
- Radii: 8 px buttons and inputs, 12 px cards, 14 px large panels and the chat composer, 999 px chips.
- Spacing on a 4 px grid; page padding 26–32 px; 14 px gaps between cards.
- Buttons: 30 px high (36 px for main actions), 600 weight. Primary = accent fill. Secondary = panel fill with a line border. Danger = bad colour.
- Chips: 22 px pills with a 6 px dot for state chips (Working, Needs you, Ready, Merged).
- Focus: a 2 px accent ring with 2 px offset on every interactive element.

## Views
- **Workers:** stat tiles show a big coloured number beside the label (Working = accent, Need you = gold, Ready to merge = ok, Queued = muted). Worker cards go two per row on wide windows (one per row under ~1100 px). Each card's main button matches its state (Answer, Merge, Check on worker).
- **Chat → "Research":** the view is renamed Research (rail label and title). The empty state shows the Loomwork mark, "What should we look into?", one muted line, and three suggested questions as buttons that fill the box. The composer is a rounded card (14 px) centred under the messages, with an icon Send button.
- Every other view gets the same eyebrow + Space Grotesk title header, card style, spacing and button styles.
