<script setup lang="ts">
/**
 * 灵动岛「实时实体仪器拆解中控台」（IslandInstrumentBench）：
 * - 位于「外观与仪态」首屏最上方，实时渲染 1:1 比例灵动岛实体模型，
 *   所见即所得反映当前主题、三形态（floating / notch / split）、停靠锚点、避让模式、
 *   硬件遥测翼舱、键鼠电量与 Orca 双账号状态环；
 * - 提供 4 个可点击解剖热区（材质表面 / 左右翼舱 / 底部磁轨 / Orca 环），
 *   点击模型任一部位或下方索引拨片即可精准聚焦下方调校面板，实现“点哪调哪”。
 */
import { computed } from 'vue'
import { buildNotchPath, type NotchAnchor, type NotchVariant } from '@/features/island/notchPath'
import { ISLAND_SHAPE_LABELS, type IslandShape } from '@/lib/islandShapes'
import { THEME_LABELS, type ThemeMode } from '@/lib/themes'
import type { IslandAppearance } from '@/lib/desktop/desktop'
import type { InstrumentZoneId } from './settingsSearchIndex'

const props = withDefaults(defineProps<{
  activeZone: InstrumentZoneId
  theme: ThemeMode
  shape: IslandShape
  anchor: NotchAnchor
  appearance: IslandAppearance
  syncState?: 'synced' | 'syncing' | 'error'
  syncMessage?: string
  retryLabel?: string
  orcaAccountCount?: number
  peripheralCount?: number
}>(), {
  syncState: 'synced',
  syncMessage: '',
  retryLabel: '重试',
  orcaAccountCount: 0,
  peripheralCount: 0
})

const emit = defineEmits<{
  'update:activeZone': [zone: InstrumentZoneId]
  'retry-sync': []
}>()

const variant = computed<NotchVariant>(() => {
  switch (props.theme) {
    case 'midnight':
      return 'telemetry'
    case 'mecha':
    case 'pixel':
    case 'blueprint':
    case 'neon':
    case 'liquid-glass':
      return props.theme
    default:
      return 'standard'
  }
})

const isNotchLike = computed(() => props.shape === 'notch' || props.shape === 'split')

const MODEL_W = 316
const MODEL_H = 40

const notchContour = computed(() =>
  buildNotchPath({
    width: MODEL_W,
    height: MODEL_H,
    variant: variant.value,
    anchor: props.anchor,
    expandRatio: 0.14,
    line: false
  })
)

const activeTelemetryTags = computed(() => {
  if (props.appearance.telemetryMode === 'off') return []
  const list: string[] = []
  if (props.appearance.telemetryNet) list.push('↓2.4M')
  if (props.appearance.telemetryCpu) list.push('CPU 24%')
  if (props.appearance.telemetryGpu) list.push('GPU 18%')
  if (props.appearance.telemetryMemory) list.push('MEM 52%')
  return list.slice(0, 2)
})

const dodgeLabel = computed(() => {
  if (props.appearance.avoidFullscreen) return '全屏细线避让'
  return '方案 A · 横向滑开避让'
})

const anchorLabel = computed(() =>
  props.anchor === 'left' ? '左上贴边' : props.anchor === 'right' ? '右上贴边' : '顶部居中'
)

const zones = computed<{ id: InstrumentZoneId; title: string; summary: string }[]>(() => [
  {
    id: 'surface',
    title: '材质表面',
    summary: `${THEME_LABELS[props.theme]} · ${ISLAND_SHAPE_LABELS[props.shape]}`
  },
  {
    id: 'wings',
    title: '左右翼舱',
    summary:
      props.appearance.telemetryMode === 'off'
        ? (props.appearance.telemetryPeripherals ? '仅键鼠电量' : '静默时间')
        : `${activeTelemetryTags.value.length || 1} 项遥测${props.appearance.telemetryPeripherals ? ' + 键鼠' : ''}`
  },
  {
    id: 'rail',
    title: '底部磁轨',
    summary: `${anchorLabel.value} · ${props.appearance.avoidFullscreen ? '细线避让' : '横向避让'}`
  },
  {
    id: 'orca',
    title: 'Orca 环',
    summary: props.appearance.showOrcaAccounts
      ? (props.orcaAccountCount > 0 ? `${props.orcaAccountCount} 账号就绪` : '双环已开启')
      : '已关闭'
  }
])

