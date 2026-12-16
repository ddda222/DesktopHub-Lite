import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import { onCursorDodgeState, syncCursorDodgeContext } from '@/lib/desktop/desktop'
import { state, trayDrawerOpening } from '@/store'
import {
  clampDodgeOffsetPx,
  computeCapsuleBaseRect,
  computeDodgeStageMinWidth,
  idleDodgeState,
  shouldAcceptDodgeStateSeq,
  shouldEnableCursorDodge,
  type ApproachSide,
  type DodgeStatePayload,
  type LogicalPoint
} from '../cursorDodge'
import type { NotchAnchor } from '../notchPath'

export interface UseCursorDodgeOptions {
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 灵动岛命中区根元素。 */
  element: Ref<HTMLElement | null>
  /** 当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 当前宿主是否处于展开态。 */
  hostExpanded: ComputedRef<boolean>
  /** 当前是否处于细线收起态。 */
  tucked: ComputedRef<boolean>
  /** 当前是否处于全屏抑制态。 */
  suppressed: ComputedRef<boolean>
  /** 当前是否处于贴顶形态（notch / split）。 */
  isDockedTop: ComputedRef<boolean>
  /** 当前是否为 split 形态。 */
  isSplit: ComputedRef<boolean>
  /** 当前停靠锚点。 */
  notchAnchor: ComputedRef<NotchAnchor>
  /** 屏幕可用宽度。 */
  availableWidth: Ref<number>
  /** 顶壳实际宽度。 */
  topShellWidth: ComputedRef<number>
  /** split 顶壳高度。 */
  splitTopHeight: ComputedRef<number>
  /** 外壳可见高度。 */
  visibleHeight: ComputedRef<number>
  /** 获取桌面舞台当前尺寸（通过 getter 解耦与 viewportSize 的初始化顺序）。 */
  getViewportSize: () => { width: number; height: number }
  /** 是否处于减弱动效模式。 */
  motionReduced: ComputedRef<boolean>
  /** 当前鼠标是否悬停在灵动岛上。 */
  hovering: Ref<boolean>
  /** 当前是否悬停在胶囊快捷动作区。 */
  hoveringQuickAction: Ref<boolean>
  /** 窗口拖动中标记。 */
  windowDragging: Ref<boolean>
  /** 外部文件拖入灵动岛中标记。 */
  receivingFiles: Ref<boolean>
  /** 宿主真实灵动岛窗口可见性。 */
  barWindowVisible: Ref<boolean>
  /** 启动台应用是否正在拖拽。 */
  isAppDragging: () => boolean
  /** 右键菜单是否打开。 */
  isContextMenuOpen: () => boolean
  /** 系统舱托盘抽屉（含同步在途窗口）是否打开。 */
  isTrayDrawerOpen?: () => boolean
  /** Orca 双账号微卡是否打开。 */
  orcaAccountCardOpen: Ref<boolean>
  /** 当前阻塞直答/审批项。 */
  blockingApproval: ComputedRef<unknown>
  /** 是否正在查看 Orca 动态视图。 */
  viewingOrcaActivity: ComputedRef<boolean>
  /** 当前是否有活跃通知脉冲横幅。 */
  activePulseBanner: ComputedRef<unknown>
  /** 当前是否有收起态待回答轻提示。 */
  questionCapsulePrompt: ComputedRef<unknown>
  /** 收起态是否正在展示截图识字/贴图快捷浮钮。 */
  showQuickOcr: ComputedRef<boolean>
  /** 收起态是否正在展示邮件验证码快捷浮钮。 */
  showQuickCode: ComputedRef<boolean>
  /** 收起态是否正在展示打包进度副条。 */
  showPackStrip: ComputedRef<boolean>
  /** 收起态是否正在展示横向液态充能进度。 */
  chargeActive?: ComputedRef<boolean>
  /** 当前是否已有悬停展开定时器在途。 */
  hasHoverTimer: () => boolean
  /** 取消主胶囊悬停展开定时器。 */
  cancelHover: () => void
  /** 安排悬停展开。 */
  scheduleHoverOpen: () => void
  /** 清除元素稳态合成层内联属性。 */
  clearRestingLayerProps: (el: HTMLElement | null | undefined, opacity?: number) => void
  /** 触发 HRGN 几何重排上报。 */
  queueGeometry: () => void
  /** 组件是否已卸载。 */
  isDisposed: () => boolean
}

