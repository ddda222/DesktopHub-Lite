/**
 * 504px 窄面板智能文本省略工具（零 DOM 依赖，安全切分 CJK / Emoji）：
 * - 文件名保留末尾版本号与扩展名（中间省略）；
 * - 路径保留盘符/根路径、上级目录与文件名；
 * - 相似长节点名优先折叠公共前缀或中段重复信息，保留首尾区分差异；
 * - 精确数值/金额/日期严禁调用截断省略。
 */

export interface MiddleEllipsisOptions {
  /** 末尾至少保留的字符数 */
  keepEnd?: number
  /** 省略号（统一全角 …） */
  ellipsis?: string
}

/** 将字符串按 Unicode 码点安全切分，避免截断 surrogate pair emoji。 */
function toChars(text: string): string[] {
  return Array.from(String(text ?? ''))
}

/** 通用中间省略（保全首尾区分度）。 */
export function middleEllipsis(
  text: string,
  maxChars: number,
  options: MiddleEllipsisOptions = {}
): string {
  const input = String(text ?? '')
  const chars = toChars(input)
  const limit = Math.max(4, Math.floor(maxChars))
  if (chars.length <= limit) return input

  const ellipsis = options.ellipsis ?? '…'
  const ellLen = toChars(ellipsis).length
  const usable = Math.max(2, limit - ellLen)
  const keepEnd = Math.min(
    usable - 1,
    Math.max(1, options.keepEnd ?? Math.floor(usable * 0.45))
  )
  const keepStart = Math.max(1, usable - keepEnd)
  return `${chars.slice(0, keepStart).join('')}${ellipsis}${chars.slice(chars.length - keepEnd).join('')}`
}

/** 匹配文件名末尾的版本号/日期/副本序号片段（如 _v2.1、-final、(2)、_20261227）。 */
const FILENAME_SUFFIX_RE =
  /(?:[-_. ]?(?:v\d+(?:\.\d+)*|final|draft|copy|rev\d+|rc\d+|beta\d*|alpha\d*|\d{6,8})|\s*\(\d+\))+$/i

/** 智能省略文件名：强制保留扩展名及末尾版本号/序号，中间折叠重复前缀。 */
export function smartTruncateFilename(filename: string, maxChars = 26): string {
  const raw = String(filename ?? '').trim()
  const chars = toChars(raw)
  const limit = Math.max(8, Math.floor(maxChars))
  if (chars.length <= limit) return raw

  const lastDot = raw.lastIndexOf('.')
  const hasExt = lastDot > 0 && lastDot < raw.length - 1 && raw.length - lastDot <= 10
  const ext = hasExt ? raw.slice(lastDot) : ''
  const stem = hasExt ? raw.slice(0, lastDot) : raw

  const extChars = toChars(ext)
  const stemChars = toChars(stem)
  const ellipsis = '…'

  const suffixMatch = stem.match(FILENAME_SUFFIX_RE)
  const rawSuffixLen = suffixMatch ? toChars(suffixMatch[0]).length : 0
  const minKeepEnd = Math.min(
    Math.max(extChars.length + 3, extChars.length + rawSuffixLen),
    Math.max(4, Math.floor(limit * 0.56))
  )
  const endCharsCount = Math.max(extChars.length + 2, minKeepEnd)
  const tailFromStemCount = Math.max(1, endCharsCount - extChars.length)

  const usable = Math.max(3, limit - 1 - extChars.length)
  const keepEndStem = Math.min(tailFromStemCount, Math.max(1, usable - 2))
  const keepStartStem = Math.max(1, usable - keepEndStem)

  if (keepStartStem + keepEndStem >= stemChars.length) return raw
  return `${stemChars.slice(0, keepStartStem).join('')}${ellipsis}${stemChars.slice(stemChars.length - keepEndStem).join('')}${ext}`
}

/** 显示宽度：中日韩等全角字符算 2，其余算 1。 */
export function displayUnits(text: string): number {
  let units = 0
  for (const ch of String(text ?? '')) units += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1
  return units
}

