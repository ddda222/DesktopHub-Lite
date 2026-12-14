<script setup lang="ts">
/**
 * DecayNeuroBackdrop — 「墨融（ink）」核心引擎：Paper Shaders Neuro Noise × 原版 Vue Bits DecayCard。
 *
 * 双引擎深度融合架构：
 * 1. Paper Shaders 官方原版 `neuroNoiseFragmentShader`（Apache 2.0 License）：
 *    15 层旋转正弦累加 `neuroShape`、`pow(noise, 0.7 + 6.0 * uContrast)`、前/中/底三色预乘混合与
 *    `colorBandingFix`，全部开放 `colorFront / colorMid / colorBack / speed / scale / brightness / contrast / edgeDecay / scrimOpacity / backdropOpacity` 实时驱动；
 * 2. Vue Bits 官方原版 `DecayCard.vue`（MIT License）真实 SVG 物理位移滤镜管线：
 *    `<feTurbulence type="turbulence" baseFrequency numOctaves />` + `<feDisplacementMap in="SourceGraphic" in2="turbulence" scale xChannelSelector="R" yChannelSelector="G" />`；
 *    监听鼠标瞬时移动距离 `distance = Math.hypot(dx, dy)`，映射目标位移
 *    `target = clamp(restDecay + map(distance * mouseSensitivity, 0, 100, 0, decayScale), 0, decayScale + restDecay)`，
 *    经帧率无关 `lerpSpeed` 平滑阻尼回弹，并附带内收式轻微液态惯性漂移；
 * 3. 真机 Win32 HRGN 防裁切与零糊字铁律：
 *    - 内层舞台向内过扫 `-8px` 避免 `feDisplacementMap` 边缘拉出透明黑缝，外层在 `floating` 靠 `overflow: hidden; border-radius: inherit`、
 *      在 `notch` 靠 `buildNotchPath` 同源 G1 `<clipPath>` 严格锁在宿主几何内，顶边 `y <= 0` 绝不裂开、绝不越界破 HRGN；
 *    - 静止且 `currentDisplacement < 0.25 && restDecay <= 0` 时自动将 `filter` 置为 `none`；
 *    - 同步提供克制的瞬态 `shell-filter-change` 通道（仅 `decayTarget === 'shell'` 且瞬态超额位移 `>= 0.35` 时启用，静止 100% `none` 零糊字）。
 */
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { isDesktop } from '@/lib/desktop/desktop'
import {
  hexToRgba01,
  inkDecayState,
  inkPresetBurstSeq,
  resolveInkTone,
  type InkDecayParams,
} from '@/lib/inkDecayConfig'
import { buildNotchPath, resolveAutoEarTension, type NotchAnchor } from '@/features/island/notchPath'

export type InkContourMode = 'notch' | 'floating' | 'window'

const props = withDefaults(
  defineProps<{
    /** 宿主轮廓模式：notch（贴顶刘海/分体顶栏）、floating（悬浮胶囊/展开卡）、window（设置整窗） */
    contourMode?: InkContourMode
    /** 贴顶模式停靠方位（决定左右 G1 耳翼是否靠边平直） */
    anchor?: NotchAnchor
    /** 圆角半径（CSS 像素） */
    radius?: number
    /** 贴顶模式左右耳翼宽度（CSS 像素） */
    earWidth?: number
    /** 贴顶模式耳翼垂直过渡高度（CSS 像素） */
    earHeight?: number
    /** 当前是否处于展开态 */
    expanded?: boolean
    /** 几何动画进行中（与 LiquidSkin 共享同源 resolveAutoEarTension，杜绝耳翼曲率微差） */
    moving?: boolean
    /** 变化时自动触发一次液态爆发脉冲的键值 */
    activeBurstKey?: number | string
    /** 减弱动效开关 */
    reduced?: boolean
    /** 暂停渲染（细线收起态或窗口隐藏时 0% GPU） */
    paused?: boolean
    /** 可选局部参数覆盖（缺省直接消费全局响应式 inkDecayState.params） */
    paramsOverride?: Partial<InkDecayParams>
    /** 是否向父级输出瞬态界面联动滤镜（用于 decayTarget === 'shell'） */
    emitShellFilter?: boolean
  }>(),
  {
    contourMode: 'floating',
    anchor: 'center',
    radius: 18,
    earWidth: 0,
    earHeight: 0,
    expanded: false,
    moving: false,
    reduced: false,
    paused: false,
    emitShellFilter: false,
  },
)

const emit = defineEmits<{
  'shell-filter-change': [filterCss: string]
}>()

const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
const backdropFilterId = `ink-decay-bg-${uid}`
const shellFilterId = `ink-decay-shell-${uid}`
const notchClipId = `ink-notch-clip-${uid}`

const MAX_DPR = 2
const RENDER_SCALE = 0.8

