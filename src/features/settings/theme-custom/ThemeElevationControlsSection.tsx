/**
 * 立体层次进阶、全控件滚动条与图标图表定制分组。
 */
import MotionSwitch from '@/components/MotionSwitch'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import {
  DEFAULT_EXPENSE_CHART_COLORS,
  DEFAULT_GRAPHITE_CHART_RAMP,
  THEME_CATEGORY_IDS,
  THEME_CATEGORY_META,
  type ThemeCustomV3,
  type ThemeCustomVars,
} from '@/lib/themeCustomVars'
import SettingsDisclosure from '../SettingsDisclosure'
import { AutoColorRow, ColorHexControl, RangeRow, ShadowLayerEditor } from './ThemeCustomControls'

const CARD_STYLE_OPTIONS: SegmentedOption<'solid' | 'dashed' | 'dotted' | 'double' | 'none'>[] = [
  { value: 'solid', label: '实线' },
  { value: 'dashed', label: '虚线' },
  { value: 'dotted', label: '点线' },
  { value: 'double', label: '双线' },
  { value: 'none', label: '无' },
]

const CAT_SCOPE_OPTIONS: SegmentedOption<'off' | 'icon' | 'icon+selected'>[] = [
  { value: 'off', label: '关闭' },
  { value: 'icon', label: '仅图标' },
  { value: 'icon+selected', label: '图标+选中' },
]

const CHART_MODE_OPTIONS: SegmentedOption<'semantic' | 'accent-ramp' | 'custom'>[] = [
  { value: 'semantic', label: '语义色' },
  { value: 'accent-ramp', label: '强调阶梯' },
  { value: 'custom', label: '自定义' },
]

const EXPENSE_CHART_LABELS = [
  '餐饮',
  '交通',
  '购物',
  '数码',
  '缴费',
  '娱乐',
  '医疗',
  '转账',
  '其他',
  '未分类',
] as const

export interface ThemeControlsIconsSectionProps {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  onUpdateV3: (next: ThemeCustomV3, immediate?: boolean) => void
}

