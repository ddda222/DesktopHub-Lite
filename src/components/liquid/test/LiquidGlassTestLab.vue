<script setup lang="ts">
/**
 * LiquidGlassTestLab — 「动画包示例 → 测试」综合液态玻璃试验台。
 *
 * 汇聚 6 组 1:1 忠实翻译自 liquidglass.onemorethink.dev 的原味 Vue 3 液态玻璃组件：
 * 1. 分段导航 GlassTabs（常驻清透折射透镜）
 * 2. 开关 GlassSwitchExact + 推子 GlassSliderExact（直连 runtime.ts，共享 1 个 WebGL2 Context）
 * 3. 按压按钮 GlassButtonExact + 共享透镜按钮组 GlassButtonGroupExact（含 reveal 展字）
 * 4. 液滴融合主按钮 GlassActionButtonExact（独立水滴 SDF 融汇 + 成功脉冲绘勾 + 逐字显现）
 * 5. 拉丝滑动确认 GlassSlideToConfirmExact（尾部拉丝缩颈 + 轨道薄膜鼓包 + 撞墙压扁 + 确认变形）
 *
 * 全场统一订阅 `src/lib/liquidGlass/opticsConfig.ts`：顶部提供舞台底色切换、4 组快捷预设、
 * 可折叠 8 项实时光学微调抽屉与一键复制 JSON，整页 WebGL2 Context 恒定 ≤ 2 个。
 */
