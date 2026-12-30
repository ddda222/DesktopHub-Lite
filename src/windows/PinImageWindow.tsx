/**
 * 屏幕贴图悬浮窗口根组件（pin-image-* 窗口）：支持滚轮缩放、透明度循环、置顶、隐私防录屏、复制与双击关闭。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react'
import { LogicalSize } from '@tauri-apps/api/dpi'
import { getCurrentWindow } from '@tauri-apps/api/window'
import Icon from '@/components/Icon'
import { LiquidSurface } from '@/components/liquid-glass'
import { invokeHost, onUiState, readUiState } from '@/lib/desktop/desktop'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import { initThemeCustomVarsSync, syncThemeCustomVarsForTheme } from '@/lib/theme-custom/presetStore'
import { normalizeThemeMode } from '@/lib/themes'
import { useHubStore } from '@/store'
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
  const dataUriRef = useRef(dataUri)
  const resizingRef = useRef(false)
  const resizeUnlockTimerRef = useRef<number | null>(null)
  const anchorCenterRef = useRef<{ cx: number; cy: number; scale: number } | null>(null)
  const pendingZoomRef = useRef<{ target: number; keepCenter: boolean } | null>(null)
  const zoomLoopRunningRef = useRef(false)
  const zoomRafRef = useRef(0)
  const copyTimerRef = useRef<number | null>(null)
  dataUriRef.current = dataUri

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
    if (resizeUnlockTimerRef.current !== null) {
      window.clearTimeout(resizeUnlockTimerRef.current)
      resizeUnlockTimerRef.current = null
    }
    try {
      const win = getCurrentWindow()
      if (keepCenter) {
        // 连续滚轮期间复用首帧物理中心，避免异步读取陈旧 outerPosition/outerSize 造成回缩凹口
        let anchor = anchorCenterRef.current
        if (!anchor) {
          const [outerPos, outerSize, scale] = await Promise.all([
            win.outerPosition(),
            win.outerSize(),
            win.scaleFactor(),
          ])
          anchor = {
            cx: outerPos.x + outerSize.width / 2,
            cy: outerPos.y + outerSize.height / 2,
            scale: scale > 0 ? scale : 1,
          }
          anchorCenterRef.current = anchor
        }
        const nextPhysW = Math.round(targetSize.width * anchor.scale)
        const nextPhysH = Math.round(targetSize.height * anchor.scale)
        const nextX = Math.round(anchor.cx - nextPhysW / 2)
        const nextY = Math.round(anchor.cy - nextPhysH / 2)
        // 单次原子 Win32 SetWindowPos 更新尺寸与位置，消除黑角撕裂
        await invokeHost('set_pin_window_bounds', {
          x: nextX,
          y: nextY,
          width: nextPhysW,
          height: nextPhysH,
        })
      } else {
        await win.setSize(new LogicalSize(targetSize.width, targetSize.height))
      }
    } catch {
      // 忽略偶发尺寸更新错误
    }
  }, [])

  const flushZoomQueue = useCallback(async () => {
    if (zoomLoopRunningRef.current) return
    zoomLoopRunningRef.current = true
    try {
      while (pendingZoomRef.current) {
        const req = pendingZoomRef.current
        pendingZoomRef.current = null
        await applyWindowZoom(req.target, req.keepCenter)
      }
    } finally {
      zoomLoopRunningRef.current = false
      if (resizeUnlockTimerRef.current !== null) {
        window.clearTimeout(resizeUnlockTimerRef.current)
      }
      // 队列全部落地后再防抖解锁并释放中心锚点，防止滞后 onResized 倒写缩放比例
      resizeUnlockTimerRef.current = window.setTimeout(() => {
        resizeUnlockTimerRef.current = null
        resizingRef.current = false
        anchorCenterRef.current = null
      }, 180)
    }
  }, [applyWindowZoom])

  const scheduleWindowZoom = useCallback(
    (targetZoom: number, keepCenter: boolean) => {
      const clamped = clampPinZoom(targetZoom)
      zoomRef.current = clamped
      setZoomPercent(clamped)
      pendingZoomRef.current = { target: clamped, keepCenter }
      if (zoomRafRef.current) return
      zoomRafRef.current = requestAnimationFrame(() => {
        zoomRafRef.current = 0
        void flushZoomQueue()
      })
    },
    [flushZoomQueue],
  )

  const handleResetOneToOne = useCallback(() => {
    scheduleWindowZoom(100, true)
  }, [scheduleWindowZoom])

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
    const uri = dataUriRef.current
    if (!uri) return
    try {
      await invokeHost('copy_pin_image')
      showNotice('已复制图片')
    } catch {
      const pngBase64 = await renderDataUriToPngBase64(uri)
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
  }, [showNotice])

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
      const targetZoom = nextPinZoom(zoomRef.current, e.deltaY)
      if (targetZoom === zoomRef.current) return
      scheduleWindowZoom(targetZoom, true)
    },
    [scheduleWindowZoom],
  )

  const syncGlobalFromUiRef = useRef(privacy.syncGlobalFromUi)
  const refreshPrivacyRef = useRef(privacy.refreshPrivacy)
  const handleCloseRef = useRef(handleClose)
  const handleCopyRef = useRef(handleCopy)
  const handleResetOneToOneRef = useRef(handleResetOneToOne)
  syncGlobalFromUiRef.current = privacy.syncGlobalFromUi
  refreshPrivacyRef.current = privacy.refreshPrivacy
  handleCloseRef.current = handleClose
  handleCopyRef.current = handleCopy
  handleResetOneToOneRef.current = handleResetOneToOne

  useEffect(() => {
    initThemeCustomVarsSync()
    let active = true
    let offUi: (() => void) | null = null
    let offResized: (() => void) | null = null

    const syncReducedMotion = (reduced: boolean) => {
      useHubStore.setState((prev) =>
        prev.ui.islandReducedMotion === reduced
          ? prev
          : { ui: { ...prev.ui, islandReducedMotion: reduced } },
      )
    }

    const syncThemeIfChanged = (theme?: string | null) => {
      const nextTheme = normalizeThemeMode(theme)
      if (
        document.documentElement.dataset.theme !== nextTheme ||
        (nextTheme === 'custom' && document.documentElement.dataset.themeCustom !== '1')
      ) {
        document.documentElement.dataset.theme = nextTheme
        syncThemeCustomVarsForTheme(nextTheme)
      }
    }

    void readUiState().then((ui) => {
      if (!active) return
      syncThemeIfChanged(ui?.theme)
      syncGlobalFromUiRef.current(ui)
      syncReducedMotion(Boolean(ui.islandReducedMotion))
    })

    void onUiState((ui) => {
      if (!active) return
      syncThemeIfChanged(ui?.theme)
      syncGlobalFromUiRef.current(ui)
      syncReducedMotion(Boolean(ui.islandReducedMotion))
    }).then((unsub) => {
      if (!active) unsub()
      else offUi = unsub
    })

    void refreshPrivacyRef.current()

    const win = getCurrentWindow()
    void win
      .onResized(({ payload }) => {
        if (resizingRef.current || zoomLoopRunningRef.current || pendingZoomRef.current !== null) return
        const { w } = naturalRef.current
        if (!w) return
        void win.scaleFactor().then((scale) => {
          const logicalW = payload.width / (scale || 1)
          const usableW = Math.max(24, logicalW - PIN_FRAME_PADDING)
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
        void handleCloseRef.current()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        void handleCopyRef.current()
      } else if (e.key === '1' || e.key === '0') {
        e.preventDefault()
        handleResetOneToOneRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)

    void Promise.all([
      invokeHost<PinImageContent>('get_pin_image_content'),
      win.scaleFactor().catch(() => 1),
    ])
      .then(([content, rawScale]) => {
        if (!active) return
        if (!content?.dataUri) {
          setErrorText('未找到贴图内容')
          setLoading(false)
          return
        }
        const scale = rawScale > 0 ? rawScale : 1
        setDataUri(content.dataUri)
        setImageName(content.name || '贴图')
        if (content.width && content.height) {
          const logicalW = Math.max(1, content.width / scale)
          const logicalH = Math.max(1, content.height / scale)
          naturalRef.current = { w: logicalW, h: logicalH }
          setNaturalWidth(content.width)
          setNaturalHeight(content.height)
          const initZoom = computeInitialPinZoomPercent(window.innerWidth, window.innerHeight, logicalW, logicalH)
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
      if (zoomRafRef.current) {
        cancelAnimationFrame(zoomRafRef.current)
        zoomRafRef.current = 0
      }
      if (resizeUnlockTimerRef.current !== null) {
        window.clearTimeout(resizeUnlockTimerRef.current)
        resizeUnlockTimerRef.current = null
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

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

  const pinToolBaseCls =
    'pin-tool-btn inline-flex items-center justify-center h-6 rounded-chip border border-transparent bg-transparent text-ink-2 text-xs font-semibold tabular-nums cursor-pointer hover:enabled:bg-[var(--hover)] hover:enabled:text-ink'
  const pinToolBtnCls = `${pinToolBaseCls} min-w-6 px-1.5`
  const pinToolValueBtnCls = `${pinToolBaseCls} min-w-[42px] px-1 text-center`

  return (
    <div
      className={`pin-root w-screen h-screen p-3 box-border bg-transparent select-none overflow-hidden${hovered ? ' is-hovered' : ''}`}
      style={{ opacity: opacity / 100 }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={handlePointerDown}
      onWheel={handleWheel}
      onDoubleClick={() => void handleClose()}
    >
      <LiquidSurface variant="card" data-dhl-part="pin-window-shell" className="pin-frame relative w-full h-full flex items-center justify-center rounded-card overflow-hidden cursor-grab active:cursor-grabbing">
        {loading ? (
          <div className="pin-empty p-4 text-sm text-ink-2 text-center">正在加载贴图…</div>
        ) : errorText ? (
          <div className="pin-empty is-error p-4 text-sm text-danger text-center">{errorText}</div>
        ) : (
          <img
            className="pin-image w-full h-full object-contain block pointer-events-none"
            style={{ imageRendering: 'auto' }}
            src={dataUri}
            alt={imageName}
            draggable={false}
            onLoad={handleImageLoad}
          />
        )}

        <div
          className={`pin-toolbar lg-glass-chip absolute top-2 right-2 max-w-[calc(100%-16px)] inline-flex items-center gap-1 p-1 rounded-full transition-[opacity,transform] duration-[160ms] ease-out ${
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
            className={pinToolValueBtnCls}
            title={`切换不透明度（当前 ${opacity}%）`}
            onClick={handleCycleOpacity}
          >
            {opacity}%
          </button>

          <button
            type="button"
            className={pinToolValueBtnCls}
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
            className="pin-tool-btn is-close inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-chip border border-transparent bg-transparent text-ink-2 text-xs font-semibold tabular-nums cursor-pointer hover:bg-[var(--danger-solid)] hover:text-[var(--danger-solid-text)]"
            title="关闭贴图 (Esc / 双击)"
            aria-label="关闭贴图"
            onClick={() => void handleClose()}
          >
            <Icon name="close" size={12} />
          </button>
        </div>

        {copyFeedback && (
          <div
            className="pin-toast absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-[var(--pop-bg)] border border-[var(--pop-border)] shadow-[var(--pop-shadow)] text-ink text-xs font-medium pointer-events-none"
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