/** 立体层次进阶字段（嵌入「表面与阴影」分组内）。 */
export function ThemeElevationFields({ vars, v3, onUpdateV3 }: ThemeControlsIconsSectionProps) {
  const elev = v3.elevation
  const patchElev = (patch: Partial<ThemeCustomV3['elevation']>) => {
    onUpdateV3({ ...v3, elevation: { ...elev, ...patch } })
  }

  return (
    <>
      <RangeRow
        id="elev-shell-bw"
        label="外壳描边粗细"
        value={elev.shellBorderWidth}
        min={0}
        max={2}
        step={0.5}
        unit="px"
        onChange={(shellBorderWidth) => patchElev({ shellBorderWidth })}
      />
      <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-ink">外壳线型</span>
        <SegmentedControl
          value={elev.shellBorderStyle}
          options={CARD_STYLE_OPTIONS}
          name="elev-shell-style"
          label="外壳线型"
          onChange={(shellBorderStyle) => patchElev({ shellBorderStyle })}
        />
      </div>
      <RangeRow
        id="elev-card-bw"
        label="卡片描边粗细"
        value={elev.cardBorderWidth}
        min={0}
        max={2}
        step={0.5}
        unit="px"
        onChange={(cardBorderWidth) => patchElev({ cardBorderWidth })}
      />
      <AutoColorRow
        label="卡片边框色"
        value={v3.borders.card.color}
        fallbackHex={vars.borderColor}
        allowTransparent
        onChange={(color) =>
          onUpdateV3({ ...v3, borders: { ...v3.borders, card: { ...v3.borders.card, color } } })
        }
      />
      <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-ink">卡片线型</span>
        <SegmentedControl
          value={elev.cardBorderStyle}
          options={CARD_STYLE_OPTIONS}
          name="elev-card-style"
          label="卡片线型"
          onChange={(cardBorderStyle) => patchElev({ cardBorderStyle })}
        />
      </div>
      <RangeRow
        id="elev-top-sheen"
        label="顶缘高光强度"
        value={elev.topSheenOpacity === 'auto' ? vars.highlightOpacity : elev.topSheenOpacity}
        min={0}
        max={50}
        unit="%"
        onChange={(topSheenOpacity) => patchElev({ topSheenOpacity })}
      />
      <AutoColorRow
        label="内发光颜色"
        value={elev.innerGlowColor}
        fallbackHex={vars.accentColor}
        onChange={(innerGlowColor) => patchElev({ innerGlowColor })}
      />
      <RangeRow
        id="elev-ig-size"
        label="内发光范围"
        value={elev.innerGlowSize}
        min={0}
        max={24}
        unit="px"
        onChange={(innerGlowSize) => patchElev({ innerGlowSize })}
      />
      <RangeRow
        id="elev-ig-op"
        label="内发光透明度"
        value={elev.innerGlowOpacity}
        min={0}
        max={60}
        unit="%"
        onChange={(innerGlowOpacity) => patchElev({ innerGlowOpacity })}
      />
      <RangeRow
        id="elev-sheet-inset"
        label="内衬片内距"
        value={elev.sheetInset}
        min={0}
        max={12}
        unit="px"
        onChange={(sheetInset) => patchElev({ sheetInset })}
      />
      {elev.sheetInset > 0 && (
        <>
          <AutoColorRow
            label="内衬片底色"
            value={elev.sheetColor}
            fallbackHex={vars.cardColor}
            onChange={(sheetColor) => patchElev({ sheetColor })}
          />
          <RangeRow
            id="elev-sheet-op"
            label="内衬片不透明度"
            value={elev.sheetOpacity}
            min={0}
            max={100}
            unit="%"
            onChange={(sheetOpacity) => patchElev({ sheetOpacity })}
          />
        </>
      )}
      <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between">
        <span className="text-sm font-medium text-ink">外壳多层阴影</span>
        <MotionSwitch
          checked={elev.shellShadowCustom}
          label="外壳多层阴影"
          onToggle={() => patchElev({ shellShadowCustom: !elev.shellShadowCustom })}
        />
      </div>
      {elev.shellShadowCustom && (
        <ShadowLayerEditor
          idPrefix="elev-shell"
          layers={elev.shellShadowLayers}
          onChange={(shellShadowLayers) => patchElev({ shellShadowLayers })}
        />
      )}
      <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between">
        <span className="text-sm font-medium text-ink">卡片多层阴影</span>
        <MotionSwitch
          checked={elev.cardShadowCustom}
          label="卡片多层阴影"
          onToggle={() => patchElev({ cardShadowCustom: !elev.cardShadowCustom })}
        />
      </div>
      {elev.cardShadowCustom && (
        <ShadowLayerEditor
          idPrefix="elev-card"
          layers={elev.cardShadowLayers}
          onChange={(cardShadowLayers) => patchElev({ cardShadowLayers })}
        />
      )}
      <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between">
        <span className="text-sm font-medium text-ink">弹层多层阴影</span>
        <MotionSwitch
          checked={elev.popShadowCustom}
          label="弹层多层阴影"
          onToggle={() => patchElev({ popShadowCustom: !elev.popShadowCustom })}
        />
      </div>
      {elev.popShadowCustom && (
        <ShadowLayerEditor
          idPrefix="elev-pop"
          layers={elev.popShadowLayers}
          onChange={(popShadowLayers) => patchElev({ popShadowLayers })}
        />
      )}
    </>
  )
}

