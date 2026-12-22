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
import {
  DEFAULT_THEME_CUSTOM_VARS,
  THEME_ACCENT_PRESETS,
  THEME_BASE_TEMPLATES,
  THEME_BG_PRESETS,
  THEME_BORDER_PRESETS,
  THEME_CUSTOM_BG_IMAGE_STORAGE_KEY,
  THEME_CUSTOM_VARS_STORAGE_KEY,
  THEME_GRADIENT_PRESETS,
  THEME_TEXT_PRESETS,
  buildGradientCss,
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

type CustomTab = 'bg' | 'surfaces' | 'textBorder' | 'semantic'

const TAB_OPTIONS: SegmentedOption<CustomTab>[] = [
  { value: 'bg', label: '背景' },
  { value: 'surfaces', label: '表面层级' },
  { value: 'textBorder', label: '文字与边框' },
  { value: 'semantic', label: '强调与语义' },
]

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
        title={`自定义${label}`}
      >
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-5 h-5 p-0 border-0 rounded bg-transparent cursor-pointer"
          aria-label={`选择${label}`}
        />
        <input
          type="text"
          value={draft}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={handleBlur}
          spellCheck={false}
          maxLength={7}
          aria-label={`${label}十六进制色值`}
          className="w-[62px] bg-transparent border-0 outline-none font-mono text-xs text-ink-2 uppercase tabular-nums"
        />
      </label>
    </div>
  )
}

interface RangeRowProps {
  id: string
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step?: number
  unit: string
  onChange: (next: number) => void
}

function RangeRow({ id, label, hint, value, min, max, step = 1, unit, onChange }: RangeRowProps) {
  return (
    <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
      <label className="set-text flex-1 min-w-0 flex flex-col gap-px" htmlFor={id}>
        <span className="set-label text-base font-medium text-ink whitespace-nowrap">{label}</span>
        {hint && <span className="text-xs text-ink-3">{hint}</span>}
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
        <span className="mono-val font-mono text-sm tabular-nums text-ink-2 min-w-[44px] text-right">
          {value}
          {unit}
        </span>
      </div>
    </div>
  )
}

interface SurfaceLayerRowProps {
  idPrefix: string
  label: string
  hint: string
  color: string
  opacity: number
  onColorChange: (hex: string) => void
  onOpacityChange: (val: number) => void
}

