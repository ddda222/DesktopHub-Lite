/**
 * 按钮四类 × 四态解剖与独立阴影定制分组。
 */
import { useState } from 'react'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import {
  THEME_BUTTON_KINDS,
  THEME_BUTTON_KIND_LABELS,
  THEME_BUTTON_STATES,
  THEME_BUTTON_STATE_LABELS,
  buildButtonShadowCss,
  type ThemeButtonKind,
  type ThemeButtonShadowPreset,
  type ThemeButtonShadowSpec,
  type ThemeButtonState,
  type ThemeButtonStateSpec,
  type ThemeCustomV3,
  type ThemeCustomVars,
} from '@/lib/themeCustomVars'
import SettingsDisclosure from '../SettingsDisclosure'
import { AutoColorRow, ColorRow, RangeRow } from './ThemeCustomControls'

const KIND_OPTIONS: SegmentedOption<ThemeButtonKind>[] = THEME_BUTTON_KINDS.map((k) => ({
  value: k,
  label: k === 'ghost' ? '幽灵' : THEME_BUTTON_KIND_LABELS[k].replace('按钮', ''),
}))

const STATE_OPTIONS: SegmentedOption<ThemeButtonState>[] = THEME_BUTTON_STATES.map((s) => ({
  value: s,
  label: THEME_BUTTON_STATE_LABELS[s],
}))

const SHADOW_PRESETS: Array<{ value: ThemeButtonShadowPreset; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'none', label: '无' },
  { value: 'soft', label: '柔和' },
  { value: 'lifted', label: '浮起' },
  { value: 'inset', label: '内凹' },
  { value: 'neon', label: '霓虹' },
  { value: 'custom', label: '自定义' },
]

export interface ThemeButtonsSectionProps {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  onUpdateV3: (next: ThemeCustomV3, immediate?: boolean) => void
}

