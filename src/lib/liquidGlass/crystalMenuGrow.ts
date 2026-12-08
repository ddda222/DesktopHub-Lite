/**
 * 流晶主题一体形态（floating / notch）专属的官网 `GlassMenu`（`opening: 'grow'`）单轮廓单弹簧倾泻生长物理控制器。
 *
 * 物理公式与默认常数 100% 忠实移植自官网 `engine.ts` (`MENU`, `QUICK.menu`, `stepSpring`) 与 `glass-popup.tsx` (`opening: 'grow'`)：
 * - 单弹簧 `open: Spring` 驱动展开（0→1）与收起（1→0），半途中止/反向时保留当前位移与速度无缝掉头；
 * - 向下倾泻领先边公式：纵向 `py = p >= 1 ? p : 1 - (1 - max(p, 0))^lead`，横向 `px = p >= 1 ? p : max(p, 0)^follow`；
 * - 液态动态圆角：`round = min(half, max(own, 2 * MENU.round * half))`，展开前半程维持液滴饱满圆角，末段收敛为面板精准圆角；
 * - 胶囊文案在 `MENU.labelFrom..labelTo` 柔焦淡出，展开内容在 `MENU.contentFrom..contentTo` 顺着玻璃容器由轻微模糊对焦显现，
 *   收起时内容在 `MENU.closeFade` 内率先干净淡出，杜绝内容溢出与双壳重影。
 */
import { MENU, QUICK, clamp, getGlassEngine, lerp, smooth, stepSpring, type Spring } from './vendor/engine'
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
}

