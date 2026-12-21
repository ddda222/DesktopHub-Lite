/**
 * 开机粒子汇聚全屏透明穿透浮窗（`splash` 窗口）。
 *
 * 特点：
 * - 以 `bootstrapMode: 'none'` 极速挂载，不加载完整 store；
 * - 通过 `splash_payload` 获取当前显示器上灵动岛收起态的精确逻辑坐标；
 * - 获取参数后直接调用 `splash_ready` 显窗（不等待隐藏态被挂起的 rAF），并立刻启动粒子动画；
 * - 播至 1.22s 调用 `splash_handoff` 唤醒真实灵动岛平滑接管，1.58s 播完立即调用 `splash_finish` 销毁自身；
 * - 内置 2.4s 前端兜底 + 3.0s Rust 端兜底销毁计时器，确保任何极端情况下都不滞留桌面。
 */
import { useEffect, useRef } from 'react'
import { invokeHost } from '@/lib/desktop/desktop'
import { runStartupCoalesce, type StartupCoalescePayload } from '@/lib/particles'

interface RustSplashPayload extends StartupCoalescePayload {
  isPreview: boolean
  theme: string
}

export function SplashWindow() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    let active = true
    let cancelAnim: (() => void) | null = null
    let handoffCalled = false
    let finishCalled = false

    const doHandoff = () => {
      if (handoffCalled) return
      handoffCalled = true
      void invokeHost('splash_handoff').catch(() => {})
    }

    const doFinish = () => {
      if (finishCalled) return
      finishCalled = true
      doHandoff()
      void invokeHost('splash_finish').catch(() => {})
    }

    const safetyTimer = window.setTimeout(() => {
      doFinish()
    }, 2800)

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    void invokeHost<RustSplashPayload | null>('splash_payload')
      .then(async (payload) => {
        if (!active) return
        const canvas = canvasRef.current
        if (!canvas || !payload) {
          doFinish()
          return
        }
        // 隐藏窗口在 Chromium/WebView2 下会暂停 rAF，因此直接通知宿主显窗后再开启动画循环
        await invokeHost('splash_ready').catch(() => {})
        if (!active) return
        cancelAnim = runStartupCoalesce({
          canvas,
          payload,
          theme: payload.theme,
          reducedMotion,
          onHandoff: doHandoff,
          onComplete: doFinish,
        })
      })
      .catch(() => {
        doFinish()
      })

    return () => {
      active = false
      window.clearTimeout(safetyTimer)
      cancelAnim?.()
    }
  }, [])

  return (
    <div
      className="pointer-events-none fixed inset-0 h-screen w-screen overflow-hidden bg-transparent select-none"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  )
}

export default SplashWindow