function selectZone(zone: InstrumentZoneId): void {
  emit('update:activeZone', zone)
}
</script>

<template>
  <section
    class="instrument-bench"
    :class="[`theme-${props.theme}`, `shape-${props.shape}`, `anchor-${props.anchor}`]"
    aria-label="灵动岛实时实体拆解中控台"
  >
    <header class="bench-head">
      <div class="bench-meta">
        <span class="bench-name">实时实体仪态模型</span>
        <span class="bench-spec">{{ Math.round(props.appearance.scale) }}% · {{ ISLAND_SHAPE_LABELS[props.shape] }} · {{ anchorLabel }}</span>
      </div>
      <div class="bench-sync" :class="`is-${props.syncState}`" role="status">
        <span class="sync-dot" aria-hidden="true" />
        <span>
          {{
            props.syncState === 'syncing'
              ? '正在同步…'
              : props.syncState === 'error'
                ? (props.syncMessage || '同步失败')
                : '改动即时生效'
          }}
        </span>
        <button
          v-if="props.syncState === 'error'"
          type="button"
          class="sync-retry"
          @click="emit('retry-sync')"
        >
          {{ props.retryLabel }}
        </button>
      </div>
    </header>

    <!-- 1:1 模拟桌面屏顶与实体灵动岛拆解舞台 -->
    <div class="bench-stage" :class="[`align-${props.anchor}`]">
      <div class="screen-bezel" aria-hidden="true">
        <span class="bezel-tick is-left">L</span>
        <span class="bezel-tick is-center">CENTER</span>
        <span class="bezel-tick is-right">R</span>
      </div>

      <div class="model-assembly" :class="{ 'is-floating': props.shape === 'floating' }">
        <!-- 主壳体（点击空白主体聚焦「材质表面」） -->
        <div
          class="island-replica"
          :class="{
            'is-zone-active': props.activeZone === 'surface',
            'is-notch-shell': isNotchLike,
            'is-glass': props.theme === 'liquid-glass'
          }"
          role="button"
          tabindex="0"
          aria-label="解剖热区：材质表面（主题、形态与会议隐身）"
          :aria-pressed="props.activeZone === 'surface'"
          @click="selectZone('surface')"
          @keydown.enter.prevent="selectZone('surface')"
          @keydown.space.prevent="selectZone('surface')"
        >
          <!-- 单路径贴顶轮廓 SVG（notch / split 真实复用 notchPath） -->
          <svg
            v-if="isNotchLike"
            class="replica-svg"
            :viewBox="`0 0 ${MODEL_W} ${MODEL_H}`"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path class="replica-fill" :d="notchContour.fillPath" />
            <path class="replica-stroke" :d="notchContour.strokePath" />
          </svg>
          <div v-else class="replica-floating-shell" aria-hidden="true" />

          <!-- 液态玻璃专属折射高光模拟层 -->
          <div v-if="props.theme === 'liquid-glass'" class="replica-glass-sheen" aria-hidden="true" />

          <!-- 壳体内部三段式真实结构：左翼舱 + 中央材质表盘 + 右侧 Orca 双环 -->
          <div class="replica-inner">
            <!-- 热区 2：左右翼舱（硬件遥测与键鼠电量） -->
            <button
              type="button"
              class="hotspot hotspot-wings"
              :class="{ 'is-selected': props.activeZone === 'wings' }"
              title="点击调校左右翼舱：硬件微读数与键鼠电量"
              @click.stop="selectZone('wings')"
            >
              <span class="wing-led" :class="{ 'is-live': props.appearance.telemetryMode !== 'off' }" aria-hidden="true" />
              <span class="wing-readout">
                <template v-if="activeTelemetryTags.length">
                  {{ activeTelemetryTags[0] }}
                </template>
                <template v-else>23:24</template>
              </span>
              <span
                v-if="props.appearance.telemetryPeripherals"
                class="wing-battery"
                :title="props.peripheralCount > 0 ? `已检测 ${props.peripheralCount} 个无线键鼠` : '键鼠电量监控已开启'"
              >
                86%
              </span>
            </button>

            <!-- 中央材质与隐身状态指示 -->
            <span class="surface-chip">
              <span>{{ THEME_LABELS[props.theme] }}</span>
              <span
                v-if="props.appearance.hideFromCapture"
                class="shield-pill"
                title="会议/录屏隐身已开启"
              >隐身</span>
            </span>

            <!-- 热区 4：Orca 双账号同心环 -->
            <button
              type="button"
              class="hotspot hotspot-orca"
              :class="{
                'is-selected': props.activeZone === 'orca',
                'is-muted': !props.appearance.showOrcaAccounts
              }"
              title="点击调校 Orca 账号环与脉冲提醒"
              @click.stop="selectZone('orca')"
            >
              <svg class="orca-mini-ring" viewBox="0 0 22 22" width="18" height="18" aria-hidden="true">
                <circle cx="11" cy="11" r="8.5" fill="none" stroke="currentColor" stroke-opacity="0.24" stroke-width="1.8" />
                <circle
                  cx="11"
                  cy="11"
                  r="8.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-dasharray="36 54"
                  stroke-linecap="round"
                  transform="rotate(-90 11 11)"
                />
                <circle cx="11" cy="11" r="4.8" fill="none" stroke="currentColor" stroke-opacity="0.58" stroke-width="1.6" stroke-dasharray="19 32" />
              </svg>
              <span class="orca-mini-label">Orca</span>
            </button>
          </div>
        </div>

        <!-- split 形态下实时演示 8px 透明缝隙与下方独立悬浮卡片 -->
        <div
          v-if="props.shape === 'split'"
          class="split-gap-preview"
          aria-hidden="true"
        >
          <span class="split-gap-tag">8px 镂空缝隙</span>
          <div class="split-card-ghost">
            <span class="ghost-bar" />
            <span class="ghost-bar is-short" />
          </div>
        </div>

        <!-- 热区 3：底部磁轨（停靠位置、常驻与避让） -->
        <button
          type="button"
          class="hotspot-rail"
          :class="{ 'is-selected': props.activeZone === 'rail' }"
          title="点击调校底部磁轨：停靠锚点、胶囊常驻与全屏避让"
          @click="selectZone('rail')"
        >
          <span class="rail-track" aria-hidden="true">
            <span class="rail-puck" :class="`pos-${props.anchor}`" />
          </span>
          <span class="rail-caption">
            <span>{{ dodgeLabel }}</span>
            <span v-if="props.appearance.keepCapsuleVisible" class="rail-flag">常驻</span>
          </span>
        </button>
      </div>
    </div>

    <!-- 4 个解剖热区精密索引拨片（点哪调哪） -->
    <div class="zone-tabs" role="tablist" aria-label="仪器拆解部位切换">
      <button
        v-for="zone in zones"
        :key="zone.id"
        type="button"
        role="tab"
        class="zone-tab"
        :class="{ 'is-active': props.activeZone === zone.id }"
        :aria-selected="props.activeZone === zone.id"
        @click="selectZone(zone.id)"
      >
        <span class="zone-tab-title">{{ zone.title }}</span>
        <span class="zone-tab-summary">{{ zone.summary }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.instrument-bench {
  border: 1px solid var(--line-strong);
  border-radius: var(--bench-radius, 14px);
  background: var(--bench-bg, var(--well-bg, var(--surface-2)));
  box-shadow: var(--bench-shadow, inset 0 1px 0 var(--island-top-sheen));
  padding: 12px 14px 14px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bench-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.bench-meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.bench-name {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text);
}

.bench-spec {
  font-size: 11px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.bench-sync {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  font-size: 11px;
  color: var(--text-2);
}

.sync-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
}

.bench-sync.is-syncing .sync-dot {
  background: var(--accent, #60a5fa);
}

.bench-sync.is-error {
  border-color: var(--danger);
  color: var(--danger);
}

.bench-sync.is-error .sync-dot {
  background: var(--danger);
}

.sync-retry {
  margin-left: 2px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  font-size: 10.5px;
  cursor: pointer;
}

.bench-stage {
  position: relative;
  min-height: 112px;
  padding: 0 14px 12px;
  border-radius: var(--ctrl-radius, 11px);
  border: 1px solid var(--line);
  background:
    radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--accent, var(--text)) 11%, transparent), transparent 64%),
    var(--bench-stage-bg, color-mix(in srgb, var(--surface) 58%, var(--page-bg, var(--surface-2))));
  display: flex;
  flex-direction: column;
  align-items: center;
  overflow: hidden;
}

