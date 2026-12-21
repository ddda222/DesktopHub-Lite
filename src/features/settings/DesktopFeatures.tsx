import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import GsapPresence from '@/components/GsapPresence'
import MotionSwitch from '@/components/MotionSwitch'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import SettingsDisclosure from './SettingsDisclosure'
import type { InstrumentZoneId } from './settingsSections'
import {
  normalizeTelemetryStyle,
  TELEMETRY_STYLES,
  type TelemetryStyle,
} from '@/features/island/telemetryReadout'
import TelemetryStyleGlyph from './TelemetryStyleGlyph'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import {
  ISLAND_SHAPE_LABELS,
  ISLAND_SHAPES,
  normalizeIslandShape,
  type IslandShape,
} from '@/lib/islandShapes'
import {
  defaultIslandAppearance,
  emitHost,
  invokeHost,
  listenHost,
  searchWeatherCities,
  type IslandAppearance,
  type PeripheralBattery,
  type PeripheralBatterySnapshot,
  type WeatherCityCandidate,
} from '@/lib/desktop/desktop'
import { normalizeTrackedAccountIds } from '@/features/settings/orcaAccountSelection'
import {
  buildDesktopAppearanceSignature,
  buildScopedAppearanceReset,
  pickDesktopOwnedAppearancePatch,
  shouldSkipStoreResyncOnOpen,
} from '@/features/settings/appearanceSync'
import {
  pushToast,
  saveIslandAppearancePatch,
  setIslandShape,
  setKeepCapsuleVisible,
  useActiveMotionPreset,
  useHubStore,
} from '@/store'

type IslandAnchor = 'left' | 'center' | 'right'
type TelemetryModeValue = 'off' | 'smart' | 'always'

export interface DesktopFeaturesHandle {
  flushPendingSync: () => void
  rollbackInvalidDraft: (notify?: boolean) => boolean
}

export interface DesktopFeaturesProps {
  activeZone?: InstrumentZoneId
  tuningOpen?: boolean
  onDirtyChange?: (value: boolean) => void
  onActiveZoneChange?: (zone: InstrumentZoneId) => void
  onTuningOpenChange?: (open: boolean) => void
  children?: ReactNode
  motionSlot?: ReactNode
}

const islandShapeOptions: SegmentedOption<IslandShape>[] = ISLAND_SHAPES.map((value) => ({
  value,
  label: ISLAND_SHAPE_LABELS[value],
}))