const VERTEX_SRC = `#version 300 es
precision highp float;

const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);

void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`

const FRAGMENT_SRC = `#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform vec2 uSize;
uniform float uTime;
uniform vec4 uColorFront;
uniform vec4 uColorMid;
uniform vec4 uColorBack;
uniform vec3 uScrim;
uniform float uBrightness;
uniform float uContrast;
uniform float uScale;
uniform float uEdgeDecay;
uniform float uBurstEnergy;
uniform float uScrimOpacity;
uniform float uBackdropOpacity;
uniform float uContourMode;
uniform float uExpanded;
uniform float uIsDark;

out vec4 fragColor;

/* ---- Paper Shaders 官方原版 Neuro Noise（Apache 2.0） ---- */
vec2 rotate2d(vec2 uv, float th) {
  float c = cos(th);
  float s = sin(th);
  return mat2(c, s, -s, c) * uv;
}

float neuroShape(vec2 uv, float t) {
  vec2 sine_acc = vec2(0.0);
  vec2 res = vec2(0.0);
  float scale = 8.0;
  for (int j = 0; j < 15; j++) {
    uv = rotate2d(uv, 1.0);
    sine_acc = rotate2d(sine_acc, 1.0);
    vec2 layer = uv * scale + float(j) + sine_acc - t;
    sine_acc += sin(layer);
    res += (0.5 + 0.5 * cos(layer)) / scale;
    scale *= 1.2;
  }
  return res.x + res.y;
}

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

/* ---- 3D Simplex Noise 辅助边缘内缩液态消融场 ---- */
vec4 permute(vec4 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

vec4 taylorInvSqrt(vec4 r) {
  return 1.79284291400159 - 0.85373472095314 * r;
}

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod(i, 289.0);
  vec4 p = permute(
    permute(
      permute(i.z + vec4(0.0, i1.z, i2.z, 1.0))
      + i.y + vec4(0.0, i1.y, i2.y, 1.0)
    )
    + i.x + vec4(0.0, i1.x, i2.x, 1.0)
  );
  float n_ = 1.0 / 7.0;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float turbulence4(vec3 p) {
  float sum = 0.0;
  float amp = 0.54;
  float freq = 1.0;
  for (int i = 0; i < 4; i++) {
    sum += abs(snoise(p * freq)) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return clamp(sum, 0.0, 1.0);
}

void main() {
  vec2 safeRes = max(uResolution, vec2(1.0));
  vec2 safeSize = max(uSize, vec2(1.0));
  vec2 p = vec2(gl_FragCoord.x, safeRes.y - gl_FragCoord.y) / safeRes * safeSize;

  // 到四边距离（notch 模式下顶边锁定不参与边缘消融，确保 y <= 0 绝不裂开）
  float dLeft = p.x;
  float dRight = safeSize.x - p.x;
  float dBottom = safeSize.y - p.y;
  float dTop = uContourMode > 0.5 && uContourMode < 1.5 ? 999.0 : p.y;
  float edgeDist = max(0.0, min(min(dLeft, dRight), min(dTop, dBottom)));

  float bandSpan = uContourMode > 1.5 ? 115.0 : (uExpanded > 0.5 ? 58.0 : 24.0);
  float edgeBand = 1.0 - smoothstep(0.0, bandSpan, edgeDist);

  float turbFreq = uContourMode > 1.5 ? 0.011 : (uExpanded > 0.5 ? 0.017 : 0.032);
  float tA = turbulence4(vec3(p * turbFreq, uTime * 0.26));
  float tB = turbulence4(vec3(p * (turbFreq * 1.45) + vec2(7.3, 13.1), uTime * 0.32));

  float normRef = uContourMode > 1.5
    ? min(safeSize.x, safeSize.y) * 0.78
    : max(min(safeSize.x, safeSize.y), uExpanded > 0.5 ? 190.0 : 92.0);
  vec2 neuroUv = (p - 0.5 * safeSize) / max(normRef, 1.0);
  neuroUv *= max(uScale, 0.25);

  // 将边缘液态消融与爆发能量叠加到 Neuro Noise UV 场，与上层 SVG feDisplacementMap 形成双层液态呼应
  float warpAmp = (0.04 + uEdgeDecay * 0.24) * (0.45 + uBurstEnergy * 0.95);
  neuroUv += (vec2(tA, tB) - 0.5) * edgeBand * warpAmp;

  float noise = neuroShape(neuroUv, uTime * 0.72);
  noise = (1.0 + uBrightness) * noise * noise;
  noise = pow(max(noise, 0.0001), 0.7 + 6.0 * uContrast);
  noise = min(1.9, noise);

  // Paper Shaders 双色预乘融合
  float blend = smoothstep(0.7, 1.4, noise);
  vec4 frontC = vec4(uColorFront.rgb * uColorFront.a, uColorFront.a);
  vec4 midC = vec4(uColorMid.rgb * uColorMid.a, uColorMid.a);
  vec4 backC = vec4(uColorBack.rgb * uColorBack.a, uColorBack.a);

  vec3 col = frontC.rgb * blend;
  float op = frontC.a * blend;

  float midWeight = clamp(noise, 0.0, 1.0) * (1.0 - blend);
  col += midC.rgb * midWeight;
  op += midC.a * midWeight;

  col += backC.rgb * (1.0 - op);

  // 边缘内缩消融墨晕（仅向宿主内部渐隐柔化，绝不外溢破 HRGN）
  float edgeWash = edgeBand * uEdgeDecay * (0.25 + uBurstEnergy * 0.65) * (tA * 0.62 + tB * 0.38);
  col = mix(col, mix(uColorMid.rgb, uColorBack.rgb, 0.48), clamp(edgeWash * 0.34, 0.0, 0.38));

  // 中心护眼衬底（可由用户通过 scrimOpacity 0.00 ~ 0.90 实时自由调节）
  float scrimFeather = uContourMode > 1.5 ? 72.0 : (uExpanded > 0.5 ? 40.0 : 12.0);
  float scrimZone = smoothstep(0.0, scrimFeather, edgeDist);
  float scrimAmt = clamp(uScrimOpacity, 0.0, 0.9) * mix(0.32, 1.0, scrimZone);
  col = mix(col, uScrim, scrimAmt);

  // Paper Shaders colorBandingFix 轻微抖动去色带
  float dither = (hash21(gl_FragCoord.xy + fract(uTime) * 19.3) - 0.5) * (1.0 / 255.0);
  col = clamp(col + dither, 0.0, 1.0);

  float outAlpha = clamp(uBackdropOpacity, 0.15, 1.0);
  fragColor = vec4(col * outAlpha, outAlpha);
}
`