.bench-stage.align-left {
  align-items: flex-start;
  padding-left: 0;
}

.bench-stage.align-right {
  align-items: flex-end;
  padding-right: 0;
}

.screen-bezel {
  position: relative;
  width: 100%;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
  border-top: 2px solid color-mix(in srgb, var(--text-3) 34%, transparent);
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--text-3);
  opacity: 0.72;
  user-select: none;
}

.model-assembly {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: -2px;
  max-width: 100%;
  transition: transform 200ms cubic-bezier(0.23, 1, 0.32, 1);
}

.model-assembly.is-floating {
  margin-top: 6px;
}

.bench-stage.align-left .model-assembly {
  align-items: flex-start;
}

.bench-stage.align-right .model-assembly {
  align-items: flex-end;
}

.island-replica {
  position: relative;
  width: min(316px, 100%);
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  outline: none;
}

.island-replica.is-zone-active::after {
  content: '';
  position: absolute;
  inset: -4px;
  border-radius: 22px;
  border: 1.5px dashed var(--accent, var(--text));
  pointer-events: none;
  opacity: 0.85;
}

.replica-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.replica-fill {
  fill: var(--replica-fill, var(--surface));
}

.replica-stroke {
  fill: none;
  stroke: var(--replica-stroke, var(--line-strong));
  stroke-width: 1.2px;
}

