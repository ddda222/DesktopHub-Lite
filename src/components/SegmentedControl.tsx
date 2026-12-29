import { Fragment, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { GlassLens } from '@/components/liquid-glass'
import { RbRubberSegment } from '@/components/rb/RbRubberSegment'
import { useReducedMotion } from '@/store'

/** 分段单选按钮项：支持可选视觉分隔线与微徽标。 */
export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
  badge?: string
  swatch?: string
  dividerBefore?: boolean
}

export type SegmentedLayoutMode = 'auto' | 'row' | 'grid'

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[]
  value?: T | null
  onChange: (value: T) => void
  name: string
  label: string
  /** 尺寸档位：sm（外 24px / 内 20px）或 md（外 28px / 内 24px，默认） */
  size?: 'sm' | 'md'
  /** 布局模式：auto（多选项自动切入规整等宽网格）、row（单行橡皮筋）、grid（强制多行等宽网格）。 */
  layout?: SegmentedLayoutMode
  /** 网格模式列数（默认根据选项数自适应）。 */
  columns?: number
  /** 选项较多时允许换行（缩窄后仍保持滑块与选中态完整）。 */
  wrap?: boolean
  renderPreview?: (option: SegmentedOption<T>, active: boolean) => ReactNode
  className?: string
}

/**
 * 判定分段控件是否应自动切入规整等宽网格选卡模式，避免多选项/图标文案被硬塞入单行滑槽造成重叠裁切。
 */
export function shouldUseGridSegmented(input: {
  optionsCount: number
  layout?: SegmentedLayoutMode
  columns?: number
  wrap?: boolean
  hasPreview?: boolean
  className?: string
}): boolean {
  if (input.wrap) return false
  if (input.layout === 'grid') return true
  if (input.columns !== undefined) return true
  if (input.className && /\bgrid-cols-/.test(input.className)) return true
  if (input.layout === 'row') return false
  if (input.optionsCount > 4) return true
  if (input.hasPreview && input.optionsCount >= 4) return true
  return false
}

/**
 * 分段单选控件：
 * - 多选项（> 4 项、显式 grid/columns 或带图标且 >= 4 项）：规整等宽多行网格选卡（零克隆双层、零重叠裁切）；
 * - 单行短选项（2–4 项且 !wrap）：像素对齐可拖拽橡皮筋分段器 RbRubberSegment；
 * - 多行折行模式（wrap）：保留纯 CSS GlassLens；
 * - 绝不替代展开页无框细底线 SlidingTabs。
 */
export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  name,
  label,
  size = 'md',
  layout = 'auto',
  columns,
  wrap = false,
  renderPreview,
  className
}: SegmentedControlProps<T>) {
  const reduced = useReducedMotion()
  const groupRef = useRef<HTMLSpanElement | null>(null)
  const gridItemRefs = useRef<Array<HTMLButtonElement | null>>([])

  const useGrid = shouldUseGridSegmented({
    optionsCount: options.length,
    layout,
    columns,
    wrap,
    hasPreview: Boolean(renderPreview),
    className
  })

  function handleSelect(nextValue: T): void {
    if (nextValue === value) return
    onChange(nextValue)
  }

  if (useGrid) {
    const resolvedCols = Math.max(
      1,
      Math.min(columns ?? (options.length <= 5 ? options.length : 4), Math.max(1, options.length))
    )
    const activeIndex = options.findIndex((opt) => opt.value === value)
    const gridClass = ['seg', 'dhl-seg', `dhl-seg-${size}`, 'dhl-seg-grid', className ?? '']
      .filter(Boolean)
      .join(' ')

    const handleGridKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
      const last = options.length - 1
      let nextIdx: number | null = null
      if (e.key === 'ArrowRight') nextIdx = Math.min(last, currentIdx + 1)
      else if (e.key === 'ArrowLeft') nextIdx = Math.max(0, currentIdx - 1)
      else if (e.key === 'ArrowDown') nextIdx = Math.min(last, currentIdx + resolvedCols)
      else if (e.key === 'ArrowUp') nextIdx = Math.max(0, currentIdx - resolvedCols)
      else if (e.key === 'Home') nextIdx = 0
      else if (e.key === 'End') nextIdx = last
      if (nextIdx === null) return
      e.preventDefault()
      const target = options[nextIdx]
      if (!target) return
      handleSelect(target.value)
      gridItemRefs.current[nextIdx]?.focus()
    }

    return (
      <div
        className={gridClass}
        data-dhl-part="segmented"
        role="radiogroup"
        aria-label={label}
        data-name={name}
        style={{ '--seg-cols': String(resolvedCols) } as CSSProperties}
      >
        {options.map((opt, idx) => {
          const active = value === opt.value
          return (
            <button
              key={opt.value}
              ref={(el) => {
                gridItemRefs.current[idx] = el
              }}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active || (activeIndex < 0 && idx === 0) ? 0 : -1}
              className={`seg-item dhl-seg-item dhl-seg-grid-item${active ? ' is-on' : ''}`}
              onClick={() => handleSelect(opt.value)}
              onKeyDown={(e) => handleGridKeyDown(e, idx)}
            >
              <span className="seg-text inline-flex min-w-0 max-w-full items-center justify-center gap-[5px] overflow-hidden">
                {opt.swatch && (
                  <span
                    className="seg-swatch shrink-0"
                    style={{ background: opt.swatch }}
                    aria-hidden="true"
                  />
                )}
                {renderPreview ? (
                  <span className="inline-flex shrink-0 items-center" aria-hidden="true">
                    {renderPreview(opt, active)}
                  </span>
                ) : null}
                <span className="seg-label-text min-w-0 truncate">{opt.label}</span>
                {opt.badge && <span className="seg-badge shrink-0">{opt.badge}</span>}
              </span>
            </button>
          )
        })}
      </div>
    )
  }

  if (!wrap) {
    return (
      <RbRubberSegment
        options={options}
        value={value}
        onChange={onChange}
        name={name}
        label={label}
        size={size}
        renderPreview={renderPreview}
        className={className}
      />
    )
  }

  const rootClass = ['seg', 'dhl-seg', `dhl-seg-${size}`, 'has-thumb', 'seg-wrap', className ?? '']
    .filter(Boolean)
    .join(' ')

  return (
    <span ref={groupRef} data-dhl-part="segmented" className={`${rootClass} relative`} role="radiogroup" aria-label={label}>
      <GlassLens
        containerRef={groupRef}
        activeKey={value ?? null}
        activeSelector=".seg-item.is-on"
        radius="var(--r-inner, 6px)"
        disabled={reduced}
      />
      {options.map((opt) => {
        const active = value === opt.value
        return (
          <Fragment key={opt.value}>
            {opt.dividerBefore && <span className="seg-divider" aria-hidden="true" />}
            <label className={active ? 'seg-item is-on' : 'seg-item'}>
              <input
                className="sr-only"
                type="radio"
                name={name}
                value={opt.value}
                checked={active}
                onChange={() => handleSelect(opt.value)}
              />
              <span className="seg-text inline-flex items-center gap-[5px]">
                {opt.swatch && (
                  <span
                    className="seg-swatch"
                    style={{ background: opt.swatch }}
                    aria-hidden="true"
                  />
                )}
                {renderPreview ? renderPreview(opt, active) : null}
                <span className="seg-label-text">{opt.label}</span>
                {opt.badge && <span className="seg-badge">{opt.badge}</span>}
              </span>
            </label>
          </Fragment>
        )
      })}
    </span>
  )
}

export default SegmentedControl