import { computed, nextTick, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import {
  GLASS_OPTICS_PRESETS,
  GLASS_OPTICS_SLIDERS,
  activeGlassOpticsPreset,
  applyGlassOpticsPreset,
  glassOptics,
  resetGlassOptics,
  serializeGlassOptics,
  setGlassOpticValue,
  type GlassOpticsSliderSpec,
} from '@/lib/liquidGlass/opticsConfig'
import GlassTabs, { type GlassTabOption } from './GlassTabs.vue'
import GlassSwitchExact from './GlassSwitchExact.vue'
import GlassSliderExact from './GlassSliderExact.vue'
import GlassButtonExact from './GlassButtonExact.vue'
import GlassButtonGroupExact from './GlassButtonGroupExact.vue'
import GlassButtonGroupItemExact from './GlassButtonGroupItemExact.vue'
import GlassActionButtonExact from './GlassActionButtonExact.vue'
import GlassSlideToConfirmExact from './GlassSlideToConfirmExact.vue'
import CausticBackdropTest, { type CausticVariant } from './CausticBackdropTest.vue'
import IslandLiquidChargeDemo from './IslandLiquidChargeDemo.vue'
import GlassCardPopupLab from './GlassCardPopupLab.vue'

type StageBackdrop = 'light' | 'dark' | 'vivid' | 'caustic'

const DEFAULT_CAUSTIC_INTENSITY = 1.15
const DEFAULT_CAUSTIC_SPEED = 1.6
const DEFAULT_PREVIEW_INTENSITY = 1.2

const backdrop = shallowRef<StageBackdrop>('light')
const causticIntensity = shallowRef(DEFAULT_CAUSTIC_INTENSITY)
const causticSpeed = shallowRef(DEFAULT_CAUSTIC_SPEED)
const previewCausticVariant = shallowRef<CausticVariant>('light')
const previewCausticIntensity = shallowRef(DEFAULT_PREVIEW_INTENSITY)
const previewCausticSpeed = shallowRef(DEFAULT_CAUSTIC_SPEED)
const tunerOpen = shallowRef(false)
const copied = shallowRef(false)
let copyFeedbackTimer = 0

// 01 · GlassTabs 状态
const sizeTab = shallowRef<'sm' | 'md' | 'lg'>('md')
const rangeTab = shallowRef<'day' | 'week' | 'month' | 'year'>('week')
const sectionTab = shallowRef<'overview' | 'analytics' | 'reports' | 'settings'>('analytics')
const rangeTabsRef = useTemplateRef('rangeTabs')
const sectionTabsRef = useTemplateRef('sectionTabs')

// 02 · Switch & Slider 状态
const swBlue = shallowRef(true)
const swGreen = shallowRef(true)
const swViolet = shallowRef(false)
const sliderVol = shallowRef(64)
const sliderBright = shallowRef(42)

// 03 · Button & Group 点击反馈
const lastButtonAction = shallowRef('悬停体验双轴晃动，按住可拉拽橡胶绳牵引')

// 04 · ActionButton 模拟异步与复位
const actionClearResetKey = shallowRef(0)
const actionTintedResetKey = shallowRef(0)

// 05 · SlideToConfirm 复位引用
const slidePrimaryRef = useTemplateRef('slidePrimary')
const slideEmeraldRef = useTemplateRef('slideEmerald')

const appearance = computed<'light' | 'dark'>(() => (backdrop.value === 'dark' ? 'dark' : 'light'))

const BACKDROP_OPTIONS: readonly { value: StageBackdrop; label: string }[] = [
  { value: 'light', label: '浅底' },
  { value: 'dark', label: '深底' },
  { value: 'vivid', label: '渐变彩底' },
  { value: 'caustic', label: '焦散水光' },
]

const SIZE_OPTIONS: readonly { value: 'sm' | 'md' | 'lg'; label: string }[] = [
  { value: 'sm', label: '28px' },
  { value: 'md', label: '32px' },
  { value: 'lg', label: '40px' },
]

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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function runDeployDemo() {
  return delay(1450)
}

function runSyncDemo() {
  return delay(1350)
}

function runSlideConfirm() {
  return delay(1100)
}

function onSliderInput(key: GlassOpticsSliderSpec['key'], event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  setGlassOpticValue(key, value)
}

function formatSliderVal(spec: GlassOpticsSliderSpec) {
  return glassOptics[spec.key].toFixed(spec.digits)
}

async function copyOpticsJson() {
  const payload = serializeGlassOptics()
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload)
      ok = true
    }
  } catch {
    // 非 HTTPS / 权限受限时走降级复制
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

function resetActionButtons() {
  actionClearResetKey.value += 1
  actionTintedResetKey.value += 1
}

function resetSlideDemos() {
  slidePrimaryRef.value?.reset()
  slideEmeraldRef.value?.reset()
}

watch([backdrop, sizeTab, causticIntensity], () => {
  void nextTick(() => {
    rangeTabsRef.value?.remeasure()
    sectionTabsRef.value?.remeasure()
  })
})

function onCausticIntensityInput(event: Event) {
  causticIntensity.value = Number((event.target as HTMLInputElement).value)
}

function onCausticSpeedInput(event: Event) {
  causticSpeed.value = Number((event.target as HTMLInputElement).value)
}

function resetStageCaustic() {
  causticIntensity.value = DEFAULT_CAUSTIC_INTENSITY
  causticSpeed.value = DEFAULT_CAUSTIC_SPEED
}

function onPreviewCausticIntensityInput(event: Event) {
  previewCausticIntensity.value = Number((event.target as HTMLInputElement).value)
}

function onPreviewCausticSpeedInput(event: Event) {
  previewCausticSpeed.value = Number((event.target as HTMLInputElement).value)
}

function resetPreviewCaustic() {
  previewCausticIntensity.value = DEFAULT_PREVIEW_INTENSITY
  previewCausticSpeed.value = DEFAULT_CAUSTIC_SPEED
}

function applyCausticToStage() {
  causticIntensity.value = previewCausticIntensity.value
  causticSpeed.value = previewCausticSpeed.value
  backdrop.value = 'caustic'
}

onBeforeUnmount(() => {
  clearTimeout(copyFeedbackTimer)
})
</script>

<template>
  <section class="lg-lab" aria-label="液态玻璃组件 1:1 综合试验台">
    <!-- 顶部固定控制条：舞台底色 + 快捷预设 + 可折叠 8 项微调抽屉 -->
    <header class="lg-toolbar">
      <div class="lg-toolbar-row">
        <div class="lg-seg-group" role="group" aria-label="测试画布背景">
          <button
            v-for="bg in BACKDROP_OPTIONS"
            :key="bg.value"
            type="button"
            class="lg-seg-btn"
            :class="{ 'is-active': backdrop === bg.value }"
            @click="backdrop = bg.value"
          >
            {{ bg.label }}
          </button>
        </div>

        <div v-if="backdrop === 'caustic'" class="lg-caustic-controls" role="group" aria-label="焦散水光实时微调">
          <label class="lg-caustic-inline" title="调节丝纸水光焦散细丝与交汇高光强度">
            <span>强度</span>
            <input
              type="range"
              class="lg-caustic-range"
              min="0.4"
              max="2.5"
              step="0.05"
              :value="causticIntensity"
              @input="onCausticIntensityInput"
            />
            <span class="lg-caustic-val">{{ causticIntensity.toFixed(2) }}</span>
          </label>
          <label class="lg-caustic-inline" title="调节焦散水波流动速率（平滑变速）">
            <span>流速</span>
            <input
              type="range"
              class="lg-caustic-range"
              min="0.3"
              max="3.5"
              step="0.05"
              :value="causticSpeed"
              @input="onCausticSpeedInput"
            />
            <span class="lg-caustic-val">{{ causticSpeed.toFixed(2) }}×</span>
          </label>
          <button type="button" class="lg-caustic-reset-btn" title="恢复默认强度与流速" @click="resetStageCaustic">
            重置
          </button>
        </div>

        <div class="lg-preset-bar" role="group" aria-label="光学预设切换">
          <button
            v-for="preset in GLASS_OPTICS_PRESETS"
            :key="preset.id"
            type="button"
            class="lg-preset-btn"
            :class="{ 'is-active': activeGlassOpticsPreset === preset.id }"
            :title="preset.description"
            @click="applyGlassOpticsPreset(preset.id)"
          >
            {{ preset.label }}
          </button>
        </div>

        <div class="lg-toolbar-right">
          <button
            type="button"
            class="lg-toggle-btn"
            :class="{ 'is-open': tunerOpen }"
            :aria-expanded="tunerOpen"
            @click="tunerOpen = !tunerOpen"
          >
            {{ tunerOpen ? '收起微调' : '微调光学参数' }}
          </button>
        </div>
      </div>

      <!-- 可折叠 8 项实时微调抽屉：默认收起，展开后全场组件实时联动、松手自动 0% GPU 休眠 -->
      <div v-if="tunerOpen" class="lg-tuner-drawer">
        <div class="lg-tuner-drawer-head">
          <span class="lg-tuner-note">拖动滑块实时刷新全场 6 组液态玻璃组件，自动记忆至本地</span>
          <div class="lg-tuner-actions">
            <button
              type="button"
              class="lg-action-btn is-primary"
              :class="{ 'is-copied': copied }"
              @click="copyOpticsJson"
            >
              {{ copied ? '已复制 JSON' : '复制参数' }}
            </button>
            <button type="button" class="lg-action-btn" @click="resetGlassOptics">重置定版</button>
          </div>
        </div>
        <div class="lg-tuner-grid">
          <label v-for="spec in GLASS_OPTICS_SLIDERS" :key="spec.key" class="lg-slider-card" :title="spec.hint">
            <div class="lg-slider-meta">
              <span class="lg-slider-label">{{ spec.label }}</span>
              <span class="lg-slider-val">{{ formatSliderVal(spec) }}</span>
            </div>
            <input
              type="range"
              class="lg-slider-input"
              :min="spec.min"
              :max="spec.max"
              :step="spec.step"
              :value="glassOptics[spec.key]"
              @input="onSliderInput(spec.key, $event)"
            />
            <span class="lg-slider-hint">{{ spec.hint }}</span>
          </label>
        </div>
      </div>
    </header>

    <!-- 统一试验舞台：浅底 / 深底 / 渐变彩底 / 焦散水光实时联动全部组件 -->
    <div class="lg-stage" :class="`stage-${backdrop}`">
      <div v-if="backdrop === 'caustic'" class="lg-stage-caustic-layer" aria-hidden="true">
        <CausticBackdropTest variant="light" :intensity="causticIntensity" :speed="causticSpeed" />
      </div>

      <!-- 00 · 灵动岛透明玻璃液态充能波浪进度预览 -->
      <article class="lg-section lg-section-featured">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">00</span>
            <strong>灵动岛液态充能 · IslandLiquidCharge</strong>
            <span class="lg-sub">透明玻璃胶囊 + 横向电池流波 / 纵向蓄水晃动 + 双层反色文字</span>
          </div>
        </div>
        <IslandLiquidChargeDemo :appearance="appearance" />
      </article>

      <!-- 01 · 分段导航 GlassTabs -->
      <article class="lg-section">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">01</span>
            <strong>分段导航 · GlassTabs</strong>
            <span class="lg-sub">常驻清透折射透镜 · 点击飞跃 / 按住拖动穿越</span>
          </div>
          <div class="lg-mini-pills" role="group" aria-label="分段尺寸">
            <button
              v-for="s in SIZE_OPTIONS"
              :key="s.value"
              type="button"
              class="lg-mini-btn"
              :class="{ 'is-active': sizeTab === s.value }"
              @click="sizeTab = s.value"
            >
              {{ s.label }}
            </button>
          </div>
        </div>
        <div class="lg-showcase-col">
          <GlassTabs
            ref="rangeTabs"
            v-model="rangeTab"
            aria-label="Range"
            :options="RANGE_OPTIONS"
            :size="sizeTab"
            :appearance="appearance"
          />
          <GlassTabs
            ref="sectionTabs"
            v-model="sectionTab"
            aria-label="功能分组"
            :options="SECTION_OPTIONS"
            :size="sizeTab"
            :appearance="appearance"
          />
        </div>
      </article>

      <!-- 02 · 开关 GlassSwitch + 推子 GlassSlider -->
      <article class="lg-section">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">02</span>
            <strong>开关与推子 · GlassSwitch &amp; GlassSlider</strong>
            <span class="lg-sub">按下 / 轻甩化作清透透镜折射彩轨，拖动推子感受速度流体拉伸</span>
          </div>
        </div>
        <div class="lg-controls-split">
          <div class="lg-switch-col">
            <GlassSwitchExact
              v-model="swBlue"
              label="液态透镜通知"
              description="按住拖动或轻甩体验 1.55× 折射鼓胀"
              color="#3291FF"
              :appearance="appearance"
            />
            <GlassSwitchExact
              v-model="swGreen"
              label="全局静默同步"
              description="翠绿导轨 · 原版 iOS 比例"
              color="#22C55E"
              :appearance="appearance"
            />
            <GlassSwitchExact
              v-model="swViolet"
              label="高能效休眠"
              description="紫罗兰导轨 · 静止 0% GPU"
              color="#8B5CF6"
              :appearance="appearance"
            />
          </div>
          <div class="lg-slider-col">
            <GlassSliderExact
              v-model="sliderVol"
              label="主音量 · 流晶蓝"
              color="#3291FF"
              start-icon="volume"
              :appearance="appearance"
            />
            <GlassSliderExact
              v-model="sliderBright"
              label="环境亮度 · 琥珀橙"
              color="#F97316"
              start-icon="sun"
              end-icon="moon"
              :appearance="appearance"
            />
          </div>
        </div>
      </article>

      <!-- 03 · 按压按钮 GlassButton + 共享透镜按钮组 GlassButtonGroup -->
      <article class="lg-section">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">03</span>
            <strong>按压按钮与共享透镜组 · GlassButton &amp; ButtonGroup</strong>
            <span class="lg-sub">{{ lastButtonAction }}</span>
          </div>
        </div>
        <div class="lg-showcase-wrap">
          <GlassButtonExact
            material="clear"
            size="md"
            icon="sparkles"
            icon-position="start"
            :appearance="appearance"
            @click="lastButtonAction = '触发：清透液态按钮（支持悬停晃动与拉拽）'"
          >
            立即体验
          </GlassButtonExact>
          <GlassButtonExact
            material="tinted"
            size="md"
            icon="chevron-right"
            bg-color="#3291FF"
            text-color="#ffffff"
            :appearance="appearance"
            @click="lastButtonAction = '触发：流晶蓝染色玻璃按钮'"
          >
            流晶主按钮
          </GlassButtonExact>
          <GlassButtonExact
            material="tinted"
            size="md"
            icon="save"
            icon-position="start"
            :bg-color="appearance === 'dark' ? '#f5f5f7' : '#171717'"
            :text-color="appearance === 'dark' ? '#171717' : '#ffffff'"
            :appearance="appearance"
            @click="lastButtonAction = '触发：高对比深浅反色按钮'"
          >
            保存配置
          </GlassButtonExact>
        </div>
        <div class="lg-showcase-wrap">
          <!-- 共享单块清透玻璃透镜 + 悬停 reveal 展字 -->
          <GlassButtonGroupExact aria-label="快捷操作组" material="clear" size="md" :appearance="appearance">
            <GlassButtonGroupItemExact
              icon="back"
              reveal="返回"
              @click="lastButtonAction = '按钮组：点击了「返回」'"
            />
            <GlassButtonGroupItemExact
              icon="copy"
              reveal="复制"
              @click="lastButtonAction = '按钮组：点击了「复制」'"
            />
            <span class="gbg-sep" role="separator" aria-orientation="vertical" />
            <GlassButtonGroupItemExact
              icon="bookmark"
              reveal="收藏"
              @click="lastButtonAction = '按钮组：点击了「收藏」'"
            />
            <GlassButtonGroupItemExact
              icon="trash"
              reveal="删除"
              @click="lastButtonAction = '按钮组：点击了「删除」'"
            />
          </GlassButtonGroupExact>

          <!-- 文本 + 图标混合组 -->
          <GlassButtonGroupExact aria-label="内容编辑组" material="clear" size="md" :appearance="appearance">
            <GlassButtonGroupItemExact @click="lastButtonAction = '按钮组：归档'">归档</GlassButtonGroupItemExact>
            <GlassButtonGroupItemExact @click="lastButtonAction = '按钮组：置顶'">置顶</GlassButtonGroupItemExact>
            <span class="gbg-sep" role="separator" aria-orientation="vertical" />
            <GlassButtonGroupItemExact
              icon="more"
              reveal="更多"
              @click="lastButtonAction = '按钮组：更多操作'"
            />
          </GlassButtonGroupExact>
        </div>
      </article>

      <!-- 04 · 液滴融合主按钮 GlassActionButton -->
      <article class="lg-section">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">04</span>
            <strong>液滴融合主按钮 · GlassActionButton</strong>
            <span class="lg-sub">点击后右侧独立玻璃水滴 SDF 融汇吸入 → 转圈 → 成功脉冲绘勾 + 逐字显现</span>
          </div>
          <button type="button" class="lg-mini-btn" @click="resetActionButtons">一键复位</button>
        </div>
        <div class="lg-showcase-wrap">
          <GlassActionButtonExact
            label="发布更新"
            pending-label="正在融汇部署"
            success-label="已发布完成"
            :on-action="runDeployDemo"
            :reset-after="2400"
            :reset-key="actionClearResetKey"
            material="clear"
            size="lg"
            :appearance="appearance"
          />
          <GlassActionButtonExact
            label="同步云端"
            pending-label="正在同步中"
            success-label="同步已就绪"
            :on-action="runSyncDemo"
            :reset-after="2400"
            :reset-key="actionTintedResetKey"
            material="tinted"
            size="lg"
            :bg-color="appearance === 'dark' ? '#3291FF' : '#171717'"
            text-color="#ffffff"
            :appearance="appearance"
          />
        </div>
      </article>

      <!-- 05 · 拉丝滑动确认 GlassSlideToConfirm -->
      <article class="lg-section">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">05</span>
            <strong>拉丝滑动确认 · GlassSlideToConfirm</strong>
            <span class="lg-sub">拖拽折射填充条 + 尾部拉丝缩颈 + 轨道鼓包 + 中途撞墙压扁 + 拉满变形对勾</span>
          </div>
          <button type="button" class="lg-mini-btn" @click="resetSlideDemos">重置再试</button>
        </div>
        <div class="lg-slide-grid">
          <GlassSlideToConfirmExact
            ref="slidePrimary"
            label="向右滑动确认发送"
            pending-label="处理中"
            success-label="已确认"
            :on-confirm="runSlideConfirm"
            fill-color="#3291FF"
            :appearance="appearance"
            size="md"
          />
          <GlassSlideToConfirmExact
            ref="slideEmerald"
            label="滑动解锁流晶模式"
            pending-label="解锁中"
            success-label="已解锁"
            :on-confirm="runSlideConfirm"
            fill-color="#10B981"
            :appearance="appearance"
            size="md"
          />
        </div>
      </article>

      <!-- 06 · 丝纸焦散水光背景独立预览窗 -->
      <article class="lg-section">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">06</span>
            <strong>丝纸焦散水光背景 · CausticBackdrop</strong>
            <span class="lg-sub">棉质纸纤基底 + 三族域扭曲水光焦散细丝 + 偶发冰蓝星芒交汇</span>
          </div>
          <div class="lg-mini-pills" role="group" aria-label="丝纸焦散预览控制">
            <button
              type="button"
              class="lg-mini-btn"
              :class="{ 'is-active': previewCausticVariant === 'light' }"
              @click="previewCausticVariant = 'light'"
            >
              丝纸浅底
            </button>
            <button
              type="button"
              class="lg-mini-btn"
              :class="{ 'is-active': previewCausticVariant === 'dark' }"
              @click="previewCausticVariant = 'dark'"
            >
              深墨暗底
            </button>
            <button
              type="button"
              class="lg-mini-btn"
              :class="{ 'is-active': backdrop === 'caustic' }"
              @click="applyCausticToStage"
            >
              {{ backdrop === 'caustic' ? '已作为舞台背景' : '设为全场背景' }}
            </button>
          </div>
        </div>

        <div class="lg-caustic-preview-box" :class="`is-${previewCausticVariant}`">
          <CausticBackdropTest
            :variant="previewCausticVariant"
            :intensity="previewCausticIntensity"
            :speed="previewCausticSpeed"
          />
          <div class="lg-caustic-preview-overlay">
            <div class="lg-caustic-preview-copy">
              <strong>{{ previewCausticVariant === 'light' ? 'Silk Paper Caustic · 浅色棉纸焦散' : 'Deep Ink Caustic · 深墨水光焦散' }}</strong>
              <span>0.75× 分辨率缩放 · DPR ≤ 2 · 离屏与减弱动效自动休眠</span>
            </div>
            <div class="lg-caustic-preview-sliders">
              <label class="lg-caustic-preview-slider">
                <span>强度</span>
                <input
                  type="range"
                  class="lg-caustic-range"
                  min="0.4"
                  max="2.5"
                  step="0.05"
                  :value="previewCausticIntensity"
                  @input="onPreviewCausticIntensityInput"
                />
                <span class="lg-caustic-val">{{ previewCausticIntensity.toFixed(2) }}</span>
              </label>
              <label class="lg-caustic-preview-slider">
                <span>流速</span>
                <input
                  type="range"
                  class="lg-caustic-range"
                  min="0.3"
                  max="3.5"
                  step="0.05"
                  :value="previewCausticSpeed"
                  @input="onPreviewCausticSpeedInput"
                />
                <span class="lg-caustic-val">{{ previewCausticSpeed.toFixed(2) }}×</span>
              </label>
              <button
                type="button"
                class="lg-caustic-preview-reset"
                title="恢复默认强度与流速"
                @click="resetPreviewCaustic"
              >
                重置
              </button>
            </div>
          </div>
        </div>
      </article>
      <!-- 07 · 官网原味 GlassCard / GlassSelect(stretch) / GlassMenu(grow) 物理对照 -->
      <article class="lg-section">
        <div class="lg-section-head">
          <div class="lg-section-title">
            <span class="lg-badge">07</span>
            <strong>卡片与液态弹层 · GlassCard / Select(stretch) / Menu(grow)</strong>
            <span class="lg-sub">与顶部「流晶」灵动岛三形态同源：贴顶分层缩颈拉断 + 悬浮/刘海单弹簧倾泻生长</span>
          </div>
        </div>
        <GlassCardPopupLab :appearance="appearance" />
      </article>
    </div>
  </section>
</template>

<style scoped>
.lg-lab {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* 顶部固定控制条 */
.lg-toolbar {
  position: sticky;
  top: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 14px;
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  backdrop-filter: blur(12px);
}

.lg-toolbar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.lg-seg-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--well-bg);
}

