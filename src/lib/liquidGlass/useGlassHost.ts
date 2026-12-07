/**
 * Vue 3 液态玻璃宿主桥接组合式函数。
 *
 * 封装 `engine.ts` 与 `controls/glass/runtime.ts` 的响应式挂载、卸载与主题切换清理，
 * 确保仅在 `crystal` 主题激活时占用 WebGL2，组件卸载或切换主题时自动注销视图。
 */
import { computed, onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { activeThemeMode } from '@/lib/themeMotion'
import { getGlassEngine, type GlassEngine, type GlassView } from './vendor/engine'
import {
  getGlassRuntime,
  type GlassViewHandle,
  type GlassViewSpec,
} from './vendor/controls/glass/runtime'
import { isGlassReducedMotion } from './lifecycle'

/** 响应式判断当前是否处于流晶（crystal）主题。 */
export function useCrystalThemeActive() {
  return computed(() => {
    if (activeThemeMode.value) return activeThemeMode.value === 'crystal'
    if (typeof document !== 'undefined') {
      return document.documentElement.dataset.theme === 'crystal'
    }
    return false
  })
}

/** 响应式追踪减弱动效状态（同时响应系统媒体查询与 `<html data-reduced-motion="1">`）。 */
export function useGlassReducedMotion() {
  const reduced = shallowRef(isGlassReducedMotion())

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => {
      reduced.value = isGlassReducedMotion()
    }
    media.addEventListener('change', sync)
    const mo = new MutationObserver(sync)
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-reduced-motion'],
    })
    onBeforeUnmount(() => {
      media.removeEventListener('change', sync)
      mo.disconnect()
    })
  }

  return reduced
}

/**
 * 桥接 `engine.ts` 视图到 Vue 组件生命周期。
 * 仅在 `enabled` 为真且 WebGL2 可用时注册视图；停用或卸载时立即 `engine.remove(view)`。
 */
export function useGlassEngineHost(options: {
  enabled: Ref<boolean>
  createView: (engine: GlassEngine) => GlassView | null
  onFallback?: () => void
}) {
  const activeEngine = shallowRef<GlassEngine | null>(null)
  const webglReady = shallowRef(false)
  let currentView: GlassView | null = null

  const detach = () => {
    if (currentView && activeEngine.value) {
      activeEngine.value.remove(currentView)
    }
    currentView = null
    activeEngine.value = null
    webglReady.value = false
  }

  const attach = () => {
    detach()
    if (!options.enabled.value) return
    const engine = getGlassEngine()
    if (!engine) {
      options.onFallback?.()
      return
    }
    const view = options.createView(engine)
    if (!view) return
    currentView = view
    activeEngine.value = engine
    webglReady.value = true
    engine.add(view)
  }

  const wake = () => {
    if (currentView) currentView.dirty = true
    activeEngine.value?.wake()
  }

  watch(options.enabled, (on) => {
    if (on) attach()
    else detach()
  })

  onBeforeUnmount(detach)

  return {
    activeEngine,
    webglReady,
    attach,
    detach,
    wake,
  }
}

/**
 * 桥接 `controls/glass/runtime.ts` 独立控件画布到 Vue 组件生命周期。
 * 用于 `LiquidGlassSwitch` 与 `LiquidGlassSlider`（零 DOM 快照，直连共享 WebGL2 控件运行时）。
 */
export function useGlassControlCanvas(options: {
  canvasRef: Readonly<Ref<HTMLCanvasElement | null>>
  enabled: Readonly<Ref<boolean>>
  spec: () => GlassViewSpec
  onError?: () => void
}) {
  const ready = shallowRef(false)
  let handle: GlassViewHandle | null = null
  let mountToken = 0

  const detach = () => {
    mountToken++
    if (handle) {
      handle.dispose()
      handle = null
    }
    ready.value = false
  }

  const invalidate = () => {
    handle?.invalidate()
  }

  watch(
    [options.canvasRef, options.enabled],
    ([canvas, on]) => {
      detach()
      if (!on || !canvas) return
      const token = ++mountToken
      void getGlassRuntime()
        .then((rt) => rt.createView(canvas, options.spec))
        .then((created) => {
          if (token !== mountToken) {
            created.dispose()
            return
          }
          handle = created
          ready.value = true
        })
        .catch(() => {
          if (token === mountToken) {
            ready.value = false
            options.onError?.()
          }
        })
    },
    { immediate: true },
  )

  onBeforeUnmount(detach)

  return {
    ready,
    invalidate,
    detach,
  }
}
