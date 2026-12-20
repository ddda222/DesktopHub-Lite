import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode
} from 'react'
import { GlassLens } from '@/components/liquid-glass'
import { Flip, animateFlipFromState, gsap } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { useActiveMotionPreset, useHubStore } from '@/store'
import './components.css'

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
  /** 选项较多时允许换行（缩窄后仍保持滑块与选中态完整）。 */
  wrap?: boolean
  renderPreview?: (option: SegmentedOption<T>, active: boolean) => ReactNode
  className?: string
}

/**
 * 基于 GSAP Flip 的分段单选滑块：
 * 选中项切换或换行时由 Flip 自动捕获前后几何状态，平滑滑移至新位置。
 * 支持 value 为 null / undefined，便于跨行互斥时非激活行完全无高亮态。
 */
export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  name,
  label,
  wrap = false,
  renderPreview,
  className
}: SegmentedControlProps<T>) {
  const uid = useId().replace(/:/g, '-')
  const flipId = `seg-thumb-${uid}`
  const reduced = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const groupRef = useRef<HTMLSpanElement | null>(null)
  const flipStateRef = useRef<Flip.FlipState | null>(null)
  const thumbTweenRef = useRef<gsap.core.Timeline | null>(null)
  const prevValueRef = useRef(value)

  const thumbTransition = reduced ? INSTANT_TRANSITION : motionPreset.pill

  useLayoutEffect(() => {
    const root = groupRef.current
    if (prevValueRef.current !== value && root && !reduced && flipStateRef.current) {
      const nextThumb = root.querySelector<HTMLElement>('.seg-thumb')
      if (nextThumb) {
        thumbTweenRef.current?.progress(1).kill()
        thumbTweenRef.current = animateFlipFromState(
          flipStateRef.current,
          nextThumb,
          thumbTransition,
          { absolute: true }
        )
      }
      flipStateRef.current = null
    }
    prevValueRef.current = value
  }, [value, reduced, thumbTransition])

  useEffect(() => {
    return () => {
      thumbTweenRef.current?.kill()
      thumbTweenRef.current = null
    }
  }, [])

  function handleSelect(nextValue: T): void {
    if (nextValue === value) return
    const root = groupRef.current
    if (root && !reduced) {
      if (thumbTweenRef.current) {
        thumbTweenRef.current.progress(1).kill()
        thumbTweenRef.current = null
      }
      const prevThumb = root.querySelector<HTMLElement>('.seg-thumb')
      if (prevThumb) {
        flipStateRef.current = Flip.getState(prevThumb)
      }
    }
    onChange(nextValue)
  }

  const rootClass = ['seg', 'has-thumb', wrap ? 'seg-wrap' : '', className ?? '']
    .filter(Boolean)
    .join(' ')

  return (
    <span ref={groupRef} className={`${rootClass} relative`} role="radiogroup" aria-label={label}>
      <GlassLens
        containerRef={groupRef}
        activeKey={value ?? null}
        activeSelector=".seg-item.is-on"
        radius="var(--r-chip, 8px)"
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
              {active && <span data-flip-id={flipId} className="seg-thumb" aria-hidden="true" />}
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
