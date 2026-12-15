<script setup lang="ts">
/**
 * `notice` 窗口承载灵动岛正下方的同主题通知气泡。
 *
 * Rust 侧预先创建该透明置顶窗口（WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW），
 * 前端测量真实逻辑宽高后上报 `set_notice_size` 并调用 `show_notice_bubble` 显示。
 */
import { onBeforeUnmount, onMounted } from 'vue'
import HubMotionConfig from '@/components/HubMotionConfig.vue'
import NoticeBubble from '@/features/systemBay/NoticeBubble.vue'
import { subscribeHostEvents } from '@/store'

let unsubscribe: (() => void) | null = null
let disposed = false

onMounted(async () => {
  const stop = await subscribeHostEvents()
  if (disposed) stop()
  else unsubscribe = stop
})

onBeforeUnmount(() => {
  disposed = true
  unsubscribe?.()
})
</script>

<template>
  <HubMotionConfig>
    <div class="notice-window">
      <NoticeBubble />
    </div>
  </HubMotionConfig>
</template>

<style scoped>
.notice-window {
  display: block;
  width: 100%;
  background: transparent;
}
</style>
