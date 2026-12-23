/**
 * 灵动岛 WebGL2 流光内照渲染层（透明 Alpha 通道、floating 超椭圆 / notch 同源流体耳翼 SDF、按需停帧）。
 * - 挂载于灵动岛壳体 panelRef 底层，外部区域输出 alpha=0 保持桌面完全透明；
 * - notch 形态直接复用 notchPath.ts 的 resolveNotchGeometry 同源参数计算内凹耳翼与底角椭圆；
 * - 刘海 SDF 与平滑内距完整纳入顶边（y = 0）与左右耳翼/侧壁/底角闭环，顶边流光、1px 细高光与 3.8px Bayer 点阵完整连续，同时保留文字护城河防糊字；
 * - 支持「常开（always）」与「悬停点亮（hover）」双触发模式，与设置页实时跨窗口同步。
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
import { resolveAutoEarTension, resolveNotchGeometry, type NotchAnchor } from '../notchPath'

export interface IslandInnerLitLayerHandle {
  /** 动画帧内零 React 重渲染直接同步画布尺寸与刘海 SDF 几何参数。 */
  syncGeometry: (width: number, height: number) => void
}

export interface IslandInnerLitLayerProps {
  panelRef: React.RefObject<HTMLDivElement | null>
  enabled: boolean
  windowVisible: boolean
  expanded: boolean
  tucked: boolean
  reducedMotion: boolean
  contourMode: 'floating' | 'notch'
  anchor: NotchAnchor
  shape: 'line' | 'compact' | 'expanded'
  moving: boolean
  earTension?: number
  width: number
  height: number
  cornerRadius: number
}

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

uniform float uIsNotch;
uniform int uAnchor;
uniform float uExpanded;
uniform vec4 uNotchEar;
uniform vec4 uNotchBot;
uniform vec3 uNotchVert;

uniform float uIntensity;
uniform float uHueW;
uniform float uTextGuard;

uniform vec3 uStainA, uHueAA, uHueBA, uBrightA;
uniform vec3 uStainB, uHueAB, uHueBB, uBrightB;
uniform float uPaletteMix;

uniform vec3 uBaseTop;
uniform vec3 uBaseBot;
uniform float uBaseAlpha;

uniform int uKeepCount;
uniform vec4 uKeepBoxes[8];

const float TAU = 6.28318530718;
const float HALF_PI = 1.57079632679;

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

float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = dot(ba, ba);
  if (denom < 1e-6) return length(pa);
  float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return length(pa - ba * h);
}

// 与 notchPath.ts computeFluidEarBeziers 同源的归一化三次贝塞尔：P0=(0,0), P1=(t,0), P2=(1,1-t), P3=(1,1)
vec2 evalEarCubicUnit(float u, float t) {
  float inv = 1.0 - u;
  float b1 = 3.0 * inv * inv * u;
  float b2 = 3.0 * inv * u * u;
  float b3 = u * u * u;
  float x = b1 * t + b2 + b3;
  float y = b2 * (1.0 - t) + b3;
  return vec2(x, y);
}

float earYAtUnitX(float xi, float t) {
  float lo = 0.0;
  float hi = 1.0;
  for (int i = 0; i < 10; i++) {
    float mid = 0.5 * (lo + hi);
    if (evalEarCubicUnit(mid, t).x < xi) lo = mid;
    else hi = mid;
  }
  return evalEarCubicUnit(0.5 * (lo + hi), t).y;
}

bool isInsideNotch(vec2 p, float w) {
  float earL = uNotchEar.x;
  float earR = uNotchEar.y;
  float earHL = uNotchEar.z;
  float earHR = uNotchEar.w;
  float botL = uNotchBot.x;
  float botR = uNotchBot.y;
  float botHL = uNotchBot.z;
  float botHR = uNotchBot.w;
  float yTop = uNotchVert.x;
  float yBot = uNotchVert.y;
  float t = uNotchVert.z;

  if (p.y < 0.0 || p.y > yBot || p.x < 0.0 || p.x > w) return false;

  if (earL > 0.001 && p.x < earL) {
    if (p.y <= yTop) return true;
    if (p.y >= yTop + earHL) return false;
    float yi = earYAtUnitX(clamp(p.x / earL, 0.0, 1.0), t);
    return p.y <= yTop + earHL * yi;
  }

  if (earR > 0.001 && p.x > w - earR) {
    if (p.y <= yTop) return true;
    if (p.y >= yTop + earHR) return false;
    float yi = earYAtUnitX(clamp((w - p.x) / earR, 0.0, 1.0), t);
    return p.y <= yTop + earHR * yi;
  }

  if (botL > 0.001 && botHL > 0.001 && p.x < earL + botL && p.y > yBot - botHL) {
    float dx = (earL + botL - p.x) / botL;
    float dy = (p.y - (yBot - botHL)) / botHL;
    return (dx * dx + dy * dy) <= 1.0;
  }

  if (botR > 0.001 && botHR > 0.001 && p.x > w - earR - botR && p.y > yBot - botHR) {
    float dx = (p.x - (w - earR - botR)) / botR;
    float dy = (p.y - (yBot - botHR)) / botHR;
    return (dx * dx + dy * dy) <= 1.0;
  }

  return true;
}

