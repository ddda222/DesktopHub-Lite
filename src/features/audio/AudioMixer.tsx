import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type FormEvent
} from 'react'
import { setIslandPageStatus } from '../island/pageStatus'
import Icon from '@/components/Icon'
import { LiquidSurface } from '@/components/liquid-glass'
import MotionSwitch from '@/components/MotionSwitch'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { attachGsapPress, useGsapPulse, type GsapPulseConfig } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import type {
  AudioDevice,
  AudioSession as Session,
  AudioSnapshot as Snapshot,
  MixerVisibility
} from '@/lib/desktop/types'
import { useActiveMotionPreset, useHubStore } from '@/store'
import { buildMixerVisibilitySummary, type MixerVisibilityGroup } from './mixerVisibility'
import './audio.css'

export interface AudioMixerProps {
  active?: boolean
}

interface Setting {
  appKey: string
  deviceId: string
  volume: number
  muted: boolean
}

interface Profile {
  name: string
  settings: Setting[]
}

interface MixerPressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function MixerPressButton({ pressPose, children, ...rest }: MixerPressButtonProps) {
  const ref = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !pressPose) return
    return attachGsapPress(el, pressPose)
  }, [pressPose])
  return (
    <button ref={ref} {...rest}>
      {children}
    </button>
  )
}

function tidyDeviceName(name: string): string {
  return name.replace(/\s+/g, ' ').replace(/\s+\)/g, ')').trim()
}

function PulseStateDot({ active, pulseConfig }: { active: boolean; pulseConfig?: GsapPulseConfig | null }) {
  const ref = useRef<HTMLSpanElement | null>(null)
  useGsapPulse(ref, pulseConfig)
  return (
    <span
      ref={ref}
      className={`state-dot flex-none w-1.5 h-1.5 rounded-full ${
        active
          ? 'active bg-accent opacity-100 shadow-[0_0_0_3px_var(--accent-weak)]'
          : 'bg-ink-3 opacity-50'
      }`}
      aria-hidden="true"
    />
  )
}

