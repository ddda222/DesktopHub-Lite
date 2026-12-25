/**
 * 离屏 Canvas 程序化无缝纹理生成器与内存缓存。
 *
 * 约束：
 * - 严禁使用运行时 SVG 噪点滤镜；
 * - 全部 5 类纹理（grain / paper / brushed / wood / stone）基于 Mulberry32 确定性 PRNG
 *   按整数周期数学无缝平铺算法一次性合成 256×256 离屏画布，编码为 WebP/PNG 后按
 *   `kind:seed:angle:tint` 缓存复用，渲染循环内零重绘。
 */
import type { ThemeTextureKind } from './themeCustomV3'

export type ProceduralTextureKind = Exclude<ThemeTextureKind, 'none' | 'image'>

const DEFAULT_TEXTURE_SIZE = 256
const MAX_TEXTURE_CACHE_ENTRIES = 32
const TAU = Math.PI * 2

const textureUrlCache = new Map<string, string>()
let cachedDitherUrl: string | null = null

/** 确定性 PRNG（Mulberry32），确保同一 seed 在所有平台上输出完全一致的像素。 */
export function createMulberry32(seed: number): () => number {
  let state = (Math.floor(seed) >>> 0) || 0x6d2b79f5
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function normalizeTintHex(raw: string): string {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (/^#[0-9a-f]{6}$/.test(clean)) return clean
  if (/^#[0-9a-f]{3}$/.test(clean)) {
    return `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`
  }
  return '#ededf0'
}

function hexToRgb(hex: string): [number, number, number] {
  const safe = normalizeTintHex(hex)
  return [
    parseInt(safe.slice(1, 3), 16),
    parseInt(safe.slice(3, 5), 16),
    parseInt(safe.slice(5, 7), 16),
  ]
}

/** 整数格点哈希（天然满足周期 p 取模，确保无缝平铺）。 */
function tileHash(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period
  const y = ((iy % period) + period) % period
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed | 0, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** 周期性双线性平滑值噪声。 */
function tileValueNoise(u: number, v: number, period: number, seed: number): number {
  const fx = u * period
  const fy = v * period
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const tx = fx - x0
  const ty = fy - y0
  const sx = tx * tx * (3 - 2 * tx)
  const sy = ty * ty * (3 - 2 * ty)
  const n00 = tileHash(x0, y0, period, seed)
  const n10 = tileHash(x0 + 1, y0, period, seed)
  const n01 = tileHash(x0, y0 + 1, period, seed)
  const n11 = tileHash(x0 + 1, y0 + 1, period, seed)
  const nx0 = n00 + (n10 - n00) * sx
  const nx1 = n01 + (n11 - n01) * sx
  return nx0 + (nx1 - nx0) * sy
}

/** 计算角度对应的整数周期波数 (kx, ky)，保证任意角度在 [0, 1) 环面上 100% 无接缝。 */
function angleToTileFreq(angleDeg: number, scale: number): [number, number] {
  const rad = (((angleDeg % 360) + 360) % 360) * (Math.PI / 180)
  // 拉丝/木纹方向为 (cos, sin)，其法线为 (-sin, cos)
  const nx = -Math.sin(rad)
  const ny = Math.cos(rad)
  const kx = Math.round(nx * scale)
  const ky = Math.round(ny * scale)
  return kx === 0 && ky === 0 ? [0, Math.max(1, Math.round(scale))] : [kx, ky]
}

/** 在环面 [0, size) × [0, size) 上叠加一条抗锯齿纤维线段（用于宣纸/棉纸纹理）。 */
function drawToroidalFiber(
  field: Float32Array,
  size: number,
  x0: number,
  y0: number,
  angle: number,
  len: number,
  delta: number
): void {
  const steps = Math.max(4, Math.ceil(len))
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const fade = Math.sin(t * Math.PI)
    const px = ((Math.round(x0 + dx * len * t) % size) + size) % size
    const py = ((Math.round(y0 + dy * len * t) % size) + size) % size
    field[py * size + px] = Math.min(1, Math.max(0, field[py * size + px] + delta * fade))
  }
}

/**
 * 纯函数生成无缝程序化纹理 RGBA 像素数组（零 DOM 依赖，便于 Node 单元测试直接断言）。
 */
export function renderProceduralTexturePixels(
  kind: ProceduralTextureKind,
  seed: number,
  angle: number,
  tintHex: string,
  size = DEFAULT_TEXTURE_SIZE
): Uint8ClampedArray {
  const safeSize = Math.max(16, Math.min(512, Math.round(size)))
  const safeSeed = ((Math.floor(seed) % 10000) + 10000) % 10000
  const [r, g, b] = hexToRgb(tintHex)
  const rng = createMulberry32(safeSeed * 97 + kind.length * 31)
  const pixels = new Uint8ClampedArray(safeSize * safeSize * 4)

  if (kind === 'grain') {
    // 双采样细腻胶片颗粒，避免刺眼彩噪，保持高雅中性灰度 Alpha
    for (let i = 0; i < safeSize * safeSize; i++) {
      const n = (rng() + rng()) * 0.5
      const idx = i * 4
      pixels[idx] = r
      pixels[idx + 1] = g
      pixels[idx + 2] = b
      pixels[idx + 3] = Math.round(Math.min(1, Math.max(0, n)) * 210)
    }
    return pixels
  }

  if (kind === 'paper') {
    const field = new Float32Array(safeSize * safeSize)
    for (let y = 0; y < safeSize; y++) {
      const v = y / safeSize
      for (let x = 0; x < safeSize; x++) {
        const u = x / safeSize
        const base =
          tileValueNoise(u, v, 8, safeSeed + 3) * 0.45 +
          tileValueNoise(u, v, 24, safeSeed + 17) * 0.35 +
          tileValueNoise(u, v, 64, safeSeed + 41) * 0.2
        field[y * safeSize + x] = base * 0.65 + (rng() - 0.5) * 0.08
      }
    }
    const fiberCount = Math.round((safeSize * safeSize) / 145)
    for (let f = 0; f < fiberCount; f++) {
      const x0 = rng() * safeSize
      const y0 = rng() * safeSize
      const theta = rng() * TAU
      const len = 8 + rng() * 18
      const delta = rng() > 0.42 ? 0.14 + rng() * 0.18 : -(0.08 + rng() * 0.1)
      drawToroidalFiber(field, safeSize, x0, y0, theta, len, delta)
    }
    for (let i = 0; i < safeSize * safeSize; i++) {
      const idx = i * 4
      pixels[idx] = r
      pixels[idx + 1] = g
      pixels[idx + 2] = b
      pixels[idx + 3] = Math.round(Math.min(1, Math.max(0, field[i])) * 195)
    }
    return pixels
  }

  if (kind === 'brushed') {
    const [kx, ky] = angleToTileFreq(angle, 6)
    const [hx, hy] = angleToTileFreq(angle + 90, 1)
    const phase1 = rng() * TAU
    const phase2 = rng() * TAU
    const phase3 = rng() * TAU
    for (let y = 0; y < safeSize; y++) {
      const v = y / safeSize
      for (let x = 0; x < safeSize; x++) {
        const u = x / safeSize
        const coord = u * kx + v * ky
        const along = u * hx + v * hy
        const streak =
          0.5 +
          0.22 * Math.sin(TAU * (coord * 3) + phase1) +
          0.16 * Math.sin(TAU * (coord * 7 + along * 0.0) + phase2) +
          0.12 * Math.sin(TAU * (coord * 13) + phase3)
        const fineNoise = tileValueNoise(
          ((Math.floor(coord * 8) / 8) % 1 + 1) % 1,
          along,
          32,
          safeSeed + 71
        )
        const micro = (rng() - 0.5) * 0.06
        const vNorm = Math.min(1, Math.max(0, streak * 0.55 + fineNoise * 0.45 + micro))
        const idx = (y * safeSize + x) * 4
        pixels[idx] = r
        pixels[idx + 1] = g
        pixels[idx + 2] = b
        pixels[idx + 3] = Math.round(vNorm * 185)
      }
    }
    return pixels
  }

  if (kind === 'wood') {
    const [kx, ky] = angleToTileFreq(angle, 3)
    const pOffset = rng() * TAU
    for (let y = 0; y < safeSize; y++) {
      const v = y / safeSize
      for (let x = 0; x < safeSize; x++) {
        const u = x / safeSize
        const warp =
          tileValueNoise(u, v, 4, safeSeed + 11) * 0.55 +
          tileValueNoise(u, v, 8, safeSeed + 29) * 0.3 +
          tileValueNoise(u, v, 16, safeSeed + 53) * 0.15
        const ringCoord = u * kx + v * ky + warp * 1.45
        const rawWave = 0.5 + 0.5 * Math.sin(TAU * ringCoord * 2.0 + pOffset)
        const ring = Math.pow(rawWave, 0.72)
        const pore = tileValueNoise(u, v, 48, safeSeed + 89) * 0.16
        const val = Math.min(1, Math.max(0, ring * 0.84 + pore))
        const idx = (y * safeSize + x) * 4
        pixels[idx] = r
        pixels[idx + 1] = g
        pixels[idx + 2] = b
        pixels[idx + 3] = Math.round(val * 205)
      }
    }
    return pixels
  }

  // stone：多倍频天然周期石纹 + 环面微粒矿物点
  const field = new Float32Array(safeSize * safeSize)
  for (let y = 0; y < safeSize; y++) {
    const v = y / safeSize
    for (let x = 0; x < safeSize; x++) {
      const u = x / safeSize
      const fbm =
        tileValueNoise(u, v, 4, safeSeed + 5) * 0.34 +
        tileValueNoise(u, v, 8, safeSeed + 19) * 0.28 +
        tileValueNoise(u, v, 16, safeSeed + 37) * 0.2 +
        tileValueNoise(u, v, 32, safeSeed + 61) * 0.12 +
        tileValueNoise(u, v, 64, safeSeed + 83) * 0.06
      field[y * safeSize + x] = fbm
    }
  }
  const speckCount = Math.round((safeSize * safeSize) / 280)
  for (let s = 0; s < speckCount; s++) {
    const cx = Math.floor(rng() * safeSize)
    const cy = Math.floor(rng() * safeSize)
    const rad = rng() > 0.72 ? 2 : 1
    const delta = rng() > 0.5 ? 0.22 : -0.18
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy > rad * rad) continue
        const px = ((cx + dx) % safeSize + safeSize) % safeSize
        const py = ((cy + dy) % safeSize + safeSize) % safeSize
        const i = py * safeSize + px
        field[i] = Math.min(1, Math.max(0, field[i] + delta * 0.65))
      }
    }
  }
  for (let i = 0; i < safeSize * safeSize; i++) {
    const idx = i * 4
    pixels[idx] = r
    pixels[idx + 1] = g
    pixels[idx + 2] = b
    pixels[idx + 3] = Math.round(Math.min(1, Math.max(0, field[i])) * 200)
  }
  return pixels
}