/** 根据用户选择的「动效节奏」映射官网 `MENU` / `QUICK.menu` 解析弹簧参数，保证节奏切换清晰可感。 */
export function resolveCrystalMenuGrowParams(mode: MotionMode): CrystalGrowParams {
  switch (mode) {
    case 'bounce':
      // 果冻弹簧：还原官网原味慢弹倾泻并略增过冲弹性
      return {
        openPeriod: MENU.open * 0.92,
        openBounce: 0.28,
        closePeriod: MENU.close * 0.88,
        closeBounce: 0.14,
        lead: MENU.lead,
        follow: MENU.follow,
        round: MENU.round,
        roundFrom: MENU.roundFrom,
        roundUntil: MENU.roundUntil,
        contentBlur: MENU.contentBlur,
      }
    case 'sweep':
      // 粘液蠕虫：更强的纵横错峰倾泻与温润液滴大圆角
      return {
        openPeriod: MENU.open * 0.86,
        openBounce: 0.22,
        closePeriod: MENU.close * 0.9,
        closeBounce: 0.1,
        lead: 2.05,
        follow: 1.75,
        round: 0.42,
        roundFrom: 0.42,
        roundUntil: 0.86,
        contentBlur: MENU.contentBlur,
      }
    case 'focus':
      // 景深聚拢：严格采用官网 QUICK.menu 极速节奏（open 0.40s / close 0.27s）+ 光学微焦显现
      return {
        openPeriod: QUICK.menu.open,
        openBounce: 0.12,
        closePeriod: QUICK.menu.close,
        closeBounce: 0.05,
        lead: 1.45,
        follow: 1.3,
        round: MENU.round,
        roundFrom: MENU.roundFrom,
        roundUntil: MENU.roundUntil,
        contentBlur: 7,
      }
    case 'glide':
    default:
      // 丝滑流体：轻快清透倾泻（介于官网 default 与 quick 之间，干脆又保留完整液态流动感）
      return {
        openPeriod: 0.62,
        openBounce: MENU.openBounce,
        closePeriod: 0.38,
        closeBounce: MENU.closeBounce,
        lead: MENU.lead,
        follow: MENU.follow,
        round: MENU.round,
        roundFrom: MENU.roundFrom,
        roundUntil: MENU.roundUntil,
        contentBlur: 4.5,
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
  onFrame?: () => void
  onComplete: () => void
}

export interface CrystalMenuGrowController {
  /** 启动或平滑打断反向一次单轮廓单弹簧倾泻生长/收拢。 */
  transitionTo: (target: CrystalMenuGrowTarget) => void
  /** 立即停止动画并清理内联临时滤镜。 */
  stop: () => void
  /** 当前单弹簧是否正在运动。 */
  isActive: () => boolean
}

/** 创建流晶一体形态（floating / notch）的 `GlassMenu(grow)` 单轮廓单弹簧控制器。 */
export function createCrystalMenuGrowController(): CrystalMenuGrowController {
  const spring: Spring = { x: 0, v: 0 }
  let active = false
  let goal = 0
  let contentOut = 0
  let cancelDrive: (() => void) | null = null
  let fallbackRaf = 0
  let lastTime = 0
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
  }

  const cancelLoop = () => {
    cancelDrive?.()
    cancelDrive = null
    if (fallbackRaf) {
      cancelAnimationFrame(fallbackRaf)
      fallbackRaf = 0
    }
  }

  const applyFrame = (t: CrystalMenuGrowTarget, dt: number): boolean => {
    const cfg = resolveCrystalMenuGrowParams(t.mode)
    const spec =
      goal === 1
        ? { omega: (2 * Math.PI) / Math.max(cfg.openPeriod, 0.05), zeta: 1 - clamp(cfg.openBounce, 0, 0.92) }
        : { omega: (2 * Math.PI) / Math.max(cfg.closePeriod, 0.05), zeta: 1 - clamp(cfg.closeBounce, 0, 0.92) }

    const stillMoving = stepSpring(spring, goal, spec, dt)
    const p = spring.x
    const far = clamp(p)

    // 官网 glass-popup.tsx:677-689 单轮廓倾泻生长方程（纵向领先、横向跟进，p >= 1 时保留弹簧柔和过冲）
    const ease = (leads: boolean) =>
      p >= 1 ? p : leads ? 1 - (1 - Math.max(p, 0)) ** cfg.lead : Math.max(p, 0) ** cfg.follow
    const py = ease(true)
    const px = ease(false)

    const w = Math.max(24, lerp(t.collapsedWidth, t.expandedWidth, px))
    const h = Math.max(16, lerp(t.collapsedHeight, t.expandedHeight, py))

    const half = Math.min(w, h) / 2
    const ownR = lerp(t.collapsedRadius, Math.min(t.expandedRadius, half), far)
    const liquidR = Math.min(half, Math.max(ownR, 2 * cfg.round * half))
    const r = t.isNotch
      ? 0
      : Math.min(half, lerp(ownR, liquidR, 1 - smooth(cfg.roundFrom, Math.max(cfg.roundUntil, cfg.roundFrom + 0.01), far)))

    t.panelEl.style.width = `${w.toFixed(2)}px`
    t.panelEl.style.height = `${h.toFixed(2)}px`
    t.panelEl.style.borderRadius = t.isNotch ? '0px' : `${r.toFixed(2)}px`

    // 胶囊文字按官网 MENU.labelFrom..labelTo 柔焦淡出/归位
    if (t.capsuleTextEl) {
      const away = smooth(MENU.labelFrom, Math.max(MENU.labelTo, MENU.labelFrom + 0.01), far)
      const capOpacity = clamp(1 - away)
      const capBlur = MENU.labelBlur * away
      t.capsuleTextEl.style.opacity = capOpacity.toFixed(3)
      t.capsuleTextEl.style.filter = capBlur >= 0.35 ? `blur(${capBlur.toFixed(2)}px)` : ''
    }

    // 内容容器按官网 MENU.contentFrom..contentTo 顺着玻璃容器展开显现；收起按 MENU.closeFade (0.12s) 率先淡出
    const follows = smooth(MENU.contentFrom, Math.max(MENU.contentTo, MENU.contentFrom + 0.01), far)
    contentOut = goal === 0 ? Math.min(follows, Math.max(0, contentOut - dt / Math.max(MENU.closeFade, 0.01))) : follows
    const contentBlur = contentOut > 0 && contentOut < 0.995 ? cfg.contentBlur * (1 - contentOut) : 0
    const blurCss = contentBlur >= 0.6 ? `blur(${contentBlur.toFixed(1)}px)` : ''

    if (t.chromeEl) {
      t.chromeEl.style.opacity = contentOut.toFixed(3)
      t.chromeEl.style.filter = blurCss
    }
    if (t.contentEl) {
      t.contentEl.style.opacity = contentOut.toFixed(3)
      t.contentEl.style.filter = blurCss
    }

    t.onFrame?.()

    // 收拢与展开归位判据（严格对齐 glass-popup.tsx:1071，同时避免展开尾段亚像素久拖）
    const landedClose = goal === 0 && spring.x <= 0.012 && Math.abs(spring.v) <= 0.15
    const landedOpen =
      goal === 1 && (!stillMoving || (Math.abs(spring.x - 1) < 0.008 && Math.abs(spring.v) < 0.08))
    if (landedClose || landedOpen) {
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
      clearTempStyles(t)
      active = false
      cancelLoop()
      t.onComplete()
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
    target.panelEl.classList.add('is-crystal-grow-animating')
    cancelLoop()

    // 优先挂入 engine.drive，与 WebGL2 LiquidGlassCard 渲染严格同帧执行，杜绝 1 帧滞后
    const engine = getGlassEngine()
    if (engine) {
      cancelDrive = engine.drive((dt) => {
        if (!active || !currentTarget) return false
        return applyFrame(currentTarget, Math.min(dt, 0.05))
      })
      engine.wake()
      return
    }

    // 降级兜底：无 WebGL2 引擎时走原生 rAF
    lastTime = performance.now()
    const tick = (now: number) => {
      fallbackRaf = 0
      if (!active || !currentTarget) return
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.05)
      lastTime = now
      if (applyFrame(currentTarget, dt)) {
        fallbackRaf = requestAnimationFrame(tick)
      }
    }
    fallbackRaf = requestAnimationFrame(tick)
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
    stop,
    isActive: () => active,
  }
}
