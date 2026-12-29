/**
 * 按需截断 Tooltip（带组内热启动，Portal 至 body 防 HRGN 与视窗裁切）：
 * - 仅在文本真实溢出（scrollWidth > clientWidth 或 displayText !== text）时启用；
 * - 首次悬停等待 350ms 防随手划过闪烁，触发后同组/400ms 冷却窗内切换 0ms 瞬切；
 * - 优先停在截断文字正上方且左缘对齐，绝不挡住光标将要移向的下一行；
 * - 严禁挂载于顶栏导航图标（顶栏继续沿用既有规范）。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties
} from 'react'
import { createPortal } from 'react-dom'

export interface TooltipWarmupOptions {
  openDelayMs?: number
  cooldownMs?: number
}

export interface TooltipWarmupController {
  /** 计算当前进入某个提示项应等待的延迟毫秒数（热态返回 0） */
  getDelayMs: (group: string, nowMs?: number) => number
  /** 标记某组提示已成功展现，进入热启动态 */
  markOpened: (group: string, nowMs?: number) => void
  /** 标记某组提示已关闭，开启冷却计时 */
  markClosed: (group: string, nowMs?: number) => void
  /** 重置内部状态（主要用于测试） */
  reset: () => void
}

/** 组内热启动延时状态机（纯函数工厂，可直接用于 Node 单测）。 */
export function createTooltipWarmupController(
  options: TooltipWarmupOptions = {}
): TooltipWarmupController {
  const openDelayMs = options.openDelayMs ?? 350
  const cooldownMs = options.cooldownMs ?? 400
  const stateByGroup = new Map<string, { openCount: number; lastClosedAt: number }>()

  const getGroup = (group: string) => {
    let s = stateByGroup.get(group)
    if (!s) {
      s = { openCount: 0, lastClosedAt: -Infinity }
      stateByGroup.set(group, s)
    }
    return s
  }

  return {
    getDelayMs(group, nowMs = Date.now()) {
      const s = getGroup(group)
      if (s.openCount > 0 || nowMs - s.lastClosedAt <= cooldownMs) {
        return 0
      }
      return openDelayMs
    },
    markOpened(group) {
      const s = getGroup(group)
      s.openCount += 1
    },
    markClosed(group, nowMs = Date.now()) {
      const s = getGroup(group)
      s.openCount = Math.max(0, s.openCount - 1)
      if (s.openCount === 0) {
        s.lastClosedAt = nowMs
      }
    },
    reset() {
      stateByGroup.clear()
    }
  }
}

const sharedWarmup = createTooltipWarmupController({ openDelayMs: 350, cooldownMs: 400 })

function resolveTooltipBounds(anchorEl: HTMLElement): {
  minLeft: number
  maxRight: number
  topBound: number
  bottomBound: number
} {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const shell = anchorEl.closest<HTMLElement>(
    '.island.expanded, .sticky-win-root, .translation-window, .ql-window-root, .imgprev-root'
  )
  if (shell && shell.clientHeight >= 100) {
    const r = shell.getBoundingClientRect()
    return {
      minLeft: r.left + 8,
      maxRight: r.right - 8,
      topBound: r.top + 8,
      bottomBound: r.bottom - 8
    }
  }
  return {
    minLeft: 10,
    maxRight: vw - 10,
    topBound: 10,
    bottomBound: vh - 10
  }
}

export interface OverflowTooltipProps {
  /** 完整原文（仅在截断时弹出展示） */
  text: string
  /** 可选：经过智能中间省略后的展示文案（若不同于 text 视为已截断） */
  displayText?: string
  /** 热启动分组标识（同组 0ms 瞬切，默认 "default"） */
  group?: string
  /** 渲染标签（默认 span） */
  as?: 'span' | 'strong' | 'small' | 'p' | 'div'
  className?: string
  /** 当外层需要禁用省略时可传 false */
  enabled?: boolean
}

