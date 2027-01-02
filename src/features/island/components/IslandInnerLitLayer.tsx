/**
 * 灵动岛 WebGL2 流光内照渲染层（透明 Alpha 通道、floating 超椭圆 / notch 同源流体耳翼 SDF、按需停帧）。
 * - 挂载于灵动岛壳体 panelRef 底层，外部区域输出 alpha=0 保持桌面完全透明；
 * - notch 形态直接复用 notchPath.ts 的 resolveNotchGeometry 同源参数计算内凹耳翼与底角椭圆；
 * - 刘海 SDF 与平滑内距完整纳入顶边（y = 0）与左右耳翼/侧壁/底角闭环，顶边流光、1px 细高光与 3.8px Bayer 点阵完整连续，同时保留文字护城河防糊字；
 * - 支持「常开（always）」与「悬停点亮（hover）」双触发模式，与设置页实时跨窗口同步。
 */
import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  INNER_LIT_PALETTES,
  findInnerLitPaletteIndex,
  findInnerLitSurface,
  hexToRgbTuple,
  loadInnerLitConfig,
  subscribeInnerLitConfig,
  type InnerLitConfig,
} from '@/lib/innerLitConfig'
import type { ThemeEdgeLightDotType, ThemeEdgeLightV3 } from '@/lib/themeCustomV3'
import { resolveAutoEarTension, resolveNotchGeometry, type NotchAnchor } from '../notchPath'

export interface IslandInnerLitLayerHandle {
  /** 动画帧内零 React 重渲染直接同步画布尺寸与刘海 SDF 几何参数。 */
  syncGeometry: (width: number, height: number) => void
}

export interface IslandInnerLitLayerProps {
  panelRef: React.RefObject<HTMLElement | null>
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
  /** 自定义主题 v3 边缘流光参数（传入后以透明叠层模式运行，零遮挡自定义背景） */
  customEdgeLight?: ThemeEdgeLightV3 | null
  /** 自定义主题亮/暗色调 */
  customTone?: 'dark' | 'light'
  /** 宿主形态：island 为灵动岛，window 为设置窗（启用中心阅读护城河） */
  surfaceMode?: 'island' | 'window'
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
uniform float uReach;
uniform int uDotType;
uniform float uCustomOverlay;
uniform float uSurfaceMode;
uniform float uTextGuard;

uniform vec3 uStainA, uHueAA, uHueBA, uBrightA;
uniform vec3 uStainB, uHueAB, uHueBB, uBrightB;
uniform float uPaletteMix;

uniform vec3 uBaseTop;
uniform vec3 uBaseBot;
uniform float uBaseAlpha;

uniform vec4 uSheetRect;
uniform float uSheetRadius;
uniform vec2 uComet1;
uniform vec2 uComet2;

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
  for (int i = 1; i <= 6; i++) {
    float u = float(i) / 6.0;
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
  for (int i = 1; i <= 5; i++) {
    float ang = (float(i) / 5.0) * HALF_PI;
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
      // 仅在左耳翼包围盒附近求解三次贝塞尔，主体区域跳过 6 段折线遍历
      if (p.x < earL + max(24.0, earL) && p.y < yTop + earHL + 24.0) {
        d = min(d, distEarCubicLeft(p, earL, earHL, yTop, t));
      }
    } else {
      d = min(d, sdSegment(p, vec2(0.0, yTop), vec2(earL, yTop + earHL)));
    }
    d = min(d, sdSegment(p, vec2(earL, yTop + earHL), vec2(earL, yBot - botHL)));
    if (botL > 0.001 && botHL > 0.001 && p.x < earL + botL + 24.0 && p.y > yBot - botHL - 24.0) {
      d = min(d, distBottomArcLeft(p, earL + botL, yBot - botHL, botL, botHL));
    }
  }

  d = min(d, sdSegment(p, vec2(earL + botL, yBot), vec2(w - earR - botR, yBot)));

