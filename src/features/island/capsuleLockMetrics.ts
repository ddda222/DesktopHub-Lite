/**
 * 收起态统一静态锁宽度量（纯函数，无 DOM / 宿主耦合，供布局与单测共用）。
 *
 * 设计约束：
 * - 依据用户启用的静态模块配置（天气、时钟、全部已启用遥测项、FlClash 分流槽位、
 *   状态微图标槽位、外设电量条槽位）一次性算出舒适锁宽，不再按动态内容长短伸缩；
 * - 彻底解除旧版 `<= 504px` 强行裁掉 RAM 的死上限，任何已启用信息项在收起态均 100% 全量展示；
 * - 任意实时数值跳变、域名长短/有无变化、提醒图标显隐、瞬态回执切换下宽度差均为 0px；
 * - 展开态内壳宽保证 `capsuleExpandedInner >= collapsedWidth`，收起 → 展开永不反向缩窄。
 */

/** 灵动岛外壳形态（决定左右耳翼弧形安全内边距）。 */
export type CapsuleShellShape = 'floating' | 'notch'

/** 遥测图形样式（与 telemetryReadout.ts 同源）。 */
export type CapsuleLockTelemetryStyle =
  | 'text'
  | 'bar'
  | 'ring'
  | 'pulse'
  | 'wave'
  | 'dots'
  | 'gauge'
  | 'tick'

/** 收起态静态锁宽配置（仅包含用户静态偏好/能力开关，严禁传入实时数值或文本）。 */
export interface CapsuleLockConfig {
  /** 外壳形态（决定耳翼安全内边距）。 */
  shape?: CapsuleShellShape
  /** 是否启用收起态天气。 */
  hasWeather?: boolean
  /** 是否启用收起态时钟。 */
  hasClock?: boolean
  /** 是否启用会议/录屏隐身状态微指示。 */
  hasMeetingMode?: boolean
  /** 是否启用遥测显示（smart / always 模式下预留全部已勾选指标）。 */
  telemetryEnabled?: boolean
  telemetryNet?: boolean
  telemetryCpu?: boolean
  telemetryGpu?: boolean
  telemetryMemory?: boolean
  telemetryStyle?: CapsuleLockTelemetryStyle
  /** 是否启用 FlClash 当前站点分流槽位（启用日常生命感时恒定预留）。 */
  reserveSiteChip?: boolean
  /** 是否预留 Orca 机器人微图标槽位。 */
  reserveOrcaBot?: boolean
  /** 是否预留微信提醒微图标槽位。 */
  reserveWechat?: boolean
  /** 是否预留普通邮件提醒微图标槽位。 */
  reserveMail?: boolean
  /** 启用外设电量时的固定槽位数（默认启用时预留 2 槽，避免插拔/休眠引起横跳）。 */
  peripheralSlotCount?: number
}

/** 全主题紧凑工作台展开基准宽（100% 缩放下外框 528px，内壳 504px）。 */
export const DESK_EXPANDED_BASE_WIDTH = 528

/** 收起态 100% 缩放下最小基础锁宽基准。 */
export const CAPSULE_LOCK_BASE_WIDTH = 484

/** 三段式收起态左/中/右分区之间的最小安全间距（CSS px）。 */
export const CAPSULE_ZONE_GAP = 8

/** floating 形态左右水平安全内边距（.capsule-bar 12*2 + .capsule 4*2）。 */
export const CAPSULE_FLOATING_HORIZONTAL_INSET = 32

/** notch 形态在耳翼内缩之外的左右水平安全内边距（.capsule-bar 14*2 + .capsule 4*2）。 */
export const CAPSULE_NOTCH_HORIZONTAL_INSET = 36

/** 各变体收起态最小基准锁宽（scale=1 逻辑像素）。 */
export const CAPSULE_LOCK_BY_VARIANT: Readonly<Record<string, number>> = {
  standard: CAPSULE_LOCK_BASE_WIDTH,
  telemetry: 488,
  mecha: 488,
  pixel: 488,
  blueprint: 488,
  neon: 488
}

/**
 * 收起态刚性像素度量表（与 telemetryReadout.ts 及 island-subcomponents.css 100% 同源）：
 * 所有模块内部紧密左贴、外槽宽度刚性锁死，数值变化时余量留在槽尾而不撕裂内部间距。
 */
export const CAPSULE_RIGID_METRICS = {
  weatherWidth: 38,
  clockWidth: 32,
  leftInnerGap: 4,
  clockSepWidth: 5, // 4px 间距 + 1px 竖线
  telemetrySegGap: 5,
  netSlotWidth: 53,
  netVerboseSlotWidth: 76,
  percentSlotBase: {
    cpu: 44,
    gpu: 45,
    memory: 46
  },
  graphicExtra: {
    text: 0,
    dots: 12,
    ring: 12,
    pulse: 12,
    bar: 16,
    gauge: 18,
    wave: 20,
    tick: 26
  },
  siteChipWidth: 100,
  wechatIconWidth: 16,
  mailIconWidth: 16,
  orcaIconWidth: 18,
  meetingIconWidth: 18,
  statusIconGap: 3,
  rightItemGap: 4,
  peripheralItemWidth: 43,
  peripheralStripPadX2: 10,
  peripheralDividerSlot: 6,
  subpixelGuard: 4
} as const

