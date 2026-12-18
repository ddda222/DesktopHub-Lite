import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

export interface DesktopGlassBackdropProps {
  /** 是否启用实时桌面穿透采样（仅建议在透明主窗口可见时开启） */
  enabled?: boolean
  /** 采样间隔（毫秒），默认 200ms 兼顾流畅度与低功耗 */
  intervalMs?: number
  className?: string
}

const HEADER_BYTES = 28

/**
 * 透明悬浮窗（灵动岛）的桌面折射桥接层：
 * 1. 直接复用 src-tauri/src/crystal_backdrop.rs 的 Windows Magnification API 穿透抓帧命令；
 * 2. 精确贴合 `.island` 实际几何矩形绘制（零外溢，不遮挡透明窗外区域），并以满不透明度供官方 WebGL2
 *    `dom-snapshot.ts` 实时采样折射真实 Windows 桌面像素；
 * 3. 窗口隐藏、收起贴边或抓帧不可用时自动停机并隐藏画布，保持零 CPU 占用与无闪烁降级。
 */
export function DesktopGlassBackdrop({
  enabled = true,
  intervalMs = 200,
  className = ''
}: DesktopGlassBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [hasFrame, setHasFrame] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setHasFrame(false)
      return
    }
    let cancelled = false
    let timer: number | null = null
    let inFlight = false
    let forceNext = true

    const syncCanvasRect = (): DOMRect | null => {
      const canvas = canvasRef.current
      if (!canvas) return null
      const host = document.querySelector<HTMLElement>('.island')
      if (!host || host.classList.contains('tucked')) {
        canvas.style.opacity = '0'
        return null
      }
      const rect = host.getBoundingClientRect()
      if (rect.width < 12 || rect.height < 12) {
        canvas.style.opacity = '0'
        return null
      }
      canvas.style.left = `${rect.left}px`
      canvas.style.top = `${rect.top}px`
      canvas.style.width = `${rect.width}px`
      canvas.style.height = `${rect.height}px`
      canvas.style.borderRadius = host.classList.contains('expanded') ? '14px' : '24px'
      return rect
    }

    const startCapture = async () => {
      try {
        await invoke<boolean>('set_crystal_backdrop_capture', { enabled: true })
      } catch {
        return
      }

      const tick = async () => {
        if (cancelled || inFlight || document.hidden) return
        const canvas = canvasRef.current
        if (!canvas) return
        const rect = syncCanvasRect()
        if (!rect) return
        inFlight = true
        try {
          const raw = await invoke<ArrayBuffer | Uint8Array | number[]>('capture_crystal_backdrop', {
            req: {
              x: rect.left,
              y: rect.top,
              width: rect.width,
              height: rect.height,
              padPx: 16,
              maxEdge: 480,
              force: forceNext
            }
          })
          forceNext = false
          const bytes =
            raw instanceof ArrayBuffer
              ? new Uint8Array(raw)
              : raw instanceof Uint8Array
                ? raw
                : Array.isArray(raw)
                  ? new Uint8Array(raw)
                  : null
          if (!bytes || bytes.byteLength < HEADER_BYTES) return
          const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES)
          const width = view.getUint32(0, true)
          const height = view.getUint32(4, true)
          const changed = view.getUint32(8, true)
          if (!changed || width === 0 || height === 0) return
          const expected = HEADER_BYTES + width * height * 4
          if (bytes.byteLength < expected) return
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width
            canvas.height = height
          }
          const ctx = canvas.getContext('2d')
          if (!ctx) return
          const rgba = new Uint8ClampedArray(bytes.subarray(HEADER_BYTES, expected))
          ctx.putImageData(new ImageData(rgba, width, height), 0, 0)
          canvas.style.opacity = '1'
          if (!cancelled) setHasFrame(true)
        } catch {
          // 忽略偶发抓帧失败，保留上一帧
        } finally {
          inFlight = false
        }
      }

      void tick()
      timer = window.setInterval(() => {
        void tick()
      }, Math.max(120, intervalMs))
    }

    void startCapture()

    return () => {
      cancelled = true
      if (timer !== null) window.clearInterval(timer)
      void invoke<boolean>('set_crystal_backdrop_capture', { enabled: false }).catch(() => {})
    }
  }, [enabled, intervalMs])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none fixed select-none ${className}`}
      style={{
        zIndex: -1,
        opacity: hasFrame ? 1 : 0,
        transition: 'opacity 160ms ease'
      }}
    />
  )
}

export default DesktopGlassBackdrop
