/**
 * Custom board themes (migration 12). A user designs a named palette with one #rrggbb color for every
 * --th-* token the curated themes define. Boards store a custom theme as 'custom:<id>' in boards.theme.
 */
import { parseHex } from './color'

export const THEME_TOKEN_KEYS = ["bg","head","list","card","surface-2","modal","text","muted","border","line-strong","accent","accent-text","accent-hover","accent-soft","tick","topbar","topbar-text","topbar-accent","topbar-accent-text","input","hover","weekend","out","today","link"] as const

export type ThemeTokenKey = (typeof THEME_TOKEN_KEYS)[number]

export type ThemeTokens = Record<ThemeTokenKey, string>

/** Plain-English labels for each color input in the theme designer. */
export const THEME_TOKEN_LABELS: Record<ThemeTokenKey, string> = {
  bg: 'Board background',
  head: 'Board header',
  list: 'List surface',
  card: 'Card surface',
  'surface-2': 'Secondary surface',
  modal: 'Card window and dialogs',
  text: 'Primary text',
  muted: 'Muted text',
  border: 'Border',
  'line-strong': 'Strong border',
  accent: 'Accent color',
  'accent-text': 'Text on accent',
  'accent-hover': 'Accent hover',
  'accent-soft': 'Soft accent',
  tick: 'Board title marker',
  topbar: 'Header/top bar',
  'topbar-text': 'Top bar text',
  'topbar-accent': 'Top bar highlight',
  'topbar-accent-text': 'Text on top bar highlight',
  input: 'Input background',
  hover: 'Hover highlight',
  weekend: 'Weekend days',
  out: 'Days outside the month',
  today: 'Today highlight',
  link: 'Links',
}