const anchorOptions: SegmentedOption<IslandAnchor>[] = [
  { value: 'left', label: '左上' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右上' },
]

const telemetryModeOptions: SegmentedOption<TelemetryModeValue>[] = [
  { value: 'off', label: '关闭' },
  { value: 'smart', label: '收起胶囊' },
  { value: 'always', label: '始终显示' },
]

const telemetryStyleOptions: SegmentedOption<TelemetryStyle>[] = [
  { value: 'bar', label: '能量微条' },
  { value: 'ring', label: '双环仪表' },
  { value: 'pulse', label: '律动格栅' },
  { value: 'wave', label: '波形折线' },
  { value: 'dots', label: '点阵格' },
  { value: 'gauge', label: '半圆仪表' },
  { value: 'tick', label: '刻度游标' },
  { value: 'text', label: '跳字精简' },
]

function cloneAppearanceDraftFrom(src: IslandAppearance): IslandAppearance {
  const base = { ...defaultIslandAppearance(), ...src }
  base.orcaTrackedAccountIds = normalizeTrackedAccountIds(base.orcaTrackedAccountIds)
  base.showOrcaAccounts = base.showOrcaAccounts ?? true
  base.showAppNames = base.showAppNames !== false
  base.livingMotion = base.livingMotion !== false
  base.particleEffects = base.particleEffects !== false
  base.startupSplash = base.startupSplash !== false
  base.showWeather = base.showWeather !== false
  base.weatherCity = typeof base.weatherCity === 'string' ? base.weatherCity.trim() : ''
  base.weatherLat =
    typeof base.weatherLat === 'number' && Number.isFinite(base.weatherLat)
      ? base.weatherLat
      : null
  base.weatherLon =
    typeof base.weatherLon === 'number' && Number.isFinite(base.weatherLon)
      ? base.weatherLon
      : null
  return base
}

/**
 * 「外观」单列极简调校器（DesktopFeatures）：
 * - 按「主题与形态 / 停靠与行为 / 状态读数 / 进阶微调」单列左标右控列表盒组织；
 * - 全部外观、停靠、缩放、避让、隐私与硬件读数改动均走 240ms 轻防抖即时落盘；
 * - 单一浅色主题模式，保留全部灵动岛形态与行为调校。
 */
const DesktopFeatures = forwardRef<DesktopFeaturesHandle, DesktopFeaturesProps>(
  function DesktopFeatures(
    { tuningOpen = false, onDirtyChange, onTuningOpenChange, children, motionSlot },
    ref,
  ) {
    const storeUi = useHubStore(
      useShallow((s) => ({
        islandAppearance: s.ui.islandAppearance,
        islandAnchor: s.ui.islandAnchor,
        islandHoverMs: s.ui.islandHoverMs,
        islandLeaveMs: s.ui.islandLeaveMs,
        islandReducedMotion: s.ui.islandReducedMotion,
        settingsOpen: s.ui.settingsOpen,
        islandShape: s.ui.islandShape,
        islandCaptureError: s.ui.islandCaptureError,
      })),
    )
    const activeMotionPreset = useActiveMotionPreset()

    const [appearance, setAppearance] = useState<IslandAppearance>(() =>
      cloneAppearanceDraftFrom(storeUi.islandAppearance),
    )
    const [anchor, setAnchor] = useState<IslandAnchor>(storeUi.islandAnchor as IslandAnchor)
    const [hoverMs, setHoverMs] = useState<number>(storeUi.islandHoverMs)
    const [leaveMs, setLeaveMs] = useState<number>(storeUi.islandLeaveMs)
    const [reducedMotion, setReducedMotion] = useState<boolean>(storeUi.islandReducedMotion)

    const [saving, setSaving] = useState(false)
    const [failed, setFailed] = useState(false)
    const [feedback, setFeedback] = useState('')
    const [peripherals, setPeripherals] = useState<PeripheralBattery[]>([])
    const [peripheralsBusy, setPeripheralsBusy] = useState(false)
    const [weatherManualMode, setWeatherManualMode] = useState<boolean>(
      () => Boolean(storeUi.islandAppearance.weatherCity?.trim()) &&
        storeUi.islandAppearance.weatherLat !== null &&
        storeUi.islandAppearance.weatherLon !== null,
    )
    const [weatherQuery, setWeatherQuery] = useState<string>(
      () => storeUi.islandAppearance.weatherCity ?? '',
    )
    const [weatherCandidates, setWeatherCandidates] = useState<WeatherCityCandidate[]>([])
    const [weatherSearching, setWeatherSearching] = useState(false)

    const currentSignature = useMemo(
      () => buildDesktopAppearanceSignature(appearance, anchor, hoverMs, leaveMs, reducedMotion),
      [appearance, anchor, hoverMs, leaveMs, reducedMotion],
    )

    const [applied, setApplied] = useState<string>(() =>
      buildDesktopAppearanceSignature(
        cloneAppearanceDraftFrom(storeUi.islandAppearance),
        storeUi.islandAnchor,
        storeUi.islandHoverMs,
        storeUi.islandLeaveMs,
        storeUi.islandReducedMotion,
      ),
    )

    const dirty = currentSignature !== applied

    const validTiming = useMemo(
      () =>
        Number.isInteger(hoverMs) &&
        appearance.scale >= 75 &&
        appearance.scale <= 125 &&
        hoverMs >= 100 &&
        hoverMs <= 2000 &&
        Number.isInteger(leaveMs) &&
        leaveMs >= 100 &&
        leaveMs <= 4000,
      [hoverMs, leaveMs, appearance.scale],
    )

    const validTelemetry = useMemo(
      () =>
        ['off', 'smart', 'always'].includes(appearance.telemetryMode) &&
        TELEMETRY_STYLES.includes(normalizeTelemetryStyle(appearance.telemetryStyle)) &&
        (appearance.telemetryMode === 'off' ||
          appearance.telemetryNet ||
          appearance.telemetryCpu ||
          appearance.telemetryGpu ||
          appearance.telemetryMemory),
      [
        appearance.telemetryMode,
        appearance.telemetryStyle,
        appearance.telemetryNet,
        appearance.telemetryCpu,
        appearance.telemetryGpu,
        appearance.telemetryMemory,
      ],
    )

    const validSettings = validTiming && validTelemetry

    const stateRef = useRef({
      appearance,
      anchor,
      hoverMs,
      leaveMs,
      reducedMotion,
      currentSignature,
      applied,
      dirty,
      validSettings,
      saving,
    })
    stateRef.current = {
      appearance,
      anchor,
      hoverMs,
      leaveMs,
      reducedMotion,
      currentSignature,
      applied,
      dirty,
      validSettings,
      saving,
    }

    const suppressAutoSyncRef = useRef(false)
    const autoSyncTimerRef = useRef<number | null>(null)
    const pendingResyncRef = useRef(false)
    const disposedRef = useRef(false)
    const latestShowAppNamesReqRef = useRef(0)

    useEffect(() => {
      onDirtyChange?.(saving || (dirty && validSettings))
    }, [saving, dirty, validSettings, onDirtyChange])

    const save = useCallback(async (force = false): Promise<void> => {
      if (stateRef.current.saving) {
        pendingResyncRef.current = true
        return
      }
      if (!stateRef.current.validSettings) return
      if (disposedRef.current && !force) return

      const snap = stateRef.current
      const submitted = snap.currentSignature
      setSaving(true)
      stateRef.current.saving = true
      setFailed(false)
      setFeedback('')

      try {
        const ownedPatch = pickDesktopOwnedAppearancePatch(snap.appearance)
        await saveIslandAppearancePatch(ownedPatch, {
          anchor: snap.anchor,
          hoverMs: snap.hoverMs,
          leaveMs: snap.leaveMs,
          reducedMotion: snap.reducedMotion,
        })
        setApplied(submitted)
        setFailed(false)
      } catch (error) {
        setFailed(true)
        setFeedback(`应用失败：${String(error)}`)
      } finally {
        setSaving(false)
        stateRef.current.saving = false
        if (pendingResyncRef.current) {
          pendingResyncRef.current = false
          if (
            stateRef.current.currentSignature !== stateRef.current.applied &&
            stateRef.current.validSettings
          ) {
            void save(force)
          }
        }
      }
    }, [])

    const syncFromStore = useCallback(() => {
      const ui = useHubStore.getState().ui
      const nextAppearance = cloneAppearanceDraftFrom(ui.islandAppearance)
      const nextSig = buildDesktopAppearanceSignature(
        nextAppearance,
        ui.islandAnchor,
        ui.islandHoverMs,
        ui.islandLeaveMs,
        ui.islandReducedMotion,
      )
      suppressAutoSyncRef.current = true
      setAppearance(nextAppearance)
      setAnchor(ui.islandAnchor as IslandAnchor)
      setHoverMs(ui.islandHoverMs)
      setLeaveMs(ui.islandLeaveMs)
      setReducedMotion(ui.islandReducedMotion)
      const hasManualCity =
        Boolean(nextAppearance.weatherCity.trim()) &&
        nextAppearance.weatherLat !== null &&
        nextAppearance.weatherLon !== null
      setWeatherManualMode(hasManualCity)
      setWeatherQuery(nextAppearance.weatherCity)
      setApplied(nextSig)
      queueMicrotask(() => {
        suppressAutoSyncRef.current = false
      })
    }, [])

    const flushPendingSync = useCallback(() => {
      const hadTimer = autoSyncTimerRef.current !== null
      if (autoSyncTimerRef.current !== null) {
        window.clearTimeout(autoSyncTimerRef.current)
        autoSyncTimerRef.current = null
      }
      if (!stateRef.current.validSettings) return
      if (hadTimer || stateRef.current.dirty) {
        void save(true)
      }
    }, [save])

    const rollbackInvalidDraft = useCallback(
      (notify = false): boolean => {
        if (stateRef.current.validSettings) return false
        if (autoSyncTimerRef.current !== null) {
          window.clearTimeout(autoSyncTimerRef.current)
          autoSyncTimerRef.current = null
        }
        syncFromStore()
        if (notify) {
          pushToast('外观参数存在无效输入，已恢复为上次生效值', 'info')
        }
        return true
      },
      [syncFromStore],
    )

    useImperativeHandle(
      ref,
      () => ({
        flushPendingSync,
        rollbackInvalidDraft,
      }),
      [flushPendingSync, rollbackInvalidDraft],
    )

    useEffect(() => {
      if (suppressAutoSyncRef.current || disposedRef.current) return
      if (!validSettings) {
        if (autoSyncTimerRef.current !== null) {
          window.clearTimeout(autoSyncTimerRef.current)
          autoSyncTimerRef.current = null
        }
        return
      }
      if (currentSignature === applied) return
      if (autoSyncTimerRef.current !== null) window.clearTimeout(autoSyncTimerRef.current)
      autoSyncTimerRef.current = window.setTimeout(() => {
        autoSyncTimerRef.current = null
        if (!disposedRef.current) void save()
      }, 240)
    }, [currentSignature, applied, validSettings, save])

    const storeAppearanceKey = useMemo(
      () =>
        JSON.stringify([
          storeUi.islandAppearance,
          storeUi.islandAnchor,
          storeUi.islandHoverMs,
          storeUi.islandLeaveMs,
          storeUi.islandReducedMotion,
        ]),
      [
        storeUi.islandAppearance,
        storeUi.islandAnchor,
        storeUi.islandHoverMs,
        storeUi.islandLeaveMs,
        storeUi.islandReducedMotion,
      ],
    )

    useEffect(() => {
      if (!stateRef.current.saving && autoSyncTimerRef.current === null && !stateRef.current.dirty) {
        syncFromStore()
      } else {
        const ui = useHubStore.getState().ui
        setAppearance((prev) => ({
          ...prev,
          motion: ui.islandAppearance.motion,
          keepCapsuleVisible: Boolean(ui.islandAppearance.keepCapsuleVisible),
          autoCheckUpdates: Boolean(ui.islandAppearance.autoCheckUpdates),
          showOrcaAccounts: ui.islandAppearance.showOrcaAccounts ?? true,
          orcaTrackedAccountIds: normalizeTrackedAccountIds(
            ui.islandAppearance.orcaTrackedAccountIds,
          ),
        }))
      }
    }, [storeAppearanceKey, syncFromStore])

    const loadLiveStatus = useCallback(() => {
      void invokeHost<PeripheralBatterySnapshot>('peripheral_batteries')
        .then((snap) => setPeripherals(snap.devices))
        .catch(() => {})
    }, [])

    useEffect(() => {
      disposedRef.current = false
      loadLiveStatus()
      const onPageHide = () => flushPendingSync()
      const onVisibility = () => {
        if (document.visibilityState === 'hidden') flushPendingSync()
      }
      window.addEventListener('pagehide', onPageHide)
      window.addEventListener('beforeunload', onPageHide)
      document.addEventListener('visibilitychange', onVisibility)

      let stopPeripherals: (() => void) | null = null
      void listenHost<PeripheralBatterySnapshot>('island-peripherals', (snap) => {
        if (!disposedRef.current) setPeripherals(snap.devices)
      })
        .then((off) => {
          if (disposedRef.current) off()
          else stopPeripherals = off
        })
        .catch(() => {})

      return () => {
        flushPendingSync()
        disposedRef.current = true
        window.removeEventListener('pagehide', onPageHide)
        window.removeEventListener('beforeunload', onPageHide)
        document.removeEventListener('visibilitychange', onVisibility)
        if (autoSyncTimerRef.current !== null) {
          window.clearTimeout(autoSyncTimerRef.current)
          autoSyncTimerRef.current = null
        }
        stopPeripherals?.()
        stopPeripherals = null
      }
    }, [flushPendingSync, loadLiveStatus])

    useEffect(() => {
      if (!storeUi.settingsOpen) {
        if (!stateRef.current.validSettings) rollbackInvalidDraft(false)
        else flushPendingSync()
        return
      }
      if (
        !shouldSkipStoreResyncOnOpen({
          hasPendingTimer: autoSyncTimerRef.current !== null,
          saving: stateRef.current.saving,
          dirty: stateRef.current.dirty,
          validSettings: stateRef.current.validSettings,
        })
      ) {
        syncFromStore()
      }
      loadLiveStatus()
    }, [storeUi.settingsOpen, rollbackInvalidDraft, flushPendingSync, syncFromStore, loadLiveStatus])

    async function onToggleKeepCapsuleVisible(): Promise<void> {
      const next = !appearance.keepCapsuleVisible
      setAppearance((prev) => ({ ...prev, keepCapsuleVisible: next }))
      const ok = await setKeepCapsuleVisible(next)
      if (!ok) {
        const current = Boolean(useHubStore.getState().ui.islandAppearance.keepCapsuleVisible)
        setAppearance((prev) => ({ ...prev, keepCapsuleVisible: current }))
      }
    }

    function onWeatherModeChange(mode: 'auto' | 'manual'): void {
      if (mode === 'auto') {
        setWeatherManualMode(false)
        setWeatherQuery('')
        setWeatherCandidates([])
        setAppearance((prev) => ({
          ...prev,
          weatherCity: '',
          weatherLat: null,
          weatherLon: null,
        }))
        return
      }
      setWeatherManualMode(true)
      setWeatherQuery(appearance.weatherCity)
    }

    async function handleSearchWeatherCities(): Promise<void> {
      const trimmed = weatherQuery.trim()
      if (!trimmed || weatherSearching) return
      setWeatherSearching(true)
      try {
        const list = await searchWeatherCities(trimmed)
        if (!disposedRef.current) setWeatherCandidates(list)
      } catch (error) {
        pushToast(String(error), 'error')
      } finally {
        if (!disposedRef.current) setWeatherSearching(false)
      }
    }

    function handleSelectWeatherCity(candidate: WeatherCityCandidate): void {
      setWeatherManualMode(true)
      setWeatherQuery(candidate.name)
      setWeatherCandidates([])
      setAppearance((prev) => ({
        ...prev,
        weatherCity: candidate.name,
        weatherLat: candidate.latitude,
        weatherLon: candidate.longitude,
      }))
    }

    async function onToggleShowAppNames(next: boolean): Promise<void> {
      const normalized = Boolean(next)
      const prevVal = appearance.showAppNames !== false
      if (prevVal === normalized) return
      const reqId = ++latestShowAppNamesReqRef.current
      const wasDirty = stateRef.current.dirty
      suppressAutoSyncRef.current = true
      const updatedAppearance = { ...appearance, showAppNames: normalized }
      setAppearance(updatedAppearance)
      if (!wasDirty) {
        setApplied(
          buildDesktopAppearanceSignature(
            updatedAppearance,
            anchor,
            hoverMs,
            leaveMs,
            reducedMotion,
          ),
        )
      }
      queueMicrotask(() => {
        suppressAutoSyncRef.current = false
      })
      setFailed(false)
      setFeedback('')
      try {
        await saveIslandAppearancePatch({ showAppNames: normalized })
      } catch (error) {
        if (reqId === latestShowAppNamesReqRef.current) {
          suppressAutoSyncRef.current = true
          const rolledBack = {
            ...stateRef.current.appearance,
            showAppNames: useHubStore.getState().ui.islandAppearance.showAppNames !== false,
          }
          setAppearance(rolledBack)
          if (!wasDirty) {
            setApplied(
              buildDesktopAppearanceSignature(
                rolledBack,
                stateRef.current.anchor,
                stateRef.current.hoverMs,
                stateRef.current.leaveMs,
                stateRef.current.reducedMotion,
              ),
            )
          }
          queueMicrotask(() => {
            suppressAutoSyncRef.current = false
          })
          setFailed(true)
          setFeedback(`应用失败：${String(error)}`)
        }
      }
    }

    const currentIslandShape = normalizeIslandShape(storeUi.islandShape)

    function onIslandShapeChange(val: IslandShape): void {
      void setIslandShape(normalizeIslandShape(val))
    }

    function onAnchorChange(val: IslandAnchor): void {
      setAnchor(val === 'left' || val === 'right' ? val : 'center')
    }

    async function refreshPeripherals(): Promise<void> {
      if (peripheralsBusy) return
      setPeripheralsBusy(true)
      try {
        const snap = await invokeHost<PeripheralBatterySnapshot>('refresh_peripheral_batteries')
        setPeripherals(snap.devices)
      } catch (error) {
        pushToast(String(error), 'error')
      } finally {
        setPeripheralsBusy(false)
      }
    }

    function restore(): void {
      const defaults = defaultIslandAppearance()
      setAppearance((prev) => buildScopedAppearanceReset(prev, defaults))
      setAnchor('center')
      setHoverMs(320)
      setLeaveMs(450)
      setReducedMotion(false)
    }

    const tuningSummary = useMemo(() => {
      const parts = [`${hoverMs}/${leaveMs}ms`]
      if (!appearance.showAppNames) parts.push('隐藏应用名')
      if (reducedMotion) parts.push('减少动画')
      else if (!appearance.webgl) parts.push('光轨关')
      return parts.join(' · ')
    }, [hoverMs, leaveMs, appearance.showAppNames, appearance.webgl, reducedMotion])

    const presenceTransition = storeUi.islandReducedMotion
      ? INSTANT_TRANSITION
      : activeMotionPreset.popTransition

    return (
      <section className="features appearance-clean flex flex-col gap-4" aria-label="外观设置">
        {/* 分组 1：主题与形态 */}
        <div className="sec-group flex flex-col" role="region" aria-label="主题与形态">
          <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">主题与形态</div>
          <div className="list-box lg-glass-card rounded-card overflow-hidden" data-setting-anchor="theme-selector">
            {children}
            <div data-setting-anchor="shape-selector" className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">外壳形态</span>
              <SegmentedControl
                value={currentIslandShape}
                options={islandShapeOptions}
                name="island-shape"
                label="外壳形态"
                onChange={onIslandShapeChange}
              />
            </div>
            {motionSlot}
          </div>
        </div>

        {/* 分组 2：停靠与行为 */}
        <div className="sec-group flex flex-col" role="region" aria-label="停靠与行为">
          <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">停靠与行为</div>
          <div className="list-box lg-glass-card rounded-card overflow-hidden">
            <div data-setting-anchor="anchor-rail" className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">停靠位置</span>
              <SegmentedControl
                value={anchor}
                options={anchorOptions}
                name="island-anchor"
                label="停靠位置"
                onChange={onAnchorChange}
              />
            </div>

            <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <label className="set-label text-base font-medium text-ink whitespace-nowrap" htmlFor="island-scale-range">
                显示缩放
              </label>
              <div className="slider-wrap inline-flex items-center gap-2">
                <input
                  id="island-scale-range"
                  value={appearance.scale}
                  onChange={(e) =>
                    setAppearance((prev) => ({ ...prev, scale: Number(e.target.value) }))
                  }
                  className="scale-range"
                  style={
                    { '--range-progress': `${(appearance.scale - 75) * 2}%` } as CSSProperties
                  }
                  type="range"
                  min={75}
                  max={125}
                  step={5}
                  aria-label="显示缩放"
                  aria-valuetext={`${appearance.scale}%`}
                />
                <span className="mono-val font-mono text-sm tabular-nums text-ink-2 min-w-[36px] text-right">{appearance.scale}%</span>
              </div>
            </div>

            <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">收起态常驻胶囊</span>
              <MotionSwitch
                checked={appearance.keepCapsuleVisible}
                label="收起态常驻胶囊"
                onToggle={() => void onToggleKeepCapsuleVisible()}
              />
            </div>

            <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">灵动生命感</span>
              <input
                checked={appearance.livingMotion}
                onChange={(e) =>
                  setAppearance((prev) => ({ ...prev, livingMotion: e.target.checked }))
                }
                className="sr-only"
                type="checkbox"
              />
              <MotionSwitch checked={appearance.livingMotion} asDecorative />
            </label>

            <div className="row-block">
              <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">微粒动效</span>
                  <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">钛银纳米微晶：展开退甲、切页扫掠、拖放捕获舱、原位刷写、边缘锁位与智能体轨道流</span>
                </span>
                <input
                  checked={appearance.particleEffects}
                  onChange={(e) =>
                    setAppearance((prev) => ({ ...prev, particleEffects: e.target.checked }))
                  }
                  className="sr-only"
                  type="checkbox"
                />
                <MotionSwitch checked={appearance.particleEffects} asDecorative />
              </label>
              <div className="flex flex-wrap items-center gap-1.5 border-t border-line px-3 py-2">
                <span className="mr-1 text-xs text-ink-3">岛上预览：</span>
                {([
                  ['copy', 'receipt-copy', '原位刷写'],
                  ['shell', null, '展开退甲'],
                  ['tab', null, '切页扫掠'],
                  ['drop', 'drop-zone', '纳米捕获舱'],
                  ['notify', 'pulse-wechat', '边缘锁位'],
                  ['code', 'pulse-mail', '验证码锁框'],
                  ['volume', 'receipt-volume', '音量微晶'],
                  ['route', 'receipt-route', '分流掠光'],
                  ['agent', null, '智能体轨道'],
                ] as const).map(([kind, stateAction, label]) => (
                  <button
                    key={kind}
                    type="button"
                    className="inline-flex h-6 items-center rounded-chip border border-line bg-[var(--glass-chip-bg)] px-2 text-xs font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-ink cursor-pointer"
                    onClick={() => {
                      if (stateAction) {
                        void emitHost('island-preview-state', { action: stateAction }).catch(() => {})
                      } else {
                        void emitHost('island-particle-preview', { kind }).catch(() => {})
                      }
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">启动粒子汇聚</span>
                <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">启动时微粒缓升并于顶部如纳米甲片般汇聚成灵动岛</span>
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  className="inline-flex h-7 items-center rounded-chip border border-line bg-[var(--glass-chip-bg)] px-2.5 text-xs font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
                  onClick={() => {
                    void invokeHost('preview_startup_splash').catch((err) => {
                      pushToast(err instanceof Error ? err.message : '预览启动动画失败', 'error')
                    })
                  }}
                >
                  预览一次
                </button>
                <MotionSwitch
                  checked={appearance.startupSplash}
                  label="启动粒子汇聚"
                  onToggle={() =>
                    setAppearance((prev) => ({ ...prev, startupSplash: !prev.startupSplash }))
                  }
                />
              </div>
            </div>

            <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">全屏时收为细线</span>
                <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">关闭时自动横向避让鼠标</span>
              </span>
              <input
                checked={appearance.avoidFullscreen}
                onChange={(e) =>
                  setAppearance((prev) => ({ ...prev, avoidFullscreen: e.target.checked }))
                }
                className="sr-only"
                type="checkbox"
              />
              <MotionSwitch checked={appearance.avoidFullscreen} asDecorative />
            </label>

            <div data-setting-anchor="privacy-capture" className="row-block">
              <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">会议 / 录屏隐身</span>
                <input
                  checked={appearance.hideFromCapture}
                  onChange={(e) =>
                    setAppearance((prev) => ({ ...prev, hideFromCapture: e.target.checked }))
                  }
                  className="sr-only"
                  type="checkbox"
                  disabled={saving}
                />
                <MotionSwitch checked={appearance.hideFromCapture} disabled={saving} asDecorative />
              </label>
              {(appearance.hideFromCapture || storeUi.islandAppearance.hideFromCapture) && (
                <div className="privacy-thin-bar flex items-center gap-2 pt-1 px-3 pb-2 border-t border-line bg-[color-mix(in_srgb,var(--success)_7%,transparent)] text-xs text-ink-2" role="status">
                  <span className="privacy-thin-dot w-1.5 h-1.5 rounded-full bg-success shrink-0" aria-hidden="true" />
                  <span>会议隐身已开启，全窗口生效，可从托盘恢复</span>
                </div>
              )}
            </div>
          </div>

          {storeUi.islandCaptureError && (
            <p className="inline-feedback error my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-danger break-words" role="alert">
              {storeUi.islandCaptureError}。灵动岛已暂时隐藏，请关闭隐身选项或稍后重试。
            </p>
          )}
        </div>

        {/* 分组 3：状态读数 */}
        <div className="sec-group flex flex-col" role="region" aria-label="状态读数">
          <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">状态读数</div>
          <div className="list-box lg-glass-card rounded-card overflow-hidden">
            <div data-setting-anchor="weather-panel" className="row-block">
              <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">今日天气</span>
                <input
                  checked={appearance.showWeather}
                  onChange={(e) =>
                    setAppearance((prev) => ({ ...prev, showWeather: e.target.checked }))
                  }
                  className="sr-only"
                  type="checkbox"
                />
                <MotionSwitch checked={appearance.showWeather} asDecorative />
              </label>
              {appearance.showWeather && (
                <div className="sub-drawer py-2 px-3 border-t border-line bg-[color-mix(in_srgb,var(--glass-chip-bg)_55%,transparent)] flex flex-col gap-2">
                  <div className="sub-drawer-row flex items-center justify-between gap-3">
                    <span className="sub-drawer-label text-sm text-ink-2 whitespace-nowrap">定位方式</span>
                    <SegmentedControl
                      value={weatherManualMode ? 'manual' : 'auto'}
                      options={[
                        { value: 'auto', label: '自动' },
                        { value: 'manual', label: '手动' },
                      ]}
                      name="weather-location-mode"
                      label="定位方式"
                      onChange={onWeatherModeChange}
                    />
                  </div>
                  {weatherManualMode && (
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center gap-2">
                        <input
                          value={weatherQuery}
                          onChange={(e) => setWeatherQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void handleSearchWeatherCities()
                            }
                          }}
                          placeholder="城市名"
                          aria-label="天气城市"
                          className="control control-sm flex-1 min-w-0 min-h-[28px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-sm placeholder:text-ink-3"
                        />
                        <button
                          type="button"
                          className="btn btn-sm min-h-[28px] py-1 px-2.5 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-chip bg-surface-2 cursor-pointer disabled:opacity-50"
                          disabled={weatherSearching || !weatherQuery.trim()}
                          onClick={() => void handleSearchWeatherCities()}
                        >
                          {weatherSearching ? '搜索中…' : '搜索'}
                        </button>
                      </div>
                      {appearance.weatherCity && weatherCandidates.length === 0 && (
                        <span className="text-xs text-ink-2">{appearance.weatherCity}</span>
                      )}
                      {weatherCandidates.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {weatherCandidates.map((item, idx) => (
                            <button
                              key={`${item.name}-${item.latitude}-${item.longitude}-${idx}`}
                              type="button"
                              className="inline-flex h-6 items-center rounded-chip border border-line bg-[var(--glass-chip-bg)] px-2 text-xs text-ink-2 hover:border-line-strong hover:text-ink cursor-pointer"
                              onClick={() => handleSelectWeatherCity(item)}
                            >
                              {[item.name, item.admin1 || item.country].filter(Boolean).join(' · ')}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div data-setting-anchor="telemetry-panel" className="row-block">
              <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">硬件微读数</span>
                <SegmentedControl
                  value={appearance.telemetryMode as TelemetryModeValue}
                  options={telemetryModeOptions}
                  name="telemetry-mode"
                  label="硬件微读数"
                  onChange={(val) => setAppearance((prev) => ({ ...prev, telemetryMode: val }))}
                />
              </div>

              <GsapPresence
                presentKey={appearance.telemetryMode !== 'off' ? 'telemetry-config' : null}
                initial={storeUi.islandReducedMotion ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={storeUi.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={presenceTransition}
              >
                {appearance.telemetryMode !== 'off' && (
                  <div className="sub-drawer py-2 px-3 border-t border-line bg-[color-mix(in_srgb,var(--glass-chip-bg)_55%,transparent)] flex flex-col gap-2">
                    <div className="sub-drawer-row flex items-center justify-between gap-3 flex-wrap">
                      <span className="sub-drawer-label text-sm text-ink-2 whitespace-nowrap">显示指标</span>
                      <div className="seg seg-wrap" role="group" aria-label="微读数指标">
                        <label className={`seg-item${appearance.telemetryNet ? ' is-on' : ''}`}>
                          <input
                            checked={appearance.telemetryNet}
                            onChange={(e) =>
                              setAppearance((prev) => ({ ...prev, telemetryNet: e.target.checked }))
                            }
                            className="sr-only"
                            type="checkbox"
                          />
                          网速
                        </label>
                        <label className={`seg-item${appearance.telemetryCpu ? ' is-on' : ''}`}>
                          <input
                            checked={appearance.telemetryCpu}
                            onChange={(e) =>
                              setAppearance((prev) => ({ ...prev, telemetryCpu: e.target.checked }))
                            }
                            className="sr-only"
                            type="checkbox"
                          />
                          处理器
                        </label>
                        <label className={`seg-item${appearance.telemetryGpu ? ' is-on' : ''}`}>
                          <input
                            checked={appearance.telemetryGpu}
                            onChange={(e) =>
                              setAppearance((prev) => ({ ...prev, telemetryGpu: e.target.checked }))
                            }
                            className="sr-only"
                            type="checkbox"
                          />
                          显卡
                        </label>
                        <label className={`seg-item${appearance.telemetryMemory ? ' is-on' : ''}`}>
                          <input
                            checked={appearance.telemetryMemory}
                            onChange={(e) =>
                              setAppearance((prev) => ({
                                ...prev,
                                telemetryMemory: e.target.checked,
                              }))
                            }
                            className="sr-only"
                            type="checkbox"
                          />
                          内存
                        </label>
                      </div>
                    </div>
                    {(appearance.telemetryCpu ||
                      appearance.telemetryGpu ||
                      appearance.telemetryMemory) && (
                      <div className="sub-drawer-row flex flex-col gap-2">
                        <span className="sub-drawer-label text-sm text-ink-2 whitespace-nowrap">仪表样式</span>
                        <SegmentedControl
                          value={normalizeTelemetryStyle(appearance.telemetryStyle)}
                          options={telemetryStyleOptions}
                          name="telemetry-style"
                          label="仪表样式"
                          className="!grid w-full grid-cols-4 gap-1 !rounded-tile !p-1"
                          onChange={(val) =>
                            setAppearance((prev) => ({
                              ...prev,
                              telemetryStyle: normalizeTelemetryStyle(val),
                            }))
                          }
                          renderPreview={(option) => (
                            <TelemetryStyleGlyph style={option.value as TelemetryStyle} />
                          )}
                        />
                      </div>
                    )}
                  </div>
                )}
              </GsapPresence>

              {!validTelemetry && (
                <div className="sub-drawer-alert flex items-center justify-between gap-2 flex-wrap py-2 px-3 border-t border-line text-sm text-danger" role="alert">
                  <span>开启硬件微读数时，请至少选择一项指标。</span>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    onClick={() => rollbackInvalidDraft(false)}
                  >
                    恢复已生效值
                  </button>
                </div>
              )}
            </div>

            <div data-setting-anchor="peripheral-battery" className="row-block">
              <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">无线键鼠电量</span>
                <input
                  checked={appearance.telemetryPeripherals}
                  onChange={(e) =>
                    setAppearance((prev) => ({ ...prev, telemetryPeripherals: e.target.checked }))
                  }
                  className="sr-only"
                  type="checkbox"
                />
                <MotionSwitch checked={appearance.telemetryPeripherals} asDecorative />
              </label>
              {appearance.telemetryPeripherals && (
                <div className="peripheral-settings-row flex items-center justify-between gap-2 py-2 px-3 border-t border-line bg-[color-mix(in_srgb,var(--glass-chip-bg)_55%,transparent)] flex-wrap">
                  <div className="peripheral-settings-list flex flex-wrap gap-1 flex-1 min-w-[160px]">
                    {peripherals.length === 0 ? (
                      <span className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0">未检测到无线键鼠</span>
                    ) : (
                      peripherals.map((dev) => (
                        <span key={dev.id} className="peripheral-pill inline-flex items-center gap-1 py-1 px-2 rounded-full border border-line bg-surface-2 text-xs text-ink-2 tabular-nums">
                          {dev.kind === 'keyboard' ? '键盘' : '鼠标'} · {dev.name}{' '}
                          <strong>
                            {dev.percent}%{dev.charging ? '⚡' : ''}
                          </strong>
                        </span>
                      ))
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    disabled={peripheralsBusy}
                    onClick={() => void refreshPeripherals()}
                  >
                    {peripheralsBusy ? '读取中…' : '立即检测'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 低频折叠区：进阶微调 */}
        <div data-setting-anchor="appearance-tuning">
          <SettingsDisclosure
            title="进阶微调"
            summary={tuningSummary}
            open={tuningOpen}
            onOpenChange={(open) => onTuningOpenChange?.(open)}
          >
            <div className="tuning-rows mt-[-10px] mx-[-14px] divide-y divide-line">
              <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <label className="set-label text-base font-medium text-ink whitespace-nowrap" htmlFor="island-hover-ms">
                  展开延时（毫秒）
                </label>
                <input
                  id="island-hover-ms"
                  value={Number.isFinite(hoverMs) ? hoverMs : ''}
                  onChange={(e) => {
                    const next = e.target.valueAsNumber
                    setHoverMs(Number.isFinite(next) ? next : 0)
                  }}
                  className="control control-sm num-input w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[28px] !text-sm !w-[88px] text-right font-mono tabular-nums"
                  type="number"
                  min={100}
                  max={2000}
                />
              </div>
              <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <label className="set-label text-base font-medium text-ink whitespace-nowrap" htmlFor="island-leave-ms">
                  收起延时（毫秒）
                </label>
                <input
                  id="island-leave-ms"
                  value={Number.isFinite(leaveMs) ? leaveMs : ''}
                  onChange={(e) => {
                    const next = e.target.valueAsNumber
                    setLeaveMs(Number.isFinite(next) ? next : 0)
                  }}
                  className="control control-sm num-input w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[28px] !text-sm !w-[88px] text-right font-mono tabular-nums"
                  type="number"
                  min={100}
                  max={4000}
                />
              </div>
              {!validTiming && (
                <div className="sub-drawer-alert flex items-center justify-between gap-2 flex-wrap py-2 px-3 border-t border-line text-sm text-danger" role="alert">
                  <span>展开延时需为 100–2000 毫秒，收起延时需为 100–4000 毫秒，缩放需为 75%–125%。</span>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    onClick={() => rollbackInvalidDraft(false)}
                  >
                    恢复已生效值
                  </button>
                </div>
              )}
              <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">应用网格显示名称</span>
                <input
                  checked={appearance.showAppNames}
                  className="sr-only"
                  type="checkbox"
                  aria-label="应用网格显示名称"
                  onChange={(e) => void onToggleShowAppNames(e.target.checked)}
                />
                <MotionSwitch checked={appearance.showAppNames} asDecorative />
              </label>
              <label className="set-row switch-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">减少动画</span>
                <input
                  checked={reducedMotion}
                  onChange={(e) => setReducedMotion(e.target.checked)}
                  className="sr-only"
                  type="checkbox"
                />
                <MotionSwitch checked={reducedMotion} asDecorative />
              </label>
            </div>

            <div className="tuning-footer flex items-center justify-end gap-2 mt-2 pt-2 border-t border-line">
              {failed && feedback && <span className="error-inline mr-auto text-sm text-danger">{feedback}</span>}
              <button type="button" className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip" disabled={saving} onClick={restore}>
                恢复默认
              </button>
            </div>
          </SettingsDisclosure>
        </div>
      </section>
    )
  },
)

export default DesktopFeatures
