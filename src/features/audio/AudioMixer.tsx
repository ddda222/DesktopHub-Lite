import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes
} from 'react'
import { setIslandPageStatus } from '../island/pageStatus'
import { DirectionalPane, useDirectionalStagger } from '@/components/DirectionalPane'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import { ThemedSelect } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { LiquidSurface } from '@/components/liquid-glass'
import MotionSwitch from '@/components/MotionSwitch'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { attachGsapPress } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION, type GsapPose } from '@/lib/motionPresets'
import {
  connectBluetoothDevice,
  connectWifiNetwork,
  disconnectBluetoothDevice,
  disconnectWifiNetwork,
  EMPTY_CONNECTIVITY,
  getConnectivityState,
  invokeHost,
  listBluetoothDevices,
  listWifiNetworks,
  listenHost,
  onConnectivityState,
  openConnectivitySettings,
  setBluetoothEnabled,
  setWifiEnabled,
  type BluetoothDeviceItem,
  type ConnectivitySettingsKind,
  type ConnectivitySnapshot,
  type WifiNetworkItem
} from '@/lib/desktop/desktop'
import type {
  AudioDevice,
  AudioSession as Session,
  AudioSnapshot as Snapshot,
  HubApp,
  MixerVisibility
} from '@/lib/desktop/types'
import { iconFor, useActiveMotionPreset, useHubStore } from '@/store'
import {
  buildConnectivityToggleAriaLabel,
  clampMasterVolume,
  needsWifiPasswordPrompt,
  resolveBluetoothCategoryIcon,
  resolveConnectivityAccessNotice,
  resolveWifiSignalLevel
} from './connectivityFormat'
import {
  buildMixerVisibilitySummary,
  selectVisibleAudioSessions,
  type MixerVisibilityGroup
} from './mixerVisibility'
import './audio.css'

export interface AudioMixerProps {
  active?: boolean
}

interface SystemAudioOverview {
  volume: number
  muted: boolean
  playing: boolean
}

interface SystemVolumeFeedbackPayload {
  volume: number
  muted: boolean
  source?: string
}

