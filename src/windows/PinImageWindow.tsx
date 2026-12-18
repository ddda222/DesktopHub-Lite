/**
 * 屏幕贴图悬浮窗口根组件（pin-image-* 窗口）：支持滚轮缩放、透明度循环、置顶、隐私防录屏、复制与双击关闭。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react'
import { LogicalSize, PhysicalPosition } from '@tauri-apps/api/dpi'
import { getCurrentWindow } from '@tauri-apps/api/window'
import Icon from '@/components/Icon'
import { LiquidSurface } from '@/components/liquid-glass'
import { invokeHost, onUiState, readUiState } from '@/lib/desktop/desktop'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import {
  PIN_FRAME_PADDING,
  PIN_MAX_ZOOM,
  PIN_MIN_ZOOM,
  PIN_OPACITY_PRESETS,
  clampPinZoom,
  computeInitialPinZoomPercent,
  computePinWindowSize,
  cyclePinOpacity,
  nextPinZoom,
  type PinOpacityPreset,
} from './pinImageZoom'
import './windows.css'

interface PinImageContent {
  dataUri: string
  width?: number
  height?: number
  name?: string
}

async function renderDataUriToPngBase64(dataUri: string): Promise<string | null> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('图片解码失败'))
      el.src = dataUri
    })
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth || img.width
    canvas.height = img.naturalHeight || img.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0)
    const pngUrl = canvas.toDataURL('image/png')
    const idx = pngUrl.indexOf(',')
    return idx >= 0 ? pngUrl.slice(idx + 1) : null
  } catch {
    return null
  }
}

export function PinImageWindow() {
  const [dataUri, setDataUri] = useState('')
  const [imageName, setImageName] = useState('贴图')
  const [naturalWidth, setNaturalWidth] = useState(0)
  const [naturalHeight, setNaturalHeight] = useState(0)
  const [zoomPercent, setZoomPercent] = useState(100)
  const [opacity, setOpacity] = useState<PinOpacityPreset>(PIN_OPACITY_PRESETS[0])
  const [alwaysOnTop, setAlwaysOnTop] = useState(true)
  const [hovered, setHovered] = useState(false)
  const [copyFeedback, setCopyFeedback] = useState('')
  const [errorText, setErrorText] = useState('')
  const [loading, setLoading] = useState(true)

  const zoomRef = useRef(100)
  const naturalRef = useRef({ w: 0, h: 0 })
  const resizingRef = useRef(false)
  const copyTimerRef = useRef<number | null>(null)

  const showNotice = useCallback((msg: string) => {
    setCopyFeedback(msg)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyFeedback('')
      copyTimerRef.current = null
    }, 1800)
  }, [])

  const privacy = useWindowCapturePrivacy((errMsg) => showNotice(errMsg))

  const applyWindowZoom = useCallback(async (nextZoom: number, keepCenter = false) => {
    const clamped = clampPinZoom(nextZoom)
    zoomRef.current = clamped
    setZoomPercent(clamped)

    const { w, h } = naturalRef.current
    if (!w || !h) return

    const targetSize = computePinWindowSize(w, h, clamped)
    resizingRef.current = true
    try {
      const win = getCurrentWindow()
      if (keepCenter) {
        const [outerPos, outerSize, scale] = await Promise.all([
          win.outerPosition(),
          win.outerSize(),
          win.scaleFactor(),
        ])
        const nextPhysW = Math.round(targetSize.width * scale)
        const nextPhysH = Math.round(targetSize.height * scale)
        const dx = Math.round((outerSize.width - nextPhysW) / 2)
        const dy = Math.round((outerSize.height - nextPhysH) / 2)
        await win.setSize(new LogicalSize(targetSize.width, targetSize.height))
        await win.setPosition(new PhysicalPosition(outerPos.x + dx, outerPos.y + dy))
      } else {
        await win.setSize(new LogicalSize(targetSize.width, targetSize.height))
      }
    } catch {
      // ignore resize errors
    } finally {
      window.setTimeout(() => {
        resizingRef.current = false
      }, 60)
    }
  }, [])

  const handleResetOneToOne = useCallback(() => {
    void applyWindowZoom(100, true)
  }, [applyWindowZoom])

  const handleCycleOpacity = useCallback(() => {
    setOpacity((prev) => cyclePinOpacity(prev))
  }, [])

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTop
    setAlwaysOnTop(next)
    try {
      await getCurrentWindow().setAlwaysOnTop(next)
    } catch {
      setAlwaysOnTop(!next)
    }
  }, [alwaysOnTop])

  const handleCopy = useCallback(async () => {
    if (!dataUri) return
    try {
      await invokeHost('copy_pin_image')
      showNotice('已复制图片')
    } catch {
      const pngBase64 = await renderDataUriToPngBase64(dataUri)
      if (!pngBase64) {
        showNotice('复制失败')
        return
      }
      try {
        await invokeHost('copy_pin_image', { pngBase64 })
        showNotice('已复制图片')
      } catch {
        showNotice('复制失败')
      }
    }
  }, [dataUri, showNotice])

  const handleClose = useCallback(async () => {
    try {
      await getCurrentWindow().close()
    } catch {
      // ignore
    }
  }, [])

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, .pin-toolbar')) return
    void getCurrentWindow().startDragging()
  }, [])

  const handleWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      e.preventDefault()
      if (!naturalRef.current.w || !naturalRef.current.h) return
      const direction = e.deltaY < 0 ? 1 : -1
      const targetZoom = nextPinZoom(zoomRef.current, direction)
      if (targetZoom === zoomRef.current) return
      void applyWindowZoom(targetZoom, true)
    },
    [applyWindowZoom],
  )

  useEffect(() => {
    document.documentElement.dataset.theme = 'light'
    let active = true
    let offUi: (() => void) | null = null
    let offResized: (() => void) | null = null

    void readUiState().then((ui) => {
      if (!active) return
      document.documentElement.dataset.theme = 'light'
      privacy.syncGlobalFromUi(ui)
    })

    void onUiState((ui) => {
      if (!active) return
      document.documentElement.dataset.theme = 'light'
      privacy.syncGlobalFromUi(ui)
    }).then((unsub) => {
      if (!active) unsub()
      else offUi = unsub
    })

    void privacy.refreshPrivacy()

    const win = getCurrentWindow()
    void win
      .onResized(({ payload }) => {
        if (resizingRef.current) return
        const { w } = naturalRef.current
        if (!w) return
        void win.scaleFactor().then((scale) => {
          const logicalW = payload.width / (scale || 1)
          const usableW = Math.max(24, logicalW - PIN_FRAME_PADDING * 2)
          const derived = clampPinZoom((usableW / w) * 100)
          zoomRef.current = derived
          setZoomPercent(derived)
        })
      })
      .then((unsub) => {
        if (!active) unsub()
        else offResized = unsub
      })

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void handleClose()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        void handleCopy()
      } else if (e.key === '1' || e.key === '0') {
        e.preventDefault()
        handleResetOneToOne()
      }
    }
    window.addEventListener('keydown', onKeyDown)

    void invokeHost<PinImageContent>('get_pin_image_content')
      .then((content) => {
        if (!active) return
        if (!content?.dataUri) {
          setErrorText('未找到贴图内容')
          setLoading(false)
          return
        }
        setDataUri(content.dataUri)
        setImageName(content.name || '贴图')
        if (content.width && content.height) {
          naturalRef.current = { w: content.width, h: content.height }
          setNaturalWidth(content.width)
          setNaturalHeight(content.height)
          const initZoom = computeInitialPinZoomPercent(window.innerWidth, window.innerHeight, content.width, content.height)
          zoomRef.current = initZoom
          setZoomPercent(initZoom)
        }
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
      offResized?.()
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [handleClose, handleCopy, handleResetOneToOne, privacy])

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    const nw = img.naturalWidth || 0
    const nh = img.naturalHeight || 0
    if (nw > 0 && nh > 0 && (!naturalRef.current.w || !naturalRef.current.h)) {
      naturalRef.current = { w: nw, h: nh }
      setNaturalWidth(nw)
      setNaturalHeight(nh)
      const initZoom = computeInitialPinZoomPercent(window.innerWidth, window.innerHeight, nw, nh)
      void applyWindowZoom(initZoom, false)
    }
  }

  const pinToolBtnCls =
    'pin-tool-btn inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-chip border border-transparent bg-transparent text-ink-2 text-xs font-semibold tabular-nums cursor-pointer hover:enabled:bg-[var(--hover)] hover:enabled:text-ink'

  return (
    <div
      className={`pin-root w-screen h-screen p-2 box-border bg-transparent select-none overflow-hidden${hovered ? ' is-hovered' : ''}`}
      style={{ opacity: opacity / 100 }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={handlePointerDown}
      onWheel={handleWheel}
      onDoubleClick={() => void handleClose()}
    >
      <LiquidSurface variant="card" className="pin-frame relative w-full h-full flex items-center justify-center rounded-card overflow-hidden cursor-grab active:cursor-grabbing">
        {loading ? (
          <div className="pin-empty p-4 text-sm text-ink-2 text-center">正在加载贴图…</div>
        ) : errorText ? (
          <div className="pin-empty is-error p-4 text-sm text-danger text-center">{errorText}</div>
        ) : (
          <img
            className="pin-image w-full h-full object-contain block pointer-events-none"
            src={dataUri}
            alt={imageName}
            draggable={false}
            onLoad={handleImageLoad}
          />
        )}

        <LiquidSurface
          variant="pill"
          className={`pin-toolbar absolute top-2 right-2 inline-flex items-center gap-1 p-1 rounded-full transition-[opacity,transform] duration-[160ms] ease-out ${
            hovered ? 'is-visible opacity-100 pointer-events-auto translate-y-0' : 'opacity-0 pointer-events-none -translate-y-1'
          }`}
        >
          <button
            type="button"
            className={
              alwaysOnTop
                ? 'pin-tool-btn is-active inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-chip border border-transparent bg-accent-weak text-accent text-xs font-semibold tabular-nums cursor-pointer'
                : pinToolBtnCls
            }
            title={alwaysOnTop ? '取消置顶' : '窗口置顶'}
            aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
            onClick={() => void handleToggleAlwaysOnTop()}
          >
            <Icon name="pin" size={12} />
          </button>

          <button
            type="button"
            className={pinToolBtnCls}
            title={`切换不透明度（当前 ${opacity}%）`}
            onClick={handleCycleOpacity}
          >
            {opacity}%
          </button>

          <button
            type="button"
            className={pinToolBtnCls}
            title={`缩放 ${zoomPercent}%（范围 ${PIN_MIN_ZOOM}%–${PIN_MAX_ZOOM}%，点击恢复 1:1）`}
            onClick={handleResetOneToOne}
          >
            {zoomPercent}%
          </button>

          <button
            type="button"
            className={pinToolBtnCls}
            title="复制图片 (Ctrl+C)"
            aria-label="复制图片"
            onClick={() => void handleCopy()}
          >
            <Icon name="copy" size={12} />
          </button>

          <button
            type="button"
            className={
              privacy.effectiveHidden
                ? 'pin-tool-btn is-privacy-on inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-chip border border-transparent bg-[color-mix(in_srgb,var(--success)_16%,transparent)] text-success text-xs font-semibold tabular-nums cursor-pointer'
                : pinToolBtnCls
            }
            title={privacy.privacyTitle}
            aria-label={privacy.privacyAriaLabel}
            disabled={privacy.togglingPrivacy}
            onClick={() => void privacy.togglePrivacy()}
          >
            <Icon name={privacy.effectiveHidden ? 'eye-off' : 'eye'} size={12} />
          </button>

          <button
            type="button"
            className="pin-tool-btn is-close inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-chip border border-transparent bg-transparent text-ink-2 text-xs font-semibold tabular-nums cursor-pointer hover:bg-danger hover:text-white"
            title="关闭贴图 (Esc / 双击)"
            aria-label="关闭贴图"
            onClick={() => void handleClose()}
          >
            <Icon name="close" size={12} />
          </button>
        </LiquidSurface>

        {copyFeedback && (
          <div
            className="pin-toast absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-[rgba(15,23,42,0.84)] text-white text-xs font-medium pointer-events-none"
            role="status"
          >
            {copyFeedback}
          </div>
        )}

        {naturalWidth > 0 && naturalHeight > 0 && hovered && (
          <div className="pin-meta-pill lg-glass-chip absolute bottom-2 left-2 px-[7px] py-0.5 rounded-full text-ink-2 text-2xs font-semibold tabular-nums pointer-events-none">
            {naturalWidth} × {naturalHeight}
          </div>
        )}
      </LiquidSurface>
    </div>
  )
}

export default PinImageWindow
