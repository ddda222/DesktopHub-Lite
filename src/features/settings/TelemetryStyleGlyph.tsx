/**
 * 设置页「仪表样式」选项的静态微缩预览：与胶囊内实时读数同一套视觉语言，
 * 以固定 62% 示例值定格展示，不运行动画。
 */
import type { CSSProperties } from 'react'
import type { TelemetryStyle } from '@/features/island/telemetryReadout'

export interface TelemetryStyleGlyphProps {
  style: TelemetryStyle
}

const PREVIEW_PERCENT = 62
const RING_C = 2 * Math.PI * 4
const GAUGE_C = Math.PI * 6
const DOT_CELLS = 9
const TICK_CELLS = 8

const dotLit = Math.max(1, Math.ceil((PREVIEW_PERCENT / 100) * DOT_CELLS))
const tickLit = Math.max(1, Math.round((PREVIEW_PERCENT / 100) * TICK_CELLS))
const ratio = PREVIEW_PERCENT / 100

const PULSE_BARS = [1, 2, 3, 4] as const
const DOT_ROWS = [1, 2, 3] as const
const DOT_COLS = [1, 2, 3] as const
const TICK_LIST = Array.from({ length: TICK_CELLS }, (_, idx) => idx + 1)

export function TelemetryStyleGlyph({ style }: TelemetryStyleGlyphProps) {
  return (
    <span className={`tel-glyph glyph-${style}`} aria-hidden="true">
      {style === 'text' ? '62%' : null}

      {style === 'bar' ? (
        <i className="g-bar-track">
          <i className="g-bar-fill" />
        </i>
      ) : null}

      {style === 'ring' ? (
        <svg className="g-ring" viewBox="0 0 12 12">
          <circle className="g-ring-bg" cx="6" cy="6" r="4" />
          <circle
            className="g-ring-arc"
            cx="6"
            cy="6"
            r="4"
            strokeDasharray={RING_C}
            strokeDashoffset={RING_C * (1 - ratio)}
          />
        </svg>
      ) : null}

      {style === 'pulse'
        ? PULSE_BARS.map((bar) => (
            <i
              key={bar}
              className={`g-pulse-bar${bar <= 3 ? ' is-lit' : ''}`}
              style={{ '--bar-h': `${2 + bar * 1.6}px` } as CSSProperties}
            />
          ))
        : null}

      {style === 'wave' ? (
        <svg className="g-wave" viewBox="0 0 14 9" preserveAspectRatio="none">
          <polyline className="g-wave-line" points="0,6.6 2,4.4 4,5.6 6,2.4 8,3.8 10,1.6 12,4.8 14,3.4" />
        </svg>
      ) : null}

      {style === 'dots'
        ? DOT_ROWS.map((row) =>
            DOT_COLS.map((col) => (
              <i
                key={`${row}-${col}`}
                className={`g-dot${(col - 1) * 3 + (3 - row) < dotLit ? ' is-lit' : ''}`}
              />
            ))
          )
        : null}

      {style === 'gauge' ? (
        <svg className="g-gauge" viewBox="0 0 16 9">
          <path className="g-gauge-track" d="M2 8 A6 6 0 0 1 14 8" />
          <path
            className="g-gauge-arc"
            d="M2 8 A6 6 0 0 1 14 8"
            strokeDasharray={GAUGE_C}
            strokeDashoffset={GAUGE_C * (1 - ratio)}
          />
          <line
            className="g-gauge-needle"
            x1="8"
            y1="8"
            x2="8"
            y2="3"
            transform={`rotate(${-90 + ratio * 180} 8 8)`}
          />
        </svg>
      ) : null}

      {style === 'tick' ? (
        <>
          {TICK_LIST.map((cell) => (
            <i key={cell} className={`g-tick-cell${cell <= tickLit ? ' is-lit' : ''}`} />
          ))}
          <b className="g-tick-cursor" style={{ left: `${ratio * 12}px` }} />
        </>
      ) : null}
    </span>
  )
}

export default TelemetryStyleGlyph
