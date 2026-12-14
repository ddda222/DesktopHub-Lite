<script setup lang="ts">
/**
 * DecayNeuroBackdrop — 「墨融（ink）」核心引擎：Paper Shaders Neuro Noise × 原版 Vue Bits DecayCard 透明老鼠啃毛边。
 *
 * 核心视觉与物理机制：
 * 1. 真正的透明 Alpha 有机啃边（Ragged Nibbled Edge + 飞墨碎点）：
 *    - 彻底取消光滑圆角硬切，在片元着色器内基于 C1 连续零接缝外轮廓距离场 `distIn`（含贴顶刘海 G1 凹弧耳翼，
 *      数学上在 x = earLeft 处无任何分段接缝，彻底根绝竖直灰白线）向内安全收缩 `bleedPx`；
 *    - 通过三频分形噪点（低频大口啃咬凹口 + 中频撕裂锯齿 + 高频纸纤维毛刺）配合 1.7px 极窄锐利 `smoothstep`
 *      切割真实透明 Alpha 轮廓，并在咬边外侧安全带内生成离散飞墨碎点与 2px 浸墨深缘，静止态即肉眼一眼可见；
 *    - `distIn <= 0` 处强制 `alpha = 0`，100% 收在 Win32 HRGN / 宿主边界内，绝不被硬切成方框或裁切耳朵；
 *    - 贴顶刘海 / 贴顶分层顶边 `y < 3px` 自动锁定 `topLock = 0` 严丝合缝贴屏，左右弧边与底边全力呈现啃毛边；
 * 2. 原版 Vue Bits `DecayCard.vue` SVG `feTurbulence` + `feDisplacementMap` 鼠标速度驱动与阻尼回弹物理引擎：
 *    - 鼠标滑过时实时计算位移距离 `Math.hypot(dx, dy)` 与指针近场位置 `uMouse`，同时驱动 SVG `feDisplacementMap`
 *      液态扭曲与边缘啃咬动态波动，停手后按 `lerpSpeed` 平滑阻尼回弹；
 * 3. Paper Shaders 官方原版 `neuroNoiseFragmentShader`（Apache 2.0）15 层旋转正弦墨脉 + 全部 20 项参数实时驱动。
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

export type InkContourMode = 'notch' | 'floating' | 'card' | 'window'

const props = withDefaults(
  defineProps<{
    /** 宿主轮廓模式：notch（贴顶刘海/分体顶栏）、floating（悬浮胶囊/展开卡）、card（设置预览卡）、window（设置整窗） */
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
    /** 几何动画进行中（与 LiquidSkin 共享同源 resolveAutoEarTension） */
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
const RENDER_SCALE = 0.85
const NOTCH_TOP_BLEED = 24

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
uniform float uTopBleed;
uniform float uTime;
uniform vec4 uColorFront;
uniform vec4 uColorMid;
uniform vec4 uColorBack;
uniform vec3 uScrim;
uniform float uBrightness;
uniform float uContrast;
uniform float uScale;
uniform float uEdgeDecay;
uniform float uEdgeJagged;
uniform float uEdgeSharpness;
uniform float uEdgeInkRim;
uniform float uSplatterDensity;
uniform float uSplatterSize;
uniform float uDynamicBoost;
uniform float uOuterGuard;
uniform float uScrimOpacity;
uniform float uBackdropOpacity;
uniform float uContourMode;
uniform float uRadius;
uniform float uEarLeft;
uniform float uEarRight;
uniform float uEarHeight;
uniform float uExpanded;
uniform float uIsDark;
uniform vec2 uMouse;
uniform float uMouseActive;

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

/* ---- 3D Simplex Noise（用于三频老鼠啃毛边与飞墨碎点） ---- */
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

float fbm3(vec3 p) {
  float sum = 0.0;
  float amp = 0.54;
  float freq = 1.0;
  for (int i = 0; i < 3; i++) {
    sum += (0.5 + 0.5 * snoise(p * freq)) * amp;
    freq *= 2.05;
    amp *= 0.5;
  }
  return clamp(sum / 0.945, 0.0, 1.0);
}

