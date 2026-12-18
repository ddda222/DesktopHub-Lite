/**
 * 灵动岛正下方滑出的同主题细长通知气泡。
 *
 * 生命周期：
 * - 挂载后先监听 `notification-toast`，再调用 `take_pending_toast()` 兜底防竞态；
 * - 收到通知 → 渲染内容 → 测真实逻辑宽高 → `set_notice_size` → `show_notice_bubble`；
 * - 4 秒后平滑淡出并 `hide_notice_bubble`；鼠标悬停暂停，移出 1.5 秒后收起；
 * - 连续新通知直接平滑更新内容并重置计时；点击整卡 → 唤起应用并双端清除；点击 × → 单条清除。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { LiquidSurface } from '@/components/liquid-glass'
import {
  hideNoticeBubble,
  setNoticeSize,
  showNoticeBubble,
  takePendingToast
} from '@/lib/desktop/desktop'
import type { NotificationItem } from '@/lib/desktop/desktop'
import {
  NOTICE_AUTO_HIDE_MS,
  NOTICE_HOVER_HIDE_MS,
  NOTICE_LEAVE_MS,
  clampNoticeSize,
  resolveNoticeView
} from './trayFormat'
import {
  dismissNotifyItem,
  ensureSystemBayReady,
  openNotifyItem,
  useSystemBayStore
} from './systemBayStore'
import './systemBay.css'

export function NoticeBubble() {
  const toastSeq = useSystemBayStore((s) => s.toastSeq)
  const lastToast = useSystemBayStore((s) => s.lastToast)
  const showSystemBay = useSystemBayStore((s) => s.showSystemBay)

  const [current, setCurrent] = useState<NotificationItem | null>(null)
  const [leaving, setLeaving] = useState(false)

  const rootElRef = useRef<HTMLDivElement | null>(null)
  const currentRef = useRef<NotificationItem | null>(null)
  const leavingRef = useRef(false)
  const hoveredRef = useRef(false)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeIdRef = useRef<number | null>(null)
  const lastAcceptedRef = useRef({ id: -1, at: 0 })
  /** 单调呈现序号：任何关闭/新呈现都会自增，await 期间序号过期即放弃，防止把已关闭的空白窗重新弹出。 */
  const presentSeqRef = useRef(0)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const resizeRafRef = useRef(0)

  currentRef.current = current
  leavingRef.current = leaving

  const view = useMemo(() => (current ? resolveNoticeView(current) : null), [current])

  const clearTimers = useCallback(() => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
    if (leaveTimerRef.current !== null) {
      clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
  }, [])

  const beginLeave = useCallback(() => {
    if (!currentRef.current || leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    presentSeqRef.current += 1
    if (leaveTimerRef.current !== null) clearTimeout(leaveTimerRef.current)
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null
      void hideNoticeBubble().catch(() => {})
      currentRef.current = null
      leavingRef.current = false
      activeIdRef.current = null
      setCurrent(null)
      setLeaving(false)
    }, NOTICE_LEAVE_MS)
  }, [])

  const scheduleHide = useCallback(
    (delay: number) => {
      if (hideTimerRef.current !== null) clearTimeout(hideTimerRef.current)
      hideTimerRef.current = setTimeout(() => {
        hideTimerRef.current = null
        beginLeave()
      }, delay)
    },
    [beginLeave]
  )

  const hideNow = useCallback(() => {
    presentSeqRef.current += 1
    clearTimers()
    void hideNoticeBubble().catch(() => {})
    currentRef.current = null
    leavingRef.current = false
    activeIdRef.current = null
    setCurrent(null)
    setLeaving(false)
  }, [clearTimers])

  const reportSize = useCallback(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
    const el = rootElRef.current
    if (!el) return
    // 使用布局尺寸（不受首帧入场 scale(0.985) 变换影响），避免首帧量宽少约 5px
    const hasOffset = el.offsetWidth > 0 && el.offsetHeight > 0
    const rect = hasOffset ? null : el.getBoundingClientRect()
    const width = hasOffset ? el.offsetWidth : (rect?.width ?? 0)
    const height = hasOffset ? el.offsetHeight : (rect?.height ?? 0)
    const size = clampNoticeSize(width, height)
    await setNoticeSize(size.width, size.height).catch(() => {})
  }, [])

  const present = useCallback(
    async (item: NotificationItem) => {
      if (!item) return
      if (useSystemBayStore.getState().showSystemBay === false) return
      const now = Date.now()
      // 事件与 take_pending_toast 可能命中同一条通知：短时间内按 id 去重，但刷新计时。
      if (
        item.id === lastAcceptedRef.current.id &&
        now - lastAcceptedRef.current.at < 600 &&
        item.id === activeIdRef.current
      ) {
        lastAcceptedRef.current.at = now
        if (!hoveredRef.current) scheduleHide(NOTICE_AUTO_HIDE_MS)
        return
      }
      lastAcceptedRef.current = { id: item.id, at: now }
      if (leaveTimerRef.current !== null) {
        clearTimeout(leaveTimerRef.current)
        leaveTimerRef.current = null
      }
      leavingRef.current = false
      currentRef.current = item
      activeIdRef.current = item.id
      setLeaving(false)
      setCurrent(item)
      const seq = ++presentSeqRef.current
      await reportSize()
      if (seq !== presentSeqRef.current) return
      await showNoticeBubble().catch(() => {})
      if (seq !== presentSeqRef.current) return
      clearTimers()
      if (!hoveredRef.current) scheduleHide(NOTICE_AUTO_HIDE_MS)
    },
    [clearTimers, reportSize, scheduleHide]
  )

  useEffect(() => {
    if (toastSeq === 0 || !lastToast) return
    void present(lastToast)
  }, [toastSeq, lastToast, present])

  // 关闭系统舱总开关时立刻收起正在显示的气泡，并不再呈现后续通知。
  useEffect(() => {
    if (showSystemBay === false && currentRef.current) {
      hideNow()
    }
  }, [showSystemBay, hideNow])

  // 内容偶发重排（字体回退、长标题换行）时重新量高上报，避免气泡窗口裁切。
  useEffect(() => {
    resizeObserverRef.current?.disconnect()
    resizeObserverRef.current = null
    const el = rootElRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (resizeRafRef.current) return
      resizeRafRef.current = requestAnimationFrame(() => {
        resizeRafRef.current = 0
        if (currentRef.current && !leavingRef.current) void reportSize()
      })
    })
    observer.observe(el)
    resizeObserverRef.current = observer
    return () => {
      observer.disconnect()
      if (resizeObserverRef.current === observer) {
        resizeObserverRef.current = null
      }
    }
  }, [current, reportSize])

  useEffect(() => {
    let active = true
    void (async () => {
      // 严格先等所有事件监听注册完成，再兜底取待弹通知，避免两者之间到达的通知漏弹。
      await ensureSystemBayReady()
      if (!active) return
      const pending = await takePendingToast().catch(() => null)
      if (active && pending) void present(pending)
    })()

    return () => {
      active = false
      presentSeqRef.current += 1
      clearTimers()
      resizeObserverRef.current?.disconnect()
      resizeObserverRef.current = null
      if (resizeRafRef.current && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(resizeRafRef.current)
      }
      resizeRafRef.current = 0
    }
  }, [clearTimers, present])

  const onCardClick = useCallback(() => {
    const id = currentRef.current?.id
    if (id === undefined) return
    hideNow()
    void openNotifyItem(id)
  }, [hideNow])

  const onCloseClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      const id = currentRef.current?.id
      hideNow()
      if (id !== undefined) void dismissNotifyItem(id)
    },
    [hideNow]
  )

  const onEnter = useCallback(() => {
    hoveredRef.current = true
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const onLeave = useCallback(() => {
    hoveredRef.current = false
    if (currentRef.current && !leavingRef.current) scheduleHide(NOTICE_HOVER_HIDE_MS)
  }, [scheduleHide])

  if (!view || !current) return null

  return (
    <div
      ref={rootElRef}
      className={`sb-notice-root inline-block w-[360px] pt-0.5 px-1.5 pb-2.5 box-border${leaving ? ' is-leaving' : ''}`}
      role="status"
      aria-live="polite"
    >
      <LiquidSurface
        variant="card"
        className="sb-notice-card relative flex items-start gap-[9px] py-2.5 pr-2.5 pl-3 rounded-[16px] text-ink cursor-pointer overflow-hidden transition-[background,border-color] duration-[160ms] ease-out hover:border-line-strong"
        onClick={onCardClick}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
      >
        <span
          className="sb-notice-accent shrink-0 w-[3px] self-stretch rounded-[2px] bg-[var(--sb-notice-accent,var(--accent-ink))]"
          aria-hidden="true"
        />
        <div className="sb-notice-body flex-1 min-w-0">
          <div className="sb-notice-meta flex items-baseline gap-1.5 min-w-0">
            <span className="sb-notice-app shrink-0 max-w-[40%] truncate text-[10.5px] font-semibold tracking-[0.04em] text-ink-2">
              {view.appName}
            </span>
            <span className="sb-notice-title flex-1 min-w-0 truncate text-[12.5px] font-semibold text-ink">
              {view.title}
            </span>
          </div>
          {view.body ? (
            <div className="sb-notice-text mt-0.5 text-[11.5px] leading-[1.45] text-ink-2 line-clamp-2 break-words">
              {view.body}
            </div>
          ) : null}
        </div>
        <button
          className="sb-notice-close lg-glass-chip shrink-0 w-5 h-5 -mt-0.5 -mr-0.5 inline-flex items-center justify-center border-0 rounded-chip text-ink-2 text-[15px] leading-none cursor-pointer transition-[background,color] duration-150 ease-out hover:bg-[var(--hover)] hover:text-ink"
          type="button"
          aria-label="关闭通知"
          onClick={onCloseClick}
        >
          ×
        </button>
      </LiquidSurface>
    </div>
  )
}

export default NoticeBubble