const rootRef = ref<HTMLDivElement | null>(null)
const stageRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const backdropDispEl = ref<SVGFEDisplacementMapElement | null>(null)
const shellDispEl = ref<SVGFEDisplacementMapElement | null>(null)
const supported = ref(true)
const notchClipPath = ref('')

const liveParams = computed<InkDecayParams>(() => {
  if (!props.paramsOverride) return inkDecayState.params
  return { ...inkDecayState.params, ...props.paramsOverride }
})

const activeTone = computed(() => resolveInkTone(liveParams.value))
const activePresetTag = computed(() => inkDecayState.activeTemplateId)

let gl: WebGL2RenderingContext | null = null
let program: WebGLProgram | null = null
let vao: WebGLVertexArrayObject | null = null

let uResolution: WebGLUniformLocation | null = null
let uSize: WebGLUniformLocation | null = null
let uTime: WebGLUniformLocation | null = null
let uColorFront: WebGLUniformLocation | null = null
let uColorMid: WebGLUniformLocation | null = null
let uColorBack: WebGLUniformLocation | null = null
let uScrim: WebGLUniformLocation | null = null
let uBrightness: WebGLUniformLocation | null = null
let uContrast: WebGLUniformLocation | null = null
let uScale: WebGLUniformLocation | null = null
let uEdgeDecay: WebGLUniformLocation | null = null
let uBurstEnergy: WebGLUniformLocation | null = null
let uScrimOpacity: WebGLUniformLocation | null = null
let uBackdropOpacity: WebGLUniformLocation | null = null
let uContourMode: WebGLUniformLocation | null = null
let uExpanded: WebGLUniformLocation | null = null
let uIsDark: WebGLUniformLocation | null = null

let resizeObserver: ResizeObserver | null = null
let intersectionObserver: IntersectionObserver | null = null
let htmlMutationObserver: MutationObserver | null = null
let motionMediaQuery: MediaQueryList | null = null
let dprMediaQuery: MediaQueryList | null = null
let dprMediaHandler: (() => void) | null = null

let animationFrame = 0
let lastTimestamp = 0
let elapsed = 0.65
let isContextLost = false
let isDisposed = false
let isInViewport = true
let reducedMotion = false
let cssWidth = 320
let cssHeight = 36

/* ---- Vue Bits DecayCard 鼠标速度驱动与阻尼回弹物理状态 ---- */
let currentDisplacement = 0
let burstScale = 0
let pendingPointerDist = 0
let lastPointerX = 0
let lastPointerY = 0
let hasPointerOrigin = false
let inertiaTargetX = 0
let inertiaTargetY = 0
let inertiaX = 0
let inertiaY = 0
let lastAppliedStageFilter = ''
let lastEmittedShellFilter = 'none'

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function mapRange(value: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
  const t = clamp((value - inMin) / Math.max(inMax - inMin, 1e-6), 0, 1)
  return outMin + t * (outMax - outMin)
}

function readReducedMotion(): boolean {
  if (props.reduced) return true
  const appReduced = document.documentElement.dataset.reducedMotion === '1'
  const sysReduced = motionMediaQuery ? motionMediaQuery.matches : false
  return appReduced || sysReduced
}

