/**
 * 系统与数据分区首屏直达组件：Windows 开机自启（含多路径冲突一键接管）+ 版本与手动更新检查。
 * - 完整保留多路径自启真实状态反映与「改为当前程序自启」一键接管；
 * - 同步提供「下次启动时检查更新」即时开关与版本更新说明展示。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { version as appVersion } from '../../../package.json'
import MotionSwitch from '@/components/MotionSwitch'
import { invokeHost } from '@/lib/desktop/desktop'
import { pushToast, saveIslandAppearancePatch, useHubStore } from '@/store'

interface StartupStatusPayload {
  enabled: boolean
  conflict: boolean
  stale?: boolean
  systemDisabled?: boolean
  configuredPath?: string | null
  configuredEnabled?: boolean
}

interface UpdatePayload {
  state: string
  current: string
  version?: string
  notes?: string
  details: string
}

export function SystemStartupUpdatePanel() {
  const autoCheckUpdates = useHubStore((s) => Boolean(s.ui.islandAppearance.autoCheckUpdates))
  const settingsOpen = useHubStore((s) => s.ui.settingsOpen)

  const [startupBusy, setStartupBusy] = useState(false)
  const [startupError, setStartupError] = useState('')
  const [startup, setStartup] = useState<StartupStatusPayload | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [update, setUpdate] = useState<UpdatePayload | null>(null)
  const [autoCheckBusy, setAutoCheckBusy] = useState(false)

  const startupBusyRef = useRef(false)
  startupBusyRef.current = startupBusy
  const updateBusyRef = useRef(false)
  updateBusyRef.current = updateBusy

  const startupSwitchChecked = Boolean(
    startup?.enabled || (startup?.conflict && startup?.configuredEnabled)
  )

  const refreshStartupStatus = useCallback(() => {
    if (startupBusyRef.current) return
    void invokeHost<StartupStatusPayload>('startup_status')
      .then((result) => {
        setStartup(result)
        setStartupError('')
      })
      .catch((error) => {
        setStartupError(String(error))
      })
  }, [])

  const loadStatus = useCallback(() => {
    refreshStartupStatus()
    void invokeHost<UpdatePayload | null>('last_deskhub_update')
      .then((result) => {
        if (!updateBusyRef.current && result) setUpdate(result)
      })
      .catch(() => {})
  }, [refreshStartupStatus])

  async function toggleStartup(): Promise<void> {
    if (startupBusy || !startup) return
    setStartupBusy(true)
    try {
      const nextEnabled = !startupSwitchChecked
      const takeover = Boolean(startup.conflict)
      const next = await invokeHost<StartupStatusPayload>('set_startup_enabled', {
        enabled: nextEnabled,
        takeover
      })
      setStartup(next)
      setStartupError('')
    } catch (error) {
      setStartupError(String(error))
    } finally {
      setStartupBusy(false)
    }
  }

  async function takeoverStartupForCurrent(): Promise<void> {
    if (startupBusy || !startup) return
    setStartupBusy(true)
    try {
      const next = await invokeHost<StartupStatusPayload>('set_startup_enabled', {
        enabled: true,
        takeover: true
      })
      setStartup(next)
      setStartupError('')
      pushToast('已将开机自启切换为当前程序', 'success')
    } catch (error) {
      setStartupError(String(error))
    } finally {
      setStartupBusy(false)
    }
  }

  async function toggleAutoCheckUpdates(): Promise<void> {
    if (autoCheckBusy) return
    const next = !autoCheckUpdates
    setAutoCheckBusy(true)
    try {
      await saveIslandAppearancePatch({ autoCheckUpdates: next })
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      setAutoCheckBusy(false)
    }
  }

  async function checkUpdate(): Promise<void> {
    if (updateBusy) return
    setUpdateBusy(true)
    try {
      const result = await invokeHost<UpdatePayload>('check_deskhub_updates')
      setUpdate(result)
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      setUpdateBusy(false)
    }
  }

  function openReleases(): void {
    void invokeHost('open_deskhub_release_page').catch((error) => pushToast(String(error), 'error'))
  }

  useEffect(() => {
    loadStatus()
    window.addEventListener('focus', refreshStartupStatus)
    return () => {
      window.removeEventListener('focus', refreshStartupStatus)
    }
  }, [loadStatus, refreshStartupStatus])

  useEffect(() => {
    if (settingsOpen) loadStatus()
  }, [settingsOpen, loadStatus])

  return (
    <>
      <section data-setting-anchor="system-startup" className="sec-group flex flex-col" aria-label="开机自启">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">开机自启</div>
        <div className="list-box lg-glass-card rounded-card overflow-hidden">
          <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
            <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">Windows 登录时启动</span>
            </span>
            <MotionSwitch
              checked={startupSwitchChecked}
              disabled={!startup || startupBusy}
              label="Windows 登录时启动"
              onToggle={() => void toggleStartup()}
            />
          </div>
        </div>
        {startupError ? (
          <p className="inline-feedback error my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-danger break-words" role="status">
            {startupError}
          </p>
        ) : startup?.conflict ? (
          <div className="startup-conflict-row" role="status">
            <p className="inline-feedback my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-ink-2 break-words">
              {startup.configuredEnabled
                ? `Windows 开机自启当前已开启，但指向另一目录的程序：${startup.configuredPath || '未知路径'}。`
                : `发现另一目录的自启项（已在系统启动应用/任务管理器中禁用）：${startup.configuredPath || '未知路径'}。`}
            </p>
            <button
              type="button"
              className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
              disabled={startupBusy}
              onClick={() => void takeoverStartupForCurrent()}
            >
              {startupBusy ? '切换中…' : '改为当前程序自启'}
            </button>
          </div>
        ) : startup?.stale ? (
          <p className="inline-feedback my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-ink-2 break-words" role="status">
            原自启路径已失效，开启右侧开关即可更新为当前程序。
          </p>
        ) : startup?.systemDisabled ? (
          <p className="inline-feedback my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-ink-2 break-words" role="status">
            已在系统「启动应用 / 任务管理器」中被禁用，重新开启右侧开关即可恢复。
          </p>
        ) : null}
      </section>

      <section data-setting-anchor="system-updates" className="sec-group flex flex-col" aria-label="版本与更新">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">版本与更新</div>
        <div className="list-box lg-glass-card rounded-card overflow-hidden">
          <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
            <span className="set-label text-base font-medium text-ink whitespace-nowrap">下次启动时检查更新</span>
            <MotionSwitch
              checked={autoCheckUpdates}
              disabled={autoCheckBusy}
              label="下次启动时检查更新"
              onToggle={() => void toggleAutoCheckUpdates()}
            />
          </div>
          <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
            <span className="set-label text-base font-medium text-ink whitespace-nowrap">DesktopHub Lite v{appVersion}</span>
            <div className="actions flex flex-wrap items-center gap-2">
              <button
                className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                type="button"
                disabled={updateBusy}
                onClick={() => void checkUpdate()}
              >
                {updateBusy ? '检查中…' : update?.state === 'error' ? '重试检查' : '检查更新'}
              </button>
              <button className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip" type="button" onClick={openReleases}>
                查看发布页
              </button>
            </div>
          </div>
        </div>
        {update ? (
          <p
            className={`inline-feedback my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm break-words ${update.state === 'error' ? 'error text-danger' : 'text-ink-2'}`}
            role="status"
          >
            当前 {update.current}
            {update.version ? <> · 发现 {update.version}</> : null}：{update.details}
          </p>
        ) : null}
        {update?.notes ? (
          <details>
            <summary>查看更新说明</summary>
            <pre className="release-notes">{update.notes}</pre>
          </details>
        ) : null}
      </section>
    </>
  )
}

export default SystemStartupUpdatePanel
