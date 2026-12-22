import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type DragEvent,
} from 'react'
import MotionSwitch from '@/components/MotionSwitch'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import { invokeHost } from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'
import {
  THEME_ACCENT_PRESETS,
  THEME_BASE_TEMPLATES,
  THEME_BG_PRESETS,
  THEME_BORDER_PRESETS,
  THEME_CUSTOM_BG_IMAGE_STORAGE_KEY,
  THEME_CUSTOM_VARS_STORAGE_KEY,
  THEME_GRADIENT_PRESETS,
  THEME_PARAM_REGISTRY,
  THEME_TEXT_PRESETS,
  buildGradientCss,
  buildThemeExportFileName,
  compressBackgroundImageFile,
  estimateDataUrlBytes,
  exportThemeCustomVarsJson,
  flushPendingThemeCustomVars,
  loadThemeCustomVars,
  normalizeHex,
  parseImportedThemeCustomVarsJson,
  resetThemeCustomVars,
  saveThemeCustomVarsWithStatus,
  type ThemeBgImageFit,
  type ThemeBgMode,
  type ThemeCustomVars,
} from '@/lib/themeCustomVars'
import SettingsDisclosure from './SettingsDisclosure'

const BG_MODE_OPTIONS: SegmentedOption<ThemeBgMode>[] = [
  { value: 'solid', label: '纯色' },
  { value: 'gradient', label: '渐变' },
  { value: 'image', label: '图片' },
]