function resolveContourCode(mode: InkContourMode): number {
  if (mode === 'window') return 2
  if (mode === 'notch') return 1
  return 0
}

function updateNotchClipPath(): void {
  if (props.contourMode !== 'notch') {
    notchClipPath.value = ''
    return
  }
  const w = Math.max(4, cssWidth)
  const h = Math.max(4, cssHeight)
  const expandRatio = clamp((h - 34) / 86, 0, 1)
  // 与 LiquidSkin.vue 完全同源的耳翼张力与单路径轮廓，确保 0px 错位、彻底杜绝耳翼交界竖直叠加缝
  const earTension = resolveAutoEarTension({
    line: false,
    expanded: props.expanded,
    moving: props.moving,
    expandRatio,
  })
  notchClipPath.value = buildNotchPath({
    width: w,
    height: h,
    variant: 'standard',
    anchor: props.anchor,
    expandRatio,
    line: false,
    earTension,
    strokeInset: 0,
  }).fillPath
}

function setShellFilterCss(next: string): void {
  if (!props.emitShellFilter) return
  if (next === lastEmittedShellFilter) return
  lastEmittedShellFilter = next
  emit('shell-filter-change', next)
}

/** 将当前 Vue Bits DecayCard 物理位移量写入 SVG feDisplacementMap（静止 <0.25 且 restDecay<=0 时自动置 none）。 */
function applyDecayFilterFrame(): void {
  const stageEl = stageRef.value
  const p = liveParams.value
  if (reducedMotion || props.paused) {
    if (backdropDispEl.value) backdropDispEl.value.setAttribute('scale', '0')
    if (shellDispEl.value) shellDispEl.value.setAttribute('scale', '0')
    if (stageEl && lastAppliedStageFilter !== 'none') {
      stageEl.style.filter = 'none'
      stageEl.style.transform = ''
      lastAppliedStageFilter = 'none'
    }
    setShellFilterCss('none')
    return
  }

  const activeScale = currentDisplacement
  const shouldDisableBackdrop = activeScale < 0.25 && p.restDecay <= 0

  if (shouldDisableBackdrop) {
    if (backdropDispEl.value) backdropDispEl.value.setAttribute('scale', '0')
    if (stageEl && lastAppliedStageFilter !== 'none') {
      stageEl.style.filter = 'none'
      stageEl.style.transform = ''
      lastAppliedStageFilter = 'none'
    }
  } else {
    if (backdropDispEl.value) {
      backdropDispEl.value.setAttribute('scale', activeScale.toFixed(2))
    }
    const urlCss = `url(#${backdropFilterId})`
    if (stageEl) {
      if (lastAppliedStageFilter !== urlCss) {
        stageEl.style.filter = urlCss
        lastAppliedStageFilter = urlCss
      }
      if (Math.abs(inertiaX) > 0.04 || Math.abs(inertiaY) > 0.04) {
        stageEl.style.transform = `translate3d(${inertiaX.toFixed(2)}px, ${inertiaY.toFixed(2)}px, 0)`
      } else if (stageEl.style.transform) {
        stageEl.style.transform = ''
      }
    }
  }

  // 可选界面壳层瞬态联动：仅在 decayTarget === 'shell' 且瞬态超额位移 >= 0.35 时施加克制液态波，静止 100% none 绝不糊字
  if (props.emitShellFilter && p.decayTarget === 'shell') {
    const transientExcess = Math.max(0, activeScale - p.restDecay)
    const shellScale = clamp(transientExcess * 0.22, 0, 12)
    if (shellScale >= 0.35) {
      if (shellDispEl.value) shellDispEl.value.setAttribute('scale', shellScale.toFixed(2))
      setShellFilterCss(`url(#${shellFilterId})`)
    } else {
      if (shellDispEl.value) shellDispEl.value.setAttribute('scale', '0')
      setShellFilterCss('none')
    }
  } else {
    if (shellDispEl.value) shellDispEl.value.setAttribute('scale', '0')
    setShellFilterCss('none')
  }
}

