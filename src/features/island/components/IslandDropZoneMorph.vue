<script setup lang="ts">
import type { IslandVariant } from '../motion/LiquidSkin.vue'

defineProps<{
  /** 是否处于拖拽靠近张口投放态（收起态专用） */
  active: boolean
  /** 文件是否已真实悬停到投放舱命中区内（OLE DragEnter / 浏览器 DragOver） */
  receiving?: boolean
  /** 当前灵动岛材质变体 */
  variant: IslandVariant
  /** 是否启用减弱动效 */
  motionReduced: boolean
  /** 流晶桌面折射采样极性 */
  crystalTone?: 'light' | 'dark'
}>()
</script>

<template>
  <Transition name="drop-pod-fade">
    <div
      v-if="active"
      class="drop-zone-morph"
      :class="[
        `variant-${variant}`,
        {
          'is-receiving': Boolean(receiving),
          'is-reduced': motionReduced,
          'is-crystal-dark': crystalTone === 'dark'
        }
      ]"
      role="status"
      aria-live="polite"
      aria-label="松手投进中转站，支持多文件与文件夹"
    >
      <div class="drop-zone-morph-frame">
        <span class="drop-zone-icon" aria-hidden="true">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M14 3.5H7.5A2.5 2.5 0 0 0 5 6v12a2.5 2.5 0 0 0 2.5 2.5h9A2.5 2.5 0 0 0 19 18V8.5L14 3.5Z" />
            <path d="M14 3.5V8.5H19" />
            <path d="M12 11.5v5.5" />
            <path d="m9.6 14.8 2.4 2.4 2.4-2.4" />
          </svg>
        </span>
        <div class="drop-zone-copy">
          <strong class="drop-zone-title">松手投进中转站</strong>
          <span class="drop-zone-sub">支持多文件与文件夹</span>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.drop-zone-morph {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  align-items: stretch;
  justify-content: center;
  padding: 7px calc(var(--ear-right, 0px) + 8px) 7px calc(var(--ear-left, 0px) + 8px);
  pointer-events: none;
  box-sizing: border-box;
}

.drop-zone-morph-frame {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 11px;
  padding: 0 14px;
  border: 1px dashed color-mix(in srgb, var(--accent) 56%, var(--line-strong));
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent-weak) 52%, var(--surface-2));
  color: var(--text);
  box-sizing: border-box;
  transition:
    border-color 140ms ease,
    background-color 140ms ease,
    transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.drop-zone-morph.is-receiving .drop-zone-morph-frame {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent-weak) 82%, var(--surface-2));
}

.drop-zone-icon {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 34%, transparent);
  color: var(--accent-ink, var(--accent));
}

.drop-zone-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: left;
}