.lg-seg-btn {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}

.lg-seg-btn:hover {
  color: var(--text);
}

.lg-seg-btn.is-active {
  background: var(--surface-2);
  color: var(--text);
  font-weight: 600;
}

.lg-preset-bar {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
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
}

.lg-preset-btn.is-active {
  background: var(--accent-soft, color-mix(in srgb, var(--accent, #2563eb) 14%, transparent));
  border-color: color-mix(in srgb, var(--accent, #2563eb) 42%, transparent);
  color: var(--accent, #2563eb);
  font-weight: 600;
}

.lg-toolbar-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lg-toggle-btn {
  height: 26px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}

.lg-toggle-btn.is-open {
  border-color: color-mix(in srgb, var(--accent, #2563eb) 48%, transparent);
  color: var(--accent, #2563eb);
}

/* 可折叠微调抽屉 */
.lg-tuner-drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.lg-tuner-drawer-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.lg-tuner-note {
  font-size: 11.5px;
  color: var(--text-2);
}

.lg-tuner-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lg-action-btn {
  height: 24px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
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
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px 10px;
}

@media (max-width: 820px) {
  .lg-tuner-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 500px) {
  .lg-tuner-grid {
    grid-template-columns: 1fr;
  }
}

.lg-slider-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
  background: var(--well-bg);
}

.lg-slider-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.lg-slider-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text);
}

.lg-slider-val {
  font-size: 11px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  opacity: 0.85;
}

.lg-slider-input {
  width: 100%;
  height: 15px;
  margin: 0;
  accent-color: var(--accent, #2563eb);
  cursor: pointer;
}

.lg-slider-hint {
  font-size: 10px;
  color: var(--text-2);
  opacity: 0.78;
  line-height: 1.3;
}

/* 统一试验画布舞台：不设背景过渡动画，保证切底瞬间像素级同步重拍 */
.lg-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 22px;
  padding: 26px 24px 36px;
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
    radial-gradient(circle at 18% 16%, rgba(56, 189, 248, 0.45), transparent 40%),
    radial-gradient(circle at 82% 22%, rgba(244, 114, 182, 0.42), transparent 42%),
    radial-gradient(circle at 26% 62%, rgba(52, 211, 153, 0.34), transparent 44%),
    radial-gradient(circle at 76% 78%, rgba(167, 139, 250, 0.42), transparent 46%),
    linear-gradient(135deg, #f8fafc 0%, #e0e7ff 100%);
  color: #1e293b;
  border-color: rgba(99, 102, 241, 0.18);
}

.lg-stage.stage-caustic {
  background-color: #f8f9fb;
  color: #141923;
  border-color: rgba(15, 23, 42, 0.09);
}

.lg-stage-caustic-layer {
  position: absolute;
  inset: 0;
  z-index: 0;
  border-radius: 17px;
  overflow: hidden;
  pointer-events: none;
}

.lg-caustic-controls {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.lg-caustic-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--well-bg);
  font-size: 11px;
  color: var(--text-2);
}

.lg-caustic-reset-btn {
  height: 26px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.lg-caustic-reset-btn:hover {
  background: var(--well-bg);
  color: var(--text);
}

.lg-caustic-range {
  width: 72px;
  margin: 0;
  accent-color: var(--accent, #3291ff);
  cursor: pointer;
}

.lg-caustic-val {
  min-width: 34px;
  text-align: right;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.lg-section {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 22px;
  padding: 20px 22px 30px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, currentColor 9%, transparent);
  background: color-mix(in srgb, currentColor 2.5%, transparent);
  overflow: visible;
}

.lg-stage.stage-caustic .lg-section {
  background: rgba(255, 255, 255, 0.44);
  border-color: rgba(15, 23, 42, 0.08);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72);
}

.lg-caustic-preview-box {
  position: relative;
  height: 178px;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid rgba(15, 23, 42, 0.1);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 4px 16px rgba(15, 23, 42, 0.06);
}

.lg-caustic-preview-box.is-dark {
  border-color: rgba(255, 255, 255, 0.14);
  color: #f1f5f9;
}

.lg-caustic-preview-box.is-light {
  color: #141923;
}

.lg-caustic-preview-overlay {
  position: relative;
  z-index: 1;
  height: 100%;
  padding: 16px 18px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.lg-caustic-preview-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.66);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.lg-caustic-preview-box.is-dark .lg-caustic-preview-copy {
  background: rgba(11, 13, 18, 0.62);
  border-color: rgba(255, 255, 255, 0.12);
}

.lg-caustic-preview-copy strong {
  font-size: 12px;
  font-weight: 650;
}

.lg-caustic-preview-copy span {
  font-size: 10.5px;
  opacity: 0.72;
}

.lg-caustic-preview-sliders {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.lg-caustic-preview-slider {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.72);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(15, 23, 42, 0.08);
  font-size: 11px;
  font-weight: 550;
}

.lg-caustic-preview-reset {
  height: 28px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.72);
  backdrop-filter: blur(12px);
  color: inherit;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
}

.lg-caustic-preview-reset:hover {
  background: rgba(255, 255, 255, 0.92);
}

.lg-caustic-preview-box.is-dark .lg-caustic-preview-slider,
.lg-caustic-preview-box.is-dark .lg-caustic-preview-reset {
  background: rgba(11, 13, 18, 0.68);
  border-color: rgba(255, 255, 255, 0.14);
}

.lg-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.lg-section-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.lg-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-family: var(--font-mono);
  font-weight: 700;
  background: color-mix(in srgb, currentColor 10%, transparent);
}

.lg-section-title strong {
  font-size: 13px;
  font-weight: 650;
}

.lg-sub {
  font-size: 11.5px;
  opacity: 0.62;
}

.lg-mini-pills {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.lg-mini-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  background: color-mix(in srgb, currentColor 4%, transparent);
  color: inherit;
  font-size: 11px;
  font-weight: 500;
  opacity: 0.78;
  cursor: pointer;
}

.lg-mini-btn:hover,
.lg-mini-btn.is-active {
  opacity: 1;
  background: color-mix(in srgb, currentColor 12%, transparent);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
  font-weight: 600;
}

.lg-showcase-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 28px;
  padding: 14px 0 6px;
}

.lg-showcase-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 20px 24px;
  padding: 10px 0 6px;
}

.lg-controls-split {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 28px 36px;
  align-items: center;
  padding: 10px 8px 6px;
}

@media (max-width: 720px) {
  .lg-controls-split {
    grid-template-columns: 1fr;
  }
}

.lg-switch-col {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.lg-slider-col {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.lg-slide-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 22px 28px;
  justify-items: center;
  padding: 10px 0 8px;
}

@media (max-width: 720px) {
  .lg-slide-grid {
    grid-template-columns: 1fr;
  }
}
</style>