/** Built-in palettes offered as "Start from preset" in the designer. */
export const THEME_PRESET_TOKENS: Record<string, ThemeTokens> = {
  "default": {
    "bg": "#f6f5f2",
    "head": "#f6f5f2",
    "list": "#e6e8ee",
    "card": "#ffffff",
    "surface-2": "#f6f5f2",
    "modal": "#ffffff",
    "text": "#0f172a",
    "muted": "#334155",
    "border": "#d6d9e0",
    "line-strong": "#64748b",
    "accent": "#4f46e5",
    "accent-text": "#ffffff",
    "accent-hover": "#4338ca",
    "accent-soft": "#e0e7ff",
    "tick": "#4f46e5",
    "topbar": "#0f172a",
    "topbar-text": "#ffffff",
    "topbar-accent": "#4f46e5",
    "topbar-accent-text": "#ffffff",
    "input": "#ffffff",
    "hover": "#e4e4e4",
    "weekend": "#faf8f5",
    "out": "#f4f3f1",
    "today": "#fffbf0",
    "link": "#0f172a"
  },
  "cobalt": {
    "bg": "#dbe6fb",
    "head": "#eaf0fd",
    "list": "#c9d9f7",
    "card": "#ffffff",
    "surface-2": "#eef3fd",
    "modal": "#ffffff",
    "text": "#0b1a3a",
    "muted": "#2c3e66",
    "border": "#a9bde6",
    "line-strong": "#4a6296",
    "accent": "#1d4ed8",
    "accent-text": "#ffffff",
    "accent-hover": "#173ea9",
    "accent-soft": "#d3e0fb",
    "tick": "#1d4ed8",
    "topbar": "#0b1f4d",
    "topbar-text": "#ffffff",
    "topbar-accent": "#8fb4ff",
    "topbar-accent-text": "#0b1a3a",
    "input": "#ffffff",
    "hover": "#b4c8f3",
    "weekend": "#e6eefc",
    "out": "#d3e0f7",
    "today": "#fff4d6",
    "link": "#1d4ed8"
  },
  "coral": {
    "bg": "#ffd9cc",
    "head": "#ffe8e0",
    "list": "#ffc9b8",
    "card": "#fffaf8",
    "surface-2": "#fff0ea",
    "modal": "#fffaf8",
    "text": "#3a1410",
    "muted": "#6b2f25",
    "border": "#f0a892",
    "line-strong": "#a8503a",
    "accent": "#c2331f",
    "accent-text": "#ffffff",
    "accent-hover": "#9c2817",
    "accent-soft": "#ffd2c4",
    "tick": "#e0533a",
    "topbar": "#5a1a12",
    "topbar-text": "#ffffff",
    "topbar-accent": "#ff9a7a",
    "topbar-accent-text": "#3a1410",
    "input": "#ffffff",
    "hover": "#f8b7a6",
    "weekend": "#ffe3da",
    "out": "#ffd2c4",
    "today": "#fff1c9",
    "link": "#a82a18"
  },
  "terracotta": {
    "bg": "#e9dccb",
    "head": "#f1e7da",
    "list": "#dccbb5",
    "card": "#fdf9f3",
    "surface-2": "#f4ecdf",
    "modal": "#fdf9f3",
    "text": "#2e2419",
    "muted": "#5b4a38",
    "border": "#c9b59c",
    "line-strong": "#7d6a52",
    "accent": "#9c4a2b",
    "accent-text": "#ffffff",
    "accent-hover": "#7c3a20",
    "accent-soft": "#ecd3c2",
    "tick": "#7c8760",
    "topbar": "#3b4432",
    "topbar-text": "#ffffff",
    "topbar-accent": "#d9a077",
    "topbar-accent-text": "#2e2419",
    "input": "#fffdf9",
    "hover": "#cbbfa6",
    "weekend": "#efe4d5",
    "out": "#e4d6c3",
    "today": "#f8ecc9",
    "link": "#8a3f23"
  },
  "cedar": {
    "bg": "#e3cfb2",
    "head": "#eddfcb",
    "list": "#d6bd9c",
    "card": "#fbf4e8",
    "surface-2": "#f2e6d3",
    "modal": "#fbf4e8",
    "text": "#2b1d12",
    "muted": "#5a4330",
    "border": "#c2a684",
    "line-strong": "#7a5f42",
    "accent": "#6e4324",
    "accent-text": "#ffffff",
    "accent-hover": "#553219",
    "accent-soft": "#e8d2b4",
    "tick": "#a8662f",
    "topbar": "#3a2618",
    "topbar-text": "#fbf4e8",
    "topbar-accent": "#e0a85c",
    "topbar-accent-text": "#2b1d12",
    "input": "#fffaf2",
    "hover": "#c7ac8b",
    "weekend": "#ead9c1",
    "out": "#dfc9aa",
    "today": "#f7e7b8",
    "link": "#6e4324"
  },
  "coastal": {
    "bg": "#d9e7ea",
    "head": "#e7f0f2",
    "list": "#c8dce0",
    "card": "#fbfdfe",
    "surface-2": "#edf4f5",
    "modal": "#fbfdfe",
    "text": "#15303a",
    "muted": "#3c5963",
    "border": "#a9c5cb",
    "line-strong": "#527a84",
    "accent": "#1f6b7a",
    "accent-text": "#ffffff",
    "accent-hover": "#175360",
    "accent-soft": "#cfe4e8",
    "tick": "#3d8c9b",
    "topbar": "#1d3f49",
    "topbar-text": "#ffffff",
    "topbar-accent": "#9fd3dc",
    "topbar-accent-text": "#15303a",
    "input": "#ffffff",
    "hover": "#b2cdd3",
    "weekend": "#e2eef0",
    "out": "#d0e2e5",
    "today": "#fbf1cf",
    "link": "#1a5c69"
  },
  "lavender": {
    "bg": "#e3dff0",
    "head": "#edeaf6",
    "list": "#d5d0e8",
    "card": "#fcfbfe",
    "surface-2": "#f1eff8",
    "modal": "#fcfbfe",
    "text": "#26203a",
    "muted": "#4f4768",
    "border": "#bcb5d6",
    "line-strong": "#6d6491",
    "accent": "#5b4b8a",
    "accent-text": "#ffffff",
    "accent-hover": "#473a6e",
    "accent-soft": "#dcd6ee",
    "tick": "#8a78b8",
    "topbar": "#332c4d",
    "topbar-text": "#ffffff",
    "topbar-accent": "#c9bdf0",
    "topbar-accent-text": "#26203a",
    "input": "#ffffff",
    "hover": "#c5bfdc",
    "weekend": "#eae7f4",
    "out": "#dcd8ec",
    "today": "#faf0cf",
    "link": "#51427d"
  },
  "midnight": {
    "bg": "#0f172a",
    "head": "#16203a",
    "list": "#1b2540",
    "card": "#24304f",
    "surface-2": "#1a2338",
    "modal": "#1a2338",
    "text": "#e8edf7",
    "muted": "#b4bfd6",
    "border": "#3a4768",
    "line-strong": "#6b7a9e",
    "accent": "#7cb4ff",
    "accent-text": "#0b1224",
    "accent-hover": "#a3cbff",
    "accent-soft": "#2b3d66",
    "tick": "#7cb4ff",
    "topbar": "#080d1a",
    "topbar-text": "#e8edf7",
    "topbar-accent": "#7cb4ff",
    "topbar-accent-text": "#0b1224",
    "input": "#111a2e",
    "hover": "#323b53",
    "weekend": "#141d33",
    "out": "#10182b",
    "today": "#2a3556",
    "link": "#9cc6ff"
  },
  "forest": {
    "bg": "#0d1a14",
    "head": "#13251c",
    "list": "#172c22",
    "card": "#1f3a2d",
    "surface-2": "#152a20",
    "modal": "#152a20",
    "text": "#e7f1ea",
    "muted": "#b3cabb",
    "border": "#345744",
    "line-strong": "#648a74",
    "accent": "#e3b75a",
    "accent-text": "#1a1406",
    "accent-hover": "#f0cc7e",
    "accent-soft": "#2c4a36",
    "tick": "#e3b75a",
    "topbar": "#07110c",
    "topbar-text": "#e7f1ea",
    "topbar-accent": "#e3b75a",
    "topbar-accent-text": "#1a1406",
    "input": "#0f2018",
    "hover": "#2e4138",
    "weekend": "#112219",
    "out": "#0e1c15",
    "today": "#2c4430",
    "link": "#efd08a"
  }
}

