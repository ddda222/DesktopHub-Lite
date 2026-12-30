import { useMemo } from 'react'
import { create } from 'zustand'
import {
  areTelemetryReadoutsVisuallyEqual,
  buildTelemetryReadout,
  type TelemetryPrefs,
  type TelemetryReadout,
  type TelemetrySnapshot,
  type TelemetryStyle
} from './telemetryReadout'

/**
 * 收起态胶囊遥测微读数的高频实时状态（独立轻量 Store）。
 *
 * 宿主约每秒推送一次遥测样本；样本放在这里而不是灵动岛根组件的 React state，
 * 根组件只用 selector 订阅「是否有读数」「是否高速下载」等低频布尔值，
 * 只有真正渲染读数/波形的胶囊栏会随每个样本重渲染。
 */
export interface TelemetryLiveState {
  /** 已提交给收起态胶囊渲染的遥测样本（展开/贴边隐藏态下由采样门控暂停提交）。 */
  sample: TelemetrySnapshot | null
  /** 智能浮现状态机当前是否激活。 */
  active: boolean
}

export const useTelemetryLiveStore = create<TelemetryLiveState>(() => ({
  sample: null,
  active: false
}))

/**
 * 非 wave 样式下最近一次采用的稳定读数引用（非响应式）：
 * 采样门控（useCapsuleTelemetry）与渲染派生（useTelemetryLiveReadout）共用同一引用，
 * 可见文本、整数百分比与告警档位不变时保持对象引用稳定。
 */
export const stabilizedTelemetryReadoutRef: { current: TelemetryReadout | null } = {
  current: null
}

export function setTelemetryLiveSample(sample: TelemetrySnapshot | null): void {
  if (useTelemetryLiveStore.getState().sample === sample) return
  useTelemetryLiveStore.setState({ sample })
}

export function setTelemetryLiveActive(active: boolean): void {
  if (useTelemetryLiveStore.getState().active === active) return
  useTelemetryLiveStore.setState({ active })
}

export function resetTelemetryLiveStore(): void {
  stabilizedTelemetryReadoutRef.current = null
  useTelemetryLiveStore.setState({ sample: null, active: false })
}

/**
 * 订阅实时遥测样本并派生胶囊微读数（非 wave 样式按可见内容稳定引用，wave 样式每个样本换新引用以推进波形）。
 */
export function useTelemetryLiveReadout(
  prefs: TelemetryPrefs,
  style: TelemetryStyle
): TelemetryReadout | null {
  const active = useTelemetryLiveStore((s) => s.active)
  const sample = useTelemetryLiveStore((s) => s.sample)
  return useMemo(() => {
    const computed = active ? buildTelemetryReadout(sample, prefs) : null
    if (
      style !== 'wave' &&
      areTelemetryReadoutsVisuallyEqual(stabilizedTelemetryReadoutRef.current, computed)
    ) {
      return stabilizedTelemetryReadoutRef.current
    }
    stabilizedTelemetryReadoutRef.current = computed
    return computed
  }, [active, sample, prefs, style])
}