function SurfaceLayerRow({
  idPrefix,
  label,
  hint,
  color,
  opacity,
  onColorChange,
  onOpacityChange,
}: SurfaceLayerRowProps) {
  return (
    <div className="set-row relative py-2.5 px-3 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">{label}</span>
          <span className="text-xs text-ink-3">{hint}</span>
        </span>
        <ColorHexControl value={color} label={label} onChange={onColorChange} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <label className="text-xs text-ink-3 whitespace-nowrap" htmlFor={`${idPrefix}-opacity`}>
          层级不透明度
        </label>
        <div className="slider-wrap inline-flex items-center gap-2">
          <input
            id={`${idPrefix}-opacity`}
            className="scale-range"
            type="range"
            min={0}
            max={100}
            step={1}
            value={opacity}
            style={progressStyle(opacity, 0, 100)}
            onChange={(e) => onOpacityChange(Number(e.target.value))}
          />
          <span className="mono-val font-mono text-xs tabular-nums text-ink-2 min-w-[40px] text-right">
            {opacity}%
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * 设置页「材质与全量配色」面板：
 * 支持纯色 / 渐变 / 图片背景、毛玻璃参数、全量表面层级配色、三级文字色、边框/高光、
 * 强调与语义色，以及 JSON 配置导入导出与一键恢复默认，改动即时跨窗口同步。
 */
export function ThemeCustomPanel() {
  const [vars, setVars] = useState<ThemeCustomVars>(() => loadThemeCustomVars())
  const [activeTab, setActiveTab] = useState<CustomTab>('bg')
  const [statusMsg, setStatusMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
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
    const timer = window.setTimeout(() => setStatusMsg(null), 3600)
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
    flashStatus('info', '已恢复主题默认配色与材质')
  }

  const applyBaseTemplate = (key: 'acrylic' | 'graphite') => {
    const tpl = THEME_BASE_TEMPLATES[key]
    commit({ ...vars, ...tpl.patch, enabled: true }, true)
    flashStatus('info', `已载入「${tpl.label}」参数`)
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
      flashStatus(
        'info',
        `背景图已应用（${compressed.width}×${compressed.height} · ${formatBytes(compressed.bytes)}）`
      )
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

  const handleExportJson = () => {
    try {
      const content = exportThemeCustomVarsJson(vars)
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'desktophub-theme.json'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      flashStatus('info', '已导出配色配置 desktophub-theme.json')
    } catch {
      flashStatus('error', '导出配置文件失败')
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
      flashStatus('info', `已导入配色配置：${file.name}`)
    } catch (err) {
      flashStatus('error', err instanceof Error ? err.message : '导入 JSON 失败，请检查文件格式')
    }
  }

  const imageBytes = estimateDataUrlBytes(vars.bgImageDataUrl)

  return (
    <div className="sec-group flex flex-col" role="region" aria-label="材质与全量配色">
      <div className="sec-title flex items-center justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
        <span>材质与全量配色</span>
        {vars.enabled && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="text-xs font-medium text-ink-2 hover:text-ink px-2 py-0.5 rounded-chip border border-line bg-transparent hover:bg-[var(--hover)] cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97]"
              onClick={handleExportJson}
            >
              导出 JSON
            </button>
            <button
              type="button"
              className="text-xs font-medium text-ink-2 hover:text-ink px-2 py-0.5 rounded-chip border border-line bg-transparent hover:bg-[var(--hover)] cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97]"
              onClick={() => jsonInputRef.current?.click()}
            >
              导入 JSON
            </button>
            <button
              type="button"
              data-theme-reset-safe="1"
              className="text-xs font-semibold px-2.5 py-0.5 rounded-chip border cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97] !bg-[#18181b] !text-[#f8fafc] !border-[rgba(248,250,252,0.72)] shadow-[0_0_0_1px_rgba(9,9,11,0.75),0_1px_4px_rgba(0,0,0,0.35)] hover:!bg-[#27272a] hover:!text-white hover:!border-[rgba(255,255,255,0.9)]"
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

      <div className="list-box lg-glass-card rounded-card overflow-hidden">
        {/* 总开关 */}
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
            <span className="set-label text-base font-medium text-ink whitespace-nowrap">
              启用自定义外观
            </span>
            <span className="text-xs text-ink-3">
              支持纯色 / 渐变 / 图片背景与全量配色，改动实时同步所有窗口
            </span>
          </span>
          <MotionSwitch
            checked={vars.enabled}
            label="启用自定义外观"
            onToggle={toggleEnabled}
          />
        </div>

        {statusMsg && (
          <div
            className={`px-3 py-1.5 text-xs border-t border-line ${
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
          <>
            {/* 基准模板 + 分类切换条 */}
            <div className="set-row relative py-2 px-3 flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                value={activeTab}
                options={TAB_OPTIONS}
                name="theme-custom-tab"
                label="自定义配色分类"
                onChange={setActiveTab}
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyBaseTemplate('acrylic')}
                  className="text-xs text-ink-2 hover:text-ink px-2 py-1 rounded-chip border border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97]"
                >
                  亚克力基准
                </button>
                <button
                  type="button"
                  onClick={() => applyBaseTemplate('graphite')}
                  className="text-xs text-ink-2 hover:text-ink px-2 py-1 rounded-chip border border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97]"
                >
                  石墨基准
                </button>
              </div>
            </div>

            {/* ================= TAB 1: 背景与毛玻璃 ================= */}
            {activeTab === 'bg' && (
              <>
                <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                    背景模式
                  </span>
                  <SegmentedControl
                    value={vars.bgMode}
                    options={BG_MODE_OPTIONS}
                    name="theme-bg-mode"
                    label="背景模式"
                    onChange={(mode) => update({ bgMode: mode })}
                  />
                </div>

                {/* 纯色模式 */}
                {vars.bgMode === 'solid' && (
                  <>
                    <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                      <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                        背景主色
                      </span>
                      <ColorHexControl
                        value={vars.bgColor}
                        label="背景主色"
                        presets={THEME_BG_PRESETS}
                        onChange={(hex) => update({ bgColor: hex })}
                      />
                    </div>
                    <RangeRow
                      id="custom-bg-opacity"
                      label="背景不透明度"
                      value={vars.bgOpacity}
                      min={10}
                      max={100}
                      unit="%"
                      onChange={(bgOpacity) => update({ bgOpacity })}
                    />
                  </>
                )}

                {/* 渐变模式 */}
                {vars.bgMode === 'gradient' && (
                  <>
                    {/* 渐变预设与实时预览条 */}
                    <div className="set-row relative py-2.5 px-3 flex flex-col gap-2.5">
                      <div
                        className="h-9 w-full rounded-tile border border-line shadow-inner"
                        style={{
                          background: buildGradientCss(vars, Math.max(0.45, vars.gradientOpacity / 100)),
                        }}
                        aria-label="当前渐变背景预览"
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
                              className={`flex items-center gap-2 px-2 py-1.5 rounded-chip border text-left cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97] ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink'
                                  : 'border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] text-ink-2'
                              }`}
                            >
                              <span
                                className="w-4 h-4 rounded-full shrink-0 border border-white/25"
                                style={{ background: previewBg }}
                              />
                              <span className="text-xs font-medium truncate">{preset.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                      <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                        起始色
                      </span>
                      <ColorHexControl
                        value={vars.gradientStart}
                        label="渐变起始色"
                        onChange={(gradientStart) => update({ gradientStart })}
                      />
                    </div>

                    <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                          中间色（可选）
                        </span>
                        <MotionSwitch
                          checked={vars.gradientUseMid}
                          label="启用渐变中间色"
                          onToggle={() => update({ gradientUseMid: !vars.gradientUseMid })}
                        />
                      </div>
                      {vars.gradientUseMid && (
                        <ColorHexControl
                          value={vars.gradientMid}
                          label="渐变中间色"
                          onChange={(gradientMid) => update({ gradientMid })}
                        />
                      )}
                    </div>

                    <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                      <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                        结束色
                      </span>
                      <ColorHexControl
                        value={vars.gradientEnd}
                        label="渐变结束色"
                        onChange={(gradientEnd) => update({ gradientEnd })}
                      />
                    </div>

                    <RangeRow
                      id="custom-gradient-angle"
                      label="渐变角度"
                      value={vars.gradientAngle}
                      min={0}
                      max={360}
                      step={5}
                      unit="°"
                      onChange={(gradientAngle) => update({ gradientAngle })}
                    />

                    <RangeRow
                      id="custom-gradient-opacity"
                      label="渐变不透明度"
                      value={vars.gradientOpacity}
                      min={10}
                      max={100}
                      unit="%"
                      onChange={(gradientOpacity) => update({ gradientOpacity })}
                    />
                  </>
                )}

                {/* 图片模式 */}
                {vars.bgMode === 'image' && (
                  <>
                    <div className="set-row relative py-3 px-3 flex flex-col gap-2.5">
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
                        className={`relative h-[108px] w-full rounded-tile border border-dashed overflow-hidden cursor-pointer flex items-center justify-center transition-colors ${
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
                            <div className="relative z-10 flex items-center gap-2 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-sm border border-white/15 text-xs text-white/90">
                              <span>
                                {uploadingImage
                                  ? '正在压缩图片...'
                                  : `点击或拖入更换 · ${formatBytes(imageBytes)}`}
                              </span>
                            </div>
                          </>
                        ) : (
                          <div className="flex flex-col items-center gap-1 text-center px-4">
                            <span className="text-sm font-medium text-ink">
                              {uploadingImage ? '正在压缩并导入图片...' : '点击选择或拖拽本地图片到此处'}
                            </span>
                            <span className="text-xs text-ink-3">
                              支持 PNG / JPG / WebP，自动缩放压缩至 ≤1280px 以适配跨窗口实时同步
                            </span>
                          </div>
                        )}
                      </div>

                      {vars.bgImageDataUrl && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-ink-3">
                            已缓存至本地，灵动岛、弹窗与设置窗口实时共享
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => imageInputRef.current?.click()}
                              className="text-xs text-ink-2 hover:text-ink px-2 py-0.5 rounded-chip border border-line bg-[var(--well-bg)] hover:bg-[var(--hover)] cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97]"
                            >
                              更换图片
                            </button>
                            <button
                              type="button"
                              onClick={() => update({ bgImageDataUrl: '', bgMode: 'solid' })}
                              className="text-xs text-[var(--danger-text)] px-2 py-0.5 rounded-chip border border-line bg-[var(--danger-weak)] cursor-pointer transition-opacity transition-transform duration-150 hover:opacity-90 active:scale-[0.97]"
                            >
                              清除
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                      <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                        填充方式
                      </span>
                      <SegmentedControl
                        value={vars.bgImageFit}
                        options={IMAGE_FIT_OPTIONS}
                        name="theme-bg-image-fit"
                        label="背景图填充方式"
                        onChange={(bgImageFit) => update({ bgImageFit })}
                      />
                    </div>

                    <RangeRow
                      id="custom-bg-image-opacity"
                      label="图片不透明度"
                      value={vars.bgImageOpacity}
                      min={10}
                      max={100}
                      unit="%"
                      onChange={(bgImageOpacity) => update({ bgImageOpacity })}
                    />

                    <RangeRow
                      id="custom-bg-image-dim"
                      label="暗化遮罩"
                      hint="叠加暗色蒙层以保障前景文字清晰可读"
                      value={vars.bgImageDim}
                      min={0}
                      max={85}
                      unit="%"
                      onChange={(bgImageDim) => update({ bgImageDim })}
                    />

                    <RangeRow
                      id="custom-bg-image-blur"
                      label="背景图模糊"
                      hint="仅模糊背景图片本身，不影响前景文字与描边"
                      value={vars.bgImageBlur}
                      min={0}
                      max={24}
                      unit="px"
                      onChange={(bgImageBlur) => update({ bgImageBlur })}
                    />
                  </>
                )}

                {/* 通用毛玻璃参数 */}
                <RangeRow
                  id="custom-blur"
                  label="毛玻璃模糊"
                  value={vars.blur}
                  min={0}
                  max={32}
                  unit="px"
                  onChange={(blur) => update({ blur })}
                />

                <RangeRow
                  id="custom-saturate"
                  label="毛玻璃饱和度"
                  value={vars.saturate}
                  min={100}
                  max={220}
                  step={5}
                  unit="%"
                  onChange={(saturate) => update({ saturate })}
                />
              </>
            )}

            {/* ================= TAB 2: 表面层级 ================= */}
            {activeTab === 'surfaces' && (
              <>
                <SurfaceLayerRow
                  idPrefix="custom-card"
                  label="卡片层 (Card)"
                  hint="面板分组容器与列表卡片底色"
                  color={vars.cardColor}
                  opacity={vars.cardOpacity}
                  onColorChange={(cardColor) => update({ cardColor })}
                  onOpacityChange={(cardOpacity) => update({ cardOpacity })}
                />
                <SurfaceLayerRow
                  idPrefix="custom-well"
                  label="凹槽 / 输入框 (Well)"
                  hint="搜索框、导航槽、滑块轨道与快捷键徽章底色"
                  color={vars.wellColor}
                  opacity={vars.wellOpacity}
                  onColorChange={(wellColor) => update({ wellColor })}
                  onOpacityChange={(wellOpacity) => update({ wellOpacity })}
                />
                <SurfaceLayerRow
                  idPrefix="custom-chip"
                  label="胶囊 / 标签 (Chip)"
                  hint="按钮胶囊、微件标签与磁贴悬浮底色"
                  color={vars.chipColor}
                  opacity={vars.chipOpacity}
                  onColorChange={(chipColor) => update({ chipColor })}
                  onOpacityChange={(chipOpacity) => update({ chipOpacity })}
                />
                <SurfaceLayerRow
                  idPrefix="custom-selected"
                  label="选中态 (Selected)"
                  hint="导航激活项、分段选中与高亮选中状态"
                  color={vars.selectedColor}
                  opacity={vars.selectedOpacity}
                  onColorChange={(selectedColor) => update({ selectedColor })}
                  onOpacityChange={(selectedOpacity) => update({ selectedOpacity })}
                />
              </>
            )}

            {/* ================= TAB 3: 文字与边框 ================= */}
            {activeTab === 'textBorder' && (
              <>
                {/* 一键文字套色 */}
                <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                    文字配色预设
                  </span>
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
                          className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-chip border text-xs cursor-pointer transition-colors transition-transform duration-150 active:scale-[0.97] ${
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

                <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                    主文字 (Primary)
                  </span>
                  <ColorHexControl
                    value={vars.textPrimary}
                    label="主文字"
                    onChange={(textPrimary) => update({ textPrimary })}
                  />
                </div>

                <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                    次级文字 (Secondary)
                  </span>
                  <ColorHexControl
                    value={vars.textSecondary}
                    label="次级文字"
                    onChange={(textSecondary) => update({ textSecondary })}
                  />
                </div>

                <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                    弱化文字 (Tertiary)
                  </span>
                  <ColorHexControl
                    value={vars.textTertiary}
                    label="弱化文字"
                    onChange={(textTertiary) => update({ textTertiary })}
                  />
                </div>

                <div className="set-row relative min-h-[42px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                    边框与描边色
                  </span>
                  <ColorHexControl
                    value={vars.borderColor}
                    label="边框色"
                    presets={THEME_BORDER_PRESETS}
                    onChange={(borderColor) => update({ borderColor })}
                  />
                </div>

                <RangeRow
                  id="custom-border-opacity"
                  label="边框 / 描边强度"
                  value={vars.borderOpacity}
                  min={0}
                  max={60}
                  unit="%"
                  onChange={(borderOpacity) => update({ borderOpacity })}
                />

                <RangeRow
                  id="custom-highlight-opacity"
                  label="顶部镜面高光"
                  hint="壳体与卡片顶缘 1px 玻璃高光反光强度"
                  value={vars.highlightOpacity}
                  min={0}
                  max={50}
                  unit="%"
                  onChange={(highlightOpacity) => update({ highlightOpacity })}
                />
              </>
            )}

            {/* ================= TAB 4: 强调与语义色 ================= */}
            {activeTab === 'semantic' && (
              <>
                <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                      主强调色 (Accent)
                    </span>
                    <span className="text-xs text-ink-3">开关、滑块发光边、焦点环与活动指示器</span>
                  </span>
                  <ColorHexControl
                    value={vars.accentColor || DEFAULT_THEME_CUSTOM_VARS.accentColor}
                    label="主强调色"
                    presets={THEME_ACCENT_PRESETS}
                    onChange={(accentColor) => update({ accentColor })}
                  />
                </div>

                <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                      成功色 (Success)
                    </span>
                    <span className="text-xs text-ink-3">在线状态、完成提示与健康指标</span>
                  </span>
                  <ColorHexControl
                    value={vars.successColor}
                    label="成功色"
                    presets={SUCCESS_PRESETS}
                    onChange={(successColor) => update({ successColor })}
                  />
                </div>

                <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                      警告色 (Warning)
                    </span>
                    <span className="text-xs text-ink-3">提醒徽章、待确认状态与中载阈值</span>
                  </span>
                  <ColorHexControl
                    value={vars.warningColor}
                    label="警告色"
                    presets={WARNING_PRESETS}
                    onChange={(warningColor) => update({ warningColor })}
                  />
                </div>

                <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                      危险色 (Danger)
                    </span>
                    <span className="text-xs text-ink-3">删除操作、错误提示与断开告警</span>
                  </span>
                  <ColorHexControl
                    value={vars.dangerColor}
                    label="危险色"
                    presets={DANGER_PRESETS}
                    onChange={(dangerColor) => update({ dangerColor })}
                  />
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default ThemeCustomPanel