.drop-zone-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drop-zone-sub {
  font-size: 11px;
  line-height: 1.25;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ==================== 8 套主题高对比度精准适配（无浮层 Tooltip） ==================== */
.drop-zone-morph.variant-telemetry .drop-zone-morph-frame {
  border-radius: 10px;
  border-color: color-mix(in srgb, var(--accent) 62%, rgba(148, 163, 184, 0.4));
  background: color-mix(in srgb, var(--accent-weak) 42%, var(--surface-2));
}

.drop-zone-morph.variant-mecha .drop-zone-morph-frame {
  border-radius: 2px;
  border-color: rgba(245, 158, 11, 0.72);
  background: rgba(245, 158, 11, 0.1);
  color: #f8fafc;
}
.drop-zone-morph.variant-mecha .drop-zone-icon {
  border-radius: 2px;
  background: rgba(245, 158, 11, 0.18);
  border-color: rgba(245, 158, 11, 0.45);
  color: #fbbf24;
}
.drop-zone-morph.variant-mecha .drop-zone-title { color: #f8fafc; }
.drop-zone-morph.variant-mecha .drop-zone-sub { color: #cbd5e1; }

.drop-zone-morph.variant-pixel .drop-zone-morph-frame {
  border-radius: 0;
  border-color: #4ade80;
  background: #141a16;
  color: #f1f5f9;
  font-family: var(--font-mono);
}
.drop-zone-morph.variant-pixel .drop-zone-icon {
  border-radius: 0;
  background: rgba(74, 222, 128, 0.16);
  border-color: rgba(74, 222, 128, 0.55);
  color: #4ade80;
}
.drop-zone-morph.variant-pixel .drop-zone-title { color: #f8fafc; }
.drop-zone-morph.variant-pixel .drop-zone-sub { color: #cbd5e1; }

.drop-zone-morph.variant-blueprint .drop-zone-morph-frame {
  border-radius: 1px;
  border-color: #fde047;
  background: rgba(13, 43, 78, 0.74);
  color: #f0f9ff;
  font-family: var(--font-mono);
}
.drop-zone-morph.variant-blueprint .drop-zone-icon {
  border-radius: 1px;
  background: rgba(253, 224, 71, 0.14);
  border-color: rgba(253, 224, 71, 0.52);
  color: #fde047;
}
.drop-zone-morph.variant-blueprint .drop-zone-title { color: #f8fafc; }
.drop-zone-morph.variant-blueprint .drop-zone-sub { color: #bae6fd; }

.drop-zone-morph.variant-neon .drop-zone-morph-frame {
  border-radius: 14px;
  border-color: rgba(0, 240, 255, 0.75);
  background: rgba(24, 12, 46, 0.76);
  color: #fdf4ff;
}
.drop-zone-morph.variant-neon .drop-zone-icon {
  background: rgba(0, 240, 255, 0.14);
  border-color: rgba(0, 240, 255, 0.45);
  color: #22d3ee;
}
.drop-zone-morph.variant-neon .drop-zone-title { color: #fdf4ff; }
.drop-zone-morph.variant-neon .drop-zone-sub { color: rgba(224, 247, 255, 0.86); }

:global(:root[data-theme='crystal']) .drop-zone-morph .drop-zone-morph-frame {
  border-color: rgba(15, 23, 42, 0.34);
  background: rgba(255, 255, 255, 0.62);
  color: #0f172a;
}
:global(:root[data-theme='crystal']) .drop-zone-morph.is-receiving .drop-zone-morph-frame {
  border-color: #0284c7;
  background: rgba(224, 242, 254, 0.78);
}
:global(:root[data-theme='crystal']) .drop-zone-morph .drop-zone-icon {
  background: rgba(14, 165, 233, 0.14);
  border-color: rgba(2, 132, 199, 0.34);
  color: #0369a1;
}
:global(:root[data-theme='crystal']) .drop-zone-morph .drop-zone-title { color: #0f172a; }
:global(:root[data-theme='crystal']) .drop-zone-morph .drop-zone-sub { color: #334155; }

:global(:root[data-theme='crystal']) .drop-zone-morph.is-crystal-dark .drop-zone-morph-frame {
  border-color: rgba(255, 255, 255, 0.44);
  background: rgba(20, 26, 38, 0.68);
  color: #f8fafc;
}
:global(:root[data-theme='crystal']) .drop-zone-morph.is-crystal-dark.is-receiving .drop-zone-morph-frame {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.34);
}
:global(:root[data-theme='crystal']) .drop-zone-morph.is-crystal-dark .drop-zone-icon {
  background: rgba(56, 189, 248, 0.2);
  border-color: rgba(56, 189, 248, 0.45);
  color: #7dd3fc;
}
:global(:root[data-theme='crystal']) .drop-zone-morph.is-crystal-dark .drop-zone-title { color: #f8fafc; }
:global(:root[data-theme='crystal']) .drop-zone-morph.is-crystal-dark .drop-zone-sub { color: rgba(226, 232, 240, 0.88); }

/* 平滑显现/渐退过渡，零跳变 */
.drop-pod-fade-enter-active,
.drop-pod-fade-leave-active {
  transition: opacity 140ms ease, transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
.drop-pod-fade-enter-from,
.drop-pod-fade-leave-to {
  opacity: 0;
  transform: scale(0.96);
}
.drop-zone-morph.is-reduced,
.drop-zone-morph.is-reduced * {
  transition: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .drop-pod-fade-enter-active,
  .drop-pod-fade-leave-active,
  .drop-zone-morph-frame {
    transition: none;
  }
}
</style>