/** 控件、输入框、滚动条、焦点环与选区分组。 */
export function ThemeControlsSection({ vars, v3, onUpdateV3 }: ThemeControlsIconsSectionProps) {
  const c = v3.controls
  const patchCtrl = (patch: Partial<ThemeCustomV3['controls']>) => {
    onUpdateV3({ ...v3, controls: { ...c, ...patch } })
  }

  return (
    <SettingsDisclosure
      title="控件与滚动条"
      summary={`滚动条 ${c.scrollbarWidth}px · 焦点环 ${c.focusRingWidth}px`}
    >
      <div className="flex flex-col divide-y divide-line">
        <AutoColorRow label="开关关态轨道" value={c.switchTrackOff} fallbackHex={vars.capsuleTrackColor} onChange={(switchTrackOff) => patchCtrl({ switchTrackOff })} />
        <AutoColorRow label="开关开态轨道" value={c.switchTrackOn} fallbackHex={vars.accentColor} onChange={(switchTrackOn) => patchCtrl({ switchTrackOn })} />
        <AutoColorRow label="开关关态圆球" value={c.switchKnobOff} fallbackHex={vars.textSecondary} onChange={(switchKnobOff) => patchCtrl({ switchKnobOff })} />
        <AutoColorRow label="开关开态圆球" value={c.switchKnobOn} fallbackHex="#141417" onChange={(switchKnobOn) => patchCtrl({ switchKnobOn })} />
        <RangeRow id="ctrl-switch-glow" label="开关光晕" value={c.switchGlow} min={0} max={100} unit="%" onChange={(switchGlow) => patchCtrl({ switchGlow })} />
        <AutoColorRow label="滑块轨道" value={c.sliderTrack} fallbackHex={vars.wellColor} onChange={(sliderTrack) => patchCtrl({ sliderTrack })} />
        <AutoColorRow label="滑块填充" value={c.sliderFill} fallbackHex={vars.volumeFillColor} onChange={(sliderFill) => patchCtrl({ sliderFill })} />
        <AutoColorRow label="滑块手柄底色" value={c.sliderThumbBg} fallbackHex="#e4e4e7" onChange={(sliderThumbBg) => patchCtrl({ sliderThumbBg })} />
        <AutoColorRow label="滑块手柄描边" value={c.sliderThumbBorder} fallbackHex={vars.accentColor} onChange={(sliderThumbBorder) => patchCtrl({ sliderThumbBorder })} />
        <RangeRow id="ctrl-slider-glow" label="滑块光晕" value={c.sliderGlow} min={0} max={100} unit="%" onChange={(sliderGlow) => patchCtrl({ sliderGlow })} />
        <AutoColorRow label="分段器轨道" value={c.segTrack} fallbackHex={vars.wellColor} onChange={(segTrack) => patchCtrl({ segTrack })} />
        <AutoColorRow label="分段器滑块" value={c.segThumb} fallbackHex={vars.selectedColor} onChange={(segThumb) => patchCtrl({ segThumb })} />
        <AutoColorRow label="分段器文字" value={c.segThumbText} fallbackHex={vars.textPrimary} onChange={(segThumbText) => patchCtrl({ segThumbText })} />
        <AutoColorRow label="输入框底色" value={c.inputBg} fallbackHex={vars.wellColor} onChange={(inputBg) => patchCtrl({ inputBg })} />
        <AutoColorRow label="输入框描边" value={c.inputBorder} fallbackHex={vars.borderColor} onChange={(inputBorder) => patchCtrl({ inputBorder })} />
        <AutoColorRow label="聚焦描边" value={c.inputBorderFocus} fallbackHex={vars.accentColor} onChange={(inputBorderFocus) => patchCtrl({ inputBorderFocus })} />
        <AutoColorRow label="占位符文字" value={c.placeholderColor} fallbackHex={vars.textTertiary} onChange={(placeholderColor) => patchCtrl({ placeholderColor })} />
        <AutoColorRow label="输入光标色" value={c.caretColor} fallbackHex={vars.accentColor} onChange={(caretColor) => patchCtrl({ caretColor })} />
        <AutoColorRow label="勾选框强调色" value={c.checkboxAccent} fallbackHex={vars.accentColor} onChange={(checkboxAccent) => patchCtrl({ checkboxAccent })} />
        <AutoColorRow label="滚动条拇指" value={c.scrollbarThumb} fallbackHex={vars.borderColor} onChange={(scrollbarThumb) => patchCtrl({ scrollbarThumb })} />
        <AutoColorRow label="滚动条悬停" value={c.scrollbarThumbHover} fallbackHex={vars.borderColor} onChange={(scrollbarThumbHover) => patchCtrl({ scrollbarThumbHover })} />
        <RangeRow id="ctrl-sb-w" label="滚动条宽度" value={c.scrollbarWidth} min={3} max={8} unit="px" onChange={(scrollbarWidth) => patchCtrl({ scrollbarWidth })} />
        <AutoColorRow label="焦点环颜色" value={c.focusRingColor} fallbackHex={vars.accentColor} onChange={(focusRingColor) => patchCtrl({ focusRingColor })} />
        <RangeRow id="ctrl-fr-w" label="焦点环粗细" value={c.focusRingWidth} min={1} max={3} step={0.5} unit="px" onChange={(focusRingWidth) => patchCtrl({ focusRingWidth })} />
        <RangeRow id="ctrl-fr-off" label="焦点环偏移" value={c.focusRingOffset} min={0} max={3} unit="px" onChange={(focusRingOffset) => patchCtrl({ focusRingOffset })} />
        <AutoColorRow label="文本选区底色" value={c.selectionBg} fallbackHex={vars.accentColor} onChange={(selectionBg) => patchCtrl({ selectionBg })} />
        <AutoColorRow label="文本选区字色" value={c.selectionFg} fallbackHex={vars.textPrimary} onChange={(selectionFg) => patchCtrl({ selectionFg })} />
        <AutoColorRow label="下拉框底色" value={c.select.bg} fallbackHex={vars.chipColor} allowTransparent onChange={(bg) => patchCtrl({ select: { ...c.select, bg } })} />
        <AutoColorRow label="下拉框悬停底色" value={c.select.hoverBg} fallbackHex={vars.hoverColor} allowTransparent onChange={(hoverBg) => patchCtrl({ select: { ...c.select, hoverBg } })} />
        <AutoColorRow label="下拉框展开底色" value={c.select.openBg} fallbackHex={vars.selectedColor} allowTransparent onChange={(openBg) => patchCtrl({ select: { ...c.select, openBg } })} />
        <AutoColorRow label="下拉框文字色" value={c.select.fg} fallbackHex={vars.textPrimary} onChange={(fg) => patchCtrl({ select: { ...c.select, fg } })} />
        <AutoColorRow label="下拉框边框色" value={c.select.border} fallbackHex={vars.borderColor} allowTransparent onChange={(border) => patchCtrl({ select: { ...c.select, border } })} />
        <AutoColorRow label="下拉箭头色" value={c.select.chevronColor} fallbackHex={vars.textSecondary} onChange={(chevronColor) => patchCtrl({ select: { ...c.select, chevronColor } })} />
        <AutoColorRow label="弹出菜单底色" value={c.select.menuBg} fallbackHex={vars.popBgColor} allowTransparent onChange={(menuBg) => patchCtrl({ select: { ...c.select, menuBg } })} />
        <AutoColorRow label="弹出菜单边框色" value={c.select.menuBorder} fallbackHex={vars.borderColor} allowTransparent onChange={(menuBorder) => patchCtrl({ select: { ...c.select, menuBorder } })} />
        <RangeRow id="ctrl-sel-menu-r" label="弹出菜单圆角" value={c.select.menuRadius === 'auto' ? vars.radiusCard : c.select.menuRadius} min={0} max={28} unit="px" onChange={(menuRadius) => patchCtrl({ select: { ...c.select, menuRadius } })} />
        <AutoColorRow label="选项悬停底色" value={c.select.optionHoverBg} fallbackHex={vars.hoverColor} allowTransparent onChange={(optionHoverBg) => patchCtrl({ select: { ...c.select, optionHoverBg } })} />
        <AutoColorRow label="选项选中底色" value={c.select.optionSelectedBg} fallbackHex={vars.selectedColor} allowTransparent onChange={(optionSelectedBg) => patchCtrl({ select: { ...c.select, optionSelectedBg } })} />
        <AutoColorRow label="选项选中字色" value={c.select.optionSelectedFg} fallbackHex={vars.textPrimary} onChange={(optionSelectedFg) => patchCtrl({ select: { ...c.select, optionSelectedFg } })} />
        <AutoColorRow label="选项勾选色" value={c.select.optionCheckColor} fallbackHex={vars.accentColor} onChange={(optionCheckColor) => patchCtrl({ select: { ...c.select, optionCheckColor } })} />
      </div>
    </SettingsDisclosure>
  )
}

