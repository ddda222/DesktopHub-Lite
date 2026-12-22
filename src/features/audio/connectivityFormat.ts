/**
 * 调音台无线连接与系统主音量纯逻辑格式化模块（无 DOM / Tauri 依赖，供单测直接加载）。
 */

export interface WifiDisplayState {
  available: boolean
  enabled: boolean
  connected: boolean
  signalQuality: number | null
}

export interface ConnectivityToggleLabelState {
  available: boolean
  enabled: boolean
  statusText: string
}

export interface ConnectivityAccessNotice {
  message: string
  canOpenPrivacySettings: boolean
}

/** 将 Wi-Fi 信号质量百分比（0..=100）映射为矢量图标分级（0 断开 / 1 弱 / 2 中 / 3 强）。 */
export function resolveWifiSignalLevel(wifi: WifiDisplayState): 0 | 1 | 2 | 3 {
  if (!wifi.available || !wifi.enabled) return 0
  if (wifi.signalQuality === null || !Number.isFinite(wifi.signalQuality)) {
    return 3
  }
  const quality = Math.max(0, Math.min(100, wifi.signalQuality))
  if (quality <= 33) return 1
  if (quality <= 66) return 2
  return 3
}

/** 安全规整系统主音量至 0..=100 的整数百分比，避免 NaN 或越界值引发跳零。 */
export function clampMasterVolume(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(Math.max(0, Math.min(100, value)))
}

/** 根据系统无线电访问权限状态返回底部简短中文提示。 */
export function resolveConnectivityAccessNotice(
  accessStatus: string
): ConnectivityAccessNotice | null {
  if (accessStatus === 'deniedByUser') {
    return {
      message: '系统已禁用无线电控制权限，请在隐私设置中开启',
      canOpenPrivacySettings: true
    }
  }
  if (accessStatus === 'deniedBySystem') {
    return {
      message: '当前设备策略限制了无线电开关控制',
      canOpenPrivacySettings: true
    }
  }
  return null
}

/** 生成无线连接磁贴的无障碍标签（替代重复悬停气泡）。 */
export function buildConnectivityToggleAriaLabel(
  kind: 'wifi' | 'bluetooth',
  state: ConnectivityToggleLabelState
): string {
  const name = kind === 'wifi' ? 'Wi-Fi' : '蓝牙'
  const status = state.statusText.trim() || (state.enabled ? '已开启' : '已关闭')
  if (!state.available) {
    return `${name}不可用：${status}`
  }
  return `${state.enabled ? '关闭' : '开启'} ${name}，当前状态：${status}`
}

/** 判断点击未连接 Wi-Fi 项时是否需要在岛内原地展开密码输入行。 */
export function needsWifiPasswordPrompt(network: {
  connected: boolean
  secured: boolean
  known: boolean
}): boolean {
  return !network.connected && network.secured && !network.known
}

/** 将蓝牙设备类别标签映射为内置线框图标名。 */
export function resolveBluetoothCategoryIcon(
  category: string
): 'headphones' | 'keyboard' | 'mouse' | 'bluetooth' {
  if (category === 'audio') return 'headphones'
  if (category === 'keyboard') return 'keyboard'
  if (category === 'mouse') return 'mouse'
  return 'bluetooth'
}
