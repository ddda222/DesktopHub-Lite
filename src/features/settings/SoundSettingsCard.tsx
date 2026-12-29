/**
 * 设置页「声音与提示音」简洁控制区（极简短标签，无长篇科普、无搜索框）。
 *
 * - 提示音总开关、全局音量（松手轻试听）、轻量交互微音效开关、会议模式自动静音开关；
 * - 7 类重要事件均配下拉选择器自选 17 种预设（含「静谧静音」），每行右侧配「试听」图标按钮。
 */
import Icon from '@/components/Icon'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import UiButton from '@/components/UiButton'
import { GlassRangeSlider } from '@/components/liquid-glass'
import {
  CUE_SOUND_PRESETS,
  playSoundPreset,
  type SoundEventCategory,
  type SoundPresetId
} from '@/lib/cueSounds'
import { setSoundPreferences, useHubStore } from '@/store'

const SOUND_EVENT_ROWS: readonly { key: SoundEventCategory; label: string }[] = [
  { key: 'orcaDone', label: 'Orca 任务完成' },
  { key: 'packDone', label: '打包完成' },
  { key: 'notification', label: '消息通知' },
  { key: 'copy', label: '复制反馈' },
  { key: 'success', label: '成功提示' },
  { key: 'error', label: '报错警示' },
  { key: 'meetingToggle', label: '会议模式切换' }
] as const

const PRESET_OPTIONS: SelectOption[] = CUE_SOUND_PRESETS.map((preset) => ({
  value: preset.id,
  label: preset.label
}))

export function SoundSettingsCard() {
  const prefs = useHubStore((s) => s.ui.soundPreferences)
  const disabled = !prefs.enabled

  return (
    <section
      data-setting-anchor="sound-preferences"
      className="sec-group flex flex-col"
      aria-label="声音与提示音"
    >
      <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
        声音与提示音
      </div>
      <div className="list-box lg-glass-card rounded-card overflow-hidden">
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">提示音</span>
          <MotionSwitch
            checked={prefs.enabled}
            label="提示音总开关"
            onToggle={() => void setSoundPreferences({ enabled: !prefs.enabled })}
          />
        </div>

        <div
          className={`set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3${
            disabled ? ' opacity-55' : ''
          }`}
        >
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">音量</span>
          <div className="flex items-center gap-2.5 min-w-[168px] w-[196px]">
            <GlassRangeSlider
              className="flex-1 min-w-0"
              value={prefs.volume}
              min={0}
              max={100}
              step={1}
              disabled={disabled}
              ariaLabel="全局提示音音量"
              ariaValuetext={`${prefs.volume}%`}
              onChange={(val) => {
                useHubStore.setState((prev) => ({
                  ui: {
                    ...prev.ui,
                    soundPreferences: { ...prev.ui.soundPreferences, volume: val }
                  }
                }))
              }}
              onCommit={(val) => {
                void setSoundPreferences({ volume: val })
                if (prefs.enabled && val > 0) {
                  playSoundPreset(prefs.notification === 'silent' ? 'glass-ping' : prefs.notification, val)
                }
              }}
            />
            <span className="w-9 flex-none text-right font-mono text-ctrl text-ink-2 tabular-nums">
              {prefs.volume}%
            </span>
          </div>
        </div>

        <div
          className={`set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3${
            disabled ? ' opacity-55' : ''
          }`}
        >
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">
            轻量交互音效
          </span>
          <MotionSwitch
            checked={prefs.uiMicroSounds}
            disabled={disabled}
            label="轻量交互音效"
            onToggle={() => void setSoundPreferences({ uiMicroSounds: !prefs.uiMicroSounds })}
          />
        </div>

        <div
          className={`set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3${
            disabled ? ' opacity-55' : ''
          }`}
        >
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">
            会议模式静音
          </span>
          <MotionSwitch
            checked={prefs.muteInMeetingMode}
            disabled={disabled}
            label="会议模式自动静音"
            onToggle={() =>
              void setSoundPreferences({ muteInMeetingMode: !prefs.muteInMeetingMode })
            }
          />
        </div>

        {SOUND_EVENT_ROWS.map((row) => {
          const currentPreset = prefs[row.key]
          return (
            <div
              key={row.key}
              className={`set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3${
                disabled ? ' opacity-55' : ''
              }`}
            >
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">
                {row.label}
              </span>
              <div className="flex items-center gap-1.5 flex-none">
                <ThemedSelect
                  value={currentPreset}
                  options={PRESET_OPTIONS}
                  size="sm"
                  className="min-w-[126px]"
                  disabled={disabled}
                  ariaLabel={`${row.label}音色`}
                  onChange={(val) => {
                    const nextId = String(val) as SoundPresetId
                    void setSoundPreferences({ [row.key]: nextId })
                    if (nextId !== 'silent' && prefs.volume > 0) {
                      playSoundPreset(nextId, prefs.volume)
                    }
                  }}
                />
                <UiButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  disabled={disabled || currentPreset === 'silent'}
                  title="试听"
                  aria-label={`试听${row.label}`}
                  onClick={() => playSoundPreset(currentPreset, prefs.volume)}
                >
                  <Icon name="volume" size={14} />
                </UiButton>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default SoundSettingsCard
