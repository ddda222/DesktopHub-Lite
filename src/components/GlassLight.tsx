import { useEffect, useRef } from 'react'
import { createGlassPass } from '@/features/island/motion/glassRenderer'
import './components.css'

export interface GlassLightProps {
  lightSurface: boolean
  signal?: string
  active?: boolean
  paused?: boolean
  quality?: 'full' | 'low'
  cornerRadius?: number
  palette?: 'cool' | 'neutral' | 'amber' | 'lime' | 'chalk' | 'neon'
  onUnavailable?: () => void
  className?: string
}

interface GlassRuntime {
  sync: () => void
  schedule: () => void
  markTrim: () => void
  onResumeFromPause: () => void
  triggerRipple: () => void
}

const PALETTE_MAP: Record<string, { base: [number, number, number]; rim: [number, number, number] } | undefined> = {
  cool: { base: [0.6, 0.6, 0.62], rim: [1, 0.99, 0.97] },
  neutral: { base: [0.6, 0.6, 0.62], rim: [1, 0.99, 0.97] },
  amber: { base: [0.96, 0.62, 0.08], rim: [1, 0.92, 0.56] },
  lime: { base: [0.64, 0.9, 0.21], rim: [0.98, 0.92, 0.25] },
  chalk: { base: [0.6, 0.6, 0.62], rim: [1, 0.99, 0.97] },
  neon: { base: [1, 0.17, 0.84], rim: [0, 0.94, 1] }
}

