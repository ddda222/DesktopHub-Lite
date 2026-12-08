<script setup lang="ts">
/**
 * 方案 C（rail · 左侧竖轨）：
 * 展开面板左侧固定 36px 宽竖向图标轨道（6 枚主功能 + 细横线 + 便签），
 * 选中项带左侧 2.5px 强调指示条与柔和背板，悬停时联动顶部标题位原位轻预览；
 * 切换任意右侧信号/识字视图时左轨外框 0px 偏移。
 */
import Icon from '@/components/Icon.vue'
import LiquidGlassLens from '@/components/liquid/LiquidGlassLens.vue'
import { vGsapPress } from '@/lib/gsapMotion'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import type { GsapPose } from '@/lib/motionPresets'
import type { IslandSectionValue, ToolbarSectionItem } from './IslandToolbar.vue'

const isCrystal = useCrystalThemeActive()

const props = defineProps<{
  sections: ReadonlyArray<ToolbarSectionItem>
  page: IslandSectionValue
  /** 当前是否有右侧辅助视图（邮件 / Orca 动态 / 识字结果）处于激活态。 */
  auxiliaryActive: boolean
  expanded: boolean
  actionTapPose?: GsapPose
  bindModeNavEl: (el: HTMLElement | null) => void
}>()

const emit = defineEmits<{
  tabHoverEnter: [page: IslandSectionValue]
  tabHoverCancel: []
  navHoverChange: [page: IslandSectionValue | null]
  tabClick: [page: IslandSectionValue]
}>()

/** 稳定的模板 ref 回调，避免组件重渲染期反复传入 null。 */
function setRailModeNavRef(el: unknown): void {
  props.bindModeNavEl(el as HTMLElement | null)
}
</script>

<template>
  <nav
    :ref="setRailModeNavRef"
    class="mode-nav is-rail choreo-tier-1"
    aria-label="灵动岛功能"
    :inert="!expanded"
    @mouseleave="emit('tabHoverCancel'); emit('navHoverChange', null)"
  >
    <LiquidGlassLens
      v-if="isCrystal"
      :value="auxiliaryActive ? null : page"
      orientation="vertical"
      compact
      ice
      restrained
      item-selector="button"
      highlight-selector="button.selected"
    />
    <template v-for="(section, idx) in sections" :key="section.value">
      <span v-if="idx === 6" class="rail-sep" aria-hidden="true" />
      <button
        v-gsap-press="actionTapPose"
        type="button"
        :aria-label="section.label"
        :aria-pressed="!auxiliaryActive && page === section.value"
        :class="{ selected: !auxiliaryActive && page === section.value }"
        @mouseenter="emit('tabHoverEnter', section.value); emit('navHoverChange', section.value)"
        @mouseleave="emit('tabHoverCancel')"
        @click="emit('tabClick', section.value)"
      >
        <Icon :name="section.icon" :size="14" :stroke="1.75" />
      </button>
    </template>
  </nav>
</template>
