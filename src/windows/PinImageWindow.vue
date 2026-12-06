<script setup lang="ts">
/**
 * 截屏 / 剪贴板独立置顶贴图浮窗（Snipaste 级浮图）：
 * - 鼠标移开时完全纯净仅显示图片本身（带极细 1px 边框与柔和投影）；
 * - 整图支持左键拖拽移动、滚轮 25%–400% 居中平滑缩放、双击图片或按 Esc 关闭；
 * - 鼠标悬停时顶部淡入极简半透明控制条：置顶锁定、透明度档位、1:1 还原、复制图片、单窗级会议/录屏隐身、关闭。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LogicalSize, PhysicalPosition } from '@tauri-apps/api/dpi'
import HubMotionConfig from '@/components/HubMotionConfig.vue'
import Icon from '@/components/Icon.vue'
import { invokeHost, isDesktop, onUiState, readUiState, type UiState } from '@/lib/desktop/desktop'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import { isThemeMode, normalizeThemeMode } from '@/lib/themes'
import { state } from '@/store'
import {
  clampPinZoom,
  computeCenteredZoomPosition,
  computePinWindowSize,
  cyclePinOpacity,
  nextPinZoom,
  PIN_FRAME_PADDING,
  PIN_OPACITY_PRESETS
} from './pinImageZoom'

interface PinImageContent {
  dataUri: string
  width: number
  height: number
  name: string
}

const content = ref<PinImageContent | null>(null)
const error = ref('')
const loaded = ref(false)
const alwaysOnTop = ref(true)
const togglingPin = ref(false)
const opacityPercent = ref<number>(100)
const zoomPercent = ref<number>(100)
const showZoomBadge = ref(false)
const copiedOk = ref(false)
const copying = ref(false)
const hovering = ref(false)
const windowWidth = ref(420)

const baseLogicalSize = ref({ width: 400, height: 280 })
let scaleFactor = 1
let disposed = false
let zoomBadgeTimer: ReturnType<typeof setTimeout> | undefined
let copiedTimer: ReturnType<typeof setTimeout> | undefined
let stopTheme: (() => void) | undefined
let stopResized: (() => void) | undefined
let zoomSeq = 0

const {
  globalHidden: globalPrivacyHidden,
  effectiveHidden: capturePrivacyHidden,
  togglingPrivacy,
  privacyTitle,
  privacyAriaLabel,
  syncGlobalFromUi: syncPrivacyFromUi,
  refreshPrivacy,
  togglePrivacy: toggleCapturePrivacy
} = useWindowCapturePrivacy(message => { error.value = message })

const compactBar = computed(() => windowWidth.value < 340)
const frameStyle = computed(() => ({
  opacity: String(opacityPercent.value / 100)
}))

function syncTheme(ui: UiState): void {
  state.settings.theme = isThemeMode(ui.theme) ? ui.theme : normalizeThemeMode(ui.theme)
  state.ui.islandReducedMotion = Boolean(ui.islandReducedMotion)
  syncPrivacyFromUi(ui)
}

function flashZoomBadge(): void {
  showZoomBadge.value = true
  clearTimeout(zoomBadgeTimer)
  zoomBadgeTimer = setTimeout(() => {
    showZoomBadge.value = false
  }, 900)
}

async function applyZoom(targetZoom: number, showBadge = true): Promise<void> {
  const clamped = clampPinZoom(targetZoom)
  const seq = ++zoomSeq
  zoomPercent.value = clamped
  if (showBadge) flashZoomBadge()
  if (!isDesktop) return
  try {
    const win = getCurrentWindow()
    const [pos, innerSize, sf] = await Promise.all([
      win.outerPosition(),
      win.innerSize(),
      win.scaleFactor().catch(() => scaleFactor)
    ])
    if (disposed || seq !== zoomSeq) return
    scaleFactor = sf > 0 ? sf : 1
    const nextLogical = computePinWindowSize(
      baseLogicalSize.value.width,
      baseLogicalSize.value.height,
      clamped
    )
    const nextPhysW = Math.round(nextLogical.width * scaleFactor)
    const nextPhysH = Math.round(nextLogical.height * scaleFactor)
    const nextPos = computeCenteredZoomPosition(
      pos.x,
      pos.y,
      innerSize.width,
      innerSize.height,
      nextPhysW,
      nextPhysH
    )
    await win.setSize(new LogicalSize(nextLogical.width, nextLogical.height))
    await win.setPosition(new PhysicalPosition(nextPos.x, nextPos.y))
    windowWidth.value = nextLogical.width
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

function onImageLoad(event: Event): void {
  const img = event.target as HTMLImageElement
  const natW = img.naturalWidth || content.value?.width || 400
  const natH = img.naturalHeight || content.value?.height || 280
  const sf = scaleFactor > 0 ? scaleFactor : 1
  baseLogicalSize.value = {
    width: Math.max(1, natW / sf),
    height: Math.max(1, natH / sf)
  }
  const actualContentW = Math.max(1, window.innerWidth - PIN_FRAME_PADDING)
  zoomPercent.value = clampPinZoom((actualContentW / baseLogicalSize.value.width) * 100)
  windowWidth.value = window.innerWidth
  loaded.value = true
}

function handleWheel(event: WheelEvent): void {
  if (!loaded.value) return
  const next = nextPinZoom(zoomPercent.value, event.deltaY)
  if (next === zoomPercent.value) {
    flashZoomBadge()
    return
  }
  void applyZoom(next, true)
}

async function handleDragStart(event: PointerEvent): Promise<void> {
  if (!isDesktop || event.button !== 0) return
  if ((event.target as Element | null)?.closest('.pin-toolbar')) return
  try {
    await getCurrentWindow().startDragging()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

function handleDoubleClick(event: MouseEvent): void {
  if ((event.target as Element | null)?.closest('.pin-toolbar')) return
  void handleClose()
}

async function toggleAlwaysOnTop(): Promise<void> {
  if (togglingPin.value) return
  togglingPin.value = true
  const next = !alwaysOnTop.value
  try {
    if (isDesktop) {
      await getCurrentWindow().setAlwaysOnTop(next)
    }
    alwaysOnTop.value = next
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    togglingPin.value = false
  }
}

function setOpacityPreset(val: number): void {
  opacityPercent.value = val
}

function stepOpacity(): void {
  opacityPercent.value = cyclePinOpacity(opacityPercent.value)
}

function resetToOneToOne(): void {
  if (!loaded.value) return
  void applyZoom(100, true)
}

async function handleCopyImage(): Promise<void> {
  if (copying.value || !loaded.value) return
  copying.value = true
  try {
    if (isDesktop) {
      await invokeHost('copy_pin_image')
    }
    copiedOk.value = true
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedOk.value = false
    }, 1300)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    copying.value = false
  }
}

async function handleClose(): Promise<void> {
  if (!isDesktop) return
  try {
    await getCurrentWindow().close()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    void handleClose()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
    event.preventDefault()
    void handleCopyImage()
    return
  }
  if (event.key === '1' || event.key === '0') {
    event.preventDefault()
    resetToOneToOne()
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  const win = getCurrentWindow()
  try {
    scaleFactor = (await win.scaleFactor()) || 1
  } catch {
    scaleFactor = window.devicePixelRatio || 1
  }

  const [themeStop, resizedStop] = await Promise.all([
    onUiState(syncTheme).catch(() => undefined),
    win.onResized(({ payload }) => {
      if (!disposed && scaleFactor > 0) {
        windowWidth.value = Math.round(payload.width / scaleFactor)
      }
    }).catch(() => undefined)
  ])
  if (disposed) {
    themeStop?.()
    resizedStop?.()
    return
  }
  stopTheme = themeStop
  stopResized = resizedStop

  void Promise.all([
    readUiState().then(ui => { if (!disposed) syncTheme(ui) }).catch(() => {}),
    refreshPrivacy().catch(() => {}),
    win.isAlwaysOnTop().then(v => { if (!disposed) alwaysOnTop.value = v }).catch(() => {})
  ])

  try {
    const data = await invokeHost<PinImageContent>('get_pin_image_content')
    if (!disposed) content.value = data
  } catch (err) {
    if (!disposed) error.value = err instanceof Error ? err.message : String(err)
  }
})

onBeforeUnmount(() => {
  disposed = true
  clearTimeout(zoomBadgeTimer)
  clearTimeout(copiedTimer)
  window.removeEventListener('keydown', handleKeydown)
  stopTheme?.()
  stopResized?.()
})
</script>

<template>
  <HubMotionConfig>
    <main
      class="pin-root"
      aria-label="置顶贴图浮窗"
      @mouseenter="hovering = true"
      @mouseleave="hovering = false"
      @pointerdown="handleDragStart"
      @dblclick="handleDoubleClick"
      @wheel.prevent="handleWheel"
    >
      <div class="pin-frame" :class="{ 'is-hovered': hovering }" :style="frameStyle">
        <img
          v-if="content"
          class="pin-img"
          :src="content.dataUri"
          :alt="content.name"
          draggable="false"
          @load="onImageLoad"
          @error="error = '图片解码失败'"
        />
        <div v-else-if="error" class="pin-fallback" role="alert">
          <Icon name="image" :size="24" />
          <p>{{ error }}</p>
          <button type="button" class="pin-fallback-btn" @click.stop="handleClose">关闭</button>
        </div>
        <div v-else class="pin-fallback" role="status">
          <span class="pin-spinner" aria-hidden="true" />
        </div>
      </div>

      <!-- 滚轮缩放时的居中百分比小徽章 -->
      <div v-if="showZoomBadge" class="pin-zoom-badge tnum" aria-live="polite">
        {{ zoomPercent }}%
      </div>

      <!-- 鼠标悬停时淡入的极简半透明悬浮控制条 -->
      <div
        class="pin-toolbar"
        :class="{ 'is-visible': hovering || !loaded }"
        role="toolbar"
        aria-label="贴图控制条"
        @pointerdown.stop
        @dblclick.stop
      >
        <button
          type="button"
          class="pin-tool-btn"
          :class="{ 'is-active': alwaysOnTop }"
          :disabled="togglingPin"
          :title="alwaysOnTop ? '已置顶锁定（点击取消置顶）' : '置顶锁定到屏幕最前'"
          :aria-label="alwaysOnTop ? '取消置顶' : '置顶贴图'"
          :aria-pressed="alwaysOnTop"
          @click="toggleAlwaysOnTop"
        >
          <Icon name="pin" :size="13" />
        </button>

        <!-- 透明度微调：宽图展示 4 档药丸，窄图自动收敛为循环切换钮 -->
        <div v-if="!compactBar" class="pin-opacity-group" role="group" aria-label="透明度档位">
          <button
            v-for="preset in PIN_OPACITY_PRESETS"
            :key="preset"
            type="button"
            class="pin-op-btn tnum"
            :class="{ 'is-active': opacityPercent === preset }"
            :title="`透明度 ${preset}%`"
            @click="setOpacityPreset(preset)"
          >
            {{ preset }}%
          </button>
        </div>
        <button
          v-else
          type="button"
          class="pin-tool-btn pin-text-btn tnum"
          :title="`切换透明度（当前 ${opacityPercent}%）`"
          aria-label="切换贴图透明度"
          @click="stepOpacity"
        >
          {{ opacityPercent }}%
        </button>

        <button
          type="button"
          class="pin-tool-btn pin-text-btn tnum"
          :disabled="!loaded"
          title="还原 1:1 原始尺寸（快捷键 1）"
          aria-label="还原 1:1 原始尺寸"
          @click="resetToOneToOne"
        >
          1:1
        </button>

        <button
          type="button"
          class="pin-tool-btn"
          :class="{ 'is-success': copiedOk }"
          :disabled="!loaded || copying"
          :title="copiedOk ? '已复制图片到剪贴板' : '复制图片到剪贴板（Ctrl+C）'"
          aria-label="复制图片到剪贴板"
          @click="handleCopyImage"
        >
          <Icon :name="copiedOk ? 'check' : 'copy'" :size="13" />
        </button>

        <button
          type="button"
          class="pin-tool-btn"
          :class="{ 'is-privacy-on': capturePrivacyHidden, 'is-global-locked': globalPrivacyHidden }"
          :disabled="togglingPrivacy"
          :title="privacyTitle"
          :aria-label="privacyAriaLabel"
          :aria-pressed="capturePrivacyHidden"
          @click="toggleCapturePrivacy"
        >
          <Icon name="eye-off" :size="13" />
        </button>

        <span class="pin-tool-sep" aria-hidden="true" />

        <button
          type="button"
          class="pin-tool-btn pin-close-btn"
          title="关闭贴图（Esc 或双击图片）"
          aria-label="关闭贴图"
          @click="handleClose"
        >
          <Icon name="close" :size="13" />
        </button>
      </div>
    </main>
  </HubMotionConfig>
</template>

<style scoped>
.pin-root {
  position: relative;
  width: 100vw;
  height: 100vh;
  padding: 8px;
  background: transparent;
  overflow: hidden;
  user-select: none;
  cursor: move;
}

.pin-frame {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.42);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.32), 0 0 0 1px rgba(0, 0, 0, 0.16);
  background: rgba(15, 23, 42, 0.08);
  transition: opacity 140ms ease, border-color 140ms ease;
}

.pin-frame.is-hovered {
  border-color: color-mix(in srgb, var(--accent, #3b82f6) 72%, rgba(255, 255, 255, 0.5));
}

.pin-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
  user-select: none;
}

.pin-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px;
  background: var(--surface);
  color: var(--text-2);
  font-size: 12px;
  text-align: center;
}

.pin-fallback-btn {
  padding: 4px 12px;
  border-radius: 6px;
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
}

.pin-spinner {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid var(--line-strong);
  border-top-color: var(--accent);
  animation: pin-spin 0.8s linear infinite;
}

@keyframes pin-spin {
  to { transform: rotate(360deg); }
}

.pin-zoom-badge {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #f8fafc;
  font-size: 12px;
  font-weight: 600;
  pointer-events: none;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
}

.pin-toolbar {
  position: absolute;
  top: 14px;
  left: 50%;
  transform: translateX(-50%) translateY(-4px);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: calc(100% - 28px);
  padding: 3px 5px;
  border-radius: 999px;
  background: rgba(15, 20, 28, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(10px);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.34);
  color: #e2e8f0;
  opacity: 0;
  pointer-events: none;
  cursor: default;
  transition: opacity 150ms ease, transform 150ms ease;
}

.pin-toolbar.is-visible {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
  pointer-events: auto;
}

.pin-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  color: #cbd5e1;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.pin-tool-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.pin-tool-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

.pin-text-btn {
  width: auto;
  padding: 0 7px;
}

.pin-tool-btn.is-active {
  background: var(--accent, #3b82f6);
  color: var(--accent-text, #ffffff);
}

.pin-tool-btn.is-success {
  background: rgba(22, 163, 74, 0.28);
  color: #4ade80;
}

.pin-tool-btn.is-privacy-on {
  background: rgba(22, 163, 74, 0.3);
  color: #4ade80;
}

.pin-tool-btn.is-global-locked {
  cursor: default;
}

.pin-close-btn:hover:not(:disabled) {
  background: #e11d48;
  color: #ffffff;
}

.pin-opacity-group {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 1px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
}

.pin-op-btn {
  height: 20px;
  padding: 0 5px;
  border-radius: 999px;
  color: #cbd5e1;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.pin-op-btn:hover {
  color: #ffffff;
}

.pin-op-btn.is-active {
  background: rgba(255, 255, 255, 0.22);
  color: #ffffff;
}

.pin-tool-sep {
  width: 1px;
  height: 14px;
  margin: 0 1px;
  background: rgba(255, 255, 255, 0.16);
}

.tnum {
  font-variant-numeric: tabular-nums;
}
</style>
