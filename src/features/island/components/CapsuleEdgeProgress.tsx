import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  clampUnit,
  getEdgeProgressThemeStyle,
  type EdgeProgressState,
  type EdgeProgressThemeId,
  type EdgeProgressTone
} from '../edgeProgress'
import '../styles/island-subcomponents.css'

export interface CapsuleEdgeProgressProps {
  state: EdgeProgressState
  theme?: EdgeProgressThemeId
  reduced?: boolean
  visible?: boolean
  /** 贴顶形态（notch / split）整岛单路径外轮廓，与 LiquidSkin 共享 buildNotchPath().strokePath */
  customPath?: string
  /** 宿主外框逻辑宽度（px） */
  width?: number
  /** 宿主外框逻辑高度（px） */
  height?: number
  /** 悬浮形态外框圆角半径（px） */
  cornerRadius?: number
}

interface HostBox {
  w: number
  h: number
  rx: number
  ry: number
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100
}

function parseRadiusCorner(raw: string, w: number, h: number): { rx: number; ry: number } | null {
  const clean = raw.trim()
  if (!clean) return null
  const parts = clean.split(/\s+/)
  const parseToken = (token: string, span: number): number | null => {
    if (!token) return null
    if (token.endsWith('%')) {
      const pct = Number.parseFloat(token)
      return Number.isFinite(pct) && pct >= 0 ? (pct / 100) * span : null
    }
    const px = Number.parseFloat(token)
    return Number.isFinite(px) && px >= 0 ? px : null
  }
  const rx = parseToken(parts[0] ?? '', w)
  const ry = parseToken(parts[1] ?? parts[0] ?? '', h)
  if (rx === null || ry === null) return null
  return { rx, ry }
}

/**
 * CapsuleEdgeProgress — 收起态胶囊沿边发丝进度环（SVG `<rect>` / `<path>` 叠加层）。
 * - 无活跃任务时彻底不渲染 `<svg>`（零 DOM / 零动画开销），请求结束平滑收尾后立即卸载；
 * - 完整支持 `prefers-reduced-motion: reduce` 静态降级；单浅色主题默认 `theme = 'light'`。
 */