function onPointerMove(event: PointerEvent | MouseEvent): void {
  if (isDisposed || reducedMotion || props.paused || !isInViewport || document.hidden) return
  const rootEl = rootRef.value
  if (!rootEl) return

  const x = event.clientX
  const y = event.clientY
  if (!hasPointerOrigin) {
    lastPointerX = x
    lastPointerY = y
    hasPointerOrigin = true
    return
  }

  const dx = x - lastPointerX
  const dy = y - lastPointerY
  lastPointerX = x
  lastPointerY = y

  const dist = Math.hypot(dx, dy)
  if (dist < 0.25) return

  // 独立桌面窗口内任意指针移动直接作用于当前载体；浏览器单页预览内按载体外扩 64px 感应区精准触发
  const rect = rootEl.getBoundingClientRect()
  const margin = isDesktop ? 96 : 64
  const inZone =
    x >= rect.left - margin &&
    x <= rect.right + margin &&
    y >= rect.top - margin &&
    y <= rect.bottom + margin
  if (!inZone) return

  pendingPointerDist = Math.min(260, pendingPointerDist + dist)
  if (rect.width > 0 && rect.height > 0) {
    const nx = clamp((x - (rect.left + rect.width * 0.5)) / (rect.width * 0.5), -1, 1)
    const ny = clamp((y - (rect.top + rect.height * 0.5)) / (rect.height * 0.5), -1, 1)
    const maxShift = props.contourMode === 'window' ? 4.5 : props.expanded ? 3.5 : 2.2
    inertiaTargetX = nx * maxShift
    inertiaTargetY = ny * maxShift
  }
}

function createShader(glCtx: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = glCtx.createShader(type)
  if (!shader) return null
  glCtx.shaderSource(shader, source)
  glCtx.compileShader(shader)
  if (!glCtx.getShaderParameter(shader, glCtx.COMPILE_STATUS)) {
    console.warn('[DecayNeuroBackdrop] 着色器编译失败:', glCtx.getShaderInfoLog(shader))
    glCtx.deleteShader(shader)
    return null
  }
  return shader
}

function createProgram(glCtx: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram | null {
  const vs = createShader(glCtx, glCtx.VERTEX_SHADER, vsSource)
  const fs = createShader(glCtx, glCtx.FRAGMENT_SHADER, fsSource)
  if (!vs || !fs) {
    if (vs) glCtx.deleteShader(vs)
    if (fs) glCtx.deleteShader(fs)
    return null
  }
  const prog = glCtx.createProgram()
  if (!prog) {
    glCtx.deleteShader(vs)
    glCtx.deleteShader(fs)
    return null
  }
  glCtx.attachShader(prog, vs)
  glCtx.attachShader(prog, fs)
  glCtx.linkProgram(prog)
  glCtx.deleteShader(vs)
  glCtx.deleteShader(fs)
  if (!glCtx.getProgramParameter(prog, glCtx.LINK_STATUS)) {
    console.warn('[DecayNeuroBackdrop] 着色程序链接失败:', glCtx.getProgramInfoLog(prog))
    glCtx.deleteProgram(prog)
    return null
  }
  return prog
}

function syncStaticUniforms(): void {
  if (!gl || !program || isContextLost || isDisposed) return
  const p = liveParams.value
  const front = hexToRgba01(p.colorFront, [1, 1, 1, 1])
  const mid = hexToRgba01(p.colorMid, [0, 0, 0, 1])
  const back = hexToRgba01(p.colorBack, [1, 1, 1, 1])
  const isDark = resolveInkTone(p) === 'dark'

  gl.useProgram(program)
  gl.uniform4f(uColorFront, front[0], front[1], front[2], 1)
  gl.uniform4f(uColorMid, mid[0], mid[1], mid[2], 1)
  gl.uniform4f(uColorBack, back[0], back[1], back[2], 1)
  gl.uniform3f(uScrim, back[0], back[1], back[2])
  gl.uniform1f(uBrightness, p.brightness)
  gl.uniform1f(uContrast, p.contrast)
  gl.uniform1f(uScale, p.scale)
  gl.uniform1f(uEdgeDecay, p.edgeDecay)
  gl.uniform1f(uScrimOpacity, p.scrimOpacity)
  gl.uniform1f(uBackdropOpacity, p.backdropOpacity)
  gl.uniform1f(uContourMode, resolveContourCode(props.contourMode))
  gl.uniform1f(uExpanded, props.expanded ? 1 : 0)
  gl.uniform1f(uIsDark, isDark ? 1 : 0)
}

function buildPipeline(): boolean {
  if (!gl) return false
  program = createProgram(gl, VERTEX_SRC, FRAGMENT_SRC)
  if (!program) return false

  uResolution = gl.getUniformLocation(program, 'uResolution')
  uSize = gl.getUniformLocation(program, 'uSize')
  uTime = gl.getUniformLocation(program, 'uTime')
  uColorFront = gl.getUniformLocation(program, 'uColorFront')
  uColorMid = gl.getUniformLocation(program, 'uColorMid')
  uColorBack = gl.getUniformLocation(program, 'uColorBack')
  uScrim = gl.getUniformLocation(program, 'uScrim')
  uBrightness = gl.getUniformLocation(program, 'uBrightness')
  uContrast = gl.getUniformLocation(program, 'uContrast')
  uScale = gl.getUniformLocation(program, 'uScale')
  uEdgeDecay = gl.getUniformLocation(program, 'uEdgeDecay')
  uBurstEnergy = gl.getUniformLocation(program, 'uBurstEnergy')
  uScrimOpacity = gl.getUniformLocation(program, 'uScrimOpacity')
  uBackdropOpacity = gl.getUniformLocation(program, 'uBackdropOpacity')
  uContourMode = gl.getUniformLocation(program, 'uContourMode')
  uExpanded = gl.getUniformLocation(program, 'uExpanded')
  uIsDark = gl.getUniformLocation(program, 'uIsDark')

  vao = gl.createVertexArray()
  if (!vao) {
    gl.deleteProgram(program)
    program = null
    return false
  }

  syncStaticUniforms()
  return true
}

function destroyPipeline(): void {
  if (!gl) return
  if (program) {
    gl.deleteProgram(program)
    program = null
  }
  if (vao) {
    gl.deleteVertexArray(vao)
    vao = null
  }
  uResolution = null
  uSize = null
  uTime = null
  uColorFront = null
  uColorMid = null
  uColorBack = null
  uScrim = null
  uBrightness = null
  uContrast = null
  uScale = null
  uEdgeDecay = null
  uBurstEnergy = null
  uScrimOpacity = null
  uBackdropOpacity = null
  uContourMode = null
  uExpanded = null
  uIsDark = null
}

function releaseGL(): void {
  destroyPipeline()
  if (gl) {
    const loseCtx = gl.getExtension('WEBGL_lose_context')
    if (loseCtx) loseCtx.loseContext()
    gl = null
  }
}

function initGL(): boolean {
  const canvasEl = canvasRef.value
  if (!canvasEl) return false

  gl = canvasEl.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power',
  })

  if (!gl) {
    supported.value = false
    return false
  }

  gl.disable(gl.DEPTH_TEST)
  gl.disable(gl.BLEND)
  gl.disable(gl.CULL_FACE)
  gl.clearColor(0, 0, 0, 0)

  if (!buildPipeline()) {
    releaseGL()
    supported.value = false
    return false
  }
  return true
}

