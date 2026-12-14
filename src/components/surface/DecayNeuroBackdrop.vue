<script setup lang="ts">
/**
 * DecayNeuroBackdrop — 「墨融（ink）」主题核心 WebGL2 双算法融合背景组件。
 *
 * 算法来源与融合说明：
 * 1. Paper Shaders 官方原版 `neuroNoiseFragmentShader`（Apache 2.0 License）：
 *    完整保留 15 层旋转正弦累加 `neuroShape`、`pow(noise, 0.7 + 6.0 * uContrast)` 非线性对比塑形、
 *    前景/中调/基底预乘混合与 `colorBandingFix` 抖动去色带算法，零黑蓝调；
 * 2. Vue Bits 官方原版 `DecayCard.vue`（MIT License）：
 *    在同一次 Fragment Pass 中接入 3D Simplex Noise 5-Octave `turbulence` 边缘液态消融场与
 *    非对称时间常数物理衰减（触发 `tau = 0.075s` / 凝结复原 `tau = 0.54s`）；
 * 3. 真机 Win32 HRGN 防裁切与三载体形态适配：
 *    支持 `notch`（顶边 y<=0 严格贴屏锁死 + 左右 G1 凹弧耳翼）、`floating`、`window` 三种轮廓；
 *    消融位移严格收在当前宿主绘制框（d <= 0）内向内波浪消融并带柔和外微边，绝不越界被 HRGN 硬切；
 *    中心区域内置柔和 `scrim` 保护层，保证收起态读数/图标与展开态 30+ 彩色图标锐利易读。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  getInkDecayPresetSpec,
  inkDecayConfig,
  inkPresetBurstSeq,
  type InkDecayPresetId,
} from '@/lib/inkDecayConfig'
import type { NotchAnchor } from '@/features/island/notchPath'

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
    /** 当前是否处于展开态（调整中心可读性 scrim 与边缘消融幅度） */
    expanded?: boolean
    /** 变化时自动触发一次液态消融脉冲的键值 */
    activeBurstKey?: number | string
    /** 减弱动效开关 */
    reduced?: boolean
    /** 暂停渲染（如细线收起态或窗口隐藏时 0% GPU） */
    paused?: boolean
    /** 可选覆盖预设（默认订阅全局 inkDecayConfig.preset） */
    preset?: InkDecayPresetId
    /** 可选覆盖消融强度（默认订阅全局 inkDecayConfig.decayIntensity） */
    decayIntensity?: number
    /** 可选覆盖流动速率（默认订阅全局 inkDecayConfig.speed） */
    speed?: number
  }>(),
  {
    contourMode: 'floating',
    anchor: 'center',
    radius: 18,
    earWidth: 0,
    earHeight: 0,
    expanded: false,
    reduced: false,
    paused: false,
  },
)

const MAX_DPR = 2
const RENDER_SCALE = 0.8
const TAU_ATTACK = 0.075
const TAU_RELEASE = 0.54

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
uniform float uDecay;
uniform float uDecayIntensity;
uniform float uContourMode;
uniform float uRadius;
uniform float uEarLeft;
uniform float uEarRight;
uniform float uEarHeight;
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

/* ---- Vue Bits 官方原版 DecayCard 3D Simplex Noise 5-Octave Turbulence ---- */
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

