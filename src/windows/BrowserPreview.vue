<script setup lang="ts">
/**
 * 浏览器实机预览入口：
 * - 默认画面与打包后的 EXE 实机保持完全同源（直接渲染真实灵动岛、设置窗与图片预览窗，无顶部冗余工具条）；
 * - 右下角仅保留极简视图切换（实机效果 / 动画包示例）与默认收起的「示例触发」轻量折叠面板。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import GsapShowcase from '@/components/GsapShowcase.vue'
import HubMotionConfig from '@/components/HubMotionConfig.vue'
import Icon from '@/components/Icon.vue'
import { hasOpenThemedSelect } from '@/components/ThemedSelect.vue'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import IslandEntry from '@/features/island/IslandEntry.vue'
import type { TelemetrySnapshot } from '@/features/island/telemetryReadout'
import type { MailNotice } from '@/features/mail/mail'
import SettingsWindow from '@/features/settings/SettingsWindow.vue'
import ImagePreviewWindow from './ImagePreviewWindow.vue'
import { browserImagePreview } from '@/mock/image-preview'
import { startBrowserPackSimulation, stopBrowserPackSimulation } from '@/features/pack/useTaskRunner'
import { closeSettings, isDarkTheme, setTheme, state } from '@/store'
import { normalizeIslandShape } from '@/lib/islandShapes'
import { previewApps, previewIcons } from '@/mock/preview-icons'
import { makeShelfSamples } from '@/mock/shelf-samples'
import { closeShelfPreview, loadBrowserShelfSamples, openShelfPreview, removeShelfFiles, shelf, undoShelfRemove } from '@/features/files/shelf'

type PreviewView = 'island' | 'motion'

const previewMode = new URLSearchParams(location.search).get('preview')
const settingsStandalone = previewMode === 'settings-window'

const activeView = ref<PreviewView>('island')
const demoDrawerOpen = ref(false)
const keepOpen = ref(false)
const fullscreenSim = ref(false)

const feedback = ref({ kind: '', sequence: 0 })
const telemetryDemoSample = ref<TelemetrySnapshot | null>(null)
const demoMailNotices = ref<MailNotice[]>([])
const demoNote = ref('用于纯网页下触发无后端事件（验证码直拷、打包进度、微读数与文件暂存等）。')

const imageDialog = ref<HTMLDialogElement | null>(null)
const imageDemoHeader = ref<HTMLElement | null>(null)
const imageDemoSize = ref({ width: 720, height: 540 })

const islandShape = computed(() => normalizeIslandShape(state.ui.islandShape))
const islandAnchor = computed<'left' | 'center' | 'right'>(() =>
  state.ui.islandAnchor === 'left' || state.ui.islandAnchor === 'right' ? state.ui.islandAnchor : 'center'
)
const stageClass = computed(() => [
  `anchor-${islandAnchor.value}`,
  `shape-${islandShape.value}`
])

watch(browserImagePreview, async content => {
  await nextTick()
  if (content) {
    if (!imageDialog.value?.open) imageDialog.value?.showModal()
    imageDialog.value?.querySelector<HTMLButtonElement>('.close-button')?.focus({ preventScroll: true })
  } else {
    imageDialog.value?.close()
  }
})

function resizeImageDemo(size: { width: number; height: number }): void {
  imageDemoSize.value = {
    width: size.width + 2,
    height: size.height + (imageDemoHeader.value?.offsetHeight ?? 36) + 2
  }
}

function closeImageDemo(): void {
  imageDialog.value?.close()
  browserImagePreview.value = null
}

// 注入网页端合成应用与图标；主题、形态、尺寸与动效统一沿用 store 默认值并由真实设置窗控制。
state.apps = previewApps
state.icons = previewIcons
state.ui.islandExpanded = false
state.ui.fullscreenSuppressed = false
if (previewMode === 'settings' || settingsStandalone) state.ui.settingsOpen = true

watch(
  [fullscreenSim, () => state.ui.islandAppearance.avoidFullscreen],
  () => {
    state.ui.fullscreenSuppressed = Boolean(state.ui.islandAppearance.avoidFullscreen && fullscreenSim.value)
    if (state.ui.fullscreenSuppressed) {
      state.ui.islandExpanded = false
      keepOpen.value = false
      closeShelfPreview()
    }
  }
)

watch(activeView, view => {
  if (view !== 'island') {
    demoDrawerOpen.value = false
  }
})

function clearTask(): void {
  stopBrowserPackSimulation(true)
  state.ui.translationPending = 0
  state.translation.status = 'idle'
  state.ui.paused = false
  state.settings.recordClipboard = true
  shelf.busy = false
  shelf.activity = ''
  telemetryDemoSample.value = null
  demoMailNotices.value = []
  feedback.value = { kind: '', sequence: feedback.value.sequence + 1 }
}

function packDemo(mode: 'pack' | 'error'): void {
  clearTask()
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  state.ui.islandExpanded = false
  startBrowserPackSimulation(mode)
  demoNote.value = mode === 'error'
    ? '已触发「打包出错」演示：可观察轨道进度、倒计时与报错直达日志。'
    : '已触发「模拟打包」演示：可观察轨道巡航、进度环、实时日志与完成反馈。'
}

function mailCodeDemo(): void {
  clearTask()
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  state.ui.islandExpanded = false
  demoMailNotices.value = [{
    id: `demo-mail-${Date.now()}`,
    provider: 'qq',
    address: 'demo@qq.com',
    subject: '登录安全验证码',
    sender: '安全中心',
    code: '482916',
    links: [{ label: '查看详情', domain: 'mail.qq.com' }]
  }]
  demoNote.value = '已注入模拟验证码邮件：可直接点击胶囊右侧「482916」一键复制。'
}

async function capsuleDemo(kind: string): Promise<void> {
  const wasPaused = state.ui.paused
  const wasTelemetry = telemetryDemoSample.value !== null
  clearTask()
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  await nextTick()
  state.ui.islandExpanded = false
  if (kind === 'working') {
    state.ui.translationPending = 1
    demoNote.value = '正在模拟翻译中；可点击翻译完成、翻译失败或结束任务切换。'
  } else if (kind === 'paused') {
    state.ui.paused = !wasPaused
    state.settings.recordClipboard = wasPaused
    demoNote.value = state.ui.paused ? '已模拟暂停记录；再次点击可恢复。' : '已恢复剪贴板记录状态。'
  } else if (kind === 'telemetry') {
    if (!wasTelemetry) {
      telemetryDemoSample.value = {
        netState: 'ready',
        downBps: 12_980_000,
        upBps: 368_000,
        cpuPercent: 42,
        gpuPercent: 28,
        gpuTempC: 61,
        gpuVramUsedMb: 2458,
        gpuVramTotalMb: 8192,
        gpuVramPercent: 30,
        memoryPercent: 68
      }
      demoNote.value = '正在显示合成微读数样本；再次点击或点结束任务可关闭。'
    } else {
      demoNote.value = '已关闭合成微读数演示，胶囊恢复默认时间显示。'
    }
  } else if (kind) {
    feedback.value = { kind, sequence: feedback.value.sequence + 1 }
    demoNote.value = '结果提示保持约 2.6 秒，随后自动恢复常态。'
  } else {
    demoNote.value = '已结束当前模拟任务。'
  }
}

async function filesDemo(id?: string, reload = false): Promise<void> {
  clearTask()
  closeSettings()
  closeShelfPreview()
  fullscreenSim.value = false
  await nextTick()
  if (reload || !shelf.entries.length || (id && !shelf.entries.some(item => item.id === `preview-${id}`))) {
    loadBrowserShelfSamples(makeShelfSamples())
  }
  keepOpen.value = true
  state.ui.islandPage = 'files'
  state.ui.panel = 'files'
  state.ui.islandExpanded = true
  if (id) {
    const item = shelf.entries.find(entry => entry.id === `preview-${id}`)
    if (item) await openShelfPreview(item)
  }
  demoNote.value = '示例文件仅存在网页内存中，可测试列表预览、移出与撤销。'
}

async function removeDemo(): Promise<void> {
  await filesDemo()
  const item = shelf.entries[0]
  if (item) await removeShelfFiles([item.id])
  demoNote.value = '已移出一项示例文件，可点击「撤销移出」或在列表按 Ctrl+Z 恢复。'
}

async function undoDemo(): Promise<void> {
  closeShelfPreview()
  keepOpen.value = true
  state.ui.islandPage = 'files'
  state.ui.islandExpanded = true
  await undoShelfRemove()
  demoNote.value = '已撤销移出，示例文件已恢复。'
}

async function resetDemo(): Promise<void> {
  clearTask()
  closeSettings()
  loadBrowserShelfSamples([])
  keepOpen.value = false
  fullscreenSim.value = false
  await nextTick()
  state.ui.islandExpanded = false
  state.ui.islandPage = 'applications'
  state.ui.panel = null
  demoNote.value = '示例状态已重置，当前主题与外观设置保持不变。'
}

function openRealSettings(): void {
  demoDrawerOpen.value = false
  state.ui.settingsOpen = true
}

function keydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing) return
  if (state.ui.settingsOpen) {
    if (hasOpenThemedSelect()) return
    closeSettings()
    return
  }
  if (demoDrawerOpen.value) {
    demoDrawerOpen.value = false
  }
}

onMounted(() => window.addEventListener('keydown', keydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', keydown)
  stopBrowserPackSimulation(true)
  browserImagePreview.value = null
})
</script>

<template>
  <HubMotionConfig>
    <div class="preview" :class="{ dark: isDarkTheme(), 'is-motion-view': activeView === 'motion' }">
      <!-- 实机效果视图：与打包 EXE 保持一致的纯净桌面 + 顶部同源灵动岛 -->
      <main v-show="activeView === 'island'" class="preview-stage" :class="stageClass" aria-label="DesktopHub 实机效果">
        <IslandEntry
          :preview-feedback="feedback"
          :preview-keep-open="keepOpen"
          :preview-telemetry="telemetryDemoSample"
          :preview-mail="demoMailNotices"
        />
      </main>

      <!-- 项目动画包演示示例视图 -->
      <main v-if="activeView === 'motion'" class="motion-stage" aria-label="项目动画包演示示例">
        <GsapShowcase />
      </main>

      <!-- 真实设置窗口（与 EXE 同源，点灵动岛内设置按钮即可打开） -->
      <SettingsWindow v-if="state.ui.settingsOpen" :standalone="settingsStandalone" />

      <!-- 独立图片预览窗（与 EXE 同源） -->
      <dialog
        ref="imageDialog"
        class="image-demo"
        aria-label="图片预览"
        :style="{ width: `${imageDemoSize.width}px`, height: `${imageDemoSize.height}px` }"
        @cancel.prevent="closeImageDemo"
        @close="browserImagePreview = null"
      >
        <header ref="imageDemoHeader" class="image-demo-header">
          <span>图片预览</span>
          <div>
            <button type="button" :aria-pressed="state.settings.theme === 'light'" @click="setTheme('light')">浅色</button>
            <button type="button" :aria-pressed="state.settings.theme === 'dark'" @click="setTheme('dark')">深色</button>
            <button type="button" :aria-pressed="state.settings.theme === 'midnight'" @click="setTheme('midnight')">星舰仪表</button>
          </div>
        </header>
        <ImagePreviewWindow
          v-if="browserImagePreview"
          :demo-content="browserImagePreview"
          @close="closeImageDemo"
          @resize="resizeImageDemo"
        />
      </dialog>

      <!-- 角落默认收起的「示例触发」轻量折叠面板（复用 preview-lab 类名，防止点击误收灵动岛） -->
      <Transition name="drawer-pop">
        <aside
          v-if="activeView === 'island' && demoDrawerOpen"
          class="preview-lab demo-drawer"
          aria-label="无后端示例触发器"
        >
          <header class="drawer-head">
            <strong>示例触发</strong>
            <div class="drawer-head-actions">
              <button type="button" class="drawer-link" @click="openRealSettings">设置</button>
              <button type="button" class="drawer-link" @click="resetDemo">重置</button>
              <button type="button" class="drawer-link" aria-label="收起示例触发面板" @click="demoDrawerOpen = false">收起</button>
            </div>
          </header>

          <fieldset>
            <legend>任务胶囊</legend>
            <div class="demo-buttons">
              <button type="button" :aria-pressed="demoMailNotices.length > 0" @click="mailCodeDemo">验证码直拷</button>
              <button type="button" :aria-pressed="telemetryDemoSample !== null" @click="capsuleDemo('telemetry')">模拟微读数</button>
              <button type="button" :aria-pressed="state.ui.translationPending > 0" @click="capsuleDemo('working')">翻译中</button>
              <button type="button" @click="capsuleDemo('translated')">翻译完成</button>
              <button type="button" @click="capsuleDemo('translation-error')">翻译失败</button>
              <button type="button" @click="packDemo('pack')">模拟打包</button>
              <button type="button" @click="packDemo('error')">打包出错</button>
              <button type="button" @click="capsuleDemo('copied')">已复制</button>
              <button type="button" :aria-pressed="state.ui.paused" @click="capsuleDemo('paused')">{{ state.ui.paused ? '恢复记录' : '暂停记录' }}</button>
              <button type="button" @click="capsuleDemo('')">结束任务</button>
            </div>
          </fieldset>

          <fieldset>
            <legend>文件暂存与预览</legend>
            <div class="demo-buttons">
              <button type="button" @click="filesDemo(undefined, true)">载入示例</button>
              <button type="button" @click="filesDemo('text')">文本预览</button>
              <button type="button" @click="filesDemo('image')">图片预览</button>
              <button type="button" @click="filesDemo('missing')">文件失效</button>
              <button type="button" @click="removeDemo">移出一项</button>
              <button type="button" :disabled="!shelf.undoCount" @click="undoDemo">撤销移出</button>
            </div>
          </fieldset>

          <div class="drawer-toggles">
            <label class="drawer-check"><input v-model="keepOpen" type="checkbox" />保持展开</label>
            <label class="drawer-check"><input v-model="fullscreenSim" type="checkbox" />模拟全屏细线</label>
          </div>

          <p class="drawer-note" role="status">{{ demoNote }}</p>
        </aside>
      </Transition>

      <!-- 右下角极简切换浮标（复用 preview-tools 类名，避免点击时触发灵动岛空白收起） -->
      <nav class="preview-tools corner-dock" aria-label="视图切换与示例入口">
        <div class="view-switch" role="tablist" aria-label="预览视图">
          <button
            type="button"
            role="tab"
            :aria-selected="activeView === 'island'"
            :class="{ 'is-active': activeView === 'island' }"
            @click="activeView = 'island'"
          >
            实机效果
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeView === 'motion'"
            :class="{ 'is-active': activeView === 'motion' }"
            @click="activeView = 'motion'"
          >
            动画包示例
          </button>
        </div>

        <template v-if="activeView === 'island'">
          <span class="dock-sep" aria-hidden="true" />
          <button
            type="button"
            class="trigger-toggle"
            :aria-expanded="demoDrawerOpen"
            :class="{ 'is-open': demoDrawerOpen }"
            @click="demoDrawerOpen = !demoDrawerOpen"
          >
            <span>示例触发</span>
            <span class="trigger-caret" aria-hidden="true">{{ demoDrawerOpen ? '▾' : '▴' }}</span>
          </button>
        </template>
      </nav>

      <!-- 收起态轻提示 -->
      <div v-if="!state.ui.settingsOpen && !state.ui.islandExpanded" class="toasts" role="status" aria-live="polite">
        <GsapPresence
          group
          tag="div"
          :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: 10, scale: 0.96 }"
          :animate="{ opacity: 1, y: 0, scale: 1 }"
          :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.96 }"
          :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
        >
          <div v-for="toast in state.toasts" :key="toast.id" class="toast">
            <Icon :name="toast.kind === 'success' ? 'check' : 'info'" :size="16" />
            <span>{{ toast.text }}</span>
          </div>
        </GsapPresence>
      </div>
    </div>
  </HubMotionConfig>
</template>

<style scoped>
.preview {
  --wallpaper: url('../mock/liquid-wallpaper.svg');
  position: relative;
  min-height: 100%;
  height: 100%;
  overflow: auto;
  background: var(--wallpaper) center / cover fixed;
  color: #252b3c;
}

.preview.dark {
  background-color: #101a31;
  background-image: linear-gradient(rgba(10, 18, 40, 0.72), rgba(10, 18, 40, 0.72)), var(--wallpaper);
  color: #e3e8f2;
}

.preview-stage {
  display: flex;
  justify-content: center;
  align-items: flex-start;
  min-height: 100%;
  padding: 0 12px 72px;
}

.preview-stage.shape-floating {
  padding-top: 10px;
}

.preview-stage.anchor-left {
  justify-content: flex-start;
}

.preview-stage.anchor-right {
  justify-content: flex-end;
}

.motion-stage {
  display: flex;
  justify-content: center;
  align-items: flex-start;
  min-height: 100%;
  padding: 28px 24px 88px;
}

/* 右下角极简切换浮标 */
.corner-dock {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 40;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: color-mix(in srgb, var(--surface-glass, var(--surface)) 90%, transparent);
  backdrop-filter: var(--glass-backdrop, blur(14px));
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.18);
  color: var(--text);
  font-size: 12px;
}

