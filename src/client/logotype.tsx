import type { CSSProperties } from 'react'
import { getBranding } from '../shared/branding'
import { asset } from './api'

/**
 * Instance logo. By default Waypoint shows a simple pin mark plus the app name as text.
 * A theme pack can supply its own logo images (logo / logoStacked), which replace the default mark.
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
      {/* Modern Chartroom waypoint star. Colors follow the brand tokens so a theme pack can restyle it. */}
      <svg className="wp-mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        <rect x="1" y="1" width="46" height="46" rx="11" fill="var(--wp-mark-tile, #1e293b)" stroke="var(--wp-mark-tile-line, #334155)" strokeWidth="1" />
        <path d="M24 7.5 Q24.7 23.3 40.5 24 Q24.7 24.7 24 40.5 Q23.3 24.7 7.5 24 Q23.3 23.3 24 7.5 Z" fill="var(--wp-mark-star, #f8fafc)" />
        <circle cx="24" cy="24" r="5.6" fill="var(--wp-mark-tile, #1e293b)" />
        <circle cx="24" cy="24" r="3.1" fill="var(--wp-signal-amber, #f59e0b)" />
      </svg>
      <span className="wp-word" aria-hidden="true">
        {brand.appName}
      </span>
    </span>
  )
}
