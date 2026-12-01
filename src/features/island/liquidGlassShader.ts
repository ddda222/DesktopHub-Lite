/**
 * 灵动岛「液态玻璃（Liquid Glass）」GLSL 光学材质引擎与阻尼涟漪纯逻辑模块。
 *
 * 设计要点：
 * 1. 纯数学与状态管理函数全部可独立导入运行（不依赖浏览器 DOM/WebGL），便于离线单测验证；
 * 2. WebGL2 / WebGL1 片元着色器基于圆角矩形 SDF，仅在边缘 10~16px 过渡带产生柔和透镜折射，
 *    中心文字阅读区折射偏移严格归零（0 扭曲），保证文字 100% 锐利清晰；
 * 3. 最外圈 1.5~3px 折角处施加克制的冷白菲涅尔高光与极轻微色散（UV 偏移 <= 0.0020），
 *    杜绝廉价彩虹光晕；
 * 4. 严格按需驱动渲染循环（shouldRunRenderLoop），静默态立即停帧实现 0% GPU 空转。
 */

import { buildLiquidGlassFallbackGradient, computeLiquidGlassScrimAlpha } from './liquidGlassMath'

/** 最多同时维护的光标光学水波波源数量 */
export const MAX_RIPPLES = 4

/** 涟漪振幅归零裁剪阈值，低于或等于该值时自动剔除并停止重绘 */
export const RIPPLE_AMPLITUDE_EPSILON = 0.002

/** 单个涟漪的完整阻尼衰减周期（毫秒），处于 450~650ms 物理手感光区间 */
export const RIPPLE_DURATION_MS = 560

/** 边缘透镜折射带最小/最大宽度（逻辑像素） */
const EDGE_BAND_MIN_PX = 10
const EDGE_BAND_MAX_PX = 16

/** 指数阻尼系数：在 560ms 周期内平滑单调衰减至阈值以下 */
const RIPPLE_DAMPING_RATE = 4.5

/** 单个光标水波波源状态 */
export interface RippleSource {
  /** 归一化水平坐标 [0..1]（左上角为原点） */
  x: number
  /** 归一化垂直坐标 [0..1]（左上角为原点） */
  y: number
  /** 波源触发时间戳（ms） */
  startMs: number
  /** 初始触发强度 [0.05..1.5] */
  strength: number
  /** 当前实时阻尼振幅 */
  amplitude: number
  /** 当前生命周期归一化进度 [0..1] */
  progress: number
}

/** 涟漪状态容器 */
export interface RippleState {
  sources: RippleSource[]
}

/** 渲染循环启停判定入参 */
export interface RenderLoopParams {
  hasRipples: boolean
  dirtyFrame: boolean
  activeTransition: boolean
  reduced: boolean
}

/** 边缘透镜折射几何参数与采样器 */
export interface EdgeRefractionMetrics {
  width: number
  height: number
  radius: number
  /** 边缘折射带宽度（px），钳位在 10~16px */
  edgeBandPx: number
  /** 边缘最大透镜折射位移（px），中心阅读区严格为 0 */
  maxRefractionPx: number
  /** 外圈菲涅尔高光带宽（px，1.5~3px） */
  fresnelRimPx: number
  /** 中心零扭曲安全区宽度（px） */
  safeCenterWidth: number
  /** 中心零扭曲安全区高度（px） */
  safeCenterHeight: number
  /** 计算局部像素坐标 (x, y) 的边缘折射权重 [0..1]，中心保护区严格返回 0 */
  sampleEdgeWeight: (x: number, y: number) => number
}

/** WebGL 着色器单帧绘制参数 */
export interface LiquidGlassShaderRenderParams {
  width: number
  height: number
  dpr: number
  radius: number
  luma: number
  scrimAlpha: number
  averageRgb: readonly [number, number, number]
  sliceX: number
  sliceY: number
  sliceW: number
  sliceH: number
  hasTexture: boolean
  ripples: readonly RippleSource[]
}

/** WebGL 光学材质引擎实例接口 */
export interface LiquidGlassShaderEngine {
  readonly backend: 'webgl2' | 'webgl1'
  isContextLost: () => boolean
  uploadTexture: (pixels: Uint8ClampedArray, width: number, height: number) => boolean
  clearTexture: () => void
  render: (params: LiquidGlassShaderRenderParams) => boolean
  dispose: () => void
}

/** 创建着色器引擎时的上下文事件回调 */
export interface LiquidGlassShaderEngineOptions {
  onContextLost?: () => void
  onContextRestored?: () => void
}

/** 将有限数值钳位到闭区间，非有限数返回回退值 */
function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  if (value <= min) return min
  if (value >= max) return max
  return value
}