function encodePixelsToDataUrl(pixels: Uint8ClampedArray, size: number, webpQuality: number): string | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx || typeof ctx.createImageData !== 'function') return null
  const imgData = ctx.createImageData(size, size)
  imgData.data.set(pixels)
  ctx.putImageData(imgData, 0, 0)
  const webp = canvas.toDataURL('image/webp', webpQuality)
  if (webp.startsWith('data:image/webp')) return webp
  return canvas.toDataURL('image/png')
}

function touchCache(key: string, value: string): void {
  if (textureUrlCache.has(key)) textureUrlCache.delete(key)
  textureUrlCache.set(key, value)
  while (textureUrlCache.size > MAX_TEXTURE_CACHE_ENTRIES) {
    const oldest = textureUrlCache.keys().next().value
    if (oldest === undefined) break
    textureUrlCache.delete(oldest)
  }
}

/**
 * 获取或一次性生成缓存后的程序化纹理 Data URL（key = kind:seed:angle:tint）。
 * 无 DOM/Canvas 环境（如 Node 测试）安全返回 null。
 */
export function getProceduralTextureUrl(
  kind: ProceduralTextureKind,
  seed: number,
  angle: number,
  tintHex: string
): string | null {
  const safeSeed = ((Math.floor(seed) % 10000) + 10000) % 10000
  const safeAngle = ((Math.round(angle) % 360) + 360) % 360
  const safeTint = normalizeTintHex(tintHex)
  const key = `${kind}:${safeSeed}:${safeAngle}:${safeTint}`
  const hit = textureUrlCache.get(key)
  if (hit) {
    touchCache(key, hit)
    return hit
  }
  const pixels = renderProceduralTexturePixels(kind, safeSeed, safeAngle, safeTint, DEFAULT_TEXTURE_SIZE)
  const url = encodePixelsToDataUrl(pixels, DEFAULT_TEXTURE_SIZE, 0.84)
  if (!url) return null
  touchCache(key, url)
  return url
}

/** 获取用于消除高级渐变色带的 64×64 极淡防色带颗粒图（一次性缓存，零 SVG 滤镜）。 */
export function getGradientDitherUrl(): string | null {
  if (cachedDitherUrl) return cachedDitherUrl
  const size = 64
  const rng = createMulberry32(0x5a17c9)
  const pixels = new Uint8ClampedArray(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const bright = rng() > 0.5 ? 255 : 0
    const alpha = Math.round((0.008 + rng() * 0.016) * 255)
    const idx = i * 4
    pixels[idx] = bright
    pixels[idx + 1] = bright
    pixels[idx + 2] = bright
    pixels[idx + 3] = alpha
  }
  const url = encodePixelsToDataUrl(pixels, size, 0.9)
  if (url) cachedDitherUrl = url
  return url
}

/** 清空内存纹理缓存（供测试隔离使用）。 */
export function clearTextureCache(): void {
  textureUrlCache.clear()
  cachedDitherUrl = null
}
