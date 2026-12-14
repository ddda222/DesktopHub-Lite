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
import IslandEntry, { type IslandPreviewCharge } from '@/features/island/IslandEntry.vue'
import type { TelemetrySnapshot } from '@/features/island/telemetryReadout'
import type { MailNotice } from '@/features/mail/mail'
import type { OrcaStatusSnapshot, PeripheralBattery } from '@/lib/desktop/desktop'
import type { QuickImageOcrPayload } from '@/features/island/composables/useIslandInteraction'
import type { OrcaActivityRecord } from '@/features/island/orcaActivity'
import { clearBrowserMockApprovals, setBrowserMockApprovals } from '@/features/island/useApprovals'
import SettingsWindow from '@/features/settings/SettingsWindow.vue'
import ImagePreviewWindow from './ImagePreviewWindow.vue'
import { browserImagePreview } from '@/mock/image-preview'
import { startBrowserPackSimulation, stopBrowserPackSimulation } from '@/features/pack/useTaskRunner'
import { closeSettings, isDarkTheme, setTheme, state } from '@/store'
import { allInkDecayTemplates, applyInkDecayTemplate, inkDecayState } from '@/lib/inkDecayConfig'
import { normalizeIslandShape } from '@/lib/islandShapes'
import { previewApps, previewIcons } from '@/mock/preview-icons'
import { makeShelfSamples } from '@/mock/shelf-samples'
import { closeShelfPreview, loadBrowserShelfSamples, openQuickLook, removeShelfFiles, shelf, undoShelfRemove } from '@/features/files/shelf'

type PreviewView = 'island' | 'motion'

const previewMode = new URLSearchParams(location.search).get('preview')
const settingsStandalone = previewMode === 'settings-window'

const activeView = ref<PreviewView>('island')
const demoDrawerOpen = ref(false)
const keepOpen = ref(false)
const fullscreenSim = ref(false)
/** 流晶主题浏览器预览壁纸明暗对比开关（仅预览台生效，不改动主题本身）。 */
const crystalWallpaperTone = ref<'light' | 'dark'>('light')
const useDarkWallpaper = computed(() =>
  state.settings.theme === 'crystal' ? crystalWallpaperTone.value === 'dark' : isDarkTheme()
)

const feedback = ref({ kind: '', sequence: 0 })
const telemetryDemoSample = ref<TelemetrySnapshot | null>(null)
const demoMailNotices = ref<MailNotice[]>([])
const demoOrcaStatus = ref<OrcaStatusSnapshot | null>(null)
const demoPeripherals = ref<PeripheralBattery[] | null>(null)
const demoQuickOcr = ref<QuickImageOcrPayload | null>(null)
const demoOrcaActivities = ref<OrcaActivityRecord[] | null>(null)
const demoLiquidCharge = ref<IslandPreviewCharge | null>(null)
const demoNote = ref('可直接拖入本机 PDF/Excel/Word/图片 到灵动岛，或在下方一键触发 8 项验收场景。')
let shelfBusyDemoTimer: ReturnType<typeof setTimeout> | undefined
let chargeSimRaf = 0
let chargeSimDoneTimer: ReturnType<typeof setTimeout> | undefined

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

function stopLiquidChargeDemo(): void {
  if (chargeSimRaf) {
    window.cancelAnimationFrame(chargeSimRaf)
    chargeSimRaf = 0
  }
  clearTimeout(chargeSimDoneTimer)
  chargeSimDoneTimer = undefined
  demoLiquidCharge.value = null
}

