/**
 * 灵动岛液态玻璃纯数学与像素解码工具。
 *
 * 负责自适应暗罩透明度计算、壁纸/桌面均值兜底渐变生成，
 * 以及后台传入 RGBA Base64 帧数据的安全校验解码。
 */

/** 液态玻璃暗罩最小透明度（纯黑或极暗背景仍保留轻盈通透感） */
export const LIQUID_GLASS_SCRIM_MIN = 0.38

/** 液态玻璃暗罩最大透明度（纯白或高亮背景下保证浅色文字高对比可读） */
export const LIQUID_GLASS_SCRIM_MAX = 0.62

/** 非有限亮度输入时的默认兜底暗罩透明度 */
const DEFAULT_SCRIM_ALPHA = 0.48

/** 亮度阈值区间端点，与 Rust liquid_glass_core.rs 保持完全一致 */
const LUMA_LOW_THRESHOLD = 0.15
const LUMA_HIGH_THRESHOLD = 0.85

/** 标准 Base64 字符集查找表（-1 表示非法字符） */
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let i = 0; i < alphabet.length; i++) {
    table[alphabet.charCodeAt(i)] = i
  }
  return table
})()

/**
 * 将任意数值安全限制到指定闭区间内；非有限数返回回退值。
 */
function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  if (value <= min) return min
  if (value >= max) return max
  return value
}

/**
 * 根据背景感知亮度计算液态玻璃自适应暗罩透明度。
 *
 * - `luma <= 0.15` 返回 `0.38`
 * - `luma >= 0.85` 返回 `0.62`
 * - 区间内线性平滑插值，非有限数回退 `0.48`
 */
export function computeLiquidGlassScrimAlpha(luma: number): number {
  if (!Number.isFinite(luma)) return DEFAULT_SCRIM_ALPHA
  if (luma <= LUMA_LOW_THRESHOLD) return LIQUID_GLASS_SCRIM_MIN
  if (luma >= LUMA_HIGH_THRESHOLD) return LIQUID_GLASS_SCRIM_MAX
  const t = (luma - LUMA_LOW_THRESHOLD) / (LUMA_HIGH_THRESHOLD - LUMA_LOW_THRESHOLD)
  return LIQUID_GLASS_SCRIM_MIN + (LIQUID_GLASS_SCRIM_MAX - LIQUID_GLASS_SCRIM_MIN) * t
}

/**
 * 基于壁纸或桌面平均 RGB 与亮度生成高透折射玻璃兜底渐变。
 *
 * 通过亮度压暗系数与冷色玻璃基底混色，确保在纯黑或纯白壁纸下
 * 都不会发黑成死块或发白冲淡文字对比度。
 */
