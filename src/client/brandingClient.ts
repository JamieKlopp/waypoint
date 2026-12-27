import { applyBranding, brandTitle, DEFAULT_BRANDING, type Branding } from '../shared/branding'
import { THEME_PRESET_TOKENS, type ThemeTokens } from '../shared/customTheme'
import { apiUrl, applyNativeAuth, fetchCredentials, isNativeApp } from './serverUrl'

/** Loads instance branding before the app renders. Falls back to Waypoint defaults if it cannot be read. */
export async function loadBrandingClient(opts: { updateTitle?: boolean } = {}): Promise<void> {
  try {
    const headers = new Headers({ accept: 'application/json' })
    applyNativeAuth(headers)
    const res = await fetch(apiUrl('api/branding'), { credentials: isNativeApp() ? fetchCredentials() : 'same-origin', headers })
    if (!res.ok) return
    const data = (await res.json()) as Partial<Branding> & {
      palette?: {
        boardColors?: Record<string, { name: string; hex: string }>
        labelColors?: Record<string, { name: string; hex: string }>
        defaultPreview?: { bg: string; list: string; card: string; accent: string }
        defaultTokens?: ThemeTokens
      }
    }
    const branding: Branding = { ...DEFAULT_BRANDING, ...data, appName: DEFAULT_BRANDING.appName, themes: data.themes ?? [], rootTokens: data.rootTokens ?? {}, listSwatchNames: data.listSwatchNames ?? {} }
    applyBranding(branding, data.palette)
    if (data.palette?.defaultTokens) THEME_PRESET_TOKENS.default = data.palette.defaultTokens
    if (opts.updateTitle !== false) document.title = brandTitle(branding)
  } catch {
    /* keep defaults */
  }
}

/** Re-reads branding after an admin changes the installation label or enterprise logo (live, no reload). */
export async function refreshBrandingClient(): Promise<void> {
  await loadBrandingClient({ updateTitle: false })
}