export function OverflowTooltip({
  text,
  displayText,
  group = 'default',
  as = 'span',
  className = '',
  enabled = true
}: OverflowTooltipProps) {
  const triggerRef = useRef<HTMLElement | null>(null)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openedRef = useRef(false)
  const [visible, setVisible] = useState(false)
  const [placement, setPlacement] = useState<'top' | 'bottom'>('top')
  const [posStyle, setPosStyle] = useState<CSSProperties>({})

  const shown = displayText !== undefined ? displayText : text
  const externallyTruncated = displayText !== undefined && displayText !== text

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const closeNow = useCallback(() => {
    clearTimer()
    if (openedRef.current) {
      openedRef.current = false
      sharedWarmup.markClosed(group)
    }
    setVisible(false)
  }, [clearTimer, group])

  const isActuallyTruncated = useCallback((): boolean => {
    if (!enabled || !text) return false
    if (externallyTruncated) return true
    const el = triggerRef.current
    if (!el) return false
    return el.scrollWidth > el.clientWidth + 1
  }, [enabled, text, externallyTruncated])

  const scheduleOpen = useCallback(() => {
    if (!isActuallyTruncated()) return
    clearTimer()
    const delay = sharedWarmup.getDelayMs(group)
    const doOpen = () => {
      timerRef.current = null
      if (!isActuallyTruncated()) return
      if (!openedRef.current) {
        openedRef.current = true
        sharedWarmup.markOpened(group)
      }
      setVisible(true)
    }
    if (delay <= 0) doOpen()
    else timerRef.current = setTimeout(doOpen, delay)
  }, [clearTimer, group, isActuallyTruncated])

  useLayoutEffect(() => {
    if (!visible) return
    const anchor = triggerRef.current
    const tip = tipRef.current
    if (!anchor || !tip) return

    const aRect = anchor.getBoundingClientRect()
    const bounds = resolveTooltipBounds(anchor)
    const maxW = Math.max(120, Math.min(320, bounds.maxRight - bounds.minLeft))
    const tipW = Math.min(maxW, Math.max(48, tip.offsetWidth || 160))
    const tipH = tip.offsetHeight || 26
    const gap = 6

    const spaceAbove = aRect.top - bounds.topBound - gap
    const showBottom = spaceAbove < Math.min(tipH, 30)
    const left = Math.max(bounds.minLeft, Math.min(aRect.left, bounds.maxRight - tipW))

    setPlacement(showBottom ? 'bottom' : 'top')
    if (showBottom) {
      setPosStyle({
        left: `${Math.round(left)}px`,
        top: `${Math.round(aRect.bottom + gap)}px`,
        bottom: 'auto',
        maxWidth: `${Math.round(maxW)}px`
      })
    } else {
      setPosStyle({
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(window.innerHeight - aRect.top + gap)}px`,
        top: 'auto',
        maxWidth: `${Math.round(maxW)}px`
      })
    }
  }, [visible, text])

  useEffect(() => {
    if (!visible) return undefined
    const onScroll = () => closeNow()
    const onBlur = () => closeNow()
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onBlur)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onBlur)
    }
  }, [visible, closeNow])

  useEffect(() => () => closeNow(), [closeNow])

  const Tag = as as 'span'

  return (
    <>
      <Tag
        ref={(node) => {
          triggerRef.current = node
        }}
        className={className}
        onMouseEnter={scheduleOpen}
        onMouseLeave={closeNow}
        onFocus={scheduleOpen}
        onBlur={closeNow}
        onPointerDown={closeNow}
      >
        {shown}
      </Tag>
      {visible && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={tipRef}
              role="tooltip"
              data-island-floating-menu="true"
              data-placement={placement}
              data-visible="true"
              className="dhl-overflow-tip"
              style={posStyle}
            >
              {text}
            </div>,
            document.body
          )
        : null}
    </>
  )
}

export default OverflowTooltip
