/**
 * 设置窗口整体背景 WebGL2 流光内照渲染层（单 Canvas、透明 Alpha 圆角裁切、按需停帧）。
 * - 挂载于 `.win > .liquid-surface` 最底层，完整覆盖左侧侧边栏与右侧主内容区，外角 alpha=0 不露直角黑框；
 * - 将 6 层柔和边缘流光、双彗星、8x8 Bayer 像素微光与 4 种内缘点阵公式迁移到整窗外缘承载，中心阅读区施加平滑压暗护城河；
 * - 「悬停点亮」模式下窗口内或调参脉冲时动态响应，移出后平滑回落至柔和静态氛围并停止 RAF 循环（0% GPU 闲置占用）。
 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import {
  INNER_LIT_PALETTES,
  findInnerLitPaletteIndex,
  findInnerLitSurface,
  hexToRgbTuple,
  loadInnerLitConfig,
  subscribeInnerLitConfig,
  type InnerLitConfig,
} from '@/lib/innerLitConfig'

export interface InnerLitLayerHandle {
  /** 调参交互时短暂唤醒整窗背景动态流光，结束后平滑回落至稳态。 */
  pulseTuning: () => void
}

export interface InnerLitLayerProps {
  hostRef: React.RefObject<HTMLElement | null>
  enabled: boolean
  reducedMotion: boolean
  windowVisible?: boolean
}

const RESTING_AMBIENT_HOVER = 0.44
const TUNING_PULSE_MS = 1800

const VS_SRC = `#version 300 es
precision highp float;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}`

