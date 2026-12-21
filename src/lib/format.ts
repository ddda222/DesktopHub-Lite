import type { ClipItem } from '@/lib/desktop/types'

export function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour

  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`

  const date = new Date(timestamp)
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

/**
 * 单行摘要的宽度预算：以半角字符为 1 单位、全角/宽字符与 emoji 为 2 单位。
 * 列表行摘要可视宽度约 384px（12px 字号下约 58 个半角单位），预算留出余量，只截掉远超一屏的正文，
 * 避免超长剪贴板文本整段参与文字排版导致首次切页掉帧。
 */
const CLIP_SUMMARY_MAX_UNITS = 88

const WIDE_CHAR_RE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|[\u{1F300}-\u{1FAFF}]/u

/** 主列表里的一行摘要：文本压成单行并按可视宽度预算截断，图片给尺寸描述 */
export function clipSummary(clip: ClipItem): string {
  if (clip.kind === 'image') {
    if (clip.imageMissing) return '图片文件已缺失'
    return `图片 ${clip.width ?? 0} × ${clip.height ?? 0}`
  }
  let out = ''
  let units = 0
  let pendingSpace = false
  let truncated = false
  for (const ch of clip.text ?? '') {
    if (/\s/.test(ch)) {
      if (out) pendingSpace = true
      continue
    }
    const width = WIDE_CHAR_RE.test(ch) ? 2 : 1
    const need = width + (pendingSpace ? 1 : 0)
    if (units + need > CLIP_SUMMARY_MAX_UNITS) {
      truncated = true
      break
    }
    if (pendingSpace) {
      out += ' '
      units += 1
      pendingSpace = false
    }
    out += ch
    units += width
  }
  if (!out) return '（空白文本）'
  return truncated ? `${out}…` : out
}

export function clipTypeLabel(clip: ClipItem): string {
  if (clip.kind === 'image') return '图片'
  const text = (clip.text ?? '').trim()
  if (/^https?:\/\//i.test(text)) return '网址'
  return '文本'
}

export function charCount(text: string): number {
  return [...text].length
}