export const CUSTOM_THEME_PREFIX = 'custom:'

export interface CustomTheme {
  id: string
  /** Board theme key that selects this theme: 'custom:<id>'. */
  key: string
  name: string
  tokens: ThemeTokens
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export function isCustomThemeKey(value: unknown): value is string {
  return typeof value === 'string' && /^custom:[a-z0-9_]{1,40}$/.test(value)
}

export function customThemeId(value: string): string {
  return value.slice(CUSTOM_THEME_PREFIX.length)
}

/** Value for the data-theme attribute: custom themes all share the 'custom' rules and set colors inline. */
export function themeAttr(value: string | null | undefined): string {
  return isCustomThemeKey(value) ? 'custom' : (value ?? 'default')
}

/**
 * Checks a palette: every token must be present as #rrggbb (stored lowercase), and nothing else is kept.
 * Returns an error message instead when something is wrong.
 */
export function validateThemeTokens(raw: unknown): { tokens: ThemeTokens } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Theme colors must be an object' }
  const input = raw as Record<string, unknown>
  const tokens = {} as ThemeTokens
  for (const key of THEME_TOKEN_KEYS) {
    const value = input[key]
    if (typeof value !== 'string') return { error: 'Missing color for ' + THEME_TOKEN_LABELS[key] }
    const hex = parseHex(value)
    if (!hex) return { error: THEME_TOKEN_LABELS[key] + ' must be a #rrggbb color' }
    tokens[key] = hex
  }
  return { tokens }
}

export function cleanThemeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim().replace(/\s+/g, ' ')
  if (!name || name.length > 60) return null
  return name
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

/** Dark custom themes get the dark status-chip colors, like Midnight Slate and Deep Forest. */
export function isDarkTokens(tokens: Pick<ThemeTokens, 'bg'>): boolean {
  return luminance(tokens.bg) < 0.2
}

/** Inline CSS custom properties that paint a custom theme. */
export function themeTokenStyle(tokens: ThemeTokens): Record<string, string> {
  const style: Record<string, string> = {}
  for (const key of THEME_TOKEN_KEYS) style['--th-' + key] = tokens[key]
  style['--page-bg'] = tokens.bg
  return style
}
