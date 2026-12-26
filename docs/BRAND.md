# Waypoint — Modern Chartroom Brand Kit

Production-ready, original brand identity assets and design tokens for **Waypoint** (self-hosted Kanban, Timeline/Gantt, and AI project builder).

Every vector mark is 100% original geometric SVG artwork, and every font is open-source under the SIL Open Font License 1.1.

## Directory Structure

```text
modern-chartroom-kit/
├── README.md
├── svg/
│   ├── icon-dark.svg              # 512x512 dark tile (#0F172A) app icon
│   ├── icon-light.svg             # 512x512 light tile (#F8FAFC) app icon
│   ├── icon-mark-dark.svg         # Transparent mark styled for dark surfaces
│   ├── icon-mark-light.svg        # Transparent mark styled for light surfaces
│   ├── icon-mono-dark.svg         # Single-color #0F172A mark for subtle light UI
│   ├── icon-mono-light.svg        # Single-color #F8FAFC mark for subtle dark UI
│   ├── favicon.svg                # 32x32 optically thickened SVG favicon
│   ├── wordmark-light.svg         # Horizontal header lockup for light surfaces
│   └── wordmark-dark.svg          # Horizontal header lockup for dark surfaces
├── icons/
│   ├── favicon.ico                # Multi-size ICO (16x16, 32x32, 48x48)
│   ├── favicon-16x16.png
│   ├── favicon-32x32.png
│   ├── favicon-48x48.png
│   ├── apple-touch-icon.png       # 180x180 opaque #0F172A square (iOS)
│   ├── icon-64.png
│   ├── icon-96.png
│   ├── icon-128.png
│   ├── icon-192.png
│   ├── icon-256.png
│   ├── icon-384.png
│   ├── icon-512.png
│   ├── icon-1024.png
│   ├── icon-192-maskable.png      # PWA/Android maskable (80% safe zone)
│   ├── icon-512-maskable.png      # PWA/Android maskable (80% safe zone)
│   ├── capacitor/
│   │   ├── icon-only.png          # 1024x1024 opaque #0F172A
│   │   ├── icon-foreground.png    # 1024x1024 transparent (66% Android safe zone)
│   │   ├── icon-background.png    # 1024x1024 solid #0F172A
│   │   ├── splash.png             # 2732x2732 light splash (#F8FAFC)
│   │   └── splash-dark.png        # 2732x2732 dark splash (#0F172A)
│   └── social/
│       └── og-image.png           # 1200x630 Open Graph preview card
└── tokens/
    ├── tokens.css                 # Light (:root) + Dark (.dark / [data-theme="dark"])
    ├── tailwind.theme.css         # Tailwind CSS v4 @theme + @custom-variant dark
    ├── tailwind.preset.js         # Tailwind CSS v3 preset
    ├── tokens.json                # Machine-readable design tokens
    └── site.webmanifest           # PWA web app manifest
```

## Color Palette

| Role | CSS Variable | Light Mode | Dark Mode | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Canvas Background | `--wp-bg` | `#F8FAFC` (Alabaster) | `#0F172A` (Deep Navy) | Primary app background |
| Sidebar Surface | `--wp-bg-sidebar` | `#F1F5F9` | `#0B1120` | Left navigation rail |
| Card Surface | `--wp-surface` | `#FFFFFF` | `#131E35` | Kanban cards, modals, panels |
| Subtle Surface | `--wp-surface-subtle` | `#F8FAFC` | `#1E293B` | Columns, inputs, Gantt tracks |
| Primary Border | `--wp-border` | `#E2E8F0` | `#263449` | Card outlines, dividers |
| Primary Ink | `--wp-text` | `#0F172A` | `#F8FAFC` | Headings and primary copy |
| Muted Ink | `--wp-text-muted` | `#475569` | `#CBD5E1` | Secondary labels and metadata |
| Primary Action | `--wp-primary` | `#2563EB` (Compass Blue) | `#3B82F6` | Primary buttons, active nav, active Gantt |
| Secondary / AI | `--wp-secondary` | `#0EA5E9` (Sky Cyan) | `#38BDF8` | Timeline links, AI Builder highlights |
| Milestone / Alert | `--wp-warning` | `#F59E0B` (Signal Amber) | `#FBBF24` | Waypoint center dot, milestones, Today line |
| Success | `--wp-success` | `#10B981` | `#34D399` | Shipped tasks, synced status |
| Danger | `--wp-danger` | `#EF4444` | `#F87171` | Blockers, destructive actions |