/** 图标颜色、线宽缩放、10 分类强调色与图表色板分组。 */
export function ThemeIconsChartsSection({ vars, v3, onUpdateV3 }: ThemeControlsIconsSectionProps) {
  const icons = v3.icons
  const charts = v3.charts
  const patchIcons = (patch: Partial<ThemeCustomV3['icons']>) => {
    onUpdateV3({ ...v3, icons: { ...icons, ...patch } })
  }
  const patchCharts = (patch: Partial<ThemeCustomV3['charts']>) => {
    onUpdateV3({ ...v3, charts: { ...charts, ...patch } })
  }

  return (
    <SettingsDisclosure
      title="图标与图表"
      summary={`线宽 ${icons.strokeScale}% · ${charts.mode === 'semantic' ? '语义' : charts.mode === 'accent-ramp' ? '阶梯' : '自定义'}`}
    >
      <div className="flex flex-col divide-y divide-line">
        <AutoColorRow label="默认图标色" value={icons.color} fallbackHex={vars.textSecondary} onChange={(color) => patchIcons({ color })} />
        <AutoColorRow label="激活图标色" value={icons.activeColor} fallbackHex={vars.textPrimary} onChange={(activeColor) => patchIcons({ activeColor })} />
        <RangeRow id="icon-stroke-scale" label="图标线宽" value={icons.strokeScale} min={80} max={130} unit="%" onChange={(strokeScale) => patchIcons({ strokeScale })} />
        <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink">分类强调色</span>
          <SegmentedControl
            value={icons.categoryAccentScope}
            options={CAT_SCOPE_OPTIONS}
            name="icon-cat-scope"
            label="分类强调色范围"
            onChange={(categoryAccentScope) => patchIcons({ categoryAccentScope })}
          />
        </div>
        {icons.categoryAccentScope !== 'off' && (
          <div className="py-2 grid grid-cols-2 gap-1.5">
            {THEME_CATEGORY_IDS.map((catId) => (
              <div
                key={catId}
                className="flex items-center justify-between gap-1 px-2 py-1 rounded-control border border-line bg-[var(--well-bg)]"
              >
                <span className="text-xs text-ink-2 whitespace-nowrap">
                  {THEME_CATEGORY_META[catId].label}
                </span>
                <ColorHexControl
                  value={
                    icons.categoryAccents[catId] === 'auto'
                      ? vars.accentColor
                      : icons.categoryAccents[catId]
                  }
                  label={`${THEME_CATEGORY_META[catId].label}强调色`}
                  onChange={(hex) =>
                    patchIcons({
                      categoryAccents: { ...icons.categoryAccents, [catId]: hex },
                    })
                  }
                />
              </div>
            ))}
          </div>
        )}

        {/* 图表色板 */}
        <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink">图表色板模式</span>
          <SegmentedControl
            value={charts.mode}
            options={CHART_MODE_OPTIONS}
            name="chart-mode-picker"
            label="图表色板模式"
            onChange={(mode) => patchCharts({ mode })}
          />
        </div>
        <AutoColorRow label="图表底轨" value={charts.track} fallbackHex={vars.chipColor} onChange={(track) => patchCharts({ track })} />
        <AutoColorRow label="参考虚线" value={charts.grid} fallbackHex={vars.borderColor} onChange={(grid) => patchCharts({ grid })} />
        <AutoColorRow label="柱状激活色" value={charts.bar} fallbackHex={vars.accentColor} onChange={(bar) => patchCharts({ bar })} />
        <AutoColorRow label="柱状常态色" value={charts.barDim} fallbackHex={vars.accentColor} onChange={(barDim) => patchCharts({ barDim })} />
        {charts.mode === 'custom' && (
          <>
            <div className="py-2 flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-ink-2">消费类目色（10 项）</span>
              <div className="grid grid-cols-2 gap-1.5">
                {EXPENSE_CHART_LABELS.map((label, idx) => (
                  <div
                    key={label}
                    className="flex items-center justify-between gap-1 px-2 py-1 rounded-control border border-line bg-[var(--well-bg)]"
                  >
                    <span className="text-xs text-ink-2">{label}</span>
                    <ColorHexControl
                      value={
                        charts.colors[idx] && charts.colors[idx] !== 'auto'
                          ? charts.colors[idx]
                          : DEFAULT_EXPENSE_CHART_COLORS[idx]
                      }
                      label={`消费图表：${label}`}
                      onChange={(hex) => {
                        const next = [...charts.colors]
                        next[idx] = hex
                        patchCharts({ colors: next })
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
            <div className="py-2 flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-ink-2">分流流量五级阶梯</span>
              <div className="flex items-center gap-2 flex-wrap">
                {DEFAULT_GRAPHITE_CHART_RAMP.map((fallback, idx) => (
                  <ColorHexControl
                    key={`ramp-${idx}`}
                    value={charts.ramp[idx] ?? fallback}
                    label={`流量色阶 ${idx + 1}`}
                    onChange={(hex) => {
                      const next = [...charts.ramp]
                      next[idx] = hex
                      patchCharts({ ramp: next })
                    }}
                  />
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </SettingsDisclosure>
  )
}
