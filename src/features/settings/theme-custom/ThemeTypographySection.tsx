/**
 * 文字、字体栈与文字阴影专项分组（含压底防糊字、微浮雕、柔和发光与自定义三层阴影）。
 */
import MotionSwitch from '@/components/MotionSwitch'
import {
  FONT_MONO_OPTIONS,
  FONT_SANS_OPTIONS,
  THEME_TEXT_PRESETS,
  buildTextShadowSet,
  type ThemeCustomV3,
  type ThemeCustomVars,
  type ThemeFontMonoId,
  type ThemeFontSansId,
  type ThemeTextShadowLayer,
  type ThemeTextShadowPreset,
} from '@/lib/themeCustomVars'
import SettingsDisclosure from '../SettingsDisclosure'
import { AutoColorRow, ColorRow, RangeRow } from './ThemeCustomControls'

const TEXT_SHADOW_PRESETS: Array<{ value: ThemeTextShadowPreset; label: string }> = [
  { value: 'none', label: '关闭' },
  { value: 'legible', label: '压底防糊字' },
  { value: 'emboss', label: '微浮雕' },
  { value: 'glow', label: '柔和发光' },
  { value: 'custom', label: '自定义' },
]

function TextShadowLayerControls({
  idPrefix,
  title,
  layer,
  onChange,
}: {
  idPrefix: string
  title: string
  layer: ThemeTextShadowLayer
  onChange: (next: ThemeTextShadowLayer) => void
}) {
  return (
    <div className="p-2 rounded-chip border border-line bg-[var(--well-bg)] flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">{title}</span>
      </div>
      <RangeRow
        id={`${idPrefix}-x`}
        label="偏移 X"
        value={layer.x}
        min={-4}
        max={4}
        unit="px"
        onChange={(x) => onChange({ ...layer, x })}
      />
      <RangeRow
        id={`${idPrefix}-y`}
        label="偏移 Y"
        value={layer.y}
        min={-4}
        max={4}
        unit="px"
        onChange={(y) => onChange({ ...layer, y })}
      />
      <RangeRow
        id={`${idPrefix}-blur`}
        label="模糊"
        value={layer.blur}
        min={0}
        max={16}
        unit="px"
        onChange={(blur) => onChange({ ...layer, blur })}
      />
      <ColorRow
        label="阴影色"
        value={layer.color}
        onChange={(color) => onChange({ ...layer, color })}
      />
      <RangeRow
        id={`${idPrefix}-op`}
        label="透明度"
        value={layer.opacity}
        min={0}
        max={100}
        unit="%"
        onChange={(opacity) => onChange({ ...layer, opacity })}
      />
    </div>
  )
}

export interface ThemeTypographySectionProps {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  onUpdateVars: (patch: Partial<ThemeCustomVars>) => void
  onUpdateV3: (next: ThemeCustomV3, immediate?: boolean) => void
}

