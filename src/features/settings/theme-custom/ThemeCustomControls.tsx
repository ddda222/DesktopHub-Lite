/**
 * 自定义主题面板共享紧凑控件（零长篇科普、严格沿用 settings.css 视觉基线）。
 */
import { useEffect, useState, type CSSProperties } from 'react'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import {
  THEME_PARAM_REGISTRY,
  buildAdvancedGradientCss,
  normalizeHex,
  type ThemeCustomVars,
  type ThemeGradientShape,
  type ThemeGradientSpec,
  type ThemeGradientType,
  type ThemeShadowLayer,
  type ThemeZoneImageFit,
} from '@/lib/themeCustomVars'

export type NumericParamKey = {
  [K in keyof ThemeCustomVars]: ThemeCustomVars[K] extends number ? K : never
}[keyof ThemeCustomVars]

export type HexParamKey = {
  [K in keyof ThemeCustomVars]: ThemeCustomVars[K] extends string ? K : never
}[keyof ThemeCustomVars]

export function progressStyle(value: number, min: number, max: number): CSSProperties {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0
  return { '--range-progress': `${pct}%` } as CSSProperties
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(2)} MB`
}

export interface ColorHexControlProps {
  value: string
  label: string
  presets?: readonly { label: string; color: string }[]
  onChange: (hex: string) => void
}

export function ColorHexControl({ value, label, presets, onChange }: ColorHexControlProps) {
  const safeVal = /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#19191d'
  const [draft, setDraft] = useState(safeVal)

  useEffect(() => {
    setDraft(safeVal)
  }, [safeVal])

  const handleTextChange = (raw: string) => {
    setDraft(raw)
    const trimmed = raw.trim()
    if (/^#?[0-9a-fA-F]{6}$/.test(trimmed)) {
      onChange(normalizeHex(trimmed, safeVal))
    }
  }

  const handleBlur = () => {
    const normalized = normalizeHex(draft, safeVal)
    setDraft(normalized)
    if (normalized !== safeVal) onChange(normalized)
  }

  return (
    <div className="flex items-center gap-1.5 flex-wrap justify-end">
      {presets &&
        presets.map((preset) => {
          const active = safeVal.toLowerCase() === preset.color.toLowerCase()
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
          value={safeVal}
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

export interface RangeRowProps {
  id: string
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  disabled?: boolean
  onChange: (next: number) => void
}

export function RangeRow({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  disabled = false,
  onChange,
}: RangeRowProps) {
  return (
    <div className="set-row relative min-h-[36px] py-1.5 flex items-center justify-between gap-3">
      <label className="set-label text-sm font-medium text-ink whitespace-nowrap" htmlFor={id}>
        {label}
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
          disabled={disabled}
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

export interface RegistryRangeRowProps {
  paramKey: NumericParamKey
  label?: string
  value: number
  minOverride?: number
  onChange: (next: number) => void
}

export function RegistryRangeRow({
  paramKey,
  label,
  value,
  minOverride,
  onChange,
}: RegistryRangeRowProps) {
  const meta = THEME_PARAM_REGISTRY[paramKey]
  const [rawMin, max] = meta.range ?? [0, 100]
  const min = minOverride !== undefined ? Math.max(rawMin, minOverride) : rawMin
  const clamped = Math.max(min, Math.min(max, value))
  return (
    <RangeRow
      id={`theme-param-${paramKey}`}
      label={label ?? meta.label}
      value={clamped}
      min={min}
      max={max}
      step={meta.step ?? 1}
      unit={meta.unit ?? ''}
      onChange={onChange}
    />
  )
}

export interface ColorRowProps {
  label: string
  value: string
  presets?: readonly { label: string; color: string }[]
  onChange: (hex: string) => void
}

export function ColorRow({ label, value, presets, onChange }: ColorRowProps) {
  return (
    <div className="set-row relative min-h-[38px] py-1.5 flex items-center justify-between gap-3">
      <span className="set-label text-sm font-medium text-ink whitespace-nowrap">{label}</span>
      <ColorHexControl value={value} label={label} presets={presets} onChange={onChange} />
    </div>
  )
}

export interface AutoColorRowProps {
  label: string
  value: string
  fallbackHex: string
  allowTransparent?: boolean
  onChange: (next: string) => void
}

/** 支持「自动 / 透明 / 自定义色值」的紧凑颜色行。 */
export function AutoColorRow({
  label,
  value,
  fallbackHex,
  allowTransparent = false,
  onChange,
}: AutoColorRowProps) {
  const isAuto = value === 'auto'
  const isTransparent = value === 'transparent'
  return (
    <div className="set-row relative min-h-[38px] py-1.5 flex items-center justify-between gap-2 flex-wrap">
      <span className="set-label text-sm font-medium text-ink whitespace-nowrap">{label}</span>
      <div className="flex items-center gap-1.5 flex-wrap justify-end">
        <button
          type="button"
          onClick={() => onChange('auto')}
          className={`px-2 py-0.5 rounded-chip border text-xs cursor-pointer transition-colors ${
            isAuto
              ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink font-semibold'
              : 'border-line bg-[var(--well-bg)] text-ink-2 hover:bg-[var(--hover)]'
          }`}
        >
          自动
        </button>
        {allowTransparent && (
          <button
            type="button"
            onClick={() => onChange('transparent')}
            className={`px-2 py-0.5 rounded-chip border text-xs cursor-pointer transition-colors ${
              isTransparent
                ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink font-semibold'
                : 'border-line bg-[var(--well-bg)] text-ink-2 hover:bg-[var(--hover)]'
            }`}
          >
            透明
          </button>
        )}
        <ColorHexControl
          value={isAuto || isTransparent ? fallbackHex : value}
          label={label}
          onChange={onChange}
        />
      </div>
    </div>
  )
}

export interface ColorOpacityRowProps {
  label: string
  colorKey: HexParamKey
  opacityKey: NumericParamKey
  colorValue: string
  opacityValue: number
  minOverride?: number
  presets?: readonly { label: string; color: string }[]
  onColorChange: (hex: string) => void
  onOpacityChange: (val: number) => void
}

export function ColorOpacityRow({
  label,
  opacityKey,
  colorValue,
  opacityValue,
  minOverride,
  presets,
  onColorChange,
  onOpacityChange,
}: ColorOpacityRowProps) {
  const meta = THEME_PARAM_REGISTRY[opacityKey]
  const [rawMin, max] = meta.range ?? [0, 100]
  const min = minOverride !== undefined ? Math.max(rawMin, minOverride) : rawMin
  const step = meta.step ?? 1
  const unit = meta.unit ?? '%'
  const id = `theme-param-${opacityKey}`
  const clamped = Math.max(min, Math.min(max, opacityValue))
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
            value={clamped}
            style={progressStyle(clamped, min, max)}
            onChange={(e) => onOpacityChange(Number(e.target.value))}
          />
          <span className="mono-val font-mono text-xs tabular-nums text-ink-2 min-w-[46px] text-right">
            {clamped}
            {unit}
          </span>
        </div>
      </div>
    </div>
  )
}

const GRADIENT_TYPE_OPTIONS: SegmentedOption<ThemeGradientType>[] = [
  { value: 'linear', label: '线性' },
  { value: 'radial', label: '径向' },
  { value: 'conic', label: '锥形' },
  { value: 'mesh', label: '网格' },
]

const GRADIENT_SHAPE_OPTIONS: SegmentedOption<ThemeGradientShape>[] = [
  { value: 'ellipse', label: '椭圆' },
  { value: 'circle', label: '正圆' },
]

export interface GradientEditorProps {
  idPrefix: string
  spec: ThemeGradientSpec
  onChange: (next: ThemeGradientSpec) => void
}

/** 高级渐变编辑器（支持线性 / 径向 / 锥形 / 网格与 2–6 个色标）。 */
export function GradientEditor({ idPrefix, spec, onChange }: GradientEditorProps) {
  const updateStop = (idx: number, patch: Partial<ThemeGradientSpec['stops'][number]>) => {
    const stops = spec.stops.map((s, i) => (i === idx ? { ...s, ...patch } : s))
    onChange({ ...spec, stops })
  }
  const addStop = () => {
    if (spec.stops.length >= 6) return
    const last = spec.stops[spec.stops.length - 1]
    onChange({
      ...spec,
      stops: [...spec.stops, { color: last?.color ?? '#2a2a31', alpha: last?.alpha ?? 96, pos: 100 }],
    })
  }
  const removeStop = (idx: number) => {
    if (spec.stops.length <= 2) return
    onChange({ ...spec, stops: spec.stops.filter((_, i) => i !== idx) })
  }

  return (
    <div className="flex flex-col gap-1.5 py-1.5">
      <div
        className="h-7 w-full rounded-tile border border-line"
        style={{ background: buildAdvancedGradientCss(spec) }}
        aria-label="高级渐变预览"
      />
      <div className="set-row min-h-[36px] flex items-center justify-between gap-2">
        <span className="text-xs text-ink-2">渐变类型</span>
        <SegmentedControl
          value={spec.type}
          options={GRADIENT_TYPE_OPTIONS}
          name={`${idPrefix}-grad-type`}
          label="渐变类型"
          onChange={(type) => onChange({ ...spec, type })}
        />
      </div>
      {(spec.type === 'linear' || spec.type === 'conic') && (
        <RangeRow
          id={`${idPrefix}-grad-angle`}
          label="角度"
          value={spec.angle}
          min={0}
          max={360}
          unit="°"
          onChange={(angle) => onChange({ ...spec, angle })}
        />
      )}
      {(spec.type === 'radial' || spec.type === 'conic') && (
        <>
          {spec.type === 'radial' && (
            <div className="set-row min-h-[36px] flex items-center justify-between gap-2">
              <span className="text-xs text-ink-2">扩散形状</span>
              <SegmentedControl
                value={spec.shape}
                options={GRADIENT_SHAPE_OPTIONS}
                name={`${idPrefix}-grad-shape`}
                label="扩散形状"
                onChange={(shape) => onChange({ ...spec, shape })}
              />
            </div>
          )}
          <RangeRow
            id={`${idPrefix}-grad-cx`}
            label="中心 X"
            value={spec.cx}
            min={0}
            max={100}
            unit="%"
            onChange={(cx) => onChange({ ...spec, cx })}
          />
          <RangeRow
            id={`${idPrefix}-grad-cy`}
            label="中心 Y"
            value={spec.cy}
            min={0}
            max={100}
            unit="%"
            onChange={(cy) => onChange({ ...spec, cy })}
          />
        </>
      )}
      <div className="flex flex-col gap-1.5 pt-1">
        <div className="flex items-center justify-between">
          <span className="text-xs text-ink-2">色标（{spec.stops.length}/6）</span>
          <button
            type="button"
            disabled={spec.stops.length >= 6}
            onClick={addStop}
            className="text-xs px-2 py-0.5 rounded-chip border border-line bg-[var(--well-bg)] text-ink-2 hover:text-ink hover:bg-[var(--hover)] cursor-pointer disabled:opacity-40"
          >
            添加色标
          </button>
        </div>
        {spec.stops.map((stop, idx) => (
          <div
            key={`${idPrefix}-stop-${idx}`}
            className="p-1.5 rounded-chip border border-line bg-[var(--well-bg)] flex flex-col gap-1"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono text-ink-3">#{idx + 1}</span>
              <ColorHexControl
                value={stop.color}
                label={`色标 ${idx + 1}`}
                onChange={(color) => updateStop(idx, { color })}
              />
              {spec.stops.length > 2 && (
                <button
                  type="button"
                  aria-label={`移除色标 ${idx + 1}`}
                  onClick={() => removeStop(idx)}
                  className="text-xs px-1.5 py-0.5 rounded border border-line text-ink-3 hover:text-[var(--danger-text)] cursor-pointer"
                >
                  ×
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-ink-3">
                <span>位置</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={stop.pos}
                  className="flex-1 min-w-0"
                  onChange={(e) => updateStop(idx, { pos: Number(e.target.value) })}
                />
                <span className="font-mono w-7 text-right tabular-nums">{stop.pos}%</span>
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-ink-3">
                <span>不透</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={stop.alpha}
                  className="flex-1 min-w-0"
                  onChange={(e) => updateStop(idx, { alpha: Number(e.target.value) })}
                />
                <span className="font-mono w-7 text-right tabular-nums">{stop.alpha}%</span>
              </label>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export const ZONE_FIT_OPTIONS: SegmentedOption<ThemeZoneImageFit>[] = [
  { value: 'cover', label: '铺满' },
  { value: 'contain', label: '完整' },
  { value: 'tile', label: '平铺' },
  { value: 'stretch', label: '拉伸' },
]

export interface ShadowLayerEditorProps {
  idPrefix: string
  layers: ThemeShadowLayer[]
  onChange: (next: ThemeShadowLayer[]) => void
}

/** 0–3 层阴影编辑器。 */
export function ShadowLayerEditor({ idPrefix, layers, onChange }: ShadowLayerEditorProps) {
  const updateLayer = (idx: number, patch: Partial<ThemeShadowLayer>) => {
    onChange(layers.map((l, i) => (i === idx ? { ...l, ...patch } : l)))
  }
  const addLayer = () => {
    if (layers.length >= 3) return
    onChange([
      ...layers,
      { enabled: true, x: 0, y: 8, blur: 24, spread: 0, color: '#000000', opacity: 38, inset: false },
    ])
  }
  const removeLayer = (idx: number) => {
    onChange(layers.filter((_, i) => i !== idx))
  }

  return (
    <div className="flex flex-col gap-1.5 py-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs text-ink-2">阴影层（{layers.length}/3）</span>
        <button
          type="button"
          disabled={layers.length >= 3}
          onClick={addLayer}
          className="text-xs px-2 py-0.5 rounded-chip border border-line bg-[var(--well-bg)] text-ink-2 hover:text-ink hover:bg-[var(--hover)] cursor-pointer disabled:opacity-40"
        >
          新增层
        </button>
      </div>
      {layers.map((layer, idx) => (
        <div
          key={`${idPrefix}-sh-${idx}`}
          className="p-2 rounded-chip border border-line bg-[var(--well-bg)] flex flex-col gap-1"
        >
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-ink">
              <input
                type="checkbox"
                checked={layer.enabled}
                onChange={(e) => updateLayer(idx, { enabled: e.target.checked })}
              />
              <span>第 {idx + 1} 层</span>
            </label>
            <label className="inline-flex items-center gap-1 text-xs text-ink-2">
              <input
                type="checkbox"
                checked={Boolean(layer.inset)}
                onChange={(e) => updateLayer(idx, { inset: e.target.checked })}
              />
              <span>内阴影</span>
            </label>
            <ColorHexControl
              value={layer.color}
              label={`阴影层 ${idx + 1} 颜色`}
              onChange={(color) => updateLayer(idx, { color })}
            />
            <button
              type="button"
              aria-label={`删除阴影层 ${idx + 1}`}
              onClick={() => removeLayer(idx)}
              className="text-xs px-1.5 py-0.5 rounded border border-line text-ink-3 hover:text-[var(--danger-text)] cursor-pointer"
            >
              ×
            </button>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1">
            <label className="flex items-center gap-1 text-[11px] text-ink-3">
              <span className="w-5">X</span>
              <input type="range" min={-24} max={24} value={layer.x} className="flex-1 min-w-0" onChange={(e) => updateLayer(idx, { x: Number(e.target.value) })} />
              <span className="font-mono w-7 text-right">{layer.x}</span>
            </label>
            <label className="flex items-center gap-1 text-[11px] text-ink-3">
              <span className="w-5">Y</span>
              <input type="range" min={-24} max={48} value={layer.y} className="flex-1 min-w-0" onChange={(e) => updateLayer(idx, { y: Number(e.target.value) })} />
              <span className="font-mono w-7 text-right">{layer.y}</span>
            </label>
            <label className="flex items-center gap-1 text-[11px] text-ink-3">
              <span className="w-5">糊</span>
              <input type="range" min={0} max={80} value={layer.blur} className="flex-1 min-w-0" onChange={(e) => updateLayer(idx, { blur: Number(e.target.value) })} />
              <span className="font-mono w-7 text-right">{layer.blur}</span>
            </label>
            <label className="flex items-center gap-1 text-[11px] text-ink-3">
              <span className="w-5">扩</span>
              <input type="range" min={-12} max={24} value={layer.spread} className="flex-1 min-w-0" onChange={(e) => updateLayer(idx, { spread: Number(e.target.value) })} />
              <span className="font-mono w-7 text-right">{layer.spread}</span>
            </label>
          </div>
          <label className="flex items-center gap-1.5 text-[11px] text-ink-3">
            <span>透明</span>
            <input type="range" min={0} max={100} value={layer.opacity} className="flex-1 min-w-0" onChange={(e) => updateLayer(idx, { opacity: Number(e.target.value) })} />
            <span className="font-mono w-8 text-right">{layer.opacity}%</span>
          </label>
        </div>
      ))}
    </div>
  )
}
