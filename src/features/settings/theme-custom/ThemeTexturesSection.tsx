/**
 * 质感叠层折叠组（最多 2 层：离屏 Canvas 程序化无缝纹理 + 本地图片资产）。
 */
import { useRef, useState, type ChangeEvent } from 'react'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import UiButton from '@/components/UiButton'
import type { ThemeAssetRecord } from '@/lib/themeAssets'
import {
  THEME_ZONE_IDS,
  type ThemeCustomV3,
  type ThemeCustomVars,
  type ThemeTextureBlend,
  type ThemeTextureKind,
  type ThemeTextureLayerV3,
  type ThemeZoneId,
} from '@/lib/themeCustomVars'
import SettingsDisclosure from '../SettingsDisclosure'
import { AutoColorRow, RangeRow, formatBytes } from './ThemeCustomControls'

const SLOT_OPTIONS: SegmentedOption<'0' | '1'>[] = [
  { value: '0', label: '叠层 1' },
  { value: '1', label: '叠层 2' },
]

const KIND_OPTIONS: Array<{ value: ThemeTextureKind; label: string }> = [
  { value: 'none', label: '无' },
  { value: 'grain', label: '颗粒' },
  { value: 'paper', label: '纸纹' },
  { value: 'brushed', label: '拉丝' },
  { value: 'wood', label: '木纹' },
  { value: 'stone', label: '石纹' },
  { value: 'image', label: '图片' },
]

const BLEND_OPTIONS: Array<{ value: ThemeTextureBlend; label: string }> = [
  { value: 'normal', label: '正常' },
  { value: 'overlay', label: '叠加' },
  { value: 'soft-light', label: '柔光' },
  { value: 'multiply', label: '正片' },
  { value: 'screen', label: '滤色' },
  { value: 'luminosity', label: '明度' },
]

const ZONE_LABELS: Record<ThemeZoneId, string> = {
  collapsed: '收起态',
  expanded: '展开态',
  settings: '设置窗',
  popover: '弹层',
  windows: '独立窗',
}

export interface ThemeTexturesSectionProps {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  assets: ThemeAssetRecord[]
  uploading: boolean
  onUpdateV3: (next: ThemeCustomV3, immediate?: boolean) => void
  onUploadTextureImage: (file: File, layerIndex: number) => Promise<void>
}

