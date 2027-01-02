import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from 'react'
import { setIslandPageStatus } from '../island/pageStatus'
import { DirectionalPane, useDirectionalStagger } from '@/components/DirectionalPane'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import type { IconName } from '@/components/icon-data'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import { ThemedSelect } from '@/components/ThemedSelect'
import { RbElasticSlider, RbSpecularButton } from '@/components/rb'
import MotionSwitch from '@/components/MotionSwitch'
import {
  QuietRow,
  QuietRowButton,
  QuietRowGlyph,
  QuietRowMono,
  QuietRowSub,
  QuietRowTitle,
  QuietSectionLabel
} from '@/components/quiet/QuietRow'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import type { QuietMenuItem } from '@/components/quiet/types'
import '@/components/quiet/quiet-calm.css'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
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
  resolveMixerAppKey,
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

/** 首字母徽标按名称稳定取一种分类色（--chart-1..8），同一应用每次长相一致。 */
function sessionMonoHue(name: string): string {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return `var(--chart-${(hash % 7) + 1})`
}

function isSystemSoundSession(session: Session): boolean {
  const key = (session.appKey ?? '').trim().toLowerCase()
  return key === 'system-sounds' || key === 'system' || session.name.trim() === '系统声音'
}

/** 连接抽屉与空状态共用的单图标插画位（替代默认三卡插画）。 */
function AudioEmptyArt({ icon }: { icon: IconName }) {
  return (
    <span className="audio-empty-art" aria-hidden="true">
      <Icon name={icon} size={20} />
    </span>
  )
}

/** 连接抽屉列表的方向键选择 / Enter 激活（焦点在列表容器上时生效）。 */
function handleConnListKeyDown(
  event: ReactKeyboardEvent<HTMLElement>,
  count: number,
  index: number,
  setIndex: (next: number) => void,
  activate: (index: number) => void
): void {
  if (count <= 0) return
  const target = event.target as HTMLElement
  const onList = target === event.currentTarget
  if (!onList && target.closest('input, textarea, form')) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    setIndex(Math.max(0, Math.min(count - 1, index + step)))
    // 焦点在行内按钮上时换行后收回列表容器，选中态与焦点一致
    if (!onList) event.currentTarget.focus({ preventScroll: true })
  } else if (event.key === 'Enter' && onList) {
    event.preventDefault()
    activate(Math.max(0, Math.min(count - 1, index)))
  }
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
  return (
    <RbElasticSlider
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      muted={muted}
      variant={variant}
      dataPart="audio-slider"
      maxStretch={variant === 'master' ? 10 : 8}
      ariaLabel={ariaLabel}
      ariaValuetext={ariaValuetext}
      className={className}
      onChange={onChange}
      onCommit={onCommit}
    />
  )
}

