import type { Config } from 'tailwindcss'

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
        mono: ['var(--font-mono)']
      },
      fontSize: {
        '2xs': ['10px', { lineHeight: '1.3' }],
        xs: ['var(--text-xs, 11px)', { lineHeight: '1.35' }],
        sm: ['var(--text-sm, 12px)', { lineHeight: '1.4' }],
        base: ['var(--text-base, 13px)', { lineHeight: '1.45' }],
        md: ['var(--text-md, 14px)', { lineHeight: '1.45' }],
        lg: ['var(--text-lg, 16px)', { lineHeight: '1.35' }]
      },
      colors: {
        page: 'var(--page-bg)',
        surface: {
          DEFAULT: 'var(--surface)',
          2: 'var(--surface-2)',
          3: 'var(--surface-3)'
        },
        well: 'var(--well-bg)',
        ink: {
          DEFAULT: 'var(--text)',
          2: 'var(--text-2)',
          3: 'var(--text-3)'
        },
        line: {
          DEFAULT: 'var(--line)',
          strong: 'var(--line-strong)'
        },
        accent: {
          DEFAULT: 'var(--accent)',
          hover: 'var(--accent-hover)',
          ink: 'var(--accent-ink)',
          weak: 'var(--accent-weak)',
          text: 'var(--accent-text)'
        },
        danger: {
          DEFAULT: 'var(--danger)',
          weak: 'var(--danger-weak)'
        },
        warning: {
          DEFAULT: 'var(--warning)',
          weak: 'var(--warning-weak)'
        },
        success: {
          DEFAULT: 'var(--success)',
          weak: 'var(--success-weak)'
        }
      },
      borderRadius: {
        bar: 'var(--r-bar, 16px)',
        pop: 'var(--r-pop, 14px)',
        card: 'var(--r-card, 12px)',
        tile: 'var(--r-tile, 10px)',
        chip: 'var(--r-chip, 8px)'
      },
      boxShadow: {
        bar: 'var(--shadow-bar, 0 8px 24px rgba(15, 23, 42, 0.10))',
        pop: 'var(--shadow-pop, 0 12px 32px rgba(15, 23, 42, 0.14))',
        card: 'var(--shadow-card, 0 2px 8px rgba(15, 23, 42, 0.06))',
        soft: '0 1px 3px rgba(15, 23, 42, 0.06)'
      }
    }
  },
  plugins: []
} satisfies Config