/** 标准 Hermite 平滑阶梯函数 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0
  const t = clampFinite((x - edge0) / (edge1 - edge0), 0, 1, 0)
  return t * t * (3 - 2 * t)
}

/** 计算给定经过时间与初始强度的实时单调阻尼振幅与进度 */
function evaluateRippleAt(
  startMs: number,
  strength: number,
  nowMs: number
): { progress: number; amplitude: number } {
  const safeNow = Number.isFinite(nowMs) ? nowMs : startMs
  const elapsed = Math.max(0, safeNow - startMs)
  const progress = clampFinite(elapsed / RIPPLE_DURATION_MS, 0, 1, 1)
  if (progress >= 1) {
    return { progress: 1, amplitude: 0 }
  }
  // 指数阻尼乘以尾部平滑收敛包络，保证全程严格单调递减并在 560ms 内自然归零
  const exponentialDecay = Math.exp(-RIPPLE_DAMPING_RATE * progress)
  const tailEnvelope = 1 - smoothstep(0.68, 1, progress)
  const amplitude = strength * exponentialDecay * tailEnvelope
  return { progress, amplitude }
}

/** 解析 CSS `rgba(r, g, b, a)` 字符串为归一化 [0..1] RGBA 四元组 */
function parseRgbaColor(cssColor: string, fallback: [number, number, number, number]): [number, number, number, number] {
  const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(cssColor.trim())
  if (!match) return fallback
  const r = clampFinite(Number(match[1]) / 255, 0, 1, fallback[0])
  const g = clampFinite(Number(match[2]) / 255, 0, 1, fallback[1])
  const b = clampFinite(Number(match[3]) / 255, 0, 1, fallback[2])
  const a = match[4] !== undefined ? clampFinite(Number(match[4]), 0, 1, fallback[3]) : 1
  return [r, g, b, a]
}

/** 创建空的阻尼涟漪状态容器 */
export function createRippleState(): RippleState {
  return { sources: [] }
}

/**
 * 推入一个新的光标水波波源。
 *
 * - 当 `reduced === true` 时不记录新波源，直接返回 `false`；
 * - 若当前已有波源达到上限 `MAX_RIPPLES`（4），优先清理已衰减波源，否则覆盖振幅最小（同振幅取最老）的槽位。
 */
export function pushRipple(
  state: RippleState,
  x: number,
  y: number,
  nowMs: number,
  strength = 1,
  reduced = false
): boolean {
  if (reduced) {
    return false
  }
  const safeStrength = clampFinite(strength, 0, 1.5, 1)
  if (safeStrength <= RIPPLE_AMPLITUDE_EPSILON) {
    return false
  }
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0
  const safeX = clampFinite(x, 0, 1, 0.5)
  const safeY = clampFinite(y, 0, 1, 0.5)

  // 先同步并剔除已经自然归零的旧槽位，避免无效占坑
  stepRipples(state, safeNow, false)

  const newSource: RippleSource = {
    x: safeX,
    y: safeY,
    startMs: safeNow,
    strength: safeStrength,
    amplitude: safeStrength,
    progress: 0
  }

  if (state.sources.length < MAX_RIPPLES) {
    state.sources.push(newSource)
    return true
  }

  // 槽位已满：寻找振幅最小（若振幅接近则取触发时间最老）的槽位进行覆盖
  let replaceIndex = 0
  for (let i = 1; i < state.sources.length; i++) {
    const candidate = state.sources[i]!
    const current = state.sources[replaceIndex]!
    if (
      candidate.amplitude < current.amplitude - 1e-6 ||
      (Math.abs(candidate.amplitude - current.amplitude) <= 1e-6 && candidate.startMs < current.startMs)
    ) {
      replaceIndex = i
    }
  }
  state.sources[replaceIndex] = newSource
  return true
}

/**
 * 推进全部水波波源的阻尼衰减状态，并自动剔除振幅 `<= RIPPLE_AMPLITUDE_EPSILON` 的波源。
 *
 * - 当 `reduced === true` 时立刻清空已有波源并返回 `false`；
 * - 返回当前是否仍存在活跃波源。
 */
export function stepRipples(state: RippleState, nowMs: number, reduced = false): boolean {
  if (reduced) {
    state.sources.length = 0
    return false
  }
  if (state.sources.length === 0) {
    return false
  }

  const nextSources: RippleSource[] = []
  for (let i = 0; i < state.sources.length; i++) {
    const source = state.sources[i]!
    const { progress, amplitude } = evaluateRippleAt(source.startMs, source.strength, nowMs)
    if (progress < 1 && amplitude > RIPPLE_AMPLITUDE_EPSILON) {
      source.progress = progress
      source.amplitude = amplitude
      nextSources.push(source)
    }
  }
  state.sources = nextSources
  return nextSources.length > 0
}

/** 判断状态容器中是否仍存在有效未归零的波源 */
export function hasActiveRipples(state: RippleState): boolean {
  for (let i = 0; i < state.sources.length; i++) {
    if (state.sources[i]!.amplitude > RIPPLE_AMPLITUDE_EPSILON) {
      return true
    }
  }
  return false
}

/**
 * 渲染循环按需启停判定：
 * 仅当存在待刷新的脏帧、正在执行的尺寸/状态过渡动画，或在非减弱动效下存在活跃涟漪时返回 `true`；
 * 静默期返回 `false`，确保 0% GPU/CPU 空转。
 */
