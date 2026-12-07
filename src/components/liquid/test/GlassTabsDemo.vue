<script setup lang="ts">
/**
 * GlassTabsDemo — 「动画示例包 -> 测试」栏目独立验收画布。
 *
 * 提供贴近官网 liquidglass.onemorethink.dev 的清爽舞台环境（默认明亮浅底，支持一键切换浅底 / 深底 / 彩底），
 * 1:1 展示纯文本、图标+文字及大尺寸三种官网原版 GlassTabs 效果，支持点击滑行与按住拖动穿越选项。
 */
import { computed, nextTick, onBeforeUnmount, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import GlassTabs, { type GlassTabOption } from './GlassTabs.vue'
import { DEFAULT_GLASS_OPTICS, type GlassOpticsConfig } from './GlassLensExact.vue'

type StageBackdrop = 'light' | 'dark' | 'vivid'
type OpticsPresetKey = 'official' | 'pure' | 'soft'

interface OpticsSliderSpec {
  key: keyof GlassOpticsConfig
  label: string
  hint: string
  min: number
  max: number
  step: number
  digits: number
}

const OPTICS_PRESETS: readonly { key: OpticsPresetKey; label: string; values: Readonly<GlassOpticsConfig> }[] = [
  {
    key: 'official',
    label: '官网原版',
    values: { ...DEFAULT_GLASS_OPTICS },
  },
  {
    key: 'pure',
    label: '纯净无彩虹',
    values: {
      refract: 14,
      dispersion: 0,
      mirror: 0.35,
      specular: 1.05,
      bevel: 42,
      magnify: 0.03,
      frost: 0,
      caustic: 0.75,
    },
  },
  {
    key: 'soft',
    label: '极柔通透',
    values: {
      refract: 10,
      dispersion: 0,
      mirror: 0.25,
      specular: 1.15,
      bevel: 36,
      magnify: 0.02,
      frost: 0.14,
      caustic: 0.6,
    },
  },
]

const OPTICS_SLIDERS: readonly OpticsSliderSpec[] = [
  { key: 'refract', label: '边缘折射强度', hint: '调低减少上下边文字碎影', min: 0, max: 48, step: 1, digits: 0 },
  { key: 'dispersion', label: '彩虹色散', hint: '归 0 彻底消除彩色锯齿点', min: 0, max: 0.3, step: 0.005, digits: 3 },
  { key: 'mirror', label: '边缘环境反光', hint: '周围色彩与文字镜像强度', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'specular', label: '边缘高光 / 亮线', hint: '菲涅尔玻璃反光与描边', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'bevel', label: '斜面厚度（Bevel）', hint: '上下左右圆弧厚边宽窄', min: 16, max: 72, step: 1, digits: 0 },
  { key: 'magnify', label: '中心放大率', hint: '中间凸透镜微放大倍率', min: 0, max: 0.2, step: 0.005, digits: 3 },
  { key: 'frost', label: '轻微磨砂（Frost）', hint: '柔化边缘锯齿、保持通透', min: 0, max: 0.5, step: 0.01, digits: 2 },
  { key: 'caustic', label: '底部焦散', hint: '底边暖光亮斑聚集强度', min: 0, max: 2.2, step: 0.05, digits: 2 },
]

const backdrop = shallowRef<StageBackdrop>('light')
const rangeTab = shallowRef<'day' | 'week' | 'month' | 'year'>('week')
const sectionTab = shallowRef<'overview' | 'analytics' | 'reports' | 'settings'>('analytics')
const sizeTab = shallowRef<'sm' | 'md' | 'lg'>('md')
const optics = reactive<GlassOpticsConfig>({ ...DEFAULT_GLASS_OPTICS })
const copied = shallowRef(false)
let copyFeedbackTimer = 0

const rangeTabsRef = useTemplateRef('rangeTabs')
const sectionTabsRef = useTemplateRef('sectionTabs')

const appearance = computed<'light' | 'dark'>(() => (backdrop.value === 'dark' ? 'dark' : 'light'))

const activePreset = computed<OpticsPresetKey | null>(() => {
  for (const preset of OPTICS_PRESETS) {
    const matched = OPTICS_SLIDERS.every((s) => Math.abs(optics[s.key] - preset.values[s.key]) < 1e-4)
    if (matched) return preset.key
  }
  return null
})

function applyPreset(values: Readonly<GlassOpticsConfig>) {
  Object.assign(optics, values)
}

function resetOptics() {
  Object.assign(optics, DEFAULT_GLASS_OPTICS)
}

function updateOptic(key: keyof GlassOpticsConfig, event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isNaN(value)) {
    optics[key] = value
  }
}

