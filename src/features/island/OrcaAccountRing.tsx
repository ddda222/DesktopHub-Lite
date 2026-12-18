import { useMemo } from 'react'
import { OdometerText } from './components/OdometerText'
import './styles/island-subcomponents.css'

export interface ConcentricRingAccount {
  id: string
  shortLabel: string
  active: boolean
  quota: {
    source: 'official' | 'local' | 'cooldown' | 'unknown'
    fiveHourPercent: number | null
    sevenDayPercent: number | null
    rateLimited: boolean
    resetLabel: string
  }
}

export interface OrcaAccountRingProps {
  primary: ConcentricRingAccount | null
  secondary: ConcentricRingAccount | null
  switching?: boolean
  active?: boolean
  showPercent?: boolean
  reduced?: boolean
}

const OUTER_R = 6.2
const INNER_R = 3.6
const OUTER_C = 2 * Math.PI * OUTER_R
const INNER_C = 2 * Math.PI * INNER_R

export function OrcaAccountRing({
  primary,
  secondary,
  switching = false,
  active = false,
  showPercent = false,
  reduced = false
}: OrcaAccountRingProps) {
  const { percentText, outerTone, innerTone, outerDashoffset, innerDashoffset } = useMemo(() => {
    const q = primary?.quota
    let rem5: number | null = null
    if (q) {
      if (q.rateLimited) rem5 = 0
      else if (typeof q.fiveHourPercent === 'number' && Number.isFinite(q.fiveHourPercent)) {
        rem5 = Math.max(0, Math.min(100, Math.round(100 - q.fiveHourPercent)))
      }
    }

    let rem7: number | null = null
    if (q && typeof q.sevenDayPercent === 'number' && Number.isFinite(q.sevenDayPercent)) {
      rem7 = Math.max(0, Math.min(100, Math.round(100 - q.sevenDayPercent)))
    }

    const pText = !q
      ? '--'
      : q.rateLimited
        ? '0%'
        : rem5 !== null
          ? `${rem5}%`
          : rem7 !== null
            ? `${rem7}%`
            : '--'

    const outerP = !q
      ? 0.18
      : q.rateLimited
        ? 0.08
        : rem5 !== null
          ? Math.max(0.08, Math.min(1, rem5 / 100))
          : q.source === 'local'
            ? 0.45
            : 0.25

    const sec = secondary?.quota
    let innerP = 0.5
    if (sec) {
      if (sec.rateLimited) innerP = 0.12
      else if (typeof sec.fiveHourPercent === 'number') {
        const rem = Math.max(0, Math.min(100, 100 - sec.fiveHourPercent))
        innerP = Math.max(0.12, Math.min(1, rem / 100))
      } else {
        innerP = 0.72
      }
    } else if (rem7 !== null) {
      innerP = Math.max(0.1, Math.min(1, rem7 / 100))
    }

    let oTone = 'accent'
    if (q) {
      if (q.rateLimited) oTone = 'danger'
      else if (rem5 !== null) {
        if (rem5 <= 10) oTone = 'danger'
        else if (rem5 <= 25) oTone = 'warning'
        else if (rem5 >= 50) oTone = 'success'
      }
    }
    const iTone = sec?.rateLimited ? 'warning' : sec ? 'accent' : 'success'

    return {
      percentText: pText,
      outerTone: oTone,
      innerTone: iTone,
      outerDashoffset: (OUTER_C * (1 - outerP)).toFixed(2),
      innerDashoffset: (INNER_C * (1 - innerP)).toFixed(2)
    }
  }, [primary, secondary])

  const cls = [
    'orca-ring-badge inline-flex flex-none items-center gap-[4px]',
    switching ? 'is-switching' : '',
    active ? 'is-open' : '',
    showPercent ? 'with-percent' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span className={cls} aria-hidden="true">
      <svg
        className="orca-ring-svg block flex-none"
        width={showPercent ? 14 : 16}
        height={showPercent ? 14 : 16}
        viewBox="0 0 16 16"
        fill="none"
      >
        <circle className="ring-track" cx="8" cy="8" r={OUTER_R} strokeWidth="1.7" />
        <circle
          className={`ring-arc tone-${outerTone}`}
          cx="8"
          cy="8"
          r={OUTER_R}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeDasharray={OUTER_C.toFixed(2)}
          strokeDashoffset={outerDashoffset}
          transform="rotate(-90 8 8)"
        />
        <circle className="ring-track inner" cx="8" cy="8" r={INNER_R} strokeWidth="1.4" />
        <circle
          className={`ring-arc inner tone-${innerTone}`}
          cx="8"
          cy="8"
          r={INNER_R}
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeDasharray={INNER_C.toFixed(2)}
          strokeDashoffset={innerDashoffset}
          transform="rotate(-90 8 8)"
        />
      </svg>
      {showPercent && (
        <span className={`orca-ring-pct tnum tone-${outerTone} font-mono text-[10px] font-semibold leading-none tabular-nums text-ink-2`}>
          <OdometerText value={percentText} reduced={reduced} />
        </span>
      )}
    </span>
  )
}

export default OrcaAccountRing