float turbulence5(vec3 p) {
  float sum = 0.0;
  float amp = 0.52;
  float freq = 1.0;
  for (int i = 0; i < 5; i++) {
    sum += abs(snoise(p * freq)) * amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return clamp(sum, 0.0, 1.0);
}

/* ---- 三载体 SDF（floating / notch G1 融合耳翼 / window） ---- */
float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float sdNotchContour(vec2 p) {
  float earL = clamp(uEarLeft, 0.0, uSize.x * 0.25);
  float earR = clamp(uEarRight, 0.0, uSize.x * 0.25);
  float earH = clamp(uEarHeight, 0.0, uSize.y * 0.85);
  float bodyLeft = earL;
  float bodyRight = max(earL + 4.0, uSize.x - earR);
  float bodyW = bodyRight - bodyLeft;
  float r = min(uRadius, min(bodyW * 0.5, uSize.y * 0.5));

  // 主体顶部延伸至负无穷，确保 y <= 0 顶边牢牢贴屏无裂纹
  float halfW = bodyW * 0.5;
  float centerX = bodyLeft + halfW;
  float yExt = max(p.y, uSize.y * 0.25);
  vec2 bCenter = vec2(centerX, uSize.y * 0.5);
  vec2 rel = vec2(abs(p.x - bCenter.x), yExt - (uSize.y - r));
  vec2 q = vec2(rel.x - (halfW - r), rel.y);
  float dBody = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  // 顶边之外裁剪回 y >= 0
  dBody = max(dBody, -p.y);

  float d = dBody;

  if (earL > 0.5 && earH > 0.5) {
    vec2 qL = vec2(max(0.0, p.x) / earL, max(0.0, earH - p.y) / earH);
    float dConcaveL = (1.0 - length(qL)) * min(earL, earH);
    float dBoxL = max(max(-p.x, -p.y), max(p.x - earL, p.y - earH));
    d = min(d, max(dBoxL, dConcaveL));
  }

  if (earR > 0.5 && earH > 0.5) {
    float rx = uSize.x - p.x;
    vec2 qR = vec2(max(0.0, rx) / earR, max(0.0, earH - p.y) / earH);
    float dConcaveR = (1.0 - length(qR)) * min(earR, earH);
    float dBoxR = max(max(-rx, -p.y), max(rx - earR, p.y - earH));
    d = min(d, max(dBoxR, dConcaveR));
  }

  return d;
}

void main() {
  vec2 safeRes = max(uResolution, vec2(1.0));
  vec2 safeSize = max(uSize, vec2(1.0));
  // 转换为 CSS 左上角原点坐标（y = 0 为顶部）
  vec2 p = vec2(gl_FragCoord.x, safeRes.y - gl_FragCoord.y) / safeRes * safeSize;

  float d;
  if (uContourMode > 1.5) {
    d = -100.0;
  } else if (uContourMode > 0.5) {
    d = sdNotchContour(p);
  } else {
    float r = min(uRadius, min(safeSize.x, safeSize.y) * 0.5);
    d = sdRoundedBox(p - 0.5 * safeSize, 0.5 * safeSize, r);
  }

  // notch 模式下顶边 y <= 0 锁死不裂
  float topLock = (uContourMode > 0.5 && uContourMode < 1.5)
    ? smoothstep(0.0, max(6.0, uEarHeight * 0.72), p.y)
    : 1.0;

  float edgeDist = uContourMode > 1.5
    ? min(min(p.x, safeSize.x - p.x), min(p.y, safeSize.y - p.y))
    : max(0.0, -d);

  float bandSpan = uContourMode > 1.5 ? 110.0 : (uExpanded > 0.5 ? 58.0 : 22.0);
  float edgeBand = 1.0 - smoothstep(0.0, bandSpan, edgeDist);

  float energy = clamp(uDecay * uDecayIntensity, 0.0, 2.1);

  // Vue Bits 3D Simplex 5-Octave 液态消融场
  float turbFreq = uContourMode > 1.5 ? 0.011 : (uExpanded > 0.5 ? 0.017 : 0.032);
  float tA = turbulence5(vec3(p * turbFreq, uTime * 0.28));
  float tB = turbulence5(vec3(p * (turbFreq * 1.45) + vec2(7.3, 13.1), uTime * 0.34));

  // Paper Shaders Neuro Noise 标准化画布坐标
  float normRef = uContourMode > 1.5
    ? min(safeSize.x, safeSize.y) * 0.78
    : max(min(safeSize.x, safeSize.y), uExpanded > 0.5 ? 190.0 : 96.0);
  vec2 neuroUv = (p - 0.5 * safeSize) / max(normRef, 1.0);
  neuroUv *= max(uScale, 0.25);

  // 消融液态扭曲叠加到神经墨脉 UV 上，脉冲时边缘水墨化开流动
  vec2 warp = (vec2(tA, tB) - 0.5) * edgeBand * topLock * (0.04 + energy * 0.28);
  neuroUv += warp;

  float noise = neuroShape(neuroUv, uTime * 0.72);
  noise = (1.0 + uBrightness) * noise * noise;
  noise = pow(max(noise, 0.0001), 0.7 + 6.0 * uContrast);
  noise = min(1.9, noise);

  // Paper Shaders 双色预乘融合（front 高光 + mid 墨脉 + back 基底）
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

  // 脉冲期间在消融带注入柔和墨晕微光，增强液态边缘层次感（纯无彩/暖金，严格零蓝调）
  float inkRipple = edgeBand * energy * topLock * (tA * 0.65 + tB * 0.35);
  col = mix(col, mix(uColorMid.rgb, uColorFront.rgb, 0.38), clamp(inkRipple * 0.22, 0.0, 0.28));

  // 中心区柔和 scrim 保护：确保读数、wx 图标、键鼠电槽及 30+ 彩色应用图标高对比清晰锐利
  float scrimFeather = uContourMode > 1.5 ? 88.0 : (uExpanded > 0.5 ? 44.0 : 14.0);
  float scrimZone = smoothstep(0.0, scrimFeather, edgeDist);
  float scrimAmt = uContourMode > 1.5
    ? mix(0.40, 0.68, scrimZone)
    : (uExpanded > 0.5 ? mix(0.24, 0.74, scrimZone) : mix(0.22, 0.70, scrimZone));
  col = mix(col, uScrim, scrimAmt);

  // Paper Shaders colorBandingFix 轻微抖动防渐变色带
  float dither = (hash21(gl_FragCoord.xy + fract(uTime) * 19.3) - 0.5) * (1.0 / 255.0);
  col = clamp(col + dither, 0.0, 1.0);

  // 严格宿主内轮廓 alpha：静止干净贴合边框，脉冲时向内波浪消融 + 柔和外微边，绝不越出 Win32 HRGN
  float alpha = 1.0;
  if (uContourMode <= 1.5) {
    float hostMask = smoothstep(0.65, -0.65, d);
    float maxErode = uExpanded > 0.5 ? 11.5 : 5.5;
    float erodePx = (tA * 0.68 + tB * 0.32) * maxErode * energy * topLock;
    float coreMask = smoothstep(0.65, -1.35, d + erodePx);
    // 柔和外微边与向内液态碎晶融合，外沿严格在 d = 0 收束为 0
    float dissolvedEdge = hostMask * (0.42 + 0.52 * smoothstep(0.22, 0.85, tB));
    alpha = mix(dissolvedEdge, hostMask, coreMask);

    // 贴边 1px 柔和内勾线，在浅/深壁纸前均清晰定义胶囊与刘海轮廓
    float rimLine = smoothstep(1.5, 0.0, abs(d + 0.65)) * hostMask * topLock;
    vec3 rimCol = uIsDark > 0.5 ? mix(uColorMid.rgb, vec3(1.0), 0.35) : mix(uColorMid.rgb, vec3(0.08), 0.25);
    col = mix(col, rimCol, rimLine * (uIsDark > 0.5 ? 0.24 : 0.16));
  }

  fragColor = vec4(col * alpha, alpha);
}
`

const rootRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const supported = ref(true)

const activePresetId = computed<InkDecayPresetId>(() => props.preset ?? inkDecayConfig.preset)
const activePreset = computed(() => getInkDecayPresetSpec(activePresetId.value))
const activeDecayIntensity = computed(() => props.decayIntensity ?? inkDecayConfig.decayIntensity)
const activeSpeed = computed(() => props.speed ?? inkDecayConfig.speed)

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
let uDecay: WebGLUniformLocation | null = null
let uDecayIntensity: WebGLUniformLocation | null = null
let uContourMode: WebGLUniformLocation | null = null
let uRadius: WebGLUniformLocation | null = null
let uEarLeft: WebGLUniformLocation | null = null
let uEarRight: WebGLUniformLocation | null = null
let uEarHeight: WebGLUniformLocation | null = null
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
let decayEnergy = 0.04
let decayImpulse = 0
let isContextLost = false
let isDisposed = false
let isInViewport = true
let reducedMotion = false
let cssWidth = 320
let cssHeight = 36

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

function resolveEarMetrics(): { left: number; right: number; height: number } {
  if (props.contourMode !== 'notch') return { left: 0, right: 0, height: 0 }
  const baseW = props.earWidth > 0 ? props.earWidth : 10
  const baseH = props.earHeight > 0 ? props.earHeight : Math.min(Math.max(10, baseW), cssHeight * 0.6)
  return {
    left: props.anchor === 'left' ? 0 : baseW,
    right: props.anchor === 'right' ? 0 : baseW,
    height: baseH,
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
  const spec = activePreset.value
  const ear = resolveEarMetrics()
  gl.useProgram(program)
  gl.uniform4f(uColorFront, spec.front[0], spec.front[1], spec.front[2], spec.front[3])
  gl.uniform4f(uColorMid, spec.mid[0], spec.mid[1], spec.mid[2], spec.mid[3])
  gl.uniform4f(uColorBack, spec.back[0], spec.back[1], spec.back[2], spec.back[3])
  gl.uniform3f(uScrim, spec.scrim[0], spec.scrim[1], spec.scrim[2])
  gl.uniform1f(uBrightness, spec.bright)
  gl.uniform1f(uContrast, spec.contrast)
  gl.uniform1f(uScale, spec.scale)
  gl.uniform1f(uDecayIntensity, activeDecayIntensity.value)
  gl.uniform1f(uContourMode, resolveContourCode(props.contourMode))
  gl.uniform1f(uRadius, Math.max(0, props.radius))
  gl.uniform1f(uEarLeft, ear.left)
  gl.uniform1f(uEarRight, ear.right)
  gl.uniform1f(uEarHeight, ear.height)
  gl.uniform1f(uExpanded, props.expanded ? 1 : 0)
  gl.uniform1f(uIsDark, spec.tone === 'dark' ? 1 : 0)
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
  uDecay = gl.getUniformLocation(program, 'uDecay')
  uDecayIntensity = gl.getUniformLocation(program, 'uDecayIntensity')
  uContourMode = gl.getUniformLocation(program, 'uContourMode')
  uRadius = gl.getUniformLocation(program, 'uRadius')
  uEarLeft = gl.getUniformLocation(program, 'uEarLeft')
  uEarRight = gl.getUniformLocation(program, 'uEarRight')
  uEarHeight = gl.getUniformLocation(program, 'uEarHeight')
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
  uDecay = null
  uDecayIntensity = null
  uContourMode = null
  uRadius = null
  uEarLeft = null
  uEarRight = null
  uEarHeight = null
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
  gl.useProgram(program)
  gl.bindVertexArray(vao)
  gl.uniform1f(uTime, elapsed)
  gl.uniform1f(uDecay, reducedMotion ? 0 : decayEnergy)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  gl.bindVertexArray(null)
}

function resize(): void {
  const canvasEl = canvasRef.value
  const rootEl = rootRef.value
  if (!gl || !program || !canvasEl || !rootEl || isContextLost || isDisposed) return

  const rect = rootEl.getBoundingClientRect()
  cssWidth = Math.max(1, rect.width)
  cssHeight = Math.max(1, rect.height)
  const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), MAX_DPR)

  let width = Math.max(1, Math.round(cssWidth * dpr * RENDER_SCALE))
  let height = Math.max(1, Math.round(cssHeight * dpr * RENDER_SCALE))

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
  gl.uniform2f(uSize, cssWidth, cssHeight)
  syncStaticUniforms()
  draw()
}

function shouldRunLoop(): boolean {
  return !isDisposed && !isContextLost && isInViewport && !reducedMotion && !props.paused && !document.hidden && Boolean(gl && program)
}

function animate(timestamp: number): void {
  animationFrame = 0
  if (!shouldRunLoop()) return

  if (!lastTimestamp) lastTimestamp = timestamp
  const dt = Math.min(Math.max((timestamp - lastTimestamp) / 1000, 0), 0.1)
  lastTimestamp = timestamp

  elapsed += dt * activeSpeed.value

  // Vue Bits DecayCard 非对称速度物理衰减（tau = 0.075s 触发 / tau = 0.54s 凝结复原）
  const ambientRest = 0.035
  if (decayImpulse > ambientRest) {
    const attackAlpha = 1 - Math.exp(-dt / TAU_ATTACK)
    decayEnergy += (decayImpulse - decayEnergy) * attackAlpha
    decayImpulse *= Math.exp(-dt / (TAU_RELEASE * 0.55))
    if (decayImpulse < ambientRest) decayImpulse = ambientRest
  } else {
    const releaseAlpha = 1 - Math.exp(-dt / TAU_RELEASE)
    decayEnergy += (ambientRest - decayEnergy) * releaseAlpha
  }

  draw()
  animationFrame = window.requestAnimationFrame(animate)
}

function startAnimation(): void {
  if (!gl || !program || isDisposed || isContextLost) return
  if (reducedMotion || props.paused || !isInViewport || document.hidden) {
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

/** 外部调用：在展开/收起切换或切换墨色预设瞬间注入液态消融脉冲。 */
function burst(strength = 0.88): void {
  if (isDisposed || reducedMotion || props.paused) return
  const clamped = Math.min(1.4, Math.max(0.15, Number.isFinite(strength) ? strength : 0.88))
  decayImpulse = Math.max(decayImpulse, clamped)
  decayEnergy = Math.max(decayEnergy, clamped * 0.36)
  startAnimation()
}

defineExpose({ burst })

function syncReducedMotion(): void {
  const next = readReducedMotion()
  if (next === reducedMotion) return
  reducedMotion = next
  if (reducedMotion) {
    decayEnergy = 0
    decayImpulse = 0
    stopAnimation()
    draw()
  } else {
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
    activePresetId,
    activeDecayIntensity,
    () => props.contourMode,
    () => props.anchor,
    () => props.radius,
    () => props.earWidth,
    () => props.earHeight,
    () => props.expanded,
  ],
  () => {
    syncStaticUniforms()
    if (!animationFrame) draw()
  },
)

watch(
  () => props.activeBurstKey,
  (next, prev) => {
    if (next !== undefined && next !== prev) burst(0.88)
  },
)

watch(inkPresetBurstSeq, (next, prev) => {
  if (next > prev) burst(0.92)
})

watch(
  () => [props.reduced, props.paused] as const,
  ([, isPaused]) => {
    syncReducedMotion()
    if (isPaused) stopAnimation()
    else startAnimation()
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

  htmlMutationObserver = new MutationObserver(syncReducedMotion)
  htmlMutationObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-reduced-motion'],
  })

  if (!initGL()) return
  resize()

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
  resizeObserver?.disconnect()
  resizeObserver = null
  intersectionObserver?.disconnect()
  intersectionObserver = null
  htmlMutationObserver?.disconnect()
  htmlMutationObserver = null
  motionMediaQuery?.removeEventListener('change', syncReducedMotion)
  motionMediaQuery = null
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
      `decay-neuro-backdrop--${activePreset.tone}`,
      { 'is-webgl-ready': supported },
    ]"
    :data-ink-preset="activePresetId"
    :data-ink-tone="activePreset.tone"
    aria-hidden="true"
  >
    <canvas ref="canvasRef" class="decay-neuro-backdrop__canvas" />
    <div v-if="!supported" class="decay-neuro-backdrop__fallback" />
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