function formatValue(spec: OpticsSliderSpec) {
  return optics[spec.key].toFixed(spec.digits)
}

async function copyOpticsJson() {
  const payload = JSON.stringify(
    {
      refract: Number(optics.refract.toFixed(2)),
      dispersion: Number(optics.dispersion.toFixed(3)),
      mirror: Number(optics.mirror.toFixed(2)),
      specular: Number(optics.specular.toFixed(2)),
      bevel: Number(optics.bevel.toFixed(2)),
      magnify: Number(optics.magnify.toFixed(3)),
      frost: Number(optics.frost.toFixed(2)),
      caustic: Number(optics.caustic.toFixed(2)),
    },
    null,
    2,
  )
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload)
      ok = true
    }
  } catch {
    // 非安全上下文或权限受限时回退至临时文本域复制
  }
  if (!ok) {
    const ta = document.createElement('textarea')
    ta.value = payload
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    try {
      document.execCommand('copy')
      ok = true
    } finally {
      document.body.removeChild(ta)
    }
  }
  if (ok) {
    copied.value = true
    clearTimeout(copyFeedbackTimer)
    copyFeedbackTimer = window.setTimeout(() => {
      copied.value = false
    }, 1800)
  }
}

onBeforeUnmount(() => {
  clearTimeout(copyFeedbackTimer)
})

const RANGE_OPTIONS: readonly GlassTabOption<'day' | 'week' | 'month' | 'year'>[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
]

const SECTION_OPTIONS: readonly GlassTabOption<'overview' | 'analytics' | 'reports' | 'settings'>[] = [
  { value: 'overview', label: '概览', icon: 'grid' },
  { value: 'analytics', label: '剪贴板', icon: 'clipboard' },
  { value: 'reports', label: '翻译', icon: 'translate' },
  { value: 'settings', label: '设置', icon: 'settings' },
]

const SIZE_OPTIONS: readonly { value: 'sm' | 'md' | 'lg'; label: string }[] = [
  { value: 'sm', label: '小 · 28px' },
  { value: 'md', label: '标准 · 32px' },
  { value: 'lg', label: '大 · 40px' },
]

const BACKDROP_OPTIONS: readonly { value: StageBackdrop; label: string }[] = [
  { value: 'light', label: '浅底' },
  { value: 'dark', label: '深底' },
  { value: 'vivid', label: '渐变彩底' },
]

watch([backdrop, sizeTab], () => {
  void nextTick(() => {
    rangeTabsRef.value?.remeasure()
    sectionTabsRef.value?.remeasure()
  })
})
</script>

