import { useEffect, useRef } from 'react'
import { MotionPathPlugin } from '@/lib/gsapMotion'
import './motion.css'

export interface CapsuleOrbitTrackProps {
  width: number
  height: number
  cornerRadius: number
  active: boolean
  tone?: 'accent' | 'success' | 'error' | 'warning'
  speed?: number
  reduced?: boolean
  /** 贴顶形态传入单路径轮廓，使任务巡航光粒紧贴融合肩部运行 */
  customPath?: string
}

const PATH_INSET = 1.75

function buildRoundedRectPath(w: number, h: number, cornerR: number): string {
  const innerW = Math.max(12, w - PATH_INSET * 2)
  const innerH = Math.max(6, h - PATH_INSET * 2)
  const r = Math.max(1.5, Math.min(cornerR - PATH_INSET * 0.4, innerW / 2, innerH / 2))
  const x0 = PATH_INSET
  const y0 = PATH_INSET
  const x1 = x0 + innerW
  const y1 = y0 + innerH
  return [
    `M ${x0 + r} ${y0}`,
    `H ${x1 - r}`,
    `A ${r} ${r} 0 0 1 ${x1} ${y0 + r}`,
    `V ${y1 - r}`,
    `A ${r} ${r} 0 0 1 ${x1 - r} ${y1}`,
    `H ${x0 + r}`,
    `A ${r} ${r} 0 0 1 ${x0} ${y1 - r}`,
    `V ${y0 + r}`,
    `A ${r} ${r} 0 0 1 ${x0 + r} ${y0}`,
    'Z'
  ].join(' ')
}

/**
 * MotionPath 灵动岛边缘任务巡航光粒（ResizeObserver 缓存轮廓，静止态零强制回流）：
 * - 通过 ResizeObserver 订阅宿主 `.island` 尺寸变化并缓存宽高与实时圆角，
 *   静止态 `tickFrame` 仅消费缓存路径并更新 transform，零 `getComputedStyle` DOM 读操作；
 * - 展开、切换、收起过程由 ResizeObserver 实时刷新路径，保证光粒紧贴外轮廓不漂移。
 */
