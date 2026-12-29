import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref
} from 'react'
import Icon from '@/components/Icon'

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

/**
 * 纯 CSS 轻量搜索框：内置清空按钮与 Escape 清空交互，零 WebGL2 依赖。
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

  return (
    <div
      ref={hostRef}
      data-dhl-part="input"
      data-focused={focused ? 'true' : 'false'}
      className={`glass-search-box app-search-box lg-glass-input relative flex h-[28px] min-h-[28px] shrink-0 items-center gap-1.5 rounded-tile px-2 text-ink transition-colors${
        focused ? ' is-focused' : ''
      }${hasValue ? ' has-value' : ''}${className ? ` ${className}` : ''}`}
    >
      <span
        className={`relative z-[1] inline-flex flex-none items-center transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] ${
          focused ? 'text-ink' : 'text-ink-2'
        }`}
        aria-hidden="true"
      >
        <Icon name="search" size={13} />
      </span>
      <input
        ref={inputRef}
        className="dhl-bare-input relative z-[1] min-w-0 flex-1 border-0 bg-transparent text-body text-ink outline-none placeholder:text-ink-3"
        value={value}
        type="text"
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        aria-label={ariaLabel}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && hasValue) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopImmediatePropagation()
            onChange('')
            return
          }
          onKeyDown?.(e)
        }}
      />
      <button
        className={`app-search-clear relative z-[1] inline-flex h-5 w-5 flex-none items-center justify-center rounded-full text-ink-3 transition-[opacity,transform,background-color,color] duration-[140ms] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:scale-[0.97] before:content-[''] before:absolute before:-inset-1 ${
          hasValue ? 'opacity-100 scale-100' : 'opacity-0 scale-75 pointer-events-none'
        }`}
        type="button"
        tabIndex={hasValue ? 0 : -1}
        aria-hidden={!hasValue}
        aria-label={clearAriaLabel}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onChange('')}
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  )
}

export default GlassSearch