export function ThemeButtonsSection({ vars, v3, onUpdateV3 }: ThemeButtonsSectionProps) {
  const [kind, setKind] = useState<ThemeButtonKind>('primary')
  const [state, setState] = useState<ThemeButtonState>('rest')
  const spec = v3.buttons.kinds[kind][state]

  const patchButtons = (patch: Partial<ThemeCustomV3['buttons']>) => {
    onUpdateV3({ ...v3, buttons: { ...v3.buttons, ...patch } })
  }

  const patchState = (patch: Partial<ThemeButtonStateSpec>) => {
    onUpdateV3({
      ...v3,
      buttons: {
        ...v3.buttons,
        kinds: {
          ...v3.buttons.kinds,
          [kind]: {
            ...v3.buttons.kinds[kind],
            [state]: { ...spec, ...patch },
          },
        },
      },
    })
  }

  const patchShadow = (patch: Partial<ThemeButtonShadowSpec>) => {
    patchState({ shadow: { ...spec.shadow, ...patch } })
  }

  const previewShadow = buildButtonShadowCss(
    spec.shadow,
    vars.accentColor,
    vars.dangerColor,
    kind,
    vars.highlightColor,
    vars.highlightOpacity / 100
  )

  return (
    <SettingsDisclosure
      title="按钮样式与阴影"
      summary={`描边 ${v3.buttons.borderWidth}px · ${THEME_BUTTON_KIND_LABELS[kind]}`}
    >
      <div className="flex flex-col divide-y divide-line">
        <RangeRow
          id="btn-border-width"
          label="统一描边粗细"
          value={v3.buttons.borderWidth}
          min={0}
          max={2}
          step={0.5}
          unit="px"
          onChange={(borderWidth) => patchButtons({ borderWidth })}
        />
        <RangeRow
          id="btn-radius"
          label="统一圆角"
          value={v3.buttons.radius === 'auto' ? vars.radiusChip : v3.buttons.radius}
          min={0}
          max={24}
          unit="px"
          onChange={(radius) => patchButtons({ radius })}
        />

        <div className="py-2 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <SegmentedControl
              value={kind}
              options={KIND_OPTIONS}
              name="btn-kind-picker"
              label="按钮类型"
              onChange={setKind}
            />
            <SegmentedControl
              value={state}
              options={STATE_OPTIONS}
              name="btn-state-picker"
              label="按钮状态"
              onChange={setState}
            />
          </div>
          <div className="flex items-center justify-center py-2.5 rounded-chip border border-line bg-[var(--well-bg)]">
            <span
              className="px-4 py-1.5 text-xs font-semibold transition-all"
              style={{
                background: `var(--btn-${kind}-${state}-bg)`,
                color: `var(--btn-${kind}-${state}-fg)`,
                border: `${v3.buttons.borderWidth}px solid var(--btn-${kind}-${state}-bd)`,
                borderRadius: `${v3.buttons.radius === 'auto' ? vars.radiusChip : v3.buttons.radius}px`,
                boxShadow: previewShadow,
              }}
            >
              {THEME_BUTTON_KIND_LABELS[kind]} · {THEME_BUTTON_STATE_LABELS[state]}
            </span>
          </div>
        </div>

        <AutoColorRow
          label="底色"
          value={spec.bg}
          fallbackHex={kind === 'danger' ? vars.dangerColor : vars.accentColor}
          allowTransparent
          onChange={(bg) => patchState({ bg })}
        />
        {spec.bg !== 'auto' && spec.bg !== 'transparent' && (
          <RangeRow
            id="btn-bg-opacity"
            label="底色不透明度"
            value={spec.bgOpacity === 'auto' ? 100 : spec.bgOpacity}
            min={0}
            max={100}
            unit="%"
            onChange={(bgOpacity) => patchState({ bgOpacity })}
          />
        )}
        <AutoColorRow
          label="文字色"
          value={spec.fg}
          fallbackHex={vars.textPrimary}
          onChange={(fg) => patchState({ fg })}
        />
        <AutoColorRow
          label="边框色"
          value={spec.border}
          fallbackHex={vars.borderColor}
          allowTransparent
          onChange={(border) => patchState({ border })}
        />
        {spec.border !== 'auto' && spec.border !== 'transparent' && (
          <RangeRow
            id="btn-bd-opacity"
            label="边框不透明度"
            value={spec.borderOpacity === 'auto' ? 100 : spec.borderOpacity}
            min={0}
            max={100}
            unit="%"
            onChange={(borderOpacity) => patchState({ borderOpacity })}
          />
        )}

        <div className="py-2 flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink">按钮阴影</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            {SHADOW_PRESETS.map((p) => {
              const active = spec.shadow.preset === p.value
              return (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => patchShadow({ preset: p.value })}
                  className={`px-2 py-1 rounded-chip border text-xs cursor-pointer transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-weak)] text-ink font-semibold'
                      : 'border-line bg-[var(--well-bg)] text-ink-2 hover:bg-[var(--hover)]'
                  }`}
                >
                  {p.label}
                </button>
              )
            })}
          </div>
        </div>

        {spec.shadow.preset === 'custom' && (
          <>
            <RangeRow
              id="btn-sh-x"
              label="水平偏移 X"
              value={spec.shadow.x}
              min={-16}
              max={16}
              unit="px"
              onChange={(x) => patchShadow({ x })}
            />
            <RangeRow
              id="btn-sh-y"
              label="垂直偏移 Y"
              value={spec.shadow.y}
              min={-16}
              max={16}
              unit="px"
              onChange={(y) => patchShadow({ y })}
            />
            <RangeRow
              id="btn-sh-blur"
              label="模糊半径"
              value={spec.shadow.blur}
              min={0}
              max={32}
              unit="px"
              onChange={(blur) => patchShadow({ blur })}
            />
            <RangeRow
              id="btn-sh-spread"
              label="扩散范围"
              value={spec.shadow.spread}
              min={-8}
              max={16}
              unit="px"
              onChange={(spread) => patchShadow({ spread })}
            />
            <ColorRow
              label="阴影颜色"
              value={spec.shadow.color}
              onChange={(color) => patchShadow({ color })}
            />
            <RangeRow
              id="btn-sh-op"
              label="阴影透明度"
              value={spec.shadow.opacity}
              min={0}
              max={100}
              unit="%"
              onChange={(opacity) => patchShadow({ opacity })}
            />
            <div className="set-row min-h-[36px] py-1.5 flex items-center justify-between">
              <span className="text-sm font-medium text-ink">内阴影模式</span>
              <input
                type="checkbox"
                checked={Boolean(spec.shadow.inset)}
                onChange={(e) => patchShadow({ inset: e.target.checked })}
              />
            </div>
          </>
        )}
      </div>
    </SettingsDisclosure>
  )
}
