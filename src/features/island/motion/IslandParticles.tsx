import { useEffect, useRef } from 'react'
import type { IslandCue } from './useIslandEffects'
import { createMotes, FLOW_HEIGHT, flowDuration, paintFlow, type FlowPointer } from './particleFlow'
import './motion.css'

export interface IslandParticlesProps {
  cue: IslandCue | null
  active: boolean
  dark?: boolean
  quality: 'full' | 'low'
  motion?: string
}

export function IslandParticles({
  cue,
  active,
  dark = false,
  quality,
  motion
}: IslandParticlesProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null)
  const frameRef = useRef(0)
  const lastSequenceRef = useRef<number | null>(null)
  const interactionRef = useRef<AbortController | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const widthRef = useRef(1)
  const activeRef = useRef(active)
  const darkRef = useRef(dark)
  const qualityRef = useRef(quality)
  const motionRef = useRef(motion)

  activeRef.current = active
  darkRef.current = dark
  qualityRef.current = quality
  motionRef.current = motion

  const stop = () => {
    cancelAnimationFrame(frameRef.current)
    frameRef.current = 0
    interactionRef.current?.abort()
    interactionRef.current = null
    observerRef.current?.disconnect()
    observerRef.current = null
    const surface = canvasRef.current
    const ctx = ctxRef.current
    if (ctx && surface) {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, surface.width, surface.height)
    }
  }

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
      const surface = canvasRef.current
      if (surface) {
        surface.width = 1
        surface.height = 1
      }
      ctxRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!active) {
      stop()
    }
  }, [active])

  useEffect(() => {
    if (!cue) {
      stop()
      return
    }
    const surface = canvasRef.current
    const host = surface?.parentElement
    if (!surface || !host || !activeRef.current || document.hidden || cue.sequence === lastSequenceRef.current) {
      return
    }

    stop()
    lastSequenceRef.current = cue.sequence
    const context = (ctxRef.current ??= surface.getContext('2d', { alpha: true }))
    if (!context) return

    const low = qualityRef.current === 'low'
    const density = low ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)
    const bufferWidth = low ? 384 : 768
    const bufferHeight = Math.ceil(FLOW_HEIGHT * density)
    if (surface.width !== bufferWidth) surface.width = bufferWidth
    if (surface.height !== bufferHeight) surface.height = bufferHeight
    widthRef.current = Math.max(1, surface.clientWidth)

    const observer = new ResizeObserver(entries => {
      if (entries[0]) {
        widthRef.current = Math.max(1, entries[0].contentRect.width)
      }
    })
    observer.observe(surface)
    observerRef.current = observer

    const motes = createMotes(cue.kind, low)
    const particleColor = getComputedStyle(surface).getPropertyValue('--particle-color').trim()
    const started = performance.now()
    let previous = started
    let pointer: FlowPointer | null = null
    let event: PointerEvent | null = null

    const interaction = new AbortController()
    interactionRef.current = interaction
    const options: AddEventListenerOptions = { passive: true, capture: true, signal: interaction.signal }
    const track = (next: PointerEvent) => {
      if (next.isPrimary) event = next
    }
    const leave = () => {
      event = null
      pointer = null
    }
    host.addEventListener('pointermove', track, options)
    host.addEventListener('pointerdown', track, options)
    host.addEventListener('pointerup', track, options)
    host.addEventListener('pointerleave', leave, { passive: true, signal: interaction.signal })
    host.addEventListener('pointercancel', leave, options)

    const render = (now: number) => {
      const progress = (now - started) / flowDuration[cue.kind]
      if (!activeRef.current || document.hidden || progress >= 1) {
        stop()
        return
      }
      if (!low || now - previous >= 30 || previous === started) {
        if (event) {
          const box = surface.getBoundingClientRect()
          pointer = {
            x: event.clientX - box.left,
            y: event.clientY - box.top,
            pressed: Boolean(event.buttons & 1)
          }
          event = null
        }
        context.setTransform(bufferWidth / widthRef.current, 0, 0, density, 0, 0)
        paintFlow(
          context,
          motes,
          cue.kind,
          Math.max(0, progress),
          widthRef.current,
          Math.min(0.05, (now - previous) / 1000),
          pointer,
          darkRef.current,
          particleColor,
          motionRef.current
        )
        previous = now
      }
      frameRef.current = requestAnimationFrame(render)
    }

    frameRef.current = requestAnimationFrame(render)
  }, [cue])

  return (
    <canvas
      ref={canvasRef}
      className="island-particles pointer-events-none absolute inset-x-0 top-0 z-[6] h-[44px] w-full"
      width={1}
      height={1}
      aria-hidden="true"
    />
  )
}

export default IslandParticles
