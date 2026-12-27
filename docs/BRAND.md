# Woodstack — Official Brand Kit (Diamond Core IFR + Carbon & International Orange)

Production-ready brand identity assets and design tokens for **Woodstack** (self-hosted Kanban, Timeline/Gantt, and AI project builder).

- **Mark:** **S5 — Diamond Core IFR** (100% pure flat solid white 4-point Sharp Precision IFR star with a 45°-rotated International Orange diamond beacon core; zero blue shadow or tint).
- **Palette:** **P1 — Carbon & International Orange** (`#111318`, `#FFFFFF`, `#F97316`, `#EA580C`, `#FB923C`).
- **Fonts:** `Plus Jakarta Sans`, `Inter`, `JetBrains Mono` (SIL Open Font License 1.1).

## Directory Structure

```text
modern-chartroom-kit/
├── README.md
├── svg/
│   ├── icon-dark.svg              # 512x512 Carbon (#111318) tile + flat white S5 star + #F97316 diamond core
│   ├── icon-light.svg             # 512x512 light (#FAFAFA) tile + flat Carbon S5 star + #F97316 diamond core
│   ├── icon-mark-dark.svg         # Transparent S5 mark styled for dark surfaces
│   ├── icon-mark-light.svg        # Transparent S5 mark styled for light surfaces
│   ├── icon-mono-dark.svg         # Single-color #111318 S5 mark for subtle light UI
│   ├── icon-mono-light.svg        # Single-color #FFFFFF S5 mark for subtle dark UI
│   ├── favicon.svg                # 32x32 optically thickened S5 SVG favicon
│   ├── wordmark-light.svg         # Horizontal header lockup for light surfaces
│   └── wordmark-dark.svg          # Horizontal header lockup for dark surfaces
├── icons/
│   ├── favicon.ico                # Multi-size ICO (16x16, 32x32, 48x48)
│   ├── favicon-16x16.png
│   ├── favicon-32x32.png
│   ├── favicon-48x48.png
│   ├── apple-touch-icon.png       # 180x180 opaque #111318 square (iOS)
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
│   │   ├── icon-only.png          # 1024x1024 opaque #111318
│   │   ├── icon-foreground.png    # 1024x1024 transparent (66% Android safe zone)
│   │   ├── icon-background.png    # 1024x1024 solid #111318
│   │   ├── splash.png             # 2732x2732 light splash (#FAFAFA)
│   │   └── splash-dark.png        # 2732x2732 dark splash (#111318)
│   └── social/
│       └── og-image.png           # 1200x630 Open Graph preview card
└── tokens/
    ├── tokens.css                 # Light (:root) + Dark (.dark / [data-theme="dark"])
    ├── tailwind.theme.css         # Tailwind CSS v4 @theme + @custom-variant dark
    ├── tailwind.preset.js         # Tailwind CSS v3 preset
    ├── tokens.json                # Machine-readable design tokens
    └── site.webmanifest           # PWA web app manifest
```

## Color Palette (P1 — Carbon + International Orange)

| Role | CSS Variable | Light Mode | Dark Mode | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Canvas Background | `--wp-bg` | `#FAFAFA` | `#111318` (Carbon) | Primary app background |
| Sidebar Surface | `--wp-bg-sidebar` | `#F4F4F5` | `#0D0F13` | Left navigation rail |
| Card Surface | `--wp-surface` | `#FFFFFF` | `#1A1D24` | Kanban cards, modals, panels |
| Subtle Surface | `--wp-surface-subtle` | `#F4F4F5` | `#22262F` | Columns, inputs, Gantt tracks |
| Primary Border | `--wp-border` | `#E4E4E7` | `#2A2F3A` | Card outlines, dividers |
| Primary Ink | `--wp-text` | `#111318` | `#FFFFFF` | Headings and primary copy |
| Muted Ink | `--wp-text-muted` | `#52525B` | `#A1A1AA` | Secondary labels and metadata |
| Primary Action | `--wp-primary` | `#F97316` (Int. Orange) | `#F97316` | Primary buttons, active nav, active Gantt |
| Primary Hover | `--wp-primary-hover` | `#EA580C` | `#FB923C` | Interactive hover state |
| Soft Brand Tint | `--wp-primary-soft` | `#FFF7ED` | `rgba(249,115,22,0.18)` | Active pills, soft callouts |
| Success | `--wp-success` | `#10B981` | `#34D399` | Shipped tasks, synced status |
| Danger | `--wp-danger` | `#EF4444` | `#F87171` | Blockers, destructive actions |

## Open-Source Typography (SIL OFL 1.1)

- **Display / Headings:** `Plus Jakarta Sans` (600, 700, 800)
- **UI / Body:** `Inter` (400, 500, 600, 700)
- **Monospace (IDs, dates, Gantt ticks, code):** `JetBrains Mono` (400, 500, 600)

### Self-hosted via Fontsource

```bash
npm install @fontsource-variable/plus-jakarta-sans @fontsource-variable/inter @fontsource-variable/jetbrains-mono
```

### HTML `<head>` Favicon & Manifest Snippet

```html
<link rel="icon" href="/icons/favicon.ico" sizes="48x48" />
<link rel="icon" href="/icons/favicon.svg" type="image/svg+xml" />
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32x32.png" />
<link rel="icon" type="image/png" sizes="16x16" href="/icons/favicon-16x16.png" />
<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />
<link rel="manifest" href="/site.webmanifest" />
<meta name="theme-color" content="#111318" />
<meta property="og:image" content="/icons/social/og-image.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
```

## Capacitor Mobile Assets (`@capacitor/assets`)

Copy the 5 files from `icons/capacitor/` into your Capacitor project's `assets/` folder, then run:

```bash
npx @capacitor/assets generate --iconBackgroundColor '#111318' --iconBackgroundColorDark '#111318' --splashBackgroundColor '#FAFAFA' --splashBackgroundColorDark '#111318'
```

## Copyright & License

Copyright 2026 Klopp US LLC — GNU AGPLv3 + Commercial License. Fonts (`Plus Jakarta Sans`, `Inter`, `JetBrains Mono`) are open-source under the SIL Open Font License 1.1.