/** 按变体返回左区额外装饰徽标占用宽度（standard 为 0）。 */
function variantLeftDecorWidth(variant: string): number {
  if (variant === 'mecha') return 40 + CAPSULE_RIGID_METRICS.leftInnerGap
  if (variant === 'pixel') return 28 + CAPSULE_RIGID_METRICS.leftInnerGap
  if (variant === 'blueprint') return 42 + CAPSULE_RIGID_METRICS.leftInnerGap
  if (variant === 'neon') return 44 + CAPSULE_RIGID_METRICS.leftInnerGap
  return 0
}

/** 计算单个遥测项的刚性固定槽宽（CSS 逻辑 px）。 */
export function capsuleTelemetrySlotWidth(
  metric: 'net' | 'cpu' | 'gpu' | 'memory',
  styleMode: CapsuleLockTelemetryStyle = 'bar',
  verboseNet = false
): number {
  if (metric === 'net') {
    return verboseNet
      ? CAPSULE_RIGID_METRICS.netVerboseSlotWidth
      : CAPSULE_RIGID_METRICS.netSlotWidth
  }
  const base = CAPSULE_RIGID_METRICS.percentSlotBase[metric]
  const extra = CAPSULE_RIGID_METRICS.graphicExtra[styleMode] ?? CAPSULE_RIGID_METRICS.graphicExtra.bar
  return base + extra
}

/** 计算统一紧凑外设电量条宽度（CSS 逻辑 px）。 */
export function capsulePeripheralStripWidth(count: number): number {
  const safe = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
  if (safe === 0) return 0
  return (
    CAPSULE_RIGID_METRICS.peripheralStripPadX2 +
    safe * CAPSULE_RIGID_METRICS.peripheralItemWidth +
    (safe - 1) * CAPSULE_RIGID_METRICS.peripheralDividerSlot
  )
}

/** 计算扣除壳体左右耳翼与安全内边距后的收起态可用净宽（CSS px）。 */
export function computeCapsuleSafeContentWidth(
  capsuleWidth: number,
  shape: CapsuleShellShape = 'floating'
): number {
  if (!Number.isFinite(capsuleWidth) || capsuleWidth <= 0) return 0
  const inset =
    shape === 'floating' ? CAPSULE_FLOATING_HORIZONTAL_INSET : CAPSULE_NOTCH_HORIZONTAL_INSET
  return Math.max(0, Math.floor(capsuleWidth - inset))
}

function normalizeScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

function floorEvenPx(value: number): number {
  return Math.floor(value / 2) * 2
}

function ceilEvenPx(value: number): number {
  return Math.ceil(value / 2) * 2
}

function roundEvenPx(value: number): number {
  return Math.round(value / 2) * 2
}