export function ThemeTexturesSection({
  vars,
  v3,
  assets,
  uploading,
  onUpdateV3,
  onUploadTextureImage,
}: ThemeTexturesSectionProps) {
  const [slotStr, setSlotStr] = useState<'0' | '1'>('0')
  const fileRef = useRef<HTMLInputElement | null>(null)
  const slotIdx = Number(slotStr)
  const layer = v3.textures[slotIdx] ?? v3.textures[0]
  const activeCount = v3.textures.filter((t) => t.kind !== 'none' && t.intensity > 0).length

  const patchLayer = (patch: Partial<ThemeTextureLayerV3>, immediate = false) => {
    const nextLayers = v3.textures.map((item, idx) =>
      idx === slotIdx ? { ...item, ...patch } : item
    )
    onUpdateV3({ ...v3, textures: nextLayers }, immediate)
  }

  const toggleZone = (zone: ThemeZoneId) => {
    const exists = layer.zones.includes(zone)
    const zones = exists ? layer.zones.filter((z) => z !== zone) : [...layer.zones, zone]
    patchLayer({ zones })
  }

  const handleFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void onUploadTextureImage(file, slotIdx)
  }

  const currentAsset = assets.find((a) => a.id === layer.assetId) ?? null

  return (
    <SettingsDisclosure
      title="质感叠层"
      summary={activeCount > 0 ? `启用 ${activeCount} 层` : '已关闭'}
    >
      <div className="flex flex-col divide-y divide-line">
        <div className="py-2 flex items-center justify-between gap-2">
          <span className="set-label text-sm font-medium text-ink">当前层</span>
          <SegmentedControl
            value={slotStr}
            options={SLOT_OPTIONS}
            name="theme-texture-slot"
            label="质感叠层"
            size="sm"
            onChange={setSlotStr}
          />
        </div>

        <div className="py-2 flex flex-col gap-1.5">
          <span className="text-xs text-ink-2">纹理类型</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            {KIND_OPTIONS.map((opt) => (
              <UiButton
                key={opt.value}
                variant="secondary"
                size="sm"
                active={layer.kind === opt.value}
                aria-pressed={layer.kind === opt.value}
                onClick={() =>
                  patchLayer(
                    {
                      kind: opt.value,
                      intensity:
                        opt.value !== 'none' && layer.intensity === 0 ? 18 : layer.intensity,
                    },
                    true
                  )
                }
              >
                {opt.label}
              </UiButton>
            ))}
          </div>
        </div>

        {layer.kind !== 'none' && (
          <>
            {layer.kind === 'image' ? (
              <div className="py-2 flex flex-col gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/avif"
                  className="hidden"
                  onChange={handleFile}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-ink-2">
                    {currentAsset ? `已选 · ${formatBytes(currentAsset.bytes)}` : '未选择图片'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <UiButton
                      variant="secondary"
                      size="sm"
                      loading={uploading}
                      disabled={uploading}
                      onClick={() => fileRef.current?.click()}
                    >
                      {uploading ? '处理中…' : '上传纹理'}
                    </UiButton>
                    {layer.assetId && (
                      <UiButton
                        variant="danger"
                        size="sm"
                        onClick={() => patchLayer({ assetId: '' }, true)}
                      >
                        清空
                      </UiButton>
                    )}
                  </div>
                </div>
                {assets.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {assets.map((asset) => {
                      const selected = layer.assetId === asset.id
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          onClick={() => patchLayer({ assetId: asset.id }, true)}
                          className={`relative h-8 w-12 rounded-inner overflow-hidden border cursor-pointer ${
                            selected
                              ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                              : 'border-line'
                          }`}
                          title={`${asset.id} · ${formatBytes(asset.bytes)}`}
                        >
                          <img
                            src={asset.dataUrl}
                            alt="纹理图片"
                            className="h-full w-full object-cover"
                          />
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="set-row min-h-[38px] py-1.5 flex items-center justify-between gap-2">
                <span className="set-label text-sm font-medium text-ink">随机种子</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={9999}
                    value={layer.seed}
                    aria-label="纹理随机种子"
                    onChange={(e) => patchLayer({ seed: Number(e.target.value) || 0 })}
                    className="control control-sm rounded-control w-[76px] font-mono tabular-nums"
                  />
                  <UiButton
                    variant="secondary"
                    size="sm"
                    onClick={() => patchLayer({ seed: Math.floor(Math.random() * 10000) })}
                  >
                    随机
                  </UiButton>
                </div>
              </div>
            )}

            <RangeRow
              id={`tx-${slotIdx}-intensity`}
              label="强度"
              value={layer.intensity}
              min={0}
              max={100}
              unit="%"
              onChange={(intensity) => patchLayer({ intensity })}
            />
            <RangeRow
              id={`tx-${slotIdx}-scale`}
              label="缩放"
              value={layer.scale}
              min={25}
              max={400}
              step={5}
              unit="%"
              onChange={(scale) => patchLayer({ scale })}
            />
            {(layer.kind === 'brushed' || layer.kind === 'wood') && (
              <RangeRow
                id={`tx-${slotIdx}-angle`}
                label="方向角度"
                value={layer.angle}
                min={0}
                max={360}
                step={5}
                unit="°"
                onChange={(angle) => patchLayer({ angle })}
              />
            )}

            <div className="py-2 flex flex-col gap-1.5">
              <span className="text-xs text-ink-2">混合模式</span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {BLEND_OPTIONS.map((opt) => (
                  <UiButton
                    key={opt.value}
                    variant="secondary"
                    size="sm"
                    active={layer.blend === opt.value}
                    aria-pressed={layer.blend === opt.value}
                    onClick={() => patchLayer({ blend: opt.value })}
                  >
                    {opt.label}
                  </UiButton>
                ))}
              </div>
            </div>

            {layer.kind !== 'image' && (
              <AutoColorRow
                label="纹理着色"
                value={layer.tint}
                fallbackHex={vars.textPrimary}
                onChange={(tint) => patchLayer({ tint })}
              />
            )}

            <div className="py-2 flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs text-ink-2">作用分区</span>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {THEME_ZONE_IDS.map((zId) => {
                  const active = layer.zones.includes(zId)
                  return (
                    <UiButton
                      key={zId}
                      variant="secondary"
                      size="sm"
                      active={active}
                      aria-pressed={active}
                      onClick={() => toggleZone(zId)}
                    >
                      {ZONE_LABELS[zId]}
                    </UiButton>
                  )
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </SettingsDisclosure>
  )
}
