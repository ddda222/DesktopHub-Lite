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
        hero: ['var(--fs-hero, 26px)', { lineHeight: '1.1', letterSpacing: '-0.025em' }],
        tab: ['var(--fs-tab, 13.5px)', { lineHeight: '1.2' }],
        body: ['var(--fs-body, 13px)', { lineHeight: '1.45' }],
        ctrl: ['var(--fs-ctrl, 12px)', { lineHeight: '1.35' }],
        meta: ['var(--fs-meta, 11px)', { lineHeight: '1.35' }],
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
        bar: 'var(--r-bar, 17px)',
        shell: 'var(--r-shell, 18px)',
        pop: 'var(--r-pop, var(--r-shell, 18px))',
        sheet: 'var(--r-sheet, 12px)',
        card: 'var(--r-card, 12px)',
        menu: 'var(--r-menu, var(--r-card, 12px))',
        control: 'var(--r-control, 8px)',
        tile: 'var(--r-tile, var(--r-control, 8px))',
        chip: 'var(--r-chip, var(--r-control, 8px))',
        inner: 'var(--r-inner, 6px)',
        badge: 'var(--r-badge, 4px)',
        pill: 'var(--r-pill, 9999px)'
      },
      boxShadow: {
        bar: 'var(--bar-shadow)',
        pop: 'var(--pop-shadow)',
        card: 'var(--card-shadow)',
        soft: 'var(--card-shadow)'
      }
    }
  },
  plugins: []
} satisfies Config
