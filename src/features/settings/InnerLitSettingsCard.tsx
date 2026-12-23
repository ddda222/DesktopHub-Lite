/**
 * 流光内照（Lumina）第三主题实时调参卡片：
 * - 6 套表面材质预设（默认烟熏磨砂 smoked-frost，自动联动深/浅基调）
 * - 点亮方式：常开（always）/ 悬停点亮（hover）
 * - 6 套预设撞色与外部点阵公式（Lagoon / Aurora / Halo / Spark / Frost / Citrus）
 * - 5 项核心参数滑块（Intensity / Hue width / Dot reach / Flow / Text guard）+ 条件显示 Reset
 */
import { useEffect, useState } from 'react'
import {
  INNER_LIT_PALETTES,
  INNER_LIT_SURFACES,
  isInnerLitSlidersModified,
  loadInnerLitConfig,
  resetInnerLitSliders,
  subscribeInnerLitConfig,
  updateInnerLitConfig,
  type InnerLitConfig,
  type InnerLitTriggerMode,
} from '@/lib/innerLitConfig'

export interface InnerLitSettingsCardProps {
  onTuningInteract?: () => void
}

interface SliderSpec {
  key: 'intensity' | 'hueW' | 'reach' | 'flow' | 'guard'
  label: string
  min: number
  max: number
  unit: string
}

const SLIDER_SPECS: readonly SliderSpec[] = [
  { key: 'intensity', label: '强度', min: 0, max: 100, unit: '%' },
  { key: 'hueW', label: '光宽', min: 20, max: 120, unit: 'px' },
  { key: 'reach', label: '点阵范围', min: 40, max: 260, unit: 'px' },
  { key: 'flow', label: '流速', min: 0, max: 200, unit: '%' },
  { key: 'guard', label: '文字保护', min: 0, max: 100, unit: '%' },
]

const TRIGGER_OPTIONS: readonly { value: InnerLitTriggerMode; label: string }[] = [
  { value: 'always', label: '常开' },
  { value: 'hover', label: '悬停点亮' },
]