  if (uAnchor == 2) {
    d = min(d, sdSegment(p, vec2(w, 0.0), vec2(w, yBot)));
  } else {
    vec2 mp = vec2(w - p.x, p.y);
    if (botR > 0.001 && botHR > 0.001 && mp.x < earR + botR + 24.0 && mp.y > yBot - botHR - 24.0) {
      d = min(d, distBottomArcLeft(mp, earR + botR, yBot - botHR, botR, botHR));
    }
    d = min(d, sdSegment(mp, vec2(earR, yTop + earHR), vec2(earR, yBot - botHR)));
    if (earR > 0.001 && earHR > 0.001) {
      if (mp.x < earR + max(24.0, earR) && mp.y < yTop + earHR + 24.0) {
        d = min(d, distEarCubicLeft(mp, earR, earHR, yTop, t));
      }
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
  } else if (p.x < earL + 36.0 && p.y < yTop + earHL + 36.0) {
    float earDistL = (earL > 0.001 && earHL > 0.001)
      ? distEarCubicLeft(p, earL, earHL, yTop, t)
      : sdSegment(p, vec2(0.0, yTop), vec2(earL, yTop + earHL));
    float wallDistL = sdSegment(p, vec2(earL, yTop + earHL), vec2(earL, yBot));
    eL = min(earDistL, wallDistL);
  } else {
    eL = max(p.x - earL, 0.0);
  }

  float eR;
  if (uAnchor == 2) {
    eR = max(rect.x + w - p.x, 0.0);
  } else {
    vec2 mp = vec2(w - p.x, p.y);
    if (mp.x < earR + 36.0 && mp.y < yTop + earHR + 36.0) {
      float earDistR = (earR > 0.001 && earHR > 0.001)
        ? distEarCubicLeft(mp, earR, earHR, yTop, t)
        : sdSegment(mp, vec2(0.0, yTop), vec2(earR, yTop + earHR));
      float wallDistR = sdSegment(mp, vec2(earR, yTop + earHR), vec2(earR, yBot));
      eR = min(earDistR, wallDistR);
    } else {
      eR = max(mp.x - earR, 0.0);
    }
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

float computeKeepMask(vec2 p) {
  if (uKeepCount <= 0) return 1.0;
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

  float r1 = length(p - c1);
  float r2 = length(p - c2);
  float g1 = exp(-(r1 * r1) / (120.0 * 120.0));
  float g2 = exp(-(r2 * r2) / (120.0 * 120.0));
  comets = (g1 + g2) * exp(-depth / (0.8 * hueW));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, (uResolution.y * uDpr) - gl_FragCoord.y) / uDpr;

  if (uCard.z <= 1.0 || uCard.w <= 1.0) {
    discard;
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
    discard;
  }

  vec3 stainCol  = mix(uStainA,  uStainB,  uPaletteMix);
  vec3 hueACol   = mix(uHueAA,   uHueAB,   uPaletteMix);
  vec3 hueBCol   = mix(uHueBA,   uHueBB,   uPaletteMix);
  vec3 brightCol = mix(uBrightA, uBrightB, uPaletteMix);

  float tY = clamp((p.y - uCard.y) / max(uCard.w, 1.0), 0.0, 1.0);
  // 由当前表面材质预设动态驱动基底渐变与透明度
  vec3 surfaceBase = mix(uBaseTop, uBaseBot, tY);

  // 单遍感知展开态 .acrylic-sheet 玻璃片区域：零 GPU 回读实现烟熏磨砂柔化
  float sheetMask = 0.0;
  float sheetTopHighlight = 0.0;
  if (uExpanded > 0.5 && uSheetRect.z > 1.0 && uSheetRect.w > 1.0) {
    vec2 sHalf = uSheetRect.zw * 0.5;
    vec2 sCenter = uSheetRect.xy + sHalf;
    float sR = min(uSheetRadius, min(sHalf.x, sHalf.y));
    vec2 sQ = abs(p - sCenter) - sHalf + vec2(sR);
    float sSd = length(max(sQ, 0.0)) + min(max(sQ.x, sQ.y), 0.0) - sR;
    sheetMask = 1.0 - smoothstep(-aa, aa, sSd);
    float sheetInTop = max(p.y - uSheetRect.y, 0.0);
    sheetTopHighlight = sheetMask * exp(-sheetInTop / 18.0);
  }

  // custom 透明叠层模式：悬停值为 0 时直接丢弃像素，保证 0% 遮挡与极低功耗
  if (uCustomOverlay > 0.5 && uHover <= 0.001) {
    discard;
  }

  float effectiveGuard = mix(max(uTextGuard, 0.68), uTextGuard, uExpanded);
  float keepMask = 1.0;
  if (uSurfaceMode > 0.5) {
    vec2 normC = (p - center) / max(halfSize, vec2(1.0));
    keepMask = smoothstep(0.20, 0.98, length(normC));
  } else {
    keepMask = computeKeepMask(p);
  }
  float guardFull  = mix(1.0 - effectiveGuard, 1.0, keepMask);
  float guardPixel = mix(1.0 - 0.6 * effectiveGuard, 1.0, keepMask);
  float guardStain = mix(1.0 - 0.4 * effectiveGuard, 1.0, keepMask);

  float depth = evalDepthAt(p, uCard);
  float stain, hue, bright, comets;
  vec3 hueCol;
  evalLightLayersWithDepth(p, depth, uComet1, uComet2, uHueW, hueACol, hueBCol, stain, hue, hueCol, bright, comets);

  float low = 0.8 + 0.4 * smoothstep(-0.4, 1.0, (p.y - center.y) / max(halfSize.y, 1.0));
  vec3 cometCol = mix(hueCol, vec3(1.0), 0.30);

  float stateLightGain = mix(0.76, 1.0, uExpanded);
  vec3 rawLight = (hueCol * hue * 0.55 + brightCol * bright * 0.55 + cometCol * comets * 0.50)
                * low * guardFull * uHover * uIntensity * stateLightGain;

  // 玻璃片内将流光柔和漫射并衰减，模拟烟熏磨砂玻璃片透光感
  if (sheetMask > 0.001) {
    float lum = dot(rawLight, vec3(0.299, 0.587, 0.114));
    vec3 diffused = mix(rawLight, vec3(lum), 0.32) * 0.40;
    rawLight = mix(rawLight, diffused, sheetMask);
    stain *= mix(1.0, 0.52, sheetMask);
  }

  float inward = max(-sd, 0.0);
  float sheenWave = 0.5 + 0.5 * sin(0.02 * p.x + 0.013 * p.y - turn(12.0));
  float sheen = exp(-depth / 7.0) * (0.45 + 0.55 * sheenWave * sheenWave + 1.2 * comets) * (0.8 + 0.2 * breath(14.0, 0.4));
  float rim = exp(-pow((inward - 0.6) / 0.5, 2.0));
  float ptrDist = length(p - uPointer);
  float maxHalf = max(halfSize.x, halfSize.y);
  float facing = exp(-pow(ptrDist / (0.9 * maxHalf), 2.0));
  float edgeScale = mix(0.46, 1.0, uExpanded);
  float whiteEdge = (sheen * (0.35 + 0.5 * facing) + rim * (0.25 + 0.6 * facing + 0.5 * comets))
                  * uHover * guardFull * uIntensity * edgeScale * mix(1.0, 0.38, sheetMask);

  float idleRim = (0.12 + 0.30 * exp(-(ptrDist * ptrDist) / (240.0 * 240.0))) * rim;

  bool needDark = uTheme < 0.999;
  bool needLight = uTheme > 0.001;
  vec3 midHue = mix(hueACol, hueBCol, 0.5);

  if (uCustomOverlay > 0.5) {
    vec3 overlayRgb = vec3(0.0);
    float overlayA = 0.0;
    float stainAmt = clamp(0.42 * stain * uHover * uIntensity * guardStain, 0.0, 0.55);
    vec3 bloomCol = 1.0 - exp(-rawLight * 1.1);
    float bloomPeak = max(max(bloomCol.r, bloomCol.g), bloomCol.b);
    overlayRgb += mix(stainCol, midHue, uTheme * 0.6) * stainAmt;
    overlayRgb += bloomCol * mix(1.0, 0.65, uTheme);
    overlayRgb += vec3(whiteEdge * mix(0.9, 0.45, uTheme) + sheetTopHighlight * 0.04);
    overlayA = max(stainAmt * 0.65, clamp(bloomPeak * 0.95 + whiteEdge * 0.85, 0.0, 0.92));

    // custom 模式渲染 4 种同源几何点阵（响应 dotType 与 reach）
    float bayerFadeCustom = 1.0 - sheetMask;
    if (bayerFadeCustom > 0.04 && uHover > 0.001 && uIntensity > 0.001 && depth < uReach) {
      float pitch = 13.0;
      vec2 cell = floor(p / pitch);
      vec2 q = (cell + 0.5) * pitch;
      float dEdge = evalDepthAt(q, uCard);
      if (dEdge < uReach) {
        float a = atan(q.y - center.y, q.x - center.x);
        float v = evalDotFormula(uDotType, dEdge, a, q);
        float fade = pow(clamp(1.0 - dEdge / max(uReach, 1.0), 0.0, 1.0), 1.85) * uHover * guardPixel * bayerFadeCustom;
        float val = v * fade;
        float dotRadius = 0.35 + 1.0 * val;
        float strength = (0.05 + 0.28 * val) * uIntensity;
        float distToDot = length(p - q);
        float dotMask = 1.0 - smoothstep(dotRadius - aa, dotRadius + aa, distToDot);
        vec3 dotCol = mix(midHue, vec3(1.0), mix(0.28, -0.35, uTheme));
        overlayRgb += max(dotCol, vec3(0.0)) * dotMask * strength;
        overlayA = clamp(overlayA + dotMask * strength * 0.85, 0.0, 0.95);
      }
    }

    float aOut = clamp(overlayA, 0.0, 1.0) * cardMask;
    fragColor = vec4(clamp(overlayRgb, 0.0, 1.0) * cardMask, aOut);
    return;
  }

  vec3 darkCol = vec3(0.0);
  vec3 lightCol = vec3(0.0);

  if (needDark) {
    darkCol = mix(surfaceBase, stainCol, clamp(0.85 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
    darkCol += 1.0 - exp(-rawLight * 1.15);
    darkCol += vec3(whiteEdge + idleRim + sheetTopHighlight * 0.045);
  }

  if (needLight) {
    lightCol = mix(surfaceBase, midHue, clamp(0.22 * stain * uHover * uIntensity * guardStain, 0.0, 1.0));
    float peak = max(max(rawLight.r, rawLight.g), rawLight.b);
    if (peak > 1e-4) {
      vec3 tint = rawLight / peak;
      float tintAmt = (1.0 - exp(-peak * 1.8)) * 0.86;
      lightCol = mix(lightCol, tint, clamp(tintAmt, 0.0, 1.0));
    }
    lightCol += vec3(whiteEdge * 0.45 + sheetTopHighlight * 0.035);
    lightCol = mix(lightCol, vec3(0.82, 0.82, 0.87), rim * 0.35 * (1.0 - uHover * 0.5));
  }

  // 直接复用已求值的光场结果生成 8x8 Bayer 点阵（立砍约 50% ALU）；玻璃片内部完全跳过锐利点阵
  float bayerFade = 1.0 - sheetMask;
  if (bayerFade > 0.04 && uHover > 0.001 && uIntensity > 0.001 && depth < 1.55 * uHueW + 28.0) {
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
        darkCol += pxCol * sq * 0.16 * guardPixel * bayerFade;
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
        lightCol = mix(lightCol, hueCol * 0.85, clamp(sqL * 0.16 * guardPixel * bayerFade, 0.0, 1.0));
      }
    }
  }

  // 半透磨砂材质预乘 Alpha：发光与边缘高光自然抬升局部不透明度
  vec3 cardCol = clamp(needLight && needDark ? mix(darkCol, lightCol, uTheme) : (needLight ? lightCol : darkCol), 0.0, 1.0);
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

function dotTypeToInt(dotType: ThemeEdgeLightDotType): number {
  switch (dotType) {
    case 'Lattice':
      return 1
    case 'Waves':
      return 2
    case 'Arms':
      return 3
    case 'Rings':
    default:
      return 0
  }
}

function evalEarCubicUnitTs(u: number, t: number): [number, number] {
  const inv = 1 - u
  const b1 = 3 * inv * inv * u
  const b2 = 3 * inv * u * u
  const b3 = u * u * u
  return [b1 * t + b2 + b3, b2 * (1 - t) + b3]
}

function fract(x: number): number {
  return x - Math.floor(x)
}

function perimeterPointTs(phase: number, w: number, h: number): [number, number] {
  const perim = 2 * (w + h)
  let s = fract(phase) * perim
  if (s < w) return [s, 0]
  s -= w
  if (s < h) return [w, s]
  s -= h
  if (s < w) return [w - s, h]
  s -= w
  return [0, h - s]
}

function notchPerimeterPointTs(
  phase: number,
  w: number,
  anchorInt: number,
  earL: number,
  earR: number,
  earHL: number,
  earHR: number,
  botL: number,
  botR: number,
  botHL: number,
  botHR: number,
  yTop: number,
  yBot: number,
  t: number,
): [number, number] {
  const halfPi = Math.PI * 0.5
  const lenTop = Math.max(0, w)
  const lenRightEar = anchorInt === 2 ? 0 : (earR + earHR) * 0.85
  const lenRightWall = anchorInt === 2 ? Math.max(0, yBot) : Math.max(0, yBot - botHR - (yTop + earHR))
  const lenBotR = anchorInt === 2 ? 0 : (botR + botHR) * 0.78
  const lenBot = Math.max(0, w - earR - botR - (earL + botL))
  const lenBotL = anchorInt === 1 ? 0 : (botL + botHL) * 0.78
  const lenLeftWall = anchorInt === 1 ? Math.max(0, yBot) : Math.max(0, yBot - botHL - (yTop + earHL))
  const lenLeftEar = anchorInt === 1 ? 0 : (earL + earHL) * 0.85

  const total = Math.max(
    1,
    lenTop + lenRightEar + lenRightWall + lenBotR + lenBot + lenBotL + lenLeftWall + lenLeftEar,
  )
  let s = fract(phase) * total
  if (s < lenTop && lenTop > 0.001) return [w * (s / lenTop), 0]
  s -= lenTop
  if (s < lenRightEar && lenRightEar > 0.001) {
    const [ex, ey] = evalEarCubicUnitTs(s / lenRightEar, t)
    return [w - earR * ex, yTop + earHR * ey]
  }
  s -= lenRightEar
  if (s < lenRightWall && lenRightWall > 0.001) {
    if (anchorInt === 2) return [w, yBot * (s / lenRightWall)]
    return [w - earR, yTop + earHR + (yBot - botHR - (yTop + earHR)) * (s / lenRightWall)]
  }
  s -= lenRightWall
  if (s < lenBotR && lenBotR > 0.001) {
    const ang = (s / lenBotR) * halfPi
    return [w - earR - botR + botR * Math.cos(ang), yBot - botHR + botHR * Math.sin(ang)]
  }
  s -= lenBotR
  if (s < lenBot && lenBot > 0.001) {
    return [w - earR - botR + (earL + botL - (w - earR - botR)) * (s / lenBot), yBot]
  }
  s -= lenBot
  if (s < lenBotL && lenBotL > 0.001) {
    const ang = (1 - s / lenBotL) * halfPi
    return [earL + botL - botL * Math.cos(ang), yBot - botHL + botHL * Math.sin(ang)]
  }
  s -= lenBotL
  if (s < lenLeftWall && lenLeftWall > 0.001) {
    if (anchorInt === 1) return [0, yBot * (1 - s / lenLeftWall)]
    return [earL, yBot - botHL + (yTop + earHL - (yBot - botHL)) * (s / lenLeftWall)]
  }
  s -= lenLeftWall
  if (lenLeftEar > 0.001) {
    const v = Math.max(0, Math.min(1, 1 - s / lenLeftEar))
    const [ex, ey] = evalEarCubicUnitTs(v, t)
    return [earL * ex, yTop + earHL * ey]
  }
  return [0, 0]
}

const IslandInnerLitLayer = memo(forwardRef<IslandInnerLitLayerHandle, IslandInnerLitLayerProps>(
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
      customEdgeLight = null,
      customTone = 'dark',
      surfaceMode = 'island',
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
      customEdgeLight,
      customTone,
      surfaceMode,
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
      customEdgeLight,
      customTone,
      surfaceMode,
    }

    const wakeRef = useRef<() => void>(() => {})
    const pulseRef = useRef<() => void>(() => {})
    const markDirtyRef = useRef<() => void>(() => {})
    const syncRef = useRef<(w: number, h: number) => void>(() => {})
    const applyCustomRef = useRef<() => void>(() => {})
    const overrideSizeRef = useRef<{ width: number; height: number } | null>(null)
    const prevExpandedRef = useRef(expanded)
    const [glGeneration, setGlGeneration] = useState(0)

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
      applyCustomRef.current()
      if (expanded && !prevExpandedRef.current && customEdgeLight?.trigger === 'hover') {
        pulseRef.current()
      }
      prevExpandedRef.current = expanded
      markDirtyRef.current()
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
      customEdgeLight,
      customTone,
      surfaceMode,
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
        preserveDrawingBuffer: false,
        powerPreference: 'low-power',
      })
      if (!gl) return
      let contextLost = false
      let restoringFromContextLoss = false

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
        uReach: loc('uReach'),
        uDotType: loc('uDotType'),
        uCustomOverlay: loc('uCustomOverlay'),
        uSurfaceMode: loc('uSurfaceMode'),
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
        uSheetRect: loc('uSheetRect'),
        uSheetRadius: loc('uSheetRadius'),
        uComet1: loc('uComet1'),
        uComet2: loc('uComet2'),
        uKeepCount: loc('uKeepCount'),
        uKeepBoxes: loc('uKeepBoxes'),
      }

