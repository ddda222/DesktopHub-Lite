import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DESKTOP_FILES_VIEW_STORAGE_KEY,
  isHtmlDesktopFile,
  normalizeDesktopFilesViewMode
} from '../src/features/island/desktopFileUtils.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 1. 桌面文件列表/网格视图模式归一化校验
assert.equal(normalizeDesktopFilesViewMode('grid'), 'grid')
assert.equal(normalizeDesktopFilesViewMode('list'), 'list')
assert.equal(normalizeDesktopFilesViewMode('invalid'), 'list')
assert.equal(normalizeDesktopFilesViewMode(null), 'list')
assert.equal(DESKTOP_FILES_VIEW_STORAGE_KEY, 'dhl.desktopFiles.viewMode')

// 2. HTML/HTM 文件大小写不敏感识别与目录隔离校验
assert.equal(isHtmlDesktopFile({ name: 'index.html', ext: 'html', isDir: false }), true)
assert.equal(isHtmlDesktopFile({ name: 'DEMO.HTM', ext: 'HTM', isDir: false }), true)
assert.equal(isHtmlDesktopFile({ name: 'preview.Html', ext: '', isDir: false }), true)
assert.equal(isHtmlDesktopFile({ name: 'report.html', ext: 'html', isDir: true }), false)
assert.equal(isHtmlDesktopFile({ name: 'notes.md', ext: 'md', isDir: false }), false)
assert.equal(isHtmlDesktopFile({ name: 'html-guide.txt', ext: 'txt', isDir: false }), false)

// 3. 翻译/快问面板在岛内锁定等高 + 内部滚动源码守卫
const controlsCss = fs.readFileSync(path.join(root, 'src/features/island/styles/island-controls.css'), 'utf8')
assert.match(controlsCss, /\.island \.feature-pane \.translation-panel\s*\{[^}]*height:\s*356px/s)
assert.match(controlsCss, /\.island \.feature-pane \.translation-panel > \.content\s*\{[^}]*overflow-y:\s*auto/s)

// 4. 墨融背景逻辑像素锚定 UV（解耦 safeSize.y 高度缩放变形）守卫
const backdropVue = fs.readFileSync(path.join(root, 'src/components/surface/DecayNeuroBackdrop.vue'), 'utf8')
assert.match(backdropVue, /NEURO_PIXEL_BASE/)
assert.doesNotMatch(backdropVue, /min\(safeSize\.x,\s*safeSize\.y\)\s*\*\s*0\.78/)

console.log('桌面文件（列表/网格 + HTML 识别）、翻译等高与逻辑像素锚定 UV 校验全部通过')
