import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { gsap } from '@/lib/gsapMotion'
import { buildNotchPath, resolveAutoEarTension, type NotchAnchor } from '../notchPath'
import './motion.css'

export type IslandVariant =
  | 'standard'
  | 'telemetry'
  | 'mecha'
  | 'pixel'
  | 'blueprint'
  | 'neon'

export type BreathState = 'idle' | 'expanding' | 'working' | 'question'

export interface LiquidSkinHandle {
  /** 动画帧内零 React 重渲染直接更新 SVG viewBox 与刘海单路径 d 属性。 */
  syncGeometry: (width: number, height: number) => void
}

export interface LiquidSkinProps {
  width: number
  height: number
  shape: 'line' | 'compact' | 'expanded'
  variant?: IslandVariant
  moving?: boolean
  /** 外壳轮廓模式：floating 为经典悬浮胶囊/卡片，notch 为单路径零接缝贴顶刘海 */
  contourMode?: 'floating' | 'notch'
  /** 停靠位置（贴顶模式下决定左右肩部是否平直贴屏边） */
  anchor?: NotchAnchor
  /** 可选自定义圆角半径（px）；floating 标准分支优先采用 */
  radius?: number
  /** 可选流体耳翼张力系数（未传时按展开度与运动态自动微调） */
  earTension?: number
  /** 单路径边缘微呼吸高光状态（idle 态零渲染零功耗） */
  breathState?: BreathState
  /** 减弱动效模式开关 */
  reduced?: boolean
}

