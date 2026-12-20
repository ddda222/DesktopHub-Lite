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
  intervalMs = 120,
  className = ''
}: DesktopGlassBackdropProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null)
  const hasFrameRef = useRef(false)
  const [hasFrame, setHasFrame] = useState(false)

  const markFrame = (next: boolean) => {
    if (hasFrameRef.current === next) return
    hasFrameRef.current = next
    setHasFrame(next)
  }

  useEffect(() => {
    if (!enabled) {
      if (hasFrameRef.current) {
        hasFrameRef.current = false
        setHasFrame(false)
      }
      return
    }
    let cancelled = false
    let timer: number | null = null
    let rafId: number | null = null
    let inFlight = false
    let forceNext = true
    // 复用帧缓冲，避免每 200ms 分配一份整帧 Uint8ClampedArray / ImageData 引起 GC 抖动
    let scratch: Uint8ClampedArray<ArrayBuffer> | null = null

    const syncCanvasRect = (): DOMRect | null => {
      const wrap = wrapRef.current
      if (!wrap) return null
      const host = document.querySelector<HTMLElement>('.island')
      if (!host || host.classList.contains('tucked')) {
        wrap.style.opacity = '0'
        markFrame(false)
        return null
      }
      const rect = host.getBoundingClientRect()
      if (rect.width < 12 || rect.height < 12) {
        wrap.style.opacity = '0'
        markFrame(false)
        return null
      }
      wrap.style.left = `${rect.left}px`
      wrap.style.top = `${rect.top}px`
      wrap.style.width = `${rect.width}px`
      wrap.style.height = `${rect.height}px`

      // 严格按灵动岛实际外轮廓裁切：
      // - notch 贴顶形态复用 LiquidSkin 单路径 .skin-fill（消除侧边多出一层圆角矩形玻璃反射与顶耳方角外溢）
      // - split 分离形态同步母舰或展开态卡片轮廓
      // - floating 悬浮形态使用匹配圆角
      if (host.classList.contains('shape-notch')) {
        const skinFill =
          host.querySelector<SVGPathElement>(':scope > .liquid-skin .skin-fill') ??
          host.querySelector<SVGPathElement>('.liquid-skin .skin-fill')
        const pathD = skinFill?.getAttribute('d')?.trim()
        if (pathD) {
          wrap.style.clipPath = `path("${pathD}")`
          wrap.style.borderRadius = '0px'
        } else {
          wrap.style.clipPath = 'none'
          wrap.style.borderRadius = host.classList.contains('expanded') ? '24px' : '16px'
        }
      } else if (host.classList.contains('shape-split')) {
        const isExpandedSplit = host.classList.contains('has-split-card')
        if (isExpandedSplit) {
          const card = host.querySelector<HTMLElement>('.island-body-shell.is-split-card')
          const cardRect = card?.getBoundingClientRect()
          if (cardRect && cardRect.width > 12) {
            const insetL = Math.max(0, cardRect.left - rect.left)
            const insetR = Math.max(0, rect.right - cardRect.right)
            wrap.style.clipPath = `inset(0px ${insetR}px 0px ${insetL}px round 20px)`
            wrap.style.borderRadius = '0px'
          } else {
            wrap.style.clipPath = 'none'
            wrap.style.borderRadius = '20px'
          }
        } else {
          const skinFill = host.querySelector<SVGPathElement>(
            '.island-top-shell > .liquid-skin .skin-fill'
          )
          const pathD = skinFill?.getAttribute('d')?.trim()
          if (pathD) {
            wrap.style.clipPath = `path("${pathD}")`
            wrap.style.borderRadius = '0px'
          } else {
            wrap.style.clipPath = 'none'
            wrap.style.borderRadius = '16px'
          }
        }
      } else {
        wrap.style.clipPath = 'none'
        wrap.style.borderRadius = host.classList.contains('expanded') ? '20px' : '24px'
      }
      return rect
    }

    const scheduleSync = () => {
      if (cancelled || rafId !== null) return
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        if (!cancelled) syncCanvasRect()
      })
    }

    let resizeObserver: ResizeObserver | null = null
    let mutationObserver: MutationObserver | null = null
    const hostEl = document.querySelector<HTMLElement>('.island')
    if (hostEl) {
      resizeObserver = new ResizeObserver(scheduleSync)
      resizeObserver.observe(hostEl)
      mutationObserver = new MutationObserver(scheduleSync)
      mutationObserver.observe(hostEl, {
        attributes: true,
        attributeFilter: ['class', 'style', 'd'],
        subtree: true
      })
    }

    const startCapture = async () => {
      try {
        await invoke<boolean>('set_crystal_backdrop_capture', { enabled: true })
      } catch {
        return
      }
      if (cancelled) {
        // 启动请求返回前组件已卸载/停用：立即关掉原生抓帧，避免残留开启
        void invoke<boolean>('set_crystal_backdrop_capture', { enabled: false }).catch(() => {})
        return
      }

      const tick = async () => {
        if (cancelled || inFlight || document.hidden) return
        const canvas = canvasRef.current
        const wrap = wrapRef.current
        if (!canvas || !wrap) return
        const hitArea = document.querySelector<HTMLElement>('.island-hit-area')
        if (hitArea?.classList.contains('moving')) {
          forceNext = true
          return
        }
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
              maxEdge: 420,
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
          const ctx = ctxRef.current ?? (ctxRef.current = canvas.getContext('2d'))
          if (!ctx) return
          const pixelBytes = width * height * 4
          if (!scratch || scratch.length !== pixelBytes) {
            scratch = new Uint8ClampedArray(pixelBytes)
          }
          scratch.set(bytes.subarray(HEADER_BYTES, expected))
          ctx.putImageData(new ImageData(scratch, width, height), 0, 0)

          // 快速网格采样平均亮度，实时同步桌面底色深浅（带迟滞防抖，避免明暗边界闪烁）
          const cols = Math.min(12, width)
          const rows = Math.min(8, height)
          let lumSum = 0
          let lumCount = 0
          for (let ry = 0; ry < rows; ry++) {
            const py = Math.min(height - 1, Math.floor(((ry + 0.5) * height) / rows))
            for (let rx = 0; rx < cols; rx++) {
              const px = Math.min(width - 1, Math.floor(((rx + 0.5) * width) / cols))
              const idx = (py * width + px) * 4
              lumSum +=
                (0.2126 * scratch[idx] + 0.7152 * scratch[idx + 1] + 0.0722 * scratch[idx + 2]) /
                255
              lumCount++
            }
          }
          let toneChanged = false
          if (lumCount > 0) {
            const avgLum = lumSum / lumCount
            const prevTone =
              (document.documentElement.dataset.desktopTargetTone as 'dark' | 'light' | undefined) ??
              (document.documentElement.dataset.desktopTone as 'dark' | 'light' | undefined)
            const nextTone: 'dark' | 'light' =
              prevTone === 'dark'
                ? avgLum > 0.54
                  ? 'light'
                  : 'dark'
                : prevTone === 'light'
                  ? avgLum < 0.44
                    ? 'dark'
                    : 'light'
                  : avgLum < 0.48
                    ? 'dark'
                    : 'light'
            if (prevTone !== nextTone) {
              toneChanged = true
              document.documentElement.dataset.desktopTargetTone = nextTone
              if (!document.documentElement.dataset.desktopTone) {
                document.documentElement.dataset.desktopTone = nextTone
              }
              window.dispatchEvent(new CustomEvent('desktop-backdrop-tone', { detail: nextTone }))
            }
          }

          wrap.style.opacity = '1'
          if (!cancelled) markFrame(true)

          // 若未发生明暗切换，直接唤醒 WebGL2 重绘 1 帧；若发生明暗切换，交给 IslandEntry 的 220ms 缓动循环同步驱动，避免首帧旧 tint 闪烁
          if (!toneChanged) {
            for (const glassHost of document.querySelectorAll<HTMLElement>('.island-glass-host')) {
              glassHost.dispatchEvent(new Event('glass-measure'))
            }
          }
        } catch {
          // 忽略偶发抓帧失败，保留上一帧
        } finally {
          inFlight = false
        }
      }

      void tick()
      timer = window.setInterval(() => {
        void tick()
      }, Math.max(100, intervalMs))
    }

    void startCapture()

    return () => {
      cancelled = true
      if (timer !== null) window.clearInterval(timer)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      delete document.documentElement.dataset.desktopTone
      delete document.documentElement.dataset.desktopTargetTone
      void invoke<boolean>('set_crystal_backdrop_capture', { enabled: false }).catch(() => {})
    }
    // markFrame 仅操作 ref 与稳定 setState，无需进入依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, intervalMs])

  return (
    <div
      ref={wrapRef}
      aria-hidden="true"
      className={`pointer-events-none fixed overflow-hidden select-none ${className}`}
      style={{
        zIndex: -1,
        opacity: hasFrame ? 1 : 0,
        transition: 'opacity 160ms ease'
      }}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  )
}

export default DesktopGlassBackdrop
