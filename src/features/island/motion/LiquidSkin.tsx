import { useEffect, useId, useMemo, useRef, useState } from 'react'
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
  /** split 模式下方悬浮卡片样式 */
  splitCard?: boolean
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
 * 单浅色主题（Light）灵动岛外壳 SVG 皮肤：
 * - floating 形态在运动期间交由 CSS 圆角图层承担，零重绘开销；
 * - notch 贴顶形态逐帧绘制单路径平滑肩部融合曲线（无接缝、顶边无描边）；
 * - 按需挂载单路径边缘呼吸/展开轻扫高光层（idle 态零渲染）。
 */
export function LiquidSkin({
  width,
  height,
  shape,
  variant = 'standard',
  moving = false,
  contourMode = 'floating',
  anchor = 'center',
  radius,
  splitCard = false,
  earTension,
  breathState = 'idle',
  reduced = false
}: LiquidSkinProps) {
  const isNotchContour = contourMode === 'notch'
  const suspendDuringMotion = !isNotchContour && moving

  const svgRef = useRef<SVGSVGElement | null>(null)
  const breathRimRef = useRef<SVGPathElement | null>(null)

  const [expandSweepActive, setExpandSweepActive] = useState(false)
  const [drawnSize, setDrawnSize] = useState(() => ({
    width: Math.max(4, width),
    height: Math.max(4, height)
  }))

  const hasObservedRef = useRef(false)
  const unmountedRef = useRef(false)
  const breathTimelineRef = useRef<gsap.core.Timeline | null>(null)
  const breathTweenRef = useRef<gsap.core.Tween | null>(null)
  const prevShapeRef = useRef(shape)
  const stateRef = useRef({
    moving,
    suspendDuringMotion,
    shape,
    breathState,
    reduced,
    expandSweepActive
  })
  stateRef.current = {
    moving,
    suspendDuringMotion,
    shape,
    breathState,
    reduced,
    expandSweepActive
  }

  const rawId = useId()
  const safeId = useMemo(() => rawId.replace(/[^a-z0-9-]/gi, ''), [rawId])
  const gradientId = `island-hem-${safeId}`
  const glassRimId = `island-glass-rim-${safeId}`

  const killBreathAnimation = () => {
    breathTimelineRef.current?.kill()
    breathTimelineRef.current = null
    breathTweenRef.current?.kill()
    breathTweenRef.current = null
    const el = breathRimRef.current
    if (el) {
      gsap.killTweensOf(el)
      gsap.set(el, { clearProps: 'strokeDasharray,strokeDashoffset,opacity,transform,willChange' })
    }
  }

  const startBreathLoop = (mode: 'working' | 'question') => {
    const el = breathRimRef.current
    if (!el || isMotionReduced(stateRef.current.reduced) || stateRef.current.shape === 'line') return
    killBreathAnimation()
    const isQuestion = mode === 'question'
    breathTweenRef.current = gsap.fromTo(
      el,
      { opacity: isQuestion ? 0.2 : 0.12 },
      {
        opacity: isQuestion ? 0.66 : 0.38,
        duration: isQuestion ? 1.15 : 1.55,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut'
      }
    )
  }

  const playExpandSweep = () => {
    const el = breathRimRef.current
    if (!el || isMotionReduced(stateRef.current.reduced) || stateRef.current.shape === 'line') {
      setExpandSweepActive(false)
      return
    }
    killBreathAnimation()
    let totalLen = 360
    try {
      const measured = el.getTotalLength()
      if (Number.isFinite(measured) && measured > 0) {
        totalLen = Math.max(48, Math.round(measured))
      }
    } catch {
      totalLen = 360
    }
    const dashLen = Math.max(24, Math.round(totalLen * 0.28))
    gsap.set(el, {
      strokeDasharray: `${dashLen} ${totalLen}`,
      strokeDashoffset: dashLen,
      opacity: 0
    })
    const tl = gsap.timeline({
      onComplete: () => {
        breathTimelineRef.current = null
        setExpandSweepActive(false)
        if (breathRimRef.current) {
          gsap.set(breathRimRef.current, {
            clearProps: 'strokeDasharray,strokeDashoffset,opacity,transform,willChange'
          })
        }
        const cur = stateRef.current
        if (!isMotionReduced(cur.reduced) && cur.shape !== 'line' && (cur.breathState === 'working' || cur.breathState === 'question')) {
          startBreathLoop(cur.breathState)
        }
      }
    })
    tl.to(el, { opacity: 0.46, duration: 0.07, ease: 'power2.out' }, 0)
      .to(el, { strokeDashoffset: -totalLen * 0.85, duration: 0.22, ease: 'power2.out' }, 0)
      .to(el, { opacity: 0, duration: 0.11, ease: 'power2.in' }, 0.11)
    breathTimelineRef.current = tl
  }

  // Fallback before ResizeObserver fires
  useEffect(() => {
    if (!hasObservedRef.current && width > 0 && height > 0) {
      setDrawnSize({ width, height })
    }
  }, [width, height])

  // Resync exact DOM size when motion stops
  useEffect(() => {
    if (!moving && svgRef.current) {
      const box = svgRef.current.getBoundingClientRect()
      if (box.width > 0 && box.height > 0) {
        setDrawnSize({ width: box.width, height: box.height })
      }
    }
  }, [moving])

  // ResizeObserver for zero-lag single-path deformation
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
      if (stateRef.current.suspendDuringMotion) return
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

  // Handle shape transition sweep
  useEffect(() => {
    const prevShape = prevShapeRef.current
    prevShapeRef.current = shape
    if (shape === prevShape) return
    if (shape === 'line' || isMotionReduced(reduced)) {
      setExpandSweepActive(false)
      killBreathAnimation()
      return
    }
    if (prevShape === 'compact' && shape === 'expanded') {
      setExpandSweepActive(true)
    } else if (prevShape === 'expanded' && shape === 'compact' && stateRef.current.expandSweepActive) {
      setExpandSweepActive(false)
      killBreathAnimation()
      if (breathState === 'working' || breathState === 'question') {
        startBreathLoop(breathState)
      }
    }
  }, [shape, reduced, breathState])

  // Drive breath rim animation when mounted/changed
  useEffect(() => {
    if (reduced || isMotionReduced(reduced) || shape === 'line') {
      if (expandSweepActive) setExpandSweepActive(false)
      killBreathAnimation()
      return
    }
    if (expandSweepActive || breathState === 'expanding') {
      playExpandSweep()
    } else if (breathState === 'working' || breathState === 'question') {
      startBreathLoop(breathState)
    } else {
      killBreathAnimation()
    }
  }, [expandSweepActive, breathState, shape, reduced])

  const showBreathRim = !reduced && shape !== 'line' && (expandSweepActive || breathState !== 'idle')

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
        facePath: '',
        sheenPath: '',
        hemPath: notch.hemPath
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
    const sheenPath = `M ${r} 1.35 H ${right}`
    const hemPath = `M ${Math.max(r, w * 0.16)} ${low - 0.2} H ${Math.min(right, w * 0.84)}`

    return {
      isNotch: false as const,
      fillPath: '',
      strokePath: '',
      facePath,
      sheenPath,
      hemPath
    }
  }, [drawnSize.width, drawnSize.height, shape, moving, earTension, isNotchContour, anchor, radius])

  const breathRimPath = contours.isNotch ? contours.strokePath : contours.facePath

  const classNames = [
    'liquid-skin pointer-events-none absolute inset-0 z-0 h-full w-full overflow-hidden',
    `variant-${variant}`,
    `contour-${contourMode}`,
    suspendDuringMotion ? 'is-suspended invisible' : '',
    splitCard ? 'is-split-card' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <svg
      ref={svgRef}
      className={classNames}
      viewBox={`0 0 ${drawnSize.width} ${drawnSize.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradientId}>
          <stop stopColor="var(--island-hem-a)" stopOpacity="0" />
          <stop offset=".32" stopColor="var(--island-hem-a)" stopOpacity=".45" />
          <stop offset=".68" stopColor="var(--island-hem-b)" stopOpacity=".75" />
          <stop offset="1" stopColor="var(--island-hem-a)" stopOpacity="0" />
        </linearGradient>

        <linearGradient id={glassRimId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="50%" stopColor="#ffffff" stopOpacity="0.46" />
          <stop offset="100%" stopColor="#0f172a" stopOpacity="0.14" />
        </linearGradient>
      </defs>

      {contours.isNotch ? (
        <>
          <path className="skin-fill" d={contours.fillPath} />
          <path
            className="skin-stroke"
            d={contours.strokePath}
            style={variant === 'standard' ? { stroke: `url(#${glassRimId})` } : undefined}
          />
          {contours.hemPath && (
            <path className="hem" stroke={`url(#${gradientId})`} d={contours.hemPath} />
          )}
        </>
      ) : (
        <>
          <path className="skin" d={contours.facePath} />
          {shape !== 'line' && <path className="sheen" d={contours.sheenPath} />}
          {shape !== 'line' && (
            <path className="hem" stroke={`url(#${gradientId})`} d={contours.hemPath} />
          )}
        </>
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
  )
}

export default LiquidSkin
