# Woodstack — Official Brand Kit (T1 Architectural Slab + W1 Geist SemiBold, Carbon & International Orange)

Production-ready brand identity assets and design tokens for **Woodstack** (self-hosted Kanban, Timeline/Gantt, and AI project builder).

- **Mark:** **T1 — Architectural Slab** (3-tier staggered horizontal timber/Gantt bar stack, machined `r=10px` corners, 80% tile fill).
- **Wordmark:** **W1 — `Geist` SemiBold** (`-0.035em` tracking), paired with `Inter` (UI) and `JetBrains Mono` (code/mono).
- **Palette:** **P1 — Carbon & International Orange**:
  - Carbon: `#111318` | Elevated Slate: `#1C2028` | Dark Border: `#252A34`
  - Pure White: `#FFFFFF` | Warm Alabaster: `#FAFAFA` | Soft Surface: `#F4F4F5` | Light Border: `#E4E4E7`
  - International Orange: `#F97316` | Hover: `#EA580C` | Highlight: `#FB923C` | Light Tint: `#FFF7ED`

## Where the assets live in this repo

| Kit folder | Repo location |
| :--- | :--- |
| `svg/` | `src/client/public/brand/` (plus `src/client/public/favicon.svg`) |
| `icons/` | `src/client/public/icons/` (plus root `favicon.ico`, `favicon-32x32.png`, `apple-touch-icon.png`) |
| `icons/capacitor/` | `assets/` (source images for the iOS and Android shells) |
| `tokens/` | `brand/tokens/` |

The in-app logo (`src/client/logotype.tsx`) draws the T1 mark inline and renders the **Woodstack** wordmark in the W1 style. The Woodstack mark and wordmark are always shown in the header, on the sign-in screen, and in the page title; no setting can remove, replace, or hide them.

## Enterprise installation label and logo

An enterprise installation can add its own identity *beside* the Woodstack brand:

- `WOODSTACK_INSTANCE_LABEL` sets the installation label (legacy `WAYPOINT_INSTANCE_LABEL` also works). Example: `WOODSTACK_INSTANCE_LABEL=Acme Engineering` renders `[T1 mark] Woodstack / Acme Engineering`.
- For backward compatibility, a custom `WOODSTACK_APP_NAME` or `WAYPOINT_APP_NAME` (anything other than `Woodstack` or `Waypoint`) becomes the installation label when `WOODSTACK_INSTANCE_LABEL` is unset.
- Workspace admins can set or clear the label in **Admin Console > Branding**, with a **Generate name** button for suggestions. An admin value overrides the environment; clearing it returns to the environment value. Changes apply live, without a restart.
- Admins can upload an enterprise logo (PNG, JPEG, WebP, or GIF, up to 2 MB; SVG is not accepted). It is stored under `<data dir>/branding/` and shown beside the Woodstack brand.
- The page title becomes `Woodstack · <installation label>` when a label is set.
- Label and logo changes are recorded in the admin audit log.

`WOODSTACK_APP_TAGLINE` and `WOODSTACK_THEME_PACK` (legacy `WAYPOINT_*` names still work) still set the tagline, colors, and extra board themes. A logo in a theme pack is shown as the enterprise logo beside Woodstack, not in place of it. See ARCHITECTURE.md.

## Directory Structure