.view-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.view-switch button,
.trigger-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.view-switch button:hover,
.trigger-toggle:hover {
  color: var(--text);
  background: var(--hover);
}

.view-switch button.is-active {
  background: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}

.trigger-toggle.is-open {
  background: var(--accent-weak);
  border-color: var(--accent);
  color: var(--text);
}

.trigger-caret {
  font-size: 10px;
  opacity: 0.78;
}

.dock-sep {
  width: 1px;
  height: 14px;
  background: var(--line);
}

/* 默认收起的「示例触发」轻量浮层 */
.demo-drawer {
  position: fixed;
  right: 16px;
  bottom: 58px;
  z-index: 40;
  width: min(296px, calc(100vw - 32px));
  max-height: calc(100vh - 96px);
  overflow: auto;
  padding: 14px;
  border: 1px solid var(--line-strong);
  border-radius: 16px;
  background: color-mix(in srgb, var(--surface-glass, var(--surface)) 94%, transparent);
  backdrop-filter: var(--glass-backdrop, blur(16px));
  color: var(--text);
  box-shadow: 0 14px 36px rgb(0 0 0 / 0.24);
}

.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.drawer-head strong {
  font-size: 13px;
  font-weight: 650;
}

.drawer-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.drawer-link {
  padding: 2px 4px;
  font-size: 11px;
  color: var(--text-2);
  border-radius: 6px;
}

