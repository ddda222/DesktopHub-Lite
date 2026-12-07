<script setup lang="ts">
/**
 * CrystalCausticBackdrop — 流晶主题正式可复用「丝纸焦散水光」WebGL2 背景组件。
 *
 * 特性：
 * - 博物馆级棉质丝纸基底（#F8F9FB 浅色 / #0B0D12 深色）+ 双交错水体漂移 + 三族非正交正弦焦散波纹 + 偶发冰蓝星芒；
 * - 0.75× 渲染缩放、DPR 上限 2；支持 speed（dt*speed 增量积分，平滑变速无相位跳变）与 intensity 实时微调；
 * - 自动响应系统 `prefers-reduced-motion` 与应用内 `<html data-reduced-motion="1">`、离屏（IntersectionObserver）及 `document.hidden` 自动停帧休眠；
 * - 卸载或退出流晶主题时主动销毁着色器/VAO 并调用 `WEBGL_lose_context` 彻底释放显存与 WebGL2 Context。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

export type CrystalCausticVariant = 'light' | 'dark'

const props = withDefaults(
  defineProps<{
    /** 视觉明暗变体：light 为棉质丝纸浅底，dark 为深墨暗底 */
    variant?: CrystalCausticVariant
    /** 焦散细丝与交汇高光强度倍率（0.4 ~ 2.5，默认 1.1） */
    intensity?: number
    /** 水波流动性倍率（0.3 ~ 3.5，默认 1.6） */
    speed?: number
    /** 保留绘制缓冲，使上层 drawDom 液态玻璃控件可直接采样折射实时水光 */
    preserveBuffer?: boolean
  }>(),
  {
    variant: 'light',
    intensity: 1.1,
    speed: 1.6,
    preserveBuffer: true,
  },
)

const MAX_DPR = 2
const RENDER_SCALE = 0.75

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
uniform float uTime;
uniform float uVariant;
uniform float uIntensity;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    sum += amp * valueNoise(p);
    p = rot * p * 2.03 + vec2(11.7, 5.3);
    amp *= 0.5;
  }
  return sum;
}

vec3 causticField(vec2 p, float t) {
  vec2 driftA = vec2(t * 0.115, t * 0.072);
  vec2 driftB = vec2(-t * 0.088, t * 0.064);

  float n1 = fbm(p * 0.85 + driftA);
  float n2 = fbm(p * 0.85 + vec2(5.2, 1.3) + driftB);
  vec2 q = p + (vec2(n1, n2) - 0.5) * 1.85;

  vec2 r = q + vec2(
    sin(q.y * 1.95 + t * 0.44),
    cos(q.x * 1.60 - t * 0.36)
  ) * 0.36;

  float ripple = sin(t * 0.48 + (q.x - q.y) * 0.9) * 0.28;
  float s1 = sin(r.x * 3.05 + r.y * 1.20 + t * 0.42);
  float s2 = sin(r.x * -1.35 + r.y * 3.35 - t * 0.34);
  float s3 = sin((r.x + r.y) * 2.55 + 0.90 + t * 0.26 + ripple);

  float ridge1 = pow(1.0 - abs(s1), 13.0);
  float ridge2 = pow(1.0 - abs(s2), 13.0);
  float ridge3 = pow(1.0 - abs(s3), 17.0);

  float halo1 = pow(1.0 - abs(s1), 3.0);
  float halo2 = pow(1.0 - abs(s2), 3.0);
  float halo3 = pow(1.0 - abs(s3), 3.0);

  float fade1 = 0.46 + 0.54 * smoothstep(0.14, 0.84, n1);
  float fade2 = 0.46 + 0.54 * smoothstep(0.14, 0.84, n2);
  float fade3 = 0.46 + 0.54 * smoothstep(0.14, 0.84, 1.0 - n1);

  float pool = fbm(p * 0.56 + driftA * 0.85 + 11.2);
  float poolMask = smoothstep(0.28, 0.80, pool);

  float lines = (
    ridge1 * 0.96 * fade1 +
    ridge2 * 0.88 * fade2 +
    ridge3 * 0.54 * fade3
  ) * (0.56 + 0.44 * poolMask);
  lines += (
    halo1 * 0.120 * fade1 +
    halo2 * 0.100 * fade2 +
    halo3 * 0.062 * fade3
  ) * (0.38 + 0.62 * poolMask);

  float gate = smoothstep(0.46, 0.72, fbm(p * 0.48 + vec2(3.1, 7.4) + driftA * 0.95));
  float sparks = (
    ridge1 * ridge2 * 1.90 +
    ridge2 * ridge3 * 1.30 +
    ridge1 * ridge3 * 1.10
  ) * (0.32 + 0.68 * gate);

  return vec3(clamp(lines, 0.0, 1.0), clamp(sparks, 0.0, 1.0), pool);
}

