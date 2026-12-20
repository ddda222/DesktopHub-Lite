import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { startBarDrag } from './desktop/desktop'

type DragOptions = {
  onPress?: () => void
  onEnd?: () => void
  onError: (error: unknown) => void
}

/**
 * 标题栏原生拖动与点击共存（纯 Tauri 桌面路径）：
 * 指针移动超过 5px 后调用宿主 `start_bar_drag` 接管原生窗口移动，并拦截本次 click。
 */
export function useWindowDrag(element: RefObject<HTMLElement | null>, options: DragOptions) {
  const optionsRef = useRef(options)
  optionsRef.current = options

  const blockClickRef = useRef(false)
  const sessionRef = useRef<{
    pointer: number
    handle: HTMLElement
    startX: number
    startY: number
    moved: boolean
  } | null>(null)

  const finish = useCallback(() => {
    const previous = sessionRef.current
    sessionRef.current = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    window.removeEventListener('blur', finish)
    previous?.handle.removeEventListener('lostpointercapture', finish)
    if (previous?.handle.hasPointerCapture(previous.pointer)) {
      previous.handle.releasePointerCapture(previous.pointer)
    }
    element.current?.classList.remove('window-dragging')
    if (previous) optionsRef.current.onEnd?.()
  }, [element])

  const onUp = useCallback(
    (event: PointerEvent) => {
      if (event.pointerId === sessionRef.current?.pointer) finish()
    },
    [finish]
  )

  const onMove = useCallback(
    (event: PointerEvent) => {
      const current = sessionRef.current
      if (!current || event.pointerId !== current.pointer) return
      if (!(event.buttons & 1)) {
        finish()
        return
      }
      const dx = event.clientX - current.startX
      const dy = event.clientY - current.startY
      if (!current.moved && Math.hypot(dx, dy) < 5) return
      if (!current.moved) {
        current.moved = true
        blockClickRef.current = true
        element.current?.classList.add('window-dragging')
        // 释放捕获前先移除 lostpointercapture 监听，避免起拖瞬间误触发 finish() 重置状态。
        current.handle.removeEventListener('lostpointercapture', finish)
        if (current.handle.hasPointerCapture(current.pointer)) {
          current.handle.releasePointerCapture(current.pointer)
        }
        void startBarDrag().catch(optionsRef.current.onError).finally(() => {
          finish()
          window.setTimeout(() => {
            blockClickRef.current = false
          }, 0)
        })
      }
    },
    [element, finish]
  )

  const begin = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !event.isPrimary || !element.current) return
      const handle = event.currentTarget
      const control = (event.target as Element).closest(
        'button, a, input, select, textarea, [contenteditable="true"]'
      )
      if (control && control !== handle) return
      finish()
      blockClickRef.current = false
      event.preventDefault()
      sessionRef.current = {
        pointer: event.pointerId,
        handle,
        startX: event.clientX,
        startY: event.clientY,
        moved: false
      }
      handle.setPointerCapture(event.pointerId)
      handle.addEventListener('lostpointercapture', finish)
      optionsRef.current.onPress?.()
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
      window.addEventListener('blur', finish)
    },
    [element, finish, onMove, onUp]
  )

  const consumeClick = useCallback((event: ReactMouseEvent | MouseEvent): boolean => {
    if (!blockClickRef.current || event.detail === 0) return false
    const target = event.target as Element | null
    if (target?.closest('button, a, input, select, textarea, [contenteditable="true"]')) {
      blockClickRef.current = false
      return false
    }
    blockClickRef.current = false
    event.preventDefault()
    event.stopPropagation()
    return true
  }, [])

  const reset = useCallback(() => {
    finish()
  }, [finish])

  useEffect(() => {
    return () => {
      finish()
    }
  }, [finish])

  return { begin, consumeClick, reset }
}
