<script setup lang="ts">
/**
 * MorphIconSwap — better-motion 精准图标缩微互换与微表演矢量图标组件。
 *
 * 设计要点：
 * - 退出图标：`scale(1 -> 0.25) + opacity(1 -> 0) + blur(0 -> 4px)`；
 * - 进入图标：`scale(0.25 -> 1) + opacity(0 -> 1) + blur(4px -> 0)`（300ms `cubic-bezier(0.2, 0, 0, 1)`）；
 * - 内置 6 种日常微演戏矢量图标：`bot`（眨眼摆天线 Orca）、`copy-done`（复制→绿勾）、
 *   `task-done`（机器人→绿勾）、`route`（路径绘制）、`speaker`（阶梯声波/静音一笔划斜杠）、`peripheral`（外设连入）；
 * - 严格使用语义 CSS 变量并完整支持 `reduced`（减弱动效）优雅降级。
 */
import { computed } from 'vue'

export type MorphIconKind =
  | 'bot'
  | 'copy-done'
  | 'task-done'
  | 'route'
  | 'speaker'
  | 'peripheral'

const props = withDefaults(
  defineProps<{
    kind: MorphIconKind
    /** 用于 `speaker` 图标的音量值 0..100 */
    volume?: number
    /** 用于 `speaker` 静音态 */
    muted?: boolean
    /** 用于 `bot` 等你拍板/等待态（切温和琥珀色） */
    waiting?: boolean
    /** 外圈微圆底尺寸（px） */
    size?: number
    /** 无外圈裸图标模式（如共享元素机器人本体） */
    bare?: boolean
    /** 减弱动效模式 */
    reduced?: boolean
  }>(),
  {
    volume: 60,
    muted: false,
    waiting: false,
    size: 20,
    bare: false,
    reduced: false
  }
)

const toneClass = computed(() => {
  if (props.bare) return 'is-bare'
  if (props.kind === 'copy-done' || props.kind === 'task-done' || props.kind === 'peripheral') return 'is-success'
  if (props.kind === 'bot') return props.waiting ? 'is-amber' : 'is-accent'
  if (props.kind === 'speaker') return props.muted || props.volume <= 0 ? 'is-muted' : 'is-accent'
  return 'is-accent'
})

const iconPx = computed(() => Math.max(12, Math.round(props.size * (props.bare ? 0.85 : 0.65))))
</script>

<template>
  <span
    class="morph-icon-slot"
    :class="[toneClass, { 'is-reduced': reduced, 'is-waiting': waiting }]"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
  >
    <!-- 1. 眨眼摆天线 Orca 机器人 -->
    <template v-if="kind === 'bot'">
      <svg
        :width="iconPx"
        :height="iconPx"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <g class="bot-ant">
          <path d="M12 8V4.2" />
          <circle cx="12" cy="3.2" r="1.2" fill="currentColor" />
        </g>
        <rect x="3.5" y="8" width="17" height="11.5" rx="3.5" />
        <g class="bot-eye">
          <circle cx="9.2" cy="13.5" r="1.2" fill="currentColor" />
          <circle cx="14.8" cy="13.5" r="1.2" fill="currentColor" />
        </g>
      </svg>
    </template>

    <!-- 2. 复制 → 绿勾交叉互换 -->
    <template v-else-if="kind === 'copy-done'">
      <span v-if="!reduced" class="morph-swap-out">
        <svg :width="iconPx" :height="iconPx" viewBox="0 0 24 24" fill="none" stroke="var(--accent, #60a5fa)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <rect x="9" y="9" width="12" height="12" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      </span>
      <span class="morph-swap-in">
        <svg :width="iconPx" :height="iconPx" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="5 12.6 10 17.4 19.2 7.6" />
        </svg>
      </span>
    </template>

    <!-- 3. 任务完成：机器人 → 绿勾交叉互换 -->
    <template v-else-if="kind === 'task-done'">
      <span v-if="!reduced" class="morph-swap-out">
        <svg :width="iconPx" :height="iconPx" viewBox="0 0 24 24" fill="none" stroke="var(--accent, #60a5fa)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 8V4.2" />
          <rect x="3.5" y="8" width="17" height="11.5" rx="3.5" />
          <circle cx="9.2" cy="13.5" r="1.2" fill="var(--accent, #60a5fa)" />
          <circle cx="14.8" cy="13.5" r="1.2" fill="var(--accent, #60a5fa)" />
        </svg>
      </span>
      <span class="morph-swap-in">
        <svg :width="iconPx" :height="iconPx" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="5 12.6 10 17.4 19.2 7.6" />
        </svg>
      </span>
    </template>

    <!-- 4. 分流出口路径绘制 -->
    <template v-else-if="kind === 'route'">
      <svg :width="iconPx" :height="iconPx" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="6" cy="18.5" r="2.2" />
        <circle cx="18" cy="5.5" r="2.2" fill="var(--success, #34d399)" stroke="var(--success, #34d399)" />
        <path class="morph-stroke-draw" d="M8.2 18.5H13a5 5 0 0 0 5-5V8" />
      </svg>
    </template>

    <!-- 5. 阶梯声波喇叭 / 静音轻推+一笔划斜杠 -->
    <template v-else-if="kind === 'speaker'">
      <svg
        v-if="muted || volume <= 0"
        class="morph-mute-nudge"
        :width="iconPx"
        :height="iconPx"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <polygon points="10 6 5.5 9.5 2 9.5 2 14.5 5.5 14.5 10 18 10 6" />
        <line class="morph-stroke-draw" x1="21" y1="6" x2="13" y2="18" stroke="var(--danger, #f87171)" stroke-width="2.5" />
      </svg>
      <svg
        v-else
        :width="iconPx"
        :height="iconPx"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <polygon points="10 6 5.5 9.5 2 9.5 2 14.5 5.5 14.5 10 18 10 6" />
        <path v-if="volume > 0" d="M14.2 9.2a4 4 0 0 1 0 5.6" />
        <path v-if="volume >= 48" d="M17.5 6.8a7.4 7.4 0 0 1 0 10.4" opacity="0.72" />
      </svg>
    </template>

    <!-- 6. 外设连入确认互换 -->
    <template v-else>
      <span v-if="!reduced" class="morph-swap-out">
        <svg :width="iconPx" :height="iconPx" viewBox="0 0 24 24" fill="none" stroke="var(--accent, #60a5fa)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="6" y="3" width="12" height="18" rx="6" />
          <line x1="12" y1="7" x2="12" y2="11" />
        </svg>
      </span>
      <span class="morph-swap-in">
        <svg :width="iconPx" :height="iconPx" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="5 12.6 10 17.4 19.2 7.6" />
        </svg>
      </span>
    </template>
  </span>