float distEarCubicLeft(vec2 p, float earW, float earH, float yTop, float t) {
  vec2 prev = vec2(0.0, yTop);
  float d = 1e6;
  for (int i = 1; i <= 12; i++) {
    float u = float(i) / 12.0;
    vec2 pt = evalEarCubicUnit(u, t);
    vec2 curr = vec2(earW * pt.x, yTop + earH * pt.y);
    d = min(d, sdSegment(p, prev, curr));
    prev = curr;
  }
  return d;
}

float distBottomArcLeft(vec2 p, float cx, float cy, float rx, float ry) {
  vec2 prev = vec2(cx - rx, cy);
  float d = 1e6;
  for (int i = 1; i <= 8; i++) {
    float ang = (float(i) / 8.0) * HALF_PI;
    vec2 curr = vec2(cx - rx * cos(ang), cy + ry * sin(ang));
    d = min(d, sdSegment(p, prev, curr));
    prev = curr;
  }
  return d;
}

// 完整闭合刘海轮廓距离：纳入顶边 y = 0、同源内凹耳翼曲线、两侧直壁与底部圆角，形成连续闭环边界。
float distNotchClosed(vec2 p, float w) {
  float earL = uNotchEar.x;
  float earR = uNotchEar.y;
  float earHL = uNotchEar.z;
  float earHR = uNotchEar.w;
  float botL = uNotchBot.x;
  float botR = uNotchBot.y;
  float botHL = uNotchBot.z;
  float botHR = uNotchBot.w;
  float yTop = uNotchVert.x;
  float yBot = uNotchVert.y;
  float t = uNotchVert.z;

  // 顶边 y = 0（完整横贯左右耳翼尖端）
  float d = sdSegment(p, vec2(0.0, 0.0), vec2(w, 0.0));

  if (uAnchor == 1) {
    d = min(d, sdSegment(p, vec2(0.0, 0.0), vec2(0.0, yBot)));
  } else {
    d = min(d, sdSegment(p, vec2(0.0, 0.0), vec2(0.0, yTop)));
    if (earL > 0.001 && earHL > 0.001) {
      d = min(d, distEarCubicLeft(p, earL, earHL, yTop, t));
    } else {
      d = min(d, sdSegment(p, vec2(0.0, yTop), vec2(earL, yTop + earHL)));
    }
    d = min(d, sdSegment(p, vec2(earL, yTop + earHL), vec2(earL, yBot - botHL)));
    if (botL > 0.001 && botHL > 0.001) {
      d = min(d, distBottomArcLeft(p, earL + botL, yBot - botHL, botL, botHL));
    }
  }

  d = min(d, sdSegment(p, vec2(earL + botL, yBot), vec2(w - earR - botR, yBot)));

  if (uAnchor == 2) {
    d = min(d, sdSegment(p, vec2(w, 0.0), vec2(w, yBot)));
  } else {
    vec2 mp = vec2(w - p.x, p.y);
    if (botR > 0.001 && botHR > 0.001) {
      d = min(d, distBottomArcLeft(mp, earR + botR, yBot - botHR, botR, botHR));
    }
    d = min(d, sdSegment(mp, vec2(earR, yTop + earHR), vec2(earR, yBot - botHR)));
    if (earR > 0.001 && earHR > 0.001) {
      d = min(d, distEarCubicLeft(mp, earR, earHR, yTop, t));
    } else {
      d = min(d, sdSegment(mp, vec2(0.0, yTop), vec2(earR, yTop + earHR)));
    }
    d = min(d, sdSegment(mp, vec2(0.0, 0.0), vec2(0.0, yTop)));
  }

  return d;
}

float sdNotch(vec2 p, float w) {
  float d = distNotchClosed(p, w);
  return isInsideNotch(p, w) ? -d : d;
}

