import { useEffect, useRef } from 'react'
import { syncProviderDemand } from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'
import type { TelemetryPrefs } from '../telemetryReadout'

export interface UseOrcaAccountsOptions {
  expanded: boolean
  tucked: boolean
  barWindowVisible: boolean
  telemetryPrefs: TelemetryPrefs
  showPeripherals: boolean
  page: string
}

/**
 * 后端后台 Provider 按需订阅需求同步：
 * 收起态不再挂载 Orca 双账号环与悬停浮卡，因此 `wantOrcaAccounts` 仅在设置页打开时按偏好激活；
 * `wantConnectivity` 仅在展开态且处于调音台（audio）页面时激活，实现零空闲后台开销。
 */
export function useOrcaAccounts(options: UseOrcaAccountsOptions) {
  const showOrcaAccountsPref = useHubStore((s) => s.ui.islandAppearance.showOrcaAccounts !== false)
  const settingsOpen = useHubStore((s) => s.ui.settingsOpen)

  const lastDemandKeyRef = useRef('')
  const demandSeqRef = useRef(0)

  useEffect(() => {
    const prefs = options.telemetryPrefs
    const demand = {
      barVisible: options.barWindowVisible,
      tucked: options.tucked,
      expanded: options.expanded,
      wantNet: prefs.telemetryMode !== 'off' && prefs.telemetryNet && !options.tucked,
      wantCpu: prefs.telemetryMode !== 'off' && prefs.telemetryCpu && !options.tucked,
      wantGpu: prefs.telemetryMode !== 'off' && prefs.telemetryGpu && !options.tucked,
      wantMemory: prefs.telemetryMode !== 'off' && prefs.telemetryMemory && !options.tucked,
      wantPeripherals: options.showPeripherals,
      wantOrcaAccounts: showOrcaAccountsPref && settingsOpen,
      wantConnectivity:
        options.expanded && options.page === 'audio' && options.barWindowVisible && !options.tucked
    }
    const key = JSON.stringify(demand)
    if (key === lastDemandKeyRef.current) return
    lastDemandKeyRef.current = key
    demandSeqRef.current += 1
    void syncProviderDemand({ ...demand, seq: demandSeqRef.current })
  }, [
    options.barWindowVisible,
    options.tucked,
    options.expanded,
    options.telemetryPrefs,
    options.showPeripherals,
    options.page,
    showOrcaAccountsPref,
    settingsOpen
  ])

  return {
    showOrcaAccountsPref
  }
}
