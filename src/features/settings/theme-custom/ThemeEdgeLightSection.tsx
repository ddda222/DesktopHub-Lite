/**
 * 边缘流光折叠组（自定义主题开放 lumina 同源 WebGL2 流光层，默认悬停触发省电）。
 */
import MotionSwitch from '@/components/MotionSwitch'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import UiButton from '@/components/UiButton'
import type {
  ThemeCustomV3,
  ThemeEdgeLightDotType,
  ThemeEdgeLightTrigger,
  ThemeEdgeLightV3,
} from '@/lib/themeCustomVars'
import SettingsDisclosure from '../SettingsDisclosure'
import { ColorRow, RangeRow } from './ThemeCustomControls'

const TRIGGER_OPTIONS: SegmentedOption<ThemeEdgeLightTrigger>[] = [
  { value: 'hover', label: '悬停' },
  { value: 'always', label: '常驻' },
]

const DOT_OPTIONS: Array<{ value: ThemeEdgeLightDotType; label: string }> = [
  { value: 'Rings', label: '圆环' },
  { value: 'Lattice', label: '格栅' },
  { value: 'Waves', label: '波纹' },
  { value: 'Arms', label: '星臂' },
]

export interface ThemeEdgeLightSectionProps {
  v3: ThemeCustomV3
  onUpdateV3: (next: ThemeCustomV3, immediate?: boolean) => void
}

export function ThemeEdgeLightSection({ v3, onUpdateV3 }: ThemeEdgeLightSectionProps) {
  const el = v3.effects.edgeLight
  const patchEl = (patch: Partial<ThemeEdgeLightV3>, immediate = false) => {
    onUpdateV3(
      {
        ...v3,
        effects: {
          ...v3.effects,
          edgeLight: { ...el, ...patch },
        },
      },
      immediate
    )
  }

  return (
    <SettingsDisclosure
      title="边缘流光"
      summary={el.enabled ? `${el.trigger === 'hover' ? '悬停' : '常驻'} · ${el.intensity}%` : '已关闭'}
    >
      <div className="flex flex-col divide-y divide-line">
        <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
          <span className="set-label text-sm font-medium text-ink">启用流光</span>
          <MotionSwitch
            checked={el.enabled}
            label="启用边缘流光"
            onToggle={() => patchEl({ enabled: !el.enabled }, true)}
          />
        </div>

        {el.enabled && (
          <>
            <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
              <span className="set-label text-sm font-medium text-ink">触发方式</span>
              <SegmentedControl
                value={el.trigger}
                options={TRIGGER_OPTIONS}
                name="theme-edge-light-trigger"
                label="触发方式"
                size="sm"
                onChange={(trigger) => patchEl({ trigger }, true)}
              />
            </div>

            <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
              <span className="set-label text-sm font-medium text-ink">设置窗生效</span>
              <MotionSwitch
                checked={el.settingsWindow}
                label="设置窗边缘流光"
                onToggle={() => patchEl({ settingsWindow: !el.settingsWindow }, true)}
              />
            </div>

            <div className="py-2 flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs text-ink-2">点阵样式</span>
              <div className="flex items-center gap-1.5 flex-wrap justify-end">
                {DOT_OPTIONS.map((opt) => (
                  <UiButton
                    key={opt.value}
                    variant="secondary"
                    size="sm"
                    active={el.dotType === opt.value}
                    aria-pressed={el.dotType === opt.value}
                    onClick={() => patchEl({ dotType: opt.value })}
                  >
                    {opt.label}
                  </UiButton>
                ))}
              </div>
            </div>

            <ColorRow
              label="底晕色"
              value={el.stain}
              onChange={(stain) => patchEl({ stain })}
            />
            <ColorRow
              label="主色 A"
              value={el.hueA}
              onChange={(hueA) => patchEl({ hueA })}
            />
            <ColorRow
              label="主色 B"
              value={el.hueB}
              onChange={(hueB) => patchEl({ hueB })}
            />
            <ColorRow
              label="高光色"
              value={el.bright}
              onChange={(bright) => patchEl({ bright })}
            />

            <RangeRow
              id="el-intensity"
              label="强度"
              value={el.intensity}
              min={0}
              max={100}
              unit="%"
              onChange={(intensity) => patchEl({ intensity })}
            />
            <RangeRow
              id="el-reach"
              label="点阵范围"
              value={el.reach}
              min={40}
              max={260}
              step={5}
              unit="px"
              onChange={(reach) => patchEl({ reach })}
            />
            <RangeRow
              id="el-flow"
              label="流速"
              value={el.flow}
              min={0}
              max={200}
              step={5}
              unit="%"
              onChange={(flow) => patchEl({ flow })}
            />
            <RangeRow
              id="el-guard"
              label="护字强度"
              value={el.guard}
              min={0}
              max={100}
              unit="%"
              onChange={(guard) => patchEl({ guard })}
            />
            <RangeRow
              id="el-hue-w"
              label="晕宽"
              value={el.hueW}
              min={20}
              max={120}
              step={2}
              unit="px"
              onChange={(hueW) => patchEl({ hueW })}
            />
          </>
        )}
      </div>
    </SettingsDisclosure>
  )
}