function draw(): void {
  if (!gl || !program || !vao || isContextLost || isDisposed) return
  const p = liveParams.value
  const burstNorm = clamp(
    (currentDisplacement - p.restDecay) / Math.max(p.decayScale, 12),
    0,
    1.6,
  )
  gl.useProgram(program)
  gl.bindVertexArray(vao)
  gl.uniform1f(uTime, elapsed)
  gl.uniform1f(uBurstEnergy, reducedMotion ? 0 : burstNorm)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  gl.bindVertexArray(null)
}

function resize(): void {
  const canvasEl = canvasRef.value
  const rootEl = rootRef.value
  if (!rootEl || isDisposed) return

  const rect = rootEl.getBoundingClientRect()
  cssWidth = Math.max(1, rect.width)
  cssHeight = Math.max(1, rect.height)
  updateNotchClipPath()

  if (!gl || !program || !canvasEl || isContextLost) return

  const stageRect = stageRef.value?.getBoundingClientRect()
  const renderCssW = Math.max(1, stageRect?.width || cssWidth)
  const renderCssH = Math.max(1, stageRect?.height || cssHeight)
  const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), MAX_DPR)

  let width = Math.max(1, Math.round(renderCssW * dpr * RENDER_SCALE))
  let height = Math.max(1, Math.round(renderCssH * dpr * RENDER_SCALE))

  const maxSize = (gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number) || 8192
  const limit = Math.min(1, maxSize / width, maxSize / height)
  if (limit < 1) {
    width = Math.max(1, Math.floor(width * limit))
    height = Math.max(1, Math.floor(height * limit))
  }

  if (canvasEl.width !== width || canvasEl.height !== height) {
    canvasEl.width = width
    canvasEl.height = height
  }

  gl.viewport(0, 0, width, height)
  gl.useProgram(program)
  gl.uniform2f(uResolution, width, height)
  gl.uniform2f(uSize, renderCssW, renderCssH)
  syncStaticUniforms()
  draw()
}

function shouldRunLoop(): boolean {
  return (
    !isDisposed &&
    !isContextLost &&
    isInViewport &&
    !reducedMotion &&
    !props.paused &&
    !document.hidden &&
    (Boolean(gl && program) || !supported.value)
  )
}

