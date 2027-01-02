/**
 * 剪贴板改版（安静列表 + 分栏预览）共享纯逻辑：把一条剪贴板记录 / 短语解析成「按内容类型区分长相」的展示模型。
 * 灵动岛剪贴板页与 Win+V 副窗共用，不依赖 DOM 与 store，可在 node 单测里直接导入。
 */
import { detectClipSmartKind } from '../clipSmartDetect'

/** 两个宿主（灵动岛 ClipItem / Win+V ClipboardRecord）统一后的最小输入形状。 */
export interface ClipLike {
  id: string
  kind: 'text' | 'image'
  text?: string | null
  imageUrl?: string | null
  imageMissing?: boolean
  width?: number | null
  height?: number | null
  copiedAt: number
  favorite?: boolean
  group?: string
  note?: string
}

export interface ClipColorInfo {
  /** 原始可直接用作 CSS 颜色的写法（色块背景用这个） */
  css: string
  /** 小写 #rrggbb（含透明度时为 #rrggbbaa） */
  hex: string
  rgb: [number, number, number]
  /** 0–1 */
  alpha: number
  /** [色相 0–360, 饱和度 0–100, 亮度 0–100]，均已取整 */
  hsl: [number, number, number]
  /** 文本形式："68 188 96" */
  rgbText: string
  /** 文本形式："rgb(68, 188, 96)" / "rgba(68, 188, 96, 0.5)" */
  rgbCss: string
  /** 文本形式："hsl(134, 47%, 50%)" / "hsla(...)" */
  hslCss: string
}

export type ClipView =
  | { kind: 'color'; raw: string; color: ClipColorInfo }
  | {
      kind: 'otp'
      raw: string
      code: string
      /** 来源，如短信【招商银行】里的「招商银行」；识别不出为 null */
      sender: string | null
      /** 失效时间戳（ms），由「N 分钟内有效」+ copiedAt 推算；识别不出为 null */
      expiresAt: number | null
    }
  | {
      kind: 'link'
      raw: string
      url: string
      /** 去掉 www. 的主机名 */
      domain: string
      /** 路径 + 查询 + 锚点（不含主机），根路径为 '' */
      path: string
      /** 路径分段（预览面板用） */
      segments: string[]
      /** 站点首字母徽标（大写单字符） */
      monogram: string
      /** 1–10，用于挑选 --chart-N 一类的分类色变量 等主题分类色，同一域名稳定 */
      hueIndex: number
    }
  | {
      kind: 'path'
      raw: string
      fullPath: string
      /** 文件或末级目录名 */
      name: string
      /** 父目录（不含末尾分隔符）；根目录时为盘符如 'D:' */
      dir: string
      /** 分级片段（含盘符），预览面板逐级展示 */
      segments: string[]
      /** 末段看起来是文件（有扩展名） */
      isFile: boolean
      /** 小写扩展名，不含点；无则 '' */
      ext: string
    }
  | {
      kind: 'image'
      width: number
      height: number
      imageUrl: string | null
      missing: boolean
    }
  | { kind: 'error'; raw: string; /** 第一行（警示行标题） */ headline: string }
  | { kind: 'json'; raw: string }
  | { kind: 'code'; raw: string }
  | { kind: 'text'; raw: string }

export type ClipViewKind = ClipView['kind']

/* ------------------------------------------------------------------ */
/* 颜色                                                                */
/* ------------------------------------------------------------------ */

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function hex2(n: number): string {
  return clampByte(n).toString(16).padStart(2, '0')
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
  }
  return [Math.round(h) % 360, Math.round(s * 100), Math.round(l * 100)]
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const sn = s / 100
  const ln = l / 100
  const k = (n: number) => (n + h / 30) % 12
  const a = sn * Math.min(ln, 1 - ln)
  const f = (n: number) => ln - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [clampByte(f(0) * 255), clampByte(f(8) * 255), clampByte(f(4) * 255)]
}

