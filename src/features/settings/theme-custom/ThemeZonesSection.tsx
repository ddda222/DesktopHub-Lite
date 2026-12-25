/**
 * 分区背景覆盖配置组（收起态 / 展开面板 / 设置窗口 / 弹层菜单 / 独立窗口）。
 */
import { useRef, useState, type ChangeEvent } from 'react'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import {
  THEME_ZONE_IDS,
  THEME_ZONE_LABELS,
  type ThemeCustomV3,
  type ThemeCustomVars,
  type ThemeZoneId,
  type ThemeZoneSource,
  type ThemeZoneSpec,
} from '@/lib/themeCustomVars'
import type { ThemeAssetRecord } from '@/lib/themeAssets'
import SettingsDisclosure from '../SettingsDisclosure'
import {
  AutoColorRow,
  GradientEditor,
  RangeRow,
  ZONE_FIT_OPTIONS,
  formatBytes,
} from './ThemeCustomControls'

const ZONE_OPTIONS: SegmentedOption<ThemeZoneId>[] = THEME_ZONE_IDS.map((id) => ({
  value: id,
  label:
    id === 'collapsed'
      ? '收起态'
      : id === 'expanded'
        ? '展开态'
        : id === 'settings'
          ? '设置窗'
          : id === 'popover'
            ? '弹层'
            : '独立窗',
}))

const SOURCE_OPTIONS: SegmentedOption<ThemeZoneSource>[] = [
  { value: 'inherit', label: '跟随' },
  { value: 'solid', label: '纯色' },
  { value: 'gradient', label: '渐变' },
  { value: 'image', label: '图片' },
]

export interface ThemeZonesSectionProps {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  assets: ThemeAssetRecord[]
  uploading: boolean
  onUpdateV3: (next: ThemeCustomV3, immediate?: boolean) => void
  onUploadZoneImage: (file: File, zone: ThemeZoneId) => Promise<void>
}