.replica-floating-shell {
  position: absolute;
  inset: 0;
  border-radius: 20px;
  background: var(--replica-fill, var(--surface));
  border: 1px solid var(--replica-stroke, var(--line-strong));
  box-shadow: 0 8px 20px -10px rgb(0 0 0 / 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.16);
}

.island-replica.is-glass .replica-floating-shell,
.island-replica.is-glass .replica-fill {
  background: linear-gradient(155deg, rgba(168, 212, 255, 0.28), rgba(14, 24, 42, 0.72));
  fill: rgba(18, 30, 52, 0.72);
  stroke: rgba(224, 242, 255, 0.56);
  border-color: rgba(224, 242, 255, 0.46);
}

.replica-glass-sheen {
  position: absolute;
  inset: 1px 16px auto;
  height: 14px;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.36), transparent);
  pointer-events: none;
}

.replica-inner {
  position: relative;
  z-index: 2;
  width: 100%;
  padding: 0 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.hotspot {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: color-mix(in srgb, var(--surface-2) 64%, transparent);
  color: var(--text);
  font-size: 10.5px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease, transform 140ms cubic-bezier(0.23, 1, 0.32, 1);
}

.hotspot:hover {
  border-color: var(--line-strong);
  background: var(--hover);
}

.hotspot:active {
  transform: scale(0.96);
}

.hotspot.is-selected {
  border-color: var(--accent, var(--text));
  background: color-mix(in srgb, var(--accent, var(--text)) 16%, var(--surface));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, var(--text)) 22%, transparent);
}

.wing-led {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
}

.wing-led.is-live {
  background: var(--success);
  box-shadow: 0 0 6px color-mix(in srgb, var(--success) 55%, transparent);
}

.wing-battery {
  padding: 0 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--accent, var(--text)) 15%, transparent);
  color: var(--accent, var(--text));
  font-size: 9.5px;
  font-weight: 700;
}

.surface-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
  white-space: nowrap;
}

.shield-pill {
  font-size: 9.5px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--success-weak);
  color: var(--success);
  border: 1px solid color-mix(in srgb, var(--success) 42%, transparent);
}

.hotspot-orca {
  color: var(--accent, var(--text));
}