function animate(timestamp: number): void {
  animationFrame = 0
  if (!shouldRunLoop()) return

  if (!lastTimestamp) lastTimestamp = timestamp
  const dt = Math.min(Math.max((timestamp - lastTimestamp) / 1000, 0.001), 0.1)
  lastTimestamp = timestamp

  const p = liveParams.value
  elapsed += dt * p.speed

  // Vue Bits DecayCard 物理步进：鼠标瞬时位移距离 + 过渡爆发脉冲 -> 帧率无关阻尼回弹
  const frameDist = pendingPointerDist
  pendingPointerDist = 0
  const mouseContribution = mapRange(
    frameDist * p.mouseSensitivity,
    0,
    100,
    0,
    p.decayScale,
  )
  const targetDisplacement = clamp(
    p.restDecay + Math.max(mouseContribution, burstScale),
    0,
    p.decayScale + p.restDecay,
  )
  const lerpAlpha = 1 - Math.pow(1 - clamp(p.lerpSpeed, 0.03, 0.35), dt * 60)
  currentDisplacement += (targetDisplacement - currentDisplacement) * lerpAlpha

  // 爆发脉冲指数衰减凝结
  if (burstScale > 0.05) {
    burstScale *= Math.exp(-dt / 0.34)
    if (burstScale < 0.05) burstScale = 0
  }

  // 液态微惯性位移平滑跟手并自动回中
  inertiaX += (inertiaTargetX - inertiaX) * lerpAlpha
  inertiaY += (inertiaTargetY - inertiaY) * lerpAlpha
  inertiaTargetX *= Math.exp(-dt / 0.28)
  inertiaTargetY *= Math.exp(-dt / 0.28)

  applyDecayFilterFrame()
  draw()
  animationFrame = window.requestAnimationFrame(animate)
}

function startAnimation(): void {
  if (isDisposed || isContextLost) return
  if (reducedMotion || props.paused || !isInViewport || document.hidden) {
    applyDecayFilterFrame()
    draw()
    return
  }
  if (animationFrame) return
  lastTimestamp = 0
  animationFrame = window.requestAnimationFrame(animate)
}

function stopAnimation(): void {
  if (animationFrame) {
    window.cancelAnimationFrame(animationFrame)
    animationFrame = 0
  }
  lastTimestamp = 0
}

/** 外部调用：在展开/收起、切换分类或切换墨色模板瞬间向 DecayCard 引擎注入液态爆发脉冲。 */
function burst(strength = 1.0): void {
  if (isDisposed || reducedMotion || props.paused) return
  const p = liveParams.value
  const safeStrength = clamp(Number.isFinite(strength) ? strength : 1.0, 0.1, 2.0)
  const peak = clamp(p.decayScale * p.transitionBurst * safeStrength, 0, p.decayScale * 1.65)
  burstScale = Math.max(burstScale, peak)
  currentDisplacement = Math.max(currentDisplacement, p.restDecay + peak * 0.42)
  startAnimation()
}

defineExpose({ burst })

function syncReducedMotion(): void {
  const next = readReducedMotion()
  if (next === reducedMotion) return
  reducedMotion = next
  if (reducedMotion) {
    currentDisplacement = 0
    burstScale = 0
    inertiaX = 0
    inertiaY = 0
    stopAnimation()
    applyDecayFilterFrame()
    draw()
  } else {
    currentDisplacement = liveParams.value.restDecay
    startAnimation()
  }
}

function onWindowResize(): void {
  resize()
}

function disarmDprListener(): void {
  if (dprMediaQuery && dprMediaHandler) {
    dprMediaQuery.removeEventListener('change', dprMediaHandler)
  }
  dprMediaQuery = null
  dprMediaHandler = null
}

function armDprListener(): void {
  disarmDprListener()
  if (typeof window.matchMedia !== 'function') return
  const dpr = window.devicePixelRatio || 1
  dprMediaQuery = window.matchMedia(`(resolution: ${dpr}dppx)`)
  dprMediaHandler = () => {
    resize()
    armDprListener()
  }
  dprMediaQuery.addEventListener('change', dprMediaHandler)
}

function onVisibilityChange(): void {
  if (document.hidden) stopAnimation()
  else startAnimation()
}

function onContextLost(event: Event): void {
  event.preventDefault()
  isContextLost = true
  stopAnimation()
  program = null
  vao = null
}

function onContextRestored(): void {
  if (isDisposed || !gl) return
  isContextLost = false
  if (!buildPipeline()) {
    supported.value = false
    return
  }
  resize()
  startAnimation()
}

watch(
  [
    liveParams,
    () => props.contourMode,
    () => props.anchor,
    () => props.radius,
    () => props.earWidth,
    () => props.earHeight,
    () => props.expanded,
    () => props.moving,
  ],
  () => {
    updateNotchClipPath()
    syncStaticUniforms()
    applyDecayFilterFrame()
    if (!animationFrame) draw()
  },
  { deep: true },
)

watch(
  () => props.activeBurstKey,
  (next, prev) => {
    if (next !== undefined && next !== prev) burst(1.0)
  },
)

watch(inkPresetBurstSeq, (next, prev) => {
  if (next > prev) burst(1.1)
})

watch(
  () => [props.reduced, props.paused] as const,
  ([, isPaused]) => {
    syncReducedMotion()
    if (isPaused) {
      stopAnimation()
      applyDecayFilterFrame()
    } else {
      startAnimation()
    }
  },
)

