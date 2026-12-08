/**
 * 流晶主题一体形态（floating / notch）专属的官网 `GlassMenu`（`opening: 'grow'`）单轮廓单弹簧倾泻生长物理控制器。
 *
 * 物理公式忠实移植自官网 `engine.ts` (`MENU`, `QUICK.menu`, `stepSpring`) 与 `glass-popup.tsx` (`opening: 'grow'`)：
 * - 单弹簧 `open: Spring` 驱动展开（0→1）与收起（1→0），半途中止/反向时保留当前位移与速度无缝掉头；
 * - 展开中途若内容测量高度微调，通过 `updateTargetSize` 原位平滑衔接目标尺寸，绝不截断弹簧或遗弃正文透明度；
 * - 主驱动采用独立 `requestAnimationFrame` 并带硬上限安全兜底，每帧经 `onFrame` 通知 WebGL2 玻璃卡同帧刷新，
 *   确保即便 WebGL2 引擎休眠或重建上下文，灵动岛展开/收起也 100% 流畅完成、绝不卡死；
 * - 向下倾泻领先边公式：纵向 `py = p >= 1 ? p : 1 - (1 - max(p, 0))^lead`，横向 `px = p >= 1 ? p : max(p, 0)^follow`；
 * - 胶囊文案在 `MENU.labelFrom..labelTo` 柔焦淡出，顶栏/左轨/正文同步对焦显现，收起时在 `MENU.closeFade` 内率先干净淡出。
 */
import { MENU, QUICK, clamp, getGlassEngine, lerp, smooth, stepSpring, type Spring } from './vendor/engine'
import { isGlassPaused } from './lifecycle'
import type { MotionMode } from '@/lib/motions'

export interface CrystalGrowParams {
  openPeriod: number
  openBounce: number
  closePeriod: number
  closeBounce: number
  lead: number
  follow: number
  round: number
  roundFrom: number
  roundUntil: number
  contentBlur: number
  maxDurationMs: number
}

/** 根据用户选择的「动效节奏」映射官网 `MENU` / `QUICK.menu` 解析弹簧参数，保证节奏切换清晰可感且干脆落稳。 */
export function resolveCrystalMenuGrowParams(mode: MotionMode): CrystalGrowParams {
  switch (mode) {
    case 'bounce':
      // 果冻弹簧：保留清晰可感的过冲回弹，并在 ~550ms 内干脆落稳
      return {
        openPeriod: 0.56,
        openBounce: 0.24,
        closePeriod: 0.34,
        closeBounce: 0.08,
        lead: MENU.lead,
        follow: MENU.follow,
        round: 0.36,
        roundFrom: MENU.roundFrom,
        roundUntil: MENU.roundUntil,
        contentBlur: MENU.contentBlur,
        maxDurationMs: 920,
      }
    case 'sweep':
      // 粘液蠕虫：更强的纵横错峰倾泻与温润液滴大圆角
      return {
        openPeriod: 0.52,
        openBounce: 0.18,
        closePeriod: 0.34,
        closeBounce: 0.06,
        lead: 1.95,
        follow: 1.65,
        round: 0.38,
        roundFrom: 0.42,
        roundUntil: 0.84,
        contentBlur: MENU.contentBlur,
        maxDurationMs: 880,
      }
    case 'focus':
      // 景深聚拢：严格采用官网 QUICK.menu 极速节奏（open 0.36s / close 0.24s）+ 光学微焦显现
      return {
        openPeriod: Math.min(0.36, QUICK.menu.open),
        openBounce: 0.08,
        closePeriod: Math.min(0.24, QUICK.menu.close),
        closeBounce: 0.03,
        lead: 1.42,
        follow: 1.28,
        round: 0.32,
        roundFrom: MENU.roundFrom,
        roundUntil: MENU.roundUntil,
        contentBlur: 6,
        maxDurationMs: 680,
      }
    case 'glide':
    default:
      // 丝滑流体：清透敏捷倾泻，展开 ~400ms、收起 ~260ms 干脆收口，无尾段亚像素久拖
      return {
        openPeriod: 0.44,
        openBounce: 0.14,
        closePeriod: 0.28,
        closeBounce: 0.04,
        lead: MENU.lead,
        follow: MENU.follow,
        round: 0.34,
        roundFrom: MENU.roundFrom,
        roundUntil: MENU.roundUntil,
        contentBlur: 4,
        maxDurationMs: 760,
      }
  }
}