## Open-Source Typography (SIL OFL 1.1)

- **Display / Headings:** `Plus Jakarta Sans` (600, 700, 800)
- **UI / Body:** `Inter` (400, 500, 600, 700)
- **Monospace (IDs, dates, Gantt ticks, code):** `JetBrains Mono` (400, 500, 600)

### Option A: Self-hosted via Fontsource (recommended for offline/self-hosted installs)

```bash
npm install @fontsource-variable/plus-jakarta-sans @fontsource-variable/inter @fontsource-variable/jetbrains-mono
```

```ts
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
```

### Option B: Google Fonts `<link>`

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link
  href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap"
  rel="stylesheet"
/>
```

## HTML `<head>` Favicon & Manifest Snippet

Copy `icons/*` into `public/icons/` (and optionally `favicon.ico` and `site.webmanifest` into `public/`), then add:

```html
<link rel="icon" href="/icons/favicon.ico" sizes="48x48" />
<link rel="icon" href="/icons/favicon.svg" type="image/svg+xml" />
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32x32.png" />
<link rel="icon" type="image/png" sizes="16x16" href="/icons/favicon-16x16.png" />
<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />
<link rel="manifest" href="/site.webmanifest" />
<meta name="theme-color" content="#0F172A" />
<meta property="og:image" content="/icons/social/og-image.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
```

## Capacitor Mobile Assets (`@capacitor/assets`)

Copy the 5 files from `icons/capacitor/` into your Capacitor project's `assets/` folder, then run:

```bash
npx @capacitor/assets generate --iconBackgroundColor '#0F172A' --iconBackgroundColorDark '#0F172A' --splashBackgroundColor '#F8FAFC' --splashBackgroundColorDark '#0F172A'
```

- `icon-foreground.png` keeps the 4-point waypoint star inside Android's 66% adaptive-icon safe zone so circular, squircle, and teardrop launcher masks never clip the tips.
- `icon-only.png` and `apple-touch-icon.png` are full-bleed opaque `#0F172A` squares (iOS applies its own corner mask automatically).

## License

All Waypoint brand marks, icons, and design token files in this kit are part of Waypoint and are licensed under the **GNU AGPLv3** (`AGPL-3.0-only`), with a **Commercial License** available from Jamie Klopp (Copyright (c) 2026 Jamie Klopp). See [LICENSE](../LICENSE) and [COMMERCIAL-LICENSE.md](../COMMERCIAL-LICENSE.md). Fonts (`Plus Jakarta Sans`, `Inter`, `JetBrains Mono`) are open-source under the **SIL Open Font License 1.1**.

## Where the kit lives in this repository

| Kit file | Repository location |
| --- | --- |
| `svg/*.svg` | `src/client/public/brand/` |
| `svg/favicon.svg` | `src/client/public/favicon.svg` |
| `icons/favicon.ico`, `icons/favicon-32x32.png`, `icons/apple-touch-icon.png` | `src/client/public/` (and copies under `src/client/public/icons/`) |
| `icons/*.png`, `icons/social/og-image.png` | `src/client/public/icons/` |
| `icons/capacitor/*.png` | `assets/` (sources for `@capacitor/assets`) |
| `tokens/*` | `brand/tokens/` |

The default theme in `src/client/styles.css` uses the Modern Chartroom palette and the Plus Jakarta Sans / Inter / JetBrains Mono stack. The fonts are self-hosted from `src/client/fonts/` (SIL OFL 1.1), so no font CDN is needed.

### Instance theme packs still win

A theme pack (`WAYPOINT_THEME_PACK`) can override any root CSS variable, rename the app, and supply its own logos and favicon. Pack tokens are injected after the bundled stylesheet, so a private overlay keeps full control of colors, fonts, and logos on top of the Modern Chartroom defaults.

### Regenerating native icons and splash screens

```bash
npm run mobile:brand                          # regenerate ios/ and android/ icons from assets/
npm run mobile:brand -- /path/to/brand-kit    # copy a new kit into place, then regenerate
npm run mobile:sync
```