export function shouldRunRenderLoop(params: RenderLoopParams): boolean {
  return Boolean(params.dirtyFrame || params.activeTransition || (!params.reduced && params.hasRipples))
}

/**
 * 判定液态玻璃光学画布是否处于需要逐帧重绘的活跃过渡期：
 * - 几何尺寸动画 / 页面切换始终属于过渡期；
 * - 方案 A 横向避让仅在「正在滑出」或「正在回弹归位（offsetPx===0 且视觉仍活跃）」两段 180ms 过渡期活跃；
 * - 滑开后停驻在侧边稳态（dodgeSlidingOut=false 且 effectiveDodgeOffsetPx!==0）立即返回 false，保障静默态 0% GPU 空转。
 */
export function isLiquidGlassTransitioning(params: {
  geometryMoving: boolean
  pageSwitching: boolean
  dodgeSlidingOut: boolean
  dodgeVisualActive: boolean
  effectiveDodgeOffsetPx: number
}): boolean {
  const dodgeTransitioning =
    params.dodgeSlidingOut || (params.dodgeVisualActive && params.effectiveDodgeOffsetPx === 0)
  return Boolean(params.geometryMoving || params.pageSwitching || dodgeTransitioning)
}

/**
 * 根据实时渲染尺寸与终态 props 尺寸动态计算背景帧采样切片，
 * 消除展开/收起 250ms 过渡中途的背景短暂拉伸，稳态下与原 slice 100% 一致。
 */
export function resolveEffectiveGlassSlice(params: {
  sliceX: number
  sliceY: number
  sliceW: number
  sliceH: number
  drawnWidth: number
  drawnHeight: number
  targetWidth: number
  targetHeight: number
  anchor?: 'left' | 'center' | 'right'
}): { x: number; y: number; w: number; h: number } {
  const sx = Number.isFinite(params.sliceX) ? Math.max(0, Math.min(0.99, params.sliceX)) : 0
  const sy = Number.isFinite(params.sliceY) ? Math.max(0, Math.min(0.99, params.sliceY)) : 0
  const sw = Number.isFinite(params.sliceW) ? Math.max(0.01, Math.min(1, params.sliceW)) : 1
  const sh = Number.isFinite(params.sliceH) ? Math.max(0.01, Math.min(1, params.sliceH)) : 1
  const scaleW =
    Number.isFinite(params.targetWidth) && params.targetWidth > 0 && Number.isFinite(params.drawnWidth) && params.drawnWidth > 0
      ? Math.max(0.05, Math.min(1.5, params.drawnWidth / params.targetWidth))
      : 1
  const scaleH =
    Number.isFinite(params.targetHeight) && params.targetHeight > 0 && Number.isFinite(params.drawnHeight) && params.drawnHeight > 0
      ? Math.max(0.05, Math.min(1.5, params.drawnHeight / params.targetHeight))
      : 1
  const w = Math.max(0.01, Math.min(1, sw * scaleW))
  const h = Math.max(0.01, Math.min(1, sh * scaleH))
  const deltaW = sw - w
  const rawX =
    params.anchor === 'left'
      ? sx
      : params.anchor === 'right'
        ? sx + deltaW
        : sx + deltaW * 0.5
  return {
    x: Math.max(0, Math.min(1 - w, rawX)),
    y: Math.max(0, Math.min(1 - h, sy)),
    w,
    h
  }
}

/**
 * 计算圆角矩形胶囊/面板的 SDF 边缘透镜折射几何参数。
 *
 * - 边缘过渡带严格钳位在 10~16px 之间；
 * - 中心文字阅读区（距边界 >= edgeBandPx）的折射权重与偏移严格为 0。
 */
export function resolveEdgeRefractionMetrics(
  width: number,
  height: number,
  radius?: number
): EdgeRefractionMetrics {
  const safeW = Number.isFinite(width) && width > 0 ? width : 4
  const safeH = Number.isFinite(height) && height > 0 ? height : 4
  const minDim = Math.min(safeW, safeH)
  const defaultRadius = minDim <= 12 ? minDim * 0.5 : 18
  const baseRadius = typeof radius === 'number' && Number.isFinite(radius) ? Math.max(0, radius) : defaultRadius
  const clampedRadius = Math.min(baseRadius, safeW * 0.5, safeH * 0.5)

  // 边缘透镜过渡带钳位在 10~16px，随面板尺寸在区间内自然微调
  const edgeBandPx = clampFinite(minDim * 0.24, EDGE_BAND_MIN_PX, EDGE_BAND_MAX_PX, EDGE_BAND_MIN_PX)
  // 极细 hairline（minDim < 18）不施加可见折射以免发糊；标准胶囊/展开卡片启用克制透镜折射
  const maxRefractionPx = minDim >= 20 ? clampFinite(edgeBandPx * 0.3, 3, 4.8, 3.6) : 0
  const fresnelRimPx = clampFinite(minDim * 0.06, 1.5, 2.8, 2.2)

  const safeCenterWidth = Math.max(0, safeW - edgeBandPx * 2)
  const safeCenterHeight = Math.max(0, safeH - edgeBandPx * 2)

  const halfW = safeW * 0.5
  const halfH = safeH * 0.5
  const innerHalfW = Math.max(0, halfW - clampedRadius)
  const innerHalfH = Math.max(0, halfH - clampedRadius)

  const sampleEdgeWeight = (x: number, y: number): number => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || maxRefractionPx <= 0) {
      return 0
    }
    const qx = Math.abs(x - halfW) - innerHalfW
    const qy = Math.abs(y - halfH) - innerHalfH
    const outLen = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
    const inDist = Math.min(Math.max(qx, qy), 0)
    const sdf = outLen + inDist - clampedRadius
    const depth = -sdf
    if (depth <= 0 || depth >= edgeBandPx) {
      return 0
    }
    const t = 1 - depth / edgeBandPx
    return t * t
  }

  return {
    width: safeW,
    height: safeH,
    radius: clampedRadius,
    edgeBandPx,
    maxRefractionPx,
    fresnelRimPx,
    safeCenterWidth,
    safeCenterHeight,
    sampleEdgeWeight
  }
}