export function buildLiquidGlassFallbackGradient(
  averageRgb: readonly [number, number, number],
  luma: number
): { topColor: string; midColor: string; bottomColor: string; scrimAlpha: number } {
  const scrimAlpha = computeLiquidGlassScrimAlpha(luma)
  const safeLuma = clampFinite(luma, 0, 1, 0.42)

  // 将输入 RGB 钳位到 [0, 255]，遇到非有限值时回退到冷调深蓝灰
  const fallbackRgb: readonly [number, number, number] = [28, 38, 56]
  const rawR = clampFinite(averageRgb[0], 0, 255, fallbackRgb[0])
  const rawG = clampFinite(averageRgb[1], 0, 255, fallbackRgb[1])
  const rawB = clampFinite(averageRgb[2], 0, 255, fallbackRgb[2])

  // 随背景变亮增强暗调收敛，防止纯白场景溢出；同时混合冷调玻璃底色防止纯黑发死
  const brightAttenuation = 1 - safeLuma * 0.46
  const glassBase: readonly [number, number, number] = [24, 34, 52]
  const mixRatio = 0.56

  const baseR = rawR * brightAttenuation * mixRatio + glassBase[0] * (1 - mixRatio)
  const baseG = rawG * brightAttenuation * mixRatio + glassBase[1] * (1 - mixRatio)
  const baseB = rawB * brightAttenuation * mixRatio + glassBase[2] * (1 - mixRatio)

  // 顶层保留菲涅尔镜面折射亮意，中底层逐步沉淀景深，严格远离纯黑 (0) 与纯白 (255)
  const toChannel = (val: number, min: number, max: number): number =>
    Math.round(clampFinite(val, min, max, min))

  const topR = toChannel(baseR + 34, 36, 184)
  const topG = toChannel(baseG + 38, 44, 194)
  const topB = toChannel(baseB + 46, 58, 210)

  const midR = toChannel(baseR + 4, 20, 148)
  const midG = toChannel(baseG + 6, 26, 158)
  const midB = toChannel(baseB + 12, 38, 174)

  const botR = toChannel(baseR * 0.72, 14, 118)
  const botG = toChannel(baseG * 0.74, 18, 126)
  const botB = toChannel(baseB * 0.8 + 4, 28, 142)

  const roundAlpha = (a: number): number => Math.round(clampFinite(a, 0.3, 0.9, 0.6) * 1000) / 1000
  const topAlpha = roundAlpha(0.46 + scrimAlpha * 0.28)
  const midAlpha = roundAlpha(0.56 + scrimAlpha * 0.34)
  const bottomAlpha = roundAlpha(0.66 + scrimAlpha * 0.32)

  return {
    topColor: `rgba(${topR}, ${topG}, ${topB}, ${topAlpha})`,
    midColor: `rgba(${midR}, ${midG}, ${midB}, ${midAlpha})`,
    bottomColor: `rgba(${botR}, ${botG}, ${botB}, ${bottomAlpha})`,
    scrimAlpha
  }
}

/**
 * 安全解码 Base64 编码的 RGBA 像素缓冲为 `Uint8ClampedArray`。
 *
 * 当输入为空、非合法 Base64 字符串或解码后字节长度与 `expectedBytes` 不一致时返回 `null`。
 */
export function decodeRgbaBase64(base64: string, expectedBytes: number): Uint8ClampedArray | null {
  if (typeof base64 !== 'string' || !Number.isInteger(expectedBytes) || expectedBytes <= 0) {
    return null
  }

  const clean = base64.trim()
  if (clean.length === 0 || clean.length % 4 !== 0) {
    return null
  }

  let padding = 0
  if (clean.endsWith('==')) padding = 2
  else if (clean.endsWith('=')) padding = 1

  const byteLength = (clean.length / 4) * 3 - padding
  if (byteLength !== expectedBytes) {
    return null
  }

  const output = new Uint8ClampedArray(expectedBytes)
  const blockCount = clean.length / 4
  let outIdx = 0

  for (let block = 0; block < blockCount; block++) {
    const baseIdx = block * 4
    const c0 = clean.charCodeAt(baseIdx)
    const c1 = clean.charCodeAt(baseIdx + 1)
    const c2 = clean.charCodeAt(baseIdx + 2)
    const c3 = clean.charCodeAt(baseIdx + 3)

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0]! : -1
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1]! : -1
    if (v0 < 0 || v1 < 0) return null

    const isLastBlock = block === blockCount - 1
    const eq2 = c2 === 61 // '='
    const eq3 = c3 === 61 // '='

    if (!isLastBlock && (eq2 || eq3)) {
      return null
    }
    if (eq2 && !eq3) {
      return null
    }

    const v2 = eq2 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2]! : -1
    const v3 = eq3 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3]! : -1
    if (v2 < 0 || v3 < 0) return null

    const combined = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    output[outIdx++] = (combined >> 16) & 0xff
    if (!eq2) {
      output[outIdx++] = (combined >> 8) & 0xff
    }
    if (!eq3) {
      output[outIdx++] = combined & 0xff
    }
  }

  return output
}