```text
production-kit/
├── README.md
├── svg/
│   ├── icon-dark.svg              # 512x512 Carbon (#111318) rounded tile + T1 mark
│   ├── icon-light.svg             # 512x512 White (#FFFFFF) rounded tile + T1 mark
│   ├── icon-mark-dark.svg         # Transparent bg, T1 mark for dark surfaces (#F97316 + #FFFFFF)
│   ├── icon-mark-light.svg        # Transparent bg, T1 mark for light surfaces (#F97316 + #111318)
│   ├── icon-mono-dark.svg         # Transparent bg, pure #111318 monochrome T1 mark
│   ├── icon-mono-light.svg        # Transparent bg, pure #FFFFFF monochrome T1 mark
│   ├── favicon.svg                # 32x32 SVG favicon
│   ├── wordmark-light.svg         # Horizontal T1 + Woodstack lockup for light backgrounds
│   └── wordmark-dark.svg          # Horizontal T1 + Woodstack lockup for dark backgrounds
├── icons/
│   ├── favicon.ico                # Multi-size ICO (16x16, 32x32, 48x48)
│   ├── favicon-16x16.png
│   ├── favicon-32x32.png
│   ├── favicon-48x48.png
│   ├── apple-touch-icon.png       # 180x180 opaque #111318 (iOS)
│   ├── icon-64.png
│   ├── icon-96.png
│   ├── icon-128.png
│   ├── icon-192.png
│   ├── icon-256.png
│   ├── icon-384.png
│   ├── icon-512.png
│   ├── icon-1024.png
│   ├── icon-192-maskable.png      # PWA maskable (T1 within 80% safe circle)
│   ├── icon-512-maskable.png      # PWA maskable (T1 within 80% safe circle)
│   ├── capacitor/
│   │   ├── icon-only.png          # 1024x1024 opaque #111318
│   │   ├── icon-foreground.png    # 1024x1024 transparent (T1 within 66% Android adaptive safe circle)
│   │   ├── icon-background.png    # 1024x1024 solid #111318
│   │   ├── splash.png             # 2732x2732 light splash (#FAFAFA)
│   │   └── splash-dark.png        # 2732x2732 dark splash (#111318)
│   └── social/
│       └── og-image.png           # 1200x630 Open Graph preview card
├── tokens/
│   ├── tokens.css                 # CSS custom properties (light & dark themes)
│   ├── tailwind.theme.css         # Tailwind CSS v4 @theme tokens
│   ├── tailwind.preset.js         # Tailwind CSS v3 preset
│   └── tokens.json                # W3C design tokens
└── site.webmanifest               # Web app manifest
```

## Color Palette (P1 — Carbon + International Orange)

| Role | Token | Value |
| :--- | :--- | :--- |
| Carbon | `--ws-carbon` | `#111318` |
| Elevated Slate | `--ws-slate` | `#1C2028` |
| Dark Border | `--ws-slate-border` | `#252A34` |
| Pure White | `--ws-white` | `#FFFFFF` |
| Warm Alabaster | `--ws-alabaster` | `#FAFAFA` |
| Soft Surface | `--ws-soft-surface` | `#F4F4F5` |
| Light Border | `--ws-border-light` | `#E4E4E7` |
| International Orange | `--ws-orange` | `#F97316` |
| Orange Hover | `--ws-orange-hover` | `#EA580C` |
| Orange Highlight | `--ws-orange-highlight` | `#FB923C` |
| Light Tint | `--ws-orange-tint` | `#FFF7ED` |

The app's runtime theme uses the matching `--wp-*` custom properties in `src/client/styles.css`. A theme pack can override any of them.

## Typography (SIL OFL 1.1)

- **Wordmark:** `Geist` SemiBold (600), letter-spacing `-0.035em`
- **UI / Body:** `Inter` (400, 500, 600, 700)
- **Monospace (IDs, dates, Gantt ticks, code):** `JetBrains Mono` (400, 500, 600)

All fonts are self-hosted from `src/client/fonts/`. No CDN.

## HTML `<head>` Favicon & Manifest Snippet

```html
<link rel="icon" href="/icons/favicon.ico" sizes="48x48" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32x32.png" />
<link rel="icon" type="image/png" sizes="16x16" href="/icons/favicon-16x16.png" />
<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" content="#111318" />
<meta property="og:image" content="/icons/og-image.png" />
```

## Capacitor Mobile Assets (`@capacitor/assets`)

Copy the 5 files from `icons/capacitor/` into `assets/`, then run:

```bash
npm run mobile:brand
```

which runs `@capacitor/assets generate` with icon background `#111318` and splash backgrounds `#FAFAFA` (light) / `#111318` (dark).

## Copyright & License

Copyright 2026 Klopp US LLC — GNU AGPLv3 + Commercial License. Fonts (`Geist`, `Inter`, `JetBrains Mono`, `Plus Jakarta Sans`) are open-source under the SIL Open Font License 1.1.