export interface CrystalMenuGrowTarget {
  expanded: boolean
  isNotch: boolean
  mode: MotionMode
  collapsedWidth: number
  collapsedHeight: number
  collapsedRadius: number
  expandedWidth: number
  expandedHeight: number
  expandedRadius: number
  panelEl: HTMLElement
  capsuleTextEl: HTMLElement | null
  chromeEl: HTMLElement | null
  contentEl: HTMLElement | null
  railEl?: HTMLElement | null
  onFrame?: () => void
  onComplete: () => void
}

export interface CrystalMenuGrowController {
  /** 启动或平滑打断反向一次单轮廓单弹簧倾泻生长/收拢。 */
  transitionTo: (target: CrystalMenuGrowTarget) => void
  /** 在单弹簧生长/收拢进行中无缝更新目标展开尺寸（供内容测量回调使用，绝不截断弹簧）。 */
  updateTargetSize: (expandedWidth: number, expandedHeight: number, expandedRadius?: number) => void
  /** 立即停止动画并清理内联临时滤镜。 */
  stop: () => void
  /** 当前单弹簧是否正在运动。 */
  isActive: () => boolean
  /** 当前单弹簧目标方向（true = 展开中，false = 收起中）。 */
  isExpanding: () => boolean
}

/** 创建流晶一体形态（floating / notch）的 `GlassMenu(grow)` 单轮廓单弹簧控制器。 */
export function createCrystalMenuGrowController(): CrystalMenuGrowController {
  const spring: Spring = { x: 0, v: 0 }
  let active = false
  let goal = 0
  let contentOut = 0
  let cancelDrive: (() => void) | null = null
  let watchdogTimer: ReturnType<typeof setTimeout> | undefined
  let rafId = 0
  let lastTime = 0
  let lastTickAt = 0
  let startedAt = 0
  let currentTarget: CrystalMenuGrowTarget | null = null

  const clearTempStyles = (t: CrystalMenuGrowTarget) => {
    t.panelEl.classList.remove('is-crystal-grow-animating')
    if (t.capsuleTextEl) {
      t.capsuleTextEl.style.filter = ''
    }
    if (t.chromeEl) {
      t.chromeEl.style.filter = ''
    }
    if (t.contentEl) {
      t.contentEl.style.filter = ''
    }
    if (t.railEl) {
      t.railEl.style.filter = ''
    }
  }

  const cancelLoop = () => {
    cancelDrive?.()
    cancelDrive = null
    if (watchdogTimer !== undefined) {
      clearTimeout(watchdogTimer)
      watchdogTimer = undefined
    }
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  const startFallbackRaf = () => {
    if (rafId || !active || !currentTarget) return
    cancelDrive?.()
    cancelDrive = null
    lastTime = performance.now()
    const tick = (now: number) => {
      rafId = 0
      if (!active || !currentTarget) return
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.04)
      lastTime = now
      lastTickAt = now
      if (applyFrame(currentTarget, dt, now)) {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)
  }

  const finishFrame = (t: CrystalMenuGrowTarget) => {
    spring.x = goal
    spring.v = 0
    contentOut = goal
    t.panelEl.style.width = `${(goal === 1 ? t.expandedWidth : t.collapsedWidth).toFixed(0)}px`
    t.panelEl.style.height = `${(goal === 1 ? t.expandedHeight : t.collapsedHeight).toFixed(0)}px`
    t.panelEl.style.borderRadius = t.isNotch ? '0px' : `${(goal === 1 ? t.expandedRadius : t.collapsedRadius).toFixed(0)}px`
    if (t.capsuleTextEl) {
      t.capsuleTextEl.style.opacity = goal === 1 ? '0' : '1'
      t.capsuleTextEl.style.filter = ''
    }
    if (t.chromeEl) {
      t.chromeEl.style.opacity = goal === 1 ? '1' : '0'
      t.chromeEl.style.filter = ''
    }
    if (t.contentEl) {
      t.contentEl.style.opacity = goal === 1 ? '1' : '0'
      t.contentEl.style.filter = ''
    }
    if (t.railEl) {
      t.railEl.style.opacity = goal === 1 ? '' : '0'
      t.railEl.style.filter = ''
    }
    t.onFrame?.()
    clearTempStyles(t)
    active = false
    cancelLoop()
    const done = t.onComplete
    currentTarget = null
    done()
  }

  const applyFrame = (t: CrystalMenuGrowTarget, dt: number, now: number): boolean => {
    const cfg = resolveCrystalMenuGrowParams(t.mode)
    const spec =
      goal === 1
        ? { omega: (2 * Math.PI) / Math.max(cfg.openPeriod, 0.05), zeta: 1 - clamp(cfg.openBounce, 0, 0.92) }
        : { omega: (2 * Math.PI) / Math.max(cfg.closePeriod, 0.05), zeta: 1 - clamp(cfg.closeBounce, 0, 0.92) }

    const stillMoving = stepSpring(spring, goal, spec, dt)
    const p = spring.x
    const far = clamp(p)

    // 展开期纵向领先倾泻、横向跟进（rail 竖轨布局加快横向起步，确保左轨在第 1~2 帧即进入可视壳体）；
    // 收起期采用对称上提曲线（高度率先收回、宽度柔和跟进），彻底消除“宽度先缩而高度拖着纯白肚皮”。
    let py: number
    let px: number
    if (goal === 1) {
      py = p >= 1 ? p : 1 - (1 - Math.max(p, 0)) ** cfg.lead
      px =
        p >= 1
          ? p
          : t.railEl
            ? 1 - (1 - Math.max(p, 0)) ** 1.18
            : Math.max(p, 0) ** cfg.follow
    } else {
      const clampedP = Math.max(p, 0)
      py = clampedP ** Math.min(1.5, Math.max(1.35, cfg.lead * 0.85))
      px = clampedP ** 0.92
    }

    const w = Math.max(24, lerp(t.collapsedWidth, t.expandedWidth, px))
    const h = Math.max(16, lerp(t.collapsedHeight, t.expandedHeight, py))
    const extraH = Math.max(0, h - t.collapsedHeight)

    const half = Math.min(w, h) / 2
    const ownR = lerp(t.collapsedRadius, Math.min(t.expandedRadius, half), far)
    // 将液滴过渡圆角收敛在 34px 以内，保留液态温润感且绝不裁切展开角落按钮
    const liquidR = Math.min(half, Math.max(ownR, Math.min(34, 2 * cfg.round * half)))
    const r = t.isNotch
      ? 0
      : Math.min(half, lerp(ownR, liquidR, 1 - smooth(cfg.roundFrom, Math.max(cfg.roundUntil, cfg.roundFrom + 0.01), far)))

    t.panelEl.style.width = `${w.toFixed(2)}px`
    t.panelEl.style.height = `${h.toFixed(2)}px`
    t.panelEl.style.borderRadius = t.isNotch ? '0px' : `${r.toFixed(2)}px`

    // 胶囊文字单一几何状态机：
    // - 展开起步（far: 0→0.14）快速让位；
    // - 收起期间在 extraH 54px→12px 区间平滑淡入并在 extraH<=12px 达 1.0，与内容退场（40px→8px）无死区交叉衔接，
    //   彻底消除 height=55~70px（125~187ms）时的无字浅白盒与无字白条。
    if (t.capsuleTextEl) {
      const capOpacity =
        goal === 1
          ? clamp(1 - smooth(0.0, 0.14, far))
          : clamp(1 - smooth(12, 54, extraH))
      const capBlur = Math.min(2.0, MENU.labelBlur * 0.5) * (1 - capOpacity)
      t.capsuleTextEl.style.opacity = capOpacity.toFixed(3)
      t.capsuleTextEl.style.filter = capBlur >= 0.35 ? `blur(${capBlur.toFixed(2)}px)` : ''
    }

    // 核心视觉铁律：只要壳体仍明显高于收起胶囊，展开内容绝不允许变透明留下纯白空板。
    // - 展开（goal=1）：从起步即以 0.50 起显，在 far 0→0.26 内迅速清晰至 1.0（外壳自带圆角+overflow:hidden自然裁切）；
    // - 收起（goal=0）：严格锁定 extraH：当 extraH >= 40px 时保持 1.0→0.68 高可见度随壳体收拢，
    //   在 extraH 40px→8px 区间平滑淡出至 0，与 54px→12px 淡入的收起胶囊形成无空窗交叉淡化。
    const openFollows = 0.5 + 0.5 * smooth(0.0, 0.26, far)
    const closeFollows =
      extraH >= 40
        ? 0.68 + 0.32 * smooth(40, 200, extraH)
        : 0.68 * smooth(8, 40, extraH)
    contentOut = goal === 0 ? closeFollows : openFollows
    const blurScale = Math.min(1.8, cfg.contentBlur * 0.45)
    const contentBlur = contentOut > 0 && contentOut < 0.995 ? blurScale * (1 - contentOut) : 0
    const blurCss = contentBlur >= 0.5 ? `blur(${contentBlur.toFixed(1)}px)` : ''

    const chromeNested = Boolean(t.contentEl && t.chromeEl && t.contentEl.contains(t.chromeEl))
    const railNested = Boolean(t.contentEl && t.railEl && t.contentEl.contains(t.railEl))

    if (t.chromeEl) {
      t.chromeEl.style.opacity = chromeNested ? '' : contentOut.toFixed(3)
      t.chromeEl.style.filter = chromeNested ? '' : blurCss
    }
    if (t.contentEl) {
      t.contentEl.style.opacity = contentOut.toFixed(3)
      t.contentEl.style.filter = blurCss
    }
    if (t.railEl) {
      t.railEl.style.opacity = railNested ? '' : contentOut.toFixed(3)
      t.railEl.style.filter = railNested ? '' : blurCss
    }

    t.onFrame?.()

    // 收拢与展开归位判据（含硬上限超时兜底，确保绝不卡死在过渡态）
    const timedOut = now - startedAt >= cfg.maxDurationMs
    const landedClose = goal === 0 && spring.x <= 0.016 && Math.abs(spring.v) <= 0.2
    const landedOpen =
      goal === 1 && (!stillMoving || (Math.abs(spring.x - 1) < 0.015 && Math.abs(spring.v) < 0.18))
    if (timedOut || landedClose || landedOpen) {
      finishFrame(t)
      return false
    }

    return true
  }

  function transitionTo(target: CrystalMenuGrowTarget): void {
    const prevTarget = currentTarget
    currentTarget = target
    const nextGoal = target.expanded ? 1 : 0
    if (!active) {
      // 从当前静止态启动（若此前未在运动，初值按反向起点初始化）
      spring.x = nextGoal === 1 ? 0 : 1
      spring.v = 0
      contentOut = spring.x
    } else if (prevTarget && prevTarget.panelEl !== target.panelEl) {
      clearTempStyles(prevTarget)
    }
    goal = nextGoal
    active = true
    startedAt = performance.now()
    target.panelEl.classList.add('is-crystal-grow-animating')
    cancelLoop()

    // 同步首帧立即将展开内容置为 0.50 起显态（绝不置 0 导致首帧拍出纯白空板）
    if (nextGoal === 1 && spring.x <= 0.001) {
      contentOut = 0.5
      const chromeNested = Boolean(target.contentEl && target.chromeEl && target.contentEl.contains(target.chromeEl))
      const railNested = Boolean(target.contentEl && target.railEl && target.contentEl.contains(target.railEl))
      if (target.chromeEl) target.chromeEl.style.opacity = chromeNested ? '' : '0.5'
      if (target.contentEl) target.contentEl.style.opacity = '0.5'
      if (target.railEl) target.railEl.style.opacity = railNested ? '' : '0.5'
    }

    // 优先挂入 engine.drive，在 WebGL2 LiquidGlassCard 同帧绘制前更新 DOM 几何（彻底消除 1 帧滞后透明边）；
    // 同时挂接 64ms 看门狗：若引擎因休眠/遮挡/上下文丢失未按时步进，立即无缝切回原生 rAF，绝不卡死。
    const engine = !isGlassPaused() && !document.hidden ? getGlassEngine() : null
    if (engine) {
      lastTickAt = startedAt
      cancelDrive = engine.drive((dt) => {
        if (!active || !currentTarget) return false
        const now = performance.now()
        lastTickAt = now
        return applyFrame(currentTarget, Math.min(Math.max(dt, 0.001), 0.04), now)
      })
      engine.wake()
      watchdogTimer = setTimeout(() => {
        watchdogTimer = undefined
        if (active && currentTarget && lastTickAt === startedAt) {
          startFallbackRaf()
        }
      }, 64)
      return
    }

    startFallbackRaf()
  }

  function updateTargetSize(expandedWidth: number, expandedHeight: number, expandedRadius?: number): void {
    if (!active || !currentTarget) return
    currentTarget.expandedWidth = expandedWidth
    currentTarget.expandedHeight = expandedHeight
    if (typeof expandedRadius === 'number' && Number.isFinite(expandedRadius)) {
      currentTarget.expandedRadius = currentTarget.isNotch ? 0 : expandedRadius
    }
  }

  function stop(): void {
    cancelLoop()
    if (currentTarget) {
      clearTempStyles(currentTarget)
    }
    active = false
    spring.v = 0
    currentTarget = null
  }

  return {
    transitionTo,
    updateTargetSize,
    stop,
    isActive: () => active,
    isExpanding: () => active && goal === 1,
  }
}