export default function CapsuleEdgeProgress({
  state,
  theme = 'light',
  reduced = false,
  visible = true,
  customPath = '',
  width = 0,
  height = 0,
  cornerRadius = -1
}: CapsuleEdgeProgressProps) {
  const rawUid = useId()
  const gradientId = useMemo(
    () => `capsule-edge-grad-${rawUid.replace(/[^a-z0-9-]/gi, '')}`,
    [rawUid]
  )

  const themeStyle = useMemo(() => getEdgeProgressThemeStyle(theme), [theme])

  const [svgNode, setSvgNode] = useState<SVGSVGElement | null>(null)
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
  const [renderedProgress, setRenderedProgress] = useState<number>(() => clampUnit(state.progress))
  const [box, setBox] = useState<HostBox>(() => ({
    w: width > 2 ? width : 160,
    h: height > 2 ? height : 32,
    rx: cornerRadius >= 0 ? cornerRadius : themeStyle.fallbackRadius,
    ry: cornerRadius >= 0 ? cornerRadius : themeStyle.fallbackRadius
  }))

  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const smoothRafIdRef = useRef(0)
  const smoothLastTsRef = useRef(0)
  const smoothTargetRef = useRef(clampUnit(state.progress))
  const renderedProgressRef = useRef(clampUnit(state.progress))
  const prevActiveRef = useRef(effectiveActive)
  const prevProgressRef = useRef(state.progress)
  const prevIndeterminateRef = useRef(state.indeterminate)
  const prevToneRef = useRef(state.tone)
  const shouldRenderRef = useRef(shouldRender)
  const snapshotRef = useRef(snapshotState)
  const effectiveReducedRef = useRef(effectiveReduced)
  const activeIndeterminateRef = useRef(state.indeterminate)

  shouldRenderRef.current = shouldRender
  snapshotRef.current = snapshotState
  effectiveReducedRef.current = effectiveReduced

  const activeTone: EdgeProgressTone = effectiveActive ? state.tone : snapshotState.tone
  const activeIndeterminate = effectiveActive ? state.indeterminate : snapshotState.indeterminate
  activeIndeterminateRef.current = activeIndeterminate

  const stopSmoothRaf = useCallback(() => {
    if (smoothRafIdRef.current) {
      window.cancelAnimationFrame(smoothRafIdRef.current)
      smoothRafIdRef.current = 0
    }
    smoothLastTsRef.current = 0
  }, [])

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = undefined
    }
  }, [])

  const tickSmooth = useCallback((ts: number) => {
    smoothRafIdRef.current = 0
    if (!shouldRenderRef.current || activeIndeterminateRef.current || effectiveReducedRef.current) {
      smoothLastTsRef.current = 0
      return
    }
    const dt =
      smoothLastTsRef.current > 0
        ? Math.min(0.05, Math.max(0.001, (ts - smoothLastTsRef.current) / 1000))
        : 1 / 60
    smoothLastTsRef.current = ts
    const diff = smoothTargetRef.current - renderedProgressRef.current
    if (Math.abs(diff) <= 0.0015) {
      renderedProgressRef.current = smoothTargetRef.current
      setRenderedProgress(smoothTargetRef.current)
      smoothLastTsRef.current = 0
      return
    }
    const nextVal = clampUnit(renderedProgressRef.current + diff * Math.min(1, dt * 18))
    renderedProgressRef.current = nextVal
    setRenderedProgress(nextVal)
    smoothRafIdRef.current = window.requestAnimationFrame(tickSmooth)
  }, [])

  const updateRenderedProgress = useCallback(
    (next: number, snap = false) => {
      const target = clampUnit(next)
      smoothTargetRef.current = target
      if (
        snap ||
        effectiveReducedRef.current ||
        typeof window === 'undefined' ||
        typeof window.requestAnimationFrame !== 'function'
      ) {
        stopSmoothRaf()
        renderedProgressRef.current = target
        setRenderedProgress(target)
        return
      }
      const delta = target - renderedProgressRef.current
      if (Math.abs(delta) <= 0.045 || (delta > 0.35 && target >= 0.9)) {
        stopSmoothRaf()
        renderedProgressRef.current = target
        setRenderedProgress(target)
        return
      }
      if (!smoothRafIdRef.current) {
        smoothLastTsRef.current = 0
        smoothRafIdRef.current = window.requestAnimationFrame(tickSmooth)
      }
    },
    [stopSmoothRaf, tickSmooth]
  )

  // 监听活跃态变化与淡出卸载
  useEffect(() => {
    const wasActive = prevActiveRef.current
    prevActiveRef.current = effectiveActive
    clearCloseTimer()
    if (effectiveActive) {
      setIsClosing(false)
      setShouldRender(true)
      setSnapshotState({ ...state })
      updateRenderedProgress(state.progress, !wasActive)
      return
    }
    stopSmoothRaf()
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
  }, [effectiveActive, visible, effectiveReduced, clearCloseTimer, stopSmoothRaf, updateRenderedProgress])

  // 监听进度与模式变化
  useEffect(() => {
    const prevProgress = prevProgressRef.current
    const prevIndeterminate = prevIndeterminateRef.current
    const prevTone = prevToneRef.current
    prevProgressRef.current = state.progress
    prevIndeterminateRef.current = state.indeterminate
    prevToneRef.current = state.tone

    if (!effectiveActive) return
    setSnapshotState({ ...state })
    if (state.indeterminate) {
      stopSmoothRaf()
      renderedProgressRef.current = 0
      setRenderedProgress(0)
      return
    }
    const modeChanged = prevIndeterminate || state.tone !== prevTone
    const restarted = typeof prevProgress === 'number' && state.progress - prevProgress > 0.35
    updateRenderedProgress(state.progress, modeChanged || restarted)
  }, [state.progress, state.indeterminate, state.tone, effectiveActive, stopSmoothRaf, updateRenderedProgress])

  // 系统 prefers-reduced-motion 监听
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    setSystemReduced(media.matches)
    const onChange = (event: MediaQueryListEvent) => setSystemReduced(event.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const readHostRadius = useCallback(
    (host: HTMLElement, w: number, h: number): { rx: number; ry: number } => {
      const maxR = Math.max(0, Math.min(w, h) / 2)
      if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
        return {
          rx: Math.min(themeStyle.fallbackRadius, maxR),
          ry: Math.min(themeStyle.fallbackRadius, maxR)
        }
      }
      const cs = window.getComputedStyle(host)
      const corners = [
        cs.borderTopLeftRadius,
        cs.borderTopRightRadius,
        cs.borderBottomRightRadius,
        cs.borderBottomLeftRadius
      ]
      let bestRx = 0
      let bestRy = 0
      for (const item of corners) {
        const parsed = parseRadiusCorner(item, w, h)
        if (parsed) {
          if (parsed.rx > bestRx) bestRx = parsed.rx
          if (parsed.ry > bestRy) bestRy = parsed.ry
        }
      }
      return {
        rx: Math.max(0, Math.min(bestRx, maxR)),
        ry: Math.max(0, Math.min(bestRy, maxR))
      }
    },
    [themeStyle.fallbackRadius]
  )

  const syncBoxFromHost = useCallback(
    (host: HTMLElement, entry?: ResizeObserverEntry) => {
      let w = 0
      let h = 0
      if (entry) {
        const borderBox = Array.isArray(entry.borderBoxSize)
          ? entry.borderBoxSize[0]
          : entry.borderBoxSize
        w = borderBox?.inlineSize || entry.contentRect.width || host.offsetWidth || host.clientWidth
        h = borderBox?.blockSize || entry.contentRect.height || host.offsetHeight || host.clientHeight
      } else {
        const rect = host.getBoundingClientRect()
        w = rect.width || host.offsetWidth || host.clientWidth
        h = rect.height || host.offsetHeight || host.clientHeight
      }
      if (w <= 2 || h <= 2) return
      const { rx, ry } = readHostRadius(host, w, h)
      setBox((cur) => {
        if (
          Math.abs(w - cur.w) >= 0.25 ||
          Math.abs(h - cur.h) >= 0.25 ||
          Math.abs(rx - cur.rx) >= 0.1 ||
          Math.abs(ry - cur.ry) >= 0.1
        ) {
          return { w, h, rx, ry }
        }
        return cur
      })
    },
    [readHostRadius]
  )

  // ResizeObserver 同步宿主尺寸
  useEffect(() => {
    if (!svgNode) return
    const host = svgNode.parentElement
    if (!host) return
    syncBoxFromHost(host)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) syncBoxFromHost(host, entry)
    })
    ro.observe(host)
    return () => ro.disconnect()
  }, [svgNode, syncBoxFromHost])

  // 外部维度变化时同步
  useEffect(() => {
    const host = svgNode?.parentElement
    if (host) {
      syncBoxFromHost(host)
    } else if (width > 2 && height > 2) {
      const r = cornerRadius >= 0 ? cornerRadius : themeStyle.fallbackRadius
      setBox({ w: width, h: height, rx: r, ry: r })
    }
  }, [svgNode, theme, width, height, cornerRadius, themeStyle.fallbackRadius, syncBoxFromHost])

  useEffect(() => {
    return () => {
      clearCloseTimer()
      stopSmoothRaf()
    }
  }, [clearCloseTimer, stopSmoothRaf])

  const trimmedCustomPath = customPath.trim()
  const isCustomContour = trimmedCustomPath.length > 0
  const viewBoxWidth =
    isCustomContour && width > 2 ? roundCoord(width) : roundCoord(Math.max(4, box.w))
  const viewBoxHeight =
    isCustomContour && height > 2 ? roundCoord(height) : roundCoord(Math.max(4, box.h))

  const activeGradientStops = themeStyle.gradientStops?.[activeTone] ?? null
  const useGradient = Boolean(activeGradientStops)

  const rectGeometry = useMemo(() => {
    const w = Math.max(4, box.w)
    const h = Math.max(4, box.h)
    const inset = Math.min(themeStyle.inset, Math.min(w, h) / 4)
    const rectW = Math.max(1, w - inset * 2)
    const rectH = Math.max(1, h - inset * 2)
    const maxInnerR = Math.max(0, Math.min(rectW, rectH) / 2)
    const rawRx = cornerRadius >= 0 ? cornerRadius : box.rx
    const rawRy = cornerRadius >= 0 ? cornerRadius : box.ry
    const rx = rawRx <= 0 ? 0 : Math.max(0, Math.min(rawRx - inset, maxInnerR))
    const ry = rawRy <= 0 ? 0 : Math.max(0, Math.min(rawRy - inset, maxInnerR))
    return {
      x: roundCoord(inset),
      y: roundCoord(inset),
      w: roundCoord(rectW),
      h: roundCoord(rectH),
      rx: roundCoord(rx),
      ry: roundCoord(ry)
    }
  }, [box, cornerRadius, themeStyle.inset])

  const arcStrokeAttrs = useMemo(() => {
    if (activeIndeterminate) {
      return {
        dasharray: '24 76',
        dashoffset: effectiveReduced ? '0' : undefined,
        opacity: effectiveReduced ? 0.78 : 1
      }
    }
    const pct = clampUnit(renderedProgress) * 100
    const offset = Math.max(0, Math.min(100, 100 - pct))
    return {
      dasharray: '100 104',
      dashoffset: offset.toFixed(2),
      opacity: pct <= 0.4 ? 0 : 1
    }
  }, [activeIndeterminate, effectiveReduced, renderedProgress])

  const rootStyle = useMemo(() => {
    const stroke = themeStyle.strokes[activeTone]
    const stops = activeGradientStops
    return {
      '--edge-track': themeStyle.trackStroke,
      '--edge-stroke': stroke,
      '--edge-grad-a': stops ? stops[0] : stroke,
      '--edge-grad-b': stops ? stops[1] : stroke,
      '--edge-indeterminate-dur': `${themeStyle.indeterminateDurationMs}ms`
    } as CSSProperties
  }, [themeStyle, activeTone, activeGradientStops])

  if (!shouldRender) return null

  const svgClasses = [
    'capsule-edge-progress pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-visible',
    `theme-${theme}`,
    `tone-${activeTone}`,
    isCustomContour ? 'is-custom-contour' : '',
    activeIndeterminate && !effectiveReduced ? 'is-indeterminate' : '',
    effectiveReduced ? 'is-reduced' : '',
    isClosing ? 'is-closing' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <svg
      ref={setSvgNode}
      className={svgClasses}
      style={rootStyle}
      viewBox={`0 0 ${viewBoxWidth} ${viewBoxHeight}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {useGradient && (
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" className="edge-stop-a" />
            <stop offset="100%" className="edge-stop-b" />
          </linearGradient>
        </defs>
      )}

      {isCustomContour ? (
        <>
          <path
            className="edge-track"
            d={trimmedCustomPath}
            fill="none"
            strokeWidth={themeStyle.strokeWidth}
            strokeLinecap={themeStyle.linecap}
            shapeRendering={themeStyle.shapeRendering}
          />
          <path
            className="edge-arc"
            d={trimmedCustomPath}
            pathLength={100}
            fill="none"
            stroke={useGradient ? `url(#${gradientId})` : undefined}
            strokeWidth={themeStyle.strokeWidth}
            strokeLinecap={themeStyle.linecap}
            strokeDasharray={arcStrokeAttrs.dasharray}
            strokeDashoffset={arcStrokeAttrs.dashoffset}
            strokeOpacity={arcStrokeAttrs.opacity}
            shapeRendering={themeStyle.shapeRendering}
          />
        </>
      ) : (
        <>
          <rect
            className="edge-track"
            x={rectGeometry.x}
            y={rectGeometry.y}
            width={rectGeometry.w}
            height={rectGeometry.h}
            rx={rectGeometry.rx}
            ry={rectGeometry.ry}
            fill="none"
            strokeWidth={themeStyle.strokeWidth}
            shapeRendering={themeStyle.shapeRendering}
          />
          <rect
            className="edge-arc"
            x={rectGeometry.x}
            y={rectGeometry.y}
            width={rectGeometry.w}
            height={rectGeometry.h}
            rx={rectGeometry.rx}
            ry={rectGeometry.ry}
            pathLength={100}
            fill="none"
            stroke={useGradient ? `url(#${gradientId})` : undefined}
            strokeWidth={themeStyle.strokeWidth}
            strokeLinecap={themeStyle.linecap}
            strokeDasharray={arcStrokeAttrs.dasharray}
            strokeDashoffset={arcStrokeAttrs.dashoffset}
            strokeOpacity={arcStrokeAttrs.opacity}
            shapeRendering={themeStyle.shapeRendering}
          />
        </>
      )}
    </svg>
  )
}
