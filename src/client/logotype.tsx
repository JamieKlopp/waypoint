import type { CSSProperties } from 'react'
import { getBranding } from '../shared/branding'
import { asset } from './api'

/**
 * Instance logo. By default Woodstack shows the T1 Architectural Slab mark (Carbon & International Orange)
 * plus the app name as text in the W1 Geist SemiBold wordmark style. A theme pack can supply its own logo
 * images (logo / logoStacked), which replace the default mark.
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
      {/* T1 Architectural Slab mark. Colors follow the brand tokens so a theme pack can restyle it. */}
      <svg className="wp-mark" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
        <rect width="512" height="512" rx="112" fill="var(--wp-mark-tile, #111318)" />
        <rect
          x="1"
          y="1"
          width="510"
          height="510"
          rx="111"
          fill="none"
          stroke="var(--wp-mark-tile-line, #252A34)"
          strokeWidth="2"
        />
        <rect x="52" y="81" width="272" height="94" rx="10" fill="var(--wp-orange, #F97316)" />
        <rect x="120" y="209" width="340" height="94" rx="10" fill="var(--wp-mark-bar, #FFFFFF)" />
        <rect x="52" y="337" width="340" height="94" rx="10" fill="var(--wp-mark-bar, #FFFFFF)" />
      </svg>
      <span className="wp-word" aria-hidden="true">
        {brand.appName}
      </span>
    </span>
  )
}

export const WoodstackLogotype = WaypointLogotype