const FS_SRC = `#version 300 es
precision highp float;

out vec4 fragColor;

uniform vec2 uResolution;
uniform float uDpr;
uniform float uLoop;
uniform float uHover;
uniform float uTheme;
uniform vec2 uPointer;

uniform vec4 uCard;
uniform float uRadius;
uniform float uCornerExp;

uniform float uIntensity;
uniform float uHueW;
uniform float uReach;
uniform float uTextGuard;

uniform vec3 uStainA, uHueAA, uHueBA, uBrightA;
uniform vec3 uStainB, uHueAB, uHueBB, uBrightB;
uniform int uDotTypeA;
uniform int uDotTypeB;
uniform float uPaletteMix;

uniform vec3 uBaseTop;
uniform vec3 uBaseBot;
uniform float uBaseAlpha;

uniform vec2 uComet1;
uniform vec2 uComet2;

const float TAU = 6.28318530718;

float turn(float n) {
  return TAU * n * uLoop;
}

float breath(float n, float phase) {
  return 0.5 + 0.5 * sin(turn(n) + phase);
}

float sdSuperBox(vec2 p, vec2 b, float r, float n) {
  vec2 q = abs(p) - b + vec2(r);
  vec2 m = max(q, 0.0);
  float corner = pow(pow(m.x, n) + pow(m.y, n), 1.0 / n) - r;
  float inside = min(max(q.x, q.y), 0.0);
  return inside + corner;
}

float smoothDepth(vec2 p, vec4 rect) {
  float eL = max(p.x - rect.x, 0.0);
  float eR = max(rect.x + rect.z - p.x, 0.0);
  float eT = max(p.y - rect.y, 0.0);
  float eB = max(rect.y + rect.w - p.y, 0.0);
  float K = 22.0;
  float s = exp(-eL / K) + exp(-eR / K) + exp(-eT / K) + exp(-eB / K);
  return max(-K * log(max(s, 1e-6)), 0.0);
}

vec2 perimeterPoint(float t, vec4 rect) {
  float w = rect.z;
  float h = rect.w;
  float perim = 2.0 * (w + h);
  float s = fract(t) * perim;
  if (s < w) return vec2(rect.x + s, rect.y);
  s -= w;
  if (s < h) return vec2(rect.x + w, rect.y + s);
  s -= h;
  if (s < w) return vec2(rect.x + w - s, rect.y + h);
  s -= w;
  return vec2(rect.x, rect.y + h - s);
}

float bayer8(ivec2 c) {
  int x = c.x & 7;
  int y = c.y & 7;
  int v = 0;
  int mask = 4;
  for (int i = 0; i < 3; i++) {
    int xb = (x & mask) != 0 ? 1 : 0;
    int yb = (y & mask) != 0 ? 1 : 0;
    v = (v << 2) | ((xb ^ yb) << 1) | yb;
    mask >>= 1;
  }
  return float(v) / 64.0;
}

void evalLightLayersWithDepth(
  vec2 p,
  float depth,
  vec2 c1,
  vec2 c2,
  float hueW,
  vec3 hueA,
  vec3 hueB,
  out float stain,
  out float hue,
  out vec3 hueCol,
  out float bright,
  out float comets
) {
  float frontStain = 28.0 * sin(0.007 * p.x + turn(3.0)) * cos(0.006 * p.y - turn(2.0) + 0.6);
  stain = exp(-max(depth - 14.0 - frontStain, 0.0) / (2.0 * hueW)) * (0.82 + 0.18 * breath(4.0, 0.0));

  float frontHue = 22.0 * sin(0.014 * p.x - turn(7.0) + 1.3) + 14.0 * sin(0.018 * p.y + turn(9.0));
  hue = exp(-max(depth - 6.0 - frontHue, 0.0) / (1.15 * hueW))
      * (0.62 + 0.38 * sin(0.006 * p.x + 0.004 * p.y + turn(5.0)))
      * (0.86 + 0.14 * breath(6.0, 1.0));

  float side = smoothstep(-0.26, 0.26, sin(0.005 * p.x - 0.0035 * p.y + turn(3.0)) + 0.38 * sin(0.009 * p.y + turn(4.0)));
  hueCol = mix(hueA, hueB, side);

  float frontBright = 10.0 * sin(0.025 * p.x + turn(13.0)) + 8.0 * sin(0.028 * p.y - turn(11.0));
  float f1 = 0.5 + 0.5 * sin(0.010 * p.x - 0.005 * p.y - turn(8.0) + 0.7);
  float f2 = 0.5 + 0.5 * sin(0.012 * p.y + 0.004 * p.x + turn(6.0) + 2.0);
  float field = 0.70 * f1 * f1 + 0.45 * f2 * f2;
  bright = exp(-max(depth - 2.0 - frontBright, 0.0) / (0.45 * hueW)) * field * (0.72 + 0.28 * breath(10.0, 2.0));

  float r1 = length(p - c1);
  float r2 = length(p - c2);
  float g1 = exp(-(r1 * r1) / (180.0 * 180.0));
  float g2 = exp(-(r2 * r2) / (180.0 * 180.0));
  comets = (g1 + g2) * exp(-depth / (0.95 * hueW));
}

float evalDotFormula(int kind, float d, float a, vec2 q) {
  if (kind == 0) {
    return 0.5 + 0.5 * sin(0.14 * d - turn(16.0));
  } else if (kind == 1) {
    return 0.5 + 0.5 * sin(0.11 * d - turn(12.0)) * cos(8.0 * a + turn(4.0));
  } else if (kind == 2) {
    return clamp(0.5 + (sin(0.03 * q.x + turn(5.0)) + sin(0.045 * q.y - turn(7.0)) + sin(0.02 * (q.x + q.y) + turn(4.0))) / 4.0, 0.0, 1.0);
  } else {
    return 0.5 + 0.5 * sin(0.09 * d + 3.0 * a - turn(11.0));
  }
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, (uResolution.y * uDpr) - gl_FragCoord.y) / uDpr;

  if (uCard.z <= 1.0 || uCard.w <= 1.0) {
    discard;
  }

  vec2 halfSize = uCard.zw * 0.5;
  vec2 center = uCard.xy + halfSize;
  float r = min(uRadius, min(halfSize.x, halfSize.y));
  float sd = sdSuperBox(p - center, halfSize, r, uCornerExp);
  float aa = 0.9 / uDpr;
  float winMask = 1.0 - smoothstep(-aa, aa, sd);

  if (winMask <= 0.001) {
    discard;
  }

  vec3 stainCol  = mix(uStainA,  uStainB,  uPaletteMix);
  vec3 hueACol   = mix(uHueAA,   uHueAB,   uPaletteMix);
  vec3 hueBCol   = mix(uHueBA,   uHueBB,   uPaletteMix);
  vec3 brightCol = mix(uBrightA, uBrightB, uPaletteMix);

  float tY = clamp((p.y - uCard.y) / max(uCard.w, 1.0), 0.0, 1.0);
  vec3 surfaceBase = mix(uBaseTop, uBaseBot, tY);

  float depth = smoothDepth(p, uCard);
  float stain, hue, bright, comets;
  vec3 hueCol;
  evalLightLayersWithDepth(p, depth, uComet1, uComet2, uHueW, hueACol, hueBCol, stain, hue, hueCol, bright, comets);

  // 中心阅读护城河：靠近窗口中部平滑收暗，避免背景干扰设置项与控件对比度
  vec2 normC = (p - center) / max(halfSize, vec2(1.0));
  float centerRadial = length(normC);
  float centerCalm = smoothstep(0.20, 0.98, centerRadial);
  float guardFloor = mix(1.0, 0.28, uTextGuard);
  float guardFull  = mix(guardFloor, 1.0, centerCalm);
  float guardStain = mix(mix(1.0, 0.52, uTextGuard), 1.0, centerCalm);
  float guardPixel = mix(mix(1.0, 0.34, uTextGuard), 1.0, centerCalm);

  float low = 0.85 + 0.25 * smoothstep(-0.4, 1.0, normC.y);
  vec3 cometCol = mix(hueCol, vec3(1.0), 0.22);

  vec3 rawLight = (hueCol * hue * 0.44 + brightCol * bright * 0.28 + cometCol * comets * 0.36)
                * low * guardFull * uHover * uIntensity;

  float inward = max(-sd, 0.0);
  float sheenWave = 0.5 + 0.5 * sin(0.015 * p.x + 0.011 * p.y - turn(12.0));
  float sheen = exp(-depth / 10.0) * (0.35 + 0.45 * sheenWave * sheenWave + 0.75 * comets) * (0.82 + 0.18 * breath(14.0, 0.4));
  float rim = exp(-pow((inward - 0.8) / 0.6, 2.0));
  float ptrDist = length(p - uPointer);
  float maxHalf = max(halfSize.x, halfSize.y);
  float facing = exp(-pow(ptrDist / (0.85 * maxHalf), 2.0));
  float whiteEdgeRaw = (sheen * (0.20 + 0.28 * facing) + rim * (0.18 + 0.32 * facing + 0.24 * comets))
                     * uHover * uIntensity * 0.42;
  float whiteEdge = 1.0 - exp(-max(whiteEdgeRaw, 0.0) * 1.1);
  float idleRim = (0.08 + 0.14 * exp(-(ptrDist * ptrDist) / (320.0 * 320.0))) * rim;

  bool needDark = uTheme < 0.999;
  bool needLight = uTheme > 0.001;
  vec3 midHue = mix(hueACol, hueBCol, 0.5);
  vec3 darkCol = vec3(0.0);
  vec3 lightCol = vec3(0.0);

  if (needDark) {
    darkCol = mix(surfaceBase, stainCol, clamp(0.76 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
    darkCol += 1.0 - exp(-rawLight * 0.92);
    darkCol += vec3(whiteEdge * 0.48 + idleRim);
  }

  if (needLight) {
    lightCol = mix(surfaceBase, midHue, clamp(0.18 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
    float peak = max(max(rawLight.r, rawLight.g), rawLight.b);
    if (peak > 1e-4) {
      vec3 tint = rawLight / peak;
      float tintAmt = (1.0 - exp(-peak * 1.4)) * 0.50;
      lightCol = mix(lightCol, tint, clamp(tintAmt, 0.0, 1.0));
    }
    lightCol += vec3(whiteEdge * 0.28);
    lightCol = mix(lightCol, vec3(0.78, 0.78, 0.84), rim * 0.28 * (1.0 - uHover * 0.4));
  }

  // 内缘几何点阵氛围（实时响应 4 套公式与 Dot reach 滑块，向窗口中心平滑淡出）
  if (uHover > 0.001 && uIntensity > 0.001 && depth < uReach) {
    float pitch = 13.0;
    vec2 cell = floor(p / pitch);
    vec2 q = (cell + 0.5) * pitch;
    float dEdge = smoothDepth(q, uCard);
    if (dEdge < uReach) {
      float a = atan(q.y - center.y, q.x - center.x);
      float vA = evalDotFormula(uDotTypeA, dEdge, a, q);
      float vB = evalDotFormula(uDotTypeB, dEdge, a, q);
      float v = mix(vA, vB, uPaletteMix);

      float fade = pow(clamp(1.0 - dEdge / max(uReach, 1.0), 0.0, 1.0), 1.85) * uHover * guardPixel;
      float val = v * fade;
      float dotRadius = 0.35 + 1.05 * val;
      float strength = (0.06 + 0.28 * val) * uIntensity;

      float distToDot = length(p - q);
      float dotMask = 1.0 - smoothstep(dotRadius - aa, dotRadius + aa, distToDot);
      if (needDark) {
        vec3 darkDotCol = mix(midHue, vec3(0.92, 0.96, 1.0), 0.28);
        darkCol += darkDotCol * dotMask * strength;
      }
      if (needLight) {
        vec3 lightDotCol = mix(midHue, vec3(0.18, 0.20, 0.28), 0.25);
        lightCol = mix(lightCol, lightDotCol, clamp(dotMask * strength * 0.55, 0.0, 1.0));
      }
    }
  }

  // 8x8 Bayer 有序像素微光：直接复用主光场求值，消除第二次三角/指数计算
  if (uHover > 0.001 && uIntensity > 0.001 && depth < 1.55 * uHueW + 28.0) {
    if (needDark) {
      float cellSz = 3.8;
      vec2 cellIdx = floor(p / cellSz);
      vec2 cellCenter = (cellIdx + 0.5) * cellSz;
      float lvl = clamp((0.55 * hue + 0.9 * bright + 0.8 * comets - 0.12) * uHover * uIntensity, 0.0, 1.0);
      if (lvl > bayer8(ivec2(cellIdx)) + 0.02) {
        vec2 local = abs(p - cellCenter);
        float halfSq = cellSz * 0.35;
        float sq = 1.0 - smoothstep(halfSq - aa, halfSq + aa, max(local.x, local.y));
        vec3 pxCol = mix(hueCol, vec3(1.0), 0.45);
        darkCol += pxCol * sq * 0.16 * guardPixel;
      }
    }
    if (needLight) {
      float cellSzL = 3.5;
      vec2 cellIdxL = floor(p / cellSzL);
      vec2 cellCenterL = (cellIdxL + 0.5) * cellSzL;
      float lvlL = clamp((0.35 * hue + 1.1 * bright + 0.8 * comets - 0.34) * uHover * uIntensity, 0.0, 1.0);
      if (lvlL > bayer8(ivec2(cellIdxL)) + 0.02) {
        vec2 localL = abs(p - cellCenterL);
        float halfSqL = cellSzL * 0.35;
        float sqL = 1.0 - smoothstep(halfSqL - aa, halfSqL + aa, max(localL.x, localL.y));
        lightCol = mix(lightCol, hueCol * 0.85, clamp(sqL * 0.16 * guardPixel, 0.0, 1.0));
      }
    }
  }

  vec3 winCol = clamp(needDark && needLight ? mix(darkCol, lightCol, uTheme) : (needLight ? lightCol : darkCol), 0.0, 1.0);
  float glowEnergy = clamp(max(max(rawLight.r, rawLight.g), rawLight.b) * 0.75 + whiteEdge * 0.9 + idleRim, 0.0, 1.0);
  float winA = clamp(uBaseAlpha + glowEnergy * (1.0 - uBaseAlpha), 0.0, 1.0);
  fragColor = vec4(winCol * winA * winMask, winA * winMask);
}`

