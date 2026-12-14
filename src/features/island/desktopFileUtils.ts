/**
 * 桌面文件视图纯逻辑辅助：视图模式校验持久化与 HTML 文件识别（供 DesktopFilesTab 与单元测试复用）。
 */
export type DesktopFilesViewMode = 'list' | 'grid'

export const DESKTOP_FILES_VIEW_STORAGE_KEY = 'dhl.desktopFiles.viewMode'

/** 校验并归一化桌面文件视图模式，非法值安全回退为 list。 */
export function normalizeDesktopFilesViewMode(raw: unknown): DesktopFilesViewMode {
  return raw === 'grid' ? 'grid' : 'list'
}

/** 识别本地 HTML 文件（.html / .htm，大小写不敏感；文件夹永不视为 HTML）。 */
export function isHtmlDesktopFile(item: { name: string; ext?: string; isDir?: boolean }): boolean {
  if (!item || item.isDir) return false
  const ext = typeof item.ext === 'string' ? item.ext.trim().replace(/^\./, '').toLowerCase() : ''
  if (ext === 'html' || ext === 'htm') return true
  const name = typeof item.name === 'string' ? item.name.trim().toLowerCase() : ''
  return name.endsWith('.html') || name.endsWith('.htm')
}