<template>
  <section class="lg-test-wrap" aria-label="Liquid Glass 官网组件 1:1 翻译测试">
    <div class="lg-test-header">
      <div class="lg-test-title">
        <strong>GlassTabs · 常驻通透液态玻璃透镜</strong>
        <span>选中态常驻清透折射玻璃透镜，点击或按住左右拖动触发果冻膨胀与折射穿越</span>
      </div>
      <div class="lg-test-controls">
        <div class="lg-pill-group" role="group" aria-label="控件尺寸">
          <button
            v-for="s in SIZE_OPTIONS"
            :key="s.value"
            type="button"
            class="lg-ctrl-btn"
            :class="{ 'is-active': sizeTab === s.value }"
            @click="sizeTab = s.value"
          >
            {{ s.label }}
          </button>
        </div>
      </div>
    </div>

    <!-- 官网同款独立画布舞台：默认清爽明亮底板，支持切换深底与渐变彩底对比折射 -->
    <div class="lg-stage" :class="`stage-${backdrop}`">
      <div class="lg-stage-row">
        <span class="lg-row-tag">纯文本分段</span>
        <GlassTabs
          ref="rangeTabs"
          v-model="rangeTab"
          aria-label="Range"
          :options="RANGE_OPTIONS"
          :size="sizeTab"
          :appearance="appearance"
          :optics="optics"
        />
      </div>

      <div class="lg-stage-row">
        <span class="lg-row-tag">图标 + 中文</span>
        <GlassTabs
          ref="sectionTabs"
          v-model="sectionTab"
          aria-label="功能分组"
          :options="SECTION_OPTIONS"
          :size="sizeTab"
          :appearance="appearance"
          :optics="optics"
        />
      </div>

      <div class="lg-stage-footer">
        <div class="lg-backdrop-switch" role="group" aria-label="测试画布背景">
          <button
            v-for="bg in BACKDROP_OPTIONS"
            :key="bg.value"
            type="button"
            class="lg-bg-btn"
            :class="{ 'is-active': backdrop === bg.value }"
            @click="backdrop = bg.value"
          >
            {{ bg.label }}
          </button>
        </div>
        <span class="lg-status-readout">当前选中：{{ rangeTab }} / {{ sectionTab }}</span>
      </div>
    </div>

    <!-- 实时光学调参面板：拖动即时重绘单帧，停手回归 0% GPU 休眠 -->
    <div class="lg-tuner" aria-label="实时光学调参面板">
      <div class="lg-tuner-head">
        <div class="lg-tuner-presets" role="group" aria-label="快捷光学预设">
          <span class="lg-tuner-title">光学调参</span>
          <button
            v-for="preset in OPTICS_PRESETS"
            :key="preset.key"
            type="button"
            class="lg-preset-btn"
            :class="{ 'is-active': activePreset === preset.key }"
            @click="applyPreset(preset.values)"
          >
            {{ preset.label }}
          </button>
        </div>
        <div class="lg-tuner-actions">
          <button
            type="button"
            class="lg-action-btn is-primary"
            :class="{ 'is-copied': copied }"
            @click="copyOpticsJson"
          >
            {{ copied ? '已复制参数' : '复制参数' }}
          </button>
          <button type="button" class="lg-action-btn" @click="resetOptics">重置</button>
        </div>
      </div>

      <div class="lg-tuner-grid">
        <label v-for="spec in OPTICS_SLIDERS" :key="spec.key" class="lg-slider-card" :title="spec.hint">
          <div class="lg-slider-meta">
            <span class="lg-slider-label">{{ spec.label }}</span>
            <span class="lg-slider-val">{{ formatValue(spec) }}</span>
          </div>
          <input
            type="range"
            class="lg-slider-input"
            :min="spec.min"
            :max="spec.max"
            :step="spec.step"
            :value="optics[spec.key]"
            @input="updateOptic(spec.key, $event)"
          />
          <span class="lg-slider-hint">{{ spec.hint }}</span>
        </label>
      </div>
    </div>
  </section>
</template>

<style scoped>
.lg-test-wrap {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.lg-test-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.lg-test-title {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.lg-test-title strong {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text);
}

.lg-test-title span {
  font-size: 11.5px;
  color: var(--text-2);
}

.lg-test-controls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.lg-pill-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--well-bg);
}

.lg-ctrl-btn {
  height: 24px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}

.lg-ctrl-btn:hover {
  color: var(--text);
}

.lg-ctrl-btn.is-active {
  background: var(--surface-2);
  color: var(--text);
  font-weight: 600;
}

