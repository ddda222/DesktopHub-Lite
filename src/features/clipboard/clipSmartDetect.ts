/**
 * 剪贴板内容智能识别纯逻辑模块（灵动岛剪贴板页与 Win+V 独立副窗共用）。
 *
 * 支持 5 类增强识别（含图片 OCR/贴图在调用层结合 kind='image' 触发）：
 * 1. 色值：`#RGB` / `#RRGGBB` / `#RRGGBBAA` / `rgb(...)` / `rgba(...)` / `hsl(...)` / `hsla(...)`
 * 2. 验证码：包含中英文验证码语义关键词并精准提取 4–8 位数字/字母码（排除年份、长手机号与金额）
 * 3. 网址链接：单行 `http://` / `https://`
 * 4. 本地文件路径：单行 Windows 本地路径（如 `C:\...`、`D:/...`，支持剥离首尾双引号）
 * 5. JSON / 代码片段（用于微标签提示）
 */

export type ClipSmartMatch =
  | { kind: 'color'; color: string; label: string; tag: string }
  | { kind: 'otp'; code: string; label: string; tag: string }
  | { kind: 'url'; url: string; label: string; tag: string }
  | { kind: 'path'; path: string; label: string; tag: string }
  | { kind: 'json'; label: string; tag: string }
  | { kind: 'code'; label: string; tag: string }

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const RGB_COLOR_RE =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i
const HSL_COLOR_RE =
  /^hsla?\(\s*(\d{1,3}(?:\.\d+)?)(?:deg)?\s*,\s*(\d{1,3}(?:\.\d+)?)%\s*,\s*(\d{1,3}(?:\.\d+)?)%(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i

const URL_RE = /^https?:\/\/[^\s<>"{}|\\^`[\]]+$/i
const WIN_PATH_RE = /^[a-zA-Z]:[\\/][^<>:"|?*\r\n]*$/

const OTP_CONTEXT_RE =
  /(?:验证码|校验码|动态码|安全码|登录码|确认码|取件码|提取码|口令|verification\s*code|security\s*code|one[-\s]?time\s*(?:code|password)|\botp\b|passcode|\bcode\b)/i
const OTP_CANDIDATE_RE =
  /(?<![\w.])([A-Z0-9]{4,8})(?![\w.])/gi
const OTP_KEYWORDS_EXACT = new Set(['CODE', 'PASSCODE', 'OTP', 'AUTH', 'TOKEN', 'LOGIN', 'VERIFY', 'YOUR'])

function isValidColorValue(trimmed: string): boolean {
  if (HEX_COLOR_RE.test(trimmed)) return true
  const rgb = RGB_COLOR_RE.exec(trimmed)
  if (rgb) {
    const r = Number(rgb[1])
    const g = Number(rgb[2])
    const b = Number(rgb[3])
    const a = rgb[4] !== undefined ? Number(rgb[4]) : 1
    return r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255 && a >= 0 && a <= 1
  }
  const hsl = HSL_COLOR_RE.exec(trimmed)
  if (hsl) {
    const h = Number(hsl[1])
    const s = Number(hsl[2])
    const l = Number(hsl[3])
    const a = hsl[4] !== undefined ? Number(hsl[4]) : 1
    return h >= 0 && h <= 360 && s >= 0 && s <= 100 && l >= 0 && l <= 100 && a >= 0 && a <= 1
  }
  return false
}

function extractOtpCode(text: string): string | null {
  if (!OTP_CONTEXT_RE.test(text)) return null
  // 排除超长整段文档误判
  if (text.length > 360) return null

  const matches: Array<{ code: string; score: number }> = []
  let m: RegExpExecArray | null
  OTP_CANDIDATE_RE.lastIndex = 0
  while ((m = OTP_CANDIDATE_RE.exec(text)) !== null) {
    const raw = m[1]!
    const upper = raw.toUpperCase()
    if (OTP_KEYWORDS_EXACT.has(upper)) continue
    // 纯字母且无数字的英文单词不是验证码
    if (!/\d/.test(raw)) continue
    // 排除紧接小数点/百分号/货币符号后的金额数字（如 ¥1234 / 1234.50 / 1234元）
    const prevChar = m.index > 0 ? text[m.index - 1]! : ''
    const nextChar = text[m.index + raw.length] ?? ''
    if (/[¥$€£]/.test(prevChar) || /[元角分%年月日时秒]/.test(nextChar)) continue
    // 纯 4 位数字若在常见年份范围且紧跟 `-` 或 `/` 或 `年`，跳过
    if (/^(?:19|20)\d{2}$/.test(raw) && /[-/年]/.test(nextChar)) continue
    // 排除被 `-` 连在一起的日期或电话片段
    if (prevChar === '-' && /^\d+$/.test(raw) && raw.length <= 4) continue

    const isAllDigits = /^\d+$/.test(raw)
    let score = 0
    if (isAllDigits) {
      if (raw.length === 6) score = 100
      else if (raw.length === 4) score = 85
      else if (raw.length === 5 || raw.length === 8) score = 78
      else score = 70
    } else if (/^[A-Za-z0-9]{4,8}$/.test(raw) && /\d/.test(raw) && /[A-Za-z]/.test(raw)) {
      // 混合字母数字验证码（仅在长度 4–8 且前后不是邮箱/URL 片段时采信）
      if (prevChar === '@' || prevChar === '/' || nextChar === '@') continue
      score = 65
    } else {
      continue
    }

    // 若关键词紧跟在候选码前 12 个字符内，大幅加权
    const windowBefore = text.slice(Math.max(0, m.index - 14), m.index)
    if (OTP_CONTEXT_RE.test(windowBefore)) score += 25

    matches.push({ code: raw, score })
  }

  if (!matches.length) return null
  matches.sort((a, b) => b.score - a.score)
  return matches[0]!.code
}

/** 对剪贴板文本执行智能识别（无副作用、零 DOM 依赖）。 */
export function detectClipSmartKind(text?: string | null): ClipSmartMatch | null {
  if (!text) return null
  const trimmed = text.trim()
  if (!trimmed) return null

  const singleLine = !trimmed.includes('\n') && !trimmed.includes('\r')

  if (singleLine && isValidColorValue(trimmed)) {
    return { kind: 'color', color: trimmed, label: '色值', tag: 'HEX' }
  }

  if (singleLine && URL_RE.test(trimmed)) {
    return { kind: 'url', url: trimmed, label: '链接', tag: 'URL' }
  }

  if (singleLine) {
    const unquoted =
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
        ? trimmed.slice(1, -1).trim()
        : trimmed
    if (unquoted.length >= 3 && unquoted.length <= 520 && WIN_PATH_RE.test(unquoted)) {
      return {
        kind: 'path',
        path: unquoted.replace(/\//g, '\\'),
        label: '路径',
        tag: 'PATH'
      }
    }
  }

  const otpCode = extractOtpCode(trimmed)
  if (otpCode) {
    return { kind: 'otp', code: otpCode, label: '验证码', tag: 'OTP' }
  }

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed)
      return { kind: 'json', label: 'JSON', tag: 'JSON' }
    } catch {
      // 非合法 JSON，继续识别代码特征
    }
  }

  if (
    /^(?:SELECT|INSERT|UPDATE|DELETE|export\s+|import\s+|function\s+|const\s+|class\s+)/i.test(
      trimmed
    )
  ) {
    return { kind: 'code', label: '代码', tag: 'CODE' }
  }

  return null
}

/** 校验 URL 字符串是否为安全外链（供点击「打开」按钮二次把关）。 */
export function isSafeHttpUrl(url: string): boolean {
  return URL_RE.test(url.trim())
}
