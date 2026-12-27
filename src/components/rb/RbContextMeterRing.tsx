import { useEffect, useMemo, useRef } from 'react'
import { RbCounter } from './RbCounter'
import { useRbReducedMotion } from './reducedMotion'

export interface RbContextMeterSlice {
  category: string
  color: string
  netCents: number
  sharePercent: number
}

export interface RbContextMeterRingProps {
  slices: ReadonlyArray<RbContextMeterSlice>
  totalCents: number
  hoveredCategory: string | null
  selectedCategory: string | null
  /** 周期或视图切换信号：变化时播放一次顺时针错峰点亮入场（<= 340ms，完结零动画） */
  entranceKey: string
  segments?: number
  size?: number
  ariaLabel?: string
  onHoverCategory?: (category: string | null) => void
  onSelectCategory?: (category: string) => void
}

interface CompactAmountSpec {
  prefix: string
  value: number
  decimals: number
  suffix: string
}

function splitCompactAmount(cents: number): CompactAmountSpec {
  const prefix = cents < 0 ? '-¥' : '¥'
  const absYuan = Math.abs(cents) / 100
  if (absYuan >= 10000) {
    return { prefix, value: Math.round((absYuan / 10000) * 10) / 10, decimals: 1, suffix: '万' }
  }
  if (absYuan >= 1000) {
    return { prefix, value: Math.round(absYuan), decimals: 0, suffix: '' }
  }
  const decimals = absYuan % 1 === 0 ? 0 : 1
  return { prefix, value: Math.round(absYuan * 10) / 10, decimals, suffix: '' }
}

/** 构造环形扇区 SVG Path（用于精准悬停/点击命中，12 点方向顺时针起步）。 */
function describeArcBandPath(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  startRatio: number,
  endRatio: number
): string {
  const clampedStart = Math.max(0, Math.min(1, startRatio))
  const clampedEnd = Math.max(clampedStart, Math.min(1, endRatio))
  if (clampedEnd - clampedStart >= 0.9999) {
    return [
      `M ${cx} ${cy - outerR}`,
      `A ${outerR} ${outerR} 0 1 1 ${cx} ${cy + outerR}`,
      `A ${outerR} ${outerR} 0 1 1 ${cx} ${cy - outerR}`,
      `M ${cx} ${cy - innerR}`,
      `A ${innerR} ${innerR} 0 1 0 ${cx} ${cy + innerR}`,
      `A ${innerR} ${innerR} 0 1 0 ${cx} ${cy - innerR}`,
      'Z'
    ].join(' ')
  }
  const startAngle = clampedStart * Math.PI * 2 - Math.PI / 2
  const endAngle = clampedEnd * Math.PI * 2 - Math.PI / 2
  const largeArc = clampedEnd - clampedStart > 0.5 ? 1 : 0
  const x1 = cx + outerR * Math.cos(startAngle)
  const y1 = cy + outerR * Math.sin(startAngle)
  const x2 = cx + outerR * Math.cos(endAngle)
  const y2 = cy + outerR * Math.sin(endAngle)
  const x3 = cx + innerR * Math.cos(endAngle)
  const y3 = cy + innerR * Math.sin(endAngle)
  const x4 = cx + innerR * Math.cos(startAngle)
  const y4 = cy + innerR * Math.sin(startAngle)
  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z'
  ].join(' ')
}

/**
 * 复用 React Bits ContextMeter 架构提炼的 48 段放射刻度环形图：
 * - 纯 GPU transform（scaleY）+ opacity 驱动，零 JS 常驻 rAF、零滤镜重绘税；
 * - 切入或切换周期时顺时针错峰入场（<= 340ms），悬停/选中分类扇区沿弧线逐段波浪伸长高亮；
 * - 100% 绑定自定义主题 v3 --chart-* 语义 Token，完整联动外部图例与筛选逻辑。
 */
