/**
 * 屏幕截图选区覆盖层窗口根组件（capture 窗口）：支持 OCR 框选与屏幕贴图框选。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { LiquidSurface } from '@/components/liquid-glass'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import './windows.css'

interface CaptureSessionInfo {
  sessionId: number
  dataUri: string
  width: number
  height: number
  screenX: number
  screenY: number
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

interface SelectionRect {
  x: number
  y: number
  width: number
  height: number
}

interface RectStyle {
  left: string
  top: string
  width: string
  height: string
}

const MIN_SELECTION_SIZE = 12

async function decodeFrozenImage(dataUri: string): Promise<void> {
  if (!dataUri) return
  await new Promise<void>((resolve) => {
    const img = new Image()
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(() => resolve()).catch(() => resolve())
      } else {
        resolve()
      }
    }
    img.onerror = () => resolve()
    img.src = dataUri
  })
}

async function waitTwoAnimationFrames(): Promise<void> {
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve())
    })
  })
}

export function CaptureOverlay() {
  const [sessionId, setSessionId] = useState<number>(0)
  const [frozenDataUri, setFrozenDataUri] = useState('')
  const [ready, setReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState('')
  const [dragging, setDragging] = useState(false)
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null)
  const [currentPt, setCurrentPt] = useState<{ x: number; y: number } | null>(null)
  const [viewport, setViewport] = useState<{ w: number; h: number }>({
    w: window.innerWidth,
    h: window.innerHeight,
  })

  const loadTokenRef = useRef(0)
  const activeSessionRef = useRef(0)
  const submittingRef = useRef(false)
  const pointerIdRef = useRef<number | null>(null)
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport

  const resetSelection = useCallback(() => {
    setDragging(false)
    setStartPt(null)
    setCurrentPt(null)
    pointerIdRef.current = null
  }, [])

  const clearSessionState = useCallback(() => {
    loadTokenRef.current += 1
    activeSessionRef.current = 0
    submittingRef.current = false
    setSessionId(0)
    setFrozenDataUri('')
    setReady(false)
    setSubmitting(false)
    setErrorText('')
    resetSelection()
  }, [resetSelection])

  const loadCaptureSession = useCallback(
    async (expectedSessionId?: number) => {
      const token = ++loadTokenRef.current
      setErrorText('')
      setSubmitting(false)
      submittingRef.current = false
      resetSelection()

      try {
        const info = await invokeHost<CaptureSessionInfo | null>('get_capture_session')
        if (token !== loadTokenRef.current) return
        if (!info || !info.dataUri) {
          setReady(false)
          return
        }
        if (expectedSessionId && info.sessionId !== expectedSessionId) {
          return
        }

        activeSessionRef.current = info.sessionId
        setSessionId(info.sessionId)
        setFrozenDataUri(info.dataUri)

        await decodeFrozenImage(info.dataUri)
        if (token !== loadTokenRef.current) return
        setReady(true)

        await waitTwoAnimationFrames()
        if (token !== loadTokenRef.current) return
        await invokeHost('confirm_capture_ready', { sessionId: info.sessionId })
      } catch (err) {
        if (token !== loadTokenRef.current) return
        setErrorText(err instanceof Error ? err.message : String(err))
      }
    },
    [resetSelection],
  )

  const handleCancel = useCallback(async () => {
    if (submittingRef.current) return
    resetSelection()
    try {
      await invokeHost('cancel_screen_ocr')
    } catch {
      // 忽略取消时的宿主竞态错误
    }
  }, [resetSelection])

  const submitSelection = useCallback(
    async (rect: SelectionRect) => {
      const sid = activeSessionRef.current
      if (!sid || submittingRef.current) return
      submittingRef.current = true
      setSubmitting(true)
      setErrorText('')
      try {
        const vw = Math.max(1, viewportRef.current.w)
        const vh = Math.max(1, viewportRef.current.h)
        // Rust 端按归一化比例 [0, 1] 裁剪物理像素，避免混合 DPI 缩放误差。
        await invokeHost('run_screen_ocr', {
          sessionId: sid,
          selection: {
            x: clamp01(rect.x / vw),
            y: clamp01(rect.y / vh),
            width: clamp01(rect.width / vw),
            height: clamp01(rect.height / vh),
          },
        })
      } catch (err) {
        submittingRef.current = false
        setSubmitting(false)
        setErrorText(err instanceof Error ? err.message : String(err))
      }
    },
    [],
  )

  useEffect(() => {
    let active = true
    let offUpdated: (() => void) | null = null
    let offClear: (() => void) | null = null

    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void handleCancel()
      }
    }

    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onKeyDown)

    void listenHost<{ sessionId?: number }>('capture-session-updated', (payload) => {
      void loadCaptureSession(payload?.sessionId)
    }).then((unsub) => {
      if (!active) unsub()
      else offUpdated = unsub
    })

    void listenHost('capture-session-clear', () => {
      clearSessionState()
    }).then((unsub) => {
      if (!active) unsub()
      else offClear = unsub
    })

    void loadCaptureSession()

    return () => {
      active = false
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKeyDown)
      offUpdated?.()
      offClear?.()
    }
  }, [clearSessionState, handleCancel, loadCaptureSession])

  const selectionRect = useMemo<SelectionRect | null>(() => {
    if (!startPt || !currentPt) return null
    const x1 = Math.max(0, Math.min(viewport.w, startPt.x))
    const y1 = Math.max(0, Math.min(viewport.h, startPt.y))
    const x2 = Math.max(0, Math.min(viewport.w, currentPt.x))
    const y2 = Math.max(0, Math.min(viewport.h, currentPt.y))
    const left = Math.round(Math.min(x1, x2))
    const top = Math.round(Math.min(y1, y2))
    const right = Math.round(Math.max(x1, x2))
    const bottom = Math.round(Math.max(y1, y2))
    return {
      x: left,
      y: top,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    }
  }, [startPt, currentPt, viewport.w, viewport.h])

  const hasVisibleSelection = Boolean(
    selectionRect && (selectionRect.width >= 2 || selectionRect.height >= 2),
  )

  const maskRects = useMemo<RectStyle[]>(() => {
    if (!selectionRect || !hasVisibleSelection) return []
    const vw = Math.max(1, Math.round(viewport.w))
    const vh = Math.max(1, Math.round(viewport.h))
    const x = selectionRect.x
    const y = selectionRect.y
    const w = selectionRect.width
    const h = selectionRect.height
    const right = Math.min(vw, x + w)
    const bottom = Math.min(vh, y + h)
    return [
      { left: '0px', top: '0px', width: `${vw}px`, height: `${y}px` },
      { left: '0px', top: `${y}px`, width: `${x}px`, height: `${bottom - y}px` },
      {
        left: `${right}px`,
        top: `${y}px`,
        width: `${Math.max(0, vw - right)}px`,
        height: `${bottom - y}px`,
      },
      {
        left: '0px',
        top: `${bottom}px`,
        width: `${vw}px`,
        height: `${Math.max(0, vh - bottom)}px`,
      },
    ]
  }, [selectionRect, hasVisibleSelection, viewport.w, viewport.h])

  const badgePlacementClass = useMemo(() => {
    if (!selectionRect) return 'is-above -top-[26px] left-0'
    if (selectionRect.y >= 34) return 'is-above -top-[26px] left-0'
    if (selectionRect.y + selectionRect.height + 34 <= viewport.h) return 'is-below -bottom-[26px] left-0'
    return 'is-inside top-1.5 left-1.5'
  }, [selectionRect, viewport.h])

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (submitting || !ready) return
    if (e.button === 2) {
      e.preventDefault()
      void handleCancel()
      return
    }
    if (e.button !== 0) return
    e.preventDefault()
    pointerIdRef.current = e.pointerId
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = { x: e.clientX, y: e.clientY }
    setStartPt(pt)
    setCurrentPt(pt)
    setDragging(true)
    setErrorText('')
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerIdRef.current !== e.pointerId) return
    setCurrentPt({ x: e.clientX, y: e.clientY })
  }

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerIdRef.current !== e.pointerId) return
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    const start = startPt
    const end = { x: e.clientX, y: e.clientY }
    setDragging(false)
    pointerIdRef.current = null

    if (!start) return
    const vw = Math.max(1, viewportRef.current.w)
    const vh = Math.max(1, viewportRef.current.h)
    const sx = Math.max(0, Math.min(vw, start.x))
    const sy = Math.max(0, Math.min(vh, start.y))
    const ex = Math.max(0, Math.min(vw, end.x))
    const ey = Math.max(0, Math.min(vh, end.y))
    const x = Math.round(Math.min(sx, ex))
    const y = Math.round(Math.min(sy, ey))
    const width = Math.round(Math.abs(ex - sx))
    const height = Math.round(Math.abs(ey - sy))

    if (width < MIN_SELECTION_SIZE || height < MIN_SELECTION_SIZE) {
      resetSelection()
      return
    }

    setCurrentPt({ x: ex, y: ey })
    void submitSelection({ x, y, width, height })
  }

  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    void handleCancel()
  }

  const modeHint = '拖拽框选区域识别文字 · 右键或 Esc 取消'

  return (
    <div
      className={`capture-overlay fixed inset-0 w-screen h-screen overflow-hidden select-none cursor-crosshair bg-black${ready ? ' is-ready' : ''}${dragging ? ' is-dragging' : ''}`}
      data-session-id={sessionId || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={resetSelection}
      onContextMenu={onContextMenu}
    >
      {frozenDataUri && (
        <img
          className="capture-frozen-bg fixed inset-0 w-screen h-screen object-fill pointer-events-none select-none"
          src={frozenDataUri}
          alt=""
          draggable={false}
        />
      )}

      {!hasVisibleSelection ? (
        <div className="capture-mask-full fixed inset-0 bg-[rgba(12,14,18,0.44)] pointer-events-none" />
      ) : (
        maskRects.map((rectStyle, idx) => (
          <div
            key={idx}
            className="capture-mask-piece fixed bg-[rgba(12,14,18,0.56)] pointer-events-none"
            style={rectStyle}
          />
        ))
      )}

      {selectionRect && hasVisibleSelection && (
        <div
          className="capture-selection-box fixed border-[1.5px] border-accent shadow-[0_0_0_1px_rgba(255,255,255,0.72)_inset] pointer-events-none box-border"
          style={{
            left: `${selectionRect.x}px`,
            top: `${selectionRect.y}px`,
            width: `${selectionRect.width}px`,
            height: `${selectionRect.height}px`,
          }}
        >
          <span
            className={`capture-size-badge lg-glass-chip absolute px-[7px] py-[2px] rounded-[5px] !bg-[rgba(20,20,22,0.82)] !border-white/30 text-white text-xs font-semibold leading-[1.4] whitespace-nowrap tabular-nums ${badgePlacementClass}`}
          >
            {selectionRect.width} × {selectionRect.height}
          </span>
          <span className="capture-handle tl absolute -top-1 -left-1 w-[7px] h-[7px] rounded-full bg-white border-[1.5px] border-accent" />
          <span className="capture-handle tr absolute -top-1 -right-1 w-[7px] h-[7px] rounded-full bg-white border-[1.5px] border-accent" />
          <span className="capture-handle bl absolute -bottom-1 -left-1 w-[7px] h-[7px] rounded-full bg-white border-[1.5px] border-accent" />
          <span className="capture-handle br absolute -bottom-1 -right-1 w-[7px] h-[7px] rounded-full bg-white border-[1.5px] border-accent" />
        </div>
      )}

      <div
        className="capture-hint-bar fixed top-[62px] left-1/2 -translate-x-1/2 pointer-events-none z-10"
        role="status"
        aria-live="polite"
      >
        <LiquidSurface
          variant="pill"
          tint={0.82}
          className="capture-hint-pill inline-flex items-center px-3.5 py-1.5 rounded-full text-ink text-sm font-medium tracking-[0.01em] shadow-[0_6px_20px_rgba(0,0,0,0.2)]"
        >
          {submitting ? '正在识别选区文字…' : errorText || modeHint}
        </LiquidSurface>
      </div>
    </div>
  )
}

export default CaptureOverlay
