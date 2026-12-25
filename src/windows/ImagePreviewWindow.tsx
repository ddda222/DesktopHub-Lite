/**
 * 独立图片预览窗口根组件（image-preview-* 窗口）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi'
import { getCurrentWindow } from '@tauri-apps/api/window'
import Icon from '@/components/Icon'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import { invokeHost, onUiState, readUiState } from '@/lib/desktop/desktop'
import { initThemeCustomVarsSync, syncThemeCustomVarsForTheme } from '@/lib/themeCustomVars'
import { normalizeThemeMode } from '@/lib/themes'
import './windows.css'

interface ImagePreviewContent {
  dataUri: string
  name: string
}

const MIN_ZOOM = 1
const MAX_ZOOM = 400
const ZOOM_STEP = 25
// 精确覆盖外层 p-1.5(12px) + LiquidSurface 边框(2px) + stage p-3(24px) + 4px 舍入余量，避免 100% 适应时出现多余滚动条。
const STAGE_CHROME_PAD = 42

function clampZoom(v: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(v)))
}

export function ImagePreviewWindow() {
  const [dataUri, setDataUri] = useState('')
  const [name, setName] = useState('图片预览')
  const [naturalWidth, setNaturalWidth] = useState(0)
  const [naturalHeight, setNaturalHeight] = useState(0)
  const [zoomPercent, setZoomPercent] = useState(100)
  const [pinned, setPinned] = useState(false)
  const [loading, setLoading] = useState(true)
  const [errorText, setErrorText] = useState('')

  const chromeRef = useRef<HTMLElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const zoomPercentRef = useRef(zoomPercent)
  zoomPercentRef.current = zoomPercent
  const applyZoomRef = useRef<(next: number) => void>(() => {})

  const syncTheme = useCallback((theme?: string | null) => {
    const nextTheme = normalizeThemeMode(theme)
    document.documentElement.dataset.theme = nextTheme
    syncThemeCustomVarsForTheme(nextTheme)
  }, [])

  const syncReducedMotion = useCallback((reduced?: boolean) => {
    if (typeof reduced === 'boolean') {
      document.documentElement.dataset.reducedMotion = reduced ? '1' : '0'
    }
  }, [])

  const resizeTo = useCallback(async (targetW: number, targetH: number) => {
    try {
      const win = getCurrentWindow()
      const chromeH = chromeRef.current?.offsetHeight ?? 40
      const screenAvailW = Math.max(360, window.screen?.availWidth ?? 1440)
      const screenAvailH = Math.max(280, window.screen?.availHeight ?? 900)
      const availW = Math.max(360, Math.floor(screenAvailW * 0.92))
      const availH = Math.max(280, Math.floor(screenAvailH * 0.9))
      const width = Math.max(320, Math.min(availW, Math.round(targetW)))
      const height = Math.max(240, Math.min(availH, Math.round(targetH + chromeH)))
      // 记录缩放前窗口逻辑中心，缩放后保持中心锚定，避免向右下角漂移。
      const [scale, pos, size] = await Promise.all([
        win.scaleFactor(),
        win.outerPosition(),
        win.outerSize(),
      ])
      const safeScale = scale > 0 ? scale : 1
      const cx = (pos.x + size.width / 2) / safeScale
      const cy = (pos.y + size.height / 2) / safeScale
      await win.setSize(new LogicalSize(width, height))
      const nextX = Math.max(8, Math.min(screenAvailW - width - 8, Math.round(cx - width / 2)))
      const nextY = Math.max(8, Math.min(screenAvailH - height - 8, Math.round(cy - height / 2)))
      await win.setPosition(new LogicalPosition(nextX, nextY))
    } catch {
      // 忽略窗口缩放或定位竞态错误
    }
  }, [])

  const fitScreen = useCallback(() => {
    if (!naturalWidth || !naturalHeight) return
    const availW = Math.max(360, Math.floor((window.screen?.availWidth ?? 1440) * 0.84))
    const availH = Math.max(260, Math.floor((window.screen?.availHeight ?? 900) * 0.82))
    const chromeH = chromeRef.current?.offsetHeight ?? 40
    const ratio = Math.min(
      1,
      (availW - STAGE_CHROME_PAD) / naturalWidth,
      (availH - chromeH - STAGE_CHROME_PAD) / naturalHeight,
    )
    const nextZoom = clampZoom(ratio * 100)
    setZoomPercent(nextZoom)
    const scaledW = Math.round((naturalWidth * nextZoom) / 100)
    const scaledH = Math.round((naturalHeight * nextZoom) / 100)
    void resizeTo(scaledW + STAGE_CHROME_PAD, scaledH + STAGE_CHROME_PAD)
  }, [naturalHeight, naturalWidth, resizeTo])

  const applyZoom = useCallback(
    (next: number) => {
      const clamped = clampZoom(next)
      setZoomPercent(clamped)
      if (naturalWidth > 0 && naturalHeight > 0) {
        const scaledW = Math.round((naturalWidth * clamped) / 100)
        const scaledH = Math.round((naturalHeight * clamped) / 100)
        void resizeTo(scaledW + STAGE_CHROME_PAD, scaledH + STAGE_CHROME_PAD)
      }
    },
    [naturalHeight, naturalWidth, resizeTo],
  )
  applyZoomRef.current = applyZoom

  const handleTogglePin = useCallback(async () => {
    const nextPinned = !pinned
    setPinned(nextPinned)
    try {
      await invokeHost('pin_image_preview', { pinned: nextPinned })
    } catch {
      setPinned(!nextPinned)
    }
  }, [pinned])

  const handleClose = useCallback(async () => {
    try {
      await getCurrentWindow().close()
    } catch {
      // ignore
    }
  }, [])

  const handleStartDrag = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, a')) return
    void getCurrentWindow().startDragging()
  }, [])

  useEffect(() => {
    syncTheme()
    initThemeCustomVarsSync()
    let active = true
    let offUi: (() => void) | null = null

    void readUiState().then((ui) => {
      if (!active) return
      syncTheme(ui?.theme)
      syncReducedMotion(ui?.islandReducedMotion)
    })

    void onUiState((ui) => {
      if (!active) return
      syncTheme(ui?.theme)
      syncReducedMotion(ui?.islandReducedMotion)
    }).then((unsub) => {
      if (!active) unsub()
      else offUi = unsub
    })

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void handleClose()
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        applyZoomRef.current(zoomPercentRef.current + ZOOM_STEP)
      } else if (e.key === '-') {
        e.preventDefault()
        applyZoomRef.current(zoomPercentRef.current - ZOOM_STEP)
      } else if (e.key === '0') {
        e.preventDefault()
        applyZoomRef.current(100)
      }
    }
    window.addEventListener('keydown', onKeyDown)

    void invokeHost<ImagePreviewContent>('image_preview_content')
      .then((content) => {
        if (!active) return
        setDataUri(content?.dataUri ?? '')
        setName(content?.name || '图片预览')
        setLoading(false)
      })
      .catch((err) => {
        if (!active) return
        setErrorText(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })

    return () => {
      active = false
      window.removeEventListener('keydown', onKeyDown)
      offUi?.()
    }
  }, [handleClose, syncReducedMotion, syncTheme])

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    const nw = img.naturalWidth || 0
    const nh = img.naturalHeight || 0
    setNaturalWidth(nw)
    setNaturalHeight(nh)
    if (nw > 0 && nh > 0) {
      const availW = Math.max(360, Math.floor((window.screen?.availWidth ?? 1440) * 0.84))
      const availH = Math.max(260, Math.floor((window.screen?.availHeight ?? 900) * 0.82))
      const chromeH = chromeRef.current?.offsetHeight ?? 40
      const ratio = Math.min(
        1,
        (availW - STAGE_CHROME_PAD) / nw,
        (availH - chromeH - STAGE_CHROME_PAD) / nh,
      )
      const initialZoom = clampZoom(ratio * 100)
      setZoomPercent(initialZoom)
      void resizeTo(
        Math.round((nw * initialZoom) / 100) + STAGE_CHROME_PAD,
        Math.round((nh * initialZoom) / 100) + STAGE_CHROME_PAD,
      )
    }
  }

  const displayWidth = naturalWidth > 0 ? Math.round((naturalWidth * zoomPercent) / 100) : undefined
  const displayHeight = naturalHeight > 0 ? Math.round((naturalHeight * zoomPercent) / 100) : undefined

  const imgBtnCls =
    'imgprev-btn lg-glass-chip inline-flex items-center justify-center min-w-[26px] h-[26px] px-[7px] rounded-chip text-ink-2 text-sm font-medium cursor-pointer transition-colors duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--hover)] hover:text-ink'

  return (
    <div className="imgprev-root relative flex flex-col w-screen h-screen bg-transparent text-ink p-1.5 box-border overflow-hidden">
      <LiquidAmbientBackdrop intensity="vivid" inset={6} radius={18} />
      <LiquidSurface
        variant="shell"
        className="relative z-10 flex flex-col flex-1 min-h-0 w-full rounded-[18px] overflow-hidden"
      >
      <header
        ref={chromeRef}
        className="imgprev-chrome lg-glass-panel shrink-0 flex items-center justify-between gap-2 h-10 pr-2 pl-3 border-x-0 border-t-0 border-b border-line select-none"
        onPointerDown={handleStartDrag}
      >
        <div className="imgprev-title-group flex items-center gap-2 min-w-0 flex-1">
          <span className="imgprev-title text-base font-semibold text-ink truncate" title={name}>
            {name}
          </span>
          {naturalWidth > 0 && naturalHeight > 0 && (
            <span className="imgprev-dims shrink-0 text-xs text-ink-3 tabular-nums">
              {naturalWidth} × {naturalHeight}
            </span>
          )}
        </div>

        <div className="imgprev-controls shrink-0 inline-flex items-center gap-1">
          <button
            type="button"
            className={imgBtnCls}
            title="缩小 (-)"
            aria-label="缩小"
            onClick={() => applyZoom(zoomPercent - ZOOM_STEP)}
          >
            −
          </button>
          <span className="imgprev-zoom-label min-w-[42px] text-center text-xs font-semibold text-ink-2 tabular-nums">
            {zoomPercent}%
          </span>
          <button
            type="button"
            className={imgBtnCls}
            title="放大 (+)"
            aria-label="放大"
            onClick={() => applyZoom(zoomPercent + ZOOM_STEP)}
          >
            +
          </button>
          <button
            type="button"
            className={imgBtnCls}
            title="原始尺寸 (0)"
            onClick={() => applyZoom(100)}
          >
            1:1
          </button>
          <button
            type="button"
            className={imgBtnCls}
            title="适应屏幕"
            onClick={fitScreen}
          >
            适应
          </button>
          <button
            type="button"
            className={
              pinned
                ? 'imgprev-btn is-active inline-flex items-center justify-center min-w-[26px] h-[26px] px-[7px] rounded-chip border border-accent bg-accent text-accent-text text-sm font-medium cursor-pointer transition-colors duration-[var(--dur-fast)] ease-[var(--ease)]'
                : imgBtnCls
            }
            title={pinned ? '取消置顶' : '窗口置顶'}
            aria-label={pinned ? '取消置顶' : '窗口置顶'}
            onClick={() => void handleTogglePin()}
          >
            <Icon name="pin" size={13} />
          </button>
          <button
            type="button"
            className="imgprev-btn imgprev-close inline-flex items-center justify-center min-w-[26px] h-[26px] px-[7px] rounded-chip border border-line bg-surface text-ink-2 text-sm font-medium cursor-pointer transition-colors duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--danger-solid)] hover:border-[var(--danger-solid)] hover:text-[var(--danger-solid-text)]"
            title="关闭 (Esc)"
            aria-label="关闭窗口"
            onClick={() => void handleClose()}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      </header>

      <div ref={stageRef} className="imgprev-stage scroll-y flex-1 min-h-0 grid place-items-center p-3 overflow-auto bg-transparent">
        {loading ? (
          <div className="imgprev-status text-base text-ink-2">正在加载图片…</div>
        ) : errorText ? (
          <div className="imgprev-status is-error text-base text-danger">{errorText}</div>
        ) : dataUri ? (
          <img
            className="imgprev-image block max-w-none rounded-chip shadow-[0_4px_18px_rgba(0,0,0,0.1)] select-none"
            src={dataUri}
            alt={name}
            draggable={false}
            style={{
              width: displayWidth ? `${displayWidth}px` : undefined,
              height: displayHeight ? `${displayHeight}px` : undefined,
            }}
            onLoad={handleImageLoad}
          />
        ) : (
          <div className="imgprev-status text-base text-ink-2">暂无可预览图片</div>
        )}
      </div>
      </LiquidSurface>
    </div>
  )
}

export default ImagePreviewWindow