/* 独立测试画布舞台：留足上下空间（padTop/padBottom）让原版 +35% 透镜完整膨胀无裁切 */
.lg-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 34px;
  min-height: 320px;
  padding: 46px 28px 24px;
  border-radius: 18px;
  border: 1px solid var(--line);
  overflow: visible;
}

.lg-stage.stage-light {
  background-color: #f5f5f7;
  color: #1d1d1f;
  border-color: rgba(0, 0, 0, 0.08);
}

.lg-stage.stage-dark {
  background-color: #141519;
  color: #f5f5f7;
  border-color: rgba(255, 255, 255, 0.1);
}

.lg-stage.stage-vivid {
  background-color: #eef2ff;
  background-image:
    radial-gradient(circle at 22% 28%, rgba(56, 189, 248, 0.45), transparent 46%),
    radial-gradient(circle at 78% 30%, rgba(244, 114, 182, 0.42), transparent 48%),
    radial-gradient(circle at 52% 84%, rgba(167, 139, 250, 0.36), transparent 52%),
    linear-gradient(135deg, #f8fafc 0%, #e0e7ff 100%);
  color: #1e293b;
  border-color: rgba(99, 102, 241, 0.18);
}

.lg-stage-row {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.lg-row-tag {
  font-size: 11px;
  font-weight: 500;
  opacity: 0.56;
  letter-spacing: 0.02em;
}

.lg-stage-footer {
  width: 100%;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid currentColor;
  border-top-color: color-mix(in srgb, currentColor 10%, transparent);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.lg-backdrop-switch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.lg-bg-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  background: color-mix(in srgb, currentColor 4%, transparent);
  color: inherit;
  font-size: 11.5px;
  font-weight: 500;
  opacity: 0.72;
  cursor: pointer;
  transition: opacity 140ms ease, background 140ms ease, border-color 140ms ease;
}

.lg-bg-btn:hover {
  opacity: 1;
}

.lg-bg-btn.is-active {
  opacity: 1;
  font-weight: 600;
  background: color-mix(in srgb, currentColor 12%, transparent);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
}

.lg-status-readout {
  font-size: 11.5px;
  font-family: var(--font-mono);
  opacity: 0.62;
}

/* 极简实时光学调参面板 */
.lg-tuner {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid var(--line);
  background: var(--surface);
}

.lg-tuner-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.lg-tuner-presets {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.lg-tuner-title {
  font-size: 12px;
  font-weight: 650;
  color: var(--text);
  margin-right: 4px;
}

.lg-preset-btn {
  height: 25px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--well-bg);
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.lg-preset-btn:hover {
  color: var(--text);
  border-color: var(--line-2, var(--line));
}

.lg-preset-btn.is-active {
  background: var(--accent-soft, color-mix(in srgb, var(--accent, #2563eb) 14%, transparent));
  border-color: color-mix(in srgb, var(--accent, #2563eb) 42%, transparent);
  color: var(--accent, #2563eb);
  font-weight: 600;
}

.lg-tuner-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lg-action-btn {
  height: 25px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.lg-action-btn:hover {
  background: var(--well-bg);
  color: var(--text);
}

.lg-action-btn.is-primary {
  background: var(--surface-2);
  color: var(--text);
  font-weight: 600;
}

.lg-action-btn.is-copied {
  border-color: rgba(16, 185, 129, 0.45);
  color: #10b981;
}

.lg-tuner-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}

@media (max-width: 560px) {
  .lg-tuner-grid {
    grid-template-columns: 1fr;
  }
}

.lg-slider-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
  background: var(--well-bg);
}

.lg-slider-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.lg-slider-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.lg-slider-val {
  font-size: 11.5px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  opacity: 0.85;
}

.lg-slider-input {
  width: 100%;
  height: 16px;
  margin: 0;
  accent-color: var(--accent, #2563eb);
  cursor: pointer;
}

.lg-slider-hint {
  font-size: 10.5px;
  color: var(--text-2);
  opacity: 0.78;
  line-height: 1.3;
}
</style>