void main() {
  float minSide = max(min(uResolution.x, uResolution.y), 1.0);
  vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution) / minSide;

  float t = uTime;
  vec2 p = uv * 4.3;

  vec3 field = causticField(p, t);
  float lines = field.x;
  float sparks = field.y;
  float pool = field.z;

  float intensity = clamp(uIntensity, 0.0, 4.0);

  vec2 fc = gl_FragCoord.xy;
  float grain = hash21(fc + 0.37) - 0.5;
  float fiberA = valueNoise(vec2(fc.x * 0.55, fc.y * 0.16) + 7.3);
  float fiberB = valueNoise(vec2(fc.x * 0.14, fc.y * 0.62) + 21.7);
  float fiber = (fiberA + fiberB) * 0.5 - 0.5;

  float vig = smoothstep(0.38, 1.12, length(uv * vec2(0.92, 1.0)));

  vec3 col;

  if (uVariant < 0.5) {
    vec3 paper = vec3(0.9725, 0.9765, 0.9843);
    paper *= 0.978 + 0.036 * pool;

    vec3 ink = vec3(0.4235, 0.6353, 0.8627);
    vec3 ice = vec3(0.4510, 0.8235, 0.9922);

    col = paper;
    col = mix(col, ink, clamp(lines * 0.27 * intensity, 0.0, 1.0));
    col = mix(col, vec3(1.0), clamp(sparks * 0.42 * intensity, 0.0, 1.0));
    col = mix(col, ice, clamp(sparks * 0.20 * intensity, 0.0, 1.0));
    col += vec3(0.012, 0.020, 0.030) * sparks * intensity;
    col += grain * 0.014 + fiber * 0.010;
    col *= 1.0 - 0.038 * vig;
  } else {
    vec3 base = vec3(0.0431, 0.0510, 0.0706);
    base *= 0.94 + 0.12 * pool;

    vec3 glow = vec3(0.3529, 0.5882, 0.8627);
    vec3 ice = vec3(0.4902, 0.8275, 0.9882);

    col = base;
    col = mix(col, glow, clamp(lines * 0.16 * intensity, 0.0, 1.0));
    col += glow * clamp(sparks * 0.14 * intensity, 0.0, 1.0);
    col += ice * clamp(sparks * 0.05 * intensity, 0.0, 1.0);
    col += glow * smoothstep(0.55, 0.95, pool) * 0.022 * intensity;
    col += grain * 0.012 + fiber * 0.008;
    col *= 1.0 - 0.100 * vig;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`

const rootRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const supported = ref(true)

let gl: WebGL2RenderingContext | null = null
let program: WebGLProgram | null = null
let vao: WebGLVertexArrayObject | null = null
let uResolution: WebGLUniformLocation | null = null
let uTime: WebGLUniformLocation | null = null
let uVariant: WebGLUniformLocation | null = null
let uIntensity: WebGLUniformLocation | null = null

let resizeObserver: ResizeObserver | null = null
let intersectionObserver: IntersectionObserver | null = null
let htmlMutationObserver: MutationObserver | null = null
let motionMediaQuery: MediaQueryList | null = null
let dprMediaQuery: MediaQueryList | null = null
let dprMediaHandler: (() => void) | null = null
let animationFrame = 0
let lastTimestamp = 0
let elapsed = 0
let isContextLost = false
let isDisposed = false
let isInViewport = true
let reducedMotion = false

function normalizeIntensity(value: number): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 1.1
  return Math.min(Math.max(numeric, 0), 4)
}

function normalizeSpeed(value: number): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 1.6
  return Math.min(Math.max(numeric, 0.3), 3.5)
}

function readReducedMotion(): boolean {
  const appReduced = document.documentElement.dataset.reducedMotion === '1'
  const sysReduced = motionMediaQuery ? motionMediaQuery.matches : false
  return appReduced || sysReduced
}

function createShader(glCtx: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = glCtx.createShader(type)
  if (!shader) return null
  glCtx.shaderSource(shader, source)
  glCtx.compileShader(shader)
  if (!glCtx.getShaderParameter(shader, glCtx.COMPILE_STATUS)) {
    console.warn('[CrystalCausticBackdrop] 着色器编译失败:', glCtx.getShaderInfoLog(shader))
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
    console.warn('[CrystalCausticBackdrop] 着色程序链接失败:', glCtx.getProgramInfoLog(prog))
    glCtx.deleteProgram(prog)
    return null
  }
  return prog
}

function buildPipeline(): boolean {
  if (!gl) return false
  program = createProgram(gl, VERTEX_SRC, FRAGMENT_SRC)
  if (!program) return false

  uResolution = gl.getUniformLocation(program, 'uResolution')
  uTime = gl.getUniformLocation(program, 'uTime')
  uVariant = gl.getUniformLocation(program, 'uVariant')
  uIntensity = gl.getUniformLocation(program, 'uIntensity')

  vao = gl.createVertexArray()
  if (!vao) {
    gl.deleteProgram(program)
    program = null
    return false
  }

  gl.useProgram(program)
  gl.uniform1f(uVariant, props.variant === 'dark' ? 1 : 0)
  gl.uniform1f(uIntensity, normalizeIntensity(props.intensity))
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
  uTime = null
  uVariant = null
  uIntensity = null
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
    preserveDrawingBuffer: props.preserveBuffer,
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

function draw(seconds: number): void {
  if (!gl || !program || !vao || isContextLost || isDisposed) return
  gl.useProgram(program)
  gl.bindVertexArray(vao)
  gl.uniform1f(uTime, seconds)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  gl.bindVertexArray(null)
}

function resize(): void {
  const canvasEl = canvasRef.value
  const rootEl = rootRef.value
  if (!gl || !program || !canvasEl || !rootEl || isContextLost || isDisposed) return

  const rect = rootEl.getBoundingClientRect()
  const cssWidth = Math.max(1, rect.width)
  const cssHeight = Math.max(1, rect.height)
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
  draw(elapsed)
}

function animate(timestamp: number): void {
  animationFrame = 0
  if (isDisposed || isContextLost || !isInViewport || reducedMotion || !gl || !program) return

  if (!lastTimestamp) lastTimestamp = timestamp
  const dt = Math.min(Math.max((timestamp - lastTimestamp) / 1000, 0), 0.1)
  lastTimestamp = timestamp
  elapsed += dt * normalizeSpeed(props.speed)

  draw(elapsed)
  animationFrame = window.requestAnimationFrame(animate)
}

function startAnimation(): void {
  if (isDisposed || isContextLost || !isInViewport || !gl || !program) return
  if (animationFrame || document.hidden) return

  if (reducedMotion) {
    draw(elapsed)
    return
  }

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

function syncReducedMotion(): void {
  const next = readReducedMotion()
  if (next === reducedMotion) return
  reducedMotion = next
  if (reducedMotion) {
    stopAnimation()
    draw(elapsed)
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
  uResolution = null
  uTime = null
  uVariant = null
  uIntensity = null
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
  () => props.variant,
  (value) => {
    if (!gl || !program || isContextLost) return
    gl.useProgram(program)
    gl.uniform1f(uVariant, value === 'dark' ? 1 : 0)
    if (!animationFrame) draw(elapsed)
  },
)

watch(
  () => props.intensity,
  (value) => {
    if (!gl || !program || isContextLost) return
    gl.useProgram(program)
    gl.uniform1f(uIntensity, normalizeIntensity(value))
    if (!animationFrame) draw(elapsed)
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
    class="crystal-caustic-backdrop"
    :class="`crystal-caustic-backdrop--${variant}`"
    aria-hidden="true"
  >
    <canvas ref="canvasRef" class="crystal-caustic-backdrop__canvas" />
    <div v-if="!supported" class="crystal-caustic-backdrop__fallback" />
  </div>
</template>

<style scoped>
.crystal-caustic-backdrop {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  background: #f8f9fb;
}

.crystal-caustic-backdrop--dark {
  background: #0b0d12;
}

.crystal-caustic-backdrop__canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.crystal-caustic-backdrop__fallback {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(120% 90% at 28% 18%, rgba(125, 211, 252, 0.14), transparent 60%),
    radial-gradient(90% 70% at 80% 84%, rgba(120, 165, 215, 0.14), transparent 62%);
}

.crystal-caustic-backdrop--dark .crystal-caustic-backdrop__fallback {
  background:
    radial-gradient(120% 90% at 28% 18%, rgba(90, 150, 220, 0.14), transparent 60%),
    radial-gradient(90% 70% at 80% 84%, rgba(125, 211, 252, 0.08), transparent 62%);
}
</style>