function roundAlpha(a: number): number {
  return Math.round(a * 100) / 100
}

/** 解析 #rgb / #rrggbb / #rrggbbaa / rgb() / rgba() / hsl() / hsla()；不合法返回 null。 */
export function parseColorValue(input: string): ClipColorInfo | null {
  const raw = input.trim()
  let rgb: [number, number, number] | null = null
  let alpha = 1

  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw)
  if (hex) {
    let h = hex[1]!.toLowerCase()
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    rgb = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
    if (h.length === 8) alpha = roundAlpha(parseInt(h.slice(6, 8), 16) / 255)
  }

  if (!rgb) {
    const m =
      /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i.exec(raw)
    if (m) {
      const vals = [Number(m[1]), Number(m[2]), Number(m[3])]
      if (vals.some((v) => v > 255)) return null
      rgb = [vals[0]!, vals[1]!, vals[2]!]
      if (m[4] !== undefined) alpha = roundAlpha(Number(m[4]))
    }
  }

  if (!rgb) {
    const m =
      /^hsla?\(\s*(\d{1,3}(?:\.\d+)?)(?:deg)?\s*,\s*(\d{1,3}(?:\.\d+)?)%\s*,\s*(\d{1,3}(?:\.\d+)?)%(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i.exec(
        raw
      )
    if (m) {
      const h = Number(m[1])
      const s = Number(m[2])
      const l = Number(m[3])
      if (h > 360 || s > 100 || l > 100) return null
      rgb = hslToRgb(h, s, l)
      if (m[4] !== undefined) alpha = roundAlpha(Number(m[4]))
    }
  }

  if (!rgb) return null
  const [r, g, b] = rgb
  const hsl = rgbToHsl(r, g, b)
  const hasAlpha = alpha < 1
  return {
    css: raw,
    hex: `#${hex2(r)}${hex2(g)}${hex2(b)}${hasAlpha ? hex2(alpha * 255) : ''}`,
    rgb,
    alpha,
    hsl,
    rgbText: `${r} ${g} ${b}`,
    rgbCss: hasAlpha ? `rgba(${r}, ${g}, ${b}, ${alpha})` : `rgb(${r}, ${g}, ${b})`,
    hslCss: hasAlpha
      ? `hsla(${hsl[0]}, ${hsl[1]}%, ${hsl[2]}%, ${alpha})`
      : `hsl(${hsl[0]}, ${hsl[1]}%, ${hsl[2]}%)`
  }
}

/**
 * 预览面板色阶：保持色相与饱和度，按亮度给出 steps 档（从浅到深），返回 #rrggbb。
 * 默认 7 档，亮度 92% → 22%。
 */
export function colorScale(color: ClipColorInfo, steps = 7): string[] {
  const [h, s] = color.hsl
  const out: string[] = []
  const hi = 92
  const lo = 22
  for (let i = 0; i < steps; i++) {
    const l = steps === 1 ? color.hsl[2] : hi - ((hi - lo) * i) / (steps - 1)
    const [r, g, b] = hslToRgb(h, s, l)
    out.push(`#${hex2(r)}${hex2(g)}${hex2(b)}`)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 验证码                                                              */
/* ------------------------------------------------------------------ */

const OTP_SENDER_RE = /^\s*[【\[]([^】\]\n]{1,24})[】\]]/
const OTP_SENDER_TAIL_RE = /[【\[]([^】\]\n]{1,24})[】\]]\s*$/
const OTP_TTL_RES: RegExp[] = [
  /(\d{1,3})\s*分钟(?:内|之内)?(?:有效|失效)/,
  /有效期(?:为)?\s*(\d{1,3})\s*分钟/,
  /(?:valid|expires?)\s*(?:for|in)\s*(\d{1,3})\s*(?:minutes?|mins?)/i,
  /(\d{1,3})\s*(?:minutes?|mins?)\s*(?:valid|expir)/i
]

export function extractOtpSender(text: string): string | null {
  const m = OTP_SENDER_RE.exec(text) ?? OTP_SENDER_TAIL_RE.exec(text)
  const name = m?.[1]?.trim()
  return name ? name : null
}

export function extractOtpTtlMinutes(text: string): number | null {
  for (const re of OTP_TTL_RES) {
    const m = re.exec(text)
    if (m) {
      const n = Number(m[1])
      if (n > 0 && n <= 720) return n
    }
  }
  return null
}

/**
 * 剩余有效时间文案：「约 3 分钟后失效」「不到 1 分钟后失效」「已失效」；未知返回 null。
 */
export function formatOtpRemaining(expiresAt: number | null, now = Date.now()): string | null {
  if (expiresAt === null) return null
  const left = expiresAt - now
  if (left <= 0) return '已失效'
  const min = Math.floor(left / 60000)
  if (min < 1) return '不到 1 分钟后失效'
  return `约 ${min} 分钟后失效`
}

/** 验证码分组显示：6 位 → "604 921"，8 位 → "1234 5678"，其他原样。 */
export function formatOtpCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`
  return code
}

/* ------------------------------------------------------------------ */
/* 链接 / 路径                                                         */
/* ------------------------------------------------------------------ */

function hashString(text: string): number {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return Math.abs(h)
}

/** 同一字符串稳定映射到 1–10（挑选 --chart-N 主题分类色）。 */
export function stableHueIndex(text: string): number {
  return (hashString(text) % 10) + 1
}

/** 站点主名：developer.mozilla.org → mozilla；example.com.cn → example（徽标首字母用）。 */
export function registrableLabel(domain: string): string {
  const parts = domain.split('.').filter(Boolean)
  if (parts.length <= 2) return parts[0] ?? domain
  const secondLevel = new Set(['com', 'net', 'org', 'gov', 'edu', 'co', 'ac'])
  const idx = secondLevel.has(parts[parts.length - 2]!) && parts.length >= 3 ? parts.length - 3 : parts.length - 2
  return parts[idx] ?? domain
}

export function parseLink(url: string): Extract<ClipView, { kind: 'link' }> | null {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const domain = parsed.hostname.replace(/^www\./i, '')
  let path = `${parsed.pathname}${parsed.search}${parsed.hash}`
  if (path === '/') path = ''
  let decoded = path
  try {
    decoded = decodeURI(path)
  } catch {
    decoded = path
  }
  const segments = parsed.pathname.split('/').filter(Boolean).map((seg) => {
    try {
      return decodeURIComponent(seg)
    } catch {
      return seg
    }
  })
  const firstLetter = registrableLabel(domain).replace(/^[^a-z0-9\u4e00-\u9fff]+/i, '').charAt(0) || '?'
  return {
    kind: 'link',
    raw: url,
    url: url.trim(),
    domain,
    path: decoded,
    segments,
    monogram: firstLetter.toUpperCase(),
    hueIndex: stableHueIndex(domain)
  }
}

export function parseWindowsPath(fullPath: string): Extract<ClipView, { kind: 'path' }> {
  const normalized = fullPath.replace(/\//g, '\\').replace(/\\+$/g, '')
  const segments = normalized.split('\\').filter(Boolean)
  const name = segments.length > 1 ? segments[segments.length - 1]! : normalized
  const dir = segments.length > 1 ? segments.slice(0, -1).join('\\') : normalized
  const dot = name.lastIndexOf('.')
  const ext = segments.length > 1 && dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
  return {
    kind: 'path',
    raw: fullPath,
    fullPath: normalized,
    name,
    dir,
    segments,
    isFile: Boolean(ext),
    ext
  }
}

/* ------------------------------------------------------------------ */
/* 报错文本                                                            */
/* ------------------------------------------------------------------ */

const ERROR_RES: RegExp[] = [
  /^(?:Uncaught\s+)?(?:[A-Z][A-Za-z0-9_.$]*)?(?:Error|Exception)(?:\s*\[[^\]]*\])?\s*[:：]/,
  /^Traceback \(most recent call last\)/,
  /^(?:panic|fatal|FATAL|ERROR|Error)\b[:：\s]/,
  /^error(?:\[E\d+\])?:/,
  /^\s*at\s+\S+.*\(.*:\d+:\d+\)\s*$/m,
  /^Exception in thread\s/
]

export function isErrorText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 20000) return false
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? ''
  if (ERROR_RES.slice(0, 4).some((re) => re.test(firstLine))) return true
  if (ERROR_RES[5]!.test(firstLine)) return true
  // 多行堆栈：至少两行 "at xxx (file:line:col)"
  const stackLines = trimmed.split(/\r?\n/).filter((line) => /^\s*at\s+\S+.*[:(]\d+:\d+\)?\s*$/.test(line))
  return stackLines.length >= 2
}

/* ------------------------------------------------------------------ */
/* 总入口                                                              */
/* ------------------------------------------------------------------ */

interface CachedClipView {
  kind: ClipLike['kind']
  text: ClipLike['text']
  imageUrl: ClipLike['imageUrl']
  imageMissing: ClipLike['imageMissing']
  copiedAt: number
  view: ClipView
}

const viewCache = new WeakMap<object, CachedClipView>()

/** 把剪贴板记录解析为展示模型（按对象与核心字段缓存，零字符串拼接，文本或图片地址变化时自动失效）。 */
export function buildClipView(clip: ClipLike): ClipView {
  const cached = viewCache.get(clip)
  if (
    cached &&
    cached.kind === clip.kind &&
    cached.text === clip.text &&
    cached.imageUrl === clip.imageUrl &&
    cached.imageMissing === clip.imageMissing &&
    cached.copiedAt === clip.copiedAt
  ) {
    return cached.view
  }
  const view = computeClipView(clip)
  viewCache.set(clip, {
    kind: clip.kind,
    text: clip.text,
    imageUrl: clip.imageUrl,
    imageMissing: clip.imageMissing,
    copiedAt: clip.copiedAt,
    view
  })
  return view
}

interface CachedSearchText {
  text: string | null | undefined
  note: string | undefined
  group: string | undefined
  haystack: string
}

const searchTextCache = new WeakMap<object, CachedSearchText>()

/** 获取剪贴板记录的预小写搜索串（按对象与字段缓存，避免搜索连续键入时反复分配小写副本）。 */
export function getClipSearchText(clip: Pick<ClipLike, 'text' | 'note' | 'group'>): string {
  const cached = searchTextCache.get(clip)
  if (cached && cached.text === clip.text && cached.note === clip.note && cached.group === clip.group) {
    return cached.haystack
  }
  const haystack = `${clip.text ?? ''}\n${clip.note ?? ''}\n${clip.group ?? ''}`.toLowerCase()
  searchTextCache.set(clip, {
    text: clip.text,
    note: clip.note,
    group: clip.group,
    haystack
  })
  return haystack
}

function computeClipView(clip: ClipLike): ClipView {
  if (clip.kind === 'image') {
    return {
      kind: 'image',
      width: Math.max(0, Number(clip.width ?? 0)),
      height: Math.max(0, Number(clip.height ?? 0)),
      imageUrl: clip.imageUrl || null,
      missing: clip.imageMissing === true
    }
  }
  const raw = clip.text ?? ''
  const smart = detectClipSmartKind(raw)
  if (smart?.kind === 'color') {
    const color = parseColorValue(smart.color)
    if (color) return { kind: 'color', raw, color }
  }
  if (smart?.kind === 'url') {
    const link = parseLink(smart.url)
    if (link) return { ...link, raw }
  }
  if (smart?.kind === 'path') {
    return { ...parseWindowsPath(smart.path), raw }
  }
  if (smart?.kind === 'otp') {
    const ttl = extractOtpTtlMinutes(raw)
    return {
      kind: 'otp',
      raw,
      code: smart.code,
      sender: extractOtpSender(raw),
      expiresAt: ttl !== null ? clip.copiedAt + ttl * 60000 : null
    }
  }
  if (isErrorText(raw)) {
    const headline = raw.trim().split(/\r?\n/, 1)[0] ?? ''
    return { kind: 'error', raw, headline }
  }
  if (smart?.kind === 'json') return { kind: 'json', raw }
  if (smart?.kind === 'code') return { kind: 'code', raw }
  return { kind: 'text', raw }
}

/** 普通文本行显示用：压平空白。 */
export function flattenText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** 屏幕阅读器与 title 用的一句话摘要。 */
export function describeClipView(view: ClipView): string {
  switch (view.kind) {
    case 'color':
      return `色值 ${view.color.hex}`
    case 'otp':
      return `验证码 ${view.code}${view.sender ? `，来自${view.sender}` : ''}`
    case 'link':
      return `链接 ${view.domain}${view.path}`
    case 'path':
      return `${view.isFile ? '文件' : '路径'} ${view.fullPath}`
    case 'image':
      return view.width && view.height ? `图片 ${view.width} × ${view.height}` : '图片'
    case 'error':
      return `报错 ${flattenText(view.headline)}`
    default:
      return flattenText(view.raw) || '空文本'
  }
}

/**
 * 分页估算行高（逻辑 px，100% 缩放，= Math.ceil(QuietRow 实测高度)，不含 2px 行距；
 * 行距由列表容器 gap 提供，宿主分页传 gapPx: 2）。换算见 clip-rows.css 顶部：
 * 色值 54、验证码 62、链接 / 路径 / 报错 / JSON / 代码 55、截图 79、两行文本 58。
 */
/** 素净档（.quiet-calm：灵动岛剪贴板页、Win+V 弹窗）的历史行高，长列表虚拟窗口估算用 */
export const CALM_CLIP_ROW_HEIGHTS: Record<ClipViewKind, number> = {
  color: 48,
  otp: 50,
  link: 48,
  path: 48,
  image: 57,
  error: 48,
  json: 48,
  code: 48,
  text: 48
}

export const CLIP_ROW_HEIGHTS: Record<ClipViewKind, number> = {
  color: 54,
  otp: 62,
  link: 55,
  path: 55,
  image: 79,
  error: 55,
  json: 55,
  code: 55,
  text: 58
}

/* ------------------------------------------------------------------ */
/* 短语 / 账号                                                         */
/* ------------------------------------------------------------------ */

export interface SnippetLike {
  id: string
  kind?: 'text' | 'credential'
  title: string
  content: string
  account?: string
  hasPassword?: boolean
  group: string
  pinned: boolean
}

export function isCredentialLike(snippet: SnippetLike): boolean {
  return snippet.kind === 'credential' || snippet.group === '账密'
}

const HOST_IN_TEXT_RE =
  /\bhttps?:\/\/[^\s<>"'，。；、（）()]+|(?<![@\w.-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"'，。；、（）()]*)?/i

/** 从账号备注里找出网址（账号行次行与预览「网址」字段用），找不到返回 null。 */
export function extractAccountUrl(snippet: SnippetLike): string | null {
  const m = HOST_IN_TEXT_RE.exec(snippet.content ?? '')
  if (!m) return null
  const hit = m[0].replace(/[).,;）。，]+$/, '')
  // 邮箱里的域名已由正则前瞻排除；账号本身恰好是这串时也不当网址
  if (snippet.account?.trim() === hit) return null
  return hit
}

/** 网址的展示形式：去掉协议与末尾斜杠。 */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
}

/** 可点击打开的完整网址：无协议时补 https://。 */
export function toOpenableUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`
}

/** 账号徽标首字（标题首个可见字符，大写）。 */
export function snippetMonogram(title: string): string {
  const ch = [...title.trim()][0] ?? '?'
  return ch.toUpperCase()
}

export const SNIPPET_ROW_HEIGHTS = { phrase: 55, account: 55, section: 32 } as const
