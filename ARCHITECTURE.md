# Architecture

Woodstack is one Node.js process.

- `src/server`: Hono HTTP server, SQLite storage (`node:sqlite`), authentication, and services for boards, cards, timelines, invites, feedback, and webhooks.
- `src/client`: React and Vite single-page app.
- `src/shared`: types and logic shared by server and client, including scheduling, dependencies, palettes, and branding.
- `dist/server.mjs`: bundled server. `dist/public`: built client.

Data lives in `WOODSTACK_DATA_DIR` (default `./data`): `waypoint.db` plus uploaded files. Schema changes are ordered migrations in `src/server/db/schema.ts`.

Live updates use server-sent events.

## Instance branding and theme packs

The core ships a neutral Woodstack look. A deployment can rebrand it without changing core code.

1. The Woodstack mark and wordmark are always shown and cannot be renamed or replaced. `WOODSTACK_INSTANCE_LABEL` adds an enterprise installation label beside them; a custom `WOODSTACK_APP_NAME` is treated as that label for backward compatibility. Workspace admins can override the label and upload an enterprise logo in Admin Console > Branding (`PATCH /api/admin/branding`, `POST`/`DELETE /api/admin/branding/logo`). See docs/BRAND.md.
2. `WOODSTACK_APP_TAGLINE` sets the short description.
3. `WOODSTACK_THEME_PACK` points to a JSON file. Files it references must sit in the same directory or below it, and are served at `/branding/<file>`.

Environment variables override the same fields in the pack (except the core name, which is fixed). Legacy `WAYPOINT_*` environment variable names remain supported as fallbacks.

The browser reads the resolved branding from `GET /api/branding` before it renders. The server injects the app name, theme color, root tokens, and pack stylesheet into `index.html`, and builds `/manifest.webmanifest` from the branding.

### Theme pack format

```json
{
  "appName": "Example Team Boards",
  "tagline": "Optional tagline",
  "defaultThemeName": "Example Default",
  "logo": "logo.svg",
  "logoStacked": "logo-stacked.svg",
  "favicon": "favicon.svg",
  "css": "theme.css",
  "themeColor": "#1f2937",
  "backgroundColor": "#f3f4f6",
  "rootTokens": { "--brand-yellow": "#0f766e", "--on-accent": "#ffffff" },
  "boardColors": { "teal": { "name": "Teal", "hex": "#0f766e" } },
  "labelColors": { "yellow": { "name": "Yellow", "hex": "#d9a514" } },
  "listSwatchNames": { "#0f766e": "Teal" },
  "surfaceSwatches": ["#0f766e", "#d1fae5", "#ffffff"],
  "defaultTheme": {
    "name": "Example Default",
    "preview": { "bg": "#f3f4f6", "list": "#e5e7eb", "card": "#ffffff", "accent": "#0f766e" },
    "tokens": { }
  },
  "themes": [
    {
      "key": "brand",
      "name": "Example Brand",
      "mood": "Brand",
      "canvas": "#d1fae5",
      "fallbackCanvas": null,
      "tileBar": "linear-gradient(90deg, #0f766e, #d1fae5)",
      "preview": { "bg": "#d1fae5", "list": "#ecfdf5", "card": "#ffffff", "accent": "#0f766e" }
    }
  ],
  "backgroundSwatches": [{ "name": "Mint", "hex": "#d1fae5", "code": "optional" }],
  "backgroundSwatchesLabel": "Brand backgrounds"
}
```

- `themes[].key` becomes a board theme. The board page gets the class `theme-<key>` and `data-theme="<key>"`, so `theme.css` can style it.
- `canvas` is stored as the board background when that theme is picked.
- `fallbackCanvas` is painted only when the board has no background of its own.
- `tokens` is an optional full set of custom-theme tokens, offered as a preset in the theme designer.
- `surfaceSwatches` optionally replaces the built-in swatches offered for list colors, board backgrounds, and color covers.
- `--brand-yellow` is the accent token name used by the default stylesheet. Override it to change the accent.

See `examples/theme-pack`.

## Webhooks

AI, feedback, and sync webhooks are optional and off unless their URL and secret are set. The AI runner contract is described in the README.