/** 顶点着色器源码（全屏铺满裁剪空间大三角形，GLSL ES 1.00 / 3.00 各自适配） */
const VERTEX_SHADER_100 = `
attribute vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`

const VERTEX_SHADER_300 = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`

/**
 * 构造片元着色器核心计算体（WebGL1 与 WebGL2 共用同一物理光学公式，保证视觉 100% 一致）。
 */
function buildFragmentShaderSource(isWebGL2: boolean): string {
  const header = isWebGL2
    ? `#version 300 es
precision highp float;
out vec4 outColor;`
    : `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif`

  const sampleTex = isWebGL2 ? 'texture' : 'texture2D'
  const fragOut = isWebGL2 ? 'outColor' : 'gl_FragColor'

  return `${header}

uniform vec2 uBufferSize;
uniform vec2 uSize;
uniform float uRadius;
uniform float uEdgeBand;
uniform float uMaxRefraction;
uniform float uFresnelRim;
uniform float uScrimAlpha;
uniform float uHasTexture;
uniform vec4 uSlice;
uniform vec4 uFallbackTop;
uniform vec4 uFallbackMid;
uniform vec4 uFallbackBottom;
uniform vec4 uRipples[4];
uniform sampler2D uBackdropTex;

// 圆角矩形有向距离场（内部为负，边界为 0，外部为正）
float sdRoundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p - halfSize) - (halfSize - vec2(r));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// 计算圆角矩形指向内部的单位法线
vec2 calcInwardNormal(vec2 p, vec2 halfSize, float r) {
  vec2 rel = p - halfSize;
  vec2 q = abs(rel) - (halfSize - vec2(r));
  vec2 s = vec2(rel.x >= 0.0 ? 1.0 : -1.0, rel.y >= 0.0 ? 1.0 : -1.0);
  vec2 outNormal;
  if (q.x > 0.0 && q.y > 0.0) {
    outNormal = s * normalize(q);
  } else if (q.x > q.y) {
    outNormal = vec2(s.x, 0.0);
  } else {
    outNormal = vec2(0.0, s.y);
  }
  return -outNormal;
}

// 预乘 Alpha 的 Source-Over 混色（与 2D Canvas 分层叠加顺序保持数学一致）
vec4 overPremul(vec4 dst, vec3 srcRgb, float srcAlpha) {
  float a = clamp(srcAlpha, 0.0, 1.0);
  return vec4(srcRgb * a + dst.rgb * (1.0 - a), a + dst.a * (1.0 - a));
}

// 渲染与 buildLiquidGlassFallbackGradient 一致的高透光学渐变基底
vec4 sampleFallbackGradient(vec2 localUv) {
  vec2 gradDir = vec2(0.28, 1.0);
  float proj = dot(localUv, gradDir) / dot(gradDir, gradDir);
  float t = clamp(proj, 0.0, 1.0);
  vec4 c0 = mix(uFallbackTop, uFallbackMid, smoothstep(0.0, 0.52, t));
  vec4 c1 = mix(c0, uFallbackBottom, smoothstep(0.52, 1.0, t));
  return c1;
}

// 按 uSlice 精确采样背后桌面纹理，严格钳位在切片边界内防止 split 模式下缝隙串色
vec4 sampleBackdrop(vec2 localUv) {
  if (uHasTexture < 0.5) {
    return sampleFallbackGradient(localUv);
  }
  vec2 inset = vec2(0.0005);
  vec2 safeMin = uSlice.xy + min(inset, uSlice.zw * 0.25);
  vec2 safeMax = uSlice.xy + uSlice.zw - min(inset, uSlice.zw * 0.25);
  vec2 texUv = clamp(uSlice.xy + clamp(localUv, 0.0, 1.0) * uSlice.zw, safeMin, safeMax);
  return vec4(${sampleTex}(uBackdropTex, texUv).rgb, 1.0);
}

