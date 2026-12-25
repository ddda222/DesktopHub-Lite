import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  clampUnit,
  getEdgeProgressThemeStyle,
  type EdgeProgressState,
  type EdgeProgressThemeId,
  type EdgeProgressTone
} from '../edgeProgress'
import type { EdgeProgressCountdownSpec } from '../composables/useCapsuleEdgeProgress'
import '../styles/island-subcomponents.css'

export interface CapsuleEdgeProgressProps {
  state: EdgeProgressState
  theme?: EdgeProgressThemeId
  reduced?: boolean
  visible?: boolean
  /** 贴顶形态保留的轮廓路径参数（兼容调用方契约） */
  customPath?: string
  /** 贴顶形态闭合轮廓路径（与 LiquidSkin 同源 fillPath，用于严格 clip-path 裁剪） */
  clipPath?: string
  /** 纯 CSS 合成层倒计时规格（由 useCapsuleEdgeProgress 一次性下发） */
  countdown?: EdgeProgressCountdownSpec | null
  /** 宿主外框逻辑宽度（px） */
  width?: number
  /** 宿主外框逻辑高度（px） */
  height?: number
  /** 悬浮形态外框圆角半径（px） */
  cornerRadius?: number
}

/**
 * CapsuleEdgeProgress — 收起态胶囊底缘发丝进度条（纯 GPU 合成层 `transform: scaleX` 驱动）：
 * - 零 JS rAF 循环、零 `stroke-dashoffset` 过渡互搏、零 `ResizeObserver` 测量抖动；
 * - 根容器强制 `overflow-hidden`，贴顶刘海形态严格施加同源 `clip-path: path(fillPath)` 杜绝任何底沿残影；
 * - 无活跃任务时彻底不渲染 DOM（零闲置开销）。
 */
export default function CapsuleEdgeProgress({
  state,
  theme = 'light',
  reduced = false,
  visible = true,
  clipPath = '',
  countdown = null,
  width = 0,
  height = 0,
  cornerRadius = -1
}: CapsuleEdgeProgressProps) {
  void width
  void height
  void cornerRadius

  const themeStyle = useMemo(() => getEdgeProgressThemeStyle(theme), [theme])

  const [systemReduced, setSystemReduced] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  )

  const effectiveReduced = reduced || systemReduced
  const effectiveActive = visible && state.active

  const [shouldRender, setShouldRender] = useState<boolean>(effectiveActive)
  const [isClosing, setIsClosing] = useState<boolean>(false)
  const [snapshotState, setSnapshotState] = useState<EdgeProgressState>(() => ({ ...state }))

  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const shouldRenderRef = useRef(shouldRender)
  const snapshotRef = useRef(snapshotState)
  const lastCountdownRef = useRef<EdgeProgressCountdownSpec | null>(countdown)

  shouldRenderRef.current = shouldRender
  snapshotRef.current = snapshotState
  if (countdown) lastCountdownRef.current = countdown

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = undefined
    }
  }, [])

  // 监听活跃态变化与淡出卸载
  useEffect(() => {
    clearCloseTimer()
    if (effectiveActive) {
      setIsClosing(false)
      setShouldRender(true)
      setSnapshotState({ ...state })
      return
    }
    if (!visible || effectiveReduced || !shouldRenderRef.current) {
      setIsClosing(false)
      setShouldRender(false)
      return
    }
    setIsClosing(true)
    const snap = snapshotRef.current
    const fadeMs = snap.indeterminate ? 210 : snap.progress > 0.01 ? 160 : 80
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = undefined
      setIsClosing(false)
      setShouldRender(false)
    }, fadeMs)
  }, [effectiveActive, visible, effectiveReduced, clearCloseTimer, state.tone, state.indeterminate, state.progress])

  // 系统 prefers-reduced-motion 监听
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    setSystemReduced(media.matches)
    const onChange = (event: MediaQueryListEvent) => setSystemReduced(event.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer])

  const activeTone: EdgeProgressTone = effectiveActive ? state.tone : snapshotState.tone
  const activeIndeterminate = effectiveActive ? state.indeterminate : snapshotState.indeterminate
  const activeProgress = effectiveActive ? clampUnit(state.progress) : clampUnit(snapshotState.progress)
  const activeCountdown = effectiveActive ? countdown : lastCountdownRef.current

  if (!shouldRender) return null

  const isCountdownMode = Boolean(activeCountdown && !activeIndeterminate)
  const trimmedClipPath = clipPath.trim()

  const rootStyle: CSSProperties = {
    '--edge-indeterminate-dur': `${themeStyle.indeterminateDurationMs}ms`,
    ...(trimmedClipPath
      ? {
          clipPath: `path("${trimmedClipPath}")`,
          WebkitClipPath: `path("${trimmedClipPath}")`
        }
      : {})
  } as CSSProperties

  const arcStyle: CSSProperties | undefined = isCountdownMode && activeCountdown
    ? effectiveReduced
      ? { transform: `scaleX(${clampUnit(activeCountdown.initialRatio).toFixed(4)})` }
      : ({
          '--edge-countdown-dur': `${Math.max(120, Math.round(activeCountdown.durationMs))}ms`,
          '--edge-start-scale': `${clampUnit(activeCountdown.initialRatio).toFixed(4)}`
        } as CSSProperties)
    : activeIndeterminate
      ? effectiveReduced
        ? { transform: 'translate3d(120%, 0, 0) scaleX(0.32)' }
        : undefined
      : {
          transform: `scaleX(${activeProgress.toFixed(4)})`
        }

  const rootClasses = [
    'capsule-edge-progress pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-hidden rounded-[inherit]',
    `theme-${theme}`,
    `tone-${activeTone}`,
    isCountdownMode ? 'is-countdown' : '',
    isCountdownMode && activeCountdown?.paused ? 'is-paused' : '',
    activeIndeterminate && !effectiveReduced ? 'is-indeterminate' : '',
    effectiveReduced ? 'is-reduced' : '',
    isClosing ? 'is-closing' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const animKey = isCountdownMode && activeCountdown
    ? activeCountdown.key
    : activeIndeterminate
      ? `indet:${activeTone}`
      : `det:${activeTone}`

  return (
    <div className={rootClasses} style={rootStyle} aria-hidden="true">
      <div className="edge-track-bar">
        <span key={animKey} className="edge-arc" style={arcStyle} />
      </div>
    </div>
  )
}