export default function InnerLitSettingsCard({ onTuningInteract }: InnerLitSettingsCardProps) {
  const [config, setConfig] = useState<InnerLitConfig>(() => loadInnerLitConfig())

  useEffect(() => subscribeInnerLitConfig(setConfig), [])

  const modified = isInnerLitSlidersModified(config)

  const notifyLock = () => {
    onTuningInteract?.()
  }

  return (
    <div className="set-group flex flex-col gap-2">
      <div className="group-head flex items-center justify-between gap-2 px-1">
        <span className="group-title text-xs font-semibold text-ink-3 tracking-[0.02em]">
          流光内照
        </span>
      </div>

      <div className="lg-glass-card p-2 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-0.5 flex-wrap">
          <span data-keep className="text-sm font-semibold text-ink tracking-[-0.01em]">
            着色器参数
          </span>

          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            {modified && (
              <button
                type="button"
                className="h-[24px] px-2.5 rounded-full border border-line bg-[var(--glass-chip-bg)] text-xs font-medium text-ink cursor-pointer transition-colors hover:bg-[var(--glass-chip-hover-bg)] active:scale-[0.97]"
                onClick={() => {
                  resetInnerLitSliders()
                  notifyLock()
                }}
              >
                Reset
              </button>
            )}
            <button
              type="button"
              className="h-[24px] px-2.5 rounded-full border border-line bg-[var(--glass-chip-bg)] text-xs font-medium text-ink cursor-pointer transition-colors hover:bg-[var(--glass-chip-hover-bg)] active:scale-[0.97]"
              onClick={() => {
                updateInnerLitConfig({ cornerExp: config.cornerExp > 2.1 ? 2.0 : 2.38 })
                notifyLock()
              }}
            >
              {config.cornerExp > 2.1 ? '超椭圆 2.38' : '标准圆角'}
            </button>
          </div>
        </div>

        {/* 烟熏磨砂内嵌片层：承载背景材质、点亮方式、配色与 5 组滑块 */}
        <div className="lumina-acrylic-sheet p-3 flex flex-col gap-3">
          {/* 背景材质（6 套预设，默认烟熏磨砂） */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-ink-2">背景材质</span>
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="背景材质">
              {INNER_LIT_SURFACES.map((surface) => {
                const active = config.surfaceId === surface.id
                return (
                  <button
                    key={surface.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      updateInnerLitConfig({ surfaceId: surface.id })
                      notifyLock()
                    }}
                    className={`flex items-center justify-between gap-1 px-2.5 py-2 rounded-[10px] border text-left cursor-pointer transition-all active:scale-[0.98] ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink font-semibold'
                        : 'border-line bg-[var(--lumina-field-bg)] text-ink-2 hover:bg-[var(--hover)]'
                    }`}
                  >
                    <span className="text-xs truncate">{surface.name}</span>
                    {surface.recommended && (
                      <span className="shrink-0 px-1.5 py-[1px] rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-[9.5px] font-bold leading-tight">
                        推荐
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {/* 点亮方式：常开 / 悬停点亮 */}
          <div className="flex items-center justify-between gap-2 py-2 border-y border-line">
            <span className="text-xs font-semibold text-ink-2">点亮方式</span>
            <div
              className="inline-flex items-center gap-0.5 p-0.5 rounded-full border border-line bg-[var(--well-bg)] shrink-0"
              role="radiogroup"
              aria-label="点亮方式"
            >
              {TRIGGER_OPTIONS.map((opt) => {
                const active = config.triggerMode === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      updateInnerLitConfig({ triggerMode: opt.value })
                      notifyLock()
                    }}
                    className={`h-[24px] px-2.5 rounded-full text-xs font-medium cursor-pointer transition-all ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-text)] font-semibold'
                        : 'bg-transparent text-ink-2 hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* 6 套配色 + 外部点阵公式 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-ink-2">配色与点阵</span>
            <div className="grid grid-cols-3 gap-1.5">
              {INNER_LIT_PALETTES.map((p) => {
                const active = config.paletteId === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      updateInnerLitConfig({ paletteId: p.id })
                      notifyLock()
                    }}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-[10px] border text-left cursor-pointer transition-all active:scale-[0.98] ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink'
                        : 'border-line bg-[var(--lumina-field-bg)] text-ink-2 hover:bg-[var(--hover)]'
                    }`}
                  >
                    <span
                      className="w-4 h-4 rounded-[5px] shrink-0"
                      style={{
                        background: `linear-gradient(135deg, ${p.hueA} 0%, ${p.hueB} 100%)`,
                        boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.22)',
                      }}
                      aria-hidden="true"
                    />
                    <span className="flex flex-col min-w-0 leading-tight">
                      <span className="text-xs font-semibold truncate">{p.name}</span>
                      <span className="text-[10px] text-ink-3 truncate">{p.dotName}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 5 组核心数值滑块 */}
          <div className="grid grid-cols-1 gap-2.5">
            {SLIDER_SPECS.map((spec) => {
              const val = config[spec.key]
              const pct = ((val - spec.min) / (spec.max - spec.min)) * 100
              return (
                <div key={spec.key} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor={`lumina-sl-${spec.key}`} className="font-medium text-ink">
                      {spec.label}
                    </label>
                    <span className="tabular-nums font-semibold text-ink-2 px-1.5 py-0.5 rounded bg-[var(--lumina-field-bg)] min-w-[46px] text-right">
                      {val}
                      {spec.unit}
                    </span>
                  </div>
                  <input
                    id={`lumina-sl-${spec.key}`}
                    type="range"
                    className="lumina-range"
                    min={spec.min}
                    max={spec.max}
                    step={1}
                    value={val}
                    style={{
                      background: `linear-gradient(to right, var(--accent) 0%, var(--accent) ${pct}%, var(--lumina-slider-track) ${pct}%, var(--lumina-slider-track) 100%)`,
                    }}
                    onChange={(e) => {
                      updateInnerLitConfig({ [spec.key]: Number(e.target.value) })
                      notifyLock()
                    }}
                  />
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