/**
 * 方案 A 鼠标横向避让状态机与宿主上下文同步：
 * 管理避让偏移量、滑出/回弹 HRGN 并集包络生命周期、stateSeq 单调校验与卸载归零。
 */
export function useCursorDodge(options: UseCursorDodgeOptions) {
  const {
    isDesktop,
    element,
    expanded,
    hostExpanded,
    tucked,
    suppressed,
    isDockedTop,
    isSplit,
    notchAnchor,
    availableWidth,
    topShellWidth,
    splitTopHeight,
    visibleHeight,
    getViewportSize,
    motionReduced,
    hovering,
    hoveringQuickAction,
    windowDragging,
    receivingFiles,
    barWindowVisible,
    isAppDragging,
    isContextMenuOpen,
    isTrayDrawerOpen,
    orcaAccountCardOpen,
    blockingApproval,
    viewingOrcaActivity,
    activePulseBanner,
    questionCapsulePrompt,
    showQuickOcr,
    showQuickCode,
    showPackStrip,
    chargeActive,
    hasHoverTimer,
    cancelHover,
    scheduleHoverOpen,
    clearRestingLayerProps,
    queueGeometry,
    isDisposed
  } = options

  /** 宿主光标避让状态机快照（仅在 avoidFullscreen === false 收起态胶囊下激活）。 */
  const dodgeState = ref<DodgeStatePayload>(idleDodgeState())
  /** 避让位移/回弹动画活跃标记：回正完成后清空，确保稳态零 transform / will-change 残留。 */
  const dodgeVisualActive = ref(false)
  /** 滑开动画进行中标记（0..180ms 期间以起止并集包络作为临时 HRGN，落地后立即收紧至目标位释放原位）。 */
  const dodgeSlidingOut = ref(false)
  let dodgeSettleTimer: ReturnType<typeof setTimeout> | undefined
  let stopCursorDodge: (() => void) | undefined
  /** 最近一次非零避让偏移量，用于 `SlideAway -> Idle` 180ms 回弹期间生成确定性水平并集 HRGN 包络。 */
  let lastDodgeOffsetPx = 0
  /** 已接受的后端 `island-dodge-state` 最大单调序号，丢弃乱序旧事件。 */
  let lastAppliedDodgeSeq = 0
  let lastDomPointer: LogicalPoint | null = null
  let lastDomApproach: ApproachSide = 'none'

  /** 收起态可交互表面激活判定：脉冲横幅、待回答轻提示、识字/贴图浮钮、验证码浮钮、打包副条或液态充能进度出现时暂停避让。 */
  const hasCollapsedInteractiveSurface = computed(() =>
    Boolean(
      activePulseBanner.value ||
      questionCapsulePrompt.value ||
      showQuickOcr.value ||
      showQuickCode.value ||
      showPackStrip.value ||
      chargeActive?.value
    )
  )

  const dodgeEnabled = computed(() =>
    shouldEnableCursorDodge({
      avoidFullscreen: state.ui.islandAppearance.avoidFullscreen,
      expanded: expanded.value,
      tucked: tucked.value,
      dragging: windowDragging.value || isAppDragging() || receivingFiles.value,
      modalOpen: Boolean(
        isContextMenuOpen() ||
        orcaAccountCardOpen.value ||
        blockingApproval.value ||
        viewingOrcaActivity.value ||
        isTrayDrawerOpen?.() ||
        state.ui.panel === 'tray' ||
        trayDrawerOpening.value
      ),
      interactiveOverlay: hasCollapsedInteractiveSurface.value,
      barVisible: barWindowVisible.value
    })
  )

  // 计算收起态胶囊在舞台坐标系中的未偏移基准边界。
  const capsuleBaseRect = computed(() =>
    computeCapsuleBaseRect({
      stageWidth: getViewportSize().width,
      capsuleWidth: topShellWidth.value,
      capsuleHeight: isSplit.value ? splitTopHeight.value : visibleHeight.value,
      anchor: notchAnchor.value,
      topInset: isDockedTop.value || suppressed.value ? 0 : 2
    })
  )

  /** 避让有效偏移量（逻辑像素）：仅在避让激活且处于滑开/穿透态时生效，并按舞台边界钳制防与 HRGN 错位。 */
  const effectiveDodgeOffsetPx = computed(() => {
    if (!dodgeEnabled.value) return 0
    if (dodgeState.value.mode === 'slide-away' || dodgeState.value.mode === 'passthrough') {
      const stageW = getViewportSize().width
      const base = capsuleBaseRect.value
      return clampDodgeOffsetPx(base.x, base.width, stageW, dodgeState.value.offsetPx)
    }
    return 0
  })

  /** 避让兜底半透点击穿透视觉态（与 Rust set_ignore_cursor_events 同步）。 */
  const dodgePassthrough = computed(() =>
    dodgeEnabled.value && dodgeState.value.passthrough
  )

  /** 开启方案 A 水平避让（avoidFullscreen === false）时，为收起态胶囊预留的透明滑行舞台最小偶数宽度。 */
  const dodgeStageMinWidth = computed(() => {
    if (!isDesktop || state.ui.islandAppearance.avoidFullscreen || expanded.value || tucked.value) return 0
    return computeDodgeStageMinWidth({
      avoidFullscreen: false,
      capsuleWidth: topShellWidth.value,
      anchor: notchAnchor.value,
      availableWidth: availableWidth.value,
      maxStageWidth: 2400
    })
  })

  function finishDodgeSlideOutSettle(): void {
    clearTimeout(dodgeSettleTimer)
    dodgeSettleTimer = undefined
    if (isDisposed() || !dodgeSlidingOut.value) return
    dodgeSlidingOut.value = false
    queueGeometry()
  }

  /** 回弹过渡结算：清除 inline transform/will-change 恢复稳态像素级清晰，并将 HRGN 精确收紧为原位轮廓。 */
  function finishDodgeReturnSettle(): void {
    clearTimeout(dodgeSettleTimer)
    dodgeSettleTimer = undefined
    if (isDisposed() || effectiveDodgeOffsetPx.value !== 0) return
    dodgeSlidingOut.value = false
    dodgeVisualActive.value = false
    lastDodgeOffsetPx = 0
    clearRestingLayerProps(element.value)
    queueGeometry()
    void nextTick(queueGeometry)
  }

  function onDodgeTransitionEnd(event: TransitionEvent): void {
    if (event.target !== element.value || event.propertyName !== 'transform') return
    if (dodgeSlidingOut.value && effectiveDodgeOffsetPx.value !== 0) {
      finishDodgeSlideOutSettle()
      return
    }
    if (dodgeVisualActive.value && effectiveDodgeOffsetPx.value === 0) {
      finishDodgeReturnSettle()
    }
  }

  function applyIncomingDodgeState(next: DodgeStatePayload): void {
    if (!shouldAcceptDodgeStateSeq(next.stateSeq, lastAppliedDodgeSeq)) return
    if (next.stateSeq && next.stateSeq > lastAppliedDodgeSeq) {
      lastAppliedDodgeSeq = next.stateSeq
    }
    // 避让已暂停（例如收起态弹出脉冲/待回答/快捷浮钮）时丢弃在途非空闲态事件，防止瞬时逃逸或穿透。
    if (!dodgeEnabled.value && next.mode !== 'idle') {
      return
    }
    const prev = dodgeState.value
    dodgeState.value = next
    clearTimeout(dodgeSettleTimer)
    dodgeSettleTimer = undefined

    if (next.mode === 'slide-away' || next.mode === 'passthrough') {
      cancelHover()
      hovering.value = false
      lastDomPointer = null
      lastDomApproach = 'none'
      const offsetChanged = next.offsetPx !== prev.offsetPx
      if (next.offsetPx !== 0) {
        lastDodgeOffsetPx = next.offsetPx
        dodgeVisualActive.value = true
        dodgeSlidingOut.value = !motionReduced.value && offsetChanged
      } else {
        dodgeSlidingOut.value = false
      }
      queueGeometry()
      // 滑开过渡完成后立即收紧 HRGN 到新胶囊位置并释放原位。
      const settleDelay = motionReduced.value ? 0 : 195
      dodgeSettleTimer = setTimeout(() => {
        dodgeSettleTimer = undefined
        if (isDisposed()) return
        dodgeSlidingOut.value = false
        queueGeometry()
      }, settleDelay)
      return
    }

    dodgeSlidingOut.value = false
    if (prev.offsetPx !== 0 || dodgeVisualActive.value || lastDodgeOffsetPx !== 0) {
      if (prev.offsetPx !== 0) lastDodgeOffsetPx = prev.offsetPx
      if (motionReduced.value) {
        finishDodgeReturnSettle()
      } else {
        // 从偏移态回归原位：先以并集包络 HRGN 罩住 180ms 回弹轨迹，结束后彻底清除 transform/will-change 并收紧 HRGN。
        dodgeVisualActive.value = true
        queueGeometry()
        dodgeSettleTimer = setTimeout(finishDodgeReturnSettle, 220)
      }
    } else if (prev.passthrough !== next.passthrough) {
      queueGeometry()
    }

    // 消除 DOM mouseenter 早于 Rust 16ms 轮询一拍到达的竞态：收到底部上滑放行时立即补触发悬停展开。
    if (
      next.mode === 'bottom-hover-allowed' &&
      hovering.value &&
      !hostExpanded.value &&
      !expanded.value &&
      !hasHoverTimer() &&
      !orcaAccountCardOpen.value &&
      !hoveringQuickAction.value &&
      !activePulseBanner.value &&
      !questionCapsulePrompt.value
    ) {
      scheduleHoverOpen()
    }
  }

  // 同步光标避让上下文给 Rust 后端（去重并带单调序号），禁用时同步复位前端状态并立即刷新 HRGN。
  let lastDodgeContextKey = ''
  let dodgeContextSeq = 0
  let dodgeWatchStarted = false

  function startDodgeContextSync(): void {
    if (dodgeWatchStarted) return
    dodgeWatchStarted = true
    watch(
      () => {
        const vp = getViewportSize()
        return {
          enabled: dodgeEnabled.value,
          capsuleX: capsuleBaseRect.value.x,
          capsuleY: capsuleBaseRect.value.y,
          capsuleWidth: capsuleBaseRect.value.width,
          capsuleHeight: capsuleBaseRect.value.height,
          stageWidth: vp.width,
          stageHeight: vp.height,
          anchor: notchAnchor.value
        }
      },
      context => {
    if (!context.enabled && (dodgeState.value.mode !== 'idle' || dodgeVisualActive.value || dodgeSlidingOut.value || lastDodgeOffsetPx !== 0)) {
      clearTimeout(dodgeSettleTimer)
      dodgeSettleTimer = undefined
      dodgeState.value = idleDodgeState()
      dodgeSlidingOut.value = false
      dodgeVisualActive.value = false
      lastDodgeOffsetPx = 0
      lastDomPointer = null
      lastDomApproach = 'none'
      clearRestingLayerProps(element.value)
      // 禁用避让本地复位后必须立即同步 Win32 HRGN，杜绝 HRGN 停留在偏移坐标裁切原位胶囊。
      queueGeometry()
      void nextTick(queueGeometry)
    }
        if (!isDesktop) return
        const key = JSON.stringify(context)
        if (key === lastDodgeContextKey) return
        lastDodgeContextKey = key
        dodgeContextSeq += 1
        void syncCursorDodgeContext({ ...context, seq: dodgeContextSeq })
      },
      { immediate: true }
    )
  }

  onMounted(() => {
    if (!isDesktop) return
    void onCursorDodgeState(next => {
      if (isDisposed()) return
      applyIncomingDodgeState(next)
    }).then(off => {
      if (isDisposed()) off()
      else stopCursorDodge = off
    }).catch(() => {})
  })

  onBeforeUnmount(() => {
    stopCursorDodge?.()
    clearTimeout(dodgeSettleTimer)
    if (isDesktop) {
      // 卸载时发送 seq: 0 哨兵包归零后端 last_seq 水位，防止 WebView 重载后前端从 seq=1 重计被丢弃。
      void syncCursorDodgeContext({
        enabled: false,
        capsuleX: 0,
        capsuleY: 0,
        capsuleWidth: 0,
        capsuleHeight: 0,
        stageWidth: 0,
        stageHeight: 0,
        anchor: notchAnchor.value,
        seq: 0
      })
    }
  })

  return {
    dodgeState,
    dodgeVisualActive,
    dodgeSlidingOut,
    effectiveDodgeOffsetPx,
    dodgePassthrough,
    dodgeStageMinWidth,
    capsuleBaseRect,
    dodgeEnabled,
    getLastDodgeOffsetPx: () => lastDodgeOffsetPx,
    get lastDomPointer(): LogicalPoint | null {
      return lastDomPointer
    },
    set lastDomPointer(value: LogicalPoint | null) {
      lastDomPointer = value
    },
    get lastDomApproach(): ApproachSide {
      return lastDomApproach
    },
    set lastDomApproach(value: ApproachSide) {
      lastDomApproach = value
    },
    onDodgeTransitionEnd,
    applyIncomingDodgeState,
    startDodgeContextSync
  }
}
