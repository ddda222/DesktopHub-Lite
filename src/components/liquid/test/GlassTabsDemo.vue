<script setup lang="ts">
/**
 * GlassTabsDemo — 「动画示例包 -> 测试」栏目独立验收画布。
 *
 * 提供贴近官网 liquidglass.onemorethink.dev 的清爽舞台环境（默认明亮浅底，支持一键切换浅底 / 深底 / 彩底），
 * 1:1 展示纯文本、图标+文字及大尺寸三种官网原版 GlassTabs 效果，支持点击滑行与按住拖动穿越选项。
 */
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import GlassTabs, { type GlassTabOption } from './GlassTabs.vue'

type StageBackdrop = 'light' | 'dark' | 'vivid'

const backdrop = shallowRef<StageBackdrop>('light')
const rangeTab = shallowRef<'day' | 'week' | 'month' | 'year'>('week')
const sectionTab = shallowRef<'overview' | 'analytics' | 'reports' | 'settings'>('overview')
const sizeTab = shallowRef<'sm' | 'md' | 'lg'>('md')

const rangeTabsRef = useTemplateRef('rangeTabs')
const sectionTabsRef = useTemplateRef('sectionTabs')

const appearance = computed<'light' | 'dark'>(() => (backdrop.value === 'dark' ? 'dark' : 'light'))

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
        <strong>GlassTabs · 官网 1:1 原版翻译</strong>
        <span>点击切换，或按住滑块左右拖动穿越选项，观察原版 WebGL2 透镜折射放大与回弹</span>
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
  transition: background-color 200ms ease, color 200ms ease;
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
</style>