function liquidChargeDemo(): void {
  if (demoLiquidCharge.value) {
    stopLiquidChargeDemo()
    demoNote.value = '已停止灵动岛液态充能演示。'
    return
  }
  clearTask()
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  state.ui.islandExpanded = false
  const durationMs = 4200
  const startedAt = performance.now()
  demoNote.value = '正在演示顶部真实灵动岛 0%→100% 横向液态水波充能（可在设置切换悬浮胶囊 / 贴顶刘海 / 贴顶分层对比）。'

  const step = (now: number) => {
    chargeSimRaf = 0
    const raw = Math.min(1, (now - startedAt) / durationMs)
    const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2
    const pct = Math.round(eased * 100)
    if (raw < 1) {
      const verb = pct < 30 ? '准备构建中' : pct < 85 ? '打包构建中' : '签名校验中'
      demoLiquidCharge.value = {
        progress: pct,
        label: `${verb} · ${pct}%`,
        tone: 'ice',
        complete: false,
      }
      chargeSimRaf = window.requestAnimationFrame(step)
    } else {
      demoLiquidCharge.value = {
        progress: 100,
        label: '构建完成 · 100%',
        tone: 'charge',
        complete: true,
      }
      chargeSimDoneTimer = setTimeout(() => {
        demoLiquidCharge.value = null
        demoNote.value = '液态充能演示完成，已自动退场停帧（0% 功耗）。'
      }, 2600)
    }
  }
  chargeSimRaf = window.requestAnimationFrame(step)
}

function clearTask(): void {
  clearTimeout(shelfBusyDemoTimer)
  stopLiquidChargeDemo()
  stopBrowserPackSimulation(true)
  state.ui.translationPending = 0
  state.translation.status = 'idle'
  state.ui.paused = false
  state.settings.recordClipboard = true
  shelf.busy = false
  shelf.activity = ''
  stopTelemetryDemoLoop()
  telemetryDemoSample.value = null
  demoMailNotices.value = []
  demoOrcaStatus.value = null
  demoPeripherals.value = null
  demoQuickOcr.value = null
  clearBrowserMockApprovals()
  feedback.value = { kind: '', sequence: feedback.value.sequence + 1 }
}

const DEMO_TELEMETRY_SAMPLE: TelemetrySnapshot = {
  netState: 'ready',
  downBps: 8_420,
  upBps: 368_000,
  cpuPercent: 42,
  gpuPercent: 2,
  gpuTempC: 54,
  gpuVramUsedMb: 2458,
  gpuVramTotalMb: 8192,
  gpuVramPercent: 30,
  memoryPercent: 48
}

const DEMO_PERIPHERALS: PeripheralBattery[] = [
  { id: 'kb-1', name: '无线机械键盘', kind: 'keyboard', percent: 85, charging: false, stale: false, transport: 'vgn-24g', updatedAtMs: Date.now() },
  { id: 'ms-1', name: '无线鼠标', kind: 'mouse', percent: 53, charging: false, stale: false, transport: 'logitech-hidpp', updatedAtMs: Date.now() }
]

/** 演示微读数低频起伏：让波形折线等样式能看到真实采样序列，而非一条平线。 */
let telemetryDemoTimer: ReturnType<typeof setInterval> | undefined
let telemetryDemoTick = 0
function stopTelemetryDemoLoop(): void {
  if (telemetryDemoTimer !== undefined) {
    clearInterval(telemetryDemoTimer)
    telemetryDemoTimer = undefined
  }
}
function startTelemetryDemoLoop(): void {
  stopTelemetryDemoLoop()
  telemetryDemoTick = 0
  telemetryDemoTimer = setInterval(() => {
    const base = telemetryDemoSample.value
    if (!base) {
      stopTelemetryDemoLoop()
      return
    }
    telemetryDemoTick += 1
    const t = telemetryDemoTick
    telemetryDemoSample.value = {
      ...base,
      cpuPercent: Math.round(42 + 17 * Math.sin(t / 1.6)),
      gpuPercent: Math.round(30 + 15 * Math.sin(t / 2.1 + 1.1)),
      memoryPercent: Math.round(66 + 7 * Math.sin(t / 3 + 2.1)),
      downBps: Math.round(9_200_000 + 5_600_000 * (0.5 + 0.5 * Math.sin(t / 1.2)))
    }
  }, 600)
}

