<script setup lang="ts">
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import type { TaskState } from '@/features/pack/useTaskRunner'
import type { GsapTransitionSpec } from '@/lib/motionPresets'

defineProps<{
  show: boolean
  motionReduced: boolean
  pillTransition: GsapTransitionSpec
  packLiveBadge: string
  packLiveSummary: string
  runTaskStage: TaskState['stage']
  runProgress: number | null
  /** 同步绑定副条文本元素引用，供 ScrambleText 滚动摘要动效使用。 */
  bindPackInfoTextEl: (el: HTMLElement | null) => void
}>()

const emit = defineEmits<{
  openPackConsole: []
  dismiss: []
}>()
</script>

<template>
  <!-- 打包/联调实时日志、INFO、出错详情与剩余分钟副条 -->
  <GsapPresence
    :initial="motionReduced ? false : { opacity: 0, y: -4 }"
    :animate="{ opacity: 1, y: 0 }"
    :exit="motionReduced ? { opacity: 0 } : { opacity: 0, y: -4 }"
    :transition="pillTransition"
  >
    <div
      v-if="show"
      key="pack-live-strip"
      class="capsule-pack-strip"
      :class="`is-${packLiveBadge.toLowerCase()}`"
      role="status"
      @click="emit('openPackConsole')"
    >
      <span class="pack-badge">{{ packLiveBadge }}</span>
      <span :ref="el => bindPackInfoTextEl(el as HTMLElement | null)" class="pack-msg" :title="packLiveSummary">{{ packLiveSummary }}</span>
      <span v-if="runTaskStage === 'error'" class="pack-jump">查看日志 ↗</span>
      <button
        v-else-if="runTaskStage !== 'running'"
        type="button"
        class="pack-dismiss"
        title="收起提示"
        aria-label="收起打包状态条"
        @click.stop="emit('dismiss')"
      >
        <Icon name="close" :size="10" />
      </button>
      <span v-if="runTaskStage === 'running'" class="pack-bar">
        <i :style="{ width: runProgress !== null ? `${Math.round(runProgress * 100)}%` : '38%' }" :class="{ indeterminate: runProgress === null }" />
      </span>
    </div>
  </GsapPresence>
</template>