      const toPaletteRgb = (idx: number) => {
        const p = INNER_LIT_PALETTES[idx]
        return {
          stain: hexToRgbTuple(p.stain),
          hueA: hexToRgbTuple(p.hueA),
          hueB: hexToRgbTuple(p.hueB),
          bright: hexToRgbTuple(p.bright),
        }
      }

      let config: InnerLitConfig = loadInnerLitConfig()
      let paletteIndex = findInnerLitPaletteIndex(config.paletteId)
      let prevPaletteIndex = paletteIndex
      let palRgbA = toPaletteRgb(prevPaletteIndex)
      let palRgbB = toPaletteRgb(paletteIndex)
      let paletteBlend = 1.0
      let customDotTypeInt = 0
      let currSurface = findInnerLitSurface(config.surfaceId)
      let prevSurface = currSurface
      let surfTopA = hexToRgbTuple(prevSurface.baseTop)
      let surfTopB = hexToRgbTuple(currSurface.baseTop)
      let surfBotA = hexToRgbTuple(prevSurface.baseBot)
      let surfBotB = hexToRgbTuple(currSurface.baseBot)
      let surfaceBlend = 1.0
      let themeMix = config.tone === 'light' ? 1.0 : 0.0
      let themeTarget = themeMix

      const syncFromCustomProp = () => {
        const custom = propsRef.current.customEdgeLight
        if (!custom) return
        const nextPal = {
          stain: hexToRgbTuple(custom.stain),
          hueA: hexToRgbTuple(custom.hueA),
          hueB: hexToRgbTuple(custom.hueB),
          bright: hexToRgbTuple(custom.bright),
        }
        palRgbA = nextPal
        palRgbB = nextPal
        paletteBlend = 1.0
        customDotTypeInt = dotTypeToInt(custom.dotType)
        themeTarget = propsRef.current.customTone === 'light' ? 1.0 : 0.0
        themeMix = themeTarget
      }