function orcaWorkingDemo(): void {
  const active = demoOrcaStatus.value?.phase === 'working'
  clearTask()
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  state.ui.islandExpanded = false
  if (!active) {
    telemetryDemoSample.value = { ...DEMO_TELEMETRY_SAMPLE }
    demoPeripherals.value = [...DEMO_PERIPHERALS]
    demoOrcaStatus.value = {
      enabled: true,
      running: true,
      workingCount: 2,
      subagentWorkingCount: 1,
      blockedCount: 0,
      waitingCount: 0,
      phase: 'working',
      label: 'Orca 思考中·2',
      tooltip: 'Orca 思考中·2 · DesktopHub-Lite / fix-task-copy-and-file-drop（点击切回 Orca）'
    }
    demoNote.value = '已开启 Orca 工作中呼吸图标指示器（悬停图标可看完整详情，对比旧版大段文字徽标）。'
  } else {
    demoNote.value = '已关闭 Orca 工作中演示。'
  }
}

function orcaQuestionDemo(): void {
  clearTask()
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  state.ui.islandExpanded = false
  setBrowserMockApprovals([
    {
      id: 'demo-orca-q-1',
      source: 'Orca',
      tool: '提问',
      title: '请选择文件预览发布策略',
      details: '检测到 2 套可选方案，请确认本次交付方式。',
      context: 'DesktopHub-Lite · 主会话',
      kind: 'questions',
      projectName: 'DesktopHub-Lite',
      roleLabel: '主会话',
      replyMode: 'direct',
      questions: [
        {
          id: 'q-release',
          header: '发布策略',
          question: 'Quick Look 验收通过后，希望以哪种方式交付桌面安装包？',
          detail: '单选点击选项即可直接提交回复，也可在下方输入框自定义补充意见。',
          multiSelect: false,
          fixed: false,
          options: [
            { label: '干净便携包直替 D:\\apply\\DesktopHub-Lite', description: '沿用标准离线构建流程，不改动个人配置数据', recommended: true },
            { label: '仅保留 ZIP 归档稍后手动替换', description: '输出便携包路径供人工检查后再覆盖' }
          ]
        }
      ]
    },
    {
      id: 'demo-orca-q-2',
      source: 'Orca',
      tool: '提问',
      title: '多选核验项与补充说明',
      details: '用于验收多选与自由文本输入提交闭环。',
      context: 'DesktopHub-Lite · 子代理',
      kind: 'questions',
      projectName: 'DesktopHub-Lite',
      roleLabel: '子代理',
      replyMode: 'direct',
      questions: [
        {
          id: 'q-multi',
          header: '验收范围',
          question: '需要重点复测哪些主题风格？',
          detail: '可多选多个选项后点击「确认提交」。',
          multiSelect: true,
          fixed: false,
          options: [
            { label: '浅色 / 深色（默认）', description: '日常办公标准主题', recommended: true },
            { label: '星舰仪表 / 琥珀重工', description: '硬朗工业风主题' },
            { label: '像素掌机 / 蓝晒图纸 / 霓虹夜行', description: '高辨识度特色主题' }
          ]
        },
        {
          id: 'q-free',
          header: '自由备注',
          question: '还有哪些希望顺手微调的交互细节？',
          detail: '纯自由文本输入题，回车或点击提交即可。',
          multiSelect: false,
          fixed: false,
          options: []
        }
      ]
    }
  ])
  demoNote.value = '已注入 2 条 Orca 待确认提问：请点击顶部胶囊「DesktopHub-Lite · 等待回答 · 2」展开直答卡交互提交。'
}