const IMAGE_FIT_OPTIONS: SegmentedOption<ThemeBgImageFit>[] = [
  { value: 'cover', label: '铺满' },
  { value: 'contain', label: '完整' },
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

type NumericParamKey = {
  [K in keyof ThemeCustomVars]: ThemeCustomVars[K] extends number ? K : never
}[keyof ThemeCustomVars]

type HexParamKey = {
  [K in keyof ThemeCustomVars]: ThemeCustomVars[K] extends string ? K : never
}[keyof ThemeCustomVars]

function progressStyle(value: number, min: number, max: number): CSSProperties {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0
  return { '--range-progress': `${pct}%` } as CSSProperties
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(2)} MB`
}

interface ColorHexControlProps {
  value: string
  label: string
  presets?: readonly { label: string; color: string }[]
  onChange: (hex: string) => void
}

function ColorHexControl({ value, label, presets, onChange }: ColorHexControlProps) {
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  const handleTextChange = (raw: string) => {
    setDraft(raw)
    const trimmed = raw.trim()
    if (/^#?[0-9a-fA-F]{6}$/.test(trimmed)) {
      onChange(normalizeHex(trimmed, value))
    }
  }

  const handleBlur = () => {
    const normalized = normalizeHex(draft, value)
    setDraft(normalized)
    if (normalized !== value) onChange(normalized)
  }

  return (
    <div className="flex items-center gap-1.5 flex-wrap justify-end">
      {presets &&
        presets.map((preset) => {
          const active = value.toLowerCase() === preset.color.toLowerCase()
          return (
            <button
              key={preset.color}
              type="button"
              title={preset.label}
              aria-label={`${label}：${preset.label}`}
              aria-pressed={active}
              onClick={() => onChange(preset.color)}
              className={`w-5 h-5 rounded-full cursor-pointer transition-transform duration-150 active:scale-95 border ${
                active
                  ? 'scale-110 border-white/85 ring-1 ring-white/40'
                  : 'border-white/20 hover:scale-105'
              }`}
              style={{ backgroundColor: preset.color }}
            />
          )
        })}
      <label
        className="inline-flex items-center gap-1.5 pl-1 pr-1.5 py-0.5 rounded-chip border border-line bg-[var(--well-bg)] cursor-pointer"
        title={label}
      >
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-5 h-5 p-0 border-0 rounded bg-transparent cursor-pointer"
          aria-label={label}
        />
        <input
          type="text"
          value={draft}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={handleBlur}
          spellCheck={false}
          maxLength={7}
          aria-label={`${label}色值`}
          className="w-[62px] bg-transparent border-0 outline-none font-mono text-xs text-ink-2 uppercase tabular-nums"
        />
      </label>
    </div>
  )
}

interface RegistryRangeRowProps {
  paramKey: NumericParamKey
  label?: string
  value: number
  onChange: (next: number) => void
}

/** 直接消费注册表 range/step/unit 的极简滑块行 */
function RegistryRangeRow({ paramKey, label, value, onChange }: RegistryRangeRowProps) {
  const meta = THEME_PARAM_REGISTRY[paramKey]
  const [min, max] = meta.range ?? [0, 100]
  const step = meta.step ?? 1
  const unit = meta.unit ?? ''
  const id = `theme-param-${paramKey}`
  return (
    <div className="set-row relative min-h-[38px] py-1.5 flex items-center justify-between gap-3">
      <label className="set-label text-sm font-medium text-ink whitespace-nowrap" htmlFor={id}>
        {label ?? meta.label}
      </label>
      <div className="slider-wrap inline-flex items-center gap-2 shrink-0">
        <input
          id={id}
          className="scale-range"
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          style={progressStyle(value, min, max)}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <span className="mono-val font-mono text-xs tabular-nums text-ink-2 min-w-[46px] text-right">
          {value}
          {unit}
        </span>
      </div>
    </div>
  )
}

interface ColorRowProps {
  label: string
  value: string
  presets?: readonly { label: string; color: string }[]
  onChange: (hex: string) => void
}

function ColorRow({ label, value, presets, onChange }: ColorRowProps) {
  return (
    <div className="set-row relative min-h-[40px] py-1.5 flex items-center justify-between gap-3">
      <span className="set-label text-sm font-medium text-ink whitespace-nowrap">{label}</span>
      <ColorHexControl value={value} label={label} presets={presets} onChange={onChange} />
    </div>
  )
}

interface ColorOpacityRowProps {
  label: string
  colorKey: HexParamKey
  opacityKey: NumericParamKey
  colorValue: string
  opacityValue: number
  presets?: readonly { label: string; color: string }[]
  onColorChange: (hex: string) => void
  onOpacityChange: (val: number) => void
}

function ColorOpacityRow({
  label,
  opacityKey,
  colorValue,
  opacityValue,
  presets,
  onColorChange,
  onOpacityChange,
}: ColorOpacityRowProps) {
  const meta = THEME_PARAM_REGISTRY[opacityKey]
  const [min, max] = meta.range ?? [0, 100]
  const step = meta.step ?? 1
  const unit = meta.unit ?? '%'
  const id = `theme-param-${opacityKey}`
  return (
    <div className="set-row relative py-2 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="set-label text-sm font-medium text-ink whitespace-nowrap">{label}</span>
        <ColorHexControl value={colorValue} label={label} presets={presets} onChange={onColorChange} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <label className="text-xs text-ink-3 whitespace-nowrap" htmlFor={id}>
          不透明度
        </label>
        <div className="slider-wrap inline-flex items-center gap-2 shrink-0">
          <input
            id={id}
            className="scale-range"
            type="range"
            min={min}
            max={max}
            step={step}
            value={opacityValue}
            style={progressStyle(opacityValue, min, max)}
            onChange={(e) => onOpacityChange(Number(e.target.value))}
          />
          <span className="mono-val font-mono text-xs tabular-nums text-ink-2 min-w-[46px] text-right">
            {opacityValue}
            {unit}
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * 设置页「材质与全量配色」面板：
 * 按 8 大分组收纳全量可调参数，界面仅保留极简短标签与控件；
 * 导出 JSON 弹出原生 Windows 保存文件对话框并逐项标注每个参数的 CSS 变量与落点。
 */
export function ThemeCustomPanel() {
  const currentTheme = useHubStore((s) => s.settings.theme)
  const [vars, setVars] = useState<ThemeCustomVars>(() => loadThemeCustomVars())
  const [statusMsg, setStatusMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const jsonInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (
        e.key === THEME_CUSTOM_VARS_STORAGE_KEY ||
        e.key === THEME_CUSTOM_BG_IMAGE_STORAGE_KEY
      ) {
        setVars(loadThemeCustomVars())
      }
    }
    window.addEventListener('storage', onStorage)
    return () => {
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

  const commit = (nextCandidate: ThemeCustomVars, immediate = false) => {
    const res = saveThemeCustomVarsWithStatus(nextCandidate, {
      immediate,
      onStorageWarning: (warning) => flashStatus('error', warning),
    })
    setVars(res.vars)
    if (res.storageWarning) {
      flashStatus('error', res.storageWarning)
    }
  }

  const update = (patch: Partial<ThemeCustomVars>) => {
    commit({ ...vars, ...patch, enabled: true }, false)
  }

  const toggleEnabled = () => {
    commit({ ...vars, enabled: !vars.enabled }, true)
  }

  const handleReset = () => {
    setVars(resetThemeCustomVars())
    flashStatus('info', '已恢复默认')
  }

  const applyBaseTemplate = (key: 'acrylic' | 'graphite') => {
    const tpl = THEME_BASE_TEMPLATES[key]
    commit({ ...vars, ...tpl.patch, enabled: true }, true)
    flashStatus('info', `已载入：${tpl.label}`)
  }

  const handleImageFile = async (file: File) => {
    setUploadingImage(true)
    try {
      const compressed = await compressBackgroundImageFile(file)
      commit(
        {
          ...vars,
          enabled: true,
          bgMode: 'image',
          bgImageDataUrl: compressed.dataUrl,
        },
        true
      )
      flashStatus('info', `已应用 ${compressed.width}×${compressed.height} · ${formatBytes(compressed.bytes)}`)
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '图片导入失败')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleImageInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void handleImageFile(file)
  }

  const handleImageDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void handleImageFile(file)
  }

  const handleExportJson = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const defaultFileName = buildThemeExportFileName()
      const content = exportThemeCustomVarsJson(vars, { baseTheme: currentTheme })
      const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
      if (isTauri) {
        const savedPath = await invokeHost<string | null>('export_theme_custom_json', {
          content,
          defaultFileName,
        })
        if (savedPath) {
          flashStatus('info', `已保存：${savedPath}`)
        } else {
          flashStatus('info', '已取消导出')
        }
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
        flashStatus('info', `已导出：${defaultFileName}`)
      }
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const handleImportJsonChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const imported = parseImportedThemeCustomVarsJson(text)
      commit(imported, true)
      flashStatus('info', `已导入：${file.name}`)
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '导入失败')
    }
  }

  const imageBytes = estimateDataUrlBytes(vars.bgImageDataUrl)

  return (
    <div className="sec-group flex flex-col gap-2" role="region" aria-label="材质与全量配色">
      <div className="sec-title flex items-center justify-between gap-2 text-sm font-semibold text-ink-3 ml-1 tracking-[0.01em]">
        <span>材质与全量配色</span>
        {vars.enabled && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={exporting}
              className="text-xs font-medium text-ink-2 hover:text-ink px-2 py-0.5 rounded-chip border border-line bg-transparent hover:bg-[var(--hover)] cursor-pointer transition-colors duration-150 active:scale-[0.97] disabled:opacity-50"
              onClick={() => void handleExportJson()}
            >
              {exporting ? '导出中…' : '导出 JSON'}
            </button>
            <button
              type="button"
              className="text-xs font-medium text-ink-2 hover:text-ink px-2 py-0.5 rounded-chip border border-line bg-transparent hover:bg-[var(--hover)] cursor-pointer transition-colors duration-150 active:scale-[0.97]"
              onClick={() => jsonInputRef.current?.click()}
            >
              导入 JSON
            </button>
            <button
              type="button"
              data-theme-reset-safe="1"
              className="text-xs font-semibold px-2.5 py-0.5 rounded-chip border cursor-pointer transition-colors duration-150 active:scale-[0.97] !bg-[#18181b] !text-[#f8fafc] !border-[rgba(248,250,252,0.72)] shadow-[0_0_0_1px_rgba(9,9,11,0.75),0_1px_4px_rgba(0,0,0,0.35)] hover:!bg-[#27272a] hover:!text-white hover:!border-[rgba(255,255,255,0.9)]"
              onClick={handleReset}
            >
              恢复默认
            </button>
          </div>
        )}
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

      {/* 总开关与基准模板 */}
      <div className="list-box lg-glass-card rounded-card overflow-hidden">
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">
            启用自定义外观
          </span>
          <MotionSwitch
            checked={vars.enabled}
            label="启用自定义外观"
            onToggle={toggleEnabled}
          />
        </div>

        {statusMsg && (
          <div
            title={statusMsg.text}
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

        {vars.enabled && (
          <div className="set-row relative min-h-[40px] py-2 px-3 flex items-center justify-between gap-2">
            <span className="set-label text-sm font-medium text-ink whitespace-nowrap">基准模板</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => applyBaseTemplate('graphite')}
                className="text-xs text-ink-2 hover:text-ink px-2 py-1 rounded-chip border border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] cursor-pointer transition-colors duration-150 active:scale-[0.97]"
              >
                石墨基准
              </button>
              <button
                type="button"
                onClick={() => applyBaseTemplate('acrylic')}
                className="text-xs text-ink-2 hover:text-ink px-2 py-1 rounded-chip border border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] cursor-pointer transition-colors duration-150 active:scale-[0.97]"
              >
                亚克力基准
              </button>
            </div>
          </div>
        )}
      </div>

      {vars.enabled && (
        <div className="flex flex-col gap-2">
          {/* 1. 表面与材质 */}
          <SettingsDisclosure
            title="表面与材质"
            summary={`${vars.bgColor.toUpperCase()} · ${vars.bgOpacity}%`}
            defaultOpen
          >
            <div className="flex flex-col divide-y divide-line">
              <ColorOpacityRow
                label="壳体底色"
                colorKey="bgColor"
                opacityKey="bgOpacity"
                colorValue={vars.bgColor}
                opacityValue={vars.bgOpacity}
                presets={THEME_BG_PRESETS}
                onColorChange={(bgColor) => update({ bgColor })}
                onOpacityChange={(bgOpacity) => update({ bgOpacity })}
              />
              <RegistryRangeRow paramKey="blur" value={vars.blur} onChange={(blur) => update({ blur })} />
              <RegistryRangeRow
                paramKey="saturate"
                value={vars.saturate}
                onChange={(saturate) => update({ saturate })}
              />
              <ColorRow
                label="页面底色"
                value={vars.pageBgColor}
                onChange={(pageBgColor) => update({ pageBgColor })}
              />
              <ColorOpacityRow
                label="卡片底色"
                colorKey="cardColor"
                opacityKey="cardOpacity"
                colorValue={vars.cardColor}
                opacityValue={vars.cardOpacity}
                onColorChange={(cardColor) => update({ cardColor })}
                onOpacityChange={(cardOpacity) => update({ cardOpacity })}
              />
              <ColorOpacityRow
                label="内凹槽底色"
                colorKey="wellColor"
                opacityKey="wellOpacity"
                colorValue={vars.wellColor}
                opacityValue={vars.wellOpacity}
                onColorChange={(wellColor) => update({ wellColor })}
                onOpacityChange={(wellOpacity) => update({ wellOpacity })}
              />
              <ColorOpacityRow
                label="芯片底色"
                colorKey="chipColor"
                opacityKey="chipOpacity"
                colorValue={vars.chipColor}
                opacityValue={vars.chipOpacity}
                onColorChange={(chipColor) => update({ chipColor })}
                onOpacityChange={(chipOpacity) => update({ chipOpacity })}
              />
              <ColorOpacityRow
                label="悬停底色"
                colorKey="hoverColor"
                opacityKey="hoverOpacity"
                colorValue={vars.hoverColor}
                opacityValue={vars.hoverOpacity}
                onColorChange={(hoverColor) => update({ hoverColor })}
                onOpacityChange={(hoverOpacity) => update({ hoverOpacity })}
              />
              <ColorOpacityRow
                label="选中态底色"
                colorKey="selectedColor"
                opacityKey="selectedOpacity"
                colorValue={vars.selectedColor}
                opacityValue={vars.selectedOpacity}
                onColorChange={(selectedColor) => update({ selectedColor })}
                onOpacityChange={(selectedOpacity) => update({ selectedOpacity })}
              />
              <ColorOpacityRow
                label="弹层菜单底色"
                colorKey="popBgColor"
                opacityKey="popBgOpacity"
                colorValue={vars.popBgColor}
                opacityValue={vars.popBgOpacity}
                onColorChange={(popBgColor) => update({ popBgColor })}
                onOpacityChange={(popBgOpacity) => update({ popBgOpacity })}
              />
            </div>
          </SettingsDisclosure>

          {/* 2. 边框、描边与高光阴影 */}
          <SettingsDisclosure
            title="边框、描边与高光阴影"
            summary={`描边 ${vars.borderOpacity}% · 阴影 ${vars.shadowStrength}%`}
          >
            <div className="flex flex-col divide-y divide-line">
              <ColorRow
                label="边框色"
                value={vars.borderColor}
                presets={THEME_BORDER_PRESETS}
                onChange={(borderColor) => update({ borderColor })}
              />
              <RegistryRangeRow
                paramKey="borderOpacity"
                value={vars.borderOpacity}
                onChange={(borderOpacity) => update({ borderOpacity })}
              />
              <RegistryRangeRow
                paramKey="lineOpacity"
                value={vars.lineOpacity}
                onChange={(lineOpacity) => update({ lineOpacity })}
              />
              <RegistryRangeRow
                paramKey="lineStrongOpacity"
                value={vars.lineStrongOpacity}
                onChange={(lineStrongOpacity) => update({ lineStrongOpacity })}
              />
              <ColorRow
                label="顶部内高光色"
                value={vars.highlightColor}
                onChange={(highlightColor) => update({ highlightColor })}
              />
              <RegistryRangeRow
                paramKey="highlightOpacity"
                value={vars.highlightOpacity}
                onChange={(highlightOpacity) => update({ highlightOpacity })}
              />
              <RegistryRangeRow
                paramKey="shadowStrength"
                value={vars.shadowStrength}
                onChange={(shadowStrength) => update({ shadowStrength })}
              />
            </div>
          </SettingsDisclosure>

          {/* 3. 文字与排版层级 */}
          <SettingsDisclosure title="文字与排版层级" summary={vars.textPrimary.toUpperCase()}>
            <div className="flex flex-col divide-y divide-line">
              <div className="set-row relative min-h-[40px] py-1.5 flex items-center justify-between gap-3">
                <span className="set-label text-sm font-medium text-ink whitespace-nowrap">预设</span>
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                  {THEME_TEXT_PRESETS.map((preset) => {
                    const active =
                      vars.textPrimary === preset.primary &&
                      vars.textSecondary === preset.secondary &&
                      vars.textTertiary === preset.tertiary
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          update({
                            textPrimary: preset.primary,
                            textSecondary: preset.secondary,
                            textTertiary: preset.tertiary,
                          })
                        }
                        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-chip border text-xs cursor-pointer transition-colors duration-150 active:scale-[0.97] ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink'
                            : 'border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] text-ink-2'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-black/30"
                          style={{ backgroundColor: preset.primary }}
                        />
                        <span>{preset.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
              <ColorRow
                label="主文字"
                value={vars.textPrimary}
                onChange={(textPrimary) => update({ textPrimary })}
              />
              <ColorRow
                label="次文字"
                value={vars.textSecondary}
                onChange={(textSecondary) => update({ textSecondary })}
              />
              <ColorRow
                label="弱提示文字"
                value={vars.textTertiary}
                onChange={(textTertiary) => update({ textTertiary })}
              />
            </div>
          </SettingsDisclosure>

          {/* 4. 强调色与语义状态 */}
          <SettingsDisclosure title="强调色与语义状态" summary={vars.accentColor.toUpperCase()}>
            <div className="flex flex-col divide-y divide-line">
              <ColorRow
                label="主强调色"
                value={vars.accentColor}
                presets={THEME_ACCENT_PRESETS}
                onChange={(accentColor) => update({ accentColor })}
              />
              <ColorRow
                label="成功色"
                value={vars.successColor}
                presets={SUCCESS_PRESETS}
                onChange={(successColor) => update({ successColor })}
              />
              <ColorRow
                label="警示色"
                value={vars.warningColor}
                presets={WARNING_PRESETS}
                onChange={(warningColor) => update({ warningColor })}
              />
              <ColorRow
                label="危险色"
                value={vars.dangerColor}
                presets={DANGER_PRESETS}
                onChange={(dangerColor) => update({ dangerColor })}
              />
              <ColorRow
                label="音量条填充"
                value={vars.volumeFillColor}
                presets={THEME_ACCENT_PRESETS}
                onChange={(volumeFillColor) => update({ volumeFillColor })}
              />
            </div>
          </SettingsDisclosure>

          {/* 5. 圆角几何体系 */}
          <SettingsDisclosure
            title="圆角几何体系"
            summary={`${vars.radiusPop}/${vars.radiusBar}/${vars.radiusCard}px`}
          >
            <div className="flex flex-col divide-y divide-line">
              <RegistryRangeRow
                paramKey="radiusPop"
                value={vars.radiusPop}
                onChange={(radiusPop) => update({ radiusPop })}
              />
              <RegistryRangeRow
                paramKey="radiusBar"
                value={vars.radiusBar}
                onChange={(radiusBar) => update({ radiusBar })}
              />
              <RegistryRangeRow
                paramKey="radiusCard"
                value={vars.radiusCard}
                onChange={(radiusCard) => update({ radiusCard })}
              />
              <RegistryRangeRow
                paramKey="radiusTile"
                value={vars.radiusTile}
                onChange={(radiusTile) => update({ radiusTile })}
              />
              <RegistryRangeRow
                paramKey="radiusChip"
                value={vars.radiusChip}
                onChange={(radiusChip) => update({ radiusChip })}
              />
            </div>
          </SettingsDisclosure>

          {/* 6. 收起态胶囊微件 */}
          <SettingsDisclosure
            title="收起态胶囊微件"
            summary={`轨 ${vars.capsuleTrackOpacity}% · 芯 ${vars.capsuleChipOpacity}%`}
          >
            <div className="flex flex-col divide-y divide-line">
              <ColorOpacityRow
                label="轨道底色"
                colorKey="capsuleTrackColor"
                opacityKey="capsuleTrackOpacity"
                colorValue={vars.capsuleTrackColor}
                opacityValue={vars.capsuleTrackOpacity}
                onColorChange={(capsuleTrackColor) => update({ capsuleTrackColor })}
                onOpacityChange={(capsuleTrackOpacity) => update({ capsuleTrackOpacity })}
              />
              <ColorOpacityRow
                label="微芯片底色"
                colorKey="capsuleChipColor"
                opacityKey="capsuleChipOpacity"
                colorValue={vars.capsuleChipColor}
                opacityValue={vars.capsuleChipOpacity}
                onColorChange={(capsuleChipColor) => update({ capsuleChipColor })}
                onOpacityChange={(capsuleChipOpacity) => update({ capsuleChipOpacity })}
              />
              <ColorOpacityRow
                label="分隔线"
                colorKey="capsuleDividerColor"
                opacityKey="capsuleDividerOpacity"
                colorValue={vars.capsuleDividerColor}
                opacityValue={vars.capsuleDividerOpacity}
                onColorChange={(capsuleDividerColor) => update({ capsuleDividerColor })}
                onOpacityChange={(capsuleDividerOpacity) => update({ capsuleDividerOpacity })}
              />
              <ColorOpacityRow
                label="底缘拉条"
                colorKey="capsuleGripColor"
                opacityKey="capsuleGripOpacity"
                colorValue={vars.capsuleGripColor}
                opacityValue={vars.capsuleGripOpacity}
                onColorChange={(capsuleGripColor) => update({ capsuleGripColor })}
                onOpacityChange={(capsuleGripOpacity) => update({ capsuleGripOpacity })}
              />
              <ColorOpacityRow
                label="扫光微辉"
                colorKey="capsuleSheenColor"
                opacityKey="capsuleSheenOpacity"
                colorValue={vars.capsuleSheenColor}
                opacityValue={vars.capsuleSheenOpacity}
                onColorChange={(capsuleSheenColor) => update({ capsuleSheenColor })}
                onOpacityChange={(capsuleSheenOpacity) => update({ capsuleSheenOpacity })}
              />
              <ColorOpacityRow
                label="投放舱底色"
                colorKey="capsuleDropColor"
                opacityKey="capsuleDropOpacity"
                colorValue={vars.capsuleDropColor}
                opacityValue={vars.capsuleDropOpacity}
                onColorChange={(capsuleDropColor) => update({ capsuleDropColor })}
                onOpacityChange={(capsuleDropOpacity) => update({ capsuleDropOpacity })}
              />
              <ColorOpacityRow
                label="投放舱边框"
                colorKey="capsuleDropBorderColor"
                opacityKey="capsuleDropBorderOpacity"
                colorValue={vars.capsuleDropBorderColor}
                opacityValue={vars.capsuleDropBorderOpacity}
                onColorChange={(capsuleDropBorderColor) => update({ capsuleDropBorderColor })}
                onOpacityChange={(capsuleDropBorderOpacity) => update({ capsuleDropBorderOpacity })}
              />
            </div>
          </SettingsDisclosure>

          {/* 7. 交互动效手感 */}
          <SettingsDisclosure
            title="交互动效手感"
            summary={`${vars.durFastMs}/${vars.durMs}ms · ${vars.btnPressScale}%`}
          >
            <div className="flex flex-col divide-y divide-line">
              <RegistryRangeRow
                paramKey="durFastMs"
                value={vars.durFastMs}
                onChange={(durFastMs) => update({ durFastMs })}
              />
              <RegistryRangeRow
                paramKey="durMs"
                value={vars.durMs}
                onChange={(durMs) => update({ durMs })}
              />
              <RegistryRangeRow
                paramKey="segDurMs"
                value={vars.segDurMs}
                onChange={(segDurMs) => update({ segDurMs })}
              />
              <RegistryRangeRow
                paramKey="panelEnterDurMs"
                value={vars.panelEnterDurMs}
                onChange={(panelEnterDurMs) => update({ panelEnterDurMs })}
              />
              <RegistryRangeRow
                paramKey="btnPressScale"
                value={vars.btnPressScale}
                onChange={(btnPressScale) => update({ btnPressScale })}
              />
            </div>
          </SettingsDisclosure>

          {/* 8. 背景与氛围 */}
          <SettingsDisclosure title="背景与氛围" summary={BG_MODE_LABEL[vars.bgMode]}>
            <div className="flex flex-col divide-y divide-line">
              <div className="set-row relative min-h-[42px] py-2 flex items-center justify-between gap-3">
                <span className="set-label text-sm font-medium text-ink whitespace-nowrap">背景模式</span>
                <SegmentedControl
                  value={vars.bgMode}
                  options={BG_MODE_OPTIONS}
                  name="theme-bg-mode"
                  label="背景模式"
                  onChange={(mode) => update({ bgMode: mode })}
                />
              </div>

              {vars.bgMode === 'gradient' && (
                <>
                  <div className="py-2.5 flex flex-col gap-2">
                    <div
                      className="h-8 w-full rounded-tile border border-line"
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
                          0.92
                        )
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() =>
                              update({
                                bgMode: 'gradient',
                                gradientStart: preset.start,
                                gradientUseMid: Boolean(preset.mid),
                                gradientMid: preset.mid ?? vars.gradientMid,
                                gradientEnd: preset.end,
                                gradientAngle: preset.angle,
                                gradientOpacity: preset.opacity,
                              })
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
                  <RegistryRangeRow
                    paramKey="gradientOpacity"
                    value={vars.gradientOpacity}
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
                      className={`relative h-[96px] w-full rounded-tile border border-dashed overflow-hidden cursor-pointer flex items-center justify-center transition-colors ${
                        dragOver
                          ? 'border-[var(--accent)] bg-[var(--accent-weak)]'
                          : 'border-line-strong bg-[var(--well-bg)] hover:border-[var(--accent)]'
                      }`}
                    >
                      {vars.bgImageDataUrl ? (
                        <>
                          <div
                            className="absolute inset-0 pointer-events-none"
                            style={{
                              backgroundImage: `linear-gradient(rgba(0,0,0,${(vars.bgImageDim / 100).toFixed(3)}), rgba(0,0,0,${(vars.bgImageDim / 100).toFixed(3)})), url("${vars.bgImageDataUrl}")`,
                              backgroundSize: vars.bgImageFit,
                              backgroundPosition: 'center',
                              backgroundRepeat: 'no-repeat',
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
                    {vars.bgImageDataUrl && (
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => imageInputRef.current?.click()}
                          className="text-xs text-ink-2 hover:text-ink px-2 py-0.5 rounded-chip border border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] cursor-pointer transition-colors duration-150 active:scale-[0.97]"
                        >
                          更换
                        </button>
                        <button
                          type="button"
                          onClick={() => update({ bgImageDataUrl: '', bgMode: 'solid' })}
                          className="text-xs text-[var(--danger-text)] px-2 py-0.5 rounded-chip border border-line bg-[var(--danger-weak)] cursor-pointer transition-opacity duration-150 hover:opacity-90 active:scale-[0.97]"
                        >
                          清除
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="set-row relative min-h-[40px] py-1.5 flex items-center justify-between gap-3">
                    <span className="set-label text-sm font-medium text-ink whitespace-nowrap">填充方式</span>
                    <SegmentedControl
                      value={vars.bgImageFit}
                      options={IMAGE_FIT_OPTIONS}
                      name="theme-bg-image-fit"
                      label="填充方式"
                      onChange={(bgImageFit) => update({ bgImageFit })}
                    />
                  </div>
                  <RegistryRangeRow
                    paramKey="bgImageOpacity"
                    value={vars.bgImageOpacity}
                    onChange={(bgImageOpacity) => update({ bgImageOpacity })}
                  />
                  <RegistryRangeRow
                    paramKey="bgImageDim"
                    value={vars.bgImageDim}
                    onChange={(bgImageDim) => update({ bgImageDim })}
                  />
                  <RegistryRangeRow
                    paramKey="bgImageBlur"
                    value={vars.bgImageBlur}
                    onChange={(bgImageBlur) => update({ bgImageBlur })}
                  />
                </>
              )}
            </div>
          </SettingsDisclosure>
        </div>
      )}
    </div>
  )
}

export default ThemeCustomPanel