// 沿完整闭合刘海轮廓顺时针巡航的双彗星轨迹点（顶边 -> 右耳翼/右侧壁/右底角 -> 底边 -> 左底角/左侧壁/左耳翼）
vec2 notchPerimeterPoint(float phase, float w) {
  float earL = uNotchEar.x;
  float earR = uNotchEar.y;
  float earHL = uNotchEar.z;
  float earHR = uNotchEar.w;
  float botL = uNotchBot.x;
  float botR = uNotchBot.y;
  float botHL = uNotchBot.z;
  float botHR = uNotchBot.w;
  float yTop = uNotchVert.x;
  float yBot = uNotchVert.y;
  float t = uNotchVert.z;

  float lenTop = max(0.0, w);
  float lenRightEar = uAnchor == 2 ? 0.0 : (earR + earHR) * 0.85;
  float lenRightWall = uAnchor == 2 ? max(0.0, yBot) : max(0.0, (yBot - botHR) - (yTop + earHR));
  float lenBotR = uAnchor == 2 ? 0.0 : (botR + botHR) * 0.78;
  float lenBot = max(0.0, (w - earR - botR) - (earL + botL));
  float lenBotL = uAnchor == 1 ? 0.0 : (botL + botHL) * 0.78;
  float lenLeftWall = uAnchor == 1 ? max(0.0, yBot) : max(0.0, (yBot - botHL) - (yTop + earHL));
  float lenLeftEar = uAnchor == 1 ? 0.0 : (earL + earHL) * 0.85;

  float total = max(1.0, lenTop + lenRightEar + lenRightWall + lenBotR + lenBot + lenBotL + lenLeftWall + lenLeftEar);
  float s = fract(phase) * total;

  if (s < lenTop && lenTop > 0.001) {
    return vec2(mix(0.0, w, s / lenTop), 0.0);
  }
  s -= lenTop;
  if (s < lenRightEar && lenRightEar > 0.001) {
    vec2 pt = evalEarCubicUnit(s / lenRightEar, t);
    return vec2(w - earR * pt.x, yTop + earHR * pt.y);
  }
  s -= lenRightEar;
  if (s < lenRightWall && lenRightWall > 0.001) {
    if (uAnchor == 2) {
      return vec2(w, mix(0.0, yBot, s / lenRightWall));
    }
    return vec2(w - earR, mix(yTop + earHR, yBot - botHR, s / lenRightWall));
  }
  s -= lenRightWall;
  if (s < lenBotR && lenBotR > 0.001) {
    float ang = (s / lenBotR) * HALF_PI;
    return vec2((w - earR - botR) + botR * cos(ang), (yBot - botHR) + botHR * sin(ang));
  }
  s -= lenBotR;
  if (s < lenBot && lenBot > 0.001) {
    return vec2(mix(w - earR - botR, earL + botL, s / lenBot), yBot);
  }
  s -= lenBot;
  if (s < lenBotL && lenBotL > 0.001) {
    float ang = (1.0 - s / lenBotL) * HALF_PI;
    return vec2((earL + botL) - botL * cos(ang), (yBot - botHL) + botHL * sin(ang));
  }
  s -= lenBotL;
  if (s < lenLeftWall && lenLeftWall > 0.001) {
    if (uAnchor == 1) {
      return vec2(0.0, mix(yBot, 0.0, s / lenLeftWall));
    }
    return vec2(earL, mix(yBot - botHL, yTop + earHL, s / lenLeftWall));
  }
  s -= lenLeftWall;
  if (lenLeftEar > 0.001) {
    float v = clamp(1.0 - s / lenLeftEar, 0.0, 1.0);
    vec2 pt = evalEarCubicUnit(v, t);
    return vec2(earL * pt.x, yTop + earHL * pt.y);
  }
  return vec2(0.0, 0.0);
}

float smoothDepth(vec2 p, vec4 rect) {
  float eL = max(p.x - rect.x, 0.0);
  float eR = max(rect.x + rect.z - p.x, 0.0);
  float eT = max(p.y - rect.y, 0.0);
  float eB = max(rect.y + rect.w - p.y, 0.0);
  float K = min(18.0, min(rect.z, rect.w) * 0.28);
  float s = exp(-eL / K) + exp(-eR / K) + exp(-eT / K) + exp(-eB / K);
  return max(-K * log(max(s, 1e-6)), 0.0);
}