function orcaActivityDemo(): void {
  clearTask()
  closeShelfPreview()
  closeSettings()
  demoOrcaActivities.value = [
    {
      id: 'demo-act-1',
      sessionId: 'sess-demo-1',
      projectName: 'DesktopHub-Lite',
      workspaceName: 'fix-task-copy-and-file-drop',
      worktreeSelector: 'identity:wt2:local:demo',
      statusLabel: '已完成',
      oneLineSummary: '移除任务动态「复制全文」按钮并完成 Quick Look 多格式预览',
      fullDetails: '已完成任务 1–8 全量修复与单测核验，底部操作栏已移除「复制全文」按钮，仅保留「切至该项目」。',
      phase: 'done',
      timestampMs: Date.now() - 45_000,
      unread: true
    }
  ]
  keepOpen.value = true
  state.ui.islandExpanded = true
  demoNote.value = '已注入 Orca 任务动态：请点击展开栏右上角机器人角标查看动态卡片，确认仅保留「切至该项目」无「复制全文」。'
}

function quickOcrDemo(): void {
  const active = demoQuickOcr.value !== null
  clearTask()
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  state.ui.islandExpanded = false
  if (!active) {
    telemetryDemoSample.value = { ...DEMO_TELEMETRY_SAMPLE }
    demoPeripherals.value = [...DEMO_PERIPHERALS]
    void nextTick(() => {
      demoQuickOcr.value = { clipId: 'demo-shot-1', width: 1280, height: 720 }
    })
    demoNote.value = '已模拟「已截屏」瞬态胶囊：可对比微读数/已截屏/展开三态宽度阶梯与统一 12px 排版，支持切 8 套主题检查。'
  } else {
    demoNote.value = '已关闭「已截屏」瞬态演示。'
  }
}

async function shelfInlineActivityDemo(): Promise<void> {
  await filesDemo(undefined, false)
  shelf.busy = true
  shelf.activity = '选择文件中'
  clearTimeout(shelfBusyDemoTimer)
  shelfBusyDemoTimer = setTimeout(() => {
    shelf.busy = false
    shelf.activity = ''
  }, 3600)
  demoNote.value = '正在模拟「选择文件中」忙碌态（3.6 秒）：请核验展开面板顶部抓手区无任何状态文案，状态优雅内联在文件工具栏。'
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
      startTelemetryDemoLoop()
      demoNote.value = '正在显示合成微读数样本；再次点击或点结束任务可关闭。'
    } else {
      stopTelemetryDemoLoop()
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
    if (item) await openQuickLook(item)
  }
  demoNote.value = '已载入多格式示例（PDF/Excel/Word/MD/JSON/图片/.doc），也可直接拖入本机文件或点「添加文件」测试。'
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

function livingMotionApi(): {
  setLivingPreview: (patch: Record<string, unknown>) => void
  triggerVolumeReceipt: (volume: number, muted?: boolean, dir?: number) => void
  triggerCopyReceipt: (text: string) => void
  triggerRouteReceipt: (domain: string, target: string, closedCount?: number) => void
  triggerOrcaDoneReceipt: (subtitle?: string) => void
  resetLivingPreview: () => void
} | null {
  const hub = (window as unknown as { __hub?: { livingMotion?: unknown } }).__hub
  return (hub?.livingMotion as ReturnType<typeof livingMotionApi>) ?? null
}