.hotspot-orca.is-muted {
  opacity: 0.46;
  border-style: dashed;
}

.orca-mini-ring {
  flex: none;
  display: block;
}

.orca-mini-label {
  font-size: 10px;
  font-weight: 650;
}

.split-gap-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  width: 240px;
}

.split-gap-tag {
  font-size: 9.5px;
  font-family: var(--font-mono);
  color: var(--text-3);
  padding: 0 6px;
  border-radius: 4px;
  border: 1px dashed var(--line-strong);
}

.split-card-ghost {
  width: 100%;
  height: 22px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--line-strong);
  background: color-mix(in srgb, var(--surface) 78%, transparent);
  display: flex;
  align-items: center;
  gap: 8px;
}

.ghost-bar {
  height: 5px;
  flex: 1;
  border-radius: 999px;
  background: var(--line-strong);
}

.ghost-bar.is-short {
  flex: 0.45;
  background: color-mix(in srgb, var(--accent, var(--text)) 45%, var(--line));
}

.hotspot-rail {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 84%, transparent);
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease, color 140ms ease;
}

.hotspot-rail:hover {
  border-color: var(--line-strong);
  color: var(--text);
}

.hotspot-rail.is-selected {
  border-color: var(--accent, var(--text));
  color: var(--text);
  background: color-mix(in srgb, var(--accent, var(--text)) 13%, var(--surface));
}

.rail-track {
  position: relative;
  width: 44px;
  height: 6px;
  border-radius: 999px;
  background: var(--line-strong);
}

.rail-puck {
  position: absolute;
  top: 0;
  width: 16px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent, var(--text));
  transition: left 180ms cubic-bezier(0.23, 1, 0.32, 1);
}

.rail-puck.pos-left { left: 0; }
.rail-puck.pos-center { left: 14px; }
.rail-puck.pos-right { left: 28px; }

.rail-caption {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 10.5px;
}

.rail-flag {
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--accent, var(--text)) 18%, transparent);
  color: var(--accent, var(--text));
  font-weight: 650;
}

.zone-tabs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.zone-tab {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--ctrl-radius, 9px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease, color 140ms ease, transform 140ms cubic-bezier(0.23, 1, 0.32, 1);
}

.zone-tab:hover {
  border-color: var(--line-strong);
  color: var(--text);
}

.zone-tab:active {
  transform: scale(0.98);
}

.zone-tab.is-active {
  border-color: var(--accent, var(--text));
  background: color-mix(in srgb, var(--accent, var(--text)) 12%, var(--surface));
  color: var(--text);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent, var(--text)) 28%, transparent);
}

.zone-tab-title {
  font-size: 12px;
  font-weight: 650;
  color: var(--text);
}

.zone-tab-summary {
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.zone-tab.is-active .zone-tab-summary {
  color: var(--text-2);
}

/* 主题专属实体外壳差异化 */
.instrument-bench.theme-mecha .replica-floating-shell {
  border-radius: 4px;
  background: linear-gradient(180deg, #252b36, #141820);
  border-color: rgba(245, 158, 11, 0.65);
}

.instrument-bench.theme-blueprint .bench-stage {
  background:
    linear-gradient(rgba(186, 230, 253, 0.08) 1px, transparent 1px) 0 0 / 18px 18px,
    linear-gradient(90deg, rgba(186, 230, 253, 0.08) 1px, transparent 1px) 0 0 / 18px 18px,
    #0b2545;
}

.instrument-bench.theme-blueprint .replica-floating-shell {
  border-radius: 2px;
  border-style: dashed;
  border-color: rgba(224, 242, 254, 0.78);
  background: rgba(11, 37, 69, 0.92);
}

.instrument-bench.theme-pixel .replica-floating-shell {
  border-radius: 0;
  border-width: 2px;
  border-color: #7c72ad;
  box-shadow: 3px 3px 0 rgba(0, 0, 0, 0.45);
}

@container settings (max-width: 580px) {
  .zone-tabs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (prefers-reduced-motion: reduce) {
  .model-assembly,
  .rail-puck,
  .hotspot,
  .zone-tab {
    transition: none;
  }
}
</style>