export function CapsuleOrbitTrack({
  width,
  height,
  cornerRadius,
  active,
  tone = 'accent',
  speed = 1,
  reduced = false,
  customPath = ''
}: CapsuleOrbitTrackProps) {
  const overlayElRef = useRef<HTMLDivElement | null>(null)
  const svgElRef = useRef<SVGSVGElement | null>(null)
  const railPathElRef = useRef<SVGPathElement | null>(null)
  const glint1ElRef = useRef<HTMLSpanElement | null>(null)
  const glint2ElRef = useRef<HTMLSpanElement | null>(null)

  const propsRef = useRef({ width, height, cornerRadius, active, speed, reduced, customPath })
  propsRef.current = { width, height, cornerRadius, active, speed, reduced, customPath }

  const prevDimRef = useRef<[number, number, number]>([width, height, cornerRadius])
  const runtimeRef = useRef({
    running: false,
    rafId: 0,
    timerId: 0,
    phase1: 0,
    lastTickMs: 0,
    cachedKey: '',
    cachedRawPath: null as ReturnType<typeof MotionPathPlugin.getRawPath> | null,
    hostObserver: null as ResizeObserver | null,
    hasObservedBox: false,
    cachedBox: {
      w: Math.max(40, width),
      h: Math.max(12, height),
      r: Math.max(0, cornerRadius)
    }
  })

  const readInlineCornerRadius = (host: HTMLElement | null): number => {
    if (host) {
      const inlineR = parseFloat(host.style.borderRadius || host.style.borderTopLeftRadius)
      if (Number.isFinite(inlineR) && inlineR >= 0) return inlineR
    }
    return Math.max(2, propsRef.current.cornerRadius)
  }

  useEffect(() => {
    const [prevW, prevH, prevR] = prevDimRef.current
    const host = overlayElRef.current?.parentElement ?? null
    const radiusOnlyChanged = cornerRadius !== prevR && width === prevW && height === prevH
    const inlineR = host ? parseFloat(host.style.borderRadius || host.style.borderTopLeftRadius) : Number.NaN
    const resolvedR = radiusOnlyChanged
      ? (Number.isFinite(inlineR) && Math.abs(inlineR - prevR) > 0.01 ? inlineR : Math.max(0, cornerRadius))
      : readInlineCornerRadius(host)

    const rt = runtimeRef.current
    rt.cachedBox = {
      w: rt.hasObservedBox && host && host.clientWidth > 0 ? Math.max(40, host.clientWidth) : Math.max(40, width),
      h: rt.hasObservedBox && host && host.clientHeight > 0 ? Math.max(12, host.clientHeight) : Math.max(12, height),
      r: resolvedR
    }
    prevDimRef.current = [width, height, cornerRadius]
  }, [width, height, cornerRadius])

  useEffect(() => {
    const rt = runtimeRef.current

    const syncCachedBoxFromHost = (useComputedFallback = false) => {
      const host = overlayElRef.current?.parentElement
      if (!host) {
        rt.cachedBox = {
          w: Math.max(40, propsRef.current.width),
          h: Math.max(12, propsRef.current.height),
          r: Math.max(2, propsRef.current.cornerRadius)
        }
        return
      }
      let r = readInlineCornerRadius(host)
      if (useComputedFallback && !host.style.borderRadius && !host.style.borderTopLeftRadius) {
        const parsedR = parseFloat(getComputedStyle(host).borderTopLeftRadius)
        if (Number.isFinite(parsedR) && parsedR >= 0) r = parsedR
      }
      const w = Math.max(40, host.clientWidth || propsRef.current.width)
      const h = Math.max(12, host.clientHeight || propsRef.current.height)
      rt.cachedBox = { w, h, r }
    }

    const attachHostObserver = () => {
      rt.hostObserver?.disconnect()
      rt.hostObserver = null
      const host = overlayElRef.current?.parentElement
      if (!host || typeof ResizeObserver === 'undefined') return
      rt.hostObserver = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        const borderBox = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize
        const nextW = borderBox?.inlineSize || entry.contentRect.width || propsRef.current.width
        const nextH = borderBox?.blockSize || entry.contentRect.height || propsRef.current.height
        rt.hasObservedBox = true
        rt.cachedBox = {
          w: Math.max(40, nextW),
          h: Math.max(12, nextH),
          r: readInlineCornerRadius(host)
        }
      })
      rt.hostObserver.observe(host)
    }

    const placeGlint = (
      el: HTMLElement,
      rawPath: ReturnType<typeof MotionPathPlugin.getRawPath>,
      progress: number
    ) => {
      const pt = MotionPathPlugin.getPositionOnPath(rawPath, ((progress % 1) + 1) % 1, true) as {
        x: number
        y: number
        angle: number
      }
      el.style.transform = `translate3d(${pt.x.toFixed(2)}px, ${pt.y.toFixed(2)}px, 0) translate(-50%, -50%) rotate(${pt.angle.toFixed(2)}deg)`
    }

    const tickFrame = () => {
      const d1 = glint1ElRef.current
      const d2 = glint2ElRef.current
      if (!d1 || !d2 || !propsRef.current.active || propsRef.current.reduced) return

      const now = performance.now()
      const dtSec = rt.lastTickMs > 0 ? Math.min(0.064, Math.max(0.001, (now - rt.lastTickMs) / 1000)) : 1 / 60
      rt.lastTickMs = now

      const { w, h, r } = rt.cachedBox
      const custom = propsRef.current.customPath.trim()
      const quantKey = custom
        ? `c:${w.toFixed(1)}:${h.toFixed(1)}:${custom}`
        : `${w.toFixed(1)}:${h.toFixed(1)}:${r.toFixed(1)}`
      if (quantKey !== rt.cachedKey || !rt.cachedRawPath) {
        rt.cachedKey = quantKey
        const pathD = custom || buildRoundedRectPath(w, h, r)
        svgElRef.current?.setAttribute('viewBox', `0 0 ${w.toFixed(2)} ${h.toFixed(2)}`)
        railPathElRef.current?.setAttribute('d', pathD)
        rt.cachedRawPath = MotionPathPlugin.getRawPath(pathD)
        MotionPathPlugin.cacheRawPathMeasurements(rt.cachedRawPath)
      }

      const baseDur = Math.max(2.1, Math.min(4.6, (w + h) / 140))
      const speedDur = baseDur / Math.max(0.5, propsRef.current.speed)
      rt.phase1 = (rt.phase1 + dtSec / speedDur) % 1
      const phase2 = (rt.phase1 + 0.5) % 1

      placeGlint(d1, rt.cachedRawPath, rt.phase1)
      placeGlint(d2, rt.cachedRawPath, phase2)
    }

    const cancelLoop = () => {
      rt.running = false
      if (rt.timerId) {
        window.clearTimeout(rt.timerId)
        rt.timerId = 0
      }
      if (rt.rafId) {
        window.cancelAnimationFrame(rt.rafId)
        rt.rafId = 0
      }
      rt.lastTickMs = 0
    }

    const scheduleNext = () => {
      if (!rt.running || document.hidden || rt.timerId || rt.rafId) return
      // 脱离 gsap.ticker 避免阻止 autoSleep，改用 ~26fps 定时器 + 单次 rAF 驱动
      rt.timerId = window.setTimeout(() => {
        rt.timerId = 0
        if (!rt.running || document.hidden) return
        rt.rafId = window.requestAnimationFrame(() => {
          rt.rafId = 0
          if (!rt.running || document.hidden) return
          tickFrame()
          scheduleNext()
        })
      }, 36)
    }

    const stopOrbit = () => {
      cancelLoop()
      rt.hostObserver?.disconnect()
      rt.hostObserver = null
      rt.hasObservedBox = false
    }

    if (!active || reduced) {
      stopOrbit()
      return
    }

    const syncVisibility = () => {
      if (document.hidden) {
        cancelLoop()
        return
      }
      if (!rt.running) {
        rt.running = true
        rt.lastTickMs = performance.now()
        tickFrame()
        scheduleNext()
      }
    }

    syncCachedBoxFromHost(true)
    if (!rt.hostObserver) attachHostObserver()
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)

    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      stopOrbit()
    }
  }, [active, reduced])

  const visible = active && !reduced

  return (
    <div
      ref={overlayElRef}
      className={`orbit-overlay tone-${tone} pointer-events-none absolute inset-0 z-[4] overflow-hidden rounded-[inherit]`}
      style={visible ? undefined : { display: 'none' }}
      aria-hidden="true"
    >
      <svg ref={svgElRef} className="orbit-svg block h-full w-full" preserveAspectRatio="none">
        <path ref={railPathElRef} className="orbit-rail" fill="none" />
      </svg>
      <span ref={glint1ElRef} className="orbit-glint is-primary pointer-events-none absolute left-0 top-0 h-[3.5px] w-[18px] origin-center rounded-full will-change-transform" />
      <span ref={glint2ElRef} className="orbit-glint is-secondary pointer-events-none absolute left-0 top-0 h-[3.5px] w-[12px] origin-center rounded-full opacity-[0.82] will-change-transform" />
    </div>
  )
}

export default CapsuleOrbitTrack
