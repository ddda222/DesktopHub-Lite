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

void evalLightLayers(
  vec2 p,
  vec4 rect,
  float hueW,
  vec3 hueA,
  vec3 hueB,
  out float depth,
  out float stain,
  out float hue,
  out vec3 hueCol,
  out float bright,
  out float comets
) {
  depth = smoothDepth(p, rect);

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

  float ct = uLoop * 6.0;
  vec2 c1 = perimeterPoint(ct, rect);
  vec2 c2 = perimeterPoint(ct + 0.5, rect);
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
    fragColor = vec4(0.0);
    return;
  }

  vec2 halfSize = uCard.zw * 0.5;
  vec2 center = uCard.xy + halfSize;
  float r = min(uRadius, min(halfSize.x, halfSize.y));
  float sd = sdSuperBox(p - center, halfSize, r, uCornerExp);
  float aa = 0.9 / uDpr;
  float winMask = 1.0 - smoothstep(-aa, aa, sd);

  if (winMask <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  vec3 stainCol  = mix(uStainA,  uStainB,  uPaletteMix);
  vec3 hueACol   = mix(uHueAA,   uHueAB,   uPaletteMix);
  vec3 hueBCol   = mix(uHueBA,   uHueBB,   uPaletteMix);
  vec3 brightCol = mix(uBrightA, uBrightB, uPaletteMix);

  float tY = clamp((p.y - uCard.y) / max(uCard.w, 1.0), 0.0, 1.0);
  vec3 surfaceBase = mix(uBaseTop, uBaseBot, tY);

  float depth, stain, hue, bright, comets;
  vec3 hueCol;
  evalLightLayers(p, uCard, uHueW, hueACol, hueBCol, depth, stain, hue, hueCol, bright, comets);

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

  vec3 darkCol = mix(surfaceBase, stainCol, clamp(0.76 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
  darkCol += 1.0 - exp(-rawLight * 0.92);
  darkCol += vec3(whiteEdge * 0.48);
  darkCol += vec3(idleRim);

  vec3 midHue = mix(hueACol, hueBCol, 0.5);
  vec3 lightCol = mix(surfaceBase, midHue, clamp(0.18 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
  float peak = max(max(rawLight.r, rawLight.g), rawLight.b);
  if (peak > 1e-4) {
    vec3 tint = rawLight / peak;
    float tintAmt = (1.0 - exp(-peak * 1.4)) * 0.50;
    lightCol = mix(lightCol, tint, clamp(tintAmt, 0.0, 1.0));
  }
  lightCol += vec3(whiteEdge * 0.28);
  lightCol = mix(lightCol, vec3(0.78, 0.78, 0.84), rim * 0.28 * (1.0 - uHover * 0.4));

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
      vec3 darkDotCol = mix(midHue, vec3(0.92, 0.96, 1.0), 0.28);
      vec3 lightDotCol = mix(midHue, vec3(0.18, 0.20, 0.28), 0.25);

      darkCol += darkDotCol * dotMask * strength;
      lightCol = mix(lightCol, lightDotCol, clamp(dotMask * strength * 0.55, 0.0, 1.0));
    }
  }

  // 8x8 Bayer 有序像素微光（对齐参考原型 3.8px / 3.5px 精细颗粒）
  if (uHover > 0.001 && uIntensity > 0.001) {
    if (uTheme < 0.999) {
      float cellSz = 3.8;
      vec2 cellIdx = floor(p / cellSz);
      vec2 cellCenter = (cellIdx + 0.5) * cellSz;
      float dP, stP, hP, bP, cP;
      vec3 hcP;
      evalLightLayers(cellCenter, uCard, uHueW, hueACol, hueBCol, dP, stP, hP, hcP, bP, cP);
      float lvl = clamp((0.55 * hP + 0.9 * bP + 0.8 * cP - 0.12) * uHover * uIntensity, 0.0, 1.0);
      if (lvl > bayer8(ivec2(cellIdx)) + 0.02) {
        vec2 local = abs(p - cellCenter);
        float halfSq = cellSz * 0.35;
        float sq = 1.0 - smoothstep(halfSq - aa, halfSq + aa, max(local.x, local.y));
        vec3 pxCol = mix(hcP, vec3(1.0), 0.45);
        darkCol += pxCol * sq * 0.16 * guardPixel;
      }
    }
    if (uTheme > 0.001) {
      float cellSzL = 3.5;
      vec2 cellIdxL = floor(p / cellSzL);
      vec2 cellCenterL = (cellIdxL + 0.5) * cellSzL;
      float dPL, stPL, hPL, bPL, cPL;
      vec3 hcPL;
      evalLightLayers(cellCenterL, uCard, uHueW, hueACol, hueBCol, dPL, stPL, hPL, hcPL, bPL, cPL);
      float lvlL = clamp((0.35 * hPL + 1.1 * bPL + 0.8 * cPL - 0.34) * uHover * uIntensity, 0.0, 1.0);
      if (lvlL > bayer8(ivec2(cellIdxL)) + 0.02) {
        vec2 localL = abs(p - cellCenterL);
        float halfSqL = cellSzL * 0.35;
        float sqL = 1.0 - smoothstep(halfSqL - aa, halfSqL + aa, max(localL.x, localL.y));
        lightCol = mix(lightCol, hcPL * 0.85, clamp(sqL * 0.16 * guardPixel, 0.0, 1.0));
      }
    }
  }

  vec3 winCol = clamp(mix(darkCol, lightCol, uTheme), 0.0, 1.0);
  float glowEnergy = clamp(max(max(rawLight.r, rawLight.g), rawLight.b) * 0.75 + whiteEdge * 0.9 + idleRim, 0.0, 1.0);
  float winA = clamp(uBaseAlpha + glowEnergy * (1.0 - uBaseAlpha), 0.0, 1.0);
  fragColor = vec4(winCol * winA * winMask, winA * winMask);
}`

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

const InnerLitLayer = forwardRef<InnerLitLayerHandle, InnerLitLayerProps>(
  function InnerLitLayer({ hostRef, enabled, reducedMotion }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const reducedRef = useRef(reducedMotion)
    reducedRef.current = reducedMotion

    const controllerRef = useRef<{ pulseTuning: () => void }>({
      pulseTuning: () => {},
    })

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
        powerPreference: 'high-performance',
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
      let dpr = 1
      let radius = 20
      let loopClock = 0.14
      let hover = config.triggerMode === 'always' ? 1.0 : RESTING_AMBIENT_HOVER
      let isHovered = false
      let pulseUntil = 0
      let pointerX = 600
      let pointerY = 48
      let rafId: number | null = null
      let pulseTimer: number | null = null
      let lastTime = 0

      const measureStage = () => {
        const rect = canvas.getBoundingClientRect()
        stageW = Math.max(1, rect.width)
        stageH = Math.max(1, rect.height)
        dpr = Math.min(window.devicePixelRatio || 1, 2)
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

        const pA = INNER_LIT_PALETTES[prevPaletteIndex]
        const pB = INNER_LIT_PALETTES[paletteIndex]
        gl.uniform3fv(U.uStainA, hexToRgbTuple(pA.stain))
        gl.uniform3fv(U.uHueAA, hexToRgbTuple(pA.hueA))
        gl.uniform3fv(U.uHueBA, hexToRgbTuple(pA.hueB))
        gl.uniform3fv(U.uBrightA, hexToRgbTuple(pA.bright))

        gl.uniform3fv(U.uStainB, hexToRgbTuple(pB.stain))
        gl.uniform3fv(U.uHueAB, hexToRgbTuple(pB.hueA))
        gl.uniform3fv(U.uHueBB, hexToRgbTuple(pB.hueB))
        gl.uniform3fv(U.uBrightB, hexToRgbTuple(pB.bright))

        gl.uniform1i(U.uDotTypeA, pA.dotType)
        gl.uniform1i(U.uDotTypeB, pB.dotType)
        gl.uniform1f(U.uPaletteMix, easeOutCubic(paletteBlend))

        const sMix = easeOutCubic(surfaceBlend)
        const sTopA = hexToRgbTuple(prevSurface.baseTop)
        const sTopB = hexToRgbTuple(currSurface.baseTop)
        const sBotA = hexToRgbTuple(prevSurface.baseBot)
        const sBotB = hexToRgbTuple(currSurface.baseBot)
        gl.uniform3f(
          U.uBaseTop,
          sTopA[0] + (sTopB[0] - sTopA[0]) * sMix,
          sTopA[1] + (sTopB[1] - sTopA[1]) * sMix,
          sTopA[2] + (sTopB[2] - sTopA[2]) * sMix,
        )
        gl.uniform3f(
          U.uBaseBot,
          sBotA[0] + (sBotB[0] - sBotA[0]) * sMix,
          sBotA[1] + (sBotB[1] - sBotA[1]) * sMix,
          sBotA[2] + (sBotB[2] - sBotA[2]) * sMix,
        )
        gl.uniform1f(U.uBaseAlpha, prevSurface.baseAlpha + (currSurface.baseAlpha - prevSurface.baseAlpha) * sMix)

        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }

      const tick = (now: number) => {
        rafId = null
        if (!lastTime) lastTime = now
        const dt = Math.min((now - lastTime) / 1000, 0.05)
        lastTime = now

        const pulsing = performance.now() < pulseUntil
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

        if (!reducedRef.current && activeTarget) {
          loopClock = (loopClock + (dt * (config.flow / 100)) / 33.6) % 1.0
        }

        drawFrame()

        const transitioning =
          Math.abs(targetHover - hover) > 0.001 ||
          Math.abs(themeTarget - themeMix) > 0.001 ||
          paletteBlend < 1.0 ||
          surfaceBlend < 1.0
        const animating = activeTarget && (!reducedRef.current || transitioning)

        if (animating || transitioning) {
          rafId = requestAnimationFrame(tick)
        } else {
          lastTime = 0
        }
      }

      const wake = () => {
        if (rafId === null) {
          lastTime = 0
          rafId = requestAnimationFrame(tick)
        }
      }

      controllerRef.current.pulseTuning = () => {
        pulseUntil = performance.now() + TUNING_PULSE_MS
        if (pulseTimer !== null) window.clearTimeout(pulseTimer)
        pulseTimer = window.setTimeout(() => {
          pulseTimer = null
          wake()
        }, TUNING_PULSE_MS + 32)
        wake()
      }

      const onPointerEnter = (e: PointerEvent) => {
        isHovered = true
        const sRect = canvas.getBoundingClientRect()
        pointerX = e.clientX - sRect.left
        pointerY = e.clientY - sRect.top
        wake()
      }

      const onPointerMove = (e: PointerEvent) => {
        isHovered = true
        const sRect = canvas.getBoundingClientRect()
        pointerX = e.clientX - sRect.left
        pointerY = e.clientY - sRect.top
        wake()
      }

      const onPointerLeave = () => {
        isHovered = false
        wake()
      }

      const unsubscribe = subscribeInnerLitConfig((next) => {
        const nextIdx = findInnerLitPaletteIndex(next.paletteId)
        if (nextIdx !== paletteIndex) {
          prevPaletteIndex = paletteIndex
          paletteIndex = nextIdx
          paletteBlend = 0.0
        }
        const nextSurface = findInnerLitSurface(next.surfaceId)
        if (nextSurface.id !== currSurface.id) {
          prevSurface = currSurface
          currSurface = nextSurface
          surfaceBlend = 0.0
        }
        themeTarget = next.tone === 'light' ? 1.0 : 0.0
        config = next
        wake()
      })

      measureStage()
      drawFrame()
      if (config.triggerMode === 'always') wake()

      host.addEventListener('pointerenter', onPointerEnter, { passive: true })
      host.addEventListener('pointermove', onPointerMove, { passive: true })
      host.addEventListener('pointerleave', onPointerLeave)

      const ro = new ResizeObserver(() => {
        measureStage()
        drawFrame()
        wake()
      })
      ro.observe(canvas)
      ro.observe(host)

      return () => {
        if (rafId !== null) cancelAnimationFrame(rafId)
        if (pulseTimer !== null) window.clearTimeout(pulseTimer)
        unsubscribe()
        ro.disconnect()
        host.removeEventListener('pointerenter', onPointerEnter)
        host.removeEventListener('pointermove', onPointerMove)
        host.removeEventListener('pointerleave', onPointerLeave)
        controllerRef.current.pulseTuning = () => {}
        gl.deleteVertexArray(vao)
        gl.deleteProgram(prog)
        gl.deleteShader(vs)
        gl.deleteShader(fs)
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
