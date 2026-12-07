/**
 * 流晶（crystal）主题 WebGL2 液态玻璃生命周期统筹模块。
 *
 * 职责：
 * 1. 统一控制 `engine.ts` 与 `controls/glass/runtime.ts` 的休眠门控（0% 静止 GPU 占用）；
 * 2. 切离 `crystal` 主题时彻底释放 WebGL2 Context、纹理、FBO、全局监听与观察器；
 * 3. 提供应用内减弱动效（`data-reduced-motion="1"`）与系统 `prefers-reduced-motion` 的一致判定。
 */
import {
  disposeGlassEngine,
  isGlassEngineActive,
  setGlassEnginePaused,
} from './vendor/engine'
import {
  disposeGlassRuntime,
  isGlassRuntimeActive,
  setGlassRuntimePaused,
} from './vendor/controls/glass/runtime'

export { disposeGlassEngine, disposeGlassRuntime }

let globalPaused = false

/** 判断当前是否处于减弱动效模式（系统偏好或应用内设置任意一项开启即生效）。 */
export function isGlassReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return true
  return (
    document.documentElement.dataset.reducedMotion === '1' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** 判断当前页面是否已激活 `crystal` 流晶主题。 */
export function isCrystalThemeDomActive(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.dataset.theme === 'crystal'
}

/**
 * 统一设置液态玻璃双引擎休眠状态。
 * 在页面隐藏、灵动岛收起细线态（tucked）或非 `crystal` 主题时置为 `true` 立即停帧。
 */
export function setGlassPaused(paused: boolean): void {
  const effective = paused || (typeof document !== 'undefined' && document.hidden)
  globalPaused = effective
  setGlassEnginePaused(effective)
  setGlassRuntimePaused(effective)
}

/** 读取当前统一休眠门控状态。 */
export function isGlassPaused(): boolean {
  return globalPaused
}

/**
 * 彻底销毁所有液态玻璃 WebGL2 引擎实例并回收显存上下文。
 * 退出 `crystal` 主题时必须调用，保证其余 8 套主题零 WebGL2 残留与零监听开销。
 */
export function disposeAllGlass(): void {
  disposeGlassEngine()
  disposeGlassRuntime()
}

/** 查询当前是否存在任意活跃的液态玻璃 WebGL2 实例。 */
export function hasActiveGlassContext(): boolean {
  return isGlassEngineActive() || isGlassRuntimeActive()
}