export function ThemeTypographySection({
  vars,
  v3,
  onUpdateVars,
  onUpdateV3,
}: ThemeTypographySectionProps) {
  const typo = v3.typography
  const ts = typo.textShadow
  const patchTypo = (patch: Partial<ThemeCustomV3['typography']>) => {
    onUpdateV3({ ...v3, typography: { ...typo, ...patch } })
  }
  const patchTs = (patch: Partial<ThemeCustomV3['typography']['textShadow']>) => {
    patchTypo({ textShadow: { ...ts, ...patch } })
  }

  const shadowSet = buildTextShadowSet(ts, vars.accentColor)
  const presetLabel =
    TEXT_SHADOW_PRESETS.find((p) => p.value === ts.preset)?.label ?? '关闭'

  return (
    <SettingsDisclosure
      title="文字与阴影"
      summary={`${vars.textPrimary.toUpperCase()} · 阴影${presetLabel}`}
    >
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
                    onUpdateVars({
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
          onChange={(textPrimary) => onUpdateVars({ textPrimary })}
        />
        <ColorRow
          label="次文字"
          value={vars.textSecondary}
          onChange={(textSecondary) => onUpdateVars({ textSecondary })}
        />
        <ColorRow
          label="弱提示文字"
          value={vars.textTertiary}
          onChange={(textTertiary) => onUpdateVars({ textTertiary })}
        />
        <AutoColorRow
          label="强调色反白字"
          value={typo.textOnAccent}
          fallbackHex="#141417"
          onChange={(textOnAccent) => patchTypo({ textOnAccent })}
        />
        <AutoColorRow
          label="链接文字色"
          value={typo.textLink}
          fallbackHex={vars.accentColor}
          onChange={(textLink) => patchTypo({ textLink })}
        />

        {/* 字体栈与字重 */}
        <div className="py-2 flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink">正文字体</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            {FONT_SANS_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchTypo({ fontSans: opt.id as ThemeFontSansId })}
                className={`px-2 py-1 rounded-chip border text-xs cursor-pointer transition-colors ${
                  typo.fontSans === opt.id
                    ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink font-semibold'
                    : 'border-line bg-[var(--well-bg)] text-ink-2 hover:bg-[var(--hover)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {typo.fontSans === 'custom' && (
            <input
              type="text"
              value={typo.fontSansCustom}
              maxLength={120}
              placeholder="例如：HarmonyOS Sans SC"
              aria-label="自定义正文字体"
              onChange={(e) => patchTypo({ fontSansCustom: e.target.value })}
              className="h-[28px] px-2.5 rounded-chip border border-line bg-[var(--well-bg)] text-xs text-ink outline-none focus-visible:border-[var(--accent)]"
            />
          )}
        </div>
        <div className="py-2 flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink">等宽字体</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            {FONT_MONO_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchTypo({ fontMono: opt.id as ThemeFontMonoId })}
                className={`px-2 py-1 rounded-chip border text-xs cursor-pointer transition-colors ${
                  typo.fontMono === opt.id
                    ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink font-semibold'
                    : 'border-line bg-[var(--well-bg)] text-ink-2 hover:bg-[var(--hover)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <RangeRow
          id="typo-fw-base"
          label="基础字重"
          value={typo.fontWeightBase}
          min={300}
          max={600}
          step={100}
          onChange={(fontWeightBase) => patchTypo({ fontWeightBase })}
        />
        <RangeRow
          id="typo-fw-strong"
          label="加粗字重"
          value={typo.fontWeightStrong}
          min={500}
          max={800}
          step={100}
          onChange={(fontWeightStrong) => patchTypo({ fontWeightStrong })}
        />
        <RangeRow
          id="typo-tracking"
          label="字间距"
          value={typo.letterSpacing}
          min={-2}
          max={6}
          step={0.5}
          unit="×0.01em"
          onChange={(letterSpacing) => patchTypo({ letterSpacing })}
        />
        <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between">
          <span className="text-sm font-medium text-ink">等宽数字</span>
          <MotionSwitch
            checked={typo.numericTabular}
            label="等宽数字"
            onToggle={() => patchTypo({ numericTabular: !typo.numericTabular })}
          />
        </div>

        {/* 文字阴影专项 */}
        <div className="py-2 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-sm font-semibold text-ink">文字阴影</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {TEXT_SHADOW_PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => patchTs({ preset: p.value })}
                  className={`px-2 py-1 rounded-chip border text-xs cursor-pointer transition-colors ${
                    ts.preset === p.value
                      ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink font-semibold'
                      : 'border-line bg-[var(--well-bg)] text-ink-2 hover:bg-[var(--hover)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-chip border border-line bg-[var(--well-bg)]">
            <span
              className="text-sm font-semibold text-ink"
              style={{ textShadow: shadowSet.heading }}
            >
              标题预览
            </span>
            <span className="text-xs text-ink-2" style={{ textShadow: shadowSet.body }}>
              正文标签预览
            </span>
            <span
              className="font-mono text-xs tabular-nums text-ink"
              style={{ textShadow: shadowSet.metric }}
            >
              12:34 · 98%
            </span>
          </div>

          {ts.preset === 'custom' && (
            <div className="flex flex-col gap-2">
              <TextShadowLayerControls
                idPrefix="ts-body"
                title="正文 / 常规标签"
                layer={ts.body}
                onChange={(body) => patchTs({ body })}
              />
              <div className="flex items-center justify-between px-1">
                <span className="text-xs text-ink-2">标题与正文同步</span>
                <MotionSwitch
                  checked={ts.headingSync}
                  label="标题文字阴影同步正文"
                  onToggle={() => patchTs({ headingSync: !ts.headingSync })}
                />
              </div>
              {!ts.headingSync && (
                <TextShadowLayerControls
                  idPrefix="ts-heading"
                  title="标题 / 重点文字"
                  layer={ts.heading}
                  onChange={(heading) => patchTs({ heading })}
                />
              )}
              <div className="flex items-center justify-between px-1">
                <span className="text-xs text-ink-2">数值与正文同步</span>
                <MotionSwitch
                  checked={ts.metricSync}
                  label="数值文字阴影同步正文"
                  onToggle={() => patchTs({ metricSync: !ts.metricSync })}
                />
              </div>
              {!ts.metricSync && (
                <TextShadowLayerControls
                  idPrefix="ts-metric"
                  title="数值 / 读数"
                  layer={ts.metric}
                  onChange={(metric) => patchTs({ metric })}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </SettingsDisclosure>
  )
}