/* ---- C1 连续零接缝外轮廓内向距离场（正值在宿主内部，0 在外轮廓边界，负值在外部） ---- */
float sdRoundedBoxInward(vec2 p, vec2 size, float r) {
  vec2 halfS = size * 0.5;
  float cr = min(r, min(halfS.x, halfS.y));
  vec2 q = abs(p - halfS) - (halfS - vec2(cr));
  float sd = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;
  return -sd;
}

// 梯度归一化四分之一椭圆凹弧耳翼距离：x = earLeft 处无任何分段接缝，y = earHeight 处 C1 切线连续！
float evalNotchWallDist(float coordX, float coordY, float earW, float earH) {
  if (earW < 0.5) return coordX;
  if (coordX <= 0.0) return coordX;
  float b = max(earH, 1.0);
  float vy = max(b - coordY, 0.0);
  vec2 normQ = vec2(coordX / earW, vy / b);
  float lenQ = length(normQ);
  float f = lenQ - 1.0;
  vec2 gradF = vec2(coordX / (earW * earW), vy / (b * b)) / max(lenQ, 1e-4);
  return f / max(length(gradF), 1e-4);
}

float evalNotchInwardDist(vec2 p, vec2 size) {
  float earL = clamp(uEarLeft, 0.0, size.x * 0.25);
  float earR = clamp(uEarRight, 0.0, size.x * 0.25);
  float earH = clamp(uEarHeight, 0.0, size.y * 0.85);
  // 顶边上扩过扫带（p.y < 0）沿顶沿水平延展为实心底纹，防止 feDisplacementMap 向下拉扯透明像素造成顶沿豁口
  float py = max(0.0, p.y);
  float dLeft = evalNotchWallDist(p.x, py, earL, earH);
  float dRight = evalNotchWallDist(size.x - p.x, py, earR, earH);
  float dHoriz = min(dLeft, dRight);
  float dBottom = size.y - py;
  float bodyW = max(8.0, size.x - earL - earR);
  float r = min(uRadius, min(bodyW * 0.5, size.y * 0.5));
  vec2 cornerQ = vec2(max(0.0, r - dHoriz), max(0.0, r - dBottom));
  float dShape = (cornerQ.x > 0.0 && cornerQ.y > 0.0)
    ? (r - length(cornerQ))
    : min(dHoriz, dBottom);
  return dShape;
}

