/**
 * 安静预览容器：列表 + 预览侧板（split 分栏 / overlay 覆盖）。
 * 负责开合动效（打开从右滑入 + 淡入，关闭淡出）、关闭过渡结束后卸载、关闭期间 inert，
 * 以及减弱动效（reducedMotion prop 与 prefers-reduced-motion）下只保留短透明度过渡。
 * 侧板内的 QuietPreviewSheet 经 useQuietPreviewState() 读取开合态写到 data-state。
 */
import './quiet-preview.css'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type TransitionEvent,
} from 'react'
import type { QuietPreviewLayoutProps } from './types'

export type QuietPaneState = 'open' | 'closed'

/** 单独使用 QuietPreviewSheet（不放在 Layout 里）时恒为 open。 */
const QuietPreviewStateContext = createContext<QuietPaneState>('open')

export function useQuietPreviewState(): QuietPaneState {
  return useContext(QuietPreviewStateContext)
}

/** 关闭过渡的兜底卸载时长（transitionend 丢失时） */
const UNMOUNT_FALLBACK_MS = 320

export function QuietPreviewLayout({
  mode,
  open,
  reducedMotion,
  list,
  preview,
  returnFocusRef,
  className,
  dataAttrs,
  host,
}: QuietPreviewLayoutProps) {
  const [present, setPresent] = useState(open)
  const [shown, setShown] = useState(open)
  const [listPulse, setListPulse] = useState<'a' | 'b' | null>(null)
  const layoutRef = useRef<HTMLDivElement | null>(null)
  const warnedCollapseRef = useRef(false)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const heldPreview = useRef<ReactNode>(preview)
  const firstRun = useRef(true)
  const resolvedHost = host ?? (dataAttrs?.['data-host'] === 'auto' ? 'auto' : 'fixed')

  // 关闭过渡期间宿主通常已把 preview 置空，沿用最后一次的内容淡出
  if (preview !== null && preview !== undefined && preview !== false) heldPreview.current = preview

  useLayoutEffect(() => {
    if (open) {
      setPresent(true)
    } else {
      setShown(false)
    }
  }, [open])

  // 关闭时把焦点还给列表：只在焦点原本在侧板里、或已落到 body 时归还，不抢用户已移走的焦点
  const wasOpen = useRef(open)
  const listWrapRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const closing = wasOpen.current && !open
    wasOpen.current = open
    if (!closing) return
    const ae = document.activeElement
    const pane = paneRef.current
    const lost = !ae || ae === document.body || ae === document.documentElement
    if (!lost && !(pane && ae && pane.contains(ae))) return
    const wrap = listWrapRef.current
    const target =
      returnFocusRef?.current ??
      wrap?.querySelector<HTMLElement>('[data-quiet-focus-root]') ??
      wrap?.querySelector<HTMLElement>('[tabindex]:not([tabindex="-1"])') ??
      null
    target?.focus({ preventScroll: true })
  }, [open, returnFocusRef])

  // 挂载后先以 closed 样式完成一次样式计算再切到 open，保证进入过渡生效；可被反复打断
  useLayoutEffect(() => {
    if (!open || !present || shown) return
    const node = paneRef.current
    if (node) void node.offsetWidth
    setShown(true)
  }, [open, present, shown])

  // 分栏列表宽度瞬切，用一次很轻的透明度回升掩饰重排
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false
      return
    }
    setListPulse((prev) => (prev === 'a' ? 'b' : 'a'))
  }, [open])

  useEffect(() => {
    if (!import.meta.env?.DEV || resolvedHost === 'auto' || warnedCollapseRef.current) return
    const raf = requestAnimationFrame(() => {
      const el = layoutRef.current
      if (!el || warnedCollapseRef.current) return
      if (el.offsetWidth > 0 && el.offsetHeight === 0) {
        warnedCollapseRef.current = true
        console.warn('[QuietPreviewLayout] 容器宽度非零但高度塌为 0，若处于不定高宿主（如 PopWindow）请传 host="auto" 或为宿主设置明确高度')
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [resolvedHost])

  useEffect(() => {
    if (open || !present) return
    const timer = window.setTimeout(() => setPresent(false), UNMOUNT_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [open, present])

  const onPaneTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'opacity') return
    if (!open) setPresent(false)
  }

  const paneState: QuietPaneState = open && shown ? 'open' : 'closed'
  const leaving = !open && present
  const content = preview ?? heldPreview.current

  return (
    <div
      {...dataAttrs}
      ref={layoutRef}
      className={['quiet-pv-layout', className].filter(Boolean).join(' ')}
      data-preview-mode={mode}
      data-open={open ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : undefined}
      data-host={resolvedHost}
    >
      <div ref={listWrapRef} className="quiet-pv-list" data-pulse={mode === 'split' ? listPulse ?? undefined : undefined}>
        {list}
      </div>
      {present ? (
        <div
          ref={paneRef}
          className="quiet-pv-pane"
          data-state={paneState}
          data-leaving={leaving ? 'true' : undefined}
          aria-hidden={paneState === 'closed' ? true : undefined}
          inert={paneState === 'closed' ? true : undefined}
          onTransitionEnd={onPaneTransitionEnd}
        >
          <QuietPreviewStateContext.Provider value={paneState}>{content}</QuietPreviewStateContext.Provider>
        </div>
      ) : null}
    </div>
  )
}
