/**
 * 设置页【系统接管】分区面板：
 * - 顶部动作区：标题「一键接管」+ 多态状态点 RbStatusMark + 唯一主操作钮；
 * - 下方 5 项独立果冻开关（RbSquishSwitch），拨动即刻生效，不设保存按钮。
 */
import { Fragment, useCallback, useEffect, useState } from 'react'
import { RbSpecularButton, RbSquishSwitch, RbStatusMark, type RbStatusKind } from '@/components/rb'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import UiButton from '@/components/UiButton'
import {
  enableAllTakeover,
  getTakeoverState,
  onTakeoverStateChanged,
  restoreAllTakeover,
  setTakeoverConfig,
  type AltTabStyle,
  type TakeoverConfig,
  type TakeoverState
} from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'

type TakeoverToggleKey = Exclude<keyof TakeoverConfig, 'altTabStyle'>

const EMPTY_CONFIG: TakeoverConfig = {
  notificationsExclusive: false,
  winVClipboard: false,
  islandHotkeys: false,
  volumeKeys: false,
  altTabSwitcher: false,
  altTabStyle: 'spotlight'
}

const DEFAULT_STATE: TakeoverState = {
  config: EMPTY_CONFIG,
  anyEnabled: false,
  allEnabled: false,
  hookActive: false,
  guardRunning: false,
  notificationsSuppressed: false,
  lastError: null
}

const TAKEOVER_ITEMS: ReadonlyArray<{
  key: TakeoverToggleKey
  label: string
}> = [
  { key: 'notificationsExclusive', label: '系统通知独占' },
  { key: 'winVClipboard', label: '剪贴板热键（Win+V）' },
  { key: 'islandHotkeys', label: '灵动岛热键（Win+N / Win+Ctrl+V）' },
  { key: 'volumeKeys', label: '键盘音量键接管' },
  { key: 'altTabSwitcher', label: '窗口切换器（Alt+Tab）' }
]

const ALT_TAB_STYLE_OPTIONS: SegmentedOption<AltTabStyle>[] = [
  { value: 'spotlight', label: '无框镜面景深' },
  { value: 'coverflow', label: '居中 3D 封面流' }
]

export function SystemTakeoverPanel() {
  const settingsOpen = useHubStore((s) => s.ui.settingsOpen)
  const [state, setState] = useState<TakeoverState>(DEFAULT_STATE)
  const [busy, setBusy] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const refreshState = useCallback(async () => {
    try {
      const next = await getTakeoverState()
      setState(next)
      setErrorText(next.lastError ?? null)
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void refreshState()
    void onTakeoverStateChanged((next) => {
      if (disposed) return
      setState(next)
      setErrorText(next.lastError ?? null)
    })
      .then((off) => {
        if (disposed) off()
        else unlisten = off
      })
      .catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [refreshState])

  useEffect(() => {
    if (settingsOpen) void refreshState()
  }, [settingsOpen, refreshState])

  const enabledCount = TAKEOVER_ITEMS.reduce(
    (acc, item) => acc + (state.config[item.key] ? 1 : 0),
    0
  )

  const displayError = errorText ?? state.lastError
  const statusKind: RbStatusKind = busy
    ? 'running'
    : displayError
      ? 'error'
      : state.allEnabled
        ? 'success'
        : state.anyEnabled
          ? 'warning'
          : 'idle'

  const statusText = busy
    ? '处理中…'
    : state.allEnabled
      ? '全部接管中'
      : state.anyEnabled
        ? `已接管 ${enabledCount}/5`
        : '未接管'

  async function applyAction(task: () => Promise<TakeoverState>): Promise<void> {
    if (busy) return
    setBusy(true)
    setErrorText(null)
    try {
      const next = await task()
      setState(next)
      setErrorText(next.lastError ?? null)
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err))
      await refreshState()
    } finally {
      setBusy(false)
    }
  }

  function handleToggle(key: TakeoverToggleKey): void {
    const nextConfig: TakeoverConfig = {
      ...state.config,
      [key]: !state.config[key]
    }
    void applyAction(() => setTakeoverConfig(nextConfig))
  }

  function handleAltTabStyleChange(nextStyle: AltTabStyle): void {
    const nextConfig: TakeoverConfig = {
      ...state.config,
      altTabStyle: nextStyle
    }
    void applyAction(() => setTakeoverConfig(nextConfig))
  }

  function handleEnableAll(): void {
    void applyAction(() => enableAllTakeover())
  }

  function handleRestoreAll(): void {
    void applyAction(() => restoreAllTakeover())
  }

  return (
    <div className="flex flex-col gap-4" data-setting-anchor="system-takeover">
      <section className="sec-group flex flex-col" aria-label="一键接管">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
          系统接管
        </div>
        <div className="list-box lg-glass-card rounded-card overflow-hidden">
          <div className="set-row relative min-h-[52px] py-2 px-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <RbStatusMark status={statusKind} size={16} />
              <span className="set-label text-base font-semibold text-ink whitespace-nowrap">
                一键接管
              </span>
              <span
                className="tag border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]"
                role="status"
                aria-live="polite"
              >
                {statusText}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!state.allEnabled ? (
                <RbSpecularButton
                  variant="primary"
                  size="md"
                  loading={busy}
                  disabled={busy}
                  onClick={handleEnableAll}
                >
                  {busy ? '接管中…' : '一键全接管'}
                </RbSpecularButton>
              ) : null}
              {state.anyEnabled ? (
                <UiButton
                  variant={state.allEnabled ? 'primary' : 'secondary'}
                  size="md"
                  disabled={busy}
                  onClick={handleRestoreAll}
                >
                  一键还原 Windows
                </UiButton>
              ) : null}
            </div>
          </div>
          {displayError ? (
            <div
              className="py-2 px-3 border-t border-line text-xs text-danger break-words"
              role="alert"
            >
              {displayError}
            </div>
          ) : null}
        </div>
      </section>

      <section className="sec-group flex flex-col" aria-label="接管分项">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
          分项开关
        </div>
        <div className="list-box lg-glass-card rounded-card overflow-hidden">
          {TAKEOVER_ITEMS.map((item) => (
            <Fragment key={item.key}>
              <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                  {item.label}
                </span>
                <RbSquishSwitch
                  checked={state.config[item.key]}
                  disabled={busy}
                  label={item.label}
                  onToggle={() => handleToggle(item.key)}
                />
              </div>
              {item.key === 'altTabSwitcher' ? (
                <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                    切换器样式
                  </span>
                  <SegmentedControl
                    options={ALT_TAB_STYLE_OPTIONS}
                    value={state.config.altTabStyle === 'coverflow' ? 'coverflow' : 'spotlight'}
                    onChange={handleAltTabStyleChange}
                    name="takeover-alt-tab-style"
                    label="窗口切换器样式"
                    size="md"
                    layout="row"
                  />
                </div>
              ) : null}
            </Fragment>
          ))}
        </div>
      </section>
    </div>
  )
}

export default SystemTakeoverPanel