void main() {
  vec2 safeRes = max(uResolution, vec2(1.0));
  vec2 safeSize = max(uSize, vec2(1.0));
  vec2 pFull = vec2(gl_FragCoord.x, safeRes.y - gl_FragCoord.y) / safeRes * vec2(safeSize.x, safeSize.y + uTopBleed);
  vec2 p = vec2(pFull.x, pFull.y - uTopBleed);

  bool isNotch = uContourMode > 0.5 && uContourMode < 1.5;
  bool isCard = uContourMode > 1.5 && uContourMode < 2.5;
  bool isWindow = uContourMode > 2.5;

  float distIn;
  if (isNotch) {
    distIn = evalNotchInwardDist(p, safeSize);
  } else if (isWindow) {
    distIn = min(min(p.x, safeSize.x - p.x), min(p.y, safeSize.y - p.y));
  } else {
    float r = isCard ? min(uRadius, 12.0) : uRadius;
    distIn = sdRoundedBoxInward(p, safeSize, r);
  }

  // 贴顶刘海 / 分体顶栏顶边平顺锁顶：宽缓过渡覆盖整段耳翼高度（消除耳翼最顶沿水平尖刺触角），
  // 并在上肩首枚按钮安全带适度收敛啃边深度，中下侧边与整条底边仍全力呈现老鼠啃毛边与飞墨碎点（全程零竖直耳翼缝）
  float earZoneY = max(uEarHeight * 1.18, 16.0);
  float topLock = isNotch ? smoothstep(2.0, earZoneY, p.y) : 1.0;
  float upperSideEase = isNotch ? mix(0.42, 1.0, smoothstep(earZoneY, earZoneY + 34.0, p.y)) : 1.0;
  float notchEdgeWeight = topLock * upperSideEase;

  // 鼠标近场活跃度（指针经过边缘附近时局部啃边动态起伏更灵敏）
  float mouseProx = uMouseActive * (1.0 - smoothstep(18.0, 130.0, length(p - uMouse)));
  float dynBoost = clamp(uDynamicBoost + mouseProx * 0.65, 0.0, 1.8);

  // Paper Shaders Neuro Noise 墨脉计算：严格以画布顶部水平中心 (safeSize.x * 0.5, 0.0) 为锚点、
  // 除以恒定逻辑像素基准 320px，彻底解耦窗口/面板高度 safeSize.y 变化，展开收起或切页高度改变时背景纹丝不动零缩放变形
  const float NEURO_PIXEL_BASE = 320.0;
  vec2 neuroUv = (p - vec2(safeSize.x * 0.5, 0.0)) / NEURO_PIXEL_BASE;
  neuroUv *= max(uScale, 0.25);

  float bandSpan = isWindow ? 90.0 : (uExpanded > 0.5 || isCard ? 42.0 : 18.0);
  float edgeBand = 1.0 - smoothstep(0.0, bandSpan, max(0.0, distIn));
  float animZ = uTime * 0.16 + dynBoost * 0.35;
  float j = clamp(uEdgeJagged, 0.0, 2.0);
  float jNorm = clamp(j * 0.5, 0.0, 1.0);

  // 三频分形老鼠啃边噪声（以顶部水平中心逻辑像素锚定，支持 0~2.0 大跨度碎度）
  vec2 noiseP = vec2(p.x - safeSize.x * 0.5, p.y);
  float freqScale = (uExpanded > 0.5 || isCard || isWindow) ? 1.0 : 1.38;
  float nLow = fbm3(vec3(noiseP * (0.036 + j * 0.026) * freqScale, animZ * 0.55));
  float nMid = fbm3(vec3(noiseP * (0.105 + j * 0.082) * freqScale + vec2(17.4, 9.2), animZ * 0.82));
  float nHigh = abs(snoise(vec3(noiseP * (0.28 + j * 0.22) * freqScale + vec2(31.7, 53.1), animZ * 1.05)));

  // 将轻度边缘扭曲叠加进墨脉 UV，令墨脉与啃边走势自然咬合
  neuroUv += (vec2(nLow, nMid) - 0.5) * edgeBand * topLock * (0.04 + min(uEdgeDecay, 2.0) * 0.14) * (0.65 + dynBoost * 0.45);

  float noise = neuroShape(neuroUv, uTime * 0.72);
  noise = (1.0 + uBrightness) * noise * noise;
  noise = pow(max(noise, 0.0001), 0.7 + 6.0 * uContrast);
  noise = min(1.9, noise);

  // Paper Shaders 前景 / 墨丝 / 基底预乘融合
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

  // 中心护眼衬底（可由用户通过 scrimOpacity 0.00 ~ 0.90 自由调节）
  float scrimFeather = isWindow ? 64.0 : (uExpanded > 0.5 || isCard ? 38.0 : 12.0);
  float scrimZone = smoothstep(0.0, scrimFeather, max(0.0, distIn));
  float scrimAmt = clamp(uScrimOpacity, 0.0, 0.9) * mix(0.28, 1.0, scrimZone);
  col = mix(col, uScrim, scrimAmt);

  // ===== 真正透明 Alpha 老鼠啃毛边 + 离散飞墨碎点（含方案 A 全透明设置窗 + 6 项全放开参数） =====
  float decayAmt = clamp(uEdgeDecay, 0.0, 2.0);
  float decayNorm = decayAmt * 0.5;
  float sharp = clamp(uEdgeSharpness, 0.2, 1.0);
  float rimAmt = clamp(uEdgeInkRim, 0.0, 1.0);
  float splatDens = clamp(uSplatterDensity, 0.0, 1.0);
  float splatSize = clamp(uSplatterSize, 0.3, 2.0);

  // 统一全载体透明 Alpha 老鼠啃毛边（收起态 / 展开态 / 贴顶刘海 / 预览卡 / 方案 A 透明设置窗）
  // 拉满 edgeDecay=2.0 时可咬出深邃大胆的有机缺口，同时安全守在透明画布与前景交互区之间
  float maxBitePx = isWindow
    ? mix(0.0, 24.0, decayNorm)
    : (isCard
      ? mix(0.0, 22.0, decayNorm)
      : (uExpanded > 0.5 ? mix(0.0, 24.0, decayNorm) : mix(0.0, 9.2, decayNorm)));

  float biteFrac = clamp(
    nLow * mix(0.62, 0.44, jNorm) +
    nMid * mix(0.24, 0.38, jNorm) +
    nHigh * mix(0.10, 0.30, jNorm),
    0.0,
    1.0
  );
  // 强化大口啃咬凹凸对比，默认即有清晰张力
  biteFrac = smoothstep(0.12, 0.86, biteFrac);

  float guardPx = decayAmt > 0.01 ? uOuterGuard * topLock : 0.0;
  float activeBite = maxBitePx * notchEdgeWeight * (0.86 + 0.24 * dynBoost);
  float threshold = guardPx + biteFrac * activeBite;

  // 咬边锐利度可控：高值（0.8~1.0）呈硬朗老鼠咬痕，低值（0.2~0.4）呈柔和宣纸晕墨
  float aaHalf = mix(3.6, 0.55, (sharp - 0.2) / 0.8);
  float bodyAlpha = smoothstep(threshold - aaHalf, threshold + aaHalf, distIn);

  // 咬边外侧安全带内离散飞墨碎点（受 splatterDensity / splatterSize 独立控制，且永不越出 distIn <= 0.6）
  float splatterSpan = (isWindow || uExpanded > 0.5 || isCard ? 12.0 : 4.8) * (0.45 + 0.55 * splatDens) * (0.7 + 0.3 * decayNorm);
  float splatterZone =
    smoothstep(0.6, 2.0, distIn) *
    (1.0 - smoothstep(threshold - splatterSpan, threshold + 0.5, distIn)) *
    notchEdgeWeight *
    smoothstep(0.03, 0.16, decayAmt) *
    smoothstep(0.02, 0.14, splatDens);
  float invSplatSize = 1.0 / max(splatSize, 0.25);
  float speckA = snoise(vec3(noiseP * (0.24 + 0.18 * jNorm) * invSplatSize * freqScale + vec2(43.2, 19.8), animZ * 0.45));
  float speckB = snoise(vec3(noiseP * (0.52 + 0.24 * jNorm) * invSplatSize * freqScale + vec2(88.1, 11.3), animZ * 0.35));
  float speckVal = speckA * 0.6 + speckB * 0.4;
  float speckThresh = mix(0.74, 0.22, splatDens);
  float splatterAlpha = smoothstep(speckThresh, speckThresh + mix(0.14, 0.05, sharp), speckVal) * splatterZone;

  // 紧贴咬边内缘的浸墨深边（受 edgeInkRim 独立控制）
  float rimSpan = mix(0.6, 4.6, rimAmt);
  float inkLip = smoothstep(threshold + rimSpan, threshold - 0.35, distIn) * bodyAlpha * topLock * smoothstep(0.04, 0.2, decayAmt) * rimAmt;
  vec3 lipCol = mix(uColorMid.rgb, uIsDark > 0.5 ? uColorFront.rgb : uColorMid.rgb, 0.25);
  col = mix(col, lipCol, inkLip * (uIsDark > 0.5 ? 0.58 : 0.64));
  // 飞墨碎点采用高辨识度墨丝色
  col = mix(col, lipCol, splatterAlpha * (1.0 - bodyAlpha) * 0.88);

  float edgeAlpha = clamp(max(bodyAlpha, splatterAlpha), 0.0, 1.0);
  // 严格收束在宿主透明画布边界之内（distIn <= 0 强制透明，永不破 HRGN 或出现硬矩形裁边）
  edgeAlpha *= smoothstep(-0.3, 0.75, distIn);

  float finalAlpha = edgeAlpha * clamp(uBackdropOpacity, 0.15, 1.0);

  // Paper Shaders colorBandingFix 轻微抖动去色带
  float dither = (hash21(gl_FragCoord.xy + fract(uTime) * 19.3) - 0.5) * (1.0 / 255.0);
  col = clamp(col + dither, 0.0, 1.0);

  fragColor = vec4(col * finalAlpha, finalAlpha);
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
let uTopBleed: WebGLUniformLocation | null = null
let uTime: WebGLUniformLocation | null = null
let uColorFront: WebGLUniformLocation | null = null
let uColorMid: WebGLUniformLocation | null = null
let uColorBack: WebGLUniformLocation | null = null
let uScrim: WebGLUniformLocation | null = null
let uBrightness: WebGLUniformLocation | null = null
let uContrast: WebGLUniformLocation | null = null
let uScale: WebGLUniformLocation | null = null
let uEdgeDecay: WebGLUniformLocation | null = null
let uEdgeJagged: WebGLUniformLocation | null = null
let uEdgeSharpness: WebGLUniformLocation | null = null
let uEdgeInkRim: WebGLUniformLocation | null = null
let uSplatterDensity: WebGLUniformLocation | null = null
let uSplatterSize: WebGLUniformLocation | null = null
let uDynamicBoost: WebGLUniformLocation | null = null
let uOuterGuard: WebGLUniformLocation | null = null
let uScrimOpacity: WebGLUniformLocation | null = null
let uBackdropOpacity: WebGLUniformLocation | null = null
let uContourMode: WebGLUniformLocation | null = null
let uRadius: WebGLUniformLocation | null = null
let uEarLeft: WebGLUniformLocation | null = null
let uEarRight: WebGLUniformLocation | null = null
let uEarHeight: WebGLUniformLocation | null = null
let uExpanded: WebGLUniformLocation | null = null
let uIsDark: WebGLUniformLocation | null = null
let uMouse: WebGLUniformLocation | null = null
let uMouseActive: WebGLUniformLocation | null = null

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
let localMouseX = 160
let localMouseY = 18
let mouseActiveLevel = 0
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
  if (mode === 'window') return 3
  if (mode === 'card') return 2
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

function updateNotchClipPath(): void {
  if (props.contourMode !== 'notch') {
    notchClipPath.value = ''
    return
  }
  const w = Math.max(4, cssWidth)
  const h = Math.max(4, cssHeight)
  const expandRatio = clamp((h - 34) / 86, 0, 1)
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

  // 在透明边缘载体上限制 SVG feDisplacementMap 位移幅度不越出安全留白，与着色器老鼠啃边强强联手
  const dispMultiplier = props.contourMode === 'window' ? 1.0 : props.expanded || props.contourMode === 'card' ? 0.55 : 0.34
  const activeScale = currentDisplacement * dispMultiplier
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
    const transientExcess = Math.max(0, currentDisplacement - p.restDecay)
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

  const rect = rootEl.getBoundingClientRect()
  const margin = isDesktop ? 96 : 64
  const inZone =
    x >= rect.left - margin &&
    x <= rect.right + margin &&
    y >= rect.top - margin &&
    y <= rect.bottom + margin
  if (!inZone) return

  pendingPointerDist = Math.min(260, pendingPointerDist + dist)
  localMouseX = clamp(x - rect.left, 0, Math.max(1, rect.width))
  localMouseY = clamp(y - rect.top, 0, Math.max(1, rect.height))
  mouseActiveLevel = 1

  if (rect.width > 0 && rect.height > 0) {
    const nx = clamp((x - (rect.left + rect.width * 0.5)) / (rect.width * 0.5), -1, 1)
    const ny = clamp((y - (rect.top + rect.height * 0.5)) / (rect.height * 0.5), -1, 1)
    const maxShift = props.contourMode === 'window' ? 4.0 : props.expanded || props.contourMode === 'card' ? 2.4 : 1.2
    inertiaTargetX = nx * maxShift
    inertiaTargetY = props.contourMode === 'notch' ? Math.max(0, ny * maxShift * 0.5) : ny * maxShift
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
  const ear = resolveEarMetrics()

  gl.useProgram(program)
  gl.uniform4f(uColorFront, front[0], front[1], front[2], 1)
  gl.uniform4f(uColorMid, mid[0], mid[1], mid[2], 1)
  gl.uniform4f(uColorBack, back[0], back[1], back[2], 1)
  gl.uniform3f(uScrim, back[0], back[1], back[2])
  gl.uniform1f(uBrightness, p.brightness)
  gl.uniform1f(uContrast, p.contrast)
  gl.uniform1f(uScale, p.scale)
  gl.uniform1f(uEdgeDecay, p.edgeDecay)
  gl.uniform1f(uEdgeJagged, p.edgeJagged)
  gl.uniform1f(uEdgeSharpness, p.edgeSharpness)
  gl.uniform1f(uEdgeInkRim, p.edgeInkRim)
  gl.uniform1f(uSplatterDensity, p.splatterDensity)
  gl.uniform1f(uSplatterSize, p.splatterSize)
  gl.uniform1f(uScrimOpacity, p.scrimOpacity)
  gl.uniform1f(uBackdropOpacity, p.backdropOpacity)
  gl.uniform1f(uContourMode, resolveContourCode(props.contourMode))
  gl.uniform1f(uRadius, Math.max(0, props.radius))
  gl.uniform1f(uEarLeft, ear.left)
  gl.uniform1f(uEarRight, ear.right)
  gl.uniform1f(uEarHeight, ear.height)
  gl.uniform1f(uExpanded, props.expanded ? 1 : 0)
  gl.uniform1f(uIsDark, isDark ? 1 : 0)
}

function buildPipeline(): boolean {
  if (!gl) return false
  program = createProgram(gl, VERTEX_SRC, FRAGMENT_SRC)
  if (!program) return false

  uResolution = gl.getUniformLocation(program, 'uResolution')
  uSize = gl.getUniformLocation(program, 'uSize')
  uTopBleed = gl.getUniformLocation(program, 'uTopBleed')
  uTime = gl.getUniformLocation(program, 'uTime')
  uColorFront = gl.getUniformLocation(program, 'uColorFront')
  uColorMid = gl.getUniformLocation(program, 'uColorMid')
  uColorBack = gl.getUniformLocation(program, 'uColorBack')
  uScrim = gl.getUniformLocation(program, 'uScrim')
  uBrightness = gl.getUniformLocation(program, 'uBrightness')
  uContrast = gl.getUniformLocation(program, 'uContrast')
  uScale = gl.getUniformLocation(program, 'uScale')
  uEdgeDecay = gl.getUniformLocation(program, 'uEdgeDecay')
  uEdgeJagged = gl.getUniformLocation(program, 'uEdgeJagged')
  uEdgeSharpness = gl.getUniformLocation(program, 'uEdgeSharpness')
  uEdgeInkRim = gl.getUniformLocation(program, 'uEdgeInkRim')
  uSplatterDensity = gl.getUniformLocation(program, 'uSplatterDensity')
  uSplatterSize = gl.getUniformLocation(program, 'uSplatterSize')
  uDynamicBoost = gl.getUniformLocation(program, 'uDynamicBoost')
  uOuterGuard = gl.getUniformLocation(program, 'uOuterGuard')
  uScrimOpacity = gl.getUniformLocation(program, 'uScrimOpacity')
  uBackdropOpacity = gl.getUniformLocation(program, 'uBackdropOpacity')
  uContourMode = gl.getUniformLocation(program, 'uContourMode')
  uRadius = gl.getUniformLocation(program, 'uRadius')
  uEarLeft = gl.getUniformLocation(program, 'uEarLeft')
  uEarRight = gl.getUniformLocation(program, 'uEarRight')
  uEarHeight = gl.getUniformLocation(program, 'uEarHeight')
  uExpanded = gl.getUniformLocation(program, 'uExpanded')
  uIsDark = gl.getUniformLocation(program, 'uIsDark')
  uMouse = gl.getUniformLocation(program, 'uMouse')
  uMouseActive = gl.getUniformLocation(program, 'uMouseActive')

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
  uTopBleed = null
  uTime = null
  uColorFront = null
  uColorMid = null
  uColorBack = null
  uScrim = null
  uBrightness = null
  uContrast = null
  uScale = null
  uEdgeDecay = null
  uEdgeJagged = null
  uEdgeSharpness = null
  uEdgeInkRim = null
  uSplatterDensity = null
  uSplatterSize = null
  uDynamicBoost = null
  uOuterGuard = null
  uScrimOpacity = null
  uBackdropOpacity = null
  uContourMode = null
  uRadius = null
  uEarLeft = null
  uEarRight = null
  uEarHeight = null
  uExpanded = null
  uIsDark = null
  uMouse = null
  uMouseActive = null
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
  const dynamicNorm = clamp(
    (currentDisplacement - p.restDecay) / Math.max(p.decayScale, 12),
    0,
    1.6,
  )
  // 动态保护边距：随 SVG 位移幅度与飞墨密度微增，确保飞墨碎点与咬边始终落在透明安全框内绝不被硬切
  const isLargeHost = props.expanded || props.contourMode === 'card' || props.contourMode === 'window'
  const baseGuard = props.contourMode === 'window' ? 4.2 : isLargeHost ? 3.2 : 1.6
  const outerGuard = clamp(baseGuard + currentDisplacement * 0.08 + p.splatterDensity * (isLargeHost ? 2.6 : 0.8), baseGuard, isLargeHost ? 10.5 : 4.2)

  gl.useProgram(program)
  gl.bindVertexArray(vao)
  gl.uniform1f(uTime, elapsed)
  gl.uniform1f(uDynamicBoost, reducedMotion ? 0 : dynamicNorm)
  gl.uniform1f(uOuterGuard, outerGuard)
  gl.uniform2f(uMouse, localMouseX, localMouseY)
  gl.uniform1f(uMouseActive, reducedMotion ? 0 : mouseActiveLevel)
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

  const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), MAX_DPR)
  const topBleed = props.contourMode === 'notch' ? NOTCH_TOP_BLEED : 0
  let width = Math.max(1, Math.round(cssWidth * dpr * RENDER_SCALE))
  let height = Math.max(1, Math.round((cssHeight + topBleed) * dpr * RENDER_SCALE))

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
  gl.uniform1f(uTopBleed, topBleed)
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

  if (burstScale > 0.05) {
    burstScale *= Math.exp(-dt / 0.24)
    if (burstScale < 0.05) burstScale = 0
  }
  if (mouseActiveLevel > 0.01) {
    mouseActiveLevel *= Math.exp(-dt / 0.45)
    if (mouseActiveLevel < 0.01) mouseActiveLevel = 0
  }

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
    mouseActiveLevel = 0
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
  () => props.contourMode,
  () => {
    resize()
  },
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
  border-radius: 0;
  background: transparent;
}

.decay-neuro-backdrop--window {
  border-radius: inherit;
}

.decay-svg-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

/* 严格与宿主外框 1:1 对齐，真实透明 Alpha 老鼠啃毛边在片元着色器内向内安全收缩，绝不破 HRGN 也绝不被外层切平 */
.decay-neuro-backdrop__stage {
  position: absolute;
  inset: 0;
  pointer-events: none;
  will-change: transform, filter;
}

/* 贴顶刘海态向上延展 24px 实心过扫带，供 feDisplacementMap 向下采样而顶沿绝不出现透明豁口 */
.decay-neuro-backdrop--notch .decay-neuro-backdrop__stage {
  top: -24px;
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