function livingDemo(scene: 'split' | 'quick-card' | 'volume' | 'copy' | 'route' | 'done' | 'reset'): void {
  const api = livingMotionApi()
  if (!api) return
  closeShelfPreview()
  closeSettings()
  keepOpen.value = false
  fullscreenSim.value = false
  state.ui.islandExpanded = false
  if (scene === 'reset') {
    api.resetLivingPreview()
    demoNote.value = '已恢复安静日常态（零余光、零侧翼）。'
    return
  }
  if (scene === 'split') {
    state.ui.islandAppearance.telemetryMode = 'always'
    api.setLivingPreview({
      audioPlaying: true,
      audioMuted: false,
      orcaQuickCardOpen: false,
      telemetry: {
        netState: 'ready',
        downBps: 128000,
        upBps: 42000,
        cpuPercent: 28,
        gpuPercent: 12,
        memoryPercent: 52
      },
      orcaStatus: {
        enabled: true,
        running: true,
        workingCount: 2,
        blockedCount: 0,
        waitingCount: 0,
        phase: 'working',
        label: 'Orca 思考中·2',
        tooltip: 'DesktopHub-Lite · 后台构建与视觉复验'
      },
      activeSiteExit: {
        domain: 'x.com',
        label: 'X',
        currentTarget: '鹿',
        configuredTarget: '鹿',
        connectionCount: 4,
        browser: 'msedge.exe',
        availableTargets: ['鹿', '三毛', 'DIRECT']
      }
    })
    demoNote.value = '已触发主胶囊内紧凑声波 + 眨眼小机器人图标（不遮挡 CPU/内存遥测）+ 站点出口标签。'
  } else if (scene === 'quick-card') {
    api.setLivingPreview({
      audioPlaying: false,
      orcaStatus: {
        enabled: true,
        running: true,
        workingCount: 2,
        blockedCount: 0,
        waitingCount: 0,
        phase: 'working',
        label: 'DesktopHub-Lite · 后台干活中',
        tooltip: '正在执行多主题逐图复验与核心编译'
      },
      orcaQuickCardOpen: true
    })
    demoNote.value = '已展开 Orca 任务速览微卡（可向上轻拽收起）。'
  } else if (scene === 'volume') {
    api.triggerVolumeReceipt(68, false, 1)
    demoNote.value = '已触发横向音量条 + 机械滚轮翻字（可左右拖过 0%/100% 感受橡皮筋）。'
  } else if (scene === 'copy') {
    api.triggerCopyReceipt('流体物理与共享元素转场已就绪，点击查看详情')
    demoNote.value = '已触发 Ctrl+C 复制→绿勾缩微互换回执。'
  } else if (scene === 'route') {
    api.triggerRouteReceipt('x.com', '鹿', 4)
    demoNote.value = '已触发分流出口路径绘制回执。'
  } else if (scene === 'done') {
    api.triggerOrcaDoneReceipt('2 项后台任务已收工')
    demoNote.value = '已触发 Orca 任务完成绿勾回执。'
  }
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
  clearTimeout(shelfBusyDemoTimer)
  stopTelemetryDemoLoop()
  stopLiquidChargeDemo()
  window.removeEventListener('keydown', keydown)
  stopBrowserPackSimulation(true)
  browserImagePreview.value = null
})
</script>