export function ThemeZonesSection({
  vars,
  v3,
  assets,
  uploading,
  onUpdateV3,
  onUploadZoneImage,
}: ThemeZonesSectionProps) {
  const [activeZone, setActiveZone] = useState<ThemeZoneId>('collapsed')
  const fileRef = useRef<HTMLInputElement | null>(null)
  const zoneSpec = v3.zones[activeZone]
  const overrideCount = THEME_ZONE_IDS.filter((id) => v3.zones[id].source !== 'inherit').length

  const patchZone = (patch: Partial<ThemeZoneSpec>, immediate = false) => {
    onUpdateV3(
      {
        ...v3,
        zones: {
          ...v3.zones,
          [activeZone]: { ...zoneSpec, ...patch },
        },
      },
      immediate
    )
  }

  const handleFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void onUploadZoneImage(file, activeZone)
  }

  const opacityMin = v3.glass.allowSeeThrough ? 10 : v3.glass.opacityFloor
  const currentAsset = assets.find((a) => a.id === zoneSpec.assetId) ?? null

  return (
    <SettingsDisclosure
      title="分区背景覆盖"
      summary={overrideCount > 0 ? `已独立 ${overrideCount} 项` : '跟随全局'}
    >
      <div className="flex flex-col divide-y divide-line">
        <div className="py-2 flex flex-col gap-2">
          <SegmentedControl
            value={activeZone}
            options={ZONE_OPTIONS}
            name="theme-zone-picker"
            label="目标分区"
            onChange={setActiveZone}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-2">
              {THEME_ZONE_LABELS[activeZone]}
            </span>
            <SegmentedControl
              value={zoneSpec.source}
              options={SOURCE_OPTIONS}
              name={`theme-zone-src-${activeZone}`}
              label="分区背景来源"
              onChange={(source) => patchZone({ source }, true)}
            />
          </div>
        </div>

        {zoneSpec.source === 'solid' && (
          <>
            <AutoColorRow
              label="分区底色"
              value={zoneSpec.color}
              fallbackHex={vars.bgColor}
              onChange={(color) => patchZone({ color })}
            />
            <RangeRow
              id={`zone-opacity-${activeZone}`}
              label="不透明度"
              value={zoneSpec.opacity === 'auto' ? vars.bgOpacity : zoneSpec.opacity}
              min={opacityMin}
              max={100}
              unit="%"
              onChange={(opacity) => patchZone({ opacity })}
            />
          </>
        )}

        {zoneSpec.source === 'gradient' && (
          <>
            <RangeRow
              id={`zone-grad-opacity-${activeZone}`}
              label="壳体不透明度"
              value={zoneSpec.opacity === 'auto' ? vars.gradientOpacity : zoneSpec.opacity}
              min={opacityMin}
              max={100}
              unit="%"
              onChange={(opacity) => patchZone({ opacity })}
            />
            <GradientEditor
              idPrefix={`zone-${activeZone}`}
              spec={{ ...zoneSpec.gradient, enabled: true }}
              onChange={(gradient) => patchZone({ gradient: { ...gradient, enabled: true } })}
            />
          </>
        )}

        {zoneSpec.source === 'image' && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/avif"
              className="hidden"
              onChange={handleFile}
            />
            <div className="py-2 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-ink-2">
                  {currentAsset
                    ? `已选 · ${formatBytes(currentAsset.bytes)}`
                    : '未单独指定图片（回落全局）'}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileRef.current?.click()}
                    className="text-xs px-2 py-0.5 rounded-chip border border-line bg-[var(--well-bg)] text-ink-2 hover:text-ink hover:bg-[var(--hover)] cursor-pointer disabled:opacity-45"
                  >
                    {uploading ? '处理中…' : '上传图片'}
                  </button>
                  {zoneSpec.assetId && (
                    <button
                      type="button"
                      onClick={() => patchZone({ assetId: '' }, true)}
                      className="text-xs px-2 py-0.5 rounded-chip border border-line bg-[var(--danger-weak)] text-[var(--danger-text)] cursor-pointer"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>
              {assets.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {assets.map((asset) => {
                    const selected = zoneSpec.assetId === asset.id
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => patchZone({ assetId: asset.id }, true)}
                        className={`relative h-9 w-14 rounded overflow-hidden border cursor-pointer ${
                          selected ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-line'
                        }`}
                        title={`${asset.id} · ${formatBytes(asset.bytes)}`}
                      >
                        <img
                          src={asset.dataUrl}
                          alt="已上传图片"
                          className="h-full w-full object-cover"
                        />
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
              <span className="set-label text-sm font-medium text-ink">填充模式</span>
              <SegmentedControl
                value={zoneSpec.fit}
                options={ZONE_FIT_OPTIONS}
                name={`zone-fit-${activeZone}`}
                label="填充模式"
                onChange={(fit) => patchZone({ fit })}
              />
            </div>
            <RangeRow
              id={`zone-pos-x-${activeZone}`}
              label="水平位置"
              value={zoneSpec.posX}
              min={0}
              max={100}
              unit="%"
              onChange={(posX) => patchZone({ posX })}
            />
            <RangeRow
              id={`zone-pos-y-${activeZone}`}
              label="垂直位置"
              value={zoneSpec.posY}
              min={0}
              max={100}
              unit="%"
              onChange={(posY) => patchZone({ posY })}
            />
            <RangeRow
              id={`zone-scale-${activeZone}`}
              label="图片缩放"
              value={zoneSpec.scale}
              min={100}
              max={200}
              unit="%"
              onChange={(scale) => patchZone({ scale })}
            />
            <RangeRow
              id={`zone-shell-op-${activeZone}`}
              label="壳体不透明度"
              value={zoneSpec.opacity === 'auto' ? vars.bgOpacity : zoneSpec.opacity}
              min={opacityMin}
              max={100}
              unit="%"
              onChange={(opacity) => patchZone({ opacity })}
            />
            <RangeRow
              id={`zone-img-op-${activeZone}`}
              label="图片不透明度"
              value={zoneSpec.imageOpacity === 'auto' ? vars.bgImageOpacity : zoneSpec.imageOpacity}
              min={10}
              max={100}
              unit="%"
              onChange={(imageOpacity) => patchZone({ imageOpacity })}
            />
            <RangeRow
              id={`zone-dim-${activeZone}`}
              label="暗化遮罩"
              value={zoneSpec.dim === 'auto' ? vars.bgImageDim : zoneSpec.dim}
              min={0}
              max={85}
              unit="%"
              onChange={(dim) => patchZone({ dim })}
            />
            <RangeRow
              id={`zone-blur-${activeZone}`}
              label="图片模糊"
              value={zoneSpec.imageBlur === 'auto' ? vars.bgImageBlur : zoneSpec.imageBlur}
              min={0}
              max={24}
              unit="px"
              onChange={(imageBlur) => patchZone({ imageBlur })}
            />
            <AutoColorRow
              label="单色调色罩"
              value={zoneSpec.tintColor}
              fallbackHex={vars.accentColor}
              onChange={(tintColor) => patchZone({ tintColor })}
            />
            <RangeRow
              id={`zone-tint-op-${activeZone}`}
              label="调色罩强度"
              value={zoneSpec.tintOpacity}
              min={0}
              max={60}
              unit="%"
              onChange={(tintOpacity) => patchZone({ tintOpacity })}
            />
          </>
        )}
      </div>
    </SettingsDisclosure>
  )
}