/** 按信号强度分级渲染 Wi-Fi 矢量图标，关闭或无硬件时显示断开态。 */
function WifiSignalGlyph({
  available,
  enabled,
  level,
  size = 14
}: {
  available: boolean
  enabled: boolean
  level: 0 | 1 | 2 | 3
  size?: number
}) {
  if (!available || !enabled || level === 0) {
    return <Icon name="wifi-off" size={size} />
  }
  return (
    <svg
      width={size}
      height={size}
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
  const [wifiSelIndex, setWifiSelIndex] = useState(0)
  const [btSelIndex, setBtSelIndex] = useState(0)

  // 系统主音量状态
  const [masterReady, setMasterReady] = useState(false)
  const [masterVolume, setMasterVolume] = useState(0)
  const [masterMuted, setMasterMuted] = useState(false)
  const [masterDraft, setMasterDraft] = useState<number | null>(null)
  const [masterMuteBusy, setMasterMuteBusy] = useState(false)

  // 输出设备与应用混音会话状态
  const [devices, setDevices] = useState<AudioDevice[]>([])
  const [sessions, setSessions] = useState<Session[]>([])
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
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

  // 抽屉焦点管理：Esc 由岛根 onKeyDown 分发，焦点一旦掉到 body（按钮被禁用 / 被卸载），Esc 与键盘导航全部失效。
  // 规则：抽屉打开期间焦点必须留在抽屉里（优先列表容器）；抽屉关闭后焦点还给打开它的按钮。
  const mixerRef = useRef<HTMLElement | null>(null)
  const connDrawerRef = useRef<HTMLDivElement | null>(null)
  const visibilityDrawerRef = useRef<HTMLDivElement | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const lastToggledVisibilityRef = useRef<string | null>(null)
  const focusDrawer = useCallback((el: HTMLElement | null) => {
    if (!el) return
    const list = el.querySelector<HTMLElement>('[data-quiet-focus-root]')
    ;(list ?? el).focus({ preventScroll: true })
  }, [])

  /** 焦点是否已「丢失」：落在 body、落在被禁用的控件上，或停在本页抽屉之外但仍在本页内（被抽屉盖住的控件）。 */
  const isFocusLostFor = useCallback((drawer: HTMLElement): boolean => {
    const ae = document.activeElement
    if (!ae || ae === document.body) return true
    if (ae instanceof HTMLElement && ae.matches(':disabled')) return true
    if (drawer.contains(ae)) return false
    const root = mixerRef.current
    return Boolean(root && root.contains(ae))
  }, [])

  const resolveMasterMenuTrigger = useCallback((): HTMLElement | null => {
    const root = mixerRef.current
    if (!root) return null
    return (
      root.querySelector<HTMLElement>('button.audio-master-menu') ??
      root.querySelector<HTMLElement>('[aria-label="输出设备更多操作"]')
    )
  }, [])

  /** 记住打开抽屉的控件，关闭后把焦点还给它；未指定时退回主音量区 ··· 触发钮。 */
  const rememberReturnFocus = useCallback(
    (fallback?: HTMLElement | string | null) => {
      const root = mixerRef.current
      const ae = document.activeElement
      let pick: HTMLElement | null = null
      if (fallback instanceof HTMLElement) pick = fallback
      else if (typeof fallback === 'string') pick = root?.querySelector<HTMLElement>(fallback) ?? null
      else pick = resolveMasterMenuTrigger()
      returnFocusRef.current =
        ae instanceof HTMLElement && root?.contains(ae) && !ae.closest('.audio-drawer') ? ae : pick
    },
    [resolveMasterMenuTrigger]
  )

  const openVisibilityDrawer = useCallback(() => {
    rememberReturnFocus(resolveMasterMenuTrigger())
    setVisibilityDrawerOpen(true)
  }, [rememberReturnFocus, resolveMasterMenuTrigger])

  useEscapeLayer(Boolean(connDrawer), () => {
    if (wifiPasswordSsid) {
      setWifiPasswordSsid(null)
      setWifiPasswordDraft('')
      setWifiPasswordVisible(false)
      requestAnimationFrame(() => focusDrawer(connDrawerRef.current))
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

  const sessionRowLimit = useProgressiveRows(soundListRef, {
    count: visibleSessionEntries.length,
    activeIndex: -1,
    resetKey: `${visibleSessionEntries.length}:${mixerVisibility.devices}:${mixerVisibility.apps}`
  })
  const visibleSessionSlice = useMemo(
    () => visibleSessionEntries.slice(0, sessionRowLimit),
    [visibleSessionEntries, sessionRowLimit]
  )
  useDirectionalStagger(soundListRef, {
    // 固定键：应用出声 / 停声只增减行，不重播整列滑入
    activeKey: 'sessions',
    dir: 1,
    reducedMotion,
    enabled: visibleSessionEntries.length > 0,
    animateOnMount: true,
    replayWhenReady: true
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
        setSessionsLoaded(true)
      }
    } catch (e) {
      if (!disposedRef.current && ticket === sequenceRef.current) {
        setReadError(String(e))
        setSessions([])
        setSessionsLoaded(true)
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

    const applyExternalMasterVolume = (payload: { volume: number; muted: boolean }) => {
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
    }

    register(listenHost<SystemVolumeFeedbackPayload>('island-volume-feedback', applyExternalMasterVolume))
    register(listenHost<{ volume: number; muted: boolean }>('takeover-volume-feedback', applyExternalMasterVolume))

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
    if (connDrawer !== kind) {
      rememberReturnFocus(
        kind === 'wifi' ? 'button[aria-label="展开 Wi-Fi 网络列表"]' : 'button[aria-label="展开蓝牙设备列表"]'
      )
    }
    setVisibilityDrawerOpen(false)
    setWifiListError('')
    setBtListError('')
    setWifiPasswordSsid(null)
    setWifiPasswordDraft('')
    setWifiPasswordVisible(false)
    setWifiSelIndex(0)
    setBtSelIndex(0)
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
    lastToggledVisibilityRef.current = item.id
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

  const wifiSelected = Math.max(0, Math.min(wifiNetworks.length - 1, wifiSelIndex))
  const btSelected = Math.max(0, Math.min(btDevices.length - 1, btSelIndex))
  const anyDrawerOpen = visibilityDrawerOpen || connDrawer !== null

  // 连接抽屉：打开、阶段切换（扫描 → 列表 / 关闭态 → 列表）、连接 / 断开 / 开启进行中与结束、密码行收起后，
  // 只要焦点丢了就收回到抽屉（列表出现时优先列表容器，方向键与 Enter 才有效）。
  useEffect(() => {
    if (!connDrawer || !active) return
    const id = requestAnimationFrame(() => {
      const el = connDrawerRef.current
      if (!el) return
      const ae = document.activeElement
      const onShell = ae === el && Boolean(el.querySelector('[data-quiet-focus-root]'))
      if (onShell || isFocusLostFor(el)) focusDrawer(el)
    })
    return () => cancelAnimationFrame(id)
  }, [
    active,
    connDrawer,
    connStageKey,
    wifiBusySsid,
    btBusyId,
    togglingWifi,
    togglingBt,
    wifiPasswordSsid,
    wifiScanning,
    btScanning,
    focusDrawer,
    isFocusLostFor
  ])

  // 显示项抽屉：打开时、保存开关结束后（开关保存期间被禁用会失焦）把焦点放回刚切换的开关或抽屉本身。
  useEffect(() => {
    if (!visibilityDrawerOpen || !active) return
    const id = requestAnimationFrame(() => {
      const el = visibilityDrawerRef.current
      if (!el || !isFocusLostFor(el)) return
      const lastId = lastToggledVisibilityRef.current
      const sw =
        !visibilitySaving && lastId
          ? Array.from(el.querySelectorAll<HTMLElement>('[data-visibility-id]'))
              .find((row) => row.getAttribute('data-visibility-id') === lastId)
              ?.querySelector<HTMLElement>('[role="switch"]:not(:disabled)')
          : null
      ;(sw ?? el).focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(id)
  }, [active, visibilityDrawerOpen, visibilitySaving, isFocusLostFor])

  // 抽屉全部关闭后，焦点还给打开它的控件（抽屉退场期间焦点仍在抽屉里或已掉到 body）。
  const drawerWasOpenRef = useRef(false)
  useEffect(() => {
    const wasOpen = drawerWasOpenRef.current
    drawerWasOpenRef.current = anyDrawerOpen
    if (anyDrawerOpen) return
    lastToggledVisibilityRef.current = null
    if (!wasOpen || !active) return
    const id = requestAnimationFrame(() => {
      const root = mixerRef.current
      const ae = document.activeElement
      const lost =
        !ae ||
        ae === document.body ||
        (ae instanceof HTMLElement && (ae.matches(':disabled') || Boolean(ae.closest('.audio-drawer'))))
      if (!root || !lost) return
      const saved = returnFocusRef.current
      const target =
        saved && saved.isConnected && root.contains(saved) && !saved.matches(':disabled')
          ? saved
          : resolveMasterMenuTrigger()
      target?.focus({ preventScroll: true })
      returnFocusRef.current = null
    })
    return () => cancelAnimationFrame(id)
  }, [active, anyDrawerOpen, resolveMasterMenuTrigger])

  // 键盘换行时把选中行滚进可视区
  useEffect(() => {
    if (connDrawer !== 'wifi' && connDrawer !== 'bluetooth') return
    const index = connDrawer === 'wifi' ? wifiSelected : btSelected
    const list = connDrawerRef.current?.querySelector<HTMLElement>('.conn-drawer-list')
    const row = list?.querySelector<HTMLElement>(`.quiet-row[data-index="${index}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [connDrawer, wifiSelected, btSelected])

  /** 抽屉里的焦点丢失兜底：被禁用的控件失焦（relatedTarget 为空）时下一帧收回 */
  const handleMixerBlur = (event: ReactFocusEvent<HTMLElement>) => {
    if (!anyDrawerOpen || event.relatedTarget) return
    requestAnimationFrame(() => {
      const el = connDrawer ? connDrawerRef.current : visibilityDrawerRef.current
      if (el && isFocusLostFor(el)) focusDrawer(el)
    })
  }
  const hiddenCount = visibilitySummary.totalHiddenCount

  const masterMenuItems = useMemo<QuietMenuItem[]>(
    () => [
      {
        type: 'action',
        id: 'manage',
        label: hiddenCount > 0 ? `管理显示项（${hiddenCount} 项已隐藏）` : '管理调音台显示项',
        icon: 'sliders',
        onSelect: () => {
          closeConnDrawer()
          if (visibilityDrawerOpen) setVisibilityDrawerOpen(false)
          else openVisibilityDrawer()
        }
      },
      {
        type: 'action',
        id: 'refresh',
        label: '刷新音频与无线连接状态',
        icon: 'refresh',
        disabled: busy,
        onSelect: () => void refreshAll()
      }
    ],
    [hiddenCount, busy, visibilityDrawerOpen, closeConnDrawer, openVisibilityDrawer, refreshAll]
  )

  const sessionRowMenu = useCallback(
    (session: Session): QuietMenuItem[] => {
      const appKey = resolveMixerAppKey(session)
      if (!appKey) return []
      return [
        {
          type: 'action',
          id: 'hide',
          label: `从调音台隐藏「${session.name}」`,
          icon: 'eye-off',
          onSelect: () => void toggleVisibilityItem('apps', { id: appKey, name: session.name }, false)
        }
      ]
    },
    [toggleVisibilityItem]
  )

  const renderVisibilityRows = (
    group: MixerVisibilityGroup,
    rows: typeof visibilitySummary.devices,
    missingText: string,
    labelPrefix: string
  ): ReactNode =>
    rows.map((row, index) => {
      const sub = [row.sameName ? row.id : '', row.missing ? missingText : ''].filter(Boolean).join(' · ')
      return (
        <QuietRow
          key={`${group}-${row.id}`}
          index={index}
          selected={false}
          size="dense"
          clickBehavior="none"
          onActivate={() => undefined}
          ariaLabel={`${labelPrefix}：${row.name}`}
          className="audio-quiet-row"
          dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'row', 'data-visibility-id': row.id }}
          main={
            <>
              <QuietRowTitle>
                <span title={row.name}>{row.name}</span>
              </QuietRowTitle>
              {sub ? <QuietRowSub>{sub}</QuietRowSub> : null}
            </>
          }
          fixedTrail={
            <span data-quiet-interactive="" className="inline-flex items-center">
              <MotionSwitch
                checked={row.visible}
                disabled={visibilitySaving}
                label={`${labelPrefix}：${row.name}`}
                onToggle={() => void toggleVisibilityItem(group, row, !row.visible)}
              />
            </span>
          }
        />
      )
    })

  const renderConnEmpty = (
    icon: IconName,
    title: string,
    action?: { label: string; onClick: () => void; disabled?: boolean }
  ): ReactNode => (
    <div data-fx-row="item" className="audio-conn-empty flex-1 min-h-0 flex">
      <QuietEmptyState
        compact
        art={<AudioEmptyArt icon={icon} />}
        title={title}
        action={
          action
            ? {
                label: action.label,
                // 进行中保留按钮（显示「开启中…」），只拦截重复点击：卸载按钮会让焦点掉到 body
                onClick: () => {
                  if (!action.disabled) action.onClick()
                },
                dataAttrs: { 'data-busy': action.disabled ? 'true' : undefined }
              }
            : undefined
        }
        dataAttrs={{ 'data-dhl-part': 'audio-conn-empty' }}
      />
    </div>
  )

  const renderConnStatus = (text: string): ReactNode => (
    <div
      data-fx-row="item"
      className="audio-conn-status flex-1 min-h-0 flex items-center justify-center"
      role="status"
    >
      {text}
    </div>
  )

  return (
    <section
      ref={mixerRef}
      onBlur={handleMixerBlur}
      data-dhl-part="audio-mixer"
      className="audio-mixer quiet-calm relative flex flex-1 h-full min-h-0 flex-col gap-2 overflow-hidden text-ink text-body"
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
          ref={visibilityDrawerRef}
          tabIndex={-1}
          data-fx-ignore="true"
          className="visibility-drawer audio-drawer scroll-y h-full w-full overflow-x-hidden overflow-y-auto overscroll-contain flex flex-col"
          role="region"
          aria-label="管理调音台显示项"
        >
          <div className="audio-drawer-head drawer-head">
            <span className="audio-drawer-title">管理显示项</span>
            <QuietRowButton className="drawer-close" onClick={() => setVisibilityDrawerOpen(false)}>
              完成
            </QuietRowButton>
          </div>
          {visibilityError && (
            <p className="mixer-error audio-drawer-error" role="alert">
              {visibilityError}
            </p>
          )}
          <DirectionalPane
            animateOnMount
            activeKey="visibility-list"
            dir={1}
            reducedMotion={reducedMotion}
            className="flex flex-col gap-1 pb-2"
          >
            <div data-fx-row="item">
              <QuietSectionLabel className="audio-sec">输出设备</QuietSectionLabel>
            </div>
            <div className="drawer-group quiet-list" role="listbox" aria-label="输出设备显示项">
              {renderVisibilityRows('devices', visibilitySummary.devices, '当前未检测到', '显示输出设备')}
            </div>
            {!visibilitySummary.devices.length && (
              <p data-fx-row="item" className="drawer-empty audio-drawer-empty">
                暂无可用的输出设备。
              </p>
            )}
            <div data-fx-row="item">
              <QuietSectionLabel className="audio-sec">应用会话</QuietSectionLabel>
            </div>
            <div className="drawer-group quiet-list" role="listbox" aria-label="应用会话显示项">
              {renderVisibilityRows('apps', visibilitySummary.apps, '当前没有声音会话', '显示应用')}
            </div>
            {!visibilitySummary.apps.length && (
              <p data-fx-row="item" className="drawer-empty audio-drawer-empty">
                暂无可识别的应用。
              </p>
            )}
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
          ref={connDrawerRef}
          tabIndex={-1}
          data-island-keep-open="true"
          data-fx-ignore="true"
          className="conn-drawer audio-drawer flex h-full w-full flex-col overflow-hidden"
          role="region"
          aria-label={connDrawer === 'wifi' ? 'Wi-Fi 网络选择' : '蓝牙设备选择'}
        >
          <div className="audio-drawer-head conn-drawer-head">
            <span className="audio-drawer-title inline-flex items-center gap-1.5">
              <Icon name={connDrawer === 'wifi' ? 'wifi' : 'bluetooth'} size={14} />
              <span>{connDrawer === 'wifi' ? 'Wi-Fi' : '蓝牙'}</span>
            </span>
            <div className="inline-flex items-center gap-1">
              <QuietRowButton
                iconOnly
                icon="refresh"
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
              />
              <QuietRowButton
                iconOnly
                icon="close"
                className="mixer-icon-btn"
                aria-label="关闭"
                onClick={closeConnDrawer}
              />
            </div>
          </div>

          {(connDrawer === 'wifi' ? wifiListError : btListError) && (
            <p className="conn-drawer-error audio-drawer-error" role="alert">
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
              renderConnEmpty(
                'wifi-off',
                connectivity.wifi.available ? 'Wi-Fi 已关闭' : connectivity.wifi.statusText,
                connectivity.wifi.available
                  ? {
                      label: togglingWifi ? '开启中…' : '开启 Wi-Fi',
                      onClick: () => void handleEnableWifiFromDrawer(),
                      disabled: togglingWifi
                    }
                  : undefined
              )
            ) : wifiScanning && !wifiNetworks.length ? (
              renderConnStatus('扫描中…')
            ) : !wifiNetworks.length ? (
              renderConnEmpty('wifi', '暂无可用网络')
            ) : (
              <div
                className="conn-drawer-list quiet-list scroll-y flex-1 min-h-0 overflow-y-auto overflow-x-hidden"
                role="listbox"
                aria-label="Wi-Fi 网络"
                tabIndex={0}
                data-quiet-focus-root=""
                onKeyDown={(event) =>
                  handleConnListKeyDown(event, wifiNetworks.length, wifiSelected, setWifiSelIndex, (i) => {
                    const net = wifiNetworks[i]
                    if (net) handleWifiActionClick(net)
                  })
                }
              >
                {wifiNetworks.map((net, index) => {
                  const isBusy = wifiBusySsid === net.ssid
                  const isExpandedPwd = wifiPasswordSsid === net.ssid
                  const sigLevel = resolveWifiSignalLevel({
                    available: true,
                    enabled: true,
                    connected: net.connected,
                    signalQuality: net.signalQuality
                  })
                  const label = isBusy
                    ? net.connected
                      ? '断开中…'
                      : '连接中…'
                    : net.connected
                      ? '断开'
                      : '连接'
                  return (
                    <div key={net.ssid} className="audio-conn-slot flex flex-col">
                      <QuietRow
                        index={index}
                        selected={index === wifiSelected}
                        size="dense"
                        onSelect={() => setWifiSelIndex(index)}
                        onActivate={() => handleWifiActionClick(net)}
                        primaryLabel={label}
                        busy={isBusy}
                        primaryDisabled={Boolean(wifiBusySsid) && !isBusy}
                        ariaLabel={`${net.ssid}${net.connected ? '，已连接' : ''}${net.secured ? '，加密' : ''}`}
                        className={`audio-quiet-row${net.connected ? ' is-connected' : ''}`}
                        dataAttrs={{ 'data-fx-row': 'item', 'data-ssid': net.ssid }}
                        lead={
                          <span className="audio-conn-glyph">
                            <WifiSignalGlyph available enabled level={sigLevel} size={18} />
                          </span>
                        }
                        main={
                          <QuietRowTitle
                            trailing={
                              <span className="audio-title-marks">
                                {net.connected && <span className="audio-dot" aria-hidden="true" />}
                                {net.secured && <Icon name="lock" size={11} className="audio-lock" />}
                              </span>
                            }
                          >
                            <span title={net.ssid}>{net.ssid}</span>
                          </QuietRowTitle>
                        }
                      />
                      {isExpandedPwd && (
                        <form
                          className="conn-pwd-row audio-pwd-row"
                          onSubmit={(e) => {
                            e.preventDefault()
                            if (wifiPasswordDraft) {
                              void handleWifiConnectSubmit(net, wifiPasswordDraft)
                            }
                          }}
                        >
                          <div className="audio-pwd-field">
                            <input
                              ref={wifiPasswordInputRef}
                              type={wifiPasswordVisible ? 'text' : 'password'}
                              value={wifiPasswordDraft}
                              onChange={(e) => setWifiPasswordDraft(e.target.value)}
                              className="audio-pwd-input dhl-bare-input"
                              placeholder="输入密码"
                              aria-label={`${net.ssid} 密码`}
                              autoComplete="off"
                              spellCheck={false}
                              disabled={isBusy}
                            />
                            <QuietRowButton
                              iconOnly
                              icon={wifiPasswordVisible ? 'eye-off' : 'eye'}
                              className="audio-pwd-eye"
                              aria-label={wifiPasswordVisible ? '隐藏密码' : '显示密码'}
                              onClick={() => setWifiPasswordVisible((v) => !v)}
                            />
                          </div>
                          <RbSpecularButton
                            type="submit"
                            variant="primary"
                            size="md"
                            className="audio-pwd-submit flex-none"
                            disabled={isBusy || wifiPasswordDraft.length < 8}
                          >
                            {isBusy ? '连接中…' : '连接'}
                          </RbSpecularButton>
                        </form>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          ) : !connectivity.bluetooth.enabled ? (
            renderConnEmpty(
              'bluetooth-off',
              connectivity.bluetooth.available ? '蓝牙已关闭' : connectivity.bluetooth.statusText,
              connectivity.bluetooth.available
                ? {
                    label: togglingBt ? '开启中…' : '开启蓝牙',
                    onClick: () => void handleEnableBtFromDrawer(),
                    disabled: togglingBt
                  }
                : undefined
            )
          ) : btScanning && !btDevices.length ? (
            renderConnStatus('读取中…')
          ) : !btDevices.length ? (
            renderConnEmpty('bluetooth', '暂无已配对设备')
          ) : (
            <div
              className="conn-drawer-list quiet-list scroll-y flex-1 min-h-0 overflow-y-auto overflow-x-hidden"
              role="listbox"
              aria-label="已配对蓝牙设备"
              tabIndex={0}
              data-quiet-focus-root=""
              onKeyDown={(event) =>
                handleConnListKeyDown(event, btDevices.length, btSelected, setBtSelIndex, (i) => {
                  const dev = btDevices[i]
                  if (dev) void handleBtActionClick(dev)
                })
              }
            >
              {btDevices.map((dev, index) => {
                const isBusy = btBusyId === dev.id
                const label = isBusy
                  ? dev.connected
                    ? '断开中…'
                    : '连接中…'
                  : dev.connected
                    ? '断开'
                    : '连接'
                return (
                  <QuietRow
                    key={dev.id}
                    index={index}
                    selected={index === btSelected}
                    size="dense"
                    onSelect={() => setBtSelIndex(index)}
                    onActivate={() => void handleBtActionClick(dev)}
                    primaryLabel={label}
                    busy={isBusy}
                    primaryDisabled={Boolean(btBusyId) && !isBusy}
                    ariaLabel={`${dev.name}${dev.connected ? '，已连接' : ''}${
                      typeof dev.battery === 'number' ? `，电量 ${dev.battery}%` : ''
                    }`}
                    className={`audio-quiet-row${dev.connected ? ' is-connected' : ''}`}
                    dataAttrs={{ 'data-fx-row': 'item', 'data-bt-id': dev.id }}
                    lead={<QuietRowGlyph icon={resolveBluetoothCategoryIcon(dev.category)} />}
                    main={
                      <QuietRowTitle
                        trailing={
                          dev.connected ? (
                            <span className="audio-title-marks">
                              <span className="audio-dot" aria-hidden="true" />
                            </span>
                          ) : undefined
                        }
                      >
                        <span title={dev.name}>{dev.name}</span>
                      </QuietRowTitle>
                    }
                    meta={
                      typeof dev.battery === 'number' ? (
                        <span className="audio-num">{dev.battery}%</span>
                      ) : undefined
                    }
                  />
                )
              })}
            </div>
          )}
          </DirectionalPane>
        </div>
      </GsapPresence>

      {/* 第一段：Wi-Fi / 蓝牙双磁贴 */}
      <div
        data-fx-row="item"
        className="conn-tiles grid grid-cols-2 gap-2 shrink-0 h-[56px]"
        role="group"
        aria-label="无线连接快捷开关"
      >
        <div
          className={`conn-tile flex items-center h-full min-w-0 overflow-hidden${
            wifi.available && wifi.enabled ? ' is-on' : ''
          }${!wifi.available ? ' is-unavailable' : ''}${togglingWifi ? ' is-toggling' : ''}`}
        >
          <MixerPressButton
            pressPose={plainButtonTap}
            type="button"
            className="conn-tile-main flex-1 min-w-0 h-full flex items-center gap-2.5 pl-3 pr-1 text-left"
            disabled={!wifi.available || togglingWifi}
            aria-pressed={wifi.enabled}
            aria-label={buildConnectivityToggleAriaLabel('wifi', wifi)}
            onClick={() => void handleToggleWifi()}
          >
            <span className="conn-tile-badge flex-none w-6 h-6 rounded-full inline-flex items-center justify-center">
              <WifiSignalGlyph
                available={wifi.available}
                enabled={wifi.enabled}
                level={wifiSignalLevel}
                size={13}
              />
            </span>
            <span className="flex-1 min-w-0 flex flex-col justify-center gap-0.5">
              <span className="conn-tile-title truncate">Wi-Fi</span>
              <span className="conn-tile-sub min-w-0 truncate">{wifiSubtext}</span>
            </span>
          </MixerPressButton>
          <button
            type="button"
            className="conn-tile-settings flex-none mr-2 w-7 h-7 inline-flex items-center justify-center"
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
          className={`conn-tile flex items-center h-full min-w-0 overflow-hidden${
            bt.available && bt.enabled ? ' is-on' : ''
          }${!bt.available ? ' is-unavailable' : ''}${togglingBt ? ' is-toggling' : ''}`}
        >
          <MixerPressButton
            pressPose={plainButtonTap}
            type="button"
            className="conn-tile-main flex-1 min-w-0 h-full flex items-center gap-2.5 pl-3 pr-1 text-left"
            disabled={!bt.available || togglingBt}
            aria-pressed={bt.enabled}
            aria-label={buildConnectivityToggleAriaLabel('bluetooth', bt)}
            onClick={() => void handleToggleBluetooth()}
          >
            <span className="conn-tile-badge flex-none w-6 h-6 rounded-full inline-flex items-center justify-center">
              <Icon name={bt.available && bt.enabled ? 'bluetooth' : 'bluetooth-off'} size={13} />
            </span>
            <span className="flex-1 min-w-0 flex flex-col justify-center gap-0.5">
              <span className="conn-tile-title truncate">蓝牙</span>
              <span className="conn-tile-sub min-w-0 truncate">{btSubtext}</span>
            </span>
          </MixerPressButton>
          <button
            type="button"
            className="conn-tile-settings flex-none mr-2 w-7 h-7 inline-flex items-center justify-center"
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

      {/* 第二段：主音量卡（输出设备 + 管理 / 刷新 + 系统主音量） */}
      <div
        data-fx-row="item"
        className="master-audio-strip audio-master-card shrink-0 flex flex-col gap-1"
        role="group"
        aria-label="系统声音主控"
      >
        <div className="audio-master-head flex h-7 items-center justify-between gap-1 min-w-0">
          {visibleDevices.length > 0 ? (
            <ThemedSelect
              variant="ghost"
              size="sm"
              className={`audio-device-select min-w-0 flex-1 w-full${switchingDeviceId ? ' opacity-65' : ''}`}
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
            <span className="audio-device-none flex-1 min-w-0 truncate">无可用输出设备</span>
          )}

          <QuietMoreMenu
            variant="row"
            className="audio-master-menu quiet-head-btn"
            ariaLabel="输出设备更多操作"
            items={masterMenuItems}
            active={visibilityDrawerOpen}
          />
        </div>

        <div className="audio-master-row flex h-7 items-center gap-2">
          <QuietRowButton
            iconOnly
            icon={isMasterEffectivelyMuted ? 'volume-mute' : 'volume'}
            className={`master-mute-btn audio-mute-btn${isMasterEffectivelyMuted ? ' is-muted' : ''}`}
            disabled={!masterReady || masterMuteBusy}
            pressed={masterMuted}
            aria-label={masterMuted ? '取消系统静音' : '系统静音'}
            onClick={() => void handleToggleMasterMute()}
          />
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
            className="audio-num mr-1 w-9 flex-none text-right text-ctrl font-medium tabular-nums text-ink"
            aria-hidden="true"
          >
            {masterReady ? `${displayedMasterVolume}%` : '--'}
          </output>
        </div>
      </div>

      {/* 第三段：分应用混音（安静列表行，静音 + 滑杆 + 百分比常驻行尾） */}
      <div className="audio-body relative flex flex-1 min-h-0 flex-col overflow-hidden">
        {!sessionsLoaded && !readError ? (
          <div className="audio-skeleton quiet-list flex-1 min-h-0" role="status" aria-label="正在读取音频会话">
            {[0, 1, 2].map((i) => (
              <div key={i} className="audio-skel-row" aria-hidden="true">
                <span className="audio-skel-lead" />
                <span className="audio-skel-line" />
                <span className="audio-skel-bar" />
              </div>
            ))}
          </div>
        ) : !sessions.length ? (
          <div data-fx-row="item" className="audio-empty-slot flex-1 min-h-0 flex">
            <QuietEmptyState
              compact
              art={<AudioEmptyArt icon="volume" />}
              title={readError ? '暂时无法读取音频会话' : '暂无音频会话'}
              action={
                readError && !busy
                  ? { label: '重新读取', icon: 'refresh', onClick: () => void refresh() }
                  : undefined
              }
              dataAttrs={{ 'data-dhl-part': 'audio-empty', 'data-empty-kind': readError ? 'error' : 'none' }}
            />
          </div>
        ) : !visibleSessionEntries.length ? (
          <div data-fx-row="item" className="audio-empty-slot flex-1 min-h-0 flex">
            <QuietEmptyState
              compact
              art={<AudioEmptyArt icon="eye-off" />}
              title="当前音频条目均已隐藏"
              action={{ label: '打开管理显示项', onClick: openVisibilityDrawer }}
              dataAttrs={{ 'data-dhl-part': 'audio-empty', 'data-empty-kind': 'hidden' }}
            />
          </div>
        ) : (
          <div className="audio-session-scroll relative flex flex-1 min-h-0 flex-col overflow-hidden">
            <div
              ref={soundListRef}
              role="listbox"
              aria-label="应用音量"
              className={`sound-list quiet-list dhl-overlay-scroll-hide flex-1 min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain${
                hasScrollTop ? ' has-scroll-top' : ''
              }${hasScrollBottom ? ' has-scroll-bottom' : ''}`}
            >
              {visibleSessionSlice.map(({ session, deviceHint }, index) => {
                const vol = displayedVolume(session)
                const isActive = Boolean(session.active && !session.muted)
                const appIcon = resolveSessionAppIcon(session, hubApps, hubIcons)
                const fullDevHint = tidyDeviceName(session.deviceName)
                const lead = appIcon ? (
                  <span className="audio-app-icon">
                    <img src={appIcon} alt="" draggable={false} />
                  </span>
                ) : isSystemSoundSession(session) ? (
                  <QuietRowGlyph icon="volume" />
                ) : (
                  <QuietRowMono letter={sessionInitialChar(session.name)} hue={sessionMonoHue(session.name)} />
                )
                return (
                  <QuietRow
                    key={session.id}
                    index={index}
                    selected={false}
                    size="dense"
                    clickBehavior="none"
                    onActivate={() => undefined}
                    ariaLabel={`${session.name}${deviceHint ? `（${deviceHint}）` : ''}，音量 ${vol}%${
                      session.muted ? '，已静音' : ''
                    }`}
                    className={`audio-quiet-row audio-session-row${session.muted ? ' is-muted' : ''}`}
                    dataAttrs={{
                      'data-fx-row': 'item',
                      'data-dhl-part': 'audio-session',
                      'data-session-id': session.id
                    }}
                    lead={lead}
                    main={
                      <>
                        <QuietRowTitle
                          trailing={
                            isActive ? (
                              <span className="audio-live-bars" aria-hidden="true">
                                <span />
                                <span />
                                <span />
                              </span>
                            ) : undefined
                          }
                        >
                          <span title={fullDevHint ? `${session.name} · ${fullDevHint}` : session.name}>
                            {session.name}
                          </span>
                        </QuietRowTitle>
                        {deviceHint ? (
                          <QuietRowSub>
                            <span title={fullDevHint}>{deviceHint}</span>
                          </QuietRowSub>
                        ) : null}
                      </>
                    }
                    fixedTrail={
                      <span data-quiet-interactive="" className="audio-session-trail">
                        <QuietRowButton
                          iconOnly
                          icon={session.muted ? 'volume-mute' : 'volume'}
                          className={`audio-mute-btn${session.muted ? ' is-muted' : ''}`}
                          disabled={busy}
                          pressed={session.muted}
                          aria-label={`${session.muted ? '取消' : ''}静音${session.name}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void updateSession(session, undefined, !session.muted)
                          }}
                        />
                        <SlimVolumeSlider
                          variant="app"
                          className="audio-session-slider flex-none"
                          value={vol}
                          disabled={exclusive}
                          muted={session.muted}
                          ariaLabel={`${session.name}音量`}
                          ariaValuetext={`${vol}%${session.muted ? '，已静音' : ''}`}
                          onChange={(nextVol) => draftVolumeValue(session.id, nextVol)}
                          onCommit={(nextVol) => void updateSession(session, nextVol)}
                        />
                        <output
                          className={`audio-num w-9 flex-none text-right text-ctrl font-medium tabular-nums ${
                            session.muted ? 'text-ink-3' : 'text-ink-2'
                          }`}
                          aria-hidden="true"
                        >
                          {vol}%
                        </output>
                      </span>
                    }
                    menuSlot={
                      sessionRowMenu(session).length > 0 ? (
                        <QuietMoreMenu
                          variant="row"
                          ariaLabel={`${session.name} 更多操作`}
                          items={sessionRowMenu(session)}
                        />
                      ) : undefined
                    }
                  />
                )
              })}
            </div>
            <OverlayScrollbarRail scrollRef={soundListRef} compact />
          </div>
        )}

        {feedbackText && (
          <div className="mixer-feedback-stack audio-feedback shrink-0 flex items-center justify-between gap-2">
            <p
              className={`min-w-0 flex-1 truncate m-0 ${isFeedbackError ? 'mixer-error is-error' : 'mixer-feedback'}`}
              role={isFeedbackError ? 'alert' : 'status'}
              aria-live="polite"
            >
              {feedbackText}
            </p>
            {showOpenRadiosAction && (
              <QuietRowButton
                className="audio-feedback-action flex-none"
                aria-label="打开系统无线电隐私设置"
                onClick={() => void handleOpenConnectivitySettings('radios')}
              >
                去开启
              </QuietRowButton>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

export default AudioMixer
