import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react'
import MotionSwitch from '@/components/MotionSwitch'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import UiButton from '@/components/UiButton'
import { invokeHost } from '@/lib/desktop/desktop'
import {
  compressZoneImageFile,
  hydrateThemeAssets,
  listThemeAssets,
  saveThemeAssetFromDataUrl,
  type ThemeAssetRecord,
} from '@/lib/themeAssets'
import { exportThemePack, importThemePack } from '@/lib/themePack'
import {
  DEFAULT_THEME_CUSTOM_V3,
  DEFAULT_THEME_CUSTOM_VARS,
  DEFAULT_TINT_SEMANTIC_HEX,
  THEME_ACCENT_PRESETS,
  THEME_BASE_TEMPLATES,
  THEME_BG_PRESETS,
  THEME_BORDER_PRESETS,
  THEME_CUSTOM_BG_IMAGE_STORAGE_KEY,
  THEME_CUSTOM_PRESETS_STORAGE_KEY,
  THEME_CUSTOM_V3_STORAGE_KEY,
  THEME_CUSTOM_VARS_STORAGE_KEY,
  THEME_GRADIENT_PRESETS,
  THEME_ZONE_LABELS,
  buildAiThemeExportFileName,
  buildGradientCss,
  collectReferencedAssetIds,
  copyThemeTextToClipboard,
  countOverriddenZones,
  deleteThemeCustomPreset,
  estimateDataUrlBytes,
  exportAiThemeJson,
  flushPendingThemeCustomVars,
  hasThemeVariants,
  isBuiltinThemePresetId,
  loadThemeCustomPresets,
  loadThemeCustomV3,
  loadThemeCustomVars,
  resetAllZonesToInherit,
  resetThemeCustomVars,
  saveCurrentAsThemePreset,
  saveThemeCustomState,
  selectThemeCustomPreset,
  setActiveThemeCustomPresetId,
  subscribeThemeCustomState,
  syncImageZonesWithGlobalParam,
  syncZonesForGlobalImageClear,
  syncZonesForGlobalImageReplace,
  syncZonesForGlobalModeSwitch,
  updateThemeCustomPreset,
  upsertImportedThemePresetAsync,
  type ThemeBgMode,
  type ThemeCollapsedAlign,
  type ThemeCustomPresetStore,
  type ThemeCustomV3,
  type ThemeCustomVars,
  type ThemeRowAccentBarMode,
  type ThemeRowSurfaceMode,
  type ThemeVariantMode,
  type ThemeZoneId,
} from '@/lib/themeCustomVars'
import { setTheme, useHubStore } from '@/store'
import SettingsDisclosure from './SettingsDisclosure'
import { ThemeButtonsSection } from './theme-custom/ThemeButtonsSection'
import {
  AutoColorRow,
  ColorHexControl,
  ColorOpacityRow,
  ColorRow,
  GradientEditor,
  RangeRow,
  RegistryRangeRow,
  ZONE_FIT_OPTIONS,
  formatBytes,
} from './theme-custom/ThemeCustomControls'
import {
  ThemeControlsSection,
  ThemeElevationFields,
  ThemeIconsChartsSection,
} from './theme-custom/ThemeElevationControlsSection'
import { ThemeEdgeLightSection } from './theme-custom/ThemeEdgeLightSection'
import { ThemeCustomCssSection } from './theme-custom/ThemeCustomCssSection'
import { ThemeTexturesSection } from './theme-custom/ThemeTexturesSection'
import { ThemeTypographySection } from './theme-custom/ThemeTypographySection'
import { ThemeZonesSection } from './theme-custom/ThemeZonesSection'

const BG_MODE_OPTIONS: SegmentedOption<ThemeBgMode>[] = [
  { value: 'solid', label: '纯色' },
  { value: 'gradient', label: '渐变' },
  { value: 'image', label: '图片' },
]

const VARIANT_MODE_OPTIONS: SegmentedOption<ThemeVariantMode>[] = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'auto', label: '自动' },
]

const ROW_SURFACE_OPTIONS: SegmentedOption<ThemeRowSurfaceMode>[] = [
  { value: 'flat', label: '扁平' },
  { value: 'concave', label: '凹槽' },
  { value: 'convex', label: '浮雕' },
]

const ROW_ACCENT_BAR_OPTIONS: SegmentedOption<ThemeRowAccentBarMode>[] = [
  { value: 'off', label: '关' },
  { value: 'active', label: '活跃' },
  { value: 'solid', label: '单色' },
  { value: 'semantic', label: '语义' },
]

const COLLAPSED_ALIGN_OPTIONS: SegmentedOption<ThemeCollapsedAlign>[] = [
  { value: 'auto', label: '默认' },
  { value: 'space-evenly', label: '均匀' },
  { value: 'space-between', label: '两端' },
  { value: 'center', label: '居中' },
]

const SUCCESS_PRESETS = [
  { label: '翠绿', color: '#34d399' },
  { label: '青绿', color: '#2dd4bf' },
  { label: '草绿', color: '#4ade80' },
  { label: '森绿', color: '#22c55e' },
] as const

const WARNING_PRESETS = [
  { label: '琥珀', color: '#fbbf24' },
  { label: '暖橙', color: '#fb923c' },
  { label: '明黄', color: '#facc15' },
  { label: '焦糖', color: '#f59e0b' },
] as const

const DANGER_PRESETS = [
  { label: '珊瑚红', color: '#f87171' },
  { label: '玫红', color: '#fb7185' },
  { label: '朱红', color: '#ef4444' },
  { label: '绯红', color: '#f43f5e' },
] as const

const BG_MODE_LABEL: Record<ThemeBgMode, string> = {
  solid: '纯色',
  gradient: '渐变',
  image: '图片',
}

/**
 * 设置页「自定义预设与参数」面板（Schema v3）：
 * 8 大简洁折叠分组收纳背景与图片、分区覆盖、表面与阴影、按钮样式、文字与阴影、控件与滚动条、图标与图表、动效与圆角；
 * 零科普废话、无独立 Toast、保留独立高对比「恢复默认」按钮。
 */