export function GlassLight({
  lightSurface,
  signal,
  active = true,
  paused = false,
  quality = 'full',
  cornerRadius,
  palette = 'cool',
  onUnavailable,
  className
}: GlassLightProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const runtimeRef = useRef<GlassRuntime | null>(null)
  const prevPausedRef = useRef(paused)
  const propsRef = useRef({
    lightSurface,
    active,
    paused,
    quality,
    cornerRadius,
    palette,
    onUnavailable
  })

  propsRef.current = {
    lightSurface,
    active,
    paused,
    quality,
    cornerRadius,
    palette,
    onUnavailable
  }

  useEffect(() => {
    const element = canvasRef.current
    const surface = element?.parentElement
    if (!element || !surface) return

    const gl = element.getContext('webgl', {
      alpha: true,
      antialias: false,
      premultipliedAlpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power'
    })
    if (!gl) {
      propsRef.current.onUnavailable?.()
      return
    }

    const media = matchMedia(
      '(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)'
    )
    let pass: ReturnType<typeof createGlassPass> = null
    let inView = true
    let disposed = false
    let frame = 0
    let previous = 0
    let latestPaint = -Infinity
    let width = element.clientWidth
    let height = element.clientHeight
    let corner = parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0
    let resizeTimer: ReturnType<typeof setTimeout> | undefined
    let trim = true
    // 移除指针跟随边缘发光：静息能量保持 0（零常驻白边、零鼠标手电筒光斑），仅响应外部任务 signal 轻涟漪
    const targetX = 0.5
    const targetY = 1
    let targetEnergy = 0
    let lightX = targetX
    let lightY = targetY
    let energy = 0
    let tone = Number(propsRef.current.lightSurface)
    let originX = 0.5
    let originY = 1
    let rippleStart = -Infinity

    const enabled = () =>
      !disposed &&
      !!pass &&
      propsRef.current.active &&
      !propsRef.current.paused &&
      inView &&
      !document.hidden &&
      !media.matches

    function schedule(): void {
      if (!frame && enabled()) frame = requestAnimationFrame(draw)
    }

    function pause(): void {
      cancelAnimationFrame(frame)
      clearTimeout(resizeTimer)
      frame = 0
      previous = 0
      latestPaint = -Infinity
      rippleStart = -Infinity
      trim = true
      targetEnergy = 0
      energy = 0
      if (gl && !gl.isContextLost()) {
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
      }
    }

    function rippleAgeDone(now: number, start: number): boolean {
      return (now - start) / 680 >= 1
    }

    function draw(now: number): void {
      frame = 0
      if (!pass || !enabled() || width <= 0 || height <= 0) return
      const cur = propsRef.current
      const full = cur.quality === 'full'
      if (!full && now - latestPaint < 31) {
        schedule()
        return
      }
      latestPaint = now
      const ratio = Math.min(window.devicePixelRatio || 1, full ? 1.5 : 0.75)
      const bucket = full ? 128 : 64
      const idealWidth = Math.max(1, Math.ceil((width * ratio) / bucket) * bucket)
      const idealHeight = Math.max(1, Math.ceil((height * ratio) / bucket) * bucket)
      const nextWidth = trim ? idealWidth : Math.max(idealWidth, element!.width)
      const nextHeight = trim ? idealHeight : Math.max(idealHeight, element!.height)
      if (nextWidth !== element!.width) element!.width = nextWidth
      if (nextHeight !== element!.height) element!.height = nextHeight
      trim = false
      if (rippleAgeDone(now, rippleStart) && targetEnergy === 0 && energy < 0.004) {
        energy = 0
        gl!.clearColor(0, 0, 0, 0)
        gl!.clear(gl!.COLOR_BUFFER_BIT)
        previous = 0
        return
      }
      const follow = 1 - Math.exp(-Math.min(previous ? now - previous : 16, 64) / 52)
      lightX += (targetX - lightX) * follow
      lightY += (targetY - lightY) * follow
      energy += (targetEnergy - energy) * follow
      tone += (Number(cur.lightSurface) - tone) * follow
      const rippleAge = Math.min((now - rippleStart) / 680, 1)
      const cornerNow =
        cur.cornerRadius ?? (parseFloat(getComputedStyle(surface!).borderTopLeftRadius) || corner)
      const colors = PALETTE_MAP[cur.palette ?? 'cool']
      pass.draw({
        width,
        height,
        corner: cornerNow,
        lightX,
        lightY,
        energy,
        tone,
        rippleX: originX,
        rippleY: originY,
        rippleAge,
        full,
        tintBase: colors?.base,
        tintRim: colors?.rim
      })
      const remaining =
        Math.abs(targetX - lightX) +
        Math.abs(targetY - lightY) +
        Math.abs(targetEnergy - energy) +
        Math.abs(Number(cur.lightSurface) - tone)
      if (remaining > 0.005 || rippleAge < 1) {
        previous = now
        schedule()
      } else {
        previous = 0
      }
    }

    const sync = () => {
      if (enabled()) schedule()
      else pause()
    }

    const restore = () => {
      if (disposed) return
      pass = createGlassPass(gl)
      if (!pass && !gl.isContextLost()) {
        propsRef.current.onUnavailable?.()
        return
      }
      sync()
    }

    const lost = (event: Event) => {
      event.preventDefault()
      pass = null
      pause()
    }

    const resize = new ResizeObserver(([entry]) => {
      if (!entry) return
      width = entry.contentRect.width
      height = entry.contentRect.height
      if (!enabled()) return
      if (propsRef.current.cornerRadius === undefined) {
        corner = parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0
      }
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        trim = true
        schedule()
      }, 200)
      schedule()
    })

    const intersection = new IntersectionObserver((entries) => {
      inView = entries.at(-1)?.isIntersecting ?? false
      sync()
    })

    runtimeRef.current = {
      sync,
      schedule,
      markTrim: () => {
        trim = true
        schedule()
      },
      onResumeFromPause: () => {
        width = element.clientWidth
        height = element.clientHeight
        trim = true
      },
      triggerRipple: () => {
        if (!enabled()) return
        originX = 0.5
        originY = 1
        rippleStart = performance.now()
        schedule()
      }
    }

    resize.observe(element)
    intersection.observe(element)
    media.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    element.addEventListener('webglcontextlost', lost)
    element.addEventListener('webglcontextrestored', restore)
    restore()

    return () => {
      disposed = true
      runtimeRef.current = null
      pause()
      resize.disconnect()
      intersection.disconnect()
      media.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
      element.removeEventListener('webglcontextlost', lost)
      element.removeEventListener('webglcontextrestored', restore)
      if (!gl.isContextLost()) {
        pass?.dispose()
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
      pass = null
    }
  }, [])

  useEffect(() => {
    const rt = runtimeRef.current
    if (!rt) return
    if (active && !paused && prevPausedRef.current) {
      rt.onResumeFromPause()
    }
    prevPausedRef.current = paused
    rt.sync()
  }, [active, paused])

  useEffect(() => {
    runtimeRef.current?.schedule()
  }, [lightSurface, cornerRadius, palette])

  useEffect(() => {
    runtimeRef.current?.markTrim()
  }, [quality])

  useEffect(() => {
    if (!signal || signal === 'idle') return
    runtimeRef.current?.triggerRipple()
  }, [signal])

  return (
    <canvas
      ref={canvasRef}
      className={`glass-light absolute z-[4] inset-0 block w-full h-full pointer-events-none${className ? ` ${className}` : ''}`}
      style={{ display: active ? undefined : 'none' }}
      aria-hidden="true"
    />
  )
}

export default GlassLight