function perimeterPointTs(phase: number, w: number, h: number): [number, number] {
  const perim = 2 * (w + h)
  let s = (phase - Math.floor(phase)) * perim
  if (s < w) return [s, 0]
  s -= w
  if (s < h) return [w, s]
  s -= h
  if (s < w) return [w - s, h]
  s -= w
  return [0, h - s]
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

const InnerLitLayer = forwardRef<InnerLitLayerHandle, InnerLitLayerProps>(
  function InnerLitLayer({ hostRef, enabled, reducedMotion, windowVisible = true }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const reducedRef = useRef(reducedMotion)
    reducedRef.current = reducedMotion
    const visibleRef = useRef(windowVisible)
    visibleRef.current = windowVisible

    const controllerRef = useRef<{ pulseTuning: () => void; syncVisibility: () => void }>({
      pulseTuning: () => {},
      syncVisibility: () => {},
    })

    useEffect(() => {
      controllerRef.current.syncVisibility()
    }, [windowVisible, reducedMotion])

    useImperativeHandle(
      ref,
      () => ({
        pulseTuning: () => controllerRef.current.pulseTuning(),
      }),
      [],
    )

    useEffect(() => {
      if (!enabled) return
      const canvas = canvasRef.current
      const host = hostRef.current
      if (!canvas || !host) return

      const gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'low-power',
      })
      if (!gl) return

      const compile = (type: number, src: string): WebGLShader | null => {
        const sh = gl.createShader(type)
        if (!sh) return null
        gl.shaderSource(sh, src)
        gl.compileShader(sh)
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          gl.deleteShader(sh)
          return null
        }
        return sh
      }

      const vs = compile(gl.VERTEX_SHADER, VS_SRC)
      const fs = compile(gl.FRAGMENT_SHADER, FS_SRC)
      if (!vs || !fs) {
        if (vs) gl.deleteShader(vs)
        if (fs) gl.deleteShader(fs)
        return
      }

      const prog = gl.createProgram()
      if (!prog) {
        gl.deleteShader(vs)
        gl.deleteShader(fs)
        return
      }
      gl.attachShader(prog, vs)
      gl.attachShader(prog, fs)
      gl.linkProgram(prog)
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog)
        gl.deleteShader(vs)
        gl.deleteShader(fs)
        return
      }

      const vao = gl.createVertexArray()
      gl.bindVertexArray(vao)
      gl.useProgram(prog)

      const loc = (name: string) => gl.getUniformLocation(prog, name)
      const U = {
        uResolution: loc('uResolution'),
        uDpr: loc('uDpr'),
        uLoop: loc('uLoop'),
        uHover: loc('uHover'),
        uTheme: loc('uTheme'),
        uPointer: loc('uPointer'),
        uCard: loc('uCard'),
        uRadius: loc('uRadius'),
        uCornerExp: loc('uCornerExp'),
        uIntensity: loc('uIntensity'),
        uHueW: loc('uHueW'),
        uReach: loc('uReach'),
        uTextGuard: loc('uTextGuard'),
        uStainA: loc('uStainA'),
        uHueAA: loc('uHueAA'),
        uHueBA: loc('uHueBA'),
        uBrightA: loc('uBrightA'),
        uStainB: loc('uStainB'),
        uHueAB: loc('uHueAB'),
        uHueBB: loc('uHueBB'),
        uBrightB: loc('uBrightB'),
        uDotTypeA: loc('uDotTypeA'),
        uDotTypeB: loc('uDotTypeB'),
        uPaletteMix: loc('uPaletteMix'),
        uBaseTop: loc('uBaseTop'),
        uBaseBot: loc('uBaseBot'),
        uBaseAlpha: loc('uBaseAlpha'),
        uComet1: loc('uComet1'),
        uComet2: loc('uComet2'),
      }

      let config: InnerLitConfig = loadInnerLitConfig()
      let paletteIndex = findInnerLitPaletteIndex(config.paletteId)
      let prevPaletteIndex = paletteIndex
      let paletteBlend = 1.0
      let currSurface = findInnerLitSurface(config.surfaceId)
      let prevSurface = currSurface
      let surfaceBlend = 1.0
      let themeMix = config.tone === 'light' ? 1.0 : 0.0
      let themeTarget = themeMix

      let stageW = 1
      let stageH = 1
      let stageOriginLeft = 0
      let stageOriginTop = 0
      let dpr = 1
      let radius = 20
      let loopClock = 0.14
      let hover = config.triggerMode === 'always' ? 1.0 : RESTING_AMBIENT_HOVER
      let isHovered = false
      let windowFocused = typeof document !== 'undefined' ? document.hasFocus() : true
      let pulseUntil = 0
      let pointerActiveUntil = 0
      let pointerX = 600
      let pointerY = 48
      let rafId: number | null = null
      let sleepTimer: number | null = null
      let scheduledDueAt = 0
      let pulseTimer: number | null = null
      let lastTime = 0

      const readPaletteRgb = (idx: number) => {
        const p = INNER_LIT_PALETTES[idx]
        return {
          stain: hexToRgbTuple(p.stain),
          hueA: hexToRgbTuple(p.hueA),
          hueB: hexToRgbTuple(p.hueB),
          bright: hexToRgbTuple(p.bright),
          dotType: p.dotType,
        }
      }
      let palRgbA = readPaletteRgb(prevPaletteIndex)
      let palRgbB = readPaletteRgb(paletteIndex)
      let surfTopA = hexToRgbTuple(prevSurface.baseTop)
      let surfTopB = hexToRgbTuple(currSurface.baseTop)
      let surfBotA = hexToRgbTuple(prevSurface.baseBot)
      let surfBotB = hexToRgbTuple(currSurface.baseBot)

      const measureStage = () => {
        const rect = canvas.getBoundingClientRect()
        stageOriginLeft = rect.left
        stageOriginTop = rect.top
        stageW = Math.max(1, rect.width)
        stageH = Math.max(1, rect.height)
        // 设置窗面积大且边缘由外层圆角裁剪，1x 渲染像素量直降 75%，柔和流光观感几乎无差异
        dpr = Math.min(window.devicePixelRatio || 1, 1.0)
        const targetW = Math.round(stageW * dpr)
        const targetH = Math.round(stageH * dpr)
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW
          canvas.height = targetH
        }
        const cs = window.getComputedStyle(host)
        const parsedRadius = parseFloat(cs.borderTopLeftRadius)
        radius = Number.isFinite(parsedRadius) && parsedRadius > 0 ? parsedRadius : 20
      }

      const drawFrame = () => {
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.useProgram(prog)
        gl.bindVertexArray(vao)

        if (!isHovered) {
          pointerX = stageW - Math.min(120, stageW * 0.2)
          pointerY = Math.min(80, stageH * 0.18)
        }

        gl.uniform2f(U.uResolution, stageW, stageH)
        gl.uniform1f(U.uDpr, dpr)
        gl.uniform1f(U.uLoop, loopClock)
        gl.uniform1f(U.uHover, hover)
        gl.uniform1f(U.uTheme, themeMix)
        gl.uniform2f(U.uPointer, pointerX, pointerY)

        gl.uniform4f(U.uCard, 0, 0, stageW, stageH)
        gl.uniform1f(U.uRadius, radius)
        gl.uniform1f(U.uCornerExp, config.cornerExp)

        gl.uniform1f(U.uIntensity, config.intensity / 100)
        gl.uniform1f(U.uHueW, Math.max(48, config.hueW * 1.15))
        gl.uniform1f(U.uReach, config.reach)
        gl.uniform1f(U.uTextGuard, config.guard / 100)

        gl.uniform3fv(U.uStainA, palRgbA.stain)
        gl.uniform3fv(U.uHueAA, palRgbA.hueA)
        gl.uniform3fv(U.uHueBA, palRgbA.hueB)
        gl.uniform3fv(U.uBrightA, palRgbA.bright)

        gl.uniform3fv(U.uStainB, palRgbB.stain)
        gl.uniform3fv(U.uHueAB, palRgbB.hueA)
        gl.uniform3fv(U.uHueBB, palRgbB.hueB)
        gl.uniform3fv(U.uBrightB, palRgbB.bright)

        gl.uniform1i(U.uDotTypeA, palRgbA.dotType)
        gl.uniform1i(U.uDotTypeB, palRgbB.dotType)
        gl.uniform1f(U.uPaletteMix, easeOutCubic(paletteBlend))

        const sMix = easeOutCubic(surfaceBlend)
        gl.uniform3f(
          U.uBaseTop,
          surfTopA[0] + (surfTopB[0] - surfTopA[0]) * sMix,
          surfTopA[1] + (surfTopB[1] - surfTopA[1]) * sMix,
          surfTopA[2] + (surfTopB[2] - surfTopA[2]) * sMix,
        )
        gl.uniform3f(
          U.uBaseBot,
          surfBotA[0] + (surfBotB[0] - surfBotA[0]) * sMix,
          surfBotA[1] + (surfBotB[1] - surfBotA[1]) * sMix,
          surfBotA[2] + (surfBotB[2] - surfBotA[2]) * sMix,
        )
        gl.uniform1f(U.uBaseAlpha, prevSurface.baseAlpha + (currSurface.baseAlpha - prevSurface.baseAlpha) * sMix)

        const ct = loopClock * 6.0
        const c1 = perimeterPointTs(ct, stageW, stageH)
        const c2 = perimeterPointTs(ct + 0.5, stageW, stageH)
        gl.uniform2f(U.uComet1, c1[0], c1[1])
        gl.uniform2f(U.uComet2, c2[0], c2[1])

        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }

      const cancelPending = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId)
          rafId = null
        }
        if (sleepTimer !== null) {
          window.clearTimeout(sleepTimer)
          sleepTimer = null
        }
        scheduledDueAt = 0
      }

      const scheduleNext = (delayMs: number) => {
        const clampedDelay = Math.max(16, delayMs)
        scheduledDueAt = performance.now() + clampedDelay
        sleepTimer = window.setTimeout(() => {
          sleepTimer = null
          if (rafId === null) {
            rafId = requestAnimationFrame(tick)
          }
        }, clampedDelay)
      }

      const tick = (now: number) => {
        rafId = null
        scheduledDueAt = 0
        if (document.hidden || !visibleRef.current) {
          cancelPending()
          lastTime = 0
          return
        }
        if (!lastTime) lastTime = now
        const dt = Math.min((now - lastTime) / 1000, 0.14)
        lastTime = now

        const pulsing = now < pulseUntil
        const activeTarget = config.triggerMode === 'always' || isHovered || pulsing
        const targetHover = activeTarget ? 1.0 : RESTING_AMBIENT_HOVER
        const tau = targetHover > hover ? 0.18 : 0.36
        hover += (targetHover - hover) * (1.0 - Math.exp(-dt / tau))
        if (Math.abs(targetHover - hover) < 0.001) hover = targetHover

        if (Math.abs(themeTarget - themeMix) > 0.001) {
          const step = dt / 0.18
          themeMix =
            themeTarget > themeMix
              ? Math.min(themeTarget, themeMix + step)
              : Math.max(themeTarget, themeMix - step)
        } else {
          themeMix = themeTarget
        }

        if (paletteBlend < 1.0) {
          paletteBlend = Math.min(1.0, paletteBlend + dt / 0.28)
        }

        if (surfaceBlend < 1.0) {
          surfaceBlend = Math.min(1.0, surfaceBlend + dt / 0.24)
        }

        const shouldAdvance = !reducedRef.current && config.flow > 0 && (pulsing || (windowFocused && activeTarget))
        if (shouldAdvance) {
          loopClock = (loopClock + (dt * (config.flow / 100)) / 33.6) % 1.0
        }

        drawFrame()

        const transitioning =
          Math.abs(targetHover - hover) > 0.001 ||
          Math.abs(themeTarget - themeMix) > 0.001 ||
          paletteBlend < 1.0 ||
          surfaceBlend < 1.0
        // 失焦且无过渡/调参脉冲时立即停帧保持静态背景（0 fps / 0 Timer）
        if ((shouldAdvance && (windowFocused || pulsing)) || transitioning) {
          const highRate = transitioning || pulsing || now < pointerActiveUntil
          scheduleNext(highRate ? 16 : 38)
        } else {
          lastTime = 0
        }
      }

      const wake = (urgent = false) => {
        if (document.hidden || !visibleRef.current) {
          cancelPending()
          lastTime = 0
          return
        }
        if (rafId !== null) return
        if (sleepTimer !== null) {
          if (!urgent && scheduledDueAt - performance.now() <= 20) return
          window.clearTimeout(sleepTimer)
          sleepTimer = null
          scheduledDueAt = 0
        }
        lastTime = 0
        rafId = requestAnimationFrame(tick)
      }

      controllerRef.current.pulseTuning = () => {
        pulseUntil = performance.now() + TUNING_PULSE_MS
        if (pulseTimer !== null) window.clearTimeout(pulseTimer)
        pulseTimer = window.setTimeout(() => {
          pulseTimer = null
          wake(true)
        }, TUNING_PULSE_MS + 32)
        wake(true)
      }

      controllerRef.current.syncVisibility = () => {
        if (!visibleRef.current || document.hidden) {
          cancelPending()
          lastTime = 0
        } else {
          wake(true)
        }
      }

      const onPointerEnter = (e: PointerEvent) => {
        isHovered = true
        pointerActiveUntil = performance.now() + 400
        const sRect = canvas.getBoundingClientRect()
        stageOriginLeft = sRect.left
        stageOriginTop = sRect.top
        pointerX = e.clientX - stageOriginLeft
        pointerY = e.clientY - stageOriginTop
        wake(true)
      }

      const onPointerMove = (e: PointerEvent) => {
        isHovered = true
        pointerActiveUntil = performance.now() + 400
        pointerX = e.clientX - stageOriginLeft
        pointerY = e.clientY - stageOriginTop
        wake(false)
      }

      const onPointerLeave = () => {
        isHovered = false
        wake(true)
      }

      const onWindowFocus = () => {
        windowFocused = true
        wake(true)
      }

      const onWindowBlur = () => {
        windowFocused = false
        isHovered = false
        wake(true)
      }

      const onVisibilityChange = () => {
        if (document.hidden) {
          cancelPending()
          lastTime = 0
        } else {
          wake(true)
        }
      }

      const unsubscribe = subscribeInnerLitConfig((next) => {
        const nextIdx = findInnerLitPaletteIndex(next.paletteId)
        if (nextIdx !== paletteIndex) {
          prevPaletteIndex = paletteIndex
          paletteIndex = nextIdx
          palRgbA = palRgbB
          palRgbB = readPaletteRgb(paletteIndex)
          paletteBlend = 0.0
        }
        const nextSurface = findInnerLitSurface(next.surfaceId)
        if (nextSurface.id !== currSurface.id) {
          prevSurface = currSurface
          currSurface = nextSurface
          surfTopA = surfTopB
          surfBotA = surfBotB
          surfTopB = hexToRgbTuple(currSurface.baseTop)
          surfBotB = hexToRgbTuple(currSurface.baseBot)
          surfaceBlend = 0.0
        }
        themeTarget = next.tone === 'light' ? 1.0 : 0.0
        config = next
        wake(true)
      })

      measureStage()
      drawFrame()
      if (config.triggerMode === 'always' && windowFocused && visibleRef.current) wake(true)

      host.addEventListener('pointerenter', onPointerEnter, { passive: true })
      host.addEventListener('pointermove', onPointerMove, { passive: true })
      host.addEventListener('pointerleave', onPointerLeave)
      window.addEventListener('focus', onWindowFocus)
      window.addEventListener('blur', onWindowBlur)
      document.addEventListener('visibilitychange', onVisibilityChange)

      const ro = new ResizeObserver(() => {
        measureStage()
        drawFrame()
        wake(true)
      })
      ro.observe(canvas)
      ro.observe(host)

      return () => {
        cancelPending()
        if (pulseTimer !== null) window.clearTimeout(pulseTimer)
        unsubscribe()
        ro.disconnect()
        host.removeEventListener('pointerenter', onPointerEnter)
        host.removeEventListener('pointermove', onPointerMove)
        host.removeEventListener('pointerleave', onPointerLeave)
        window.removeEventListener('focus', onWindowFocus)
        window.removeEventListener('blur', onWindowBlur)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        controllerRef.current.pulseTuning = () => {}
        controllerRef.current.syncVisibility = () => {}
        gl.deleteVertexArray(vao)
        gl.deleteProgram(prog)
        gl.deleteShader(vs)
        gl.deleteShader(fs)
        canvas.width = 0
        canvas.height = 0
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    }, [enabled, hostRef])

    if (!enabled) return null

    return (
      <canvas
        ref={canvasRef}
        className="inner-lit-canvas pointer-events-none absolute inset-0 z-0 h-full w-full rounded-[inherit]"
        aria-hidden="true"
      />
    )
  },
)

export default InnerLitLayer