/** 按显示宽度截断文件名：汉字比字母宽，用固定字数截断会一头截多、一头截少。 */
export function smartTruncateFilenameToUnits(filename: string, maxUnits: number): string {
  const raw = String(filename ?? '').trim()
  if (displayUnits(raw) <= maxUnits) return raw
  for (let limit = toChars(raw).length - 1; limit > 8; limit -= 1) {
    const candidate = smartTruncateFilename(raw, limit)
    if (candidate !== raw && displayUnits(candidate) <= maxUnits) return candidate
  }
  return smartTruncateFilename(raw, 8)
}

/** 判断文本是否呈 Windows / POSIX 路径形态。 */
export function isFilePathLike(text: string): boolean {
  const s = String(text ?? '').trim()
  if (!s || s.includes('\n')) return false
  if (/^[a-zA-Z]:[\\/][^<>:"|?*]+/.test(s)) return true
  if (/^\\\\[^\\]+\\[^\\]+/.test(s)) return true
  if (/^~?[\\/][^\\/\s]+[\\/].+/.test(s)) return true
  return false
}

/** 智能省略文件路径：优先保留盘符/根与最后一级父目录 + 文件名。 */
export function smartTruncatePath(filePath: string, maxChars = 44): string {
  const raw = String(filePath ?? '').trim()
  const limit = Math.max(12, Math.floor(maxChars))
  if (toChars(raw).length <= limit) return raw

  const sep = raw.includes('\\') && !raw.includes('/') ? '\\' : raw.includes('/') ? '/' : '\\'
  const parts = raw.split(/[\\/]+/).filter(Boolean)
  if (parts.length <= 2) {
    return middleEllipsis(raw, limit, { keepEnd: Math.floor(limit * 0.55) })
  }

  const rootPart = /^[a-zA-Z]:$/.test(parts[0]!)
    ? `${parts[0]}${sep}`
    : raw.startsWith('\\\\')
      ? `\\\\${parts[0]}`
      : raw.startsWith('~')
        ? `${parts[0]}${sep}`
        : `${sep}`
  const fileName = parts[parts.length - 1]!
  const parentDir = parts.length >= 2 ? parts[parts.length - 2]! : ''
  const tail = parentDir && parentDir !== parts[0] ? `${parentDir}${sep}${fileName}` : fileName
  const candidate = `${rootPart}…${sep}${tail}`
  if (toChars(candidate).length <= limit) return candidate

  const justFile = `${rootPart}…${sep}${fileName}`
  if (toChars(justFile).length <= limit) return justFile

  const budgetForName = Math.max(8, limit - toChars(rootPart).length - 2)
  return `${rootPart}…${sep}${smartTruncateFilename(fileName, budgetForName)}`
}

/** 计算一组字符串的公共前缀字符长度。 */
function commonPrefixLength(a: string[], b: string[]): number {
  const len = Math.min(a.length, b.length)
  let i = 0
  while (i < len && a[i] === b[i]) i += 1
  return i
}

/**
 * 智能省略分流节点名：
 * - 若与同组节点共享长公共前缀（≥ 4 字符），优先折叠重复部分保留首尾区分信息；
 * - 否则按标准中间省略保留首尾特征。
 */
export function smartTruncateNodeName(
  name: string,
  peers?: readonly string[],
  maxChars = 26
): string {
  const raw = String(name ?? '').trim()
  const limit = Math.max(8, Math.floor(maxChars))
  const chars = toChars(raw)
  if (chars.length <= limit) return raw

  let maxSharedPrefix = 0
  if (peers && peers.length > 1) {
    for (const peer of peers) {
      if (!peer || peer === raw) continue
      const shared = commonPrefixLength(chars, toChars(peer))
      if (shared > maxSharedPrefix) maxSharedPrefix = shared
    }
  }

  if (maxSharedPrefix >= 4) {
    const keepStart = Math.min(4, Math.max(2, Math.floor(limit * 0.2)))
    const keepEnd = Math.max(4, limit - keepStart - 1)
    if (maxSharedPrefix < chars.length - 1) {
      return `${chars.slice(0, keepStart).join('')}…${chars.slice(Math.max(keepStart + 1, chars.length - keepEnd)).join('')}`
    }
  }

  return middleEllipsis(raw, limit, { keepEnd: Math.ceil(limit * 0.48) })
}