// 贴顶刘海平滑内距：完整纳入顶边距离 eT、左右耳翼与侧壁距离 eL/eR 及底边距离 eB，
// 让顶栏与两肩自然呈现与 floating 一致的流光晕染与 Bayer 点阵，同时贴合真实耳翼几何。
float smoothNotchDepth(vec2 p, vec4 rect) {
  float w = rect.z;
  float earL = uNotchEar.x;
  float earR = uNotchEar.y;
  float earHL = uNotchEar.z;
  float earHR = uNotchEar.w;
  float yTop = uNotchVert.x;
  float yBot = uNotchVert.y;
  float t = uNotchVert.z;

  float eT = max(p.y - rect.y, 0.0);
  float eB = max(yBot - p.y, 0.0);

  float eL;
  if (uAnchor == 1) {
    eL = max(p.x - rect.x, 0.0);
  } else {
    float earDistL = (earL > 0.001 && earHL > 0.001)
      ? distEarCubicLeft(p, earL, earHL, yTop, t)
      : sdSegment(p, vec2(0.0, yTop), vec2(earL, yTop + earHL));
    float wallDistL = sdSegment(p, vec2(earL, yTop + earHL), vec2(earL, yBot));
    eL = min(earDistL, wallDistL);
  }

  float eR;
  if (uAnchor == 2) {
    eR = max(rect.x + w - p.x, 0.0);
  } else {
    vec2 mp = vec2(w - p.x, p.y);
    float earDistR = (earR > 0.001 && earHR > 0.001)
      ? distEarCubicLeft(mp, earR, earHR, yTop, t)
      : sdSegment(mp, vec2(0.0, yTop), vec2(earR, yTop + earHR));
    float wallDistR = sdSegment(mp, vec2(earR, yTop + earHR), vec2(earR, yBot));
    eR = min(earDistR, wallDistR);
  }

  float bodyW = max(w - earL - earR, 1.0);
  float K = min(18.0, min(bodyW, rect.w) * 0.28);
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

float computeKeepMask(vec2 p) {
  float m = 1.0;
  float edgeIn = mix(-4.0, -8.0, uExpanded);
  float edgeOut = mix(18.0, 64.0, uExpanded);
  for (int i = 0; i < 8; i++) {
    if (i >= uKeepCount) break;
    vec4 b = uKeepBoxes[i];
    vec2 halfB = b.zw * 0.5;
    vec2 centerB = b.xy + halfB;
    vec2 d = abs(p - centerB) - halfB;
    float sd = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    m = min(m, smoothstep(edgeIn, edgeOut, sd));
  }
  return m;
}

float evalDepthAt(vec2 p, vec4 rect) {
  if (uIsNotch > 0.5) {
    return smoothNotchDepth(p, rect);
  }
  return smoothDepth(p, rect);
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
  depth = evalDepthAt(p, rect);

  float frontStain = 22.0 * sin(0.009 * p.x + turn(3.0)) * cos(0.007 * p.y - turn(2.0) + 0.6);
  stain = exp(-max(depth - 10.0 - frontStain, 0.0) / (1.6 * hueW)) * (0.8 + 0.2 * breath(4.0, 0.0));

  float frontHue = 18.0 * sin(0.017 * p.x - turn(7.0) + 1.3) + 12.0 * sin(0.021 * p.y + turn(9.0));
  hue = exp(-max(depth - 4.0 - frontHue, 0.0) / hueW)
      * (0.6 + 0.4 * sin(0.008 * p.x + 0.005 * p.y + turn(5.0)))
      * (0.85 + 0.15 * breath(6.0, 1.0));

  float side = smoothstep(-0.22, 0.22, sin(0.006 * p.x - 0.004 * p.y + turn(3.0)) + 0.4 * sin(0.011 * p.y + turn(4.0)));
  hueCol = mix(hueA, hueB, side);

  float frontBright = 9.0 * sin(0.03 * p.x + turn(13.0)) + 7.0 * sin(0.034 * p.y - turn(11.0));
  float f1 = 0.5 + 0.5 * sin(0.012 * p.x - 0.006 * p.y - turn(8.0) + 0.7);
  float f2 = 0.5 + 0.5 * sin(0.014 * p.y + 0.004 * p.x + turn(6.0) + 2.0);
  float field = 0.75 * f1 * f1 + 0.5 * f2 * f2;
  bright = exp(-max(depth - 2.0 - frontBright, 0.0) / (0.4 * hueW)) * field * (0.7 + 0.3 * breath(10.0, 2.0));

  float ct = uLoop * 6.0;
  vec2 c1 = uIsNotch > 0.5 ? notchPerimeterPoint(ct, rect.z) : perimeterPoint(ct, rect);
  vec2 c2 = uIsNotch > 0.5 ? notchPerimeterPoint(ct + 0.5, rect.z) : perimeterPoint(ct + 0.5, rect);
  float r1 = length(p - c1);
  float r2 = length(p - c2);
  float g1 = exp(-(r1 * r1) / (120.0 * 120.0));
  float g2 = exp(-(r2 * r2) / (120.0 * 120.0));
  comets = (g1 + g2) * exp(-depth / (0.8 * hueW));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, (uResolution.y * uDpr) - gl_FragCoord.y) / uDpr;

  if (uCard.z <= 1.0 || uCard.w <= 1.0) {
    fragColor = vec4(0.0);
    return;
  }

  vec2 halfSize = uCard.zw * 0.5;
  vec2 center = uCard.xy + halfSize;
  float aa = 0.9 / uDpr;
  float sd;
  if (uIsNotch > 0.5) {
    sd = sdNotch(p, uCard.z);
  } else {
    float r = min(uRadius, min(halfSize.x, halfSize.y));
    sd = sdSuperBox(p - center, halfSize, r, uCornerExp);
  }

  float cardMask = 1.0 - smoothstep(-aa, aa, sd);

  if (cardMask <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  vec3 stainCol  = mix(uStainA,  uStainB,  uPaletteMix);
  vec3 hueACol   = mix(uHueAA,   uHueAB,   uPaletteMix);
  vec3 hueBCol   = mix(uHueBA,   uHueBB,   uPaletteMix);
  vec3 brightCol = mix(uBrightA, uBrightB, uPaletteMix);

  float tY = clamp((p.y - uCard.y) / max(uCard.w, 1.0), 0.0, 1.0);
  // 由当前表面材质预设动态驱动基底渐变与透明度
  vec3 surfaceBase = mix(uBaseTop, uBaseBot, tY);

  float effectiveGuard = mix(max(uTextGuard, 0.68), uTextGuard, uExpanded);
  float keepMask = computeKeepMask(p);
  float guardFull  = mix(1.0 - effectiveGuard, 1.0, keepMask);
  float guardPixel = mix(1.0 - 0.6 * effectiveGuard, 1.0, keepMask);
  float guardStain = mix(1.0 - 0.4 * effectiveGuard, 1.0, keepMask);

  float depth, stain, hue, bright, comets;
  vec3 hueCol;
  evalLightLayers(p, uCard, uHueW, hueACol, hueBCol, depth, stain, hue, hueCol, bright, comets);

  float low = 0.8 + 0.4 * smoothstep(-0.4, 1.0, (p.y - center.y) / max(halfSize.y, 1.0));
  vec3 cometCol = mix(hueCol, vec3(1.0), 0.30);

  float stateLightGain = mix(0.76, 1.0, uExpanded);
  vec3 rawLight = (hueCol * hue * 0.55 + brightCol * bright * 0.55 + cometCol * comets * 0.50)
                * low * guardFull * uHover * uIntensity * stateLightGain;

  float inward = max(-sd, 0.0);
  float sheenWave = 0.5 + 0.5 * sin(0.02 * p.x + 0.013 * p.y - turn(12.0));
  float sheen = exp(-depth / 7.0) * (0.45 + 0.55 * sheenWave * sheenWave + 1.2 * comets) * (0.8 + 0.2 * breath(14.0, 0.4));
  float rim = exp(-pow((inward - 0.6) / 0.5, 2.0));
  float ptrDist = length(p - uPointer);
  float maxHalf = max(halfSize.x, halfSize.y);
  float facing = exp(-pow(ptrDist / (0.9 * maxHalf), 2.0));
  float edgeScale = mix(0.46, 1.0, uExpanded);
  float whiteEdge = (sheen * (0.35 + 0.5 * facing) + rim * (0.25 + 0.6 * facing + 0.5 * comets))
                  * uHover * guardFull * uIntensity * edgeScale;

  float idleRim = (0.12 + 0.30 * exp(-(ptrDist * ptrDist) / (240.0 * 240.0))) * rim;

  vec3 darkCol = mix(surfaceBase, stainCol, clamp(0.85 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
  darkCol += 1.0 - exp(-rawLight * 1.15);
  darkCol += vec3(whiteEdge);
  darkCol += vec3(idleRim);

  vec3 midHue = mix(hueACol, hueBCol, 0.5);
  vec3 lightCol = mix(surfaceBase, midHue, clamp(0.22 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
  float peak = max(max(rawLight.r, rawLight.g), rawLight.b);
  if (peak > 1e-4) {
    vec3 tint = rawLight / peak;
    float tintAmt = (1.0 - exp(-peak * 1.8)) * 0.86;
    lightCol = mix(lightCol, tint, clamp(tintAmt, 0.0, 1.0));
  }
  lightCol += vec3(whiteEdge * 0.45);
  lightCol = mix(lightCol, vec3(0.82, 0.82, 0.87), rim * 0.35 * (1.0 - uHover * 0.5));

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

  // 半透磨砂材质预乘 Alpha：发光与边缘高光自然抬升局部不透明度
  vec3 cardCol = clamp(mix(darkCol, lightCol, uTheme), 0.0, 1.0);
  float glowEnergy = clamp(max(max(rawLight.r, rawLight.g), rawLight.b) * 0.75 + whiteEdge * 0.9 + idleRim, 0.0, 1.0);
  float cardA = clamp(uBaseAlpha + glowEnergy * (1.0 - uBaseAlpha), 0.0, 1.0);
  fragColor = vec4(cardCol * cardA * cardMask, cardA * cardMask);
}`

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

function anchorToInt(anchor: NotchAnchor): number {
  if (anchor === 'left') return 1
  if (anchor === 'right') return 2
  return 0
}

const IslandInnerLitLayer = forwardRef<IslandInnerLitLayerHandle, IslandInnerLitLayerProps>(
  function IslandInnerLitLayer(
    {
      panelRef,
      enabled,
      windowVisible,
      expanded,
      tucked,
      reducedMotion,
      contourMode,
      anchor,
      shape,
      moving,
      earTension,
      width,
      height,
      cornerRadius,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const propsRef = useRef({
      windowVisible,
      expanded,
      tucked,
      reducedMotion,
      contourMode,
      anchor,
      shape,
      moving,
      earTension,
      width,
      height,
      cornerRadius,
    })
    propsRef.current = {
      windowVisible,
      expanded,
      tucked,
      reducedMotion,
      contourMode,
      anchor,
      shape,
      moving,
      earTension,
      width,
      height,
      cornerRadius,
    }

    const wakeRef = useRef<() => void>(() => {})
    const syncRef = useRef<(w: number, h: number) => void>(() => {})
    const overrideSizeRef = useRef<{ width: number; height: number } | null>(null)

    useImperativeHandle(
      ref,
      () => ({
        syncGeometry(nextW: number, nextH: number) {
          if (nextW <= 0 || nextH <= 0) return
          overrideSizeRef.current = { width: Math.max(1, nextW), height: Math.max(1, nextH) }
          syncRef.current(nextW, nextH)
        },
      }),
      [],
    )

    useEffect(() => {
      if (!moving) {
        overrideSizeRef.current = null
      }
      wakeRef.current()
    }, [
      windowVisible,
      expanded,
      tucked,
      reducedMotion,
      contourMode,
      anchor,
      shape,
      moving,
      earTension,
      width,
      height,
      cornerRadius,
    ])

    useEffect(() => {
      if (!enabled) return
      const canvas = canvasRef.current
      const panel = panelRef.current
      if (!canvas || !panel) return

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
        uIsNotch: loc('uIsNotch'),
        uAnchor: loc('uAnchor'),
        uExpanded: loc('uExpanded'),
        uNotchEar: loc('uNotchEar'),
        uNotchBot: loc('uNotchBot'),
        uNotchVert: loc('uNotchVert'),
        uIntensity: loc('uIntensity'),
        uHueW: loc('uHueW'),
        uTextGuard: loc('uTextGuard'),
        uStainA: loc('uStainA'),
        uHueAA: loc('uHueAA'),
        uHueBA: loc('uHueBA'),
        uBrightA: loc('uBrightA'),
        uStainB: loc('uStainB'),
        uHueAB: loc('uHueAB'),
        uHueBB: loc('uHueBB'),
        uBrightB: loc('uBrightB'),
        uPaletteMix: loc('uPaletteMix'),
        uBaseTop: loc('uBaseTop'),
        uBaseBot: loc('uBaseBot'),
        uBaseAlpha: loc('uBaseAlpha'),
        uKeepCount: loc('uKeepCount'),
        uKeepBoxes: loc('uKeepBoxes'),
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

      let stageW = Math.max(1, propsRef.current.width)
      let stageH = Math.max(1, propsRef.current.height)
      let dpr = Math.min(window.devicePixelRatio || 1, 2)
      let loopClock = 0.12
      let hover = config.triggerMode === 'always' ? 1.0 : 0.0
      let isHovered = false
      let pointerX = stageW - 18
      let pointerY = 16
      let rafId: number | null = null
      let lastTime = 0
      const flatKeep = new Float32Array(32)

      const syncCanvasSize = (forcedW?: number, forcedH?: number) => {
        if (forcedW && forcedH && forcedW > 0 && forcedH > 0) {
          stageW = Math.max(1, forcedW)
          stageH = Math.max(1, forcedH)
        } else if (overrideSizeRef.current) {
          stageW = Math.max(1, overrideSizeRef.current.width)
          stageH = Math.max(1, overrideSizeRef.current.height)
        } else {
          const rect = panel.getBoundingClientRect()
          stageW = Math.max(1, rect.width || propsRef.current.width)
          stageH = Math.max(1, rect.height || propsRef.current.height)
        }
        dpr = Math.min(window.devicePixelRatio || 1, 2)
        const tw = Math.round(stageW * dpr)
        const th = Math.round(stageH * dpr)
        if (canvas.width !== tw || canvas.height !== th) {
          canvas.width = tw
          canvas.height = th
        }
      }

      const pushKeepBox = (count: number, x: number, y: number, w: number, h: number): number => {
        if (count >= 8 || w <= 1 || h <= 1) return count
        flatKeep[count * 4 + 0] = x
        flatKeep[count * 4 + 1] = y
        flatKeep[count * 4 + 2] = w
        flatKeep[count * 4 + 3] = h
        return count + 1
      }

      const measureKeepBoxes = (isExpanded: boolean): number => {
        const pRect = panel.getBoundingClientRect()
        if (pRect.width <= 1 || pRect.height <= 1) return 0
        let count = 0
        flatKeep.fill(0)

        if (!isExpanded) {
          const zones = panel.querySelectorAll<HTMLElement>(
            '.capsule-zone-left, .capsule-zone-center, .capsule-zone-right',
          )
          const targets =
            zones.length > 0
              ? zones
              : panel.querySelectorAll<HTMLElement>('.capsule-safe-frame, .capsule-bar')
          for (let i = 0; i < targets.length && count < 8; i++) {
            const r = targets[i].getBoundingClientRect()
            if (r.width > 2 && r.height > 2) {
              const padX = Math.min(2, r.width * 0.1)
              const padY = Math.min(2, r.height * 0.1)
              count = pushKeepBox(
                count,
                r.left - pRect.left + padX,
                r.top - pRect.top + padY,
                r.width - padX * 2,
                r.height - padY * 2,
              )
            }
          }
          return count
        }

        // 展开态仅保护 [data-keep] 导航条，正文区由内嵌 .acrylic-sheet 烟熏磨砂玻璃片自然柔化隔绝
        const els = panel.querySelectorAll<HTMLElement>('[data-keep]')
        for (let i = 0; i < els.length && count < 8; i++) {
          const r = els[i].getBoundingClientRect()
          if (r.width > 2 && r.height > 2) {
            count = pushKeepBox(count, r.left - pRect.left, r.top - pRect.top, r.width, r.height)
          }
        }
        return count
      }

      const drawFrame = (forcedW?: number, forcedH?: number) => {
        syncCanvasSize(forcedW, forcedH)
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.useProgram(prog)
        gl.bindVertexArray(vao)

        const cur = propsRef.current
        const isNotch = cur.contourMode === 'notch'
        const isLine = cur.shape === 'line'
        const isExpanded = cur.shape === 'expanded'
        const expandRatio = Math.max(0, Math.min(1, (stageH - 34) / 86))

        let earLeft = 0
        let earRight = 0
        let earHL = 0
        let earHR = 0
        let botL = 0
        let botR = 0
        let botHL = 0
        let botHR = 0
        let yTop = 0.5
        let yBot = Math.max(1, stageH - 0.5)
        let resolvedTension = 0.62

        if (isNotch) {
          const autoTension = resolveAutoEarTension({
            line: isLine,
            expanded: isExpanded,
            moving: cur.moving || overrideSizeRef.current !== null,
            expandRatio,
          })
          const requestedTension =
            typeof cur.earTension === 'number' && Number.isFinite(cur.earTension)
              ? cur.earTension
              : autoTension
          const g = resolveNotchGeometry({
            width: stageW,
            height: stageH,
            variant: 'standard',
            anchor: cur.anchor,
            expandRatio,
            line: isLine,
            earTension: requestedTension,
          })
          earLeft = g.earLeft
          earRight = g.earRight
          earHL = g.earHeightLeft
          earHR = g.earHeightRight
          botL = g.bottomLeft
          botR = g.bottomRight
          botHL = g.bottomHeightLeft
          botHR = g.bottomHeightRight
          yTop = g.yTop
          yBot = g.yBot
          resolvedTension = g.earTension
        }

        if (!isHovered) {
          if (isNotch) {
            pointerX = stageW - earRight - 18
            pointerY = Math.min(stageH * 0.5, 18)
          } else {
            pointerX = stageW - 18
            pointerY = Math.min(stageH * 0.5, 18)
          }
        }

        const effectiveHueW = cur.expanded
          ? config.hueW
          : Math.min(config.hueW * 0.46, Math.max(11, stageH * 0.36))
        const keepCount = measureKeepBoxes(cur.expanded)

        gl.uniform2f(U.uResolution, stageW, stageH)
        gl.uniform1f(U.uDpr, dpr)
        gl.uniform1f(U.uLoop, loopClock)
        gl.uniform1f(U.uHover, hover)
        gl.uniform1f(U.uTheme, themeMix)
        gl.uniform2f(U.uPointer, pointerX, pointerY)

        gl.uniform4f(U.uCard, 0, 0, stageW, stageH)
        gl.uniform1f(U.uRadius, Math.max(8, cur.cornerRadius))
        gl.uniform1f(U.uCornerExp, config.cornerExp)

        gl.uniform1f(U.uIsNotch, isNotch ? 1.0 : 0.0)
        gl.uniform1i(U.uAnchor, anchorToInt(cur.anchor))
        gl.uniform1f(U.uExpanded, cur.expanded ? 1.0 : 0.0)
        gl.uniform4f(U.uNotchEar, earLeft, earRight, earHL, earHR)
        gl.uniform4f(U.uNotchBot, botL, botR, botHL, botHR)
        gl.uniform3f(U.uNotchVert, yTop, yBot, resolvedTension)

        gl.uniform1f(U.uIntensity, config.intensity / 100)
        gl.uniform1f(U.uHueW, effectiveHueW)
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

        gl.uniform1i(U.uKeepCount, keepCount)
        gl.uniform4fv(U.uKeepBoxes, flatKeep)

        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }

      const tick = (now: number) => {
        rafId = null
        const cur = propsRef.current
        if (!cur.windowVisible || cur.tucked) {
          lastTime = 0
          return
        }

        if (!lastTime) lastTime = now
        const dt = Math.min((now - lastTime) / 1000, 0.05)
        lastTime = now

        const alwaysOn = config.triggerMode === 'always'
        const targetHover = alwaysOn || isHovered ? 1.0 : 0.0
        const tau = targetHover > hover ? 0.16 : 0.32
        hover += (targetHover - hover) * (1.0 - Math.exp(-dt / tau))
        if (targetHover === 0.0 && hover < 0.001) hover = 0.0
        if (targetHover === 1.0 && hover > 0.999) hover = 1.0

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

        if (!cur.reducedMotion && hover > 0.001) {
          loopClock = (loopClock + (dt * (config.flow / 100)) / 33.6) % 1.0
        }

        drawFrame()

        const transitioning =
          Math.abs(targetHover - hover) > 0.001 ||
          Math.abs(themeTarget - themeMix) > 0.001 ||
          paletteBlend < 1.0 ||
          surfaceBlend < 1.0
        const animating = hover > 0.001 && (!cur.reducedMotion || transitioning)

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
      wakeRef.current = wake
      syncRef.current = (nextW: number, nextH: number) => {
        const cur = propsRef.current
        if (!cur.windowVisible || cur.tucked) return
        drawFrame(nextW, nextH)
      }

      const onPointerEnter = (e: PointerEvent) => {
        isHovered = true
        const r = panel.getBoundingClientRect()
        pointerX = e.clientX - r.left
        pointerY = e.clientY - r.top
        wake()
      }

      const onPointerMove = (e: PointerEvent) => {
        isHovered = true
        const r = panel.getBoundingClientRect()
        pointerX = e.clientX - r.left
        pointerY = e.clientY - r.top
        if (propsRef.current.expanded) {
          const row = (e.target as HTMLElement | null)?.closest<HTMLElement>(
            '.clip-list > .row, .notif-card, .shelf-row, .app-tile, .sound-channel',
          )
          if (row) {
            const rr = row.getBoundingClientRect()
            row.style.setProperty('--mx', `${e.clientX - rr.left}px`)
            row.style.setProperty('--my', `${e.clientY - rr.top}px`)
          }
        }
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

      panel.addEventListener('pointerenter', onPointerEnter, { passive: true })
      panel.addEventListener('pointermove', onPointerMove, { passive: true })
      panel.addEventListener('pointerleave', onPointerLeave)

      const ro = new ResizeObserver(() => {
        if (!propsRef.current.moving && !overrideSizeRef.current) wake()
      })
      ro.observe(panel)

      drawFrame()
      wake()

      return () => {
        if (rafId !== null) cancelAnimationFrame(rafId)
        wakeRef.current = () => {}
        syncRef.current = () => {}
        overrideSizeRef.current = null
        unsubscribe()
        ro.disconnect()
        panel.removeEventListener('pointerenter', onPointerEnter)
        panel.removeEventListener('pointermove', onPointerMove)
        panel.removeEventListener('pointerleave', onPointerLeave)
        gl.deleteVertexArray(vao)
        gl.deleteProgram(prog)
        gl.deleteShader(vs)
        gl.deleteShader(fs)
      }
    }, [enabled, panelRef])

    if (!enabled) return null

    return (
      <canvas
        ref={canvasRef}
        className="island-inner-lit-canvas pointer-events-none absolute inset-0 z-0 h-full w-full"
        aria-hidden="true"
      />
    )
  },
)

export default IslandInnerLitLayer