</template>

<style scoped>
.morph-icon-slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  flex-shrink: 0;
}

.morph-icon-slot.is-bare {
  background: transparent;
  color: var(--accent, #60a5fa);
}

.morph-icon-slot.is-bare.is-waiting {
  color: var(--warning, #fbbf24);
}

.morph-icon-slot.is-accent {
  background: color-mix(in srgb, var(--accent, #60a5fa) 16%, transparent);
  color: var(--accent-ink, var(--accent, #60a5fa));
}

.morph-icon-slot.is-success {
  background: color-mix(in srgb, var(--success, #34d399) 18%, transparent);
  color: var(--success, #34d399);
}

.morph-icon-slot.is-amber {
  background: color-mix(in srgb, var(--warning, #fbbf24) 18%, transparent);
  color: var(--warning, #fbbf24);
}

.morph-icon-slot.is-muted {
  background: color-mix(in srgb, var(--text-2, #94a3b8) 18%, transparent);
  color: var(--text-2, #94a3b8);
}

.morph-swap-out,
.morph-swap-in {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  will-change: transform, opacity, filter;
}

.morph-icon-slot:not(.is-reduced) .morph-swap-out {
  animation: morph-icon-leave 300ms cubic-bezier(0.2, 0, 0, 1) 90ms forwards;
}

.morph-icon-slot:not(.is-reduced) .morph-swap-in {
  opacity: 0;
  transform: scale(0.25);
  filter: blur(4px);
  animation: morph-icon-enter 320ms cubic-bezier(0.2, 0, 0, 1) 150ms forwards;
}

@keyframes morph-icon-leave {
  to {
    opacity: 0;
    transform: scale(0.25);
    filter: blur(4px);
  }
}

@keyframes morph-icon-enter {
  to {
    opacity: 1;
    transform: scale(1);
    filter: blur(0px);
  }
}

.morph-icon-slot:not(.is-reduced) .bot-ant {
  transform-origin: 12px 8px;
  animation: morph-ant-sway 2.4s ease-in-out infinite;
}

.morph-icon-slot:not(.is-reduced) .bot-eye {
  transform-origin: 12px 13.5px;
  animation: morph-eye-blink 3.6s ease-in-out infinite;
}

@keyframes morph-ant-sway {
  0%, 100% {
    transform: rotate(-10deg);
  }
  50% {
    transform: rotate(10deg);
  }
}

@keyframes morph-eye-blink {
  0%, 44%, 48%, 92%, 100% {
    transform: scaleY(1);
  }
  46% {
    transform: scaleY(0.12);
  }
  95% {
    transform: scaleY(0.14);
  }
}

.morph-icon-slot:not(.is-reduced) .morph-stroke-draw {
  stroke-dasharray: 28;
  stroke-dashoffset: 28;
  animation: morph-stroke-draw-on 340ms cubic-bezier(0.22, 1, 0.36, 1) 60ms forwards;
}

@keyframes morph-stroke-draw-on {
  to {
    stroke-dashoffset: 0;
  }
}

.morph-icon-slot:not(.is-reduced) .morph-mute-nudge {
  animation: morph-nudge-x 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes morph-nudge-x {
  0% {
    transform: translateX(0);
  }
  30% {
    transform: translateX(-2.5px);
  }
  65% {
    transform: translateX(1.8px);
  }
  100% {
    transform: translateX(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .morph-swap-out {
    display: none;
  }
  .morph-swap-in {
    opacity: 1 !important;
    transform: none !important;
    filter: none !important;
    animation: none !important;
  }
  .bot-ant,
  .bot-eye,
  .morph-stroke-draw,
  .morph-mute-nudge {
    animation: none !important;
    stroke-dashoffset: 0 !important;
  }
}
</style>
