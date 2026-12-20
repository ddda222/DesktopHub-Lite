import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref
} from 'react'
import Icon from '@/components/Icon'
import { GlassLayer, followGlass, type GlassOptics } from './glass-layer'

export interface GlassSearchProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  ariaLabel?: string
  clearAriaLabel?: string
  inputRef?: Ref<HTMLInputElement>
  className?: string
  onKeyDown?: (event: ReactKeyboardEvent<HTMLInputElement>) => void
}

const SEARCH_GLASS_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.65,
  refraction: 1.35,
  dispersion: 0.28,
  zoom: 1.03,
  rimShine: 0.55,
  tintColor: 'rgb(255,255,255)',
  borderColor: 'rgb(255,255,255)',
  borderAlpha: 0.45,
  outlineColor: 'rgb(15,23,42)',
  outlineAlpha: 0.08,
  shadow: 0.22,
  shadowSoftness: 0.85,
  shadowOffset: 0.55,
  cursorLight: true,
  dark: {
    tint: 0.26,
    tintColor: 'rgb(38,38,42)',
    borderColor: 'rgb(255,255,255)',
    borderAlpha: 0.28,
    outlineColor: 'rgb(0,0,0)',
    outlineAlpha: 0.16
  }
}

/**
 * 液态玻璃搜索框（对标 onemorethink Liquid Glass GlassSearch）：
 * - 未聚焦且无输入时保持纯 CSS 轻量玻璃（0% GPU）；
 * - 聚焦或输入内容时启用 WebGL2 折射，且右侧清空按钮通过 `data-glass-drop` 形成液滴分离/融合动效。
 */
export function GlassSearch({
  value,
  onChange,
  placeholder = '搜索',
  ariaLabel = '搜索',
  clearAriaLabel = '清空搜索',
  inputRef,
  className,
  onKeyDown
}: GlassSearchProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [focused, setFocused] = useState(false)
  const hasValue = value.length > 0
  const glassActive = focused || hasValue

  // 状态变化（聚焦、输入/清空液滴分离）时触发短窗口 followGlass，结束后完全静默
  useEffect(() => {
    if (!glassActive) return
    const host = hostRef.current
    if (!host) return
    let rafId = 0
    const start = performance.now()
    const tick = (now: number) => {
      host.dispatchEvent(new Event('glass-measure'))
      followGlass(host)
      if (now - start < 240) {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [glassActive, hasValue])

  const droplet = useMemo<'apart' | 'merged'>(
    () => (hasValue ? 'apart' : 'merged'),
    [hasValue]
  )

  return (
    <div
      ref={hostRef}
      data-glass-host={glassActive ? '' : undefined}
      className={`glass-search-box app-search-box lg-glass-input relative flex h-[28px] items-center gap-1.5 rounded-tile px-2 text-ink transition-colors${
        focused ? ' is-focused' : ''
      }${hasValue ? ' has-value' : ''}${className ? ` ${className}` : ''}`}
    >
      {glassActive && (
        <GlassLayer
          material="clear"
          live={false}
          swell={false}
          pull={false}
          blur={1.2}
          tint={0.22}
          droplet={droplet}
          optics={SEARCH_GLASS_OPTICS}
        />
      )}
      <span className="relative z-[1] inline-flex flex-none items-center text-ink-3" aria-hidden="true">
        <Icon name="search" size={13} />
      </span>
      <input
        ref={inputRef}
        className="relative z-[1] min-w-0 flex-1 border-0 bg-transparent text-xs text-ink outline-none placeholder:text-ink-3"
        value={value}
        type="text"
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        aria-label={ariaLabel}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {hasValue && (
        <button
          data-glass-drop=""
          className="app-search-clear relative z-[1] inline-flex h-5 w-5 flex-none items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-[var(--hover)] hover:text-ink"
          type="button"
          aria-label={clearAriaLabel}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange('')}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  )
}

export default GlassSearch