onMounted(() => {
  const canvasEl = canvasRef.value
  const rootEl = rootRef.value
  if (!canvasEl || !rootEl) return

  if (typeof window.matchMedia === 'function') {
    motionMediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    motionMediaQuery.addEventListener('change', syncReducedMotion)
  }
  reducedMotion = readReducedMotion()
  currentDisplacement = reducedMotion ? 0 : liveParams.value.restDecay

  htmlMutationObserver = new MutationObserver(syncReducedMotion)
  htmlMutationObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-reduced-motion'],
  })

  initGL()
  resize()
  applyDecayFilterFrame()

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => resize())
    resizeObserver.observe(rootEl)
  }
  if (typeof IntersectionObserver !== 'undefined') {
    intersectionObserver = new IntersectionObserver(([entry]) => {
      isInViewport = Boolean(entry?.isIntersecting)
      if (isInViewport) startAnimation()
      else stopAnimation()
    })
    intersectionObserver.observe(rootEl)
  }

  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('resize', onWindowResize)
  document.addEventListener('visibilitychange', onVisibilityChange)
  canvasEl.addEventListener('webglcontextlost', onContextLost, false)
  canvasEl.addEventListener('webglcontextrestored', onContextRestored, false)
  armDprListener()
  startAnimation()
})

onBeforeUnmount(() => {
  isDisposed = true
  stopAnimation()
  setShellFilterCss('none')
  resizeObserver?.disconnect()
  resizeObserver = null
  intersectionObserver?.disconnect()
  intersectionObserver = null
  htmlMutationObserver?.disconnect()
  htmlMutationObserver = null
  motionMediaQuery?.removeEventListener('change', syncReducedMotion)
  motionMediaQuery = null
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('resize', onWindowResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  disarmDprListener()

  const canvasEl = canvasRef.value
  if (canvasEl) {
    canvasEl.removeEventListener('webglcontextlost', onContextLost)
    canvasEl.removeEventListener('webglcontextrestored', onContextRestored)
  }
  releaseGL()
})
</script>

<template>
  <div
    ref="rootRef"
    class="decay-neuro-backdrop"
    :class="[
      `decay-neuro-backdrop--${contourMode}`,
      `decay-neuro-backdrop--${activeTone}`,
      { 'is-webgl-ready': supported },
    ]"
    :style="contourMode === 'notch' && notchClipPath ? { clipPath: `url(#${notchClipId})` } : undefined"
    :data-ink-preset="activePresetTag"
    :data-ink-tone="activeTone"
    aria-hidden="true"
  >
    <!-- 原版 Vue Bits DecayCard 同源 SVG feTurbulence + feDisplacementMap 实时液态位移滤镜管线 -->
    <svg class="decay-svg-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <filter
          :id="backdropFilterId"
          x="-12%"
          y="-12%"
          width="124%"
          height="124%"
          filterUnits="objectBoundingBox"
          color-interpolation-filters="sRGB"
        >
          <feTurbulence
            type="turbulence"
            :baseFrequency="liveParams.turbulenceFreq"
            :numOctaves="liveParams.turbulenceOctaves"
            seed="2"
            result="turbulence"
          />
          <feDisplacementMap
            ref="backdropDispEl"
            in="SourceGraphic"
            in2="turbulence"
            scale="0"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
        <filter
          v-if="emitShellFilter"
          :id="shellFilterId"
          x="-12%"
          y="-12%"
          width="124%"
          height="124%"
          filterUnits="objectBoundingBox"
          color-interpolation-filters="sRGB"
        >
          <feTurbulence
            type="turbulence"
            :baseFrequency="liveParams.turbulenceFreq"
            :numOctaves="liveParams.turbulenceOctaves"
            seed="7"
            result="turbulence"
          />
          <feDisplacementMap
            ref="shellDispEl"
            in="SourceGraphic"
            in2="turbulence"
            scale="0"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
        <clipPath v-if="contourMode === 'notch' && notchClipPath" :id="notchClipId" clipPathUnits="userSpaceOnUse">
          <path :d="notchClipPath" />
        </clipPath>
      </defs>
    </svg>

    <div ref="stageRef" class="decay-neuro-backdrop__stage">
      <canvas ref="canvasRef" class="decay-neuro-backdrop__canvas" />
      <div v-if="!supported" class="decay-neuro-backdrop__fallback" />
    </div>
  </div>
</template>

<style scoped>
.decay-neuro-backdrop {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  border-radius: inherit;
  background: transparent;
}

.decay-svg-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

/* 轻微向内过扫 -8px，防止 feDisplacementMap 液态撕裂边缘拉出透明空缝；外层严格按圆角或 G1 轮廓裁切不越 HRGN */
.decay-neuro-backdrop__stage {
  position: absolute;
  inset: -8px;
  pointer-events: none;
  will-change: transform, filter;
}

.decay-neuro-backdrop__canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.decay-neuro-backdrop__fallback {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: var(--surface);
}
</style>