export function RbContextMeterRing({
  slices,
  totalCents,
  hoveredCategory,
  selectedCategory,
  entranceKey,
  segments = 48,
  size = 96,
  ariaLabel = '消费分类占比放射刻度环形图',
  onHoverCategory,
  onSelectCategory
}: RbContextMeterRingProps) {
  const reduced = useRbReducedMotion()
  const count = Math.max(16, Math.min(96, Math.round(segments)))
  const svgRef = useRef<SVGSVGElement | null>(null)
  const prevEntranceKeyRef = useRef<string | null>(null)

  const layout = useMemo(() => {
    const safeTotal = totalCents > 0 ? totalCents : slices.reduce((sum, s) => sum + Math.max(0, s.netCents), 0)
    let cursor = 0
    const arcs = slices.map((slice) => {
      const ratio = safeTotal > 0 ? Math.max(0, slice.netCents) / safeTotal : 0
      const start = cursor
      cursor = Math.min(1, cursor + ratio)
      return { slice, start, end: cursor }
    })

    const segmentOwners = Array.from({ length: count }, (_, i) => {
      if (arcs.length === 0 || safeTotal <= 0) return -1
      const mid = (i + 0.5) / count
      const owner = arcs.findIndex((a) => a.end > mid)
      return owner >= 0 ? owner : arcs.length - 1
    })

    const localIndexMap = new Map<number, number>()
    const segmentLocalIndices = segmentOwners.map((owner) => {
      if (owner < 0) return 0
      const next = localIndexMap.get(owner) ?? 0
      localIndexMap.set(owner, next + 1)
      return next
    })

    return { arcs, segmentOwners, segmentLocalIndices, safeTotal }
  }, [slices, totalCents, count])

  const activeCategory = hoveredCategory ?? selectedCategory
  const activeSlice = useMemo(
    () => (activeCategory ? slices.find((s) => s.category === activeCategory) ?? null : null),
    [activeCategory, slices]
  )
  const hasFocus = activeSlice !== null

  // 切入或切换周期时执行一次顺时针轻微错峰入场点亮（总时长 <= 340ms，完结后零残留动画）
  useEffect(() => {
    const svg = svgRef.current
    if (!svg || reduced || layout.arcs.length === 0) {
      prevEntranceKeyRef.current = entranceKey
      return
    }
    const isSame = prevEntranceKeyRef.current === entranceKey
    prevEntranceKeyRef.current = entranceKey
    if (isSame) return

    const lines = Array.from(svg.querySelectorAll<SVGLineElement>('.rb-cm-ring__seg'))
    const anims: Animation[] = []
    const stepMs = Math.min(3.5, 160 / Math.max(1, lines.length))
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (!line || typeof line.animate !== 'function') continue
      const delay = Math.round(i * stepMs)
      const anim = line.animate(
        [
          { opacity: 0.16, transform: 'scaleY(0.32)' },
          { opacity: 1, transform: 'scaleY(1)' }
        ],
        {
          duration: 170,
          delay,
          easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
          fill: 'backwards'
        }
      )
      anims.push(anim)
    }
    return () => {
      for (const a of anims) {
        try {
          a.cancel()
        } catch {
          // 忽略已卸载节点
        }
      }
    }
  }, [entranceKey, reduced, layout.arcs.length])

  const displayAmount = useMemo(
    () =>
      activeSlice
        ? splitCompactAmount(activeSlice.netCents)
        : layout.safeTotal > 0
          ? splitCompactAmount(layout.safeTotal)
          : null,
    [activeSlice, layout.safeTotal]
  )

  const strokeWidth = Math.min(4.2, 118 / count)

  return (
    <div
      className="rb-cm-ring"
      style={{ width: `${size}px`, height: `${size}px` }}
      onMouseLeave={() => onHoverCategory?.(null)}
    >
      <svg
        ref={svgRef}
        viewBox="0 0 80 80"
        className="rb-cm-ring__svg"
        role="img"
        aria-label={ariaLabel}
      >
        <g aria-hidden="true">
          {Array.from({ length: count }, (_, i) => {
            const owner = layout.segmentOwners[i] ?? -1
            const segSlice = owner >= 0 ? slices[owner] : undefined
            const isLit = Boolean(activeSlice && segSlice && segSlice.category === activeSlice.category)
            const isDim = hasFocus && !isLit
            const localIdx = layout.segmentLocalIndices[i] ?? 0
            const color = segSlice?.color ?? 'var(--chart-track, var(--glass-chip-bg))'
            const angle = (360 * i) / count
            return (
              <g key={i} transform={`rotate(${angle.toFixed(2)} 40 40)`}>
                <line
                  x1="40"
                  y1="4"
                  x2="40"
                  y2="14.5"
                  stroke={color}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  className={`rb-cm-ring__seg${isLit ? ' is-lit' : isDim ? ' is-dim' : ''}`}
                  style={{
                    transitionDelay: isLit ? `${Math.min(180, localIdx * 10)}ms` : '0ms'
                  }}
                />
              </g>
            )
          })}
        </g>

        {/* 透明无缝扇区命中层：保证任意角度悬停/点击均能 100% 响应 */}
        <g aria-hidden="true">
          {layout.arcs.map(({ slice, start, end }) => (
            <path
              key={slice.category}
              d={describeArcBandPath(40, 40, 21, 39, start, end)}
              fill="transparent"
              className="rb-cm-ring__hit"
              onMouseEnter={() => onHoverCategory?.(slice.category)}
              onClick={() => onSelectCategory?.(slice.category)}
            />
          ))}
        </g>
      </svg>

      <div className="rb-cm-ring__center" aria-live="polite">
        {activeSlice ? (
          <>
            <span className="rb-cm-ring__title max-w-[60px] truncate text-meta leading-tight text-ink-2">
              {activeSlice.category}
            </span>
            <span className="rb-cm-ring__pct mt-0.5 font-mono text-body font-semibold leading-tight text-ink tabular-nums">
              {activeSlice.sharePercent.toFixed(0)}%
            </span>
            {displayAmount ? (
              <span className="rb-cm-ring__sub mt-0.5 font-mono text-meta leading-tight text-ink-3 tabular-nums">
                <RbCounter
                  prefix={displayAmount.prefix}
                  value={displayAmount.value}
                  decimals={displayAmount.decimals}
                  suffix={displayAmount.suffix}
                  duration={0.28}
                  bounce={0.04}
                />
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className="rb-cm-ring__title text-meta leading-tight text-ink-2">分类</span>
            <span className="rb-cm-ring__pct mt-0.5 font-mono text-body font-semibold leading-tight text-ink tabular-nums">
              {displayAmount ? (
                <RbCounter
                  prefix={displayAmount.prefix}
                  value={displayAmount.value}
                  decimals={displayAmount.decimals}
                  suffix={displayAmount.suffix}
                  duration={0.32}
                  bounce={0.05}
                />
              ) : (
                '—'
              )}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

export default RbContextMeterRing