interface MasterVolumeChange {
  volume: number
  muted?: boolean
  revision: number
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

function normalizeMatchToken(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw
    .toLowerCase()
    .replace(/\.exe$/i, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
}

function resolveSessionAppIcon(
  session: Session,
  apps: readonly HubApp[],
  icons: Record<string, string>
): string {
  const keyTok = normalizeMatchToken(session.appKey)
  const nameTok = normalizeMatchToken(session.name)
  if (!keyTok && !nameTok) return ''
  for (const app of apps) {
    const targetName = app.target.split(/[\\/]/).pop() ?? app.target
    const appToks = [
      normalizeMatchToken(app.name),
      normalizeMatchToken(targetName),
      normalizeMatchToken(app.id)
    ].filter(Boolean)
    if (
      (keyTok && appToks.some((t) => t === keyTok || (t.length >= 3 && keyTok.includes(t)) || (keyTok.length >= 3 && t.includes(keyTok)))) ||
      (nameTok && appToks.some((t) => t === nameTok || (t.length >= 3 && nameTok.includes(t)) || (nameTok.length >= 3 && t.includes(nameTok))))
    ) {
      const url = icons[app.target] ?? iconFor(app.target)
      if (url) return url
    }
  }
  return ''
}

function sessionInitialChar(name: string): string {
  const clean = name.trim()
  if (!clean) return '♪'
  return Array.from(clean)[0]?.toUpperCase() || '♪'
}

interface SlimVolumeSliderProps {
  value: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  muted?: boolean
  ariaLabel: string
  ariaValuetext: string
  variant: 'master' | 'app'
  className?: string
  onChange: (next: number) => void
  onCommit?: (next: number) => void
}

const EMBED_COMMIT_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

/**
 * 纤细精工横向音量滑轨：
 * - 主音量采用 6px 圆角细轨 + 常显 12px 精致圆点拇指；
 * - 应用混音采用 4px 细轨 + 悬停/拖拽/聚焦显现的 10px 圆点；
 * - 完整复用主题 v3 的 --slider-track / --slider-fill / --slider-knob-* Token。
 */
function SlimVolumeSlider({
  value,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  muted = false,
  ariaLabel,
  ariaValuetext,
  variant,
  className = '',
  onChange,
  onCommit
}: SlimVolumeSliderProps) {
  const [dragging, setDragging] = useState(false)
  const clamped = Math.max(min, Math.min(max, value))
  const span = Math.max(1, max - min)
  const ratio = (clamped - min) / span

  return (
    <div
      className={`audio-slim-slider is-${variant}${muted ? ' is-muted' : ''}${
        dragging ? ' is-dragging' : ''
      }${disabled ? ' is-disabled' : ''} ${className}`}
      onWheel={(e) => {
        if (disabled) return
        // 在细滑轨上滚动微调音量，避免误翻页
        e.stopPropagation()
        e.preventDefault()
        const delta = e.deltaY < 0 ? 4 : -4
        const next = Math.max(min, Math.min(max, clamped + delta))
        if (next !== clamped) {
          onChange(next)
          onCommit?.(next)
        }
      }}
    >
      <div className="audio-slim-rail" aria-hidden="true">
        <div
          className="audio-slim-fill"
          style={{ transform: `scaleX(${ratio.toFixed(4)})` }}
        />
      </div>
      <span
        className="audio-slim-knob"
        style={{ left: `${(ratio * 100).toFixed(2)}%` }}
        aria-hidden="true"
      />
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={clamped}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-valuetext={ariaValuetext}
        className="audio-slim-input"
        onPointerDown={() => {
          if (!disabled) setDragging(true)
        }}
        onPointerUp={(e) => {
          setDragging(false)
          onCommit?.(Number((e.target as HTMLInputElement).value))
        }}
        onPointerCancel={() => setDragging(false)}
        onBlur={() => setDragging(false)}
        onChange={(e) => onChange(Number(e.target.value))}
        onKeyUp={(e) => {
          if (EMBED_COMMIT_KEYS.has(e.key)) {
            onCommit?.(Number((e.target as HTMLInputElement).value))
          }
        }}
      />
    </div>
  )
}

/** 按信号强度分级渲染 Wi-Fi 矢量图标，关闭或无硬件时显示断开态。 */
function WifiSignalGlyph({
  available,
  enabled,
  level
}: {
  available: boolean
  enabled: boolean
  level: 0 | 1 | 2 | 3
}) {
  if (!available || !enabled || level === 0) {
    return <Icon name="wifi-off" size={14} />
  }
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M1.42 9a16 16 0 0 1 21.16 0" opacity={level >= 3 ? 1 : 0.28} />
      <path d="M5 12.55a11 11 0 0 1 14.08 0" opacity={level >= 2 ? 1 : 0.28} />
      <path d="M8.53 16.11a6 6 0 0 1 6.95 0" opacity={level >= 1 ? 1 : 0.28} />
      <circle cx="12" cy="20" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function AudioMixer({ active = true }: AudioMixerProps) {
  const mixerVisibility = useHubStore((s) => s.ui.mixerVisibility)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const hubApps = useHubStore((s) => s.apps)
  const hubIcons = useHubStore((s) => s.icons)
  const motionPreset = useActiveMotionPreset()

  // 无线连接状态（Wi-Fi / 蓝牙）与岛内选连抽屉
  const [connectivity, setConnectivity] = useState<ConnectivitySnapshot>(EMPTY_CONNECTIVITY)
  const [togglingWifi, setTogglingWifi] = useState(false)
  const [togglingBt, setTogglingBt] = useState(false)
  const [connDrawer, setConnDrawer] = useState<'wifi' | 'bluetooth' | null>(null)
  const [wifiNetworks, setWifiNetworks] = useState<WifiNetworkItem[]>([])
  const [wifiScanning, setWifiScanning] = useState(false)
  const [wifiListError, setWifiListError] = useState('')
  const [wifiBusySsid, setWifiBusySsid] = useState<string | null>(null)
  const [wifiPasswordSsid, setWifiPasswordSsid] = useState<string | null>(null)
  const [wifiPasswordDraft, setWifiPasswordDraft] = useState('')
  const [wifiPasswordVisible, setWifiPasswordVisible] = useState(false)
  const [btDevices, setBtDevices] = useState<BluetoothDeviceItem[]>([])
  const [btScanning, setBtScanning] = useState(false)
  const [btListError, setBtListError] = useState('')
  const [btBusyId, setBtBusyId] = useState<string | null>(null)

  // 系统主音量状态
  const [masterReady, setMasterReady] = useState(false)
  const [masterVolume, setMasterVolume] = useState(0)
  const [masterMuted, setMasterMuted] = useState(false)
  const [masterDraft, setMasterDraft] = useState<number | null>(null)
  const [masterMuteBusy, setMasterMuteBusy] = useState(false)

  // 输出设备与应用混音会话状态
  const [devices, setDevices] = useState<AudioDevice[]>([])
  const [sessions, setSessions] = useState<Session[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [switchingDeviceId, setSwitchingDeviceId] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [exclusive, setExclusive] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, number>>({})
  const [visibilityDrawerOpen, setVisibilityDrawerOpen] = useState(false)
  const [visibilitySaving, setVisibilitySaving] = useState(false)
  const [visibilityError, setVisibilityError] = useState('')
  const [hasScrollTop, setHasScrollTop] = useState(false)
  const [hasScrollBottom, setHasScrollBottom] = useState(false)

  useEscapeLayer(visibilityDrawerOpen, () => {
    if (!visibilitySaving) setVisibilityDrawerOpen(false)
  })

  useEscapeLayer(Boolean(connDrawer), () => {
    if (wifiPasswordSsid) {
      setWifiPasswordSsid(null)
      setWifiPasswordDraft('')
      setWifiPasswordVisible(false)
      return
    }
    setConnDrawer(null)
  })

  useEffect(() => {
    if (!active) {
      setVisibilityDrawerOpen(false)
      setConnDrawer(null)
      setWifiPasswordSsid(null)
      setWifiPasswordDraft('')
      setWifiPasswordVisible(false)
    }
  }, [active])

  const wifiScanSeqRef = useRef(0)
  const btScanSeqRef = useRef(0)
  const wifiPasswordInputRef = useRef<HTMLInputElement | null>(null)
  const soundListRef = useRef<HTMLDivElement | null>(null)
  const busyRef = useRef(false)
  const exclusiveRef = useRef(false)
  const activeRef = useRef(active)
  const draftsRef = useRef<Record<string, number>>({})
  const draftVersionsRef = useRef<Record<string, number>>({})
  const queuedUpdatesRef = useRef<
    Map<string, { volume?: number; muted?: boolean; revision: number }>
  >(new Map())
  const sessionsRef = useRef<Session[]>([])
  const writingSessionRef = useRef(false)
  const disposedRef = useRef(false)
  const sequenceRef = useRef(0)
  const connectivitySeqRef = useRef(0)
  const masterSeqRef = useRef(0)
  const togglingWifiRef = useRef(false)
  const togglingBtRef = useRef(false)

  // 系统主音量串行队列与防抖/防回弹引用
  const masterMutedRef = useRef(false)
  const masterVolumeRef = useRef(0)
  const masterRevisionRef = useRef(0)
  const masterPendingRef = useRef<MasterVolumeChange | null>(null)
  const masterWritingRef = useRef(false)
  const masterDraggingRef = useRef(false)
  const masterCooldownUntilRef = useRef(0)
  const masterThrottleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const masterSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const masterLastInvokeTsRef = useRef(0)

  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  busyRef.current = busy
  exclusiveRef.current = exclusive
  activeRef.current = active
  draftsRef.current = drafts
  sessionsRef.current = sessions
  masterMutedRef.current = masterMuted
  masterVolumeRef.current = masterVolume
  togglingWifiRef.current = togglingWifi
  togglingBtRef.current = togglingBt

  const visibleDevices = useMemo(() => {
    const hidden = mixerVisibility.devices
    return devices.filter((dev) => !Object.hasOwn(hidden, dev.id))
  }, [devices, mixerVisibility.devices])

  useEffect(() => {
    const def = devices.find((d) => d.isDefault)
    setIslandPageStatus('audio', def ? def.name : '', '输出中')
  }, [devices])

  const visibleSessionEntries = useMemo(
    () => selectVisibleAudioSessions(sessions, devices, mixerVisibility),
    [sessions, devices, mixerVisibility]
  )
  const visibleSessions = useMemo(
    () => visibleSessionEntries.map((entry) => entry.session),
    [visibleSessionEntries]
  )

  const hasVisibleSessions = visibleSessionEntries.length > 0
  const sessionPageSize = useContainerPageSize(
    soundListRef,
    40,
    0,
    4,
    2,
    8,
    hasVisibleSessions && active,
    true
  )
  const sessionPager = usePagedItems(visibleSessionEntries, sessionPageSize)
  useDirectionalStagger(soundListRef, {
    activeKey: sessionPager.pageTurnSeq,
    dir: sessionPager.pageTurnDir,
    reducedMotion,
    enabled: visibleSessionEntries.length > 0
  })

  const visibilitySummary = useMemo(
    () => buildMixerVisibilitySummary({ devices, sessions, warnings }, mixerVisibility),
    [devices, sessions, warnings, mixerVisibility]
  )

  const wifiSignalLevel = useMemo(
    () => resolveWifiSignalLevel(connectivity.wifi),
    [connectivity.wifi]
  )

  const accessNotice = useMemo(
    () => resolveConnectivityAccessNotice(connectivity.accessStatus),
    [connectivity.accessStatus]
  )

  const displayedMasterVolume = clampMasterVolume(masterDraft ?? masterVolume)
  const isMasterEffectivelyMuted = masterMuted || (masterReady && displayedMasterVolume === 0)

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

  const refreshConnectivity = useCallback(async () => {
    if (!activeRef.current || togglingWifiRef.current || togglingBtRef.current) return
    const ticket = ++connectivitySeqRef.current
    try {
      const snapshot = await getConnectivityState()
      if (!disposedRef.current && ticket === connectivitySeqRef.current) {
        setConnectivity(snapshot)
      }
    } catch {
      // 读取失败时保留上次状态，不打断声音控制
    }
  }, [])

  const refreshMasterVolume = useCallback(async (force = false) => {
    if (!activeRef.current) return
    if (
      !force &&
      (masterDraggingRef.current ||
        masterWritingRef.current ||
        performance.now() <= masterCooldownUntilRef.current)
    ) {
      return
    }
    const ticket = ++masterSeqRef.current
    try {
      const overview = await invokeHost<SystemAudioOverview>('get_system_audio_state')
      if (
        disposedRef.current ||
        ticket !== masterSeqRef.current ||
        masterDraggingRef.current ||
        masterWritingRef.current
      ) {
        return
      }
      const nextVol = clampMasterVolume(overview.volume)
      masterVolumeRef.current = nextVol
      masterMutedRef.current = Boolean(overview.muted)
      setMasterVolume(nextVol)
      setMasterMuted(Boolean(overview.muted))
      setMasterDraft(null)
      setMasterReady(true)
    } catch {
      if (!disposedRef.current && ticket === masterSeqRef.current) {
        setMasterReady(false)
      }
    }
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

  const refreshAll = useCallback(async () => {
    await Promise.all([refresh(), refreshMasterVolume(true), refreshConnectivity()])
  }, [refresh, refreshMasterVolume, refreshConnectivity])

  useEffect(() => {
    if (active) {
      void Promise.all([refresh(), refreshMasterVolume(false), refreshConnectivity()])
      requestAnimationFrame(syncSoundListScroll)
    }
  }, [active, refresh, refreshMasterVolume, refreshConnectivity, syncSoundListScroll])

  useEffect(() => {
    disposedRef.current = false
    const cleanups: Array<() => void> = []

    const register = (promise: Promise<() => void>) => {
      void promise
        .then((off) => {
          if (disposedRef.current) off()
          else cleanups.push(off)
        })
        .catch(() => {})
    }

    register(
      listenHost<void>('audio-devices-changed', () => {
        if (disposedRef.current) return
        void refresh()
        void refreshMasterVolume(false)
      })
    )

    register(
      onConnectivityState((snapshot) => {
        if (disposedRef.current) return
        connectivitySeqRef.current++
        setConnectivity(snapshot)
      })
    )

    register(
      listenHost<SystemVolumeFeedbackPayload>('island-volume-feedback', (payload) => {
        if (disposedRef.current) return
        if (
          masterDraggingRef.current ||
          masterWritingRef.current ||
          performance.now() <= masterCooldownUntilRef.current
        ) {
          return
        }
        const nextVol = clampMasterVolume(payload.volume)
        masterVolumeRef.current = nextVol
        masterMutedRef.current = Boolean(payload.muted)
        setMasterVolume(nextVol)
        setMasterMuted(Boolean(payload.muted))
        setMasterDraft(null)
        setMasterReady(true)
      })
    )

    function poll(): void {
      if (!activeRef.current) return
      if (!document.hidden) void refresh()
      timerRef.current = setTimeout(poll, 2500)
    }
    if (active) {
      poll()
    }

    return () => {
      disposedRef.current = true
      sequenceRef.current++
      connectivitySeqRef.current++
      masterSeqRef.current++
      queuedUpdatesRef.current.clear()
      masterPendingRef.current = null
      clearTimeout(timerRef.current)
      clearTimeout(noticeTimerRef.current)
      clearTimeout(masterThrottleTimerRef.current)
      clearTimeout(masterSafetyTimerRef.current)
      for (const off of cleanups) off()
    }
  }, [active, refresh, refreshMasterVolume])

  const drainMasterQueue = useCallback(async () => {
    if (masterWritingRef.current || disposedRef.current) return
    masterWritingRef.current = true
    try {
      while (masterPendingRef.current && !disposedRef.current) {
        const next = masterPendingRef.current
        masterPendingRef.current = null
        masterLastInvokeTsRef.current = performance.now()
        try {
          const res = await invokeHost<SystemVolumeFeedbackPayload>('set_system_volume', {
            volume: next.volume,
            muted: next.muted ?? null
          })
          if (disposedRef.current) break
          if (!masterPendingRef.current && masterRevisionRef.current === next.revision) {
            const actualVol = clampMasterVolume(res.volume)
            masterVolumeRef.current = actualVol
            masterMutedRef.current = Boolean(res.muted)
            setMasterVolume(actualVol)
            setMasterMuted(Boolean(res.muted))
            setMasterDraft(null)
            setMasterReady(true)
            masterDraggingRef.current = false
          }
        } catch (e) {
          if (!disposedRef.current) {
            setError(String(e))
            masterDraggingRef.current = false
            setMasterDraft(null)
          }
        }
      }
    } finally {
      masterWritingRef.current = false
      if (masterPendingRef.current && !disposedRef.current) {
        void drainMasterQueue()
      }
    }
  }, [])

  const scheduleMasterWrite = useCallback(
    (change: MasterVolumeChange, immediate: boolean) => {
      masterPendingRef.current = change
      clearTimeout(masterThrottleTimerRef.current)
      const elapsed = performance.now() - masterLastInvokeTsRef.current
      if (immediate || elapsed >= 50) {
        void drainMasterQueue()
      } else {
        masterThrottleTimerRef.current = setTimeout(() => {
          void drainMasterQueue()
        }, Math.max(0, 50 - elapsed))
      }
    },
    [drainMasterQueue]
  )

  function handleMasterVolumeChange(nextRaw: number): void {
    const nextVol = clampMasterVolume(nextRaw)
    const revision = ++masterRevisionRef.current
    masterDraggingRef.current = true
    masterCooldownUntilRef.current = performance.now() + 400
    setMasterDraft(nextVol)
    masterVolumeRef.current = nextVol
    setMasterVolume(nextVol)
    // 音量从静音拖至大于 0 时同步解除静音，避免“拖了没声音”。
    let nextMuted: boolean | undefined
    if (nextVol > 0 && masterMutedRef.current) {
      masterMutedRef.current = false
      setMasterMuted(false)
      nextMuted = false
    }
    scheduleMasterWrite({ volume: nextVol, muted: nextMuted, revision }, false)
    // 兜底释放：防止指针取消或失焦未触发 onCommit 导致草稿长期锁定。
    clearTimeout(masterSafetyTimerRef.current)
    masterSafetyTimerRef.current = setTimeout(() => {
      masterDraggingRef.current = false
      if (masterPendingRef.current) {
        void drainMasterQueue()
      } else if (!masterWritingRef.current && masterRevisionRef.current === revision) {
        setMasterDraft(null)
      }
    }, 240)
  }

  function handleMasterVolumeCommit(nextRaw: number): void {
    const nextVol = clampMasterVolume(nextRaw)
    const revision = ++masterRevisionRef.current
    clearTimeout(masterThrottleTimerRef.current)
    clearTimeout(masterSafetyTimerRef.current)
    masterDraggingRef.current = false
    masterCooldownUntilRef.current = performance.now() + 400
    setMasterDraft(nextVol)
    masterVolumeRef.current = nextVol
    setMasterVolume(nextVol)
    const nextMuted = nextVol > 0 && masterMutedRef.current ? false : undefined
    if (nextMuted === false) {
      masterMutedRef.current = false
      setMasterMuted(false)
    }
    scheduleMasterWrite({ volume: nextVol, muted: nextMuted, revision }, true)
  }

  async function handleToggleMasterMute(): Promise<void> {
    if (!masterReady || masterMuteBusy) return
    clearTimeout(masterThrottleTimerRef.current)
    clearTimeout(masterSafetyTimerRef.current)
    masterDraggingRef.current = false
    masterPendingRef.current = null
    masterRevisionRef.current++
    masterCooldownUntilRef.current = performance.now() + 400
    setMasterMuteBusy(true)
    setError('')
    try {
      const res = await invokeHost<SystemVolumeFeedbackPayload>('toggle_system_mute')
      if (!disposedRef.current) {
        const actualVol = clampMasterVolume(res.volume)
        masterVolumeRef.current = actualVol
        masterMutedRef.current = Boolean(res.muted)
        setMasterVolume(actualVol)
        setMasterMuted(Boolean(res.muted))
        setMasterDraft(null)
        setMasterReady(true)
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      if (!disposedRef.current) setMasterMuteBusy(false)
    }
  }

  async function handleToggleWifi(): Promise<void> {
    if (!connectivity.wifi.available || togglingWifiRef.current) return
    const targetEnabled = !connectivity.wifi.enabled
    setTogglingWifi(true)
    setError('')
    try {
      const next = await setWifiEnabled(targetEnabled)
      if (!disposedRef.current) {
        connectivitySeqRef.current++
        setConnectivity(next)
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      if (!disposedRef.current) setTogglingWifi(false)
    }
  }

  async function handleToggleBluetooth(): Promise<void> {
    if (!connectivity.bluetooth.available || togglingBtRef.current) return
    const targetEnabled = !connectivity.bluetooth.enabled
    setTogglingBt(true)
    setError('')
    try {
      const next = await setBluetoothEnabled(targetEnabled)
      if (!disposedRef.current) {
        connectivitySeqRef.current++
        setConnectivity(next)
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      if (!disposedRef.current) setTogglingBt(false)
    }
  }

  const loadWifiList = useCallback(async (rescan = true) => {
    const seq = ++wifiScanSeqRef.current
    setWifiScanning(true)
    setWifiListError('')
    try {
      const list = await listWifiNetworks(rescan)
      if (!disposedRef.current && seq === wifiScanSeqRef.current) {
        setWifiNetworks(Array.isArray(list) ? list : [])
      }
    } catch (e) {
      if (!disposedRef.current && seq === wifiScanSeqRef.current) {
        setWifiListError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!disposedRef.current && seq === wifiScanSeqRef.current) {
        setWifiScanning(false)
      }
    }
  }, [])

  const loadBluetoothList = useCallback(async () => {
    const seq = ++btScanSeqRef.current
    setBtScanning(true)
    setBtListError('')
    try {
      const list = await listBluetoothDevices()
      if (!disposedRef.current && seq === btScanSeqRef.current) {
        setBtDevices(Array.isArray(list) ? list : [])
      }
    } catch (e) {
      if (!disposedRef.current && seq === btScanSeqRef.current) {
        setBtListError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!disposedRef.current && seq === btScanSeqRef.current) {
        setBtScanning(false)
      }
    }
  }, [])

  function openConnDrawer(kind: 'wifi' | 'bluetooth'): void {
    setVisibilityDrawerOpen(false)
    setWifiListError('')
    setBtListError('')
    setWifiPasswordSsid(null)
    setWifiPasswordDraft('')
    setWifiPasswordVisible(false)
    setConnDrawer((prev) => {
      const next = prev === kind ? null : kind
      if (next === 'wifi' && connectivity.wifi.enabled) {
        void loadWifiList(true)
      } else if (next === 'bluetooth' && connectivity.bluetooth.enabled) {
        void loadBluetoothList()
      }
      return next
    })
  }

  function closeConnDrawer(): void {
    setConnDrawer(null)
    setWifiPasswordSsid(null)
    setWifiPasswordDraft('')
    setWifiPasswordVisible(false)
  }

  async function handleEnableWifiFromDrawer(): Promise<void> {
    if (!connectivity.wifi.available || togglingWifiRef.current) return
    setTogglingWifi(true)
    setWifiListError('')
    try {
      const next = await setWifiEnabled(true)
      if (!disposedRef.current) {
        connectivitySeqRef.current++
        setConnectivity(next)
        if (next.wifi.enabled) void loadWifiList(true)
      }
    } catch (e) {
      if (!disposedRef.current) setWifiListError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!disposedRef.current) setTogglingWifi(false)
    }
  }

  async function handleEnableBtFromDrawer(): Promise<void> {
    if (!connectivity.bluetooth.available || togglingBtRef.current) return
    setTogglingBt(true)
    setBtListError('')
    try {
      const next = await setBluetoothEnabled(true)
      if (!disposedRef.current) {
        connectivitySeqRef.current++
        setConnectivity(next)
        if (next.bluetooth.enabled) void loadBluetoothList()
      }
    } catch (e) {
      if (!disposedRef.current) setBtListError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!disposedRef.current) setTogglingBt(false)
    }
  }

  async function handleWifiConnectSubmit(network: WifiNetworkItem, password?: string): Promise<void> {
    if (wifiBusySsid) return
    setWifiBusySsid(network.ssid)
    setWifiListError('')
    try {
      const next = await connectWifiNetwork(network.ssid, {
        password: password || undefined,
        securityType: network.securityType
      })
      if (!disposedRef.current) {
        connectivitySeqRef.current++
        setConnectivity(next)
        setWifiPasswordSsid(null)
        setWifiPasswordDraft('')
        setWifiPasswordVisible(false)
        void loadWifiList(false)
      }
    } catch (e) {
      if (!disposedRef.current) {
        setWifiListError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!disposedRef.current) setWifiBusySsid(null)
    }
  }

  async function handleWifiDisconnect(ssid: string): Promise<void> {
    if (wifiBusySsid) return
    setWifiBusySsid(ssid)
    setWifiListError('')
    try {
      const next = await disconnectWifiNetwork()
      if (!disposedRef.current) {
        connectivitySeqRef.current++
        setConnectivity(next)
        void loadWifiList(false)
      }
    } catch (e) {
      if (!disposedRef.current) {
        setWifiListError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!disposedRef.current) setWifiBusySsid(null)
    }
  }

  function handleWifiActionClick(network: WifiNetworkItem): void {
    if (wifiBusySsid) return
    if (network.connected) {
      void handleWifiDisconnect(network.ssid)
      return
    }
    if (needsWifiPasswordPrompt(network)) {
      if (wifiPasswordSsid === network.ssid) {
        setWifiPasswordSsid(null)
        setWifiPasswordDraft('')
        setWifiPasswordVisible(false)
      } else {
        setWifiListError('')
        setWifiPasswordSsid(network.ssid)
        setWifiPasswordDraft('')
        setWifiPasswordVisible(false)
        requestAnimationFrame(() => wifiPasswordInputRef.current?.focus())
      }
      return
    }
    setWifiPasswordSsid(null)
    setWifiPasswordDraft('')
    void handleWifiConnectSubmit(network)
  }

  async function handleBtActionClick(device: BluetoothDeviceItem): Promise<void> {
    if (btBusyId) return
    setBtBusyId(device.id)
    setBtListError('')
    try {
      const next = device.connected
        ? await disconnectBluetoothDevice(device.id)
        : await connectBluetoothDevice(device.id)
      if (!disposedRef.current) {
        connectivitySeqRef.current++
        setConnectivity(next)
        void loadBluetoothList()
      }
    } catch (e) {
      if (!disposedRef.current) {
        setBtListError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!disposedRef.current) setBtBusyId(null)
    }
  }

  async function handleOpenConnectivitySettings(kind: ConnectivitySettingsKind): Promise<void> {
    try {
      await openConnectivitySettings(kind)
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    }
  }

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
    draftsRef.current = {}
    setDrafts({})
    sequenceRef.current++
    setError('')
    try {
      const snapshot = await invokeHost<Snapshot>('set_default_audio_device', {
        deviceId: device.id
      })
      if (!disposedRef.current) {
        setDevices(snapshot.devices)
        setSessions(snapshot.sessions)
        setWarnings(snapshot.warnings)
        setNoticeMessage(`已切换默认输出：${device.name}`)
        void refreshMasterVolume(true)
      }
    } catch (e) {
      if (!disposedRef.current) setError(String(e))
    } finally {
      setSwitchingDeviceId('')
      setBusy(false)
      setExclusive(false)
    }
  }

  async function updateSession(
    session: Session,
    volume?: number,
    muted?: boolean
  ): Promise<void> {
    if (exclusiveRef.current || disposedRef.current) {
      if (Object.keys(draftsRef.current).length) {
        draftsRef.current = {}
        setDrafts({})
      }
      return
    }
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
            setSessions((prev) =>
              prev.map((item) => (item.id === id ? { ...item, ...actual } : item))
            )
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

  const plainButtonTap = reducedMotion ? undefined : motionPreset.buttonTap

  const wifi = connectivity.wifi
  const bt = connectivity.bluetooth
  const wifiSubtext = togglingWifi ? '切换中…' : wifi.statusText
  const btSubtext = togglingBt ? '切换中…' : bt.statusText

  const feedbackText = error || readError || accessNotice?.message || notice || warnings[0] || ''
  const isFeedbackError = Boolean(error || readError)
  const showOpenRadiosAction = Boolean(!error && !readError && accessNotice?.canOpenPrivacySettings)
  const connStageKey =
    connDrawer === 'wifi'
      ? wifiNetworks.length > 0
        ? 'wifi:list'
        : !connectivity.wifi.enabled
          ? 'wifi:off'
          : wifiScanning
            ? 'wifi:loading'
            : 'wifi:empty'
      : btDevices.length > 0
        ? 'bt:list'
        : !connectivity.bluetooth.enabled
          ? 'bt:off'
          : btScanning
            ? 'bt:loading'
            : 'bt:empty'

  return (
    <section
      className="audio-mixer relative flex flex-1 h-full min-h-0 flex-col gap-3 overflow-hidden text-ink text-body"
      aria-label="控制中心与调音台"
    >
      {/* 管理显示项抽屉浮层：覆盖整个面板，不挤压下方布局 */}
      <GsapPresence
        show={visibilityDrawerOpen}
        className="absolute inset-0 z-20"
        style={{ transformOrigin: 'top center' }}
        initial={reducedMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={reducedMotion ? INSTANT_TRANSITION : { duration: 0.17, ease: 'power3.out' }}
      >
        <div
          data-fx-ignore="true"
          className="visibility-drawer lg-glass-panel scroll-y h-full w-full overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-2 pb-5 rounded-card flex flex-col gap-2"
          role="region"
          aria-label="管理调音台显示项"
        >
          <div className="drawer-head flex items-center justify-between gap-2 pb-2 border-b border-line text-body text-ink">
            <span className="font-semibold">管理显示项</span>
            <UiButton
              variant="secondary"
              size="sm"
              className="drawer-close"
              onClick={() => setVisibilityDrawerOpen(false)}
            >
              完成
            </UiButton>
          </div>
          {visibilityError && (
            <p
              className="mixer-error shrink-0 text-danger text-meta leading-[1.5] m-0"
              role="alert"
            >
              {visibilityError}
            </p>
          )}
          <DirectionalPane
            animateOnMount
            activeKey="visibility-list"
            dir={1}
            reducedMotion={reducedMotion}
            className="flex flex-col gap-2"
          >
          <div className="drawer-group flex flex-col gap-0.5 pt-1">
            <div data-fx-row="item" className="drawer-group-title text-ctrl font-medium text-ink-2 pb-1">
              输出设备
            </div>
            {visibilitySummary.devices.map((row) => (
              <div
                key={`dev-${row.id}`}
                data-fx-row="item"
                className="drawer-row dhl-row-flat flex items-center justify-between gap-2 px-1 py-2"
              >
                <span className="drawer-row-text flex-1 min-w-0 flex flex-col gap-0.5">
                  <span className="drawer-row-name text-body font-medium text-ink [overflow-wrap:anywhere]">
                    {row.name}
                  </span>
                  {row.sameName && (
                    <small className="drawer-row-meta text-meta text-ink-3 [overflow-wrap:anywhere]">
                      {row.id}
                    </small>
                  )}
                  {row.missing && (
                    <small className="drawer-row-meta text-meta text-ink-3 [overflow-wrap:anywhere]">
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
              <p data-fx-row="item" className="drawer-empty mt-1 mb-0 text-ctrl text-ink-2">暂无可用的输出设备。</p>
            )}
          </div>
          <div className="drawer-group flex flex-col gap-0.5 pt-2">
            <div data-fx-row="item" className="drawer-group-title text-ctrl font-medium text-ink-2 pb-1">
              应用会话
            </div>
            {visibilitySummary.apps.map((row) => (
              <div
                key={`app-${row.id}`}
                data-fx-row="item"
                className="drawer-row dhl-row-flat flex items-center justify-between gap-2 px-1 py-2"
              >
                <span className="drawer-row-text flex-1 min-w-0 flex flex-col gap-0.5">
                  <span className="drawer-row-name text-body font-medium text-ink [overflow-wrap:anywhere]">
                    {row.name}
                  </span>
                  {row.sameName && (
                    <small className="drawer-row-meta text-meta text-ink-3 [overflow-wrap:anywhere]">
                      {row.id}
                    </small>
                  )}
                  {row.missing && (
                    <small className="drawer-row-meta text-meta text-ink-3 [overflow-wrap:anywhere]">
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
              <p data-fx-row="item" className="drawer-empty mt-1 mb-0 text-ctrl text-ink-2">暂无可识别的应用。</p>
            )}
          </div>
          </DirectionalPane>
        </div>
      </GsapPresence>

      {/* 岛内 Wi-Fi / 蓝牙选择与直连抽屉浮层 */}
      <GsapPresence
        show={connDrawer !== null}
        className="absolute inset-0 z-20"
        style={{ transformOrigin: 'top center' }}
        initial={reducedMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={reducedMotion ? INSTANT_TRANSITION : { duration: 0.17, ease: 'power3.out' }}
      >
        <div
          data-island-keep-open="true"
          data-fx-ignore="true"
          className="conn-drawer lg-glass-panel flex h-full w-full flex-col overflow-hidden rounded-card px-3 py-2"
          role="region"
          aria-label={connDrawer === 'wifi' ? 'Wi-Fi 网络选择' : '蓝牙设备选择'}
        >
          <div className="conn-drawer-head flex-none flex items-center justify-between gap-2 pb-2 border-b border-line">
            <span className="inline-flex items-center gap-1.5 text-body font-semibold text-ink">
              <Icon name={connDrawer === 'wifi' ? 'wifi' : 'bluetooth'} size={14} />
              <span>{connDrawer === 'wifi' ? 'Wi-Fi' : '蓝牙'}</span>
            </span>
            <div className="inline-flex items-center gap-1">
              <UiButton
                variant="ghost"
                size="sm"
                iconOnly
                className={`mixer-icon-btn${
                  (connDrawer === 'wifi' ? wifiScanning : btScanning) ? ' is-scanning' : ''
                }`}
                disabled={
                  connDrawer === 'wifi'
                    ? wifiScanning || !connectivity.wifi.enabled || Boolean(wifiBusySsid)
                    : btScanning || !connectivity.bluetooth.enabled || Boolean(btBusyId)
                }
                aria-label={connDrawer === 'wifi' ? '刷新 Wi-Fi 列表' : '刷新蓝牙设备列表'}
                onClick={() => {
                  if (connDrawer === 'wifi') void loadWifiList(true)
                  else void loadBluetoothList()
                }}
              >
                <Icon name="refresh" size={13} />
              </UiButton>
              <UiButton
                variant="ghost"
                size="sm"
                iconOnly
                className="mixer-icon-btn"
                aria-label="关闭"
                onClick={closeConnDrawer}
              >
                <Icon name="close" size={14} />
              </UiButton>
            </div>
          </div>

          {(connDrawer === 'wifi' ? wifiListError : btListError) && (
            <p className="conn-drawer-error flex-none m-0 mt-1.5 px-2 py-1 rounded-control bg-danger-weak text-danger text-meta leading-snug" role="alert">
              {connDrawer === 'wifi' ? wifiListError : btListError}
            </p>
          )}

          <DirectionalPane
            animateOnMount
            activeKey={connStageKey}
            dir={1}
            reducedMotion={reducedMotion}
            className="flex flex-1 min-h-0 flex-col overflow-hidden"
          >
          {connDrawer === 'wifi' ? (
            !connectivity.wifi.enabled ? (
              <div data-fx-row="item" className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2.5 text-center">
                <Icon name="wifi-off" size={20} className="text-ink-3" />
                <span className="text-ctrl text-ink-2">
                  {connectivity.wifi.available ? 'Wi-Fi 已关闭' : connectivity.wifi.statusText}
                </span>
                {connectivity.wifi.available && (
                  <UiButton
                    variant="primary"
                    size="md"
                    className="conn-action-btn"
                    disabled={togglingWifi}
                    onClick={() => void handleEnableWifiFromDrawer()}
                  >
                    {togglingWifi ? '开启中…' : '开启 Wi-Fi'}
                  </UiButton>
                )}
              </div>
            ) : wifiScanning && !wifiNetworks.length ? (
              <div data-fx-row="item" className="flex-1 min-h-0 flex items-center justify-center text-ctrl text-ink-2" role="status">
                扫描中…
              </div>
            ) : !wifiNetworks.length ? (
              <div data-fx-row="item" className="flex-1 min-h-0 flex items-center justify-center text-ctrl text-ink-2" role="status">
                暂无可用网络
              </div>
            ) : (
              <ul className="conn-drawer-list scroll-y flex-1 min-h-0 m-0 mt-1.5 p-0 pr-0.5 list-none overflow-y-auto overflow-x-hidden flex flex-col gap-0">
                {wifiNetworks.map((net) => {
                  const isBusy = wifiBusySsid === net.ssid
                  const isExpandedPwd = wifiPasswordSsid === net.ssid
                  const sigLevel = resolveWifiSignalLevel({
                    available: true,
                    enabled: true,
                    connected: net.connected,
                    signalQuality: net.signalQuality
                  })
                  return (
                    <li
                      key={net.ssid}
                      data-fx-row="item"
                      className={`conn-list-row dhl-row-flat flex flex-col px-2 py-2${
                        net.connected ? ' is-connected' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="flex-none text-ink-2 inline-flex items-center justify-center w-4 h-4">
                          <WifiSignalGlyph available enabled level={sigLevel} />
                        </span>
                        <span className="flex-1 min-w-0 flex items-center gap-1.5">
                          <span className="truncate text-body font-medium text-ink" title={net.ssid}>
                            {net.ssid}
                          </span>
                          {net.connected && (
                            <span
                              className="flex-none w-1.5 h-1.5 rounded-full bg-success"
                              aria-label="已连接"
                            />
                          )}
                          {net.secured && (
                            <Icon name="lock" size={11} className="flex-none text-ink-3" />
                          )}
                        </span>
                        <UiButton
                          variant={net.connected ? 'ghost' : 'secondary'}
                          size="sm"
                          className="flex-none whitespace-nowrap"
                          disabled={Boolean(wifiBusySsid)}
                          onClick={() => handleWifiActionClick(net)}
                        >
                          {isBusy
                            ? net.connected
                              ? '断开中…'
                              : '连接中…'
                            : net.connected
                              ? '断开'
                              : '连接'}
                        </UiButton>
                      </div>

                      {isExpandedPwd && (
                        <form
                          className="conn-pwd-row flex items-center gap-1.5 mt-1.5 pt-1.5 border-t border-line"
                          onSubmit={(e) => {
                            e.preventDefault()
                            if (wifiPasswordDraft) {
                              void handleWifiConnectSubmit(net, wifiPasswordDraft)
                            }
                          }}
                        >
                          <div className="relative flex-1 min-w-0 flex items-center">
                            <input
                              ref={wifiPasswordInputRef}
                              type={wifiPasswordVisible ? 'text' : 'password'}
                              value={wifiPasswordDraft}
                              onChange={(e) => setWifiPasswordDraft(e.target.value)}
                              className="lg-glass-input w-full h-7 pl-2 pr-7 rounded-control text-body text-ink placeholder:text-ink-3"
                              placeholder="输入密码"
                              aria-label={`${net.ssid} 密码`}
                              autoComplete="off"
                              spellCheck={false}
                              disabled={isBusy}
                            />
                            <button
                              type="button"
                              className="absolute right-1 w-5 h-5 inline-flex items-center justify-center rounded-inner border-0 bg-transparent text-ink-2 hover:text-ink cursor-pointer"
                              aria-label={wifiPasswordVisible ? '隐藏密码' : '显示密码'}
                              onClick={() => setWifiPasswordVisible((v) => !v)}
                            >
                              <Icon name={wifiPasswordVisible ? 'eye-off' : 'eye'} size={12} />
                            </button>
                          </div>
                          <UiButton
                            type="submit"
                            variant="primary"
                            size="sm"
                            className="flex-none"
                            disabled={isBusy || wifiPasswordDraft.length < 8}
                          >
                            {isBusy ? '连接中…' : '连接'}
                          </UiButton>
                        </form>
                      )}
                    </li>
                  )
                })}
              </ul>
            )
          ) : !connectivity.bluetooth.enabled ? (
            <div data-fx-row="item" className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2.5 text-center">
              <Icon name="bluetooth-off" size={20} className="text-ink-3" />
              <span className="text-ctrl text-ink-2">
                {connectivity.bluetooth.available ? '蓝牙已关闭' : connectivity.bluetooth.statusText}
              </span>
              {connectivity.bluetooth.available && (
                <UiButton
                  variant="primary"
                  size="md"
                  className="conn-action-btn"
                  disabled={togglingBt}
                  onClick={() => void handleEnableBtFromDrawer()}
                >
                  {togglingBt ? '开启中…' : '开启蓝牙'}
                </UiButton>
              )}
            </div>
          ) : btScanning && !btDevices.length ? (
            <div data-fx-row="item" className="flex-1 min-h-0 flex items-center justify-center text-ctrl text-ink-2" role="status">
              读取中…
            </div>
          ) : !btDevices.length ? (
            <div data-fx-row="item" className="flex-1 min-h-0 flex items-center justify-center text-ctrl text-ink-2" role="status">
              暂无已配对设备
            </div>
          ) : (
            <ul className="conn-drawer-list scroll-y flex-1 min-h-0 m-0 mt-1.5 p-0 pr-0.5 list-none overflow-y-auto overflow-x-hidden flex flex-col gap-0">
              {btDevices.map((dev) => {
                const isBusy = btBusyId === dev.id
                return (
                  <li
                    key={dev.id}
                    data-fx-row="item"
                    className={`conn-list-row dhl-row-flat flex items-center gap-2 px-2 py-2${
                      dev.connected ? ' is-connected' : ''
                    }`}
                  >
                    <span className="flex-none text-ink-2 inline-flex items-center justify-center w-4 h-4">
                      <Icon name={resolveBluetoothCategoryIcon(dev.category)} size={14} />
                    </span>
                    <span className="flex-1 min-w-0 flex items-center gap-1.5">
                      <span className="truncate text-body font-medium text-ink" title={dev.name}>
                        {dev.name}
                      </span>
                      {dev.connected && (
                        <span
                          className="flex-none w-1.5 h-1.5 rounded-full bg-success"
                          aria-label="已连接"
                        />
                      )}
                      {typeof dev.battery === 'number' && (
                        <span className="flex-none font-mono text-meta text-ink-2 tabular-nums">
                          {dev.battery}%
                        </span>
                      )}
                    </span>
                    <UiButton
                      variant={dev.connected ? 'ghost' : 'secondary'}
                      size="sm"
                      className="flex-none whitespace-nowrap"
                      disabled={Boolean(btBusyId)}
                      onClick={() => void handleBtActionClick(dev)}
                    >
                      {isBusy
                        ? dev.connected
                          ? '断开中…'
                          : '连接中…'
                        : dev.connected
                          ? '断开'
                          : '连接'}
                    </UiButton>
                  </li>
                )
              })}
            </ul>
          )}
          </DirectionalPane>
        </div>
      </GsapPresence>

      {/* 第一段：macOS Control Center 风格无线连接双磁贴（Wi-Fi / 蓝牙） */}
      <div
        data-fx-row="item"
        className="conn-tiles grid grid-cols-2 gap-2 shrink-0 h-[56px]"
        role="group"
        aria-label="无线连接快捷开关"
      >
        <div
          className={`conn-tile flex items-center h-full min-w-0 rounded-card overflow-hidden${
            wifi.available && wifi.enabled ? ' is-on' : ''
          }${!wifi.available ? ' is-unavailable' : ''}${togglingWifi ? ' is-toggling' : ''}`}
        >
          <MixerPressButton
            pressPose={plainButtonTap}
            type="button"
            className="conn-tile-main flex-1 min-w-0 h-full flex items-center gap-2.5 pl-2.5 pr-1 text-left"
            disabled={!wifi.available || togglingWifi}
            aria-pressed={wifi.enabled}
            aria-label={buildConnectivityToggleAriaLabel('wifi', wifi)}
            onClick={() => void handleToggleWifi()}
          >
            <span className="conn-tile-badge flex-none w-8 h-8 rounded-full inline-flex items-center justify-center">
              <WifiSignalGlyph
                available={wifi.available}
                enabled={wifi.enabled}
                level={wifiSignalLevel}
              />
            </span>
            <span className="flex-1 min-w-0 flex flex-col justify-center gap-0.5">
              <span className="conn-tile-title text-body font-medium leading-[17px] truncate">
                Wi-Fi
              </span>
              <span className="conn-tile-sub flex items-center gap-1 min-w-0 text-ctrl leading-[15px]">
                {wifi.enabled && wifi.connected && !togglingWifi && (
                  <span
                    className="flex-none w-1.5 h-1.5 rounded-full bg-success"
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 truncate">{wifiSubtext}</span>
              </span>
            </span>
          </MixerPressButton>
          <button
            type="button"
            className="conn-tile-settings flex-none mr-1 w-7 h-9 rounded-control inline-flex items-center justify-center"
            aria-label="展开 Wi-Fi 网络列表"
            aria-expanded={connDrawer === 'wifi'}
            onClick={(e) => {
              e.stopPropagation()
              openConnDrawer('wifi')
            }}
          >
            <Icon name="chevron-right" size={14} />
          </button>
        </div>

        <div
          className={`conn-tile flex items-center h-full min-w-0 rounded-card overflow-hidden${
            bt.available && bt.enabled ? ' is-on' : ''
          }${!bt.available ? ' is-unavailable' : ''}${togglingBt ? ' is-toggling' : ''}`}
        >
          <MixerPressButton
            pressPose={plainButtonTap}
            type="button"
            className="conn-tile-main flex-1 min-w-0 h-full flex items-center gap-2.5 pl-2.5 pr-1 text-left"
            disabled={!bt.available || togglingBt}
            aria-pressed={bt.enabled}
            aria-label={buildConnectivityToggleAriaLabel('bluetooth', bt)}
            onClick={() => void handleToggleBluetooth()}
          >
            <span className="conn-tile-badge flex-none w-8 h-8 rounded-full inline-flex items-center justify-center">
              <Icon name={bt.available && bt.enabled ? 'bluetooth' : 'bluetooth-off'} size={15} />
            </span>
            <span className="flex-1 min-w-0 flex flex-col justify-center gap-0.5">
              <span className="conn-tile-title text-body font-medium leading-[17px] truncate">
                蓝牙
              </span>
              <span className="conn-tile-sub flex items-center gap-1 min-w-0 text-ctrl leading-[15px]">
                {bt.enabled && bt.connectedDevices.length > 0 && !togglingBt && (
                  <span
                    className="flex-none w-1.5 h-1.5 rounded-full bg-success"
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 truncate">{btSubtext}</span>
              </span>
            </span>
          </MixerPressButton>
          <button
            type="button"
            className="conn-tile-settings flex-none mr-1 w-7 h-9 rounded-control inline-flex items-center justify-center"
            aria-label="展开蓝牙设备列表"
            aria-expanded={connDrawer === 'bluetooth'}
            onClick={(e) => {
              e.stopPropagation()
              openConnDrawer('bluetooth')
            }}
          >
            <Icon name="chevron-right" size={14} />
          </button>
        </div>
      </div>

      {/* 第二段：系统主声音控区（输出设备选择 + 静默管理/刷新 + 36px 嵌入式横向主音量轨道） */}
      <div
        data-fx-row="item"
        className="master-audio-strip shrink-0 flex flex-col gap-2"
        role="group"
        aria-label="系统声音主控"
      >
        <div className="dhl-page-toolbar justify-between gap-1.5 h-7 min-w-0">
          {visibleDevices.length > 0 ? (
            <ThemedSelect
              variant="ghost"
              size="sm"
              className={`min-w-0 flex-1 w-full !text-body font-medium${switchingDeviceId ? ' opacity-65' : ''}`}
              ariaLabel="选择默认音频输出设备"
              disabled={busy || Boolean(switchingDeviceId)}
              value={visibleDevices.find((d) => d.isDefault)?.id ?? visibleDevices[0]?.id ?? ''}
              options={visibleDevices.map((dev) => ({
                value: dev.id,
                label: tidyDeviceName(dev.name)
              }))}
              onChange={(nextId) => {
                const target = visibleDevices.find((d) => d.id === String(nextId))
                if (target) void switchOutputDevice(target)
              }}
            />
          ) : (
            <span className="flex-1 min-w-0 truncate text-body text-ink-3 px-1">
              无可用输出设备
            </span>
          )}

          <div className="flex flex-none items-center gap-0.5">
            <button
              type="button"
              className={`mixer-icon-btn dhl-btn-verb dhl-btn-verb-md px-2${visibilityDrawerOpen ? ' is-active' : ''}`}
              aria-label="管理调音台显示项"
              aria-expanded={visibilityDrawerOpen}
              onClick={() => {
                closeConnDrawer()
                setVisibilityDrawerOpen((v) => !v)
              }}
            >
              <Icon name="sliders" size={13} />
              <span className="tabular-nums">
                {visibilitySummary.totalHiddenCount > 0
                  ? `管理 (${visibilitySummary.totalHiddenCount})`
                  : '管理'}
              </span>
            </button>

            <button
              type="button"
              className="mixer-icon-btn dhl-btn-verb dhl-btn-verb-md w-7 px-0"
              disabled={busy}
              aria-label="刷新音频与无线连接状态"
              onClick={() => void refreshAll()}
            >
              <Icon name="refresh" size={14} />
            </button>
          </div>
        </div>

        <div className="audio-master-row flex h-7 items-center gap-2.5 px-1">
          <button
            type="button"
            className={`audio-embed-mute master-mute-btn inline-flex h-6 w-6 flex-none items-center justify-center rounded-control border-0 bg-transparent cursor-pointer${
              isMasterEffectivelyMuted ? ' is-muted text-danger' : ' text-ink'
            }`}
            disabled={!masterReady || masterMuteBusy}
            aria-pressed={masterMuted}
            aria-label={masterMuted ? '取消系统静音' : '系统静音'}
            onClick={() => void handleToggleMasterMute()}
          >
            <Icon name={isMasterEffectivelyMuted ? 'volume-mute' : 'volume'} size={15} />
          </button>
          <SlimVolumeSlider
            variant="master"
            className="flex-1 min-w-0"
            value={displayedMasterVolume}
            disabled={!masterReady}
            muted={isMasterEffectivelyMuted}
            ariaLabel="系统主音量"
            ariaValuetext={
              masterReady
                ? `${displayedMasterVolume}%${masterMuted ? '，已静音' : ''}`
                : '暂不可用'
            }
            onChange={handleMasterVolumeChange}
            onCommit={handleMasterVolumeCommit}
          />
          <output
            className="w-9 flex-none text-right font-mono text-ctrl font-medium tabular-nums text-ink"
            aria-hidden="true"
          >
            {masterReady ? `${displayedMasterVolume}%` : '--'}
          </output>
        </div>
      </div>

      {/* 第三段：单应用清爽无框混音行（40px 行高 + 发丝底线 + 右侧纤细横向滑轨） */}
      <div className="audio-body relative flex flex-1 min-h-0 flex-col overflow-hidden">
        {!sessions.length ? (
          <LiquidSurface
            flat
            variant="card"
            data-fx-row="item"
            className="mixer-empty-card flex-1 min-h-0 flex flex-col items-center justify-center gap-1.5 px-3 py-3 rounded-card text-center"
            role="status"
          >
            <span
              className="empty-guide-icon lg-glass-chip grid place-items-center w-8 h-8 mb-0.5 rounded-control text-ink-2"
              aria-hidden="true"
            >
              <Icon name="volume" size={18} />
            </span>
            <strong className="empty-guide-title text-body font-semibold text-ink">
              {readError ? '暂时无法读取音频会话' : '暂无音频会话'}
            </strong>
            <UiButton
              variant="primary"
              size="md"
              className="empty-guide-cta mt-1"
              leadingIcon={<Icon name="refresh" size={12} />}
              disabled={busy}
              onClick={() => void refresh()}
            >
              <span>刷新音频会话</span>
            </UiButton>
          </LiquidSurface>
        ) : !visibleSessionEntries.length ? (
          <LiquidSurface
            flat
            variant="card"
            data-fx-row="item"
            className="mixer-empty-card flex-1 min-h-0 flex flex-col items-center justify-center gap-1.5 px-3 py-3 rounded-card text-center"
            role="status"
          >
            <span
              className="empty-guide-icon lg-glass-chip grid place-items-center w-8 h-8 mb-0.5 rounded-control text-ink-2"
              aria-hidden="true"
            >
              <Icon name="eye-off" size={18} />
            </span>
            <strong className="empty-guide-title text-body font-semibold text-ink">
              当前音频条目均已隐藏
            </strong>
            <UiButton
              variant="primary"
              size="md"
              className="empty-guide-cta mt-1"
              onClick={() => setVisibilityDrawerOpen(true)}
            >
              <span>打开管理显示项</span>
            </UiButton>
          </LiquidSurface>
        ) : (
          <div
            className="flex flex-1 min-h-0 flex-col gap-1 overflow-hidden"
            onWheel={sessionPager.onWheel}
          >
            <div
              ref={soundListRef}
              className={`sound-list flex-1 min-h-0 overflow-hidden flex flex-col bg-transparent${
                hasScrollTop ? ' has-scroll-top' : ''
              }${hasScrollBottom ? ' has-scroll-bottom' : ''}`}
            >
              {sessionPager.pageItems.map(({ session, deviceHint }) => {
                const vol = displayedVolume(session)
                const isActive = Boolean(session.active && !session.muted)
                const appIcon = resolveSessionAppIcon(session, hubApps, hubIcons)
                const fullDevHint = tidyDeviceName(session.deviceName)
                return (
                  <div
                    key={session.id}
                    data-fx-row="item"
                    className={`audio-app-row dhl-row-flat sound-channel shrink-0 flex h-[40px] items-center gap-2 px-1.5${
                      session.muted ? ' muted' : ''
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="audio-app-icon flex-none inline-flex h-[22px] w-[22px] items-center justify-center rounded-inner overflow-hidden">
                        {appIcon ? (
                          <img
                            src={appIcon}
                            alt=""
                            draggable={false}
                            className="h-[16px] w-[16px] object-contain"
                          />
                        ) : (
                          <span className="text-meta font-medium text-ink-2">
                            {sessionInitialChar(session.name)}
                          </span>
                        )}
                      </span>
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span
                          className={`min-w-0 truncate text-body font-medium ${
                            session.muted ? 'text-ink-2' : 'text-ink'
                          }`}
                          title={fullDevHint ? `${session.name} · ${fullDevHint}` : session.name}
                        >
                          {session.name}
                        </span>
                        {deviceHint && (
                          <span className="max-w-[76px] flex-none truncate text-meta text-ink-3" title={fullDevHint}>
                            {deviceHint}
                          </span>
                        )}
                        {isActive && (
                          <span
                            className="audio-live-bars inline-flex items-end gap-[2px] h-2.5 flex-none"
                            aria-hidden="true"
                          >
                            <span className="w-[2px] h-1 rounded-full bg-accent opacity-75" />
                            <span className="w-[2px] h-2.5 rounded-full bg-accent" />
                            <span className="w-[2px] h-1.5 rounded-full bg-accent opacity-85" />
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-none items-center gap-1.5">
                      <button
                        type="button"
                        className={`audio-embed-mute mute inline-flex h-6 w-6 flex-none items-center justify-center rounded-inner border-0 bg-transparent cursor-pointer${
                          session.muted ? ' is-active text-danger' : ' text-ink-2 hover:text-ink'
                        }`}
                        disabled={busy}
                        aria-pressed={session.muted}
                        aria-label={`${session.muted ? '取消' : ''}静音${session.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void updateSession(session, undefined, !session.muted)
                        }}
                      >
                        <Icon name={session.muted ? 'volume-mute' : 'volume'} size={13} />
                      </button>
                      <SlimVolumeSlider
                        variant="app"
                        className="w-[116px] flex-none"
                        value={vol}
                        disabled={exclusive}
                        muted={session.muted}
                        ariaLabel={`${session.name}音量`}
                        ariaValuetext={`${vol}%${session.muted ? '，已静音' : ''}`}
                        onChange={(nextVol) => draftVolumeValue(session.id, nextVol)}
                        onCommit={(nextVol) => void updateSession(session, nextVol)}
                      />
                      <output
                        className={`w-9 flex-none text-right font-mono text-ctrl font-medium tabular-nums ${
                          session.muted ? 'text-ink-3' : 'text-ink-2'
                        }`}
                        aria-hidden="true"
                      >
                        {vol}%
                      </output>
                    </div>
                  </div>
                )
              })}
            </div>
            <PagedStrip
              page={sessionPager.page}
              totalPages={sessionPager.totalPages}
              totalItems={visibleSessionEntries.length}
              onPageChange={sessionPager.setPage}
              ariaLabel="音频通道分页导航"
            />
          </div>
        )}

        {feedbackText && (
          <div className="mixer-feedback-stack shrink-0 flex items-center justify-between gap-2 px-1 max-h-[28px] overflow-hidden">
            <p
              className={`min-w-0 flex-1 truncate text-meta leading-[18px] m-0 ${
                isFeedbackError ? 'mixer-error text-danger' : 'mixer-feedback text-ink-2'
              }`}
              role={isFeedbackError ? 'alert' : 'status'}
            >
              {feedbackText}
            </p>
            {showOpenRadiosAction && (
              <UiButton
                variant="secondary"
                size="sm"
                className="flex-none"
                aria-label="打开系统无线电隐私设置"
                onClick={() => void handleOpenConnectivitySettings('radios')}
              >
                去开启
              </UiButton>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

export default AudioMixer
