/**
 * 按钮四类 × 四态解剖与独立阴影定制分组。
 */
import { useState } from 'react'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import UiButton from '@/components/UiButton'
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
  label:
    k === 'ghost'
      ? '幽灵'
      : k === 'verb'
        ? '动词'
        : k === 'icon'
          ? '图标'
          : THEME_BUTTON_KIND_LABELS[k].replace('按钮', ''),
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
          value={v3.buttons.radius === 'auto' ? vars.radiusChip : Math.min(48, v3.buttons.radius)}
          min={0}
          max={48}
          unit="px"
          onChange={(radius) => patchButtons({ radius })}
        />
        <AutoColorRow
          label="激活态底色"
          value={v3.buttons.activeBg}
          fallbackHex={vars.accentColor}
          allowTransparent
          onChange={(activeBg) => patchButtons({ activeBg })}
        />
        <AutoColorRow
          label="激活态字色"
          value={v3.buttons.activeFg}
          fallbackHex={vars.textPrimary}
          onChange={(activeFg) => patchButtons({ activeFg })}
        />
        <AutoColorRow
          label="镜面微光色"
          value={v3.buttons.specularColor}
          fallbackHex={vars.highlightColor}
          onChange={(specularColor) => patchButtons({ specularColor })}
        />
        <AutoColorRow
          label="长按填充色"
          value={v3.buttons.holdFillColor}
          fallbackHex={vars.dangerColor}
          onChange={(holdFillColor) => patchButtons({ holdFillColor })}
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
          <div className="flex items-center justify-center py-2.5 rounded-control border border-line bg-[var(--well-bg)]">
            <span
              className="px-4 py-1.5 text-xs font-semibold transition-[background-color,border-color,color,box-shadow,border-radius] duration-150"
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
                <UiButton
                  key={p.value}
                  variant="secondary"
                  size="sm"
                  active={active}
                  aria-pressed={active}
                  onClick={() => patchShadow({ preset: p.value })}
                >
                  {p.label}
                </UiButton>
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

        <div className="py-2 flex items-center justify-between gap-2 flex-wrap">
          <span className="text-sm font-medium text-ink">按钮文字阴影</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            <UiButton
              variant="secondary"
              size="sm"
              active={spec.textShadow === 'auto'}
              aria-pressed={spec.textShadow === 'auto'}
              onClick={() => patchState({ textShadow: 'auto' })}
            >
              跟随
            </UiButton>
            <UiButton
              variant="secondary"
              size="sm"
              active={spec.textShadow === 'none'}
              aria-pressed={spec.textShadow === 'none'}
              onClick={() => patchState({ textShadow: 'none' })}
            >
              关闭
            </UiButton>
            <UiButton
              variant="secondary"
              size="sm"
              active={typeof spec.textShadow === 'object' || (typeof spec.textShadow === 'string' && spec.textShadow !== 'auto' && spec.textShadow !== 'none')}
              onClick={() =>
                patchState({
                  textShadow:
                    typeof spec.textShadow === 'object'
                      ? spec.textShadow
                      : { x: 0, y: 1, blur: 2, color: '#000000', opacity: 50 },
                })
              }
            >
              自定义
            </UiButton>
          </div>
        </div>
        {typeof spec.textShadow === 'object' && (
          <>
            <RangeRow
              id="btn-tsh-y"
              label="文字阴影 Y"
              value={spec.textShadow.y}
              min={-4}
              max={4}
              unit="px"
              onChange={(y) => patchState({ textShadow: { ...(spec.textShadow as { x: number; y: number; blur: number; color: string; opacity: number }), y } })}
            />
            <RangeRow
              id="btn-tsh-blur"
              label="文字阴影模糊"
              value={spec.textShadow.blur}
              min={0}
              max={16}
              unit="px"
              onChange={(blur) => patchState({ textShadow: { ...(spec.textShadow as { x: number; y: number; blur: number; color: string; opacity: number }), blur } })}
            />
            <ColorRow
              label="文字阴影色"
              value={spec.textShadow.color}
              onChange={(color) => patchState({ textShadow: { ...(spec.textShadow as { x: number; y: number; blur: number; color: string; opacity: number }), color } })}
            />
            <RangeRow
              id="btn-tsh-op"
              label="文字阴影透明"
              value={spec.textShadow.opacity}
              min={0}
              max={100}
              unit="%"
              onChange={(opacity) => patchState({ textShadow: { ...(spec.textShadow as { x: number; y: number; blur: number; color: string; opacity: number }), opacity } })}
            />
          </>
        )}
      </div>
    </SettingsDisclosure>
  )
}