      if (propsRef.current.customEdgeLight) {
        syncFromCustomProp()
      }

      let stageW = Math.max(1, propsRef.current.width)
      let stageH = Math.max(1, propsRef.current.height)
      let dpr = Math.min(window.devicePixelRatio || 1, 1.25)
      let loopClock = 0.12
      const initialTrigger = propsRef.current.customEdgeLight?.trigger ?? config.triggerMode
      let hover = initialTrigger === 'always' ? 1.0 : 0.0
      let isHovered = false
      const IDLE_FREEZE_AFTER_MS = 10_000
      let pointerX = stageW - 18
      let pointerY = 16
      let pointerActiveUntil = 0
      let expandPulseUntil = 0
      let lastActiveAt = performance.now()
      let resolvedWinRadius = Math.max(8, propsRef.current.cornerRadius)
      let rafId: number | null = null
      let timerId: number | null = null
      let scheduledDueAt = 0
      let lastTime = 0
      let geometryDirty = true
      let cachedKeepCount = 0
      let lastMeasuredExpanded = propsRef.current.expanded
      let sheetRectX = 0
      let sheetRectY = 0
      let sheetRectW = 0
      let sheetRectH = 0
      let sheetRadius = 18
      let panelOriginLeft = 0
      let panelOriginTop = 0
      let lastHoverMx = -999
      let lastHoverMy = -999
      let lastHoverRow: HTMLElement | null = null
      let lastHoverRowLeft = 0
      let lastHoverRowTop = 0
      const flatKeep = new Float32Array(32)

