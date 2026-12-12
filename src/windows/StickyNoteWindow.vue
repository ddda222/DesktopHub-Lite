<script setup lang="ts">
/**
 * 独立无边框钉屏便利贴窗口（`sticky-note-*`）：
 * - 自定义随 8 套应用主题联动的一体化无边框顶栏（自带方案 A 应用 Logo、类别标题、可拖拽移动、可调大小）；
 * - 置顶钉屏开关（Always on Top，默认开启）；
 * - 会议/录屏隐身开关（单窗级 WDA_EXCLUDEFROMCAPTURE，开会共享屏幕时照着念别人完全看不到）；
 * - 透明度紧凑切换（100% / 90% / 78% / 65%）+ 内容区独立深/浅色阅读切换；
 * - 最小化 / 关闭唯一一套窗口控制按钮。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import HubMotionConfig from '@/components/HubMotionConfig.vue'
import AppLogo from '@/components/AppLogo.vue'
import Icon from '@/components/Icon.vue'
import StickyNotesView from '@/features/sticky/StickyNotesView.vue'
import type { StickyWindowTarget } from '@/features/sticky/stickyTypes'
import { invokeHost, isDesktop, onUiState, readUiState, type UiState } from '@/lib/desktop/desktop'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import { isThemeMode, normalizeThemeMode } from '@/lib/themes'
import { state } from '@/store'

const READER_THEME_KEY = 'desktophub-lite-sticky-reader-theme'
const OPACITY_STEPS = [100, 90, 78, 65] as const

type ReaderMode = 'auto' | 'light' | 'dark'

function readStoredReaderMode(): ReaderMode {
  try {
    const val = localStorage.getItem(READER_THEME_KEY)
    if (val === 'light' || val === 'dark' || val === 'auto') return val
  } catch {
    // 忽略存储异常
  }
  return 'auto'
}

const heading = ref('周期便签')
const alwaysOnTop = ref(true)
const togglingPin = ref(false)
const opacityPercent = ref<number>(100)
const readerTheme = ref<ReaderMode>(readStoredReaderMode())
const targetReady = ref(false)
const initialCategoryId = ref<string | null>(null)
const initialArchiveId = ref<string | null>(null)
const windowError = ref('')
const closeSaveFailed = ref(false)
const stickyViewRef = ref<InstanceType<typeof StickyNotesView> | null>(null)

let disposed = false
let closing = false
let stopTheme: (() => void) | undefined
let stopCloseRequested: (() => void) | undefined

const {
  globalHidden: globalPrivacyHidden,
  effectiveHidden: capturePrivacyHidden,
  togglingPrivacy,
  privacyTitle,
  privacyAriaLabel,
  syncGlobalFromUi: syncPrivacyFromUi,
  refreshPrivacy,
  togglePrivacy: toggleCapturePrivacy
} = useWindowCapturePrivacy(message => { windowError.value = message })

const rootStyle = computed(() => ({
  opacity: String(opacityPercent.value / 100)
}))

const readerButtonTitle = computed(() => {
  if (readerTheme.value === 'light') return '阅读区：浅色纸感（点击切深色）'
  if (readerTheme.value === 'dark') return '阅读区：深色护眼（点击跟随主题）'
  return '阅读区：跟随主题（点击切浅色）'
})

const readerIcon = computed<'sun' | 'moon'>(() =>
  readerTheme.value === 'light' ? 'sun' : 'moon'
)

function syncTheme(ui: UiState): void {
  state.settings.theme = isThemeMode(ui.theme) ? ui.theme : normalizeThemeMode(ui.theme)
  state.ui.islandReducedMotion = Boolean(ui.islandReducedMotion)
  syncPrivacyFromUi(ui)
}

function cycleOpacity(): void {
  const idx = OPACITY_STEPS.indexOf(opacityPercent.value as (typeof OPACITY_STEPS)[number])
  opacityPercent.value = OPACITY_STEPS[(idx + 1) % OPACITY_STEPS.length]
}

function cycleReaderTheme(): void {
  const next: ReaderMode =
    readerTheme.value === 'auto' ? 'light' : readerTheme.value === 'light' ? 'dark' : 'auto'
  readerTheme.value = next
  try {
    localStorage.setItem(READER_THEME_KEY, next)
  } catch {
    // 忽略存储异常
  }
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
    windowError.value = err instanceof Error ? err.message : String(err)
  } finally {
    togglingPin.value = false
  }
}

async function handleMinimize(): Promise<void> {
  if (!isDesktop) return
  try {
    await getCurrentWindow().minimize()
  } catch (err) {
    windowError.value = err instanceof Error ? err.message : String(err)
  }
}

async function closeSafely(force = false): Promise<void> {
  if (!isDesktop || closing) return
  closing = true
  closeSaveFailed.value = false
  windowError.value = ''
  try {
    if (!force && stickyViewRef.value) {
      const ok = await stickyViewRef.value.persistNow()
      if (!ok) {
        closing = false
        closeSaveFailed.value = true
        windowError.value = '保存便签失败，为防止丢字已暂停关闭窗口'
        return
      }
    }
    // 落盘或强制关闭确认完成后直接调用 destroy()，跳过 onCloseRequested 二次拦截并确保异常可复位 closing 状态
    await getCurrentWindow().destroy()
  } catch (err) {
    closing = false
    windowError.value = err instanceof Error ? err.message : String(err)
  }
}

async function handleClose(): Promise<void> {
  await closeSafely(false)
}

function readQueryTarget(): StickyWindowTarget | null {
  if (typeof location === 'undefined') return null
  const params = new URLSearchParams(location.search)
  const categoryId = params.get('sn_cat')?.trim() || ''
  const archiveId = params.get('sn_arch')?.trim() || null
  if (!categoryId) return null
  return { categoryId, archiveId }
}

onMounted(async () => {
  const win = getCurrentWindow()
  const [themeStop, closeStop] = await Promise.all([
    onUiState(syncTheme).catch(() => undefined),
    isDesktop
      ? win.onCloseRequested(async event => {
          if (closing) return
          event.preventDefault()
          await closeSafely(false)
        }).catch(() => undefined)
      : Promise.resolve(undefined)
  ])
  if (disposed) {
    themeStop?.()
    closeStop?.()
    return
  }
  stopTheme = themeStop
  stopCloseRequested = closeStop

  void Promise.all([
    readUiState().then(ui => { if (!disposed) syncTheme(ui) }).catch(() => {}),
    refreshPrivacy().catch(() => {}),
    win.isAlwaysOnTop().then(v => { if (!disposed) alwaysOnTop.value = v }).catch(() => {})
  ])

  const fromQuery = readQueryTarget()
  try {
    const fromHost = isDesktop
      ? await invokeHost<StickyWindowTarget | null>('get_sticky_note_window_target')
      : null
    const resolved = fromHost ?? fromQuery
    if (!disposed) {
      initialCategoryId.value = resolved?.categoryId ?? null
      initialArchiveId.value = resolved?.archiveId ?? null
    }
  } catch {
    if (!disposed) {
      initialCategoryId.value = fromQuery?.categoryId ?? null
      initialArchiveId.value = fromQuery?.archiveId ?? null
    }
  } finally {
    if (!disposed) targetReady.value = true
  }
})

onBeforeUnmount(() => {
  disposed = true
  stopTheme?.()
  stopCloseRequested?.()
})
</script>

<template>
  <HubMotionConfig>
    <main
      class="sticky-win-root"
      :class="readerTheme !== 'auto' ? `reader-${readerTheme}` : ''"
      :style="rootStyle"
      aria-label="独立便利贴窗口"
    >
      <!-- 自定义无边框一体化顶栏（跟随全 8 套主题与阅读浅/深色，极简零重边框） -->
      <header class="sn-chrome">
        <div class="sn-chrome-drag" data-tauri-drag-region>
          <span class="sn-chrome-mark" aria-hidden="true">
            <AppLogo :size="16" />
          </span>
          <span class="sn-chrome-title" data-tauri-drag-region :title="heading">{{ heading }}</span>
          <span
            v-if="capturePrivacyHidden"
            class="sn-privacy-pill"
            data-tauri-drag-region
            :title="privacyTitle"
          >{{ globalPrivacyHidden ? '全局隐身' : '隐身中' }}</span>
        </div>

        <div class="sn-chrome-tools">
          <button
            type="button"
            class="sn-tool-btn sn-opacity-btn tnum"
            :title="`切换窗口透明度（当前 ${opacityPercent}%）`"
            aria-label="切换窗口透明度"
            @click="cycleOpacity"
          >
            {{ opacityPercent }}%
          </button>

          <button
            type="button"
            class="sn-tool-btn"
            :class="{ 'is-active': readerTheme !== 'auto' }"
            :title="readerButtonTitle"
            aria-label="切换内容区深浅阅读背景"
            @click="cycleReaderTheme"
          >
            <Icon :name="readerIcon" :size="13" />
          </button>

          <button
            type="button"
            class="sn-tool-btn sn-privacy-btn"
            :class="{ 'is-privacy-on': capturePrivacyHidden, 'is-global-locked': globalPrivacyHidden }"
            :disabled="togglingPrivacy"
            :title="privacyTitle"
            :aria-label="privacyAriaLabel"
            :aria-pressed="capturePrivacyHidden"
            @click="toggleCapturePrivacy"
          >
            <Icon name="eye-off" :size="13" />
          </button>

          <button
            type="button"
            class="sn-tool-btn sn-pin-btn"
            :class="{ 'is-pinned': alwaysOnTop }"
            :disabled="togglingPin"
            :title="alwaysOnTop ? '取消置顶钉屏' : '置顶钉在屏幕最前（Always on Top）'"
            :aria-label="alwaysOnTop ? '取消置顶' : '置顶钉屏'"
            :aria-pressed="alwaysOnTop"
            @click="toggleAlwaysOnTop"
          >
            <Icon name="pin" :size="13" />
          </button>
        </div>

        <div class="sn-win-controls" role="group" aria-label="窗口控制">
          <button type="button" class="sn-win-btn" title="最小化" aria-label="最小化窗口" @click="handleMinimize">
            <Icon name="minimize" :size="13" />
          </button>
          <button type="button" class="sn-win-btn sn-win-close" title="关闭便利贴" aria-label="关闭窗口" @click="handleClose">
            <Icon name="close" :size="13" />
          </button>
        </div>
      </header>

      <div v-if="windowError" class="sn-error-bar" role="alert">
        <span>{{ windowError }}</span>
        <div v-if="closeSaveFailed" class="sn-error-actions">
          <button type="button" class="sn-err-btn is-primary" @click="closeSafely(false)">重试保存并关闭</button>
          <button type="button" class="sn-err-btn" @click="closeSafely(true)">仍要关闭</button>
          <button type="button" class="sn-err-btn" @click="windowError = ''; closeSaveFailed = false">取消</button>
        </div>
      </div>

      <div class="sn-body">
        <StickyNotesView
          v-if="targetReady"
          ref="stickyViewRef"
          standalone
          :initial-category-id="initialCategoryId"
          :initial-archive-id="initialArchiveId"
          :reader-theme="readerTheme"
          @heading-change="title => (heading = title)"
        />
      </div>
    </main>
  </HubMotionConfig>
</template>

<style scoped>
.sticky-win-root {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  border-radius: var(--r-card, 10px);
  background: var(--pane-surface, var(--surface));
  color: var(--text);
  border: 1px solid var(--line-strong);
  box-sizing: border-box;
  transition: opacity var(--dur-fast) var(--ease);
}

.sticky-win-root.reader-light {
  --surface: #fbfbfc;
  --pane-surface: #fbfbfc;
  --surface-2: #f1f5f9;
  --hover: rgba(15, 23, 42, 0.05);
  --text: #0f172a;
  --text-2: #475569;
  --text-3: #94a3b8;
  --line: rgba(15, 23, 42, 0.09);
  --line-strong: rgba(15, 23, 42, 0.16);
  --accent-weak: rgba(37, 99, 235, 0.1);
}

.sticky-win-root.reader-dark {
  --surface: #141820;
  --pane-surface: #141820;
  --surface-2: #1c222d;
  --hover: rgba(255, 255, 255, 0.06);
  --text: #f1f5f9;
  --text-2: #94a3b8;
  --text-3: #64748b;
  --line: rgba(255, 255, 255, 0.08);
  --line-strong: rgba(255, 255, 255, 0.15);
  --accent-weak: rgba(96, 165, 250, 0.15);
}

.sn-chrome {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: 36px;
  padding: 0 4px 0 12px;
  background: transparent;
  border-bottom: 1px solid var(--line);
  user-select: none;
}

.sn-chrome-drag {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: default;
}

.sn-chrome-mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  pointer-events: none;
}

.sn-chrome-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sn-privacy-pill {
  flex: none;
  padding: 1px 4px;
  border-radius: 999px;
  background: var(--success-weak, rgba(22, 163, 74, 0.14));
  color: var(--success, #16a34a);
  font-size: 11px;
  font-weight: 600;
}

.sn-chrome-tools {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.sn-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  border-radius: var(--r-chip, 6px);
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.sn-tool-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.sn-tool-btn.is-active {
  background: var(--accent-weak);
  color: var(--accent);
}

.sn-pin-btn.is-pinned {
  background: var(--accent-weak);
  color: var(--accent);
}

.sn-pin-btn.is-pinned:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--accent);
}

.sn-privacy-btn.is-privacy-on {
  background: var(--success-weak, rgba(22, 163, 74, 0.16));
  color: var(--success, #16a34a);
}

.sn-privacy-btn.is-global-locked {
  cursor: default;
}

.sn-win-controls {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 4px;
  padding-left: 4px;
  border-left: 1px solid var(--line);
}

.sn-win-btn {
  display: grid;
  place-items: center;
  width: 26px;
  height: 24px;
  border-radius: var(--r-chip, 6px);
  color: var(--text-3);
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.sn-win-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.sn-win-close:hover {
  background: var(--danger, #e11d48);
  color: #ffffff;
}

.sn-error-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin: 0;
  padding: 4px 12px;
  background: color-mix(in srgb, var(--danger) 12%, var(--surface));
  border-bottom: 1px solid color-mix(in srgb, var(--danger) 28%, var(--line));
  color: var(--danger);
  font-size: 11px;
}

.sn-error-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.sn-err-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-chip, 5px);
  border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--line));
  background: var(--surface);
  color: var(--text);
  font-size: 11px;
}

.sn-err-btn:hover {
  background: var(--hover);
}

.sn-err-btn.is-primary {
  background: var(--danger);
  border-color: var(--danger);
  color: #ffffff;
}

.sn-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.tnum {
  font-variant-numeric: tabular-nums;
}
</style>
