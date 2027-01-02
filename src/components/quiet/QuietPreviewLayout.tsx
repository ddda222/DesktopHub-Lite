/**
 * 安静预览容器：列表 + 贴边预览抽屉（split 分栏 / overlay 覆盖）。
 * 负责开合动效（打开从右轻滑 + 淡入，关闭右滑淡出）、退出过渡结束后再 inert + unmount，
 * 以及减弱动效（reducedMotion prop 与 prefers-reduced-motion）下只保留短透明度过渡。
 * 侧板内的 QuietPreviewSheet 经 useQuietPreviewState() 读取开合态写到 data-state。
 */
import './quiet-preview.css'
import {
  createContext,
  useCallback,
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

/** 关闭过渡的兜底卸载时长（140ms 退场 + 余量，transitionend 丢失时触发） */
const UNMOUNT_FALLBACK_MS = 220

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
  splitBehavior = 'shrink',
}: QuietPreviewLayoutProps) {
  const [present, setPresent] = useState(open)
  const layoutRef = useRef<HTMLDivElement | null>(null)
  const warnedCollapseRef = useRef(false)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const heldPreview = useRef<ReactNode>(preview)
  const openRef = useRef(open)
  openRef.current = open
  const resolvedHost = host ?? (dataAttrs?.['data-host'] === 'auto' ? 'auto' : 'fixed')

  // 关闭过渡期间宿主通常已把 preview 置空，沿用最后一次的内容淡出
  if (preview !== null && preview !== undefined && preview !== false) heldPreview.current = preview

  // 打开时同步恢复挂载，由 CSS @starting-style 在单次提交内触发进入过渡，避免强排 offsetWidth
  if (open && !present) {
    setPresent(true)
  }

  // 若退出收尾刚置了 inert 后又迅速重开，确保恢复交互
  useLayoutEffect(() => {
    if (open && paneRef.current?.inert) {
      paneRef.current.inert = false
    }
  }, [open, present])

  // 开合焦点管理：打开且底层列表设为 inert 时将焦点迁入侧板避免 Esc 失联；关闭时按需归还列表
  const wasOpen = useRef(open)
  const listWrapRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const opening = !wasOpen.current && open
    const closing = wasOpen.current && !open
    wasOpen.current = open
    const ae = document.activeElement
    const pane = paneRef.current
    const wrap = listWrapRef.current
    if (opening) {
      if (!pane || !wrap) return
      const inertEl = wrap.querySelector<HTMLElement>('[inert]')
      if (!inertEl) return
      const lost = !ae || ae === document.body || ae === document.documentElement
      const trappedInInert = Boolean(ae && inertEl.contains(ae))
      if (lost || trappedInInert) {
        pane.focus({ preventScroll: true })
      }
      return
    }
    if (!closing) return
    const lost = !ae || ae === document.body || ae === document.documentElement
    if (!lost && !(pane && ae && pane.contains(ae))) return
    const target =
      returnFocusRef?.current ??
      wrap?.querySelector<HTMLElement>('[data-quiet-focus-root]') ??
      wrap?.querySelector<HTMLElement>('[tabindex]:not([tabindex="-1"])') ??
      null
    target?.focus({ preventScroll: true })
  }, [open, returnFocusRef])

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

  const finishExit = useCallback(() => {
    if (openRef.current) return
    // 直接卸载侧板节点，避免卸载前夕额外写 pane.inert 触发全子树无效样式重算
    setPresent(false)
  }, [])

  useEffect(() => {
    if (open || !present) return
    const timer = window.setTimeout(finishExit, UNMOUNT_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [open, present, finishExit])

  const onPaneTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'opacity') return
    if (!open) finishExit()
  }

  const paneState: QuietPaneState = open ? 'open' : 'closed'
  const leaving = !open && present
  const content = preview ?? heldPreview.current

  return (
    <div
      {...dataAttrs}
      ref={layoutRef}
      className={['quiet-pv-layout', className].filter(Boolean).join(' ')}
      data-preview-mode={mode}
      data-open={open ? 'true' : 'false'}
      data-split-behavior={mode === 'split' ? splitBehavior : undefined}
      data-reduced-motion={reducedMotion ? 'true' : undefined}
      data-host={resolvedHost}
    >
      <div ref={listWrapRef} className="quiet-pv-list">
        {list}
      </div>
      {present ? (
        <div
          ref={paneRef}
          tabIndex={-1}
          className="quiet-pv-pane"
          data-state={paneState}
          data-leaving={leaving ? 'true' : undefined}
          aria-hidden={paneState === 'closed' ? true : undefined}
          onContextMenu={(event) => event.stopPropagation()}
          onTransitionEnd={onPaneTransitionEnd}
        >
          <QuietPreviewStateContext.Provider value={paneState}>{content}</QuietPreviewStateContext.Provider>
        </div>
      ) : null}
    </div>
  )
}
