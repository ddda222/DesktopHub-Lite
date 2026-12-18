/**
 * 翻译与通用 AI 快问共享纯逻辑：
 * - 自动识别任意输入语言：非中文（英/日/韩/法/德/西/俄等）默认译为中文，中文默认译为英文；
 * - 零 DOM 依赖，供 TranslationPanel 实时提示与前端单元测试共用，与 Rust 端判定规则严格一致。
 */
import type { TranslateDirection } from '@/lib/desktop/types'

export type TranslationMode = 'translate' | 'ask'

export interface QuickAskTurn {
  role: 'user' | 'assistant'
  content: string
}

/** 校验并归一化工作模式（默认翻译模式）。 */
export function normalizeTranslationMode(value: unknown): TranslationMode {
  return value === 'ask' ? 'ask' : 'translate'
}

/**
 * 判断输入文本在「自动」模式下应译为中文还是英文：
 * - 含日语假名（平假名/片假名）或韩语谚文 → 明确为外语 → 译为中文 ('zh')；
 * - 不含汉字（英语/法语/德语/西语/俄语/阿拉伯语等任意外语）→ 译为中文 ('zh')；
 * - 含汉字且无日韩文字：若汉字占比足够（含中英混排技术语句）→ 判为中文 → 译为英文 ('en')；
 *   若仅极少量汉字夹在大段外文中 → 译为中文 ('zh')。
 */
export function detectAutoTranslateTarget(text: string): 'zh' | 'en' {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return 'zh'

  let han = 0
  let kana = 0
  let hangul = 0
  let otherAlpha = 0

  for (const ch of trimmed) {
    const cp = ch.codePointAt(0) ?? 0
    if (
      (cp >= 0x3040 && cp <= 0x309f) || // 平假名
      (cp >= 0x30a0 && cp <= 0x30ff) || // 片假名
      (cp >= 0x31f0 && cp <= 0x31ff) || // 片假名音标扩展
      (cp >= 0xff66 && cp <= 0xff9f)    // 半角片假名
    ) {
      kana += 1
    } else if (
      (cp >= 0xac00 && cp <= 0xd7af) || // 韩文音节
      (cp >= 0x1100 && cp <= 0x11ff) || // 韩文字母
      (cp >= 0x3130 && cp <= 0x318f)    // 韩文兼容字母
    ) {
      hangul += 1
    } else if (
      (cp >= 0x4e00 && cp <= 0x9fff) || // CJK 基本汉字
      (cp >= 0x3400 && cp <= 0x4dbf) || // CJK 扩展 A
      (cp >= 0xf900 && cp <= 0xfaff)    // CJK 兼容汉字
    ) {
      han += 1
    } else if (/\p{L}/u.test(ch)) {
      otherAlpha += 1
    }
  }

  if (kana > 0 || hangul > 0) return 'zh'
  if (han === 0) return 'zh'
  return han * 3 >= otherAlpha ? 'en' : 'zh'
}

/** 结合用户目标覆盖与输入内容，返回当前即将使用的实际翻译目标语言。 */
export function resolveTranslateTarget(direction: TranslateDirection, text: string): 'zh' | 'en' {
  if (direction === 'en-zh') return 'zh'
  if (direction === 'zh-en') return 'en'
  return detectAutoTranslateTarget(text)
}

/** 返回给前端轻量展示的目标方向文案。 */
export function describeTranslateTarget(direction: TranslateDirection, text: string): string {
  if (direction === 'en-zh') return '固定译为中文'
  if (direction === 'zh-en') return '固定译为英文'
  if (!text.trim()) return '外语→中文 · 中文→英文'
  return detectAutoTranslateTarget(text) === 'zh' ? '识别为外语 → 译为中文' : '识别为中文 → 译为英文'
}
