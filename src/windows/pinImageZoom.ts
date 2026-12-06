/**
 * 贴图浮窗（PinImageWindow）缩放、透明度与居中尺寸计算纯函数模块。
 */
export const PIN_MIN_ZOOM = 25
export const PIN_MAX_ZOOM = 400
export const PIN_FRAME_PADDING = 16
export const PIN_MIN_WINDOW_WIDTH = 216
export const PIN_MIN_WINDOW_HEIGHT = 136
export const PIN_OPACITY_PRESETS = [100, 85, 65, 45] as const

export type PinOpacityPreset = (typeof PIN_OPACITY_PRESETS)[number]

/** 将缩放百分比安全钳制在 25%–400% 范围内并取整。 */
export function clampPinZoom(value: number): number {
  if (!Number.isFinite(value)) return 100
  return Math.max(PIN_MIN_ZOOM, Math.min(PIN_MAX_ZOOM, Math.round(value)))
}

/** 计算滚轮单次缩放后的目标百分比（向上放大 / 向下缩小，按 10% 顺滑步进）。 */
export function nextPinZoom(current: number, deltaY: number): number {
  const safe = clampPinZoom(current)
  const step = safe >= 160 ? 15 : 10
  return clampPinZoom(deltaY < 0 ? safe + step : safe - step)
}

/** 切换到下一档透明度（100% → 85% → 65% → 45% → 100%）。 */
export function cyclePinOpacity(current: number): PinOpacityPreset {
  const idx = PIN_OPACITY_PRESETS.indexOf(current as PinOpacityPreset)
  if (idx < 0) return 100
  return PIN_OPACITY_PRESETS[(idx + 1) % PIN_OPACITY_PRESETS.length]
}

/** 根据图片逻辑基准尺寸与目标缩放百分比，计算贴图窗口目标逻辑尺寸（含 16px 投影留白）。 */
export function computePinWindowSize(
  baseLogicalWidth: number,
  baseLogicalHeight: number,
  zoomPercent: number
): { width: number; height: number } {
  const ratio = clampPinZoom(zoomPercent) / 100
  const contentW = Math.max(1, baseLogicalWidth) * ratio
  const contentH = Math.max(1, baseLogicalHeight) * ratio
  return {
    width: Math.max(PIN_MIN_WINDOW_WIDTH, Math.round(contentW) + PIN_FRAME_PADDING),
    height: Math.max(PIN_MIN_WINDOW_HEIGHT, Math.round(contentH) + PIN_FRAME_PADDING)
  }
}

/** 根据旧窗口位置尺寸与新窗口物理尺寸，计算居中缩放后的新物理左上角坐标。 */
export function computeCenteredZoomPosition(
  oldX: number,
  oldY: number,
  oldPhysW: number,
  oldPhysH: number,
  newPhysW: number,
  newPhysH: number
): { x: number; y: number } {
  return {
    x: Math.round(oldX + (oldPhysW - newPhysW) / 2),
    y: Math.round(oldY + (oldPhysH - newPhysH) / 2)
  }
}
