import { Fragment, useRef, type ReactNode } from 'react'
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

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[]
  value?: T | null
  onChange: (value: T) => void
  name: string
  label: string
  /** 尺寸档位：sm（外 24px / 内 20px）或 md（外 28px / 内 24px，默认） */
  size?: 'sm' | 'md'
  /** 选项较多时允许换行（缩窄后仍保持滑块与选中态完整）。 */
  wrap?: boolean
  renderPreview?: (option: SegmentedOption<T>, active: boolean) => ReactNode
  className?: string
}

/**
 * 分段单选滑块：
 * - 单行模式（!wrap）统一升级为可点击可拖拽的橡皮筋分段器 RbRubberSegment；
 * - 多行折行模式（wrap）保留纯 CSS GlassLens，避免折行裁切；
 * - 绝不替代展开页无框细底线 SlidingTabs。
 */
export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  name,
  label,
  size = 'md',
  wrap = false,
  renderPreview,
  className
}: SegmentedControlProps<T>) {
  const reduced = useReducedMotion()
  const groupRef = useRef<HTMLSpanElement | null>(null)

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

  function handleSelect(nextValue: T): void {
    if (nextValue === value) return
    onChange(nextValue)
  }

  const rootClass = ['seg', 'dhl-seg', `dhl-seg-${size}`, 'has-thumb', 'seg-wrap', className ?? '']
    .filter(Boolean)
    .join(' ')

  return (
    <span ref={groupRef} className={`${rootClass} relative`} role="radiogroup" aria-label={label}>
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
