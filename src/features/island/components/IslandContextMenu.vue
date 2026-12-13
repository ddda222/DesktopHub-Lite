<script setup lang="ts">
import Icon from '@/components/Icon.vue'
import LiquidGlassButtonGroup from '@/components/liquid/LiquidGlassButtonGroup.vue'
import type { HubApp } from '@/lib/desktop/types'
import type { IslandContextMenuState } from '../composables/useIslandContextMenu'

export interface ContextMenuCategoryItem {
  id: string
  name: string
}

defineProps<{
  expanded: boolean
  tucked?: boolean
  contextMenu: IslandContextMenuState
  contextMenuApp: HubApp | null
  contextMenuCategories: ReadonlyArray<ContextMenuCategoryItem>
  keepCapsuleVisible: boolean
  normalizedAppCategoryId: (app: HubApp) => string
  /** 流晶主题当前菜单所处宿主的自适应背景明暗极性（确保 split 分离态与暗底 100% 精准着色）。 */
  crystalBackdropTone?: 'light' | 'dark'
  /** 同步绑定自绘右键菜单 DOM 引用，供边界夹紧、外部点击与滚轮关闭检测使用。 */
  bindContextMenuEl: (el: HTMLElement | null) => void
}>()

const emit = defineEmits<{
  setCategory: [categoryId: string]
  hideApp: []
  toggleKeepCapsule: []
  refresh: []
}>()
</script>

<template>
  <!-- 自绘右键菜单：收起态渲染紧凑水平条落入胶囊 HRGN；展开态于 panel/card 完整纵向弹出，严禁挤出极矮滚动条 -->
  <div
    v-if="!tucked && contextMenu.open"
    :ref="el => bindContextMenuEl(el as HTMLElement | null)"
    class="island-ctx-menu"
    :data-crystal-backdrop-tone="crystalBackdropTone"
    :class="{
      'is-app-menu': contextMenu.mode === 'app' && !!contextMenuApp,
      'is-compact-top': contextMenu.host === 'top'
    }"
    role="menu"
    :aria-label="contextMenu.mode === 'app' && contextMenuApp ? `${contextMenuApp.name} 操作菜单` : '灵动岛快捷菜单'"
    :style="{
      left: `${contextMenu.left}px`,
      top: `${contextMenu.top}px`,
      maxWidth: `${contextMenu.maxWidth}px`,
      maxHeight: contextMenu.host === 'top'
        ? undefined
        : contextMenu.mode === 'app'
          ? `${Math.max(120, contextMenu.maxHeight)}px`
          : contextMenu.maxHeight >= 76
            ? `${contextMenu.maxHeight}px`
            : undefined
    }"
    @pointerdown.stop
    @contextmenu.prevent.stop
  >
    <template v-if="contextMenu.mode === 'app' && contextMenuApp">
      <div class="island-ctx-head" :title="contextMenuApp.name">{{ contextMenuApp.name }}</div>
      <div class="island-ctx-section-label">切换分类</div>
      <div class="island-ctx-cats scroll-y" role="group" aria-label="切换应用分类">
        <button
          v-for="cat in contextMenuCategories"
          :key="cat.id"
          type="button"
          role="menuitemradio"
          class="island-ctx-cat-btn"
          :class="{ 'is-current': normalizedAppCategoryId(contextMenuApp) === cat.id }"
          :aria-checked="normalizedAppCategoryId(contextMenuApp) === cat.id"
          @click="emit('setCategory', cat.id)"
        >
          <span class="island-ctx-cat-name">{{ cat.name }}</span>
          <Icon v-if="normalizedAppCategoryId(contextMenuApp) === cat.id" name="check" :size="12" />
        </button>
      </div>
      <div class="island-ctx-sep" aria-hidden="true" />
      <button type="button" role="menuitem" class="island-ctx-item" @click="emit('hideApp')">
        <Icon name="eye-off" :size="13" />
        <span>隐藏应用</span>
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        class="island-ctx-item"
        :class="{ 'is-active': keepCapsuleVisible }"
        :aria-checked="keepCapsuleVisible"
        :title="keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'"
        @click="emit('toggleKeepCapsule')"
      >
        <Icon :name="keepCapsuleVisible ? 'check' : 'eye'" :size="13" />
        <span>{{ keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊' }}</span>
      </button>
      <button type="button" role="menuitem" class="island-ctx-item" @click="emit('refresh')">
        <Icon name="refresh" :size="13" />
        <span>刷新</span>
      </button>
    </template>
    <template v-else-if="contextMenu.host === 'top'">
      <LiquidGlassButtonGroup class="island-ctx-top-group" compact aria-label="灵动岛快捷操作">
        <button
          type="button"
          role="menuitemcheckbox"
          class="island-ctx-item"
          :class="{ 'is-active': keepCapsuleVisible }"
          :aria-checked="keepCapsuleVisible"
          :title="keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'"
          @click="emit('toggleKeepCapsule')"
        >
          <Icon :name="keepCapsuleVisible ? 'check' : 'eye'" :size="13" />
          <span>{{ keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊' }}</span>
        </button>
        <button type="button" role="menuitem" class="island-ctx-item" @click="emit('refresh')">
          <Icon name="refresh" :size="13" />
          <span>刷新</span>
        </button>
      </LiquidGlassButtonGroup>
    </template>
    <template v-else>
      <button
        type="button"
        role="menuitemcheckbox"
        class="island-ctx-item"
        :class="{ 'is-active': keepCapsuleVisible }"
        :aria-checked="keepCapsuleVisible"
        :title="keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'"
        @click="emit('toggleKeepCapsule')"
      >
        <Icon :name="keepCapsuleVisible ? 'check' : 'eye'" :size="13" />
        <span>{{ keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊' }}</span>
      </button>
      <button type="button" role="menuitem" class="island-ctx-item" @click="emit('refresh')">
        <Icon name="refresh" :size="13" />
        <span>刷新</span>
      </button>
    </template>
  </div>
</template>