void main() {
  // 统一转换到左上角为原点的逻辑像素与归一化 UV，与 SVG/DOM/切片坐标 1:1 对齐
  vec2 localUv = vec2(
    gl_FragCoord.x / max(uBufferSize.x, 1.0),
    1.0 - gl_FragCoord.y / max(uBufferSize.y, 1.0)
  );
  vec2 safeSize = max(uSize, vec2(1.0));
  vec2 p = localUv * safeSize;
  vec2 halfSize = safeSize * 0.5;
  float r = min(uRadius, min(halfSize.x, halfSize.y));

  float sdf = sdRoundedBox(p, halfSize, r);
  float depth = -sdf;
  vec2 inwardNormal = calcInwardNormal(p, halfSize, r);

  // 1. SDF 边缘透镜折射：仅在 10~16px 边缘带沿法线平缓折射，中心文字阅读区严格为 0（无扭曲）
  float edgeRatio = clamp(1.0 - depth / max(uEdgeBand, 1.0), 0.0, 1.0);
  float edgeWeight = step(0.0, depth) * step(depth, uEdgeBand) * (edgeRatio * edgeRatio);
  vec2 edgeRefractPx = inwardNormal * (edgeWeight * uMaxRefraction);

  // 2. 阻尼光标光学水波涟漪（最多 4 个并发波源）
  vec2 rippleRefractPx = vec2(0.0);
  float rippleGlint = 0.0;
  float maxRippleRadius = clamp(max(safeSize.x, safeSize.y) * 0.52, 72.0, 210.0);
  for (int i = 0; i < 4; i++) {
    vec4 rp = uRipples[i];
    if (rp.w > 0.001) {
      vec2 deltaPx = (localUv - rp.xy) * safeSize;
      float distPx = length(deltaPx);
      vec2 dir = distPx > 0.5 ? (deltaPx / distPx) : vec2(0.0);
      float waveFront = rp.z * maxRippleRadius;
      float ringDist = distPx - waveFront;
      float ringWidth = 22.0 + rp.z * 16.0;
      float env = exp(-(ringDist * ringDist) / (ringWidth * ringWidth));
      float birth = smoothstep(0.0, 0.06, rp.z);
      float wave = sin(ringDist * 0.34) * env * birth * rp.w;
      rippleRefractPx += dir * (wave * 2.4);
      rippleGlint += max(0.0, wave) * env * 0.065;
    }
  }

  vec2 refractedLocalUv = clamp(localUv + (edgeRefractPx + rippleRefractPx) / safeSize, 0.0, 1.0);

  // 3. 最外圈 1.5~3px 极克制微色散（通道偏移 <= 0.0020 UV，绝不向内泛彩光）
  float rimMask = smoothstep(-0.35, 0.35, depth) * (1.0 - smoothstep(1.35, max(uFresnelRim, 1.6), depth));
  vec4 centerSample = sampleBackdrop(refractedLocalUv);
  vec3 baseRgb = centerSample.rgb;
  if (rimMask > 0.001 && uHasTexture > 0.5) {
    vec2 chromaDelta = (inwardNormal / safeSize) * (rimMask * min(0.0020 * max(safeSize.x, safeSize.y), 0.75));
    chromaDelta = clamp(chromaDelta, vec2(-0.0020), vec2(0.0020));
    float rCh = sampleBackdrop(refractedLocalUv + chromaDelta).r;
    float bCh = sampleBackdrop(refractedLocalUv - chromaDelta).b;
    baseRgb = vec3(rCh, centerSample.g, bCh);
  }

  vec4 composited = vec4(baseRgb * centerSample.a, centerSample.a);

  // 4. 自适应亮度暗罩（0.38..0.62）：冷调深色玻璃基底保障深/浅壁纸文字对比度
  composited = overPremul(composited, vec3(10.0, 14.0, 24.0) / 255.0, clamp(uScrimAlpha, 0.38, 0.62));

  // 5. 柔和顶面内反射与左上角菲涅尔柔光带（匹配苹果液态玻璃质感）
  float yNorm = clamp(localUv.y, 0.0, 1.0);
  float topReflectAlpha = mix(0.20, 0.05, smoothstep(0.0, 0.18, yNorm));
  topReflectAlpha = mix(topReflectAlpha, 0.02, smoothstep(0.18, 0.76, yNorm));
  topReflectAlpha = mix(topReflectAlpha, 0.09, smoothstep(0.76, 1.0, yNorm));
  vec3 topReflectRgb = mix(vec3(1.0), vec3(0.71, 0.84, 1.0), smoothstep(0.45, 0.85, yNorm) * 0.55);
  composited = overPremul(composited, topReflectRgb, topReflectAlpha);

  // 左上角菲涅尔斜向柔光带
  float causticDist = length(p - vec2(safeSize.x * 0.24, 0.0));
  float causticRadius = max(safeSize.x * 0.55, safeSize.y * 0.70);
  float causticT = clamp(causticDist / max(causticRadius, 1.0), 0.0, 1.0);
  float causticAlpha = (1.0 - smoothstep(0.0, 0.45, causticT)) * 0.14 +
    (smoothstep(0.0, 0.45, causticT) * (1.0 - smoothstep(0.45, 1.0, causticT))) * 0.04;
  composited = overPremul(composited, vec3(0.86, 0.94, 1.0), causticAlpha);

  // 6. 最外圈 1.5~3px 极克制冷白菲涅尔折角高光 + 光标水波微弱折光亮意
  float topBias = 1.0 - smoothstep(0.0, max(safeSize.y * 0.45, 12.0), p.y);
  float fresnelAlpha = rimMask * (0.09 + 0.13 * topBias) + clamp(rippleGlint, 0.0, 0.12);
  composited = overPremul(composited, vec3(0.93, 0.97, 1.0), fresnelAlpha);

  ${fragOut} = clamp(composited, 0.0, 1.0);
}
`
}

/** 编译单个着色器，失败时释放句柄并返回 null */
function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const handle = gl.createShader(type)
  if (!handle) return null
  gl.shaderSource(handle, source)
  gl.compileShader(handle)
  if (gl.getShaderParameter(handle, gl.COMPILE_STATUS)) {
    return handle
  }
  gl.deleteShader(handle)
  return null
}

/**
 * 创建液态玻璃 WebGL2 / WebGL1 光学着色器引擎。
 *
 * - 优先请求 `webgl2` 上下文，若不可用则回退 `webgl`；
 * - 上下文创建失败或着色器编译链接异常时安全返回 `null`，不抛出异常，由调用方无缝切换 2D `<canvas>` 路径。
 */
export function createLiquidGlassShaderEngine(
  canvas: HTMLCanvasElement,
  options?: LiquidGlassShaderEngineOptions
): LiquidGlassShaderEngine | null {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return null
  }

  const contextAttrs: WebGLContextAttributes = {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power'
  }

  let gl: WebGL2RenderingContext | WebGLRenderingContext | null = null
  let isWebGL2 = false

  try {
    const gl2 = canvas.getContext('webgl2', contextAttrs) as WebGL2RenderingContext | null
    if (gl2) {
      gl = gl2
      isWebGL2 = true
    } else {
      const gl1 = canvas.getContext('webgl', contextAttrs) as WebGLRenderingContext | null
      if (gl1) {
        gl = gl1
        isWebGL2 = false
      }
    }
  } catch {
    return null
  }

  if (!gl) {
    return null
  }

  const glCtx = gl

  interface GlResources {
    program: WebGLProgram
    vertexBuffer: WebGLBuffer
    texture: WebGLTexture
    locations: {
      uBufferSize: WebGLUniformLocation | null
      uSize: WebGLUniformLocation | null
      uRadius: WebGLUniformLocation | null
      uEdgeBand: WebGLUniformLocation | null
      uMaxRefraction: WebGLUniformLocation | null
      uFresnelRim: WebGLUniformLocation | null
      uScrimAlpha: WebGLUniformLocation | null
      uHasTexture: WebGLUniformLocation | null
      uSlice: WebGLUniformLocation | null
      uFallbackTop: WebGLUniformLocation | null
      uFallbackMid: WebGLUniformLocation | null
      uFallbackBottom: WebGLUniformLocation | null
      uRipples: WebGLUniformLocation | null
      uBackdropTex: WebGLUniformLocation | null
    }
  }

  function initGlResources(): GlResources | null {
    try {
      const vsSource = isWebGL2 ? VERTEX_SHADER_300 : VERTEX_SHADER_100
      const fsSource = buildFragmentShaderSource(isWebGL2)
      const vs = compileShader(glCtx, glCtx.VERTEX_SHADER, vsSource)
      const fs = compileShader(glCtx, glCtx.FRAGMENT_SHADER, fsSource)
      if (!vs || !fs) {
        if (vs) glCtx.deleteShader(vs)
        if (fs) glCtx.deleteShader(fs)
        return null
      }

      const program = glCtx.createProgram()
      if (!program) {
        glCtx.deleteShader(vs)
        glCtx.deleteShader(fs)
        return null
      }

      glCtx.attachShader(program, vs)
      glCtx.attachShader(program, fs)
      glCtx.linkProgram(program)
      glCtx.detachShader(program, vs)
      glCtx.detachShader(program, fs)
      glCtx.deleteShader(vs)
      glCtx.deleteShader(fs)

      if (!glCtx.getProgramParameter(program, glCtx.LINK_STATUS)) {
        glCtx.deleteProgram(program)
        return null
      }

      const vertexBuffer = glCtx.createBuffer()
      const texture = glCtx.createTexture()
      if (!vertexBuffer || !texture) {
        if (vertexBuffer) glCtx.deleteBuffer(vertexBuffer)
        if (texture) glCtx.deleteTexture(texture)
        glCtx.deleteProgram(program)
        return null
      }

      glCtx.useProgram(program)
      glCtx.bindBuffer(glCtx.ARRAY_BUFFER, vertexBuffer)
      glCtx.bufferData(glCtx.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), glCtx.STATIC_DRAW)

      const posLoc = glCtx.getAttribLocation(program, 'aPosition')
      if (posLoc < 0) {
        glCtx.deleteBuffer(vertexBuffer)
        glCtx.deleteTexture(texture)
        glCtx.deleteProgram(program)
        return null
      }
      glCtx.enableVertexAttribArray(posLoc)
      glCtx.vertexAttribPointer(posLoc, 2, glCtx.FLOAT, false, 0, 0)

      // 初始化 1x1 占位纹理并配置 CLAMP_TO_EDGE + LINEAR，确保 NPOT 桌面帧采样在 WebGL1/2 均安全
      glCtx.activeTexture(glCtx.TEXTURE0)
      glCtx.bindTexture(glCtx.TEXTURE_2D, texture)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_WRAP_S, glCtx.CLAMP_TO_EDGE)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_WRAP_T, glCtx.CLAMP_TO_EDGE)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_MIN_FILTER, glCtx.LINEAR)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_MAG_FILTER, glCtx.LINEAR)
      glCtx.pixelStorei(glCtx.UNPACK_ALIGNMENT, 1)
      glCtx.pixelStorei(glCtx.UNPACK_FLIP_Y_WEBGL, 0)
      glCtx.texImage2D(
        glCtx.TEXTURE_2D,
        0,
        glCtx.RGBA,
        1,
        1,
        0,
        glCtx.RGBA,
        glCtx.UNSIGNED_BYTE,
        new Uint8Array([24, 34, 52, 255])
      )

      const u = (name: string) => glCtx.getUniformLocation(program, name)
      const locations = {
        uBufferSize: u('uBufferSize'),
        uSize: u('uSize'),
        uRadius: u('uRadius'),
        uEdgeBand: u('uEdgeBand'),
        uMaxRefraction: u('uMaxRefraction'),
        uFresnelRim: u('uFresnelRim'),
        uScrimAlpha: u('uScrimAlpha'),
        uHasTexture: u('uHasTexture'),
        uSlice: u('uSlice'),
        uFallbackTop: u('uFallbackTop'),
        uFallbackMid: u('uFallbackMid'),
        uFallbackBottom: u('uFallbackBottom'),
        uRipples: u('uRipples[0]'),
        uBackdropTex: u('uBackdropTex')
      }

      if (locations.uBackdropTex) {
        glCtx.uniform1i(locations.uBackdropTex, 0)
      }

      return { program, vertexBuffer, texture, locations }
    } catch {
      return null
    }
  }

  let resources = initGlResources()
  if (!resources) {
    return null
  }

  let disposed = false
  let contextLost = glCtx.isContextLost()
  let textureUploaded = false
  const rippleArray = new Float32Array(MAX_RIPPLES * 4)

  const handleContextLost = (event: Event) => {
    event.preventDefault()
    contextLost = true
    textureUploaded = false
    options?.onContextLost?.()
  }

  const handleContextRestored = () => {
    if (disposed) return
    contextLost = false
    textureUploaded = false
    resources = initGlResources()
    if (resources) {
      options?.onContextRestored?.()
    } else {
      options?.onContextLost?.()
    }
  }

  if (typeof canvas.addEventListener === 'function') {
    canvas.addEventListener('webglcontextlost', handleContextLost)
    canvas.addEventListener('webglcontextrestored', handleContextRestored)
  }

  return {
    backend: isWebGL2 ? 'webgl2' : 'webgl1',
    isContextLost(): boolean {
      return disposed || contextLost || glCtx.isContextLost()
    },
    uploadTexture(pixels: Uint8ClampedArray, width: number, height: number): boolean {
      if (disposed || contextLost || !resources || glCtx.isContextLost()) {
        return false
      }
      if (!pixels || width <= 0 || height <= 0 || pixels.byteLength !== width * height * 4) {
        return false
      }
      glCtx.activeTexture(glCtx.TEXTURE0)
      glCtx.bindTexture(glCtx.TEXTURE_2D, resources.texture)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_WRAP_S, glCtx.CLAMP_TO_EDGE)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_WRAP_T, glCtx.CLAMP_TO_EDGE)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_MIN_FILTER, glCtx.LINEAR)
      glCtx.texParameteri(glCtx.TEXTURE_2D, glCtx.TEXTURE_MAG_FILTER, glCtx.LINEAR)
      glCtx.pixelStorei(glCtx.UNPACK_ALIGNMENT, 1)
      glCtx.pixelStorei(glCtx.UNPACK_FLIP_Y_WEBGL, 0)
      glCtx.texImage2D(
        glCtx.TEXTURE_2D,
        0,
        glCtx.RGBA,
        width,
        height,
        0,
        glCtx.RGBA,
        glCtx.UNSIGNED_BYTE,
        pixels
      )
      textureUploaded = true
      return true
    },
    clearTexture(): void {
      textureUploaded = false
    },
    render(params: LiquidGlassShaderRenderParams): boolean {
      if (disposed || contextLost || !resources || glCtx.isContextLost()) {
        return false
      }
      const dpr = Math.max(1, Number.isFinite(params.dpr) ? params.dpr : 1)
      const drawW = Math.max(1, Number.isFinite(params.width) ? params.width : 1)
      const drawH = Math.max(1, Number.isFinite(params.height) ? params.height : 1)
      const pixelW = Math.max(1, Math.round(drawW * dpr))
      const pixelH = Math.max(1, Math.round(drawH * dpr))

      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW
        canvas.height = pixelH
      }

      const metrics = resolveEdgeRefractionMetrics(drawW, drawH, params.radius)
      const safeScrim = Number.isFinite(params.scrimAlpha)
        ? clampFinite(params.scrimAlpha, 0.38, 0.62, 0.48)
        : computeLiquidGlassScrimAlpha(params.luma)
      const fallback = buildLiquidGlassFallbackGradient(params.averageRgb, params.luma)
      const topRgba = parseRgbaColor(fallback.topColor, [0.22, 0.28, 0.38, 0.6])
      const midRgba = parseRgbaColor(fallback.midColor, [0.14, 0.19, 0.28, 0.7])
      const botRgba = parseRgbaColor(fallback.bottomColor, [0.10, 0.14, 0.22, 0.8])

      const sx = clampFinite(params.sliceX, 0, 0.98, 0)
      const sy = clampFinite(params.sliceY, 0, 0.98, 0)
      const sw = clampFinite(params.sliceW, 0.01, 1 - sx, 1 - sx)
      const sh = clampFinite(params.sliceH, 0.01, 1 - sy, 1 - sy)

      rippleArray.fill(0)
      const count = Math.min(MAX_RIPPLES, params.ripples.length)
      for (let i = 0; i < count; i++) {
        const rp = params.ripples[i]!
        const base = i * 4
        rippleArray[base] = clampFinite(rp.x, 0, 1, 0.5)
        rippleArray[base + 1] = clampFinite(rp.y, 0, 1, 0.5)
        rippleArray[base + 2] = clampFinite(rp.progress, 0, 1, 0)
        rippleArray[base + 3] = clampFinite(rp.amplitude, 0, 1.5, 0)
      }

      const { locations } = resources
      glCtx.useProgram(resources.program)
      glCtx.viewport(0, 0, glCtx.drawingBufferWidth, glCtx.drawingBufferHeight)
      glCtx.disable(glCtx.BLEND)
      glCtx.clearColor(0, 0, 0, 0)
      glCtx.clear(glCtx.COLOR_BUFFER_BIT)

      glCtx.activeTexture(glCtx.TEXTURE0)
      glCtx.bindTexture(glCtx.TEXTURE_2D, resources.texture)

      if (locations.uBufferSize) glCtx.uniform2f(locations.uBufferSize, glCtx.drawingBufferWidth, glCtx.drawingBufferHeight)
      if (locations.uSize) glCtx.uniform2f(locations.uSize, metrics.width, metrics.height)
      if (locations.uRadius) glCtx.uniform1f(locations.uRadius, metrics.radius)
      if (locations.uEdgeBand) glCtx.uniform1f(locations.uEdgeBand, metrics.edgeBandPx)
      if (locations.uMaxRefraction) glCtx.uniform1f(locations.uMaxRefraction, metrics.maxRefractionPx)
      if (locations.uFresnelRim) glCtx.uniform1f(locations.uFresnelRim, metrics.fresnelRimPx)
      if (locations.uScrimAlpha) glCtx.uniform1f(locations.uScrimAlpha, safeScrim)
      if (locations.uHasTexture) glCtx.uniform1f(locations.uHasTexture, params.hasTexture && textureUploaded ? 1 : 0)
      if (locations.uSlice) glCtx.uniform4f(locations.uSlice, sx, sy, sw, sh)
      if (locations.uFallbackTop) glCtx.uniform4f(locations.uFallbackTop, topRgba[0], topRgba[1], topRgba[2], topRgba[3])
      if (locations.uFallbackMid) glCtx.uniform4f(locations.uFallbackMid, midRgba[0], midRgba[1], midRgba[2], midRgba[3])
      if (locations.uFallbackBottom) glCtx.uniform4f(locations.uFallbackBottom, botRgba[0], botRgba[1], botRgba[2], botRgba[3])
      if (locations.uRipples) glCtx.uniform4fv(locations.uRipples, rippleArray)

      glCtx.drawArrays(glCtx.TRIANGLES, 0, 3)
      return true
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('webglcontextlost', handleContextLost)
        canvas.removeEventListener('webglcontextrestored', handleContextRestored)
      }
      if (resources) {
        try {
          glCtx.useProgram(null)
          glCtx.bindBuffer(glCtx.ARRAY_BUFFER, null)
          glCtx.bindTexture(glCtx.TEXTURE_2D, null)
          glCtx.deleteTexture(resources.texture)
          glCtx.deleteBuffer(resources.vertexBuffer)
          glCtx.deleteProgram(resources.program)
        } catch {
          // 忽略上下文已销毁时的清理异常
        }
        resources = null
      }
      // 主动释放 WebGL 上下文配额，防止高频切换主题/形态在 GC 前触及浏览器上下文上限
      try {
        if (!glCtx.isContextLost()) {
          const loseExt = glCtx.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null
          loseExt?.loseContext?.()
        }
      } catch {
        // 忽略扩展不可用或上下文已释放异常
      }
    }
  }
}
