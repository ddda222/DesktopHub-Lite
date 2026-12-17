import { computed, nextTick, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { IconName } from '@/components/icon-data'
import type { MailNotice } from '@/features/mail/mail'
import type { TaskState } from '@/features/pack/useTaskRunner'
import { normalizeIslandShape, type IslandShape } from '@/lib/islandShapes'
import type { IslandNavLayout } from '@/lib/islandNavLayouts'
import { MOTION_TIMINGS, normalizeMotionMode, type MotionMode } from '@/lib/motions'
import { getMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { activeThemeMode, applyThemeMotionPreset, readActiveThemeMotionOverride } from '@/lib/themeMotion'
import { state } from '@/store'
import { ceilEvenPx, computeTopShellWidth, roundEvenPx } from '../capsuleVisibility'
import { computeTransientCapsuleFloor, estimateCapsuleBadgeWidth } from '../capsuleLayoutRules'
import { computeModeNavBudget } from '../modeNavBudget'
import { systemBayLockedWidth, systemBayWidthFor } from '../systemBayMetrics'
import { computeAsymmetricCenterCompensation, selectShellTransition } from '../motionEnvelope'
import { estimatePulseCapsuleWidth, type NotificationPulseItem } from '../notificationPulse'
import {
  buildNotchPath,
  computeNotchEarMetrics,
  normalizeNotchAnchor,
  resolveAutoEarTension,
  type NotchAnchor
} from '../notchPath'
import type { IslandVariant } from '../motion/LiquidSkin.vue'
import type { formatQuestionCapsulePrompt, OrcaActivityRecord } from '../orcaActivity'
import type { TelemetryPrefs, TelemetryReadout, TelemetryStyle } from '../telemetryReadout'
import type { CapsuleBadgeItem, CapsuleStatusView } from './useCapsuleTelemetry'
import type { LivingReceipt, ResolvedLivingState } from '../livingMotion'

/** split 模式下底部悬浮卡片与顶部母舰之间的视觉透明缝隙（8px 偶数像素，避免高 DPI 亚像素重采样发虚）。 */
export const SPLIT_GAP = 8

/** 展开稳态需清除的合成层与滤镜内联属性，防止高 DPI WebView2 锁死离屏光栅化层导致文字与图片发虚。 */
export const CLEAR_RESTING_LAYER_PROPS = 'transform,translate,xPercent,yPercent,x,y,scale,scaleX,scaleY,filter,willChange'

// 剪贴板固定正文高度：原 420px 基础上为统一顶栏后的内容区呼吸留白（标题行 + 内边距）预留 42px，避免底部翻页条被岛外框裁切。
export const CLIPBOARD_BODY_HEIGHT = 462

// 覆盖剪贴板面板 + 导航栏 + 微信提醒条与底部余量，日常开合与切页零 SetWindowPos 扩容。
export const DESKTOP_MIN_STAGE_HEIGHT = 620

/** 展开面板外框最大高度上限（px），与 DESKTOP_MIN_STAGE_HEIGHT 协同并确保超出时开启内部纵向滚动。 */
export const MAX_EXPANDED_PANEL_HEIGHT = 604

/** 打包副条（.capsule-pack-strip）真实固定 CSS 占用高度（28px + 4px 下边距），低缩放下严禁低于此值。 */
export const PACK_STRIP_MIN_HEIGHT = 32

/** 收起态水平紧凑右键菜单的最小容纳宽高（含悬浮胶囊半圆弧安全内边距与全主题边框余量，确保零裁边零裁角）。 */
export const COMPACT_CONTEXT_MENU_MIN_WIDTH = 264
export const COMPACT_CONTEXT_MENU_MIN_HEIGHT = 40

/** 展开态启动台应用右键菜单激活期间的最小正文高度预算（确保 1~2 行矮应用卡片下 3 行双列分类仍完整展开、零滚动腰斩）。 */
export const APP_CONTEXT_MENU_MIN_BODY_HEIGHT = 208

/** 顶栏功能分区元数据（统一 8 项主导航，与 Alt+1~8 快捷键顺序一致）。 */
export const ISLAND_SECTIONS: ReadonlyArray<{
  readonly value: 'applications' | 'clipboard' | 'translation' | 'files' | 'audio' | 'pack' | 'routing' | 'sticky'
  readonly label: string
  readonly shortLabel: string
  readonly icon: IconName
}> = [
  { value: 'applications', label: '应用', shortLabel: '应用', icon: 'grid' },
  { value: 'clipboard', label: '剪贴板', shortLabel: '剪贴', icon: 'clipboard' },
  { value: 'translation', label: '翻译', shortLabel: '翻译', icon: 'translate' },
  { value: 'files', label: '文件中转', shortLabel: '中转', icon: 'folder' },
  { value: 'audio', label: '音频', shortLabel: '音频', icon: 'volume' },
  { value: 'pack', label: '控制台', shortLabel: '控制', icon: 'terminal' },
  { value: 'routing', label: '分流', shortLabel: '分流', icon: 'route' },
  { value: 'sticky', label: '便签', shortLabel: '便签', icon: 'sticky-note' }
] as const

/** 细线态外壳宽度：standard 为 80px，其余器物主题为 min(134, 118×缩放)。 */
export const tuckedBaseWidths: Record<IslandVariant, number> = {
  standard: 80, telemetry: 118, mecha: 118, pixel: 118, blueprint: 118, neon: 118,
}

/** 居中收起态左翼视觉宽度（px），用于两翼不对称视觉居中补偿。 */
export const leftWingWidths: Record<IslandVariant, number> = {
  standard: 0, telemetry: 12, mecha: 36, pixel: 36, blueprint: 42, neon: 42,
}

// 内容高度已经来自实际布局；再次乘缩放比例会让小尺寸裁切、大尺寸多出留白。
export const lineHeights: Record<IslandVariant, number> = {
  standard: 5, telemetry: 7, mecha: 8, pixel: 9, blueprint: 8, neon: 6,
}

export const compactHeights: Record<IslandVariant, number> = {
  standard: 34, telemetry: 32, mecha: 34, pixel: 36, blueprint: 34, neon: 34,
}

/** split 模式下展开态母舰顶栏紧凑高度（44/48px；叠加 8px 缝隙后卡片顶边恒为 52/56px 即 4 的倍数，在 100%–200% Windows DPI 下全整数物理像素对齐）。 */
export const splitTopExpandedHeights: Record<IslandVariant, number> = {
  standard: 44, telemetry: 44, mecha: 48, pixel: 48, blueprint: 48, neon: 48,
}

/** 悬浮形态下各变体传给 GlassLight / CapsuleOrbitTrack 的圆角入参（px）。 */
export const glassLightRadius: Record<IslandVariant, number | undefined> = {
  standard: undefined, telemetry: undefined, mecha: 4, pixel: 4, blueprint: 2, neon: undefined,
}

export const floatingShellRadius: Record<IslandVariant, number> = {
  standard: 14, telemetry: 12, mecha: 4, pixel: 4, blueprint: 2, neon: 20,
}

export interface UseIslandLayoutOptions {
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 当前外壳主题变体。 */
  variant: Ref<IslandVariant>
  /** 是否处于星舰仪表主题。 */
  telemetry: ComputedRef<boolean>
  /** 灵动岛外观配置。 */
  appearance: ComputedRef<typeof state.ui.islandAppearance>
  /** 当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 当前是否处于细线收起态。 */
  tucked: ComputedRef<boolean>
  /** 当前是否处于减弱动效模式。 */
  motionReduced: ComputedRef<boolean>
  /** 几何过渡是否进行中。 */
  geometryMoving: Ref<boolean>
  /** 是否正在执行从展开态收起过渡。 */
  closingFromExpanded: Ref<boolean>
  /** 当前屏幕可用宽度。 */
  availableWidth: Ref<number>
  /** 当前功能页。 */
  page: ComputedRef<typeof state.ui.islandPage>
  /** 切页滑动方向。 */
  paneDir: Ref<1 | -1>
  /** 测量的正文高度。 */
  contentHeight: Ref<number>
  /** 测量的顶栏高度。 */
  chromeHeight: Ref<number>
  /** 测量的微信提醒条高度。 */
  attentionHeight: Ref<number>
  /** 顶栏模式导航容器元素。 */
  modeNav: Ref<HTMLElement | null>
  /** 阻塞直答/审批项。 */
  blockingApproval: ComputedRef<unknown>
  /** 待回答提问数量。 */
  pendingPromptCount: ComputedRef<number>
  /** 收起态待回答轻提示摘要。 */
  questionCapsulePrompt: ComputedRef<ReturnType<typeof formatQuestionCapsulePrompt>>
  /** 正在查看邮件视图。 */
  viewingMail: ComputedRef<boolean>
  /** 正在查看 Orca 动态视图。 */
  viewingOrcaActivity: ComputedRef<boolean>
  /** 正在查看 OCR 识字结果视图。 */
  ocrPanelOpen: ComputedRef<boolean>
  /** 邮件通知列表。 */
  mailNotices: ComputedRef<MailNotice[]>
  /** Orca 动态历史列表。 */
  orcaActivities: Ref<OrcaActivityRecord[]>
  /** 打包任务状态。 */
  runTask: Ref<TaskState>
  /** 打包高亮提示色调。 */
  packHighlightTone: Ref<'success' | 'error' | null>
  /** 是否显示收起态打包进度副条。 */
  showPackStrip: ComputedRef<boolean>
  /** 收起态是否正在展示横向液态充能进度（为单层充能胶囊提供充裕舒展宽度）。 */
  chargeActive?: ComputedRef<boolean>
  /** 是否显示 Orca 双账号同心环。 */
  showOrcaAccountRing: ComputedRef<boolean>
  /** Orca 双账号切号微卡是否打开。 */
  orcaAccountCardOpen: Ref<boolean>
  /** 四维日常生命感：Orca 任务速览微卡是否打开（单一响应式 Ref，杜绝初始化竞态漏依赖）。 */
  orcaQuickCardOpen?: Ref<boolean>
  /** 四维日常生命感：当前收起态原地微回执（单一响应式 Ref）。 */
  livingReceipt?: Ref<LivingReceipt | null>
  /** 四维日常生命感：已归并的收起态生命感状态（单一响应式 ComputedRef）。 */
  livingState?: ComputedRef<ResolvedLivingState>
  /** 是否显示收起态一键 OCR 浮钮。 */
  showQuickOcr: ComputedRef<boolean>
  /** 是否显示收起态一键验证码浮钮。 */
  showQuickCode: ComputedRef<boolean>
  /** 当前活跃的 6.18s 通知脉冲。 */
  activePulseBanner: ComputedRef<NotificationPulseItem | null>
  /** 胶囊状态对象。 */
  capsuleStatus: ComputedRef<CapsuleStatusView>
  /** 收起态副舱徽标列表。 */
  capsuleBadges: ComputedRef<CapsuleBadgeItem[]>
  /** 胶囊反馈文案。 */
  feedbackText: Ref<string>
  /** 遥测偏好。 */
  telemetryPrefs: ComputedRef<TelemetryPrefs>
  /** 遥测读数。 */
  telemetryReadout: ComputedRef<TelemetryReadout | null>
  /** 遥测视觉样式。 */
  telemetryStyle: ComputedRef<TelemetryStyle>
  /** 巡航光粒是否激活。 */
  orbitActive: ComputedRef<boolean>
  /** 灵动岛右键菜单是否打开（用于收起态水平菜单宽度兜底，避免 HRGN 裁切）。 */
  isContextMenuOpen?: () => boolean
  /** 展开态应用右键菜单是否打开（用于矮应用面板按分类菜单最小高度保底扩容，防止末行分类被滚动边缘腰斩）。 */
  isAppContextMenuOpen?: () => boolean
  /** 获取方案 A 避让滑行舞台最小宽度（通过 getter 解耦 useCursorDodge 初始化顺序）。 */
  getDodgeStageMinWidth: () => number
  /** 获取方案 A 当前有效避让偏移量。 */
  getEffectiveDodgeOffsetPx: () => number
  /** 获取方案 A 避让视觉过渡活跃状态。 */
  isDodgeVisualActive: () => boolean
}

/**
 * 灵动岛布局、动效曲线预设、三形态几何（floating / notch / split）、
 * 顶栏宽度预算（modeNavBudget）与切页指示器同步。
 */
export function useIslandLayout(options: UseIslandLayoutOptions) {
  const {
    isDesktop,
    variant,
    telemetry,
    appearance,
    expanded,
    tucked,
    motionReduced,
    geometryMoving,
    closingFromExpanded,
    availableWidth,
    page,
    paneDir,
    contentHeight,
    chromeHeight,
    attentionHeight,
    modeNav,
    blockingApproval,
    pendingPromptCount,
    questionCapsulePrompt,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    mailNotices,
    orcaActivities,
    runTask,
    packHighlightTone,
    showPackStrip,
    chargeActive,
    showOrcaAccountRing,
    orcaAccountCardOpen,
    orcaQuickCardOpen,
    livingReceipt,
    livingState,
    showQuickOcr,
    showQuickCode,
    activePulseBanner,
    capsuleStatus,
    capsuleBadges,
    feedbackText,
    telemetryPrefs,
    telemetryReadout,
    telemetryStyle,
    orbitActive,
    isContextMenuOpen,
    isAppContextMenuOpen,
    getDodgeStageMinWidth,
    getEffectiveDodgeOffsetPx,
    isDodgeVisualActive
  } = options

  const roundEven = roundEvenPx
  const ceilEven = ceilEvenPx
  const sections = ISLAND_SECTIONS

  const islandShape = computed<IslandShape>(() => normalizeIslandShape(state.ui.islandShape))
  // 统一单行图标坞（8 分类 + ⋯）：旧 dual/rail/segment 仅保留历史配置字段兼容，不再参与渲染
  const islandNavLayout = computed<IslandNavLayout>(() => 'dock')
  const isFloating = computed(() => islandShape.value === 'floating')
  const isNotch = computed(() => islandShape.value === 'notch')
  const isSplit = computed(() => islandShape.value === 'split')
  const isDockedTop = computed(() => islandShape.value !== 'floating')
  const notchAnchor = computed<NotchAnchor>(() => normalizeNotchAnchor(state.ui.islandAnchor))

  const pageSwitching = ref(false)

  const motionMode = computed<MotionMode>(() => normalizeMotionMode(appearance.value.motion))
  const expandMs = computed(() => MOTION_TIMINGS[motionMode.value].expandMs)
  const collapseMs = computed(() => MOTION_TIMINGS[motionMode.value].collapseMs)

  // 先按 motionMode 查，再按当前主题覆盖（第十二轮）。读 activeThemeMode 让主题切换也触发重算：
  // data-theme 只是 DOM 属性，不经过任何 Vue 响应式源。
  const motionPreset = computed(() => {
    void activeThemeMode.value
    return applyThemeMotionPreset(getMotionPreset(motionMode.value), readActiveThemeMotionOverride())
  })

  const shellTransition = computed(() => selectShellTransition({
    isDesktop,
    tucked: tucked.value,
    reducedMotion: motionReduced.value,
    expanded: expanded.value,
    pageSwitching: pageSwitching.value,
    closingFromExpanded: closingFromExpanded.value,
    instant: INSTANT_TRANSITION,
    expand: motionPreset.value.shellExpand,
    collapse: motionPreset.value.shellCollapse,
    resize: motionPreset.value.shellResize
  }))
  const pillTransition = computed(() => (motionReduced.value ? INSTANT_TRANSITION : motionPreset.value.pill))
  const paneTransition = computed(() => (motionReduced.value ? INSTANT_TRANSITION : motionPreset.value.paneTransition))
  const contentRevealTransition = computed(() => {
    if (motionReduced.value) return INSTANT_TRANSITION
    if (expanded.value) return motionPreset.value.contentRevealTransition
    if (motionMode.value === 'flicker') return { duration: 0.03, delay: 0, ease: 'none' }
    // 收起时正文与工具栏快速干净退场（强缓出前段迅速降透明），避免收缩外壳底边残留淡淡灰字与叠层。
    return {
      duration: Math.min(0.11, Math.max(0.07, (collapseMs.value / 1000) * 0.36)),
      delay: 0,
      ease: 'power2.out'
    }
  })
  const contentHiddenPose = computed(() => {
    const preset = motionPreset.value
    const pose: {
      opacity: number
      y: number
      scaleX: number
      scaleY: number
      filter?: string
    } = {
      opacity: 0,
      y: preset.contentOffsetY,
      scaleX: preset.contentScaleX,
      scaleY: preset.contentScaleY
    }
    if (preset.contentBlurPx > 0) pose.filter = `blur(${preset.contentBlurPx}px)`
    return pose
  })
  const paneInitial = computed(() => {
    if (motionReduced.value) return false
    const preset = motionPreset.value
    const pose: {
      opacity: number
      x: number
      y: number
      scaleX: number
      scaleY: number
      filter?: string
    } = {
      opacity: motionMode.value === 'flicker' ? 0.18 : 0,
      x: paneDir.value * preset.paneOffsetX,
      y: preset.paneOffsetY,
      scaleX: preset.paneScaleX,
      scaleY: preset.paneScaleY
    }
    if (preset.paneBlurPx > 0) pose.filter = `blur(${preset.paneBlurPx}px)`
    return pose
  })
  const capsuleTextTransition = computed(() => {
    if (motionReduced.value) return INSTANT_TRANSITION
    if (motionMode.value === 'flicker') return { duration: 0.035, delay: 0, ease: 'none' }
    // 收起时等顶部工具栏基本淡出后再浮现胶囊读数，避免两者同帧上下重叠。
    return expanded.value
      ? { duration: 0.08, ease: 'power3.out' }
      : {
          duration: 0.13,
          delay: Math.min(0.12, Math.max(0.08, (collapseMs.value / 1000) * 0.42)),
          ease: 'power3.out'
        }
  })
  const actionHoverPose = computed(() => (motionReduced.value ? undefined : motionPreset.value.tileHover))
  const actionTapPose = computed(() => (motionReduced.value ? undefined : motionPreset.value.buttonTap))
  const tileTapPose = computed(() => (motionReduced.value ? undefined : motionPreset.value.tileTap))

  const scale = computed(() => appearance.value.scale / 100)
  // Obsidian Desk：深/浅两套基础主题走 720px 宽壳工作台（展开内壳 720、收起胶囊 664 锁宽）。
  // 其余主题保持原 504/488 几何，互不影响。
  const isDeskTheme = computed(() => {
    const t = activeThemeMode.value || state.settings.theme
    return t === 'dark' || t === 'light'
  })
  // 所有页面共用外壳宽度；统一对齐偶数整数像素（528px 留足 6 枚顶栏工具按钮与 6 枚导航按钮），杜绝高 DPI 与居中布局产生 0.5px 亚像素发虚。
  const expandedWidth = computed(() => {
    const maxAvail = Math.max(280, Math.floor((availableWidth.value - 24) / 2) * 2)
    const base = isDeskTheme.value ? 744 : 528
    return Math.max(280, Math.min(roundEven(base * scale.value), maxAvail))
  })
  const tuckedWidth = computed(() => {
    const base = tuckedBaseWidths[variant.value]
    return base === 80 ? 80 * scale.value : Math.min(134, base * scale.value)
  })

  /** 顶栏右侧可见状态信号数（用于多信号或窄缩放下自动切入紧凑胶囊模式，确保永不挤压导航或裁切控制按钮）。 */
  const toolbarSignalCount = computed(() => {
    let count = 0
    if ((runTask.value.stage === 'running' || packHighlightTone.value !== null) && (viewingMail.value || ocrPanelOpen.value || page.value !== 'pack')) count += 1
    if (pendingPromptCount.value > 0) count += 1
    if (orcaActivities.value.length > 0) count += 1
    if (mailNotices.value.length > 0) count += 1
    return count
  })
  /** 顶栏右侧状态信号组是否存在任一可见胶囊（用于按需渲染分组与竖线）。 */
  const hasToolbarSignals = computed(() => toolbarSignalCount.value > 0)
  /** 打包信号当前是否携带较长文案（运行中「任务名 + mm:ss」倒计时），需要额外宽度预留——提前收敛为角标钮。 */
  const hasLongPackSignal = computed(() =>
    (runTask.value.stage === 'running' || packHighlightTone.value !== null) &&
    (viewingMail.value || ocrPanelOpen.value || page.value !== 'pack') &&
    runTask.value.stage === 'running'
  )
  /** 当前实际选中（非邮件/Orca动态/识字详情遮蔽）的导航 section 标签文本，用于精确估算导航展开所需宽度。 */
  const selectedSectionLabel = computed(() => {
    if (viewingMail.value || viewingOrcaActivity.value || ocrPanelOpen.value) return ''
    return sections.find(section => section.value === page.value)?.label ?? ''
  })
  /** 确定性宽度预算公式（见 modeNavBudget.ts）：覆盖 dock / dual / rail × 7 主导航 × 全变体 × 多信号压力，确保 0px 突变与 0px 溢出。 */
  const modeNavBudget = computed(() => computeModeNavBudget({
    expandedWidth: expandedWidth.value,
    isSplit: isSplit.value,
    gutter: expandedWidth.value < 440 ? 14 : 18,
    toolbarSignalCount: toolbarSignalCount.value,
    hasLongPackSignal: hasLongPackSignal.value,
    selectedSectionLabel: selectedSectionLabel.value,
    variant: variant.value,
    navLayout: islandNavLayout.value
  }))
  /** 多信号并存、长文案打包信号或预算不足时启用紧凑信号模式，保障 .mode-nav 与最右侧窗口控制按钮 100% 可见可点。 */
  const compactToolbarSignals = computed(() => modeNavBudget.value.compactToolbarSignals)
  /** 预算不足以容纳导航展开态 + 4px 安全余量时收起 .mode-nav 展开文字，防止导航栏与右侧工具区互抢宽度。 */
  const compactModeNavLabels = computed(() => modeNavBudget.value.compactModeNavLabels)
  /** 极窄预算时进入紧打包态：隐藏全部分隔线、按钮收窄至 22px、信号角标收窄至 20px。 */
  const isTightPack = computed(() => modeNavBudget.value.isTightPack)

  /** 计算居中收起态两翼不对称视觉居中补偿（保持偶数像素，防 0.5px 亚像素发虚）。 */
  const wingCompensation = computed(() => {
    const leftWingPx = leftWingWidths[variant.value]
    const ringPx = showOrcaAccountRing.value ? 58 : 0
    const badgesPx = capsuleBadges.value.reduce((acc, item) => acc + estimateCapsuleBadgeWidth(item), 0)
    return computeAsymmetricCenterCompensation({
      anchor: notchAnchor.value,
      expanded: expanded.value,
      tucked: tucked.value,
      leftWingPx,
      rightWingPx: ringPx + badgesPx,
      maxCompensationPx: 14
    })
  })

  // 记录最近一次常态收起/遥测胶囊宽度，使常规瞬态提示锚定常态宽度而不发生任何跳宽。
  const lastRestingCapsuleWidth = ref(0)
  const livingEnabled = computed(() => appearance.value.livingMotion !== false)

  const visibleWidth = computed(() => {
    const expandedInner = expandedWidth.value - 24
    if (expanded.value) return expandedInner
    if (tucked.value) return tuckedWidth.value
    const orcaRingExtra = showOrcaAccountRing.value ? 60 * scale.value : 0
    // 收起态宽度严格 0px 锁定：音乐播放声波、Orca 小机器人、浏览器站点出口与所有瞬态微回执
    // 均不再动态撑宽或缩窄主胶囊，仅由静态偏好设置决定恒定基准宽度，确保日常全链路纹丝不动。
    const badgeExtra = showQuickOcr.value
      ? 172 * scale.value
      : showQuickCode.value
        ? 124 * scale.value
        : capsuleBadges.value.reduce((acc, item) => acc + estimateCapsuleBadgeWidth(item) * scale.value, 0) + orcaRingExtra
    // 快捷操作条 / Orca 双账号切号微卡 / Orca 速览微卡 / 收起态水平右键菜单的宽度下限（低缩放下不低于紧凑菜单真实像素宽 + 安全边距）。
    const ctxMenuFloor = isContextMenuOpen?.()
      ? Math.max(COMPACT_CONTEXT_MENU_MIN_WIDTH, Math.round(COMPACT_CONTEXT_MENU_MIN_WIDTH * scale.value))
      : 0
    const quickCardFloor = orcaQuickCardOpen?.value ? Math.round(358 * scale.value) : 0
    const menuFloor = Math.max(orcaAccountCardOpen.value ? 344 * scale.value : 0, quickCardFloor, ctxMenuFloor)
    const centerExtra = wingCompensation.value.totalExtraWidthPx

    // 方案 A 一体式系统舱：收起态总宽全程锁死（本次主区基准 + 右侧系统舱），
    // 遥测/回执/声波/复制预览等瞬态内容只做原地纵深切场，绝不横向撑宽或缩窄；
    // 仅保留右键菜单 / Orca 微卡等交互浮层下限，原有浮层不受影响。
    if (state.ui.showSystemBay !== false) {
      return systemBayLockedWidth(variant.value, scale.value, menuFloor, availableWidth.value, isDeskTheme.value)
    }

    // 传统反馈回执亦优先锁定在常态收起宽度内，避免收起态胶囊横向跳动。
    if (
      livingEnabled.value &&
      capsuleStatus.value.kind === 'feedback' &&
      !livingReceipt?.value &&
      lastRestingCapsuleWidth.value > 0
    ) {
      const capMax = Math.min(availableWidth.value - 24, Math.max(expandedInner, Math.round(700 * scale.value)))
      return ceilEven(Math.min(capMax, Math.max(menuFloor, Math.round(lastRestingCapsuleWidth.value))))
    }
    if (capsuleStatus.value.kind === 'question' && questionCapsulePrompt.value) {
      const variantExtra = variant.value === 'standard' ? 96 : variant.value === 'telemetry' ? 108 : 138
      const promptW = estimatePulseCapsuleWidth(questionCapsulePrompt.value.label, scale.value, variantExtra)
      const transientFloor = computeTransientCapsuleFloor({
        variant: variant.value,
        scale: scale.value,
        expandedInnerWidth: expandedInner,
        restingWidth: lastRestingCapsuleWidth.value,
        kind: 'question'
      })
      const promptCap = Math.min(availableWidth.value - 24, expandedInner, Math.round(480 * scale.value))
      return ceilEven(Math.min(promptCap, Math.max(menuFloor, transientFloor, promptW)))
    }
    if (capsuleStatus.value.kind === 'pulse' && activePulseBanner.value) {
      // 开启日常生命感且存在常态收起宽时，通知脉冲（含微信提醒脉冲）严格锁定 0px 宽度不跳动
      if (livingEnabled.value && lastRestingCapsuleWidth.value > 0) {
        const capMax = Math.min(availableWidth.value - 24, Math.max(expandedInner, Math.round(700 * scale.value)))
        return ceilEven(Math.min(capMax, Math.max(menuFloor, Math.round(lastRestingCapsuleWidth.value))))
      }
      const variantExtra = variant.value === 'standard' ? 84 : variant.value === 'telemetry' ? 96 : 126
      const pulseW = estimatePulseCapsuleWidth(activePulseBanner.value.summary, scale.value, variantExtra)
      const transientFloor = computeTransientCapsuleFloor({
        variant: variant.value,
        scale: scale.value,
        expandedInnerWidth: expandedInner,
        restingWidth: lastRestingCapsuleWidth.value,
        kind: 'pulse'
      })
      const pulseCap = Math.min(availableWidth.value - 24, expandedInner, Math.round(480 * scale.value))
      return ceilEven(Math.min(pulseCap, Math.max(menuFloor, transientFloor, pulseW)))
    }
    if (capsuleStatus.value.kind === 'telemetry' && telemetryReadout.value) {
      const count = telemetryReadout.value.metricCount
      const table: Record<IslandVariant, [number, number][]> = {
        standard: [[140, 118], [188, 168], [240, 218], [296, 274]],
        telemetry: [[158, 136], [204, 184], [256, 234], [312, 290]],
        mecha: [[190, 168], [240, 220], [292, 270], [344, 322]],
        pixel: [[204, 182], [258, 238], [312, 290], [362, 340]],
        blueprint: [[196, 174], [248, 228], [300, 280], [350, 328]],
        neon: [[200, 178], [252, 232], [304, 284], [354, 332]],
      }
      const [base, floor] = table[variant.value][Math.min(3, Math.max(0, count - 1))]
      const visualCount =
        Number(telemetryPrefs.value.telemetryCpu) +
        Number(telemetryPrefs.value.telemetryGpu) +
        Number(telemetryPrefs.value.telemetryMemory)
      const barUnit = count >= 4 ? 27 : 34
      // 各样式单个指标的预留宽度：新样式均不超过能量微条（bar）的占位，避免撑宽收起胶囊。
      const styleWidths: Record<TelemetryStyle, number> = {
        text: 0,
        bar: barUnit,
        ring: 18,
        pulse: 20,
        wave: 24,
        dots: 14,
        gauge: 22,
        tick: 22
      }
      const stylePerMetric = styleWidths[telemetryStyle.value]
      const styleExtra = visualCount * stylePerMetric * scale.value
      // 常驻时钟（HH:mm ·）静态预留宽度，确保时钟与遥测、键鼠微电槽同行不溢出且严守 0px 锁宽
      const clockExtra = 48 * scale.value
      // 开启日常生命感时在静态基准宽度中预留恒定内置微槽余量，确保声波/微信wx/机器人/站点标签与全部回执出现/消失时 0px 跳宽且 0 溢出。
      const livingReserve = livingEnabled.value ? (count >= 3 ? 116 : 76) * scale.value : 0
      // 4 项遥测叠加 Orca 与无线键鼠电量徽标时允许收起胶囊按内容平滑拓宽，避免右侧徽标溢出裁切。
      const capMax = Math.min(availableWidth.value - 24, Math.max(expandedInner, Math.round(700 * scale.value)))
      return ceilEven(Math.min(capMax, Math.max(floor, menuFloor, Math.round(base * scale.value + clockExtra + badgeExtra + styleExtra + centerExtra + livingReserve))))
    }
    const idle = capsuleStatus.value.kind === 'idle'
    let baseWidth = (idle ? 128 : 176) * scale.value
    if (variant.value === 'telemetry') baseWidth = (idle ? 148 : 194) * scale.value
    else if (variant.value === 'mecha' || variant.value === 'pixel') baseWidth = (idle ? 176 : 216) * scale.value
    else if (variant.value === 'blueprint' || variant.value === 'neon') baseWidth = (idle ? 184 : 224) * scale.value
    if (capsuleStatus.value.kind === 'feedback' && feedbackText.value) {
      // 按反馈文案估算胶囊宽度，让「已打开 XXX」在灵动岛内完整展示且不超出定帧窗口。
      let textPx = 0
      for (const ch of feedbackText.value) textPx += ch.charCodeAt(0) > 127 ? 12 : 7.2
      const variantExtra = variant.value === 'standard' ? 76 : variant.value === 'telemetry' ? 90 : 124
      const needed = Math.round((textPx + variantExtra) * scale.value)
      const feedbackCap = Math.min(availableWidth.value - 24, expandedInner, Math.round(440 * scale.value))
      baseWidth = Math.max(baseWidth, Math.min(feedbackCap, needed))
    }
    if (runTask.value.stage === 'running') {
      const runningFloor = (variant.value === 'standard' ? 286 : variant.value === 'telemetry' ? 304 : 340) * scale.value
      baseWidth = Math.max(baseWidth, runningFloor)
    }
    if (chargeActive?.value) {
      const chargeFloor = (variant.value === 'standard' ? 256 : 276) * scale.value
      baseWidth = Math.max(baseWidth, chargeFloor)
    }
    if (showPackStrip.value) {
      baseWidth = Math.max(baseWidth, 392 * scale.value)
    }
    let transientFloor = 0
    if (showQuickOcr.value || capsuleStatus.value.kind === 'quick-ocr') {
      transientFloor = computeTransientCapsuleFloor({
        variant: variant.value,
        scale: scale.value,
        expandedInnerWidth: expandedInner,
        restingWidth: lastRestingCapsuleWidth.value,
        kind: 'quick-ocr'
      })
    } else if (capsuleStatus.value.kind === 'feedback') {
      transientFloor = computeTransientCapsuleFloor({
        variant: variant.value,
        scale: scale.value,
        expandedInnerWidth: expandedInner,
        restingWidth: lastRestingCapsuleWidth.value,
        kind: 'feedback'
      })
    } else if (capsuleStatus.value.kind === 'working') {
      transientFloor = computeTransientCapsuleFloor({
        variant: variant.value,
        scale: scale.value,
        expandedInnerWidth: expandedInner,
        restingWidth: lastRestingCapsuleWidth.value,
        kind: 'working'
      })
    }
    const livingReserve = livingEnabled.value ? 64 * scale.value : 0
    const capMax = Math.min(availableWidth.value - 24, Math.max(expandedInner, Math.round(580 * scale.value)))
    return ceilEven(Math.min(capMax, Math.max(menuFloor, transientFloor, Math.round(baseWidth + badgeExtra + centerExtra + livingReserve))))
  })

  watch(
    [expanded, tucked, () => capsuleStatus.value.kind, visibleWidth],
    ([isExp, isTuck, kind, width]) => {
      if (!isExp && !isTuck && state.ui.showSystemBay !== false) {
        // 系统舱开启时锁定宽度与常态基准解耦，避免关闭系统舱后把舱体宽度误当作常态基准。
        lastRestingCapsuleWidth.value = 0
      } else if (!isExp && !isTuck && (kind === 'telemetry' || kind === 'idle')) {
        lastRestingCapsuleWidth.value = width
      }
    },
    { immediate: true }
  )

  const maxExpandedHeight = computed(() =>
    Math.max(220, Math.min(MAX_EXPANDED_PANEL_HEIGHT, window.screen.availHeight - 60))
  )
  const onClipboardList = computed(() =>
    !blockingApproval.value && !viewingOrcaActivity.value && !viewingMail.value && !ocrPanelOpen.value && page.value === 'clipboard' && !state.ui.detailId
  )
  const activeAttentionHeight = computed(() =>
    state.ui.wechatAttention && !blockingApproval.value ? attentionHeight.value : 0
  )
  /** split 模式下展开态母舰顶栏高度：dual 双层与 segment 文字分段共用同一第二层导航高度，统一增加 28px（保持 4px 倍数，确保高 DPI 整数物理像素对齐）。 */
  const activeSplitTopExpandedHeight = computed(() =>
    splitTopExpandedHeights[variant.value] + (islandNavLayout.value === 'dual' || islandNavLayout.value === 'segment' ? 28 : 0)
  )
  /** 方案 C（左侧竖轨）最小高度预算：pixel 主题含 3px 硬阴影需 224px 防底部裁切，其余主题 218px。 */
  const railMinHeight = computed(() => (variant.value === 'pixel' ? 224 : 218))
  /** 打包副条高度预算：固定像素 CSS 实占 32px，在 scale < 1（如 75%）下不得按比例缩扁裁切。 */
  const packStripHeightBudget = computed(() =>
    showPackStrip.value ? Math.max(PACK_STRIP_MIN_HEIGHT, Math.round(PACK_STRIP_MIN_HEIGHT * scale.value)) : 0
  )
  /** 收起态紧凑右键菜单高度下限：保证 75% 缩放下 30px 高水平菜单在胶囊与 HRGN 内零裁边。 */
  const collapsedContextMenuMinHeight = computed(() =>
    !expanded.value && !tucked.value && isContextMenuOpen?.() ? COMPACT_CONTEXT_MENU_MIN_HEIGHT : 0
  )
  /** 展开态应用右键菜单正文最小高度：保证矮应用面板弹出分类菜单时不挤压分类网格导致末行腰斩。 */
  const appContextMenuMinBodyHeight = computed(() =>
    expanded.value && !blockingApproval.value && isAppContextMenuOpen?.() ? APP_CONTEXT_MENU_MIN_BODY_HEIGHT : 0
  )
  const rawExpandedHeight = computed(() => {
    // pixel 主题 .island-content 自带 2px 边框 + 10px 内边距（纵向共 +24px），剪贴板固定 420px 时需计入防止底部翻页栏被裁切。
    const clipboardExtra = onClipboardList.value && variant.value === 'pixel' ? 24 : 0
    const bodyHeight = Math.max(onClipboardList.value ? CLIPBOARD_BODY_HEIGHT + clipboardExtra : contentHeight.value, appContextMenuMinBodyHeight.value)
    const headerHeight = blockingApproval.value ? 0 : chromeHeight.value
    const effectiveMainHeight = islandNavLayout.value === 'rail' && !blockingApproval.value
      ? Math.max(headerHeight + activeAttentionHeight.value + bodyHeight, railMinHeight.value)
      : headerHeight + activeAttentionHeight.value + bodyHeight
    return (variant.value === 'blueprint' ? 58 : 48) + effectiveMainHeight
  })
  const splitTopHeight = computed(() => {
    if (tucked.value) return Math.round(lineHeights[variant.value] * scale.value)
    if (expanded.value) {
      return blockingApproval.value ? roundEven(compactHeights[variant.value] * scale.value) : activeSplitTopExpandedHeight.value
    }
    const orcaCardExtra = orcaAccountCardOpen.value ? (variant.value === 'pixel' ? 96 : 94) : 0
    const orcaQuickExtra = orcaQuickCardOpen?.value ? (variant.value === 'pixel' ? 156 : 150) : 0
    const baseCompactH = Math.max(Math.round(compactHeights[variant.value] * scale.value), collapsedContextMenuMinHeight.value)
    return baseCompactH + Math.max(orcaCardExtra, orcaQuickExtra) + packStripHeightBudget.value
  })
  const splitCardWidth = computed(() => expandedWidth.value - 24)
  const rawSplitCardHeight = computed(() => {
    const topPad = variant.value === 'pixel' ? 10 : 12
    // blueprint 底部需为尺寸标注线（h - 22）与收起拉条（h - 15）留足 32px，其余主题留 22px 保证拉条与剪贴板分页零重叠。
    const bottomPad = variant.value === 'blueprint' ? 32 : 22
    const bodyHeight = Math.max(onClipboardList.value ? CLIPBOARD_BODY_HEIGHT : contentHeight.value, appContextMenuMinBodyHeight.value)
    const effectiveBodyHeight = islandNavLayout.value === 'rail' && !blockingApproval.value
      ? Math.max(activeAttentionHeight.value + bodyHeight, railMinHeight.value)
      : activeAttentionHeight.value + bodyHeight
    return topPad + bottomPad + effectiveBodyHeight
  })
  const maxSplitCardHeight = computed(() =>
    Math.max(180, maxExpandedHeight.value - activeSplitTopExpandedHeight.value - SPLIT_GAP)
  )
  const splitCardHeight = computed(() => Math.round(Math.min(rawSplitCardHeight.value, maxSplitCardHeight.value)))
  const needsOuterScroll = computed(() =>
    expanded.value &&
    !geometryMoving.value &&
    !pageSwitching.value &&
    (isSplit.value ? rawSplitCardHeight.value > maxSplitCardHeight.value : rawExpandedHeight.value > maxExpandedHeight.value)
  )
  const visibleHeight = computed(() => {
    if (expanded.value) {
      return Math.min(rawExpandedHeight.value, maxExpandedHeight.value)
    }
    if (tucked.value) return lineHeights[variant.value] * scale.value
    const orcaCardExtra = orcaAccountCardOpen.value ? (variant.value === 'pixel' ? 96 : 94) : 0
    const orcaQuickExtra = orcaQuickCardOpen?.value ? (variant.value === 'pixel' ? 156 : 150) : 0
    const baseCompactH = Math.max(compactHeights[variant.value] * scale.value, collapsedContextMenuMinHeight.value)
    return baseCompactH + Math.max(orcaCardExtra, orcaQuickExtra) + packStripHeightBudget.value
  })
  const topShellHeight = computed(() => (isSplit.value ? splitTopHeight.value : visibleHeight.value))
  const topExpandRatio = computed(() => {
    if (tucked.value) return 0
    return Math.max(0, Math.min(1, (topShellHeight.value - 34) / 86))
  })
  const cornerRadius = computed(() => {
    if (variant.value === 'mecha' || variant.value === 'pixel') return 4
    if (variant.value === 'blueprint') return 2
    const base = expanded.value
      ? (telemetry.value ? 12 : variant.value === 'neon' ? 20 : variant.value === 'standard' ? 14 : 18)
      : tucked.value ? (telemetry.value ? 4 : 5) : (telemetry.value ? 10 : 24)
    return Math.min(base, visibleHeight.value / 2, visibleWidth.value / 2)
  })
  const topEarMetrics = computed(() => {
    if (isFloating.value) {
      return { earLeft: 0, earRight: 0, earHeight: 0, bottomCorner: cornerRadius.value }
    }
    return computeNotchEarMetrics(
      topShellHeight.value,
      variant.value,
      notchAnchor.value,
      topExpandRatio.value,
      tucked.value
    )
  })
  /** 外壳真实总宽：展开态全形态全锚点统一偶数像素对齐，杜绝 split 卡片或居中布局半像素发虚。 */
  const topShellWidth = computed(() =>
    computeTopShellWidth({
      shape: islandShape.value,
      anchor: notchAnchor.value,
      expanded: expanded.value,
      visibleWidth: visibleWidth.value,
      earLeft: topEarMetrics.value.earLeft,
      earRight: topEarMetrics.value.earRight,
      availableWidth: availableWidth.value
    })
  )
  const totalVisibleHeight = computed(() => {
    if (!isSplit.value) return visibleHeight.value
    if (expanded.value) return splitTopHeight.value + SPLIT_GAP + splitCardHeight.value
    return splitTopHeight.value
  })
  /** 贴顶形态任务巡航光粒专用单路径轮廓，与 LiquidSkin 共享耳翼张力确保零微差贴合。 */
  const topOrbitPath = computed(() => {
    if (isFloating.value || !orbitActive.value) return ''
    return buildNotchPath({
      width: topShellWidth.value,
      height: topShellHeight.value,
      variant: variant.value,
      anchor: notchAnchor.value,
      expandRatio: topExpandRatio.value,
      line: tucked.value,
      earTension: resolveAutoEarTension({
        line: tucked.value,
        expanded: expanded.value,
        moving: geometryMoving.value || pageSwitching.value,
        expandRatio: topExpandRatio.value
      })
    }).strokePath
  })
  /** 贴顶形态整岛外轮廓沿边进度线专用路径（不依赖 orbitActive，与 LiquidSkin 100% 同源）。 */
  const topEdgeContourPath = computed(() => {
    if (isFloating.value || expanded.value || tucked.value) return ''
    return buildNotchPath({
      width: topShellWidth.value,
      height: topShellHeight.value,
      variant: variant.value,
      anchor: notchAnchor.value,
      expandRatio: topExpandRatio.value,
      line: false,
      earTension: resolveAutoEarTension({
        line: false,
        expanded: false,
        moving: geometryMoving.value || pageSwitching.value,
        expandRatio: topExpandRatio.value
      })
    }).strokePath
  })
  /** notch 模式下限定 GlassLight 严格对齐主体侧壁并渐隐顶部肩部带，彻底避免非圆角肩部漏光错位。 */
  const notchGlassStyle = computed(() => {
    if (!isNotch.value) return undefined
    const { earLeft, earRight, earHeight } = topEarMetrics.value
    const fadeTop = Math.max(0, Math.round(earHeight))
    const fadeEnd = fadeTop + 8
    const mask = `linear-gradient(to bottom, transparent 0px, transparent ${fadeTop}px, #000 ${fadeEnd}px)`
    return {
      left: `${earLeft}px`,
      right: 'auto',
      // <canvas> 属于 HTML 替换元素，width: auto 会回退到内在位图宽（约 300px）而非拉伸，必须用显式 calc 铺满主体宽。
      width: `calc(100% - ${earLeft + earRight}px)`,
      maskImage: mask,
      WebkitMaskImage: mask
    }
  })

  const expandedOuterWidth = computed(() => {
    if (isFloating.value) return expandedWidth.value
    const sampleH = isSplit.value ? activeSplitTopExpandedHeight.value : 300
    const sampleRatio = isSplit.value ? Math.max(0, Math.min(1, (sampleH - 34) / 86)) : 1
    const maxEars = computeNotchEarMetrics(sampleH, variant.value, notchAnchor.value, sampleRatio, false)
    return Math.min(availableWidth.value, Math.ceil(expandedWidth.value + maxEars.earLeft + maxEars.earRight))
  })
  const bounds = computed(() => {
    if (isFloating.value) {
      return {
        width: Math.max(140, ceilEven(expanded.value ? expandedWidth.value : visibleWidth.value + (tucked.value ? 0 : 4))),
        // 展开态与收起态共用 2px 顶部边距，底部保留 14px 余量以容纳弹性微过冲，开合零上下跳动。
        height: Math.max(14, Math.ceil(visibleHeight.value) + (expanded.value ? 16 : tucked.value ? 0 : 4))
      }
    }
    const outerW = Math.max(topShellWidth.value, isSplit.value && expanded.value ? splitCardWidth.value : 0)
    return {
      width: Math.max(140, ceilEven(outerW + (tucked.value ? 0 : 4))),
      height: Math.max(14, Math.ceil(totalVisibleHeight.value) + (expanded.value ? 14 : tucked.value ? 0 : 4))
    }
  })

  /** 计算桌面端稳态定帧窗口尺寸：按宽高双高水位稳定画布，并在开启鼠标避让时预留充足滑行通道，仅改 HRGN 不遮挡桌面。 */
  function computeDesktopStageSize(
    target: { width: number; height: number },
    currentHeight = DESKTOP_MIN_STAGE_HEIGHT,
    currentWidth = 0
  ): { width: number; height: number } {
    const maxStageW = Math.max(140, Math.floor(Math.min(2400, availableWidth.value) / 2) * 2)
    const desiredW = Math.max(140, ceilEven(expandedOuterWidth.value), ceilEven(target.width), getDodgeStageMinWidth())
    const width = Math.min(maxStageW, Math.max(ceilEven(currentWidth), desiredW))
    const maxStageH = Math.min(1180, Math.max(DESKTOP_MIN_STAGE_HEIGHT, Math.ceil(maxExpandedHeight.value + 16)))
    const desiredH = Math.max(DESKTOP_MIN_STAGE_HEIGHT, Math.ceil(target.height))
    const height = Math.min(maxStageH, Math.max(currentHeight, desiredH))
    return { width, height }
  }

  // 桌面端使用定帧稳定画布避免跨进程 resize/横移闪烁；浏览器样稿保持贴合内容尺寸。
  const viewportSize = ref({ width: 528, height: DESKTOP_MIN_STAGE_HEIGHT })

  function initViewportSize(): void {
    viewportSize.value = isDesktop ? computeDesktopStageSize(bounds.value) : { ...bounds.value }
  }

  const viewportStyle = computed(() => ({
    width: `${viewportSize.value.width}px`, height: `${viewportSize.value.height}px`
  }))

  const rootStyle = computed(() => {
    const offsetPx = getEffectiveDodgeOffsetPx()
    const dodgeStyle = offsetPx !== 0
      ? {
          transform: `translate3d(${offsetPx}px, 0, 0)`,
          willChange: 'transform, opacity'
        }
      : isDodgeVisualActive()
        ? {
            transform: 'translate3d(0px, 0, 0)',
            willChange: 'transform, opacity'
          }
        : {}
    return {
      width: `${bounds.value.width}px`,
      height: `${bounds.value.height}px`,
      '--collapse-time': `${collapseMs.value}ms`,
      '--expand-time': `${expandMs.value}ms`,
      '--content-width': `${expandedWidth.value - 24}px`,
      '--sb-bay-w': `${systemBayWidthFor(scale.value, isDeskTheme.value)}px`,
      '--sb-bay-scale': `${scale.value}`,
      '--capsule-height': `${compactHeights[variant.value] * scale.value}px`,
      '--ear-left': `${topEarMetrics.value.earLeft}px`,
      '--ear-right': `${topEarMetrics.value.earRight}px`,
      '--wing-pad-left': `${wingCompensation.value.padLeftPx}px`,
      '--wing-pad-right': `${wingCompensation.value.padRightPx}px`,
      '--split-gap': `${SPLIT_GAP}px`,
      '--split-card-height': `${splitCardHeight.value}px`,
      '--split-outer-width': `${Math.max(topShellWidth.value, expanded.value ? splitCardWidth.value : 0)}px`,
      '--split-expanded-outer-width': `${Math.max(topShellWidth.value, splitCardWidth.value)}px`,
      '--page-index': Math.max(0, sections.findIndex(section => section.value === page.value)),
      '--section-count': sections.length,
      ...dodgeStyle
    }
  })

  const pageSwitchDuration = () => (
    motionMode.value === 'flicker'
      ? 60
      : motionMode.value === 'focus'
        ? 165
        : motionMode.value === 'sweep'
          ? 185
          : motionMode.value === 'bounce'
            ? 210
            : 170
  )

  function revealSelectedPage(): void {
    const nav = modeNav.value
    const selected = nav?.querySelector<HTMLElement>('button.selected')
    if (!nav || !selected) return
    if (selected.offsetLeft < nav.scrollLeft) nav.scrollLeft = selected.offsetLeft
    else if (selected.offsetLeft + selected.offsetWidth > nav.scrollLeft + nav.clientWidth) {
      nav.scrollLeft = selected.offsetLeft + selected.offsetWidth - nav.clientWidth
    }
  }

  function syncSelectedIndicator(): void {
    void nextTick(revealSelectedPage)
  }

  watch([page, expanded, variant, viewingMail, viewingOrcaActivity, modeNav], syncSelectedIndicator, { flush: 'post' })
  watch(scale, syncSelectedIndicator, { flush: 'post' })
  onMounted(syncSelectedIndicator)

  return {
    sections,
    islandShape,
    islandNavLayout,
    isFloating,
    isNotch,
    isSplit,
    isDockedTop,
    notchAnchor,
    pageSwitching,
    pageSwitchDuration,
    motionMode,
    expandMs,
    collapseMs,
    motionPreset,
    shellTransition,
    pillTransition,
    paneTransition,
    contentRevealTransition,
    contentHiddenPose,
    paneInitial,
    capsuleTextTransition,
    actionHoverPose,
    actionTapPose,
    tileTapPose,
    scale,
    expandedWidth,
    tuckedWidth,
    toolbarSignalCount,
    hasToolbarSignals,
    hasLongPackSignal,
    selectedSectionLabel,
    modeNavBudget,
    compactToolbarSignals,
    compactModeNavLabels,
    isTightPack,
    wingCompensation,
    visibleWidth,
    maxExpandedHeight,
    onClipboardList,
    activeAttentionHeight,
    rawExpandedHeight,
    splitTopHeight,
    splitCardWidth,
    rawSplitCardHeight,
    maxSplitCardHeight,
    splitCardHeight,
    needsOuterScroll,
    visibleHeight,
    topShellHeight,
    topExpandRatio,
    cornerRadius,
    topEarMetrics,
    topShellWidth,
    totalVisibleHeight,
    topOrbitPath,
    topEdgeContourPath,
    notchGlassStyle,
    glassLightRadius,
    floatingShellRadius,
    expandedOuterWidth,
    bounds,
    computeDesktopStageSize,
    viewportSize,
    initViewportSize,
    viewportStyle,
    rootStyle,
    syncSelectedIndicator
  }
}