.drawer-link:hover {
  color: var(--text);
  background: var(--hover);
}

.demo-drawer fieldset {
  min-width: 0;
  padding: 0;
  border: 0;
  margin: 0 0 12px;
}

.demo-drawer legend {
  padding: 0;
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--text-2);
}

.demo-buttons {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.demo-buttons button {
  min-height: 30px;
  border-radius: 8px;
  padding: 5px 6px;
  font-size: 11.5px;
  color: var(--text);
  background: var(--tile-surface);
  border: 1px solid var(--line);
  box-shadow: var(--tile-shadow);
  transition: box-shadow 140ms ease, border-color 140ms ease, background 140ms ease;
}

.demo-buttons button:hover:not(:disabled) {
  border-color: var(--line-strong);
  box-shadow: var(--tile-hover-shadow);
}

.demo-buttons button[aria-pressed='true'] {
  background: var(--accent-weak);
  border-color: var(--accent);
}

.demo-buttons button:disabled {
  color: var(--text-3);
  cursor: default;
  border-style: dashed;
}

.drawer-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.drawer-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-2);
  cursor: pointer;
}

.drawer-check input {
  accent-color: var(--accent);
}

.drawer-note {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-2);
}

.corner-dock button:focus-visible,
.demo-drawer button:focus-visible,
.demo-drawer input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.drawer-pop-enter-active,
.drawer-pop-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}

.drawer-pop-enter-from,
.drawer-pop-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.97);
}

.toasts {
  position: fixed;
  bottom: 62px;
  left: 50%;
  transform: translateX(-50%);
  display: grid;
  gap: 8px;
  z-index: var(--z-toast);
  pointer-events: none;
}

.toast {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 20px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 4px 18px rgb(0 0 0 / 0.14);
  font-size: 13px;
}

.image-demo {
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: 18px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 24px 80px rgb(0 0 0 / 0.25);
  overflow: hidden;
}

.image-demo[open] {
  display: flex;
  flex-direction: column;
}

.image-demo::backdrop {
  background: rgb(8 12 22 / 0.4);
}

.image-demo-header {
  display: flex;
  flex: none;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 11px;
}

.image-demo-header > div {
  display: flex;
  gap: 4px;
}

.image-demo-header button {
  padding: 3px 6px;
  border-radius: 5px;
  white-space: nowrap;
}

.image-demo-header button[aria-pressed='true'] {
  color: var(--text);
  background: var(--surface);
}

.image-demo :deep(.image-preview-window) {
  flex: 1;
  height: auto;
}
</style>
