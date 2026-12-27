import type { CSSProperties } from 'react'
import { getBranding } from '../shared/branding'
import { asset } from './api'

/**
 * Instance logo. By default Woodstack shows the S5 Diamond Core IFR mark (Carbon & International Orange)
 * plus the app name as text. A theme pack can supply its own logo images (logo / logoStacked), which
 * replace the default mark.
 */
export function WaypointLogotype({
  tone = 'light',
  className = '',
  variant = 'horizontal',
}: {
  tone?: 'light' | 'dark'
  className?: string
  randomSpin?: boolean
  variant?: 'horizontal' | 'stacked'
}) {
  const brand = getBranding()
  const image = variant === 'stacked' ? brand.logoStackedUrl ?? brand.logoUrl : brand.logoUrl
  const cls = 'wp-logotype wp-' + variant + ' wp-' + tone + (className ? ' ' + className : '')
  if (image) {
    return (
      <span className={cls + ' wp-has-image'} role="img" aria-label={brand.appName}>
        <img src={asset(image)} alt="" draggable={false} />
      </span>
    )
  }
  return (
    <span className={cls} role="img" aria-label={brand.appName} style={{ '--wp-name': JSON.stringify(brand.appName) } as CSSProperties}>
      {/* S5 Diamond Core IFR mark. Colors follow the brand tokens so a theme pack can restyle it. */}
      <svg className="wp-mark" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <rect x="2" y="2" width="36" height="36" rx="9" fill="var(--wp-mark-tile, #1A1D24)" stroke="var(--wp-mark-tile-line, #2A2F3A)" strokeWidth="1" />
        <path
          d="M20 5.0 C20.9 15.1, 24.9 19.1, 35.0 20 C24.9 20.9, 20.9 24.9, 20 35.0 C19.1 24.9, 15.1 20.9, 5.0 20 C15.1 19.1, 19.1 15.1, 20 5.0 Z"
          fill="var(--wp-mark-star, #FFFFFF)"
        />
        <polygon points="20,15.5 24.5,20 20,24.5 15.5,20" fill="var(--wp-mark-tile, #1A1D24)" />
        <polygon points="20,17.0 23.0,20 20,23.0 17.0,20" fill="var(--wp-orange, #F97316)" />
      </svg>
      <span className="wp-word" aria-hidden="true">
        {brand.appName}
      </span>
    </span>
  )
}

export const WoodstackLogotype = WaypointLogotype
