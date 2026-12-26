/**
 * Waypoint — Modern Chartroom Tailwind CSS v3 Preset
 * License: AGPL-3.0-only (Commercial License available; see COMMERCIAL-LICENSE.md)
 *
 * Usage in tailwind.config.js:
 *   module.exports = {
 *     darkMode: ['class', '[data-theme="dark"]'],
 *     presets: [require('./tokens/tailwind.preset.js')],
 *   };
 */

module.exports = {
  theme: {
    extend: {
      colors: {
        wp: {
          navy: '#0F172A',
          compass: '#2563EB',
          cyan: '#0EA5E9',
          alabaster: '#F8FAFC',
          amber: '#F59E0B',
        },
        bg: {
          DEFAULT: 'var(--wp-bg)',
          sidebar: 'var(--wp-bg-sidebar)',
        },
        surface: {
          DEFAULT: 'var(--wp-surface)',
          subtle: 'var(--wp-surface-subtle)',
          hover: 'var(--wp-surface-hover)',
        },
        border: {
          DEFAULT: 'var(--wp-border)',
          strong: 'var(--wp-border-strong)',
        },
        ink: {
          DEFAULT: 'var(--wp-text)',
          muted: 'var(--wp-text-muted)',
          subtle: 'var(--wp-text-subtle)',
          inverse: 'var(--wp-text-inverse)',
        },
        primary: {
          DEFAULT: 'var(--wp-primary)',
          hover: 'var(--wp-primary-hover)',
          fg: 'var(--wp-primary-fg)',
          soft: 'var(--wp-primary-soft)',
          'soft-fg': 'var(--wp-primary-soft-fg)',
        },
        secondary: {
          DEFAULT: 'var(--wp-secondary)',
          hover: 'var(--wp-secondary-hover)',
          fg: 'var(--wp-secondary-fg)',
          soft: 'var(--wp-secondary-soft)',
          'soft-fg': 'var(--wp-secondary-soft-fg)',
        },
        warning: {
          DEFAULT: 'var(--wp-warning)',
          soft: 'var(--wp-warning-soft)',
          'soft-fg': 'var(--wp-warning-soft-fg)',
        },
        success: {
          DEFAULT: 'var(--wp-success)',
          soft: 'var(--wp-success-soft)',
          'soft-fg': 'var(--wp-success-soft-fg)',
        },
        danger: {
          DEFAULT: 'var(--wp-danger)',
          soft: 'var(--wp-danger-soft)',
          'soft-fg': 'var(--wp-danger-soft-fg)',
        },
        gantt: {
          active: 'var(--wp-gantt-active)',
          synced: 'var(--wp-gantt-synced)',
          milestone: 'var(--wp-gantt-milestone)',
          neutral: 'var(--wp-gantt-neutral)',
          today: 'var(--wp-gantt-today)',
        },
      },
      fontFamily: {
        display: ['"Plus Jakarta Sans"', '"Inter"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        sans: ['"Inter"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      borderRadius: {
        sm: 'var(--wp-radius-sm)',
        md: 'var(--wp-radius-md)',
        lg: 'var(--wp-radius-lg)',
        xl: 'var(--wp-radius-xl)',
      },
      boxShadow: {
        xs: 'var(--wp-shadow-xs)',
        sm: 'var(--wp-shadow-sm)',
        md: 'var(--wp-shadow-md)',
        lg: 'var(--wp-shadow-lg)',
      },
    },
  },
};