      const refreshPanelOrigin = () => {
        const rect = panel.getBoundingClientRect()
        panelOriginLeft = rect.left
        panelOriginTop = rect.top
        return rect
      }

      const syncCanvasSize = (forcedW?: number, forcedH?: number) => {
        if (forcedW && forcedH && forcedW > 0 && forcedH > 0) {
          stageW = Math.max(1, forcedW)
          stageH = Math.max(1, forcedH)
        } else if (overrideSizeRef.current) {
          stageW = Math.max(1, overrideSizeRef.current.width)
          stageH = Math.max(1, overrideSizeRef.current.height)
        } else if (propsRef.current.moving) {
          stageW = Math.max(1, propsRef.current.width)
          stageH = Math.max(1, propsRef.current.height)
        } else if (geometryDirty) {
          const rect = refreshPanelOrigin()
          stageW = Math.max(1, rect.width || propsRef.current.width)
          stageH = Math.max(1, rect.height || propsRef.current.height)
        }
        dpr = Math.min(window.devicePixelRatio || 1, 1.25)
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
        const pRect = refreshPanelOrigin()
        if (pRect.width <= 1 || pRect.height <= 1) {
          sheetRectX = 0
          sheetRectY = 0
          sheetRectW = 0
          sheetRectH = 0
          return 0
        }
        let count = 0
        flatKeep.fill(0)

        if (!isExpanded) {
          sheetRectX = 0
          sheetRectY = 0
          sheetRectW = 0
          sheetRectH = 0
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

        // 同步缓存内嵌 .acrylic-sheet 玻璃片几何（零每帧回读）
        const sheetEl = panel.querySelector<HTMLElement>('.island-body-shell.acrylic-sheet')
        if (sheetEl) {
          const sr = sheetEl.getBoundingClientRect()
          if (sr.width > 2 && sr.height > 2) {
            sheetRectX = sr.left - pRect.left
            sheetRectY = sr.top - pRect.top
            sheetRectW = sr.width
            sheetRectH = sr.height
            const parsedSheetR = parseFloat(window.getComputedStyle(sheetEl).borderTopLeftRadius)
            sheetRadius = Number.isFinite(parsedSheetR) && parsedSheetR > 0 ? parsedSheetR : 18
          } else {
            sheetRectW = 0
            sheetRectH = 0
          }
        } else {
          sheetRectW = 0
          sheetRectH = 0
        }

        // 展开态仅保护 [data-keep] 导航条，正文区由单遍着色器与内嵌 .acrylic-sheet 柔化隔绝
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
        if (contextLost || gl.isContextLost()) return
        syncCanvasSize(forcedW, forcedH)
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.useProgram(prog)
        gl.bindVertexArray(vao)

        const cur = propsRef.current
        const custom = cur.customEdgeLight
        const isCustomOverlay = custom !== null && custom !== undefined
        const isWindowSurface = cur.surfaceMode === 'window'
        const isNotch = !isWindowSurface && cur.contourMode === 'notch'
        const isLine = !isWindowSurface && cur.shape === 'line'
        const isExpanded = isWindowSurface || cur.shape === 'expanded'
        if (isWindowSurface && geometryDirty) {
          const parsedR = parseFloat(window.getComputedStyle(panel).borderTopLeftRadius)
          if (Number.isFinite(parsedR) && parsedR > 0) resolvedWinRadius = parsedR
        }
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

        const effHueWBase = custom ? custom.hueW : config.hueW
        const effIntensity = custom ? custom.intensity : config.intensity
        const effReach = custom ? custom.reach : config.reach
        const effGuard = custom ? custom.guard : config.guard
        const effectiveHueW = cur.expanded || isWindowSurface
          ? effHueWBase
          : Math.min(effHueWBase * 0.46, Math.max(11, stageH * 0.36))
        // 外壳弹簧飞行帧（forcedW/moving）严禁调用 measureKeepBoxes（内部有 getBoundingClientRect/getComputedStyle），
        // 复用最近一次缓存的护城河与玻璃片几何，待飞行结束由 ResizeObserver 统一无回流重测一次
        const inShellFlight = forcedW !== undefined || cur.moving || overrideSizeRef.current !== null
        if (!inShellFlight && (geometryDirty || lastMeasuredExpanded !== cur.expanded)) {
          cachedKeepCount = isWindowSurface ? 0 : measureKeepBoxes(cur.expanded)
          lastMeasuredExpanded = cur.expanded
          geometryDirty = false
        } else if (inShellFlight) {
          geometryDirty = true
        }
        const keepCount = cachedKeepCount

        gl.uniform2f(U.uResolution, stageW, stageH)
        gl.uniform1f(U.uDpr, dpr)
        gl.uniform1f(U.uLoop, loopClock)
        gl.uniform1f(U.uHover, hover)
        gl.uniform1f(U.uTheme, themeMix)
        gl.uniform2f(U.uPointer, pointerX, pointerY)

        gl.uniform4f(U.uCard, 0, 0, stageW, stageH)
        gl.uniform1f(U.uRadius, Math.max(8, isWindowSurface ? resolvedWinRadius : cur.cornerRadius))
        gl.uniform1f(U.uCornerExp, config.cornerExp)

        gl.uniform1f(U.uIsNotch, isNotch ? 1.0 : 0.0)
        gl.uniform1i(U.uAnchor, anchorToInt(cur.anchor))
        gl.uniform1f(U.uExpanded, cur.expanded || isWindowSurface ? 1.0 : 0.0)
        gl.uniform4f(U.uNotchEar, earLeft, earRight, earHL, earHR)
        gl.uniform4f(U.uNotchBot, botL, botR, botHL, botHR)
        gl.uniform3f(U.uNotchVert, yTop, yBot, resolvedTension)

        gl.uniform1f(U.uIntensity, effIntensity / 100)
        gl.uniform1f(U.uHueW, effectiveHueW)
        gl.uniform1f(U.uReach, effReach)
        gl.uniform1i(U.uDotType, isCustomOverlay ? customDotTypeInt : INNER_LIT_PALETTES[paletteIndex].dotType)
        gl.uniform1f(U.uCustomOverlay, isCustomOverlay ? 1.0 : 0.0)
        gl.uniform1f(U.uSurfaceMode, isWindowSurface ? 1.0 : 0.0)
        gl.uniform1f(U.uTextGuard, effGuard / 100)

        gl.uniform3fv(U.uStainA, palRgbA.stain)
        gl.uniform3fv(U.uHueAA, palRgbA.hueA)
        gl.uniform3fv(U.uHueBA, palRgbA.hueB)
        gl.uniform3fv(U.uBrightA, palRgbA.bright)

        gl.uniform3fv(U.uStainB, palRgbB.stain)
        gl.uniform3fv(U.uHueAB, palRgbB.hueA)
        gl.uniform3fv(U.uHueBB, palRgbB.hueB)
        gl.uniform3fv(U.uBrightB, palRgbB.bright)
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
        const anchorInt = anchorToInt(cur.anchor)
        const c1 = isNotch
          ? notchPerimeterPointTs(ct, stageW, anchorInt, earLeft, earRight, earHL, earHR, botL, botR, botHL, botHR, yTop, yBot, resolvedTension)
          : perimeterPointTs(ct, stageW, stageH)
        const c2 = isNotch
          ? notchPerimeterPointTs(ct + 0.5, stageW, anchorInt, earLeft, earRight, earHL, earHR, botL, botR, botHL, botHR, yTop, yBot, resolvedTension)
          : perimeterPointTs(ct + 0.5, stageW, stageH)
        gl.uniform2f(U.uComet1, c1[0], c1[1])
        gl.uniform2f(U.uComet2, c2[0], c2[1])
        gl.uniform4f(U.uSheetRect, sheetRectX, sheetRectY, sheetRectW, sheetRectH)
        gl.uniform1f(U.uSheetRadius, sheetRadius)

        gl.uniform1i(U.uKeepCount, keepCount)
        gl.uniform4fv(U.uKeepBoxes, flatKeep)

        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }

      const cancelPending = () => {
        if (timerId !== null) {
          window.clearTimeout(timerId)
          timerId = null
        }
        if (rafId !== null) {
          cancelAnimationFrame(rafId)
          rafId = null
        }
        scheduledDueAt = 0
      }

      const scheduleNext = (delayMs: number) => {
        const clampedDelay = Math.max(16, delayMs)
        scheduledDueAt = performance.now() + clampedDelay
        timerId = window.setTimeout(() => {
          timerId = null
          if (rafId === null) {
            rafId = requestAnimationFrame(tick)
          }
        }, clampedDelay)
      }

      const tick = (now: number) => {
        rafId = null
        scheduledDueAt = 0
        const cur = propsRef.current
        if (!cur.windowVisible || cur.tucked || cur.shape === 'line' || document.hidden) {
          cancelPending()
          lastTime = 0
          return
        }

        if (!lastTime) lastTime = now
        const dt = Math.min((now - lastTime) / 1000, 0.14)
        lastTime = now

        const custom = cur.customEdgeLight
        const effTrigger = custom ? custom.trigger : config.triggerMode
        const effFlow = custom ? custom.flow : config.flow
        const alwaysOn = effTrigger === 'always'
        const pulsed = now < expandPulseUntil
        const targetHover = alwaysOn || isHovered || pulsed ? 1.0 : 0.0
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

        if (!cur.reducedMotion && effFlow > 0 && hover > 0.001) {
          loopClock = (loopClock + (dt * (effFlow / 100)) / 33.6) % 1.0
        }

        drawFrame()

        const transitioning =
          Math.abs(targetHover - hover) > 0.001 ||
          Math.abs(themeTarget - themeMix) > 0.001 ||
          paletteBlend < 1.0 ||
          surfaceBlend < 1.0 ||
          pulsed
        const animating = hover > 0.001 && effFlow > 0 && !cur.reducedMotion
        const idleCollapsed =
          !cur.expanded &&
          cur.surfaceMode !== 'window' &&
          !isHovered &&
          !cur.moving &&
          overrideSizeRef.current === null &&
          now >= pointerActiveUntil &&
          !transitioning
        if (!idleCollapsed) {
          lastActiveAt = now
        }
        // 收起态无交互满 10 秒后自动停帧，保持当前 hover=1.0 完整流光与点阵帧静止留在画布上（0 fps / 0 Timer）
        const idleFrozen = idleCollapsed && now - lastActiveAt >= IDLE_FREEZE_AFTER_MS

        if ((animating && !idleFrozen) || transitioning) {
          const fastMode =
            transitioning ||
            cur.moving ||
            overrideSizeRef.current !== null ||
            now < pointerActiveUntil
          // 严禁 delayMs = 0 在 180Hz 屏上满速空转；活跃突发态限 ~60fps，展开静止 ~22fps，收起常驻 ~13fps
          const delayMs = fastMode ? 16 : cur.expanded || isHovered ? 44 : 76
          scheduleNext(delayMs)
        } else {
          lastTime = 0
        }
      }

      const wake = (urgent = false) => {
        if (contextLost || gl.isContextLost()) {
          cancelPending()
          lastTime = 0
          return
        }
        const cur = propsRef.current
        if (!cur.windowVisible || cur.tucked || cur.shape === 'line' || document.hidden) {
          cancelPending()
          lastTime = 0
          return
        }
        if (urgent) {
          lastActiveAt = performance.now()
        }
        if (rafId !== null) return
        if (timerId !== null) {
          if (!urgent && scheduledDueAt - performance.now() <= 20) return
          window.clearTimeout(timerId)
          timerId = null
          scheduledDueAt = 0
        }
        lastTime = 0
        rafId = requestAnimationFrame(tick)
      }
      wakeRef.current = () => wake(true)
      pulseRef.current = () => {
        const now = performance.now()
        lastActiveAt = now
        expandPulseUntil = now + 900
        wake(true)
      }
      applyCustomRef.current = () => {
        if (propsRef.current.customEdgeLight) {
          syncFromCustomProp()
        }
      }
      markDirtyRef.current = () => {
        geometryDirty = true
      }
      syncRef.current = (nextW: number, nextH: number) => {
        const cur = propsRef.current
        if (!cur.windowVisible || cur.tucked || cur.shape === 'line' || document.hidden) return
        lastActiveAt = performance.now()
        geometryDirty = true
        drawFrame(nextW, nextH)
      }

      const onPointerEnter = (e: PointerEvent) => {
        isHovered = true
        const now = performance.now()
        lastActiveAt = now
        pointerActiveUntil = now + 400
        const r = refreshPanelOrigin()
        pointerX = e.clientX - r.left
        pointerY = e.clientY - r.top
        wake(true)
      }

      const onPointerMove = (e: PointerEvent) => {
        isHovered = true
        const now = performance.now()
        lastActiveAt = now
        pointerActiveUntil = now + 400
        pointerX = e.clientX - panelOriginLeft
        pointerY = e.clientY - panelOriginTop
        if (propsRef.current.expanded) {
          const dx = Math.abs(e.clientX - lastHoverMx)
          const dy = Math.abs(e.clientY - lastHoverMy)
          if (dx >= 2 || dy >= 2) {
            lastHoverMx = e.clientX
            lastHoverMy = e.clientY
            const row = (e.target as HTMLElement | null)?.closest<HTMLElement>(
              '.clip-list > .row, .notif-card, .shelf-row, .app-tile, .sound-channel',
            )
            if (row) {
              // 同一行内移动复用缓存左上角，避免每 2px 指针移动调用 getBoundingClientRect
              if (row !== lastHoverRow) {
                const rr = row.getBoundingClientRect()
                lastHoverRow = row
                lastHoverRowLeft = rr.left
                lastHoverRowTop = rr.top
              }
              row.style.setProperty('--mx', `${e.clientX - lastHoverRowLeft}px`)
              row.style.setProperty('--my', `${e.clientY - lastHoverRowTop}px`)
            } else {
              lastHoverRow = null
            }
          }
        }
        wake(false)
      }

      const onPointerLeave = () => {
        isHovered = false
        lastHoverRow = null
        pointerActiveUntil = performance.now() + 400
        wake(true)
      }

      const onVisibilityChange = () => {
        if (document.hidden) {
          cancelPending()
          lastTime = 0
        } else {
          geometryDirty = true
          wake(true)
        }
      }

      const unsubscribe = subscribeInnerLitConfig((next) => {
        if (propsRef.current.customEdgeLight) {
          config = next
          return
        }
        const nextIdx = findInnerLitPaletteIndex(next.paletteId)
        if (nextIdx !== paletteIndex) {
          prevPaletteIndex = paletteIndex
          paletteIndex = nextIdx
          palRgbA = palRgbB
          palRgbB = toPaletteRgb(paletteIndex)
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

      const onContextLost = (e: Event) => {
        e.preventDefault()
        contextLost = true
        cancelPending()
        lastTime = 0
      }

      const onContextRestored = () => {
        contextLost = false
        restoringFromContextLoss = true
        setGlGeneration((prev) => prev + 1)
      }

      canvas.addEventListener('webglcontextlost', onContextLost)
      canvas.addEventListener('webglcontextrestored', onContextRestored)
      panel.addEventListener('pointerenter', onPointerEnter, { passive: true })
      panel.addEventListener('pointermove', onPointerMove, { passive: true })
      panel.addEventListener('pointerleave', onPointerLeave)
      document.addEventListener('visibilitychange', onVisibilityChange)

      const ro = new ResizeObserver(() => {
        geometryDirty = true
        if (!propsRef.current.moving && !overrideSizeRef.current) wake(true)
      })
      ro.observe(panel)

      drawFrame()
      // trigger='hover' 且初始未悬停时保持零帧休眠，不启动 rAF / 定时器
      const startTrigger = propsRef.current.customEdgeLight?.trigger ?? config.triggerMode
      if (startTrigger === 'always' || isHovered || performance.now() < expandPulseUntil) {
        wake(true)
      }

      return () => {
        cancelPending()
        wakeRef.current = () => {}
        pulseRef.current = () => {}
        applyCustomRef.current = () => {}
        markDirtyRef.current = () => {}
        syncRef.current = () => {}
        overrideSizeRef.current = null
        unsubscribe()
        ro.disconnect()
        canvas.removeEventListener('webglcontextlost', onContextLost)
        canvas.removeEventListener('webglcontextrestored', onContextRestored)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        panel.removeEventListener('pointerenter', onPointerEnter)
        panel.removeEventListener('pointermove', onPointerMove)
        panel.removeEventListener('pointerleave', onPointerLeave)
        if (!restoringFromContextLoss && !gl.isContextLost()) {
          gl.deleteVertexArray(vao)
          gl.deleteProgram(prog)
          gl.deleteShader(vs)
          gl.deleteShader(fs)
          canvas.width = 0
          canvas.height = 0
          gl.getExtension('WEBGL_lose_context')?.loseContext()
        }
      }
    }, [enabled, panelRef, glGeneration])

    if (!enabled) return null

    return (
      <canvas
        ref={canvasRef}
        className="island-inner-lit-canvas pointer-events-none absolute inset-0 z-0 h-full w-full"
        aria-hidden="true"
      />
    )
  },
))

export default IslandInnerLitLayer