export function ThemeCustomPanel() {
  const currentTheme = useHubStore((s) => s.settings.theme)
  const [vars, setVars] = useState<ThemeCustomVars>(() => ({
    ...loadThemeCustomVars(),
    enabled: true,
  }))
  const [v3, setV3] = useState<ThemeCustomV3>(() => loadThemeCustomV3())
  const [assets, setAssets] = useState<ThemeAssetRecord[]>([])
  const [presetStore, setPresetStore] = useState<ThemeCustomPresetStore>(() =>
    loadThemeCustomPresets()
  )
  const [presetNameDraft, setPresetNameDraft] = useState('')
  const [statusMsg, setStatusMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [packBusy, setPackBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const jsonInputRef = useRef<HTMLInputElement | null>(null)
  const varsRef = useRef(vars)
  varsRef.current = vars
  const v3Ref = useRef(v3)
  v3Ref.current = v3
  const assetsRef = useRef(assets)
  assetsRef.current = assets
  const checkedMissingAssetsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    void listThemeAssets().then((list) => {
      checkedMissingAssetsRef.current.clear()
      setAssets(list)
    })
    const onStorage = (e: StorageEvent) => {
      if (
        e.key === THEME_CUSTOM_VARS_STORAGE_KEY ||
        e.key === THEME_CUSTOM_BG_IMAGE_STORAGE_KEY
      ) {
        setVars({ ...loadThemeCustomVars(), enabled: true })
      }
      if (e.key === THEME_CUSTOM_V3_STORAGE_KEY) {
        setV3(loadThemeCustomV3())
      }
      if (e.key === THEME_CUSTOM_PRESETS_STORAGE_KEY) {
        setPresetStore(loadThemeCustomPresets())
      }
    }
    const offState = subscribeThemeCustomState((nextVars, nextV3) => {
      if (!nextVars.enabled) return
      if (nextVars !== varsRef.current) {
        varsRef.current = nextVars
        setVars(nextVars)
      }
      if (nextV3 !== v3Ref.current) {
        v3Ref.current = nextV3
        setV3(nextV3)
      }
      const refIds = collectReferencedAssetIds(nextV3)
      const knownIds = new Set(assetsRef.current.map((a) => a.id))
      const uncheckedMissing = refIds.filter(
        (id) => !knownIds.has(id) && !checkedMissingAssetsRef.current.has(id)
      )
      if (uncheckedMissing.length > 0) {
        for (const id of uncheckedMissing) checkedMissingAssetsRef.current.add(id)
        void listThemeAssets().then((list) => setAssets(list))
      }
    })
    window.addEventListener('storage', onStorage)
    return () => {
      offState()
      window.removeEventListener('storage', onStorage)
      flushPendingThemeCustomVars()
    }
  }, [])

  const flashStatus = (tone: 'info' | 'error', text: string) => {
    setStatusMsg({ tone, text })
  }

  useEffect(() => {
    if (!statusMsg) return
    const timer = window.setTimeout(() => setStatusMsg(null), 5000)
    return () => window.clearTimeout(timer)
  }, [statusMsg])

  const commit = (
    nextCandidate: ThemeCustomVars,
    nextV3Candidate: ThemeCustomV3 = v3,
    immediate = false,
    forceInlineAssets = false
  ) => {
    const res = saveThemeCustomState(
      { ...nextCandidate, enabled: true },
      nextV3Candidate,
      {
        immediate,
        forceInlineAssets,
        onStorageWarning: (warning) => flashStatus('error', warning),
      }
    )
    varsRef.current = res.vars
    v3Ref.current = res.v3
    setVars(res.vars)
    setV3(res.v3)
    if (res.storageWarning) {
      flashStatus('error', res.storageWarning)
    }
  }

  const update = (patch: Partial<ThemeCustomVars>) => {
    commit({ ...vars, ...patch, enabled: true }, v3, false)
  }

  const updateV3 = (nextV3: ThemeCustomV3, immediate = false) => {
    commit(vars, nextV3, immediate)
  }

  const handleReset = () => {
    resetThemeCustomVars()
    const nextStore = setActiveThemeCustomPresetId(null)
    setPresetStore(nextStore)
    const fallbackVars = { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }
    const fallbackV3 = DEFAULT_THEME_CUSTOM_V3
    saveThemeCustomState(fallbackVars, fallbackV3, { immediate: true })
    setVars(fallbackVars)
    setV3(fallbackV3)
    flashStatus('info', '已恢复默认')
  }

  const applyBaseTemplate = (key: 'graphite') => {
    const tpl = THEME_BASE_TEMPLATES[key]
    setPresetStore(setActiveThemeCustomPresetId(null))
    const nextV3: ThemeCustomV3 = { ...v3, baseTemplate: key }
    commit({ ...vars, ...tpl.patch, enabled: true }, nextV3, true)
    flashStatus('info', `已载入：${tpl.label}`)
  }

  const handleSelectPreset = (presetId: string) => {
    const res = selectThemeCustomPreset(presetId)
    setPresetStore(res.store)
    if (res.vars && res.preset) {
      varsRef.current = res.vars
      setVars(res.vars)
      if (res.v3) {
        v3Ref.current = res.v3
        setV3(res.v3)
        const refIds = collectReferencedAssetIds(res.v3)
        if (refIds.length > 0) {
          void hydrateThemeAssets(refIds).then(() => refreshAssets())
        }
      }
      flashStatus('info', `已切换：${res.preset.name}`)
    }
  }

  const handleUpdateActivePreset = () => {
    if (!activePreset) return
    const res = updateThemeCustomPreset(activePreset.id, varsRef.current, v3Ref.current)
    setPresetStore(res.store)
    if (res.vars && res.preset) {
      varsRef.current = res.vars
      setVars(res.vars)
      if (res.v3) {
        v3Ref.current = res.v3
        setV3(res.v3)
      }
      if (res.storageWarning) flashStatus('error', res.storageWarning)
      else flashStatus('info', `已更新预设：${res.preset.name}`)
    }
  }

  const handleResetAllZonesToInherit = () => {
    const curV3 = v3Ref.current
    const count = countOverriddenZones(curV3.zones)
    if (count === 0) return
    commit(varsRef.current, { ...curV3, zones: resetAllZonesToInherit(curV3.zones) }, true)
    flashStatus('info', `已将 ${count} 个分区恢复为跟随全局`)
  }

  const handleDeletePreset = (presetId: string, presetName: string) => {
    const nextStore = deleteThemeCustomPreset(presetId)
    setPresetStore(nextStore)
    flashStatus('info', `已删除：${presetName}`)
  }

  const handleSavePreset = () => {
    const trimmed = presetNameDraft.trim()
    if (!trimmed) {
      flashStatus('error', '请输入预设名称')
      return
    }
    const res = saveCurrentAsThemePreset(trimmed, vars, v3)
    const nextStore = setActiveThemeCustomPresetId(res.preset.id)
    setPresetStore(nextStore)
    setPresetNameDraft('')
    if (res.storageWarning) flashStatus('error', res.storageWarning)
    else flashStatus('info', `已保存：${res.preset.name}`)
  }

  const refreshAssets = async () => {
    checkedMissingAssetsRef.current.clear()
    const list = await listThemeAssets()
    setAssets(list)
  }

  const handleGlobalImageFile = async (file: File) => {
    setUploadingImage(true)
    try {
      const compressed = await compressZoneImageFile(file, 'global')
      const saved = await saveThemeAssetFromDataUrl(compressed.dataUrl, {
        width: compressed.width,
        height: compressed.height,
      })
      await refreshAssets()
      const curVars = varsRef.current
      const curV3 = v3Ref.current
      const { zones: nextZones, syncedZoneIds } = syncZonesForGlobalImageReplace(curV3.zones)
      commit(
        {
          ...curVars,
          enabled: true,
          bgMode: 'image',
          bgImageDataUrl: saved.record.dataUrl,
        },
        { ...curV3, backdropAssetId: saved.record.id, zones: nextZones },
        true,
        true
      )
      if (saved.storageWarning) {
        flashStatus('error', saved.storageWarning)
      } else if (syncedZoneIds.length > 0) {
        const zoneNames = syncedZoneIds.map((id) => THEME_ZONE_LABELS[id]).join(' / ')
        flashStatus(
          'info',
          `已应用 ${compressed.width}×${compressed.height} · ${formatBytes(saved.record.bytes)}（已同步 ${zoneNames}）`
        )
      } else {
        flashStatus(
          'info',
          `已应用 ${compressed.width}×${compressed.height} · ${formatBytes(saved.record.bytes)}`
        )
      }
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '图片导入失败')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleZoneImageFile = async (file: File, zone: ThemeZoneId) => {
    setUploadingImage(true)
    try {
      const compressed = await compressZoneImageFile(file, zone)
      const saved = await saveThemeAssetFromDataUrl(compressed.dataUrl, {
        width: compressed.width,
        height: compressed.height,
      })
      await refreshAssets()
      const curVars = varsRef.current
      const curV3 = v3Ref.current
      commit(
        curVars,
        {
          ...curV3,
          zones: {
            ...curV3.zones,
            [zone]: {
              ...curV3.zones[zone],
              source: 'image',
              assetId: saved.record.id,
            },
          },
        },
        true,
        true
      )
      if (saved.storageWarning) {
        flashStatus('error', saved.storageWarning)
      } else {
        flashStatus('info', `已应用分区图片 · ${formatBytes(saved.record.bytes)}`)
      }
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '分区图片导入失败')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleImageInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void handleGlobalImageFile(file)
  }

  const handleImageDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void handleGlobalImageFile(file)
  }

  const activePreset =
    presetStore.presets.find((p) => p.id === presetStore.activePresetId) ?? null

  const handleExportJson = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const defaultFileName = buildAiThemeExportFileName(activePreset?.name)
      const content = exportAiThemeJson(vars, {
        baseTheme: currentTheme,
        presetName: activePreset?.name,
        v3,
      })
      const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
      if (isTauri) {
        const savedPath = await invokeHost<string | null>('export_theme_custom_json', {
          content,
          defaultFileName,
        })
        if (savedPath) flashStatus('info', `已导出 AI 主题模板：${savedPath}`)
        else flashStatus('info', '已取消导出')
      } else {
        const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = defaultFileName
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        flashStatus('info', `已导出 AI 主题模板：${defaultFileName}`)
      }
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const handleCopyAiJson = async () => {
    const content = exportAiThemeJson(vars, {
      baseTheme: currentTheme,
      presetName: activePreset?.name,
      v3,
    })
    const ok = await copyThemeTextToClipboard(content)
    flashStatus(ok ? 'info' : 'error', ok ? '已复制 AI 主题模板 JSON' : '复制失败，请使用导出功能')
  }

  const handleImportJsonChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.name.toLowerCase().endsWith('.dhtheme')) {
      flashStatus('info', '请选择「导入 .dhtheme」以载入带图主题包')
      return
    }
    try {
      const text = await file.text()
      const res = await upsertImportedThemePresetAsync(text, file.name)
      if (currentTheme !== 'custom') {
        setTheme('custom')
      }
      await refreshAssets()
      setPresetStore(res.store)
      setVars(res.vars)
      setV3(res.v3)
      if (res.storageWarning) flashStatus('error', res.storageWarning)
      else flashStatus('info', `已加载主题：${res.preset.name}`)
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '导入失败')
    }
  }

  const handleTextureImageFile = async (file: File, layerIndex: number) => {
    setUploadingImage(true)
    try {
      const compressed = await compressZoneImageFile(file, 'expanded')
      const saved = await saveThemeAssetFromDataUrl(compressed.dataUrl, {
        width: compressed.width,
        height: compressed.height,
      })
      await refreshAssets()
      const curVars = varsRef.current
      const curV3 = v3Ref.current
      const nextTextures = curV3.textures.map((item, idx) =>
        idx === layerIndex
          ? {
              ...item,
              kind: 'image' as const,
              assetId: saved.record.id,
              intensity: item.intensity === 0 ? 18 : item.intensity,
            }
          : item
      )
      commit(curVars, { ...curV3, textures: nextTextures }, true, true)
      if (saved.storageWarning) {
        flashStatus('error', saved.storageWarning)
      } else {
        flashStatus('info', `已应用纹理图片 · ${formatBytes(saved.record.bytes)}`)
      }
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '纹理图片导入失败')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleExportPack = async () => {
    if (packBusy) return
    setPackBusy(true)
    try {
      const res = await exportThemePack(vars, v3, {
        baseTheme: currentTheme,
        presetName: activePreset?.name,
      })
      if (res.cancelled) {
        flashStatus('info', '已取消导出主题包')
      } else {
        flashStatus(
          'info',
          `已导出主题包（${res.assetCount} 张图 · ${formatBytes(res.fileSize)}）`
        )
      }
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '导出主题包失败')
    } finally {
      setPackBusy(false)
    }
  }

  const handleImportPack = async () => {
    if (packBusy) return
    setPackBusy(true)
    try {
      const res = await importThemePack()
      if (res.cancelled) {
        flashStatus('info', '已取消导入主题包')
        return
      }
      await refreshAssets()
      if (currentTheme !== 'custom') {
        setTheme('custom')
      }
      setPresetStore(res.store)
      setVars(res.vars)
      setV3(res.v3)
      if (res.storageWarning) flashStatus('error', res.storageWarning)
      else flashStatus('info', `已加载主题包：${res.preset.name}（${res.assetCount} 张图）`)
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '导入主题包失败')
    } finally {
      setPackBusy(false)
    }
  }

  const opacityMin = v3.glass.allowSeeThrough ? 10 : v3.glass.opacityFloor
  const overrideCount = countOverriddenZones(v3.zones)
  const globalBackdropAsset = v3.backdropAssetId
    ? assets.find((a) => a.id === v3.backdropAssetId) ?? null
    : null
  const resolvedGlobalImageUrl =
    (v3.backdropAssetId ? globalBackdropAsset?.dataUrl : '') ||
    vars.bgImageDataUrl ||
    globalBackdropAsset?.dataUrl ||
    ''
  const imageBytes = globalBackdropAsset?.bytes ?? estimateDataUrlBytes(resolvedGlobalImageUrl)

  return (
    <div
      data-dhl-safe-guard-chain="true"
      className="sec-group flex flex-col gap-2"
      role="region"
      aria-label="自定义预设与参数"
    >
      <div className="sec-title flex items-center justify-between gap-2 flex-wrap text-sm font-semibold text-ink-3 ml-1 tracking-[0.01em]">
        <span>自定义预设与参数</span>
        <div className="flex items-center gap-1.5 flex-wrap justify-end">
          <UiButton
            variant="primary"
            size="sm"
            loading={exporting}
            disabled={exporting || packBusy}
            onClick={() => void handleExportJson()}
          >
            {exporting ? '导出中…' : '导出 AI 主题模板 (.json)'}
          </UiButton>
          <UiButton
            variant="secondary"
            size="sm"
            disabled={exporting || packBusy}
            onClick={() => void handleCopyAiJson()}
          >
            复制 JSON
          </UiButton>
          <UiButton
            variant="secondary"
            size="sm"
            disabled={packBusy}
            onClick={() => jsonInputRef.current?.click()}
          >
            导入主题
          </UiButton>
          <UiButton
            variant="secondary"
            size="sm"
            loading={packBusy}
            disabled={packBusy || exporting}
            onClick={() => void handleExportPack()}
          >
            导出主题包 (.dhtheme)
          </UiButton>
          <UiButton
            variant="secondary"
            size="sm"
            disabled={packBusy || exporting}
            onClick={() => void handleImportPack()}
          >
            导入 .dhtheme
          </UiButton>
          <button
            type="button"
            data-theme-reset-safe="1"
            className="inline-flex items-center justify-center h-6 text-xs font-semibold px-2.5 rounded-control border cursor-pointer transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] !bg-[#18181b] !text-[#f8fafc] !border-[rgba(248,250,252,0.72)] shadow-[0_0_0_1px_rgba(9,9,11,0.75),0_1px_4px_rgba(0,0,0,0.35)] hover:!bg-[#27272a] hover:!text-white hover:!border-[rgba(255,255,255,0.9)]"
            onClick={handleReset}
          >
            恢复默认
          </button>
        </div>
      </div>

      <input
        ref={jsonInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleImportJsonChange}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/avif"
        className="hidden"
        onChange={handleImageInputChange}
      />

      {/* 预设库与基准模板 */}
      <div data-dhl-part="settings-card" className="list-box lg-glass-card rounded-card overflow-hidden">
        <div className="set-row relative min-h-[44px] py-2 px-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="set-label text-sm font-medium text-ink whitespace-nowrap">预设</span>
            {hasThemeVariants(v3) && (
              <SegmentedControl
                value={v3.variantMode === 'light' || v3.variantMode === 'dark' ? v3.variantMode : 'auto'}
                options={VARIANT_MODE_OPTIONS}
                name="theme-variant-mode"
                label="日夜变体"
                size="sm"
                onChange={(variantMode) => updateV3({ ...v3, variantMode }, true)}
              />
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5 w-full">
            {presetStore.presets.length === 0 ? (
              <span className="text-xs text-ink-3">暂无预设</span>
            ) : (
              presetStore.presets.map((preset) => {
                const isActive = preset.id === presetStore.activePresetId
                const isBuiltin = preset.source === 'builtin' || isBuiltinThemePresetId(preset.id)
                const swatches =
                  preset.swatches && preset.swatches.length === 4
                    ? preset.swatches
                    : [
                        preset.vars.bgColor,
                        preset.vars.wellColor,
                        preset.vars.cardColor,
                        preset.vars.accentColor,
                      ]
                const tag =
                  preset.badgeLabel ??
                  (preset.v3 && hasThemeVariants(preset.v3)
                    ? '双色'
                    : preset.v3?.listRow.surfaceMode === 'concave'
                      ? '凹槽'
                      : isBuiltin
                        ? '内置'
                        : '')
                return (
                  <div
                    key={preset.id}
                    className={`flex items-center gap-1.5 min-h-[34px] pl-2 pr-1.5 py-1 rounded-control border transition-colors ${
                      isActive
                        ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink'
                        : 'border-line bg-[var(--well-bg)] text-ink-2 hover:bg-[var(--hover)]'
                    }`}
                  >
                    <button
                      type="button"
                      className="flex flex-1 min-w-0 items-center gap-2 bg-transparent border-0 p-0 text-left text-inherit cursor-pointer"
                      aria-pressed={isActive}
                      onClick={() => handleSelectPreset(preset.id)}
                    >
                      <span className="inline-flex shrink-0 -space-x-1" aria-hidden="true">
                        {swatches.map((hex, i) => (
                          <span
                            key={i}
                            className="h-3 w-3 rounded-full border border-black/20"
                            style={{ background: hex }}
                          />
                        ))}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">{preset.name}</span>
                      {tag ? (
                        <span className="shrink-0 rounded-full border border-line bg-[var(--glass-chip-bg)] px-1.5 py-0.5 text-[10px] leading-none text-ink-3">
                          {tag}
                        </span>
                      ) : null}
                    </button>
                    {!isBuiltin && (
                      <button
                        type="button"
                        aria-label={`删除预设：${preset.name}`}
                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink cursor-pointer"
                        onClick={() => handleDeletePreset(preset.id, preset.name)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>

        <div className="set-row relative min-h-[42px] py-2 px-3 border-t border-line flex items-center justify-between gap-2">
          <input
            type="text"
            value={presetNameDraft}
            maxLength={24}
            placeholder="预设名称"
            aria-label="预设名称"
            onChange={(e) => setPresetNameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSavePreset()
            }}
            className="control control-sm rounded-control flex-1 min-w-0"
          />
          {activePreset && activePreset.source !== 'builtin' && !isBuiltinThemePresetId(activePreset.id) && (
            <UiButton
              variant="secondary"
              size="md"
              title={`将当前修改覆盖保存到「${activePreset.name}」`}
              onClick={handleUpdateActivePreset}
            >
              更新预设
            </UiButton>
          )}
          <UiButton variant="secondary" size="md" onClick={handleSavePreset}>
            保存预设
          </UiButton>
        </div>

        {statusMsg && (
          <div
            title={statusMsg.text}
            aria-live="polite"
            className={`px-3 py-1.5 text-xs border-t border-line break-all ${
              statusMsg.tone === 'error'
                ? 'text-[var(--danger-text)] bg-[var(--danger-weak)]'
                : 'text-ink-2 bg-[var(--accent-weak)]'
            }`}
            role="status"
          >
            {statusMsg.text}
          </div>
        )}

        <div className="set-row relative min-h-[40px] py-2 px-3 border-t border-line flex items-center justify-between gap-2">
          <span className="set-label text-sm font-medium text-ink whitespace-nowrap">基准模板</span>
          <div className="flex items-center gap-1.5">
            <UiButton variant="secondary" size="sm" onClick={() => applyBaseTemplate('graphite')}>
              石墨基准
            </UiButton>
          </div>
        </div>
      </div>

      {/* 8 大简洁折叠分组（默认仅展开首组，高级 CSS 工具收进底部默认折叠区） */}
      <div className="flex flex-col gap-2">
        {/* 1. 背景与图片 */}
        <SettingsDisclosure
          title="背景与图片"
          summary={`${BG_MODE_LABEL[vars.bgMode]} · ${v3.glass.allowSeeThrough ? '可透底' : `≥${v3.glass.opacityFloor}%`}`}
          defaultOpen
        >
          <div className="flex flex-col divide-y divide-line">
            <div className="set-row relative min-h-[42px] py-2 flex items-center justify-between gap-3">
              <span className="set-label text-sm font-medium text-ink whitespace-nowrap">背景模式</span>
              <SegmentedControl
                value={vars.bgMode}
                options={BG_MODE_OPTIONS}
                name="theme-bg-mode"
                label="背景模式"
                onChange={(mode) => {
                  if (mode !== 'image') {
                    const { zones: nextZones, syncedZoneIds } = syncZonesForGlobalModeSwitch(
                      v3.zones,
                      mode
                    )
                    if (syncedZoneIds.length > 0) {
                      commit({ ...vars, bgMode: mode }, { ...v3, zones: nextZones }, true)
                      flashStatus('info', `已切换背景模式（已同步 ${syncedZoneIds.length} 个分区）`)
                      return
                    }
                  }
                  commit({ ...vars, bgMode: mode }, v3, true)
                }}
              />
            </div>

            {overrideCount > 0 && (
              <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
                <span className="text-xs text-ink-2">已有 {overrideCount} 个分区独立覆盖</span>
                <UiButton variant="secondary" size="sm" onClick={handleResetAllZonesToInherit}>
                  全部跟随全局
                </UiButton>
              </div>
            )}

            <ColorOpacityRow
              label="壳体底色"
              colorKey="bgColor"
              opacityKey="bgOpacity"
              colorValue={vars.bgColor}
              opacityValue={vars.bgOpacity}
              minOverride={opacityMin}
              presets={THEME_BG_PRESETS}
              onColorChange={(bgColor) => update({ bgColor })}
              onOpacityChange={(bgOpacity) => update({ bgOpacity })}
            />

            <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-3">
              <span className="set-label text-sm font-medium text-ink whitespace-nowrap">允许透底</span>
              <MotionSwitch
                checked={v3.glass.allowSeeThrough}
                label="允许透底"
                onToggle={() =>
                  updateV3(
                    {
                      ...v3,
                      glass: { ...v3.glass, allowSeeThrough: !v3.glass.allowSeeThrough },
                    },
                    true
                  )
                }
              />
            </div>
            {!v3.glass.allowSeeThrough && (
              <RangeRow
                id="glass-opacity-floor"
                label="不透明度下限"
                value={v3.glass.opacityFloor}
                min={90}
                max={100}
                unit="%"
                onChange={(opacityFloor) =>
                  updateV3({ ...v3, glass: { ...v3.glass, opacityFloor } })
                }
              />
            )}
            <RangeRow
              id="glass-inner-blur"
              label="页内弹层模糊"
              value={v3.glass.innerBlur === 'auto' ? Math.min(24, vars.blur) : v3.glass.innerBlur}
              min={0}
              max={24}
              unit="px"
              onChange={(innerBlur) => updateV3({ ...v3, glass: { ...v3.glass, innerBlur } })}
            />

            {vars.bgMode === 'gradient' && (
              <>
                <div className="py-2.5 flex flex-col gap-2">
                  <div
                    className="h-8 w-full rounded-control border border-line"
                    style={{
                      background: buildGradientCss(vars, Math.max(0.45, vars.gradientOpacity / 100)),
                    }}
                    aria-label="渐变预览"
                  />
                  <div className="grid grid-cols-3 gap-1.5">
                    {THEME_GRADIENT_PRESETS.map((preset) => {
                      const active =
                        vars.gradientStart === preset.start &&
                        vars.gradientEnd === preset.end &&
                        (!preset.mid || (vars.gradientUseMid && vars.gradientMid === preset.mid))
                      const previewBg = buildGradientCss(
                        {
                          gradientStart: preset.start,
                          gradientUseMid: Boolean(preset.mid),
                          gradientMid: preset.mid ?? preset.start,
                          gradientEnd: preset.end,
                          gradientAngle: preset.angle,
                        },
                        0.96
                      )
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            commit(
                              {
                                ...vars,
                                bgMode: 'gradient',
                                gradientStart: preset.start,
                                gradientUseMid: Boolean(preset.mid),
                                gradientMid: preset.mid ?? vars.gradientMid,
                                gradientEnd: preset.end,
                                gradientAngle: preset.angle,
                                gradientOpacity: preset.opacity,
                              },
                              {
                                ...v3,
                                globalGradient: { ...v3.globalGradient, enabled: false },
                              },
                              true
                            )
                          }
                          className={`flex items-center gap-2 px-2 py-1.5 rounded-chip border text-left cursor-pointer transition-colors duration-150 active:scale-[0.97] ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink'
                              : 'border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] text-ink-2'
                          }`}
                        >
                          <span
                            className="w-3.5 h-3.5 rounded-full shrink-0 border border-white/25"
                            style={{ background: previewBg }}
                          />
                          <span className="text-xs font-medium truncate">{preset.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between">
                  <span className="set-label text-sm font-medium text-ink">高级渐变</span>
                  <MotionSwitch
                    checked={v3.globalGradient.enabled}
                    label="高级渐变"
                    onToggle={() =>
                      updateV3({
                        ...v3,
                        globalGradient: {
                          ...v3.globalGradient,
                          enabled: !v3.globalGradient.enabled,
                        },
                      })
                    }
                  />
                </div>
                {v3.globalGradient.enabled ? (
                  <GradientEditor
                    idPrefix="global"
                    spec={v3.globalGradient}
                    onChange={(globalGradient) =>
                      updateV3({ ...v3, globalGradient: { ...globalGradient, enabled: true } })
                    }
                  />
                ) : (
                  <>
                    <ColorRow
                      label="起始色"
                      value={vars.gradientStart}
                      onChange={(gradientStart) => update({ gradientStart })}
                    />
                    <div className="set-row relative min-h-[40px] py-1.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span className="set-label text-sm font-medium text-ink whitespace-nowrap">中间色</span>
                        <MotionSwitch
                          checked={vars.gradientUseMid}
                          label="中间色"
                          onToggle={() => update({ gradientUseMid: !vars.gradientUseMid })}
                        />
                      </div>
                      {vars.gradientUseMid && (
                        <ColorHexControl
                          value={vars.gradientMid}
                          label="中间色"
                          onChange={(gradientMid) => update({ gradientMid })}
                        />
                      )}
                    </div>
                    <ColorRow
                      label="结束色"
                      value={vars.gradientEnd}
                      onChange={(gradientEnd) => update({ gradientEnd })}
                    />
                    <RegistryRangeRow
                      paramKey="gradientAngle"
                      value={vars.gradientAngle}
                      onChange={(gradientAngle) => update({ gradientAngle })}
                    />
                  </>
                )}
                <RegistryRangeRow
                  paramKey="gradientOpacity"
                  value={vars.gradientOpacity}
                  minOverride={opacityMin}
                  onChange={(gradientOpacity) => update({ gradientOpacity })}
                />
              </>
            )}

            {vars.bgMode === 'image' && (
              <>
                <div className="py-2.5 flex flex-col gap-2">
                  <div
                    onDragOver={(e) => {
                      e.preventDefault()
                      setDragOver(true)
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={handleImageDrop}
                    onClick={() => imageInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        imageInputRef.current?.click()
                      }
                    }}
                    className={`relative h-[96px] w-full rounded-control border border-dashed overflow-hidden cursor-pointer flex items-center justify-center transition-colors ${
                      dragOver
                        ? 'border-[var(--accent)] bg-[var(--accent-weak)]'
                        : 'border-line-strong bg-[var(--well-bg)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {resolvedGlobalImageUrl ? (
                      <>
                        <div
                          className="absolute inset-0 pointer-events-none"
                          style={{
                            backgroundImage: `linear-gradient(rgba(0,0,0,${(vars.bgImageDim / 100).toFixed(3)}), rgba(0,0,0,${(vars.bgImageDim / 100).toFixed(3)})), url("${resolvedGlobalImageUrl}")`,
                            backgroundSize:
                              v3.globalImage.fit === 'tile'
                                ? 'auto'
                                : v3.globalImage.fit === 'stretch'
                                  ? '100% 100%'
                                  : v3.globalImage.fit,
                            backgroundPosition: `${v3.globalImage.posX}% ${v3.globalImage.posY}%`,
                            backgroundRepeat: v3.globalImage.fit === 'tile' ? 'repeat' : 'no-repeat',
                            opacity: vars.bgImageOpacity / 100,
                            filter: vars.bgImageBlur > 0 ? `blur(${vars.bgImageBlur}px)` : 'none',
                          }}
                        />
                        <div className="relative z-10 px-2.5 py-1 rounded-full bg-black/55 border border-white/15 text-xs text-white/90">
                          {uploadingImage ? '压缩中…' : `更换图片 · ${formatBytes(imageBytes)}`}
                        </div>
                      </>
                    ) : (
                      <span className="text-sm font-medium text-ink">
                        {uploadingImage ? '压缩中…' : '选择或拖入图片'}
                      </span>
                    )}
                  </div>
                  {resolvedGlobalImageUrl && (
                    <div className="flex items-center justify-end gap-1.5">
                      <UiButton variant="secondary" size="sm" onClick={() => imageInputRef.current?.click()}>
                        更换
                      </UiButton>
                      <UiButton
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          const { zones: nextZones, syncedZoneIds } = syncZonesForGlobalImageClear(
                            v3.zones
                          )
                          commit(
                            { ...vars, bgImageDataUrl: '', bgMode: 'solid' },
                            { ...v3, backdropAssetId: '', zones: nextZones },
                            true
                          )
                          if (syncedZoneIds.length > 0) {
                            flashStatus('info', `已清除背景图（已同步 ${syncedZoneIds.length} 个分区）`)
                          }
                        }}
                      >
                        清除
                      </UiButton>
                    </div>
                  )}
                </div>
                <div className="set-row relative min-h-[40px] py-1.5 flex items-center justify-between gap-3">
                  <span className="set-label text-sm font-medium text-ink whitespace-nowrap">填充模式</span>
                  <SegmentedControl
                    value={v3.globalImage.fit}
                    options={ZONE_FIT_OPTIONS}
                    name="theme-bg-image-fit"
                    label="填充模式"
                    onChange={(fit) =>
                      commit(
                        { ...vars, bgImageFit: fit === 'contain' ? 'contain' : 'cover' },
                        {
                          ...v3,
                          globalImage: { ...v3.globalImage, fit },
                          zones: syncImageZonesWithGlobalParam(v3.zones, { fit }),
                        }
                      )
                    }
                  />
                </div>
                <RangeRow
                  id="global-img-posx"
                  label="水平位置"
                  value={v3.globalImage.posX}
                  min={0}
                  max={100}
                  unit="%"
                  onChange={(posX) =>
                    updateV3({
                      ...v3,
                      globalImage: { ...v3.globalImage, posX },
                      zones: syncImageZonesWithGlobalParam(v3.zones, { posX }),
                    })
                  }
                />
                <RangeRow
                  id="global-img-posy"
                  label="垂直位置"
                  value={v3.globalImage.posY}
                  min={0}
                  max={100}
                  unit="%"
                  onChange={(posY) =>
                    updateV3({
                      ...v3,
                      globalImage: { ...v3.globalImage, posY },
                      zones: syncImageZonesWithGlobalParam(v3.zones, { posY }),
                    })
                  }
                />
                <RangeRow
                  id="global-img-scale"
                  label="图片缩放"
                  value={v3.globalImage.scale}
                  min={100}
                  max={200}
                  unit="%"
                  onChange={(scale) =>
                    updateV3({
                      ...v3,
                      globalImage: { ...v3.globalImage, scale },
                      zones: syncImageZonesWithGlobalParam(v3.zones, { scale }),
                    })
                  }
                />
                <RegistryRangeRow
                  paramKey="bgImageOpacity"
                  value={vars.bgImageOpacity}
                  onChange={(bgImageOpacity) =>
                    commit(
                      { ...vars, bgImageOpacity },
                      {
                        ...v3,
                        zones: syncImageZonesWithGlobalParam(v3.zones, { imageOpacity: 'auto' }),
                      }
                    )
                  }
                />
                <RegistryRangeRow
                  paramKey="bgImageDim"
                  value={vars.bgImageDim}
                  onChange={(bgImageDim) =>
                    commit(
                      { ...vars, bgImageDim },
                      {
                        ...v3,
                        zones: syncImageZonesWithGlobalParam(v3.zones, { dim: 'auto' }),
                      }
                    )
                  }
                />
                <RegistryRangeRow
                  paramKey="bgImageBlur"
                  value={vars.bgImageBlur}
                  onChange={(bgImageBlur) =>
                    commit(
                      { ...vars, bgImageBlur },
                      {
                        ...v3,
                        zones: syncImageZonesWithGlobalParam(v3.zones, { imageBlur: 'auto' }),
                      }
                    )
                  }
                />
                <AutoColorRow
                  label="单色调色罩"
                  value={v3.globalImage.tintColor}
                  fallbackHex={vars.accentColor}
                  onChange={(tintColor) =>
                    updateV3({
                      ...v3,
                      globalImage: { ...v3.globalImage, tintColor },
                      zones: syncImageZonesWithGlobalParam(v3.zones, { tintColor }),
                    })
                  }
                />
                <RangeRow
                  id="global-img-tint-op"
                  label="调色罩强度"
                  value={v3.globalImage.tintOpacity}
                  min={0}
                  max={60}
                  unit="%"
                  onChange={(tintOpacity) =>
                    updateV3({
                      ...v3,
                      globalImage: { ...v3.globalImage, tintOpacity },
                      zones: syncImageZonesWithGlobalParam(v3.zones, { tintOpacity }),
                    })
                  }
                />
              </>
            )}
          </div>
        </SettingsDisclosure>

        {/* 2. 分区覆盖 */}
        <ThemeZonesSection
          vars={vars}
          v3={v3}
          assets={assets}
          uploading={uploadingImage}
          onUpdateV3={updateV3}
          onUploadZoneImage={handleZoneImageFile}
        />

        {/* 2b. 质感叠层 */}
        <ThemeTexturesSection
          vars={vars}
          v3={v3}
          assets={assets}
          uploading={uploadingImage}
          onUpdateV3={updateV3}
          onUploadTextureImage={handleTextureImageFile}
        />

        {/* 2c. 边缘流光 */}
        <ThemeEdgeLightSection v3={v3} onUpdateV3={updateV3} />

        {/* 3. 表面与阴影 */}
        <SettingsDisclosure
          title="表面与阴影"
          summary={`描边 ${v3.elevation.shellBorderWidth}px · 阴影 ${vars.shadowStrength}%`}
        >
          <div className="flex flex-col divide-y divide-line">
            <RegistryRangeRow paramKey="blur" label="弹层默认模糊" value={vars.blur} onChange={(blur) => update({ blur })} />
            <RegistryRangeRow paramKey="saturate" label="弹层饱和度" value={vars.saturate} onChange={(saturate) => update({ saturate })} />
            <ColorRow label="页面底色" value={vars.pageBgColor} onChange={(pageBgColor) => update({ pageBgColor })} />
            <ColorOpacityRow label="卡片底色" colorKey="cardColor" opacityKey="cardOpacity" colorValue={vars.cardColor} opacityValue={vars.cardOpacity} onColorChange={(cardColor) => update({ cardColor })} onOpacityChange={(cardOpacity) => update({ cardOpacity })} />
            <ColorOpacityRow label="内凹槽底色" colorKey="wellColor" opacityKey="wellOpacity" colorValue={vars.wellColor} opacityValue={vars.wellOpacity} onColorChange={(wellColor) => update({ wellColor })} onOpacityChange={(wellOpacity) => update({ wellOpacity })} />
            <ColorOpacityRow label="芯片底色" colorKey="chipColor" opacityKey="chipOpacity" colorValue={vars.chipColor} opacityValue={vars.chipOpacity} onColorChange={(chipColor) => update({ chipColor })} onOpacityChange={(chipOpacity) => update({ chipOpacity })} />
            <ColorOpacityRow label="悬停底色" colorKey="hoverColor" opacityKey="hoverOpacity" colorValue={vars.hoverColor} opacityValue={vars.hoverOpacity} onColorChange={(hoverColor) => update({ hoverColor })} onOpacityChange={(hoverOpacity) => update({ hoverOpacity })} />
            <ColorOpacityRow label="选中态底色" colorKey="selectedColor" opacityKey="selectedOpacity" colorValue={vars.selectedColor} opacityValue={vars.selectedOpacity} onColorChange={(selectedColor) => update({ selectedColor })} onOpacityChange={(selectedOpacity) => update({ selectedOpacity })} />
            <ColorOpacityRow label="弹层菜单底色" colorKey="popBgColor" opacityKey="popBgOpacity" colorValue={vars.popBgColor} opacityValue={vars.popBgOpacity} onColorChange={(popBgColor) => update({ popBgColor })} onOpacityChange={(popBgOpacity) => update({ popBgOpacity })} />
            <ColorRow label="边框色" value={vars.borderColor} presets={THEME_BORDER_PRESETS} onChange={(borderColor) => update({ borderColor })} />
            <RegistryRangeRow paramKey="borderOpacity" value={vars.borderOpacity} onChange={(borderOpacity) => update({ borderOpacity })} />
            <RegistryRangeRow paramKey="lineOpacity" value={vars.lineOpacity} onChange={(lineOpacity) => update({ lineOpacity })} />
            <RegistryRangeRow paramKey="lineStrongOpacity" value={vars.lineStrongOpacity} onChange={(lineStrongOpacity) => update({ lineStrongOpacity })} />
            <ColorRow label="顶部内高光色" value={vars.highlightColor} onChange={(highlightColor) => update({ highlightColor })} />
            <RegistryRangeRow paramKey="highlightOpacity" value={vars.highlightOpacity} onChange={(highlightOpacity) => update({ highlightOpacity })} />
            <RegistryRangeRow paramKey="shadowStrength" value={vars.shadowStrength} onChange={(shadowStrength) => update({ shadowStrength })} />
            <ThemeElevationFields vars={vars} v3={v3} onUpdateV3={updateV3} />
          </div>
        </SettingsDisclosure>

        {/* 4. 按钮样式与阴影 */}
        <ThemeButtonsSection vars={vars} v3={v3} onUpdateV3={updateV3} />

        {/* 5. 文字与阴影 */}
        <ThemeTypographySection vars={vars} v3={v3} onUpdateVars={update} onUpdateV3={updateV3} />

        {/* 6. 控件与滚动条 */}
        <ThemeControlsSection vars={vars} v3={v3} onUpdateV3={updateV3} />

        {/* 7. 图标与图表（含语义微色） */}
        <ThemeIconsChartsSection vars={vars} v3={v3} onUpdateV3={updateV3} />

        {/* 8. 语义、胶囊微件、动效与圆角 */}
        <SettingsDisclosure
          title="语义、动效与圆角"
          summary={`${vars.accentColor.toUpperCase()} · ${vars.radiusPop}/${vars.radiusBar}px`}
        >
          <div className="flex flex-col divide-y divide-line">
            <ColorRow label="主强调色" value={vars.accentColor} presets={THEME_ACCENT_PRESETS} onChange={(accentColor) => update({ accentColor })} />
            <ColorRow label="成功色" value={vars.successColor} presets={SUCCESS_PRESETS} onChange={(successColor) => update({ successColor })} />
            <ColorRow label="警示色" value={vars.warningColor} presets={WARNING_PRESETS} onChange={(warningColor) => update({ warningColor })} />
            <ColorRow label="危险色" value={vars.dangerColor} presets={DANGER_PRESETS} onChange={(dangerColor) => update({ dangerColor })} />
            <ColorRow label="音量条填充" value={vars.volumeFillColor} presets={THEME_ACCENT_PRESETS} onChange={(volumeFillColor) => update({ volumeFillColor })} />
            <AutoColorRow label="语义天色" value={v3.semantic.tintSky} fallbackHex={DEFAULT_TINT_SEMANTIC_HEX.tintSky} onChange={(tintSky) => updateV3({ ...v3, semantic: { ...v3.semantic, tintSky } })} />
            <AutoColorRow label="语义青色" value={v3.semantic.tintTeal} fallbackHex={DEFAULT_TINT_SEMANTIC_HEX.tintTeal} onChange={(tintTeal) => updateV3({ ...v3, semantic: { ...v3.semantic, tintTeal } })} />
            <AutoColorRow label="语义紫色" value={v3.semantic.tintViolet} fallbackHex={DEFAULT_TINT_SEMANTIC_HEX.tintViolet} onChange={(tintViolet) => updateV3({ ...v3, semantic: { ...v3.semantic, tintViolet } })} />
            <AutoColorRow label="语义青蓝" value={v3.semantic.tintCyan} fallbackHex={DEFAULT_TINT_SEMANTIC_HEX.tintCyan} onChange={(tintCyan) => updateV3({ ...v3, semantic: { ...v3.semantic, tintCyan } })} />
            <RegistryRangeRow paramKey="radiusPop" value={vars.radiusPop} onChange={(radiusPop) => update({ radiusPop })} />
            <RegistryRangeRow paramKey="radiusBar" value={vars.radiusBar} onChange={(radiusBar) => update({ radiusBar })} />
            <RegistryRangeRow paramKey="radiusCard" value={vars.radiusCard} onChange={(radiusCard) => update({ radiusCard })} />
            <RegistryRangeRow paramKey="radiusTile" value={vars.radiusTile} onChange={(radiusTile) => update({ radiusTile })} />
            <RegistryRangeRow paramKey="radiusChip" value={vars.radiusChip} onChange={(radiusChip) => update({ radiusChip })} />
            <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-3">
              <span className="set-label text-sm font-medium text-ink whitespace-nowrap">同心圆角自动钳位</span>
              <MotionSwitch
                checked={v3.radius.lockConcentric}
                label="同心圆角自动钳位"
                onToggle={() =>
                  updateV3({
                    ...v3,
                    radius: { ...v3.radius, lockConcentric: !v3.radius.lockConcentric },
                  })
                }
              />
            </div>
            <RangeRow
              id="radius-input"
              label="输入框圆角"
              value={v3.radius.input === 'auto' ? vars.radiusChip : v3.radius.input}
              min={0}
              max={28}
              unit="px"
              onChange={(input) => updateV3({ ...v3, radius: { ...v3.radius, input } })}
            />
            <RangeRow
              id="radius-select"
              label="下拉框圆角"
              value={v3.radius.select === 'auto' ? vars.radiusChip : v3.radius.select}
              min={0}
              max={28}
              unit="px"
              onChange={(select) => updateV3({ ...v3, radius: { ...v3.radius, select } })}
            />
            <RangeRow
              id="radius-menu"
              label="弹出菜单圆角"
              value={v3.radius.menu === 'auto' ? vars.radiusCard : v3.radius.menu}
              min={0}
              max={28}
              unit="px"
              onChange={(menu) => updateV3({ ...v3, radius: { ...v3.radius, menu } })}
            />
            <RangeRow
              id="radius-badge"
              label="徽标圆角"
              value={v3.radius.badge === 'auto' ? 4 : v3.radius.badge}
              min={0}
              max={20}
              unit="px"
              onChange={(badge) => updateV3({ ...v3, radius: { ...v3.radius, badge } })}
            />
            <RangeRow
              id="radius-checkbox"
              label="复选框圆角"
              value={v3.radius.checkbox === 'auto' ? 4 : v3.radius.checkbox}
              min={0}
              max={12}
              unit="px"
              onChange={(checkbox) => updateV3({ ...v3, radius: { ...v3.radius, checkbox } })}
            />
            <RangeRow
              id="radius-segmented"
              label="分段器圆角"
              value={v3.radius.segmented === 'auto' ? vars.radiusChip : v3.radius.segmented}
              min={0}
              max={24}
              unit="px"
              onChange={(segmented) => updateV3({ ...v3, radius: { ...v3.radius, segmented } })}
            />
            <RangeRow
              id="radius-scrollbar"
              label="滚动条圆角"
              value={v3.radius.scrollbar === 'auto' ? 99 : Math.min(99, v3.radius.scrollbar)}
              min={0}
              max={99}
              unit="px"
              onChange={(scrollbar) => updateV3({ ...v3, radius: { ...v3.radius, scrollbar } })}
            />
            <ColorOpacityRow label="胶囊轨道" colorKey="capsuleTrackColor" opacityKey="capsuleTrackOpacity" colorValue={vars.capsuleTrackColor} opacityValue={vars.capsuleTrackOpacity} onColorChange={(capsuleTrackColor) => update({ capsuleTrackColor })} onOpacityChange={(capsuleTrackOpacity) => update({ capsuleTrackOpacity })} />
            <ColorOpacityRow label="胶囊微芯片" colorKey="capsuleChipColor" opacityKey="capsuleChipOpacity" colorValue={vars.capsuleChipColor} opacityValue={vars.capsuleChipOpacity} onColorChange={(capsuleChipColor) => update({ capsuleChipColor })} onOpacityChange={(capsuleChipOpacity) => update({ capsuleChipOpacity })} />
            <ColorOpacityRow label="胶囊分隔线" colorKey="capsuleDividerColor" opacityKey="capsuleDividerOpacity" colorValue={vars.capsuleDividerColor} opacityValue={vars.capsuleDividerOpacity} onColorChange={(capsuleDividerColor) => update({ capsuleDividerColor })} onOpacityChange={(capsuleDividerOpacity) => update({ capsuleDividerOpacity })} />
            <ColorOpacityRow label="底缘拉条" colorKey="capsuleGripColor" opacityKey="capsuleGripOpacity" colorValue={vars.capsuleGripColor} opacityValue={vars.capsuleGripOpacity} onColorChange={(capsuleGripColor) => update({ capsuleGripColor })} onOpacityChange={(capsuleGripOpacity) => update({ capsuleGripOpacity })} />
            <ColorOpacityRow label="扫光微辉" colorKey="capsuleSheenColor" opacityKey="capsuleSheenOpacity" colorValue={vars.capsuleSheenColor} opacityValue={vars.capsuleSheenOpacity} onColorChange={(capsuleSheenColor) => update({ capsuleSheenColor })} onOpacityChange={(capsuleSheenOpacity) => update({ capsuleSheenOpacity })} />
            <ColorOpacityRow label="投放舱底色" colorKey="capsuleDropColor" opacityKey="capsuleDropOpacity" colorValue={vars.capsuleDropColor} opacityValue={vars.capsuleDropOpacity} onColorChange={(capsuleDropColor) => update({ capsuleDropColor })} onOpacityChange={(capsuleDropOpacity) => update({ capsuleDropOpacity })} />
            <ColorOpacityRow label="投放舱边框" colorKey="capsuleDropBorderColor" opacityKey="capsuleDropBorderOpacity" colorValue={vars.capsuleDropBorderColor} opacityValue={vars.capsuleDropBorderOpacity} onColorChange={(capsuleDropBorderColor) => update({ capsuleDropBorderColor })} onOpacityChange={(capsuleDropBorderOpacity) => update({ capsuleDropBorderOpacity })} />
            <RegistryRangeRow paramKey="durFastMs" value={vars.durFastMs} onChange={(durFastMs) => update({ durFastMs })} />
            <RegistryRangeRow paramKey="durMs" value={vars.durMs} onChange={(durMs) => update({ durMs })} />
            <RegistryRangeRow paramKey="segDurMs" value={vars.segDurMs} onChange={(segDurMs) => update({ segDurMs })} />
            <RegistryRangeRow paramKey="panelEnterDurMs" value={vars.panelEnterDurMs} onChange={(panelEnterDurMs) => update({ panelEnterDurMs })} />
            <RegistryRangeRow paramKey="btnPressScale" value={vars.btnPressScale} onChange={(btnPressScale) => update({ btnPressScale })} />
          </div>
        </SettingsDisclosure>

        {/* 8b. 质感与排版密度（Item #196 全放开极简短标签快捷区） */}
        <SettingsDisclosure
          title="排版与密度"
          summary={`${v3.listRow.surfaceMode === 'concave' ? '凹槽' : v3.listRow.surfaceMode === 'convex' ? '浮雕' : '扁平'} · 行距 ${v3.layout.listRowGap === 'auto' ? '默认' : `${v3.layout.listRowGap}px`}`}
          defaultOpen={false}
        >
          <div className="flex flex-col divide-y divide-line">
            <div className="set-row min-h-[40px] py-1.5 flex items-center justify-between gap-3">
              <span className="set-label text-sm font-medium text-ink whitespace-nowrap">列表行形态</span>
              <SegmentedControl
                value={v3.listRow.surfaceMode}
                options={ROW_SURFACE_OPTIONS}
                name="theme-row-surface"
                label="列表行形态"
                size="sm"
                onChange={(surfaceMode) =>
                  updateV3({ ...v3, listRow: { ...v3.listRow, surfaceMode } }, true)
                }
              />
            </div>
            <div className="set-row min-h-[40px] py-1.5 flex items-center justify-between gap-3">
              <span className="set-label text-sm font-medium text-ink whitespace-nowrap">左侧状态竖条</span>
              <SegmentedControl
                value={v3.listRow.accentBar.mode}
                options={ROW_ACCENT_BAR_OPTIONS}
                name="theme-row-accent-bar"
                label="左侧状态竖条"
                size="sm"
                onChange={(mode) =>
                  updateV3({
                    ...v3,
                    listRow: { ...v3.listRow, accentBar: { ...v3.listRow.accentBar, mode } },
                  }, true)
                }
              />
            </div>
            <div className="set-row min-h-[40px] py-1.5 flex items-center justify-between gap-3">
              <span className="set-label text-sm font-medium text-ink whitespace-nowrap">收起排布</span>
              <SegmentedControl
                value={v3.layout.collapsedAlign}
                options={COLLAPSED_ALIGN_OPTIONS}
                name="theme-collapsed-align"
                label="收起排布"
                size="sm"
                onChange={(collapsedAlign) =>
                  updateV3({ ...v3, layout: { ...v3.layout, collapsedAlign } }, true)
                }
              />
            </div>
            <RangeRow
              id="layout-collapsed-px"
              label="收起内距"
              value={v3.layout.collapsedPaddingX === 'auto' ? 14 : v3.layout.collapsedPaddingX}
              min={8}
              max={24}
              unit="px"
              onChange={(collapsedPaddingX) =>
                updateV3({ ...v3, layout: { ...v3.layout, collapsedPaddingX } })
              }
            />
            <RangeRow
              id="layout-collapsed-gap"
              label="收起块距"
              value={v3.layout.collapsedGap === 'auto' ? 8 : v3.layout.collapsedGap}
              min={4}
              max={24}
              unit="px"
              onChange={(collapsedGap) =>
                updateV3({ ...v3, layout: { ...v3.layout, collapsedGap } })
              }
            />
            <RangeRow
              id="layout-row-gap"
              label="列表行距"
              value={v3.layout.listRowGap === 'auto' ? 4 : v3.layout.listRowGap}
              min={0}
              max={20}
              unit="px"
              onChange={(listRowGap) =>
                updateV3({ ...v3, layout: { ...v3.layout, listRowGap } })
              }
            />
            <RangeRow
              id="layout-card-px"
              label="卡片内距"
              value={v3.layout.cardPaddingX === 'auto' ? 12 : v3.layout.cardPaddingX}
              min={4}
              max={28}
              unit="px"
              onChange={(cardPaddingX) =>
                updateV3({ ...v3, layout: { ...v3.layout, cardPaddingX } })
              }
            />
            <RangeRow
              id="layout-grid-cols"
              label="网格列数"
              value={v3.layout.gridColumns === 'auto' ? 7 : v3.layout.gridColumns}
              min={3}
              max={9}
              unit="列"
              onChange={(gridColumns) =>
                updateV3({ ...v3, layout: { ...v3.layout, gridColumns } })
              }
            />
          </div>
        </SettingsDisclosure>

        {/* 9. 高级专家工具（默认折叠，收纳自定义 CSS 编辑器与跨窗吸管） */}
        <SettingsDisclosure
          title="高级专家工具"
          summary={v3.customCss.enabled ? '自定义 CSS 已开启' : '自定义 CSS · 吸管'}
          defaultOpen={false}
        >
          <ThemeCustomCssSection
            vars={vars}
            v3={v3}
            presetName={activePreset?.name}
            onUpdateCustomCss={(nextCustomCss, immediate = false) =>
              commit(varsRef.current, { ...v3Ref.current, customCss: nextCustomCss }, immediate)
            }
            onStatus={flashStatus}
          />
        </SettingsDisclosure>
      </div>
    </div>
  )
}

export default ThemeCustomPanel