/** 计算当前静态配置下收起态所需的全量逻辑宽（向上取偶像素，确保不裁任何已启用信息项）。 */
export function computeStaticCapsuleLogicalWidth(
  config: CapsuleLockConfig,
  variant = 'standard'
): number {
  const m = CAPSULE_RIGID_METRICS
  const shape = config.shape ?? 'floating'
  const inset = shape === 'floating' ? CAPSULE_FLOATING_HORIZONTAL_INSET : CAPSULE_NOTCH_HORIZONTAL_INSET
  const minFloor = CAPSULE_LOCK_BY_VARIANT[variant] ?? CAPSULE_LOCK_BASE_WIDTH

  // 左区：天气 + 时钟 + 会议模式微指示（已彻底移除收起态音乐播放声波图标预留）
  const leftParts: number[] = []
  if (config.hasMeetingMode) leftParts.push(m.meetingIconWidth)
  if (config.hasWeather) leftParts.push(m.weatherWidth)
  if (config.hasClock) leftParts.push(m.clockWidth)
  const leftBase = leftParts.length
    ? leftParts.reduce((acc, w) => acc + w, 0) + (leftParts.length - 1) * m.leftInnerGap
    : 0

  // 中区：全部已启用遥测项刚性槽宽总和
  const styleMode = config.telemetryStyle ?? 'bar'
  const enabledMetrics: Array<'net' | 'cpu' | 'gpu' | 'memory'> = []
  if (config.telemetryEnabled !== false) {
    if (config.telemetryNet) enabledMetrics.push('net')
    if (config.telemetryCpu) enabledMetrics.push('cpu')
    if (config.telemetryGpu) enabledMetrics.push('gpu')
    if (config.telemetryMemory) enabledMetrics.push('memory')
  }
  const verboseNet = enabledMetrics.length === 1 && enabledMetrics[0] === 'net'
  const centerWidth = enabledMetrics.length
    ? enabledMetrics.reduce(
        (acc, metric) => acc + capsuleTelemetrySlotWidth(metric, styleMode, verboseNet),
        0
      ) +
      (enabledMetrics.length - 1) * m.telemetrySegGap
    : 0

  const leftWidth = leftBase > 0 ? leftBase + (centerWidth > 0 ? m.clockSepWidth : 0) : 0

  // 右区：状态微图标组 + FlClash 固定槽位 + 外设电量条
  const statusIcons: number[] = []
  if (config.reserveWechat) statusIcons.push(m.wechatIconWidth)
  if (config.reserveMail) statusIcons.push(m.mailIconWidth)
  if (config.reserveOrcaBot) statusIcons.push(m.orcaIconWidth)
  const statusWidth = statusIcons.length
    ? statusIcons.reduce((acc, w) => acc + w, 0) + (statusIcons.length - 1) * m.statusIconGap
    : 0

  const rightParts: number[] = []
  if (statusWidth > 0) rightParts.push(statusWidth)
  if (config.reserveSiteChip) rightParts.push(m.siteChipWidth)
  const periphWidth = capsulePeripheralStripWidth(config.peripheralSlotCount ?? 0)
  if (periphWidth > 0) rightParts.push(periphWidth)
  const rightWidth = rightParts.length
    ? rightParts.reduce((acc, w) => acc + w, 0) + (rightParts.length - 1) * m.rightItemGap
    : 0

  const activeZones = Number(leftWidth > 0) + Number(centerWidth > 0) + Number(rightWidth > 0)
  const interZoneGaps = Math.max(0, activeZones - 1) * CAPSULE_ZONE_GAP
  const decorLeft = variantLeftDecorWidth(variant)

  const totalLogical = inset + decorLeft + leftWidth + centerWidth + rightWidth + interZoneGaps + m.subpixelGuard
  return ceilEvenPx(Math.max(minFloor, totalLogical))
}

/** 计算展开态外框宽度（保证至少能完整容纳收起态锁宽 + 24px 壳边差，绝不反向缩窄）。 */
export function capsuleExpandedWidth(
  scale: number,
  availableWidth = 1920,
  collapsedWidth = 0
): number {
  const s = normalizeScale(scale)
  const avail = Number.isFinite(availableWidth) && availableWidth > 0 ? availableWidth : 1920
  const maxAvail = Math.max(280, Math.floor((avail - 24) / 2) * 2)
  const collapsedFloor = collapsedWidth > 0 ? ceilEvenPx(collapsedWidth + 24) : 0
  const target = Math.max(roundEvenPx(DESK_EXPANDED_BASE_WIDTH * s), collapsedFloor)
  return Math.max(280, Math.min(target, maxAvail))
}

/** 与 useIslandLayout 展开态一致的展开内壳宽度（可传入当前收起锁宽保证 >= collapsedWidth）。 */
export function capsuleExpandedInner(
  scale: number,
  availableWidth = 1920,
  collapsedWidth = 0
): number {
  return Math.max(0, capsuleExpandedWidth(scale, availableWidth, collapsedWidth) - 24)
}

/**
 * 计算收起态固定锁宽：
 * - 传入 `config` 时按全部已启用模块刚性宽求和，彻底解除旧版 504px 死上限，确保零隐藏零抖动；
 * - 未传 `config` 时沿用变体最小锁宽基准，兼容既有调用方；
 * - 用 `ceilEvenPx` 向上对齐偶数像素，保证 75%–125% 全缩放档 `locked / scale >= logicalBase`；
 * - 仅受屏幕可用宽上限约束（`min(avail - 24, avail * 0.75)`），避免极端小屏撑爆显示器。
 */
export function capsuleLockedWidth(
  variant: string,
  scale: number,
  menuFloor = 0,
  availableWidth = Infinity,
  config?: CapsuleLockConfig
): number {
  const s = normalizeScale(scale)
  const lockBase = config
    ? computeStaticCapsuleLogicalWidth(config, variant)
    : (CAPSULE_LOCK_BY_VARIANT[variant] ?? CAPSULE_LOCK_BASE_WIDTH)
  const floor = Number.isFinite(menuFloor) && menuFloor > 0 ? menuFloor : 0
  const desired = ceilEvenPx(Math.max(lockBase * s, floor))
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) {
    return desired
  }
  const screenCap = floorEvenPx(Math.min(availableWidth - 24, availableWidth * 0.75))
  if (screenCap < 140) return desired
  return Math.max(2, Math.min(desired, screenCap))
}