function isMotionReduced(reducedProp: boolean): boolean {
  return (
    reducedProp ||
    document.documentElement.dataset.reducedMotion === '1' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * 灵动岛外壳 SVG 皮肤：
 * - floating 形态在运动期间交由 CSS 圆角图层承担，零重绘开销；
 * - notch 贴顶形态在运动期间通过 syncGeometry 命令式直写 SVG DOM，零 React 重渲染；
 * - 仅在 working/question 态按需渲染柔和边缘呼吸提示。
 */
export const LiquidSkin = forwardRef<LiquidSkinHandle, LiquidSkinProps>(function LiquidSkin(
  {
    width,
    height,
    shape,
    variant = 'standard',
    moving = false,
    contourMode = 'floating',
    anchor = 'center',
    radius,
    earTension,
    breathState = 'idle',
    reduced = false
  },
  ref
) {
  const isNotchContour = contourMode === 'notch'
  const suspendDuringMotion = !isNotchContour && moving

  const svgRef = useRef<SVGSVGElement | null>(null)
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const fillPathRef = useRef<SVGPathElement | null>(null)
  const sheenPathRef = useRef<SVGPathElement | null>(null)
  const strokePathRef = useRef<SVGPathElement | null>(null)
  const facePathRef = useRef<SVGPathElement | null>(null)
  const breathRimRef = useRef<SVGPathElement | null>(null)
  const notchGlowId = `notch-glow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  const [drawnSize, setDrawnSize] = useState(() => ({
    width: Math.max(4, width),
    height: Math.max(4, height)
  }))

  const hasObservedRef = useRef(false)
  const imperativeActiveRef = useRef(false)
  const unmountedRef = useRef(false)
  const breathTimerRef = useRef<number | null>(null)
  const breathStartedAtRef = useRef(0)
  const stateRef = useRef({
    moving,
    suspendDuringMotion,
    isNotchContour,
    shape,
    anchor,
    radius,
    earTension,
    breathState,
    reduced
  })
  stateRef.current = {
    moving,
    suspendDuringMotion,
    isNotchContour,
    shape,
    anchor,
    radius,
    earTension,
    breathState,
    reduced
  }

  useImperativeHandle(
    ref,
    () => ({
      syncGeometry(nextW: number, nextH: number) {
        const svg = svgRef.current
        const cur = stateRef.current
        if (!svg || !cur.isNotchContour || nextW <= 0 || nextH <= 0) return
        imperativeActiveRef.current = true
        const w = Math.max(4, nextW)
        const h = Math.max(4, nextH)
        const expanded = cur.shape === 'expanded'
        const line = cur.shape === 'line'
        const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
        const autoEarTension = resolveAutoEarTension({
          line,
          expanded,
          moving: true,
          expandRatio
        })
        const resolvedEarTension =
          typeof cur.earTension === 'number' && Number.isFinite(cur.earTension)
            ? cur.earTension
            : autoEarTension
        const notch = buildNotchPath({
          width: w,
          height: h,
          variant: 'standard',
          anchor: cur.anchor,
          expandRatio,
          line,
          earTension: resolvedEarTension
        })
        svg.setAttribute('viewBox', `0 0 ${w.toFixed(2)} ${h.toFixed(2)}`)
        if (backdropRef.current) {
          backdropRef.current.style.clipPath = `path("${notch.fillPath}")`
        }
        fillPathRef.current?.setAttribute('d', notch.fillPath)
        sheenPathRef.current?.setAttribute('d', notch.fillPath)
        strokePathRef.current?.setAttribute('d', notch.strokePath)
        breathRimRef.current?.setAttribute('d', notch.strokePath)
      }
    }),
    []
  )

  const killBreathAnimation = () => {
    if (breathTimerRef.current !== null) {
      window.clearTimeout(breathTimerRef.current)
      breathTimerRef.current = null
    }
    const el = breathRimRef.current
    if (el) {
      gsap.killTweensOf(el)
      el.style.opacity = ''
      gsap.set(el, { clearProps: 'strokeDasharray,strokeDashoffset,opacity,transform,willChange' })
    }
  }

  const startBreathLoop = (mode: 'working' | 'question') => {
    const el = breathRimRef.current
    if (!el || isMotionReduced(stateRef.current.reduced) || stateRef.current.shape === 'line') return
    killBreathAnimation()
    if (document.hidden) return
    const isQuestion = mode === 'question'
    const minOpacity = isQuestion ? 0.16 : 0.1
    const maxOpacity = isQuestion ? 0.52 : 0.3
    const halfPeriodMs = (isQuestion ? 1.15 : 1.55) * 1000
    breathStartedAtRef.current = performance.now()
    // 改用 ~20fps 轻量定时器正弦驱动，避免 GSAP repeat:-1 锁住 180Hz ticker
    const step = () => {
      if (unmountedRef.current || document.hidden || stateRef.current.shape === 'line' || isMotionReduced(stateRef.current.reduced)) {
        breathTimerRef.current = null
        return
      }
      const elapsed = performance.now() - breathStartedAtRef.current
      const wave = 0.5 - 0.5 * Math.cos((elapsed / halfPeriodMs) * Math.PI)
      el.style.opacity = (minOpacity + (maxOpacity - minOpacity) * wave).toFixed(3)
      breathTimerRef.current = window.setTimeout(step, 50)
    }
    step()
  }

  useEffect(() => {
    if (!hasObservedRef.current && width > 0 && height > 0) {
      setDrawnSize({ width, height })
    }
  }, [width, height])

  // Resync exact DOM size when motion stops
  useEffect(() => {
    if (!moving) {
      imperativeActiveRef.current = false
      if (svgRef.current) {
        const box = svgRef.current.getBoundingClientRect()
        if (box.width > 0 && box.height > 0) {
          setDrawnSize({ width: box.width, height: box.height })
        }
      }
    }
  }, [moving])

  // ResizeObserver for resting-state geometry sync (bypassed during imperative spring motion)
  useEffect(() => {
    unmountedRef.current = false
    const svgEl = svgRef.current
    if (!svgEl) return
    const initialBox = svgEl.getBoundingClientRect()
    if (initialBox.width > 0 && initialBox.height > 0) {
      hasObservedRef.current = true
      setDrawnSize({ width: initialBox.width, height: initialBox.height })
    }
    const resize = new ResizeObserver(([entry]) => {
      if (!entry) return
      hasObservedRef.current = true
      if (stateRef.current.suspendDuringMotion || imperativeActiveRef.current) return
      const nextW = entry.contentRect.width
      const nextH = entry.contentRect.height
      if (nextW <= 0 || nextH <= 0) return
      const threshold = stateRef.current.moving ? 0.35 : 0.2
      setDrawnSize(prev => {
        if (Math.abs(nextW - prev.width) >= threshold || Math.abs(nextH - prev.height) >= threshold) {
          return { width: nextW, height: nextH }
        }
        return prev
      })
    })
    resize.observe(svgEl)
    return () => {
      unmountedRef.current = true
      resize.disconnect()
      killBreathAnimation()
    }
  }, [])

  useEffect(() => {
    const syncBreathVisibility = () => {
      if (document.hidden) {
        killBreathAnimation()
        return
      }
      const cur = stateRef.current
      if (!cur.reduced && !isMotionReduced(cur.reduced) && cur.shape !== 'line' && (cur.breathState === 'working' || cur.breathState === 'question')) {
        startBreathLoop(cur.breathState)
      }
    }
    if (reduced || isMotionReduced(reduced) || shape === 'line') {
      killBreathAnimation()
      return
    }
    if (breathState === 'working' || breathState === 'question') {
      startBreathLoop(breathState)
    } else {
      killBreathAnimation()
    }
    document.addEventListener('visibilitychange', syncBreathVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncBreathVisibility)
    }
  }, [breathState, shape, reduced])

  const showBreathRim =
    !reduced && shape !== 'line' && (breathState === 'working' || breathState === 'question')

  const contours = useMemo(() => {
    const w = Math.max(4, drawnSize.width)
    const h = Math.max(4, drawnSize.height)
    const expanded = shape === 'expanded'
    const line = shape === 'line'
    const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
    const autoEarTension = resolveAutoEarTension({
      line,
      expanded,
      moving,
      expandRatio
    })
    const resolvedEarTension =
      typeof earTension === 'number' && Number.isFinite(earTension) ? earTension : autoEarTension

    if (isNotchContour) {
      const notch = buildNotchPath({
        width: w,
        height: h,
        variant: 'standard',
        anchor,
        expandRatio,
        line,
        earTension: resolvedEarTension
      })
      return {
        isNotch: true as const,
        fillPath: notch.fillPath,
        strokePath: notch.strokePath,
        facePath: ''
      }
    }

    const defaultBaseRadius = expanded ? 18 : line ? 5 : 24
    const baseRadius =
      typeof radius === 'number' && Number.isFinite(radius) ? Math.max(0, radius) : defaultBaseRadius
    const r = Math.min(baseRadius, h / 2, w / 2)
    const right = Math.max(r, w - r)
    const bottomY = Math.max(r, h - r)
    const low = h - 0.5
    const facePath = `M ${r} .5 H ${right} Q ${w - 0.5} .5 ${w - 0.5} ${r} V ${bottomY} Q ${w - 0.5} ${low} ${right} ${low} H ${r} Q .5 ${low} .5 ${bottomY} V ${r} Q .5 .5 ${r} .5 Z`

    return {
      isNotch: false as const,
      fillPath: '',
      strokePath: '',
      facePath
    }
  }, [drawnSize.width, drawnSize.height, shape, moving, earTension, isNotchContour, anchor, radius])

  const breathRimPath = contours.isNotch ? contours.strokePath : contours.facePath

  const classNames = [
    'liquid-skin pointer-events-none absolute inset-0 z-0 h-full w-full overflow-hidden',
    `variant-${variant}`,
    `contour-${contourMode}`,
    suspendDuringMotion ? 'is-suspended invisible' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const backdropClasses = [
    'liquid-skin-backdrop pointer-events-none absolute inset-0 z-0 h-full w-full overflow-hidden',
    shape === 'expanded' ? 'is-expanded' : 'is-collapsed',
    suspendDuringMotion ? 'is-suspended invisible' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <>
      {contours.isNotch && (
        <div
          ref={backdropRef}
          className={backdropClasses}
          style={{
            clipPath: contours.fillPath ? `path("${contours.fillPath}")` : undefined
          }}
          aria-hidden="true"
        >
          <div className="liquid-skin-backdrop-fill" />
          <div className="liquid-skin-backdrop-media" />
          <div className="liquid-skin-backdrop-tx1" />
          <div className="liquid-skin-backdrop-tx2" />
          <div className="liquid-skin-backdrop-glow" />
        </div>
      )}
      <svg
        ref={svgRef}
        className={classNames}
        viewBox={`0 0 ${drawnSize.width} ${drawnSize.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {contours.isNotch ? (
          <>
            <defs>
              <radialGradient id={notchGlowId} cx="50%" cy="0%" r="85%">
                <stop
                  offset="0%"
                  style={{
                    stopColor: 'var(--custom-highlight-color, #ffffff)',
                    stopOpacity: 'var(--custom-top-sheen-alpha, 0.06)'
                  }}
                />
                <stop
                  offset="100%"
                  style={{
                    stopColor: 'var(--custom-highlight-color, #ffffff)',
                    stopOpacity: 0
                  }}
                />
              </radialGradient>
            </defs>
            <path ref={fillPathRef} className="skin-fill" d={contours.fillPath} />
            <path
              ref={sheenPathRef}
              className="skin-top-sheen"
              d={contours.fillPath}
              fill={`url(#${notchGlowId})`}
            />
            <path ref={strokePathRef} className="skin-stroke" d={contours.strokePath} />
          </>
        ) : (
          <path ref={facePathRef} className="skin" d={contours.facePath} />
        )}

        {showBreathRim && breathRimPath && (
          <path
            ref={breathRimRef}
            className={[
              'breath-rim',
              breathState === 'working' ? 'is-working' : '',
              breathState === 'question' ? 'is-question' : ''
            ]
              .filter(Boolean)
              .join(' ')}
            d={breathRimPath}
          />
        )}
      </svg>
    </>
  )
})

export default LiquidSkin