export function AudioMixer({ active = true }: AudioMixerProps) {
  const mixerVisibility = useHubStore((s) => s.ui.mixerVisibility)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const [devices, setDevices] = useState<AudioDevice[]>([])
  const [sessions, setSessions] = useState<Session[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [switchingDeviceId, setSwitchingDeviceId] = useState('')
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [profileName, setProfileName] = useState('')
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [exclusive, setExclusive] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, number>>({})
  const [visibilityDrawerOpen, setVisibilityDrawerOpen] = useState(false)
  const [visibilitySaving, setVisibilitySaving] = useState(false)
  const [visibilityError, setVisibilityError] = useState('')

  useEscapeLayer(visibilityDrawerOpen, () => {
    if (!visibilitySaving) setVisibilityDrawerOpen(false)
  })

  useEffect(() => {
    if (!active) setVisibilityDrawerOpen(false)
  }, [active])
  const [hasScrollTop, setHasScrollTop] = useState(false)
  const [hasScrollBottom, setHasScrollBottom] = useState(false)

  const soundListRef = useRef<HTMLDivElement | null>(null)
  const busyRef = useRef(false)
  const exclusiveRef = useRef(false)
  const activeRef = useRef(active)
  const draftsRef = useRef<Record<string, number>>({})
  const draftVersionsRef = useRef<Record<string, number>>({})
  const queuedUpdatesRef = useRef<Map<string, { volume?: number; muted?: boolean; revision: number }>>(
    new Map()
  )
  const sessionsRef = useRef<Session[]>([])
  const writingSessionRef = useRef(false)
  const disposedRef = useRef(false)
  const sequenceRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const confirmDeleteTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  busyRef.current = busy
  exclusiveRef.current = exclusive
  activeRef.current = active
  draftsRef.current = drafts
  sessionsRef.current = sessions

  const visibleDevices = useMemo(() => {
    const hidden = mixerVisibility.devices
    return devices.filter((dev) => !Object.hasOwn(hidden, dev.id))
  }, [devices, mixerVisibility.devices])

  useEffect(() => {
    const def = devices.find((d) => d.isDefault)
    setIslandPageStatus('audio', def ? def.name : '', '输出中')
  }, [devices])

  const visibleSessions = useMemo(() => {
    return sessions.filter(
      (row) =>
        !Object.hasOwn(mixerVisibility.devices, row.deviceId) &&
        (row.appKey === null || !Object.hasOwn(mixerVisibility.apps, row.appKey))
    )
  }, [sessions, mixerVisibility])

  const visibilitySummary = useMemo(
    () => buildMixerVisibilitySummary({ devices, sessions, warnings }, mixerVisibility),
    [devices, sessions, warnings, mixerVisibility]
  )

  const activeProfile = useMemo(
    () =>
      profiles.find(
        (p) =>
          p.settings.length > 0 &&
          p.settings.every((s) => {
            const rows = sessions.filter((row) => row.appKey === s.appKey && row.deviceId === s.deviceId)
            return (
              rows.length > 0 &&
              rows.every((row) => Math.abs(row.volume - s.volume) <= 1 && row.muted === s.muted)
            )
          })
      )?.name,
    [profiles, sessions]
  )

  const syncSoundListScroll = useCallback(() => {
    const el = soundListRef.current
    if (!el || el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + 2) {
      setHasScrollTop(false)
      setHasScrollBottom(false)
      return
    }
    setHasScrollTop(el.scrollTop > 2)
    setHasScrollBottom(el.scrollTop + el.clientHeight < el.scrollHeight - 2)
  }, [])

  useEffect(() => {
    const el = soundListRef.current
    syncSoundListScroll()
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => syncSoundListScroll())
    observer.observe(el)
    return () => observer.disconnect()
  }, [visibleSessions.length, syncSoundListScroll])

  // 在另一个窗口隐藏正拖动的行时，滑块可能收不到 change，释放草稿以继续轮询。
  useEffect(() => {
    setDrafts((prev) => {
      const keys = Object.keys(prev)
      if (!keys.length) return prev
      let changed = false
      const next = { ...prev }
      for (const id of keys) {
        if (!visibleSessions.some((row) => row.id === id)) {
          delete next[id]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [visibleSessions])

  const setNoticeMessage = useCallback((text: string) => {
    setNotice(text)
    clearTimeout(noticeTimerRef.current)
    if (text) {
      noticeTimerRef.current = setTimeout(() => {
        setNotice('')
      }, 4200)
    }
  }, [])

  const clearConfirmDelete = useCallback(() => {
    clearTimeout(confirmDeleteTimerRef.current)
    confirmDeleteTimerRef.current = undefined
    setConfirmDeleteProfile('')
  }, [])

  const armConfirmDelete = useCallback((name: string) => {
    clearTimeout(confirmDeleteTimerRef.current)
    setConfirmDeleteProfile(name)
    confirmDeleteTimerRef.current = setTimeout(() => {
      setConfirmDeleteProfile((curr) => (curr === name ? '' : curr))
      confirmDeleteTimerRef.current = undefined
    }, 3000)
  }, [])

  const refresh = useCallback(async () => {
    if (busyRef.current || Object.keys(draftsRef.current).length || !activeRef.current) return
    const ticket = ++sequenceRef.current
    try {
      const snapshot = await invokeHost<Snapshot>('list_audio_sessions')
      if (!disposedRef.current && ticket === sequenceRef.current) {
        setDevices(snapshot.devices)
        setSessions(snapshot.sessions)
        setWarnings(snapshot.warnings)
        setReadError('')
      }
    } catch (e) {
      if (!disposedRef.current && ticket === sequenceRef.current) {
        setReadError(String(e))
        setSessions([])
      }
    }
  }, [])

  useEffect(() => {
    if (active) {
      void refresh()
      requestAnimationFrame(syncSoundListScroll)
    }
  }, [active, refresh, syncSoundListScroll])

  useEffect(() => {
    disposedRef.current = false
    let stopAudioWatch: (() => void) | undefined

    void (async () => {
      try {
        const rows = await invokeHost<Profile[]>('list_audio_profiles')
        if (!disposedRef.current) setProfiles(rows)
      } catch (e) {
        if (!disposedRef.current) setError(String(e))
      }
    })()

    void listenHost<void>('audio-devices-changed', () => {
      if (!disposedRef.current) void refresh()
    })
      .then((off) => {
        if (disposedRef.current) off()
        else stopAudioWatch = off
      })
      .catch(() => {})

    function poll(): void {
      if (!document.hidden) void refresh()
      timerRef.current = setTimeout(poll, 2500)
    }
    poll()

    return () => {
      disposedRef.current = true
      sequenceRef.current++
      queuedUpdatesRef.current.clear()
      clearTimeout(timerRef.current)
      clearTimeout(noticeTimerRef.current)
      clearTimeout(confirmDeleteTimerRef.current)
      stopAudioWatch?.()
    }
  }, [refresh])

  async function toggleVisibilityItem(
    group: MixerVisibilityGroup,
    item: Pick<AudioDevice, 'id' | 'name'>,
    visible: boolean
  ): Promise<void> {
    if (visibilitySaving) return
    setVisibilityError('')
    setVisibilitySaving(true)
    try {
      const nextVisibility = await invokeHost<MixerVisibility>('set_mixer_item_visible', {
        kind: group === 'devices' ? 'device' : 'app',
        id: item.id,
        name: item.name,
        visible
      })
      useHubStore.setState((prev) => ({ ui: { ...prev.ui, mixerVisibility: nextVisibility } }))
    } catch (e) {
      setVisibilityError(`保存失败：${String(e)}`)
    } finally {
      setVisibilitySaving(false)
    }
  }

  function draftVolumeValue(id: string, value: number): void {
    sequenceRef.current++
    draftVersionsRef.current[id] = (draftVersionsRef.current[id] ?? 0) + 1
    setDrafts((prev) => ({ ...prev, [id]: value }))
  }

  function displayedVolume(session: Session): number {
    return Math.round(Math.max(0, Math.min(100, drafts[session.id] ?? session.volume)))
  }

  async function switchOutputDevice(device: AudioDevice): Promise<void> {
    if (busyRef.current || switchingDeviceId || device.isDefault) return
    setSwitchingDeviceId(device.id)
    setBusy(true)
    setExclusive(true)
    sequenceRef.current++
    setError('')
    try {
      const snapshot = await invokeHost<Snapshot>('set_default_audio_device', { deviceId: device.id })
      if (!disposedRef.current) {
        setDevices(snapshot.devices)
        setSessions(snapshot.sessions)
        setWarnings(snapshot.warnings)
        setNoticeMessage(`已切换默认输出：${device.name}`)
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      setSwitchingDeviceId('')
      setBusy(false)
      setExclusive(false)
    }
  }

  async function updateSession(session: Session, volume?: number, muted?: boolean): Promise<void> {
    if (exclusiveRef.current || disposedRef.current) return
    const previous = queuedUpdatesRef.current.get(session.id)
    queuedUpdatesRef.current.set(session.id, {
      volume: volume ?? previous?.volume,
      muted: muted ?? previous?.muted,
      revision: draftVersionsRef.current[session.id] ?? 0
    })
    if (writingSessionRef.current) return
    writingSessionRef.current = true
    setBusy(true)
    sequenceRef.current++
    setError('')
    try {
      while (queuedUpdatesRef.current.size && !disposedRef.current) {
        const entry = queuedUpdatesRef.current.entries().next().value
        if (!entry) break
        const [id, change] = entry
        queuedUpdatesRef.current.delete(id)
        try {
          const rowName = sessionsRef.current.find((item) => item.id === id)?.name
          const actual = await invokeHost<Session>('update_audio_session', {
            id,
            volume: change.volume ?? null,
            muted: change.muted ?? null
          })
          if (!disposedRef.current) {
            setSessions((prev) => prev.map((item) => (item.id === id ? { ...item, ...actual } : item)))
            setNoticeMessage(`${actual.name || rowName || '应用'}：已读取系统实际状态`)
          }
        } catch (e) {
          if (!disposedRef.current) {
            setError(String(e))
            try {
              const snapshot = await invokeHost<Snapshot>('list_audio_sessions')
              if (!disposedRef.current) {
                setSessions(snapshot.sessions)
                setWarnings(snapshot.warnings)
              }
            } catch {
              if (!disposedRef.current) setSessions([])
            }
          }
        } finally {
          if (
            !queuedUpdatesRef.current.has(id) &&
            (draftVersionsRef.current[id] ?? 0) === change.revision
          ) {
            setDrafts((prev) => {
              if (!(id in prev)) return prev
              const next = { ...prev }
              delete next[id]
              return next
            })
          }
        }
      }
    } finally {
      writingSessionRef.current = false
      setBusy(false)
    }
  }

  async function applyProfile(index: number): Promise<void> {
    if (busyRef.current) return
    const profile = profiles[index]
    if (!profile) return
    setBusy(true)
    setExclusive(true)
    sequenceRef.current++
    setError('')
    try {
      const result = await invokeHost<{
        applied: number
        skipped: number
        failed: string[]
        snapshot: Snapshot
      }>('apply_audio_profile', { name: profile.name })
      if (!disposedRef.current) {
        setDevices(result.snapshot.devices)
        setSessions(result.snapshot.sessions)
        setWarnings(result.snapshot.warnings)
        setNoticeMessage(
          `「${profile.name}」：成功 ${result.applied} 个会话，跳过 ${result.skipped} 个未运行应用/设备${
            result.failed.length ? `，失败 ${result.failed.length} 个` : ''
          }。`
        )
        setError(result.failed.join('；'))
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      setBusy(false)
      setExclusive(false)
    }
  }

  async function deleteProfile(name: string): Promise<void> {
    if (busyRef.current) return
    if (confirmDeleteProfile !== name) {
      armConfirmDelete(name)
      return
    }
    clearConfirmDelete()
    setBusy(true)
    setExclusive(true)
    setError('')
    try {
      const updated = await invokeHost<Profile[]>('delete_audio_profile', { name })
      if (!disposedRef.current) {
        setProfiles(updated)
        setNoticeMessage(`已删除声音配置「${name}」`)
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      setBusy(false)
      setExclusive(false)
    }
  }

  async function saveProfile(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busyRef.current) return
    const name = profileName.trim()
    if (!name) {
      setError('先给声音配置起个名字。')
      return
    }
    const settings: Setting[] = []
    for (const row of sessions) {
      if (!row.appKey) continue
      const previous = settings.find((s) => s.appKey === row.appKey && s.deviceId === row.deviceId)
      if (previous && (previous.volume !== row.volume || previous.muted !== row.muted)) {
        setError(`${row.name} 在同一设备有多个不同音量的会话，请先统一再保存。`)
        return
      }
      if (!previous) {
        settings.push({
          appKey: row.appKey,
          deviceId: row.deviceId,
          volume: row.volume,
          muted: row.muted
        })
      }
    }
    if (!settings.length) {
      setError('没有可保存的应用会话。')
      return
    }
    const profile = { name, settings }
    setBusy(true)
    setExclusive(true)
    setError('')
    try {
      const updated = await invokeHost<Profile[]>('save_audio_profile', { profile })
      if (!disposedRef.current) {
        setProfiles(updated)
        setProfileName('')
        setNoticeMessage(`已保存「${name}」`)
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      setBusy(false)
      setExclusive(false)
    }
  }

  const buttonTap = busy || reducedMotion ? undefined : motionPreset.buttonTap
  const plainButtonTap = reducedMotion ? undefined : motionPreset.buttonTap

  const hasSavableSession = useMemo(() => sessions.some((row) => Boolean(row.appKey)), [sessions])

  const headingBtnCls =
    'refresh-btn inline-flex items-center gap-1 h-[26px] px-2 border-0 rounded-tile bg-transparent text-ink-2 text-xs font-medium cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] hover:enabled:bg-[var(--glass-hover-bg)] hover:enabled:text-ink disabled:opacity-55 disabled:cursor-not-allowed'

  return (
    <section
      className="audio-mixer relative flex flex-col h-[356px] max-h-[356px] min-h-0 overflow-hidden text-ink text-sm"
      aria-label="应用声音调音台"
    >
      <LiquidSurface flat variant="card" className="mixer-heading shrink-0 flex justify-between items-center gap-2 min-h-7 mb-1.5 rounded-tile px-2.5 py-1">
        <div className="mixer-title-wrap inline-flex items-center gap-2 font-semibold text-[13px] tracking-[0.01em] text-ink">
          <span>应用声音</span>
        </div>
        <div className="mixer-heading-actions inline-flex items-center gap-1">
          <button
            type="button"
            className={`${headingBtnCls} manage-btn ${
              visibilityDrawerOpen ? 'is-open bg-[var(--active)] text-ink' : ''
            }`}
            aria-expanded={visibilityDrawerOpen}
            onClick={() => setVisibilityDrawerOpen((v) => !v)}
          >
            管理显示项
            {visibilitySummary.totalHiddenCount > 0 && (
              <span className="hidden-count-badge inline-flex items-center justify-center min-w-4 h-4 px-[5px] rounded-full bg-accent-weak text-accent-ink text-[10.5px] font-semibold tabular-nums">
                {visibilitySummary.totalHiddenCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className={headingBtnCls}
            disabled={busy}
            onClick={() => void refresh()}
          >
            刷新会话
          </button>
        </div>
      </LiquidSurface>

      <div className="audio-body relative flex flex-1 min-h-0 flex-col">
        {visibilityDrawerOpen && (
          <div
            className="visibility-drawer lg-glass-panel scroll-y absolute inset-0 z-20 overflow-y-auto overscroll-contain px-3 pt-2 pb-6 rounded-card flex flex-col gap-2"
            role="region"
            aria-label="管理调音台显示项"
          >
            <div className="drawer-head flex items-center justify-end gap-2 text-[11px] text-ink-2">
              <button
                type="button"
                className="drawer-close h-6 px-[9px] border-0 rounded-tile bg-transparent shadow-[inset_0_0_0_1px_var(--line-strong)] text-ink-2 text-[11px] font-medium cursor-pointer transition-colors duration-[var(--dur-fast)] hover:bg-[var(--hover)] hover:text-ink"
                onClick={() => setVisibilityDrawerOpen(false)}
              >
                完成
              </button>
            </div>
            {visibilityError && (
              <p className="mixer-error shrink-0 text-danger text-[11px] leading-[1.6] mt-1 mx-0 mb-0" role="alert">
                {visibilityError}
              </p>
            )}
            <div className="drawer-group flex flex-col gap-1 pt-1">
              <div className="drawer-group-title text-[11px] font-semibold tracking-[0.06em] text-ink-2">
                输出设备
              </div>
              {visibilitySummary.devices.map((row) => (
                <div key={`dev-${row.id}`} className="drawer-row flex items-center justify-between gap-2 py-1">
                  <span className="drawer-row-text flex-1 min-w-0 flex flex-col gap-px">
                    <span className="drawer-row-name text-sm text-ink [overflow-wrap:anywhere]">{row.name}</span>
                    {row.sameName && (
                      <small className="drawer-row-meta text-[11px] text-ink-2 [overflow-wrap:anywhere]">
                        {row.id}
                      </small>
                    )}
                    {row.missing && (
                      <small className="drawer-row-meta text-[11px] text-ink-2 [overflow-wrap:anywhere]">
                        当前未检测到
                      </small>
                    )}
                  </span>
                  <MotionSwitch
                    checked={row.visible}
                    disabled={visibilitySaving}
                    label={`显示输出设备：${row.name}`}
                    onToggle={() => void toggleVisibilityItem('devices', row, !row.visible)}
                  />
                </div>
              ))}
              {!visibilitySummary.devices.length && (
                <p className="drawer-empty mt-1 mb-0 text-[11px] text-ink-2">暂无可用的输出设备。</p>
              )}
            </div>
            <div className="drawer-group flex flex-col gap-1 pt-1">
              <div className="drawer-group-title text-[11px] font-semibold tracking-[0.06em] text-ink-2">
                应用会话
              </div>
              {visibilitySummary.apps.map((row) => (
                <div key={`app-${row.id}`} className="drawer-row flex items-center justify-between gap-2 py-1">
                  <span className="drawer-row-text flex-1 min-w-0 flex flex-col gap-px">
                    <span className="drawer-row-name text-sm text-ink [overflow-wrap:anywhere]">{row.name}</span>
                    {row.sameName && (
                      <small className="drawer-row-meta text-[11px] text-ink-2 [overflow-wrap:anywhere]">
                        {row.id}
                      </small>
                    )}
                    {row.missing && (
                      <small className="drawer-row-meta text-[11px] text-ink-2 [overflow-wrap:anywhere]">
                        当前没有声音会话
                      </small>
                    )}
                  </span>
                  <MotionSwitch
                    checked={row.visible}
                    disabled={visibilitySaving}
                    label={`显示应用：${row.name}`}
                    onToggle={() => void toggleVisibilityItem('apps', row, !row.visible)}
                  />
                </div>
              ))}
              {!visibilitySummary.apps.length && (
                <p className="drawer-empty mt-1 mb-0 text-[11px] text-ink-2">暂无可识别的应用。</p>
              )}
            </div>
          </div>
        )}

      {visibleDevices.length > 0 && (
        <div
          className="output-devices shrink-0 flex flex-wrap content-start gap-[5px] px-1 mb-2"
          role="group"
          aria-label="默认音频输出设备"
        >
          {visibleDevices.map((dev) => (
            <MixerPressButton
              key={dev.id}
              pressPose={buttonTap}
              type="button"
              className={`device-chip inline-flex min-w-0 max-w-full items-start gap-1.5 h-auto min-h-[26px] px-2.5 py-1 border-0 rounded-tile text-sm leading-tight text-left cursor-pointer transition-[background-color,color,box-shadow,transform] duration-[var(--dur-fast)] disabled:cursor-not-allowed ${
                dev.isDefault
                  ? 'active lg-glass-selected text-ink font-semibold'
                  : 'lg-glass-chip text-ink-2 font-medium hover:enabled:text-ink'
              }${switchingDeviceId === dev.id ? ' switching opacity-65 cursor-wait' : ''}`}
              disabled={busy}
              aria-pressed={Boolean(dev.isDefault)}
              title={dev.isDefault ? `当前默认输出：${dev.name}` : `点击切换默认输出为：${dev.name}`}
              onClick={() => void switchOutputDevice(dev)}
            >
              <i
                className={`dev-dot flex-none mt-[5px] w-1.5 h-1.5 rounded-full ${
                  dev.isDefault
                    ? 'bg-accent opacity-100 shadow-[0_0_0_3px_var(--accent-weak)]'
                    : 'bg-current opacity-45'
                }`}
                aria-hidden="true"
              />
              <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{tidyDeviceName(dev.name)}</span>
            </MixerPressButton>
          ))}
        </div>
      )}

      {profiles.length > 0 && (
        <div
          className="sound-profiles shrink-0 flex flex-wrap items-center gap-0.5 mb-1 px-1"
          aria-label="声音配置"
        >
          {profiles.map((profile, i) => {
            const isActiveProfile = activeProfile === profile.name
            const isConfirmDel = confirmDeleteProfile === profile.name
            return (
              <div key={profile.name} className="profile-chip inline-flex items-center gap-px">
                <MixerPressButton
                  pressPose={buttonTap}
                  type="button"
                  className={`profile-apply h-6 pl-2 pr-1 border-0 rounded-chip text-[11.5px] cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] ${
                    isActiveProfile
                      ? 'bg-[var(--active)] text-ink font-semibold'
                      : 'bg-transparent text-ink-2 font-medium hover:enabled:bg-[var(--hover)] hover:enabled:text-ink'
                  }`}
                  disabled={busy}
                  aria-pressed={isActiveProfile}
                  onClick={() => {
                    clearConfirmDelete()
                    void applyProfile(i)
                  }}
                >
                  {profile.name}
                </MixerPressButton>
                <button
                  type="button"
                  className={`profile-del inline-flex items-center justify-center min-w-6 h-6 px-1 border-0 rounded-chip text-xs leading-none cursor-pointer transition-[background-color,color] duration-[var(--dur-fast)] ${
                    isConfirmDel
                      ? 'is-confirm bg-[var(--active)] text-ink font-semibold'
                      : 'bg-transparent text-ink-2 hover:enabled:bg-[var(--hover)] hover:enabled:text-ink'
                  }`}
                  disabled={busy}
                  title={
                    isConfirmDel
                      ? `再次点击确认删除「${profile.name}」`
                      : `删除配置「${profile.name}」`
                  }
                  aria-label={isConfirmDel ? `确认删除 ${profile.name}` : `删除 ${profile.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    void deleteProfile(profile.name)
                  }}
                >
                  {isConfirmDel ? '删' : '×'}
                </button>
              </div>
            )
          })}
        </div>
      )}

      {!sessions.length ? (
        <LiquidSurface
          flat
          variant="card"
          className="mixer-empty-card flex-1 min-h-0 flex flex-col items-center justify-center gap-1 my-1 px-3 py-4 rounded-card text-center"
          role="status"
        >
          <span
            className="empty-guide-icon lg-glass-chip grid place-items-center w-[34px] h-[34px] mb-1 rounded-tile text-ink-2"
            aria-hidden="true"
          >
            <Icon name="volume" size={20} />
          </span>
          <strong className="empty-guide-title text-[13px] font-semibold text-ink">
            {readError ? '暂时无法读取音频会话' : '暂无音频会话'}
          </strong>
          <MixerPressButton
            pressPose={buttonTap}
            type="button"
            className="empty-guide-cta inline-flex items-center justify-center gap-1 h-7 mt-1 px-3 border-0 rounded-tile bg-accent text-accent-text text-sm font-medium cursor-pointer transition-colors duration-[var(--dur-fast)] hover:enabled:bg-accent-hover disabled:opacity-55 disabled:cursor-not-allowed"
            disabled={busy}
            onClick={() => void refresh()}
          >
            <Icon name="refresh" size={13} />
            <span>刷新音频会话</span>
          </MixerPressButton>
        </LiquidSurface>
      ) : !visibleSessions.length ? (
        <LiquidSurface
          flat
          variant="card"
          className="mixer-empty-card flex-1 min-h-0 flex flex-col items-center justify-center gap-1 my-1 px-3 py-4 rounded-card text-center"
          role="status"
        >
          <span
            className="empty-guide-icon lg-glass-chip grid place-items-center w-[34px] h-[34px] mb-1 rounded-tile text-ink-2"
            aria-hidden="true"
          >
            <Icon name="eye-off" size={20} />
          </span>
          <strong className="empty-guide-title text-[13px] font-semibold text-ink">
            当前音频条目均已隐藏
          </strong>
          <MixerPressButton
            pressPose={plainButtonTap}
            type="button"
            className="empty-guide-cta inline-flex items-center justify-center gap-1 h-7 mt-1 px-3 border-0 rounded-tile bg-accent text-accent-text text-sm font-medium cursor-pointer transition-colors duration-[var(--dur-fast)] hover:enabled:bg-accent-hover"
            onClick={() => setVisibilityDrawerOpen(true)}
          >
            <span>打开管理显示项</span>
          </MixerPressButton>
        </LiquidSurface>
      ) : (
        <div
          ref={soundListRef}
          className={`sound-list scroll-y flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col gap-0 pl-1 pr-2 pb-2 mb-0 border-y border-line rounded-none bg-transparent divide-line${
            hasScrollTop ? ' has-scroll-top' : ''
          }${hasScrollBottom ? ' has-scroll-bottom' : ''}`}
          onScroll={syncSoundListScroll}
        >
          {visibleSessions.map((session) => {
            const vol = displayedVolume(session)
            const isActive = Boolean(session.active && !session.muted)
            return (
              <div
                key={session.id}
                className={`sound-channel lg-glass-card my-0.5 shrink-0 flex flex-col gap-1.5 rounded-tile px-2.5 pt-[7px] pb-2 transition-colors duration-[var(--dur-fast)]${
                  session.muted ? ' muted' : ''
                }`}
              >
                <div className="channel-top flex flex-col gap-1 min-w-0">
                  <div className="channel-info flex items-center gap-2 min-w-0">
                    <PulseStateDot
                      active={isActive}
                      pulseConfig={
                        isActive && !reducedMotion
                          ? { scale: [1, 1.35], opacity: [0.8, 1], duration: 1.6 }
                          : null
                      }
                    />
                    <strong
                      className={`min-w-0 flex-1 text-[13px] font-medium truncate ${
                        session.muted ? 'text-ink-2' : 'text-ink'
                      }`}
                      title={session.name}
                    >
                      {session.name}
                    </strong>
                    {session.muted && (
                      <span className="mute-status flex-none text-ink-2 text-[11px] font-medium">
                        静音
                      </span>
                    )}
                    <MixerPressButton
                      pressPose={buttonTap}
                      type="button"
                      className="mute flex-none h-[22px] px-2 border-0 rounded-[7px] bg-transparent text-ink-2 text-[11.5px] font-medium cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] hover:enabled:bg-[var(--hover)] hover:enabled:text-ink disabled:opacity-55"
                      disabled={busy}
                      aria-pressed={session.muted}
                      aria-label={`${session.muted ? '取消' : ''}静音${session.name}`}
                      onClick={() => void updateSession(session, undefined, !session.muted)}
                    >
                      {session.muted ? '恢复' : '静音'}
                    </MixerPressButton>
                  </div>
                  <small
                    className="device-name block min-w-0 pl-[14px] text-ink-2 text-[11.5px] leading-snug [overflow-wrap:anywhere]"
                    title={session.deviceName}
                  >
                    {tidyDeviceName(session.deviceName)}
                  </small>
                </div>
                <div
                  className="volume-control grid grid-cols-[minmax(0,1fr)_38px] items-center gap-3"
                  style={
                    {
                      '--volume-progress': `calc(7px + ${vol}% - ${(vol * 0.14).toFixed(2)}px)`,
                      '--volume-fill': session.muted ? 'var(--text-3)' : 'var(--accent)'
                    } as CSSProperties
                  }
                >
                  <input
                    className="volume-slider appearance-none block min-w-0 w-full h-[22px] m-0 px-0 py-[5px] border-0 bg-transparent cursor-pointer accent-[var(--accent)] disabled:cursor-wait disabled:opacity-55"
                    value={vol}
                    disabled={exclusive}
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    aria-label={`${session.name}音量`}
                    aria-valuetext={`${vol}%${session.muted ? '，已静音' : ''}`}
                    onChange={(e) => draftVolumeValue(session.id, Number(e.target.value))}
                    onPointerUp={(e) =>
                      void updateSession(session, Number((e.target as HTMLInputElement).value))
                    }
                    onKeyUp={(e) => {
                      if (
                        e.key === 'ArrowLeft' ||
                        e.key === 'ArrowRight' ||
                        e.key === 'ArrowUp' ||
                        e.key === 'ArrowDown' ||
                        e.key === 'Home' ||
                        e.key === 'End' ||
                        e.key === 'PageUp' ||
                        e.key === 'PageDown'
                      ) {
                        void updateSession(session, Number((e.target as HTMLInputElement).value))
                      }
                    }}
                  />
                  <output
                    className="volume-readout flex shrink-0 items-baseline justify-end gap-px min-w-0 whitespace-nowrap text-ink-2 text-[11.5px] font-mono tabular-nums"
                    aria-hidden="true"
                  >
                    <b className="text-[11.5px] font-medium text-ink-2">{vol}</b>
                    <span className="text-ink-2 text-[11px]">%</span>
                  </output>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <form
        className="save-profile shrink-0 flex items-center gap-1.5 mt-1.5 px-1"
        onSubmit={(e) => void saveProfile(e)}
      >
        <input
          className="lg-glass-input min-w-0 flex-1 h-7 px-[9px] rounded-chip font-sans text-[11.5px] text-ink placeholder:text-ink-2 transition-shadow duration-[var(--dur-fast)]"
          value={profileName}
          onChange={(e) => setProfileName(e.target.value)}
          maxLength={20}
          placeholder="预设名称"
          aria-label="声音配置名称"
        />
        <button
          className="lg-glass-chip h-7 px-2.5 rounded-chip text-ink text-[11.5px] font-medium whitespace-nowrap cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] disabled:opacity-55 disabled:cursor-not-allowed"
          type="submit"
          disabled={busy || !hasSavableSession}
        >
          保存配置
        </button>
      </form>

      {(notice || error || readError || warnings.length > 0) && (
        <div className="mixer-feedback-stack shrink-0 flex flex-col gap-1 mt-1.5 px-1 pb-2 max-h-[64px] overflow-y-auto scroll-y">
          {notice && (
            <p className="mixer-feedback text-[11px] text-ink-2 leading-[1.55] m-0" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="mixer-error text-danger text-[11px] leading-[1.6] m-0" role="alert">
              {error}
            </p>
          )}
          {readError && (
            <p className="mixer-error text-danger text-[11px] leading-[1.6] m-0" role="alert">
              {readError}
            </p>
          )}
          {warnings.map((warning) => (
            <p key={warning} className="mixer-notice text-[11px] text-ink-2 leading-[1.6] m-0">
              {warning}
            </p>
          ))}
        </div>
      )}
      </div>
    </section>
  )
}

export default AudioMixer
