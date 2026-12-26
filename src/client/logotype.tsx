import type { CSSProperties } from 'react'
import { getBranding } from '../shared/branding'
import { href } from './api'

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
        <img src={href(image)} alt="" draggable={false} />
      </span>
    )
  }
  return (
    <span className={cls} role="img" aria-label={brand.appName} style={{ '--wp-name': JSON.stringify(brand.appName) } as CSSProperties}>
      <svg className="wp-mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        <path
          d="M24 3c-8.3 0-15 6.6-15 14.8C9 28.6 24 45 24 45s15-16.4 15-27.2C39 9.6 32.3 3 24 3z"
          fill="var(--brand-yellow)"
        />
        <circle cx="24" cy="18" r="6" fill="var(--brand-black)" />
      </svg>
      <span className="wp-word" aria-hidden="true">
        {brand.appName}
      </span>
    </span>
  )
}
