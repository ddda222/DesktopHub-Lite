/**
 * 只读自定义主题预设加载器（scripts/lib/themeLoader.mjs）。
 *
 * 只读读取仓库内 scripts/fixtures/theme-presets/ 下的 JSON 预设样例（不依赖真实用户数据目录），
 * 复用与 src/lib/theme-custom/importExport.ts 等价的剥离 `_` 说明键与智能门控激活逻辑，
 * 生成可直接写入 localStorage 的 `{ vars, v3 }` 载荷供无头浏览器真实渲染校验。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PRESET_DIR = fileURLToPath(new URL('../fixtures/theme-presets/', import.meta.url))

export const REPRESENTATIVE_CUSTOM_PRESETS = [
  { id: 'porcelain-light', label: '精工凹槽·浅瓷白', file: 'tactile-groove-porcelain-light.json' },
  { id: 'obsidian-dark', label: '精工凹槽·深曜灰', file: 'tactile-groove-obsidian-dark.json' },
  { id: 'neo-pop', label: '新波普工作室', file: 'stitch-03-neo-pop-studio.json' }
]

function stripUnderscoreKeys(val) {
  if (Array.isArray(val)) return val.map(stripUnderscoreKeys)
  if (!val || typeof val !== 'object') return val
  const out = {}
  for (const [k, v] of Object.entries(val)) {
    if (k.startsWith('_')) continue
    out[k] = stripUnderscoreKeys(v)
  }
  return out
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v))
}

function hasAnyContent(obj) {
  if (!isPlainObject(obj)) return false
  return Object.values(obj).some((v) => {
    if (v === undefined || v === null || v === '' || v === 'auto' || v === false) return false
    if (typeof v === 'object') return hasAnyContent(v)
    return true
  })
}

/**
 * 读取并规范化单份预设 JSON（严格只读）。
 */
export function loadCustomThemePreset(entry) {
  const fullPath = path.join(PRESET_DIR, entry.file)
  if (!fs.existsSync(fullPath)) {
    throw new Error(`未找到自定义主题预设文件（只读）：${fullPath}`)
  }
  const rawText = fs.readFileSync(fullPath, 'utf8')
  const parsed = JSON.parse(rawText)
  const obj = stripUnderscoreKeys(parsed)
  const vars = {
    ...(isPlainObject(obj.params) ? obj.params : {}),
    enabled: true
  }
  const v3 = isPlainObject(obj.v3) ? JSON.parse(JSON.stringify(obj.v3)) : {}

  if (obj.baseTemplate === 'acrylic' || obj.baseTemplate === 'graphite') {
    v3.baseTemplate = obj.baseTemplate
  }
  if (obj.tone === 'light' || obj.tone === 'dark') {
    v3.tone = obj.tone
  }
  // 关键智能门控：与 importExport.ts 对齐，非空 customCss / 透明度 / listRow / badges 等自动开启
  if (isPlainObject(v3.customCss) && typeof v3.customCss.css === 'string' && v3.customCss.css.trim()) {
    if (v3.customCss.enabled !== false) {
      v3.customCss.enabled = true
    }
  }
  if (typeof vars.bgOpacity === 'number' && vars.bgOpacity < 96) {
    v3.glass = { ...(isPlainObject(v3.glass) ? v3.glass : {}), allowSeeThrough: true }
  }
  if (isPlainObject(v3.listRow) && hasAnyContent(v3.listRow)) {
    v3.listRow.enabled = v3.listRow.enabled !== false
  }
  if (isPlainObject(v3.badges) && hasAnyContent(v3.badges)) {
    v3.badges.enabled = v3.badges.enabled !== false
  }
  if (isPlainObject(v3.layout) && hasAnyContent(v3.layout)) {
    v3.layout.enabled = v3.layout.enabled !== false
  }
  if (isPlainObject(v3.motion) && hasAnyContent(v3.motion)) {
    v3.motion.enabled = v3.motion.enabled !== false
  }
  if (isPlainObject(v3.variants) && (isPlainObject(v3.variants.light) || isPlainObject(v3.variants.dark))) {
    if (!v3.variantMode || v3.variantMode === 'single') v3.variantMode = 'auto'
  }

  return {
    id: entry.id,
    label: entry.label,
    presetName: obj.presetName || entry.label,
    tone: v3.tone || 'dark',
    file: fullPath,
    vars,
    v3
  }
}

export function loadAllRepresentativeThemes() {
  return [
    { id: 'dark', label: '内置深色 (dark)', kind: 'builtin', themeMode: 'dark' },
    { id: 'lumina', label: '内置浅色 (lumina)', kind: 'builtin', themeMode: 'lumina' },
    ...REPRESENTATIVE_CUSTOM_PRESETS.map((entry) => ({
      ...loadCustomThemePreset(entry),
      kind: 'custom',
      themeMode: 'custom'
    }))
  ]
}