<template>
  <HubMotionConfig>
    <div class="preview" :class="{ dark: useDarkWallpaper, 'is-motion-view': activeView === 'motion' }">
      <!-- 实机效果视图：与打包 EXE 保持一致的纯净桌面 + 顶部同源灵动岛 -->
      <main v-show="activeView === 'island'" class="preview-stage" :class="stageClass" aria-label="DesktopHub 实机效果">
        <IslandEntry
          :preview-feedback="feedback"
          :preview-keep-open="keepOpen"
          :preview-telemetry="telemetryDemoSample"
          :preview-mail="demoMailNotices"
          :preview-orca-status="demoOrcaStatus"
          :preview-peripherals="demoPeripherals"
          :preview-quick-ocr="demoQuickOcr"
          :preview-orca-activities="demoOrcaActivities"
          :preview-charge="demoLiquidCharge"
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
            <legend>Orca 与三态验收</legend>
            <div class="demo-buttons">
              <button type="button" :aria-pressed="demoOrcaStatus?.phase === 'working'" @click="orcaWorkingDemo">Orca 工作中图标</button>
              <button type="button" @click="orcaQuestionDemo">Orca 待确认提问</button>
              <button type="button" @click="orcaActivityDemo">Orca 任务动态</button>
              <button type="button" :aria-pressed="demoQuickOcr !== null" @click="quickOcrDemo">已截屏（识字）</button>
              <button type="button" @click="shelfInlineActivityDemo">选择文件中内联态</button>
            </div>
          </fieldset>

          <fieldset>
            <legend>任务胶囊</legend>
            <div class="demo-buttons">
              <button type="button" :aria-pressed="demoMailNotices.length > 0" @click="mailCodeDemo">验证码直拷</button>
              <button type="button" :aria-pressed="telemetryDemoSample !== null" @click="capsuleDemo('telemetry')">模拟微读数</button>
              <button type="button" :aria-pressed="state.ui.translationPending > 0" @click="capsuleDemo('working')">翻译中</button>
              <button type="button" @click="capsuleDemo('translated')">翻译完成</button>
              <button type="button" @click="capsuleDemo('translation-error')">翻译失败</button>
              <button type="button" :aria-pressed="demoLiquidCharge !== null" @click="liquidChargeDemo">液态充能 0→100%</button>
              <button type="button" @click="packDemo('pack')">模拟打包</button>
              <button type="button" @click="packDemo('error')">打包出错</button>
              <button type="button" @click="capsuleDemo('copied')">已复制</button>
              <button type="button" :aria-pressed="state.ui.paused" @click="capsuleDemo('paused')">{{ state.ui.paused ? '恢复记录' : '暂停记录' }}</button>
              <button type="button" @click="capsuleDemo('')">结束任务</button>
            </div>
          </fieldset>

          <fieldset>
            <legend>日常生命感与流体物理</legend>
            <div class="demo-buttons">
              <button type="button" @click="livingDemo('split')">胶囊内声波+Orca</button>
              <button type="button" @click="livingDemo('quick-card')">Orca 速览微卡</button>
              <button type="button" @click="livingDemo('volume')">横向音量回执</button>
              <button type="button" @click="livingDemo('copy')">复制绿勾回执</button>
              <button type="button" @click="livingDemo('route')">切出口路径</button>
              <button type="button" @click="livingDemo('done')">任务完成回执</button>
              <button type="button" @click="livingDemo('reset')">恢复安静态</button>
            </div>
          </fieldset>

          <fieldset>
            <legend>文件中转与 Quick Look</legend>
            <div class="demo-buttons">
              <button type="button" @click="filesDemo(undefined, true)">载入多格式示例</button>
              <button type="button" @click="filesDemo('pdf')">PDF 预览</button>
              <button type="button" @click="filesDemo('excel')">Excel 多表</button>
              <button type="button" @click="filesDemo('docx')">Word 排版</button>
              <button type="button" @click="filesDemo('text')">Markdown</button>
              <button type="button" @click="filesDemo('image')">图片预览</button>
              <button type="button" @click="filesDemo('legacy')">旧版 .doc</button>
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
          <template v-if="state.settings.theme === 'crystal'">
            <span class="dock-sep" aria-hidden="true" />
            <div class="view-switch wallpaper-switch" role="group" aria-label="流晶预览壁纸明暗">
              <button
                type="button"
                :aria-pressed="crystalWallpaperTone === 'light'"
                :class="{ 'is-active': crystalWallpaperTone === 'light' }"
                @click="crystalWallpaperTone = 'light'"
              >
                浅色壁纸
              </button>
              <button
                type="button"
                :aria-pressed="crystalWallpaperTone === 'dark'"
                :class="{ 'is-active': crystalWallpaperTone === 'dark' }"
                @click="crystalWallpaperTone = 'dark'"
              >
                深色壁纸
              </button>
            </div>
          </template>
          <template v-else-if="state.settings.theme === 'ink'">
            <span class="dock-sep" aria-hidden="true" />
            <div class="view-switch ink-preset-switch" role="group" aria-label="墨融预设预览切换">
              <button
                v-for="tpl in allInkDecayTemplates"
                :key="tpl.id"
                type="button"
                :aria-pressed="inkDecayState.activeTemplateId === tpl.id"
                :class="{ 'is-active': inkDecayState.activeTemplateId === tpl.id }"
                @click="applyInkDecayTemplate(tpl.id)"
              >
                {{ tpl.name }}
              </button>
            </div>
          </template>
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
