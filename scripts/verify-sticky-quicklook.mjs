import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

function loadTsModule(relPath) {
  const src = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8')
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const ctx = { exports: {} }
  vm.runInNewContext(js, ctx)
  return ctx.exports
}

let failed = 0
async function test(name, fn) {
  try {
    await fn()
    console.log('通过：' + name)
  } catch (err) {
    failed += 1
    console.error('失败：' + name + ' — ' + (err?.message || err))
  }
}

await test('PinImage 竖长图初始缩放取宽高比最小值并正确适配屏幕边界', () => {
  const zoomMod = loadTsModule('../src/windows/pinImageZoom.ts')
  // 竖长图 400x1600，在 416x716 窗口中：宽比 400/400=100%，高比 700/1600=43.75% → 取最小值 44%
  const portraitZoom = zoomMod.computeInitialPinZoomPercent(416, 716, 400, 1600)
  assert.equal(portraitZoom, 44)
  // 横图 1600x400，在 816x416 窗口中：宽比 800/1600=50%，高比 400/400=100% → 取最小值 50%
  const landscapeZoom = zoomMod.computeInitialPinZoomPercent(816, 416, 1600, 400)
  assert.equal(landscapeZoom, 50)
  // 屏幕边界适配不超过 72%
  const fit = zoomMod.computeFitScreenPinZoom(2000, 1000, 1000, 1000)
  assert.ok(fit <= 36 && fit >= 25)
})

await test('PinImageWindow 过滤修饰键并支持非 PNG 转码复制', () => {
  const src = fs.readFileSync(new URL('../src/windows/PinImageWindow.vue', import.meta.url), 'utf8')
  assert.ok(src.includes('!event.ctrlKey && !event.altKey && !event.metaKey'))
  assert.ok(src.includes('renderLoadedImageAsPngBase64'))
  assert.ok(src.includes('computeInitialPinZoomPercent'))
  assert.ok(!src.includes('window.confirm') && !src.includes('window.alert'))
})

await test('ImagePreviewWindow 在 syncTheme 中同步减弱动态效果开关', () => {
  const src = fs.readFileSync(new URL('../src/windows/ImagePreviewWindow.vue', import.meta.url), 'utf8')
  assert.ok(src.includes('state.ui.islandReducedMotion = Boolean(ui.islandReducedMotion)'))
})

await test('便利贴 Esc 取消新建类别阻断 blur、独立窗切类同步后端且归档文本可选中', () => {
  const viewSrc = fs.readFileSync(new URL('../src/features/sticky/StickyNotesView.vue', import.meta.url), 'utf8')
  const winSrc = fs.readFileSync(new URL('../src/windows/StickyNoteWindow.vue', import.meta.url), 'utf8')
  const baseCss = fs.readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8')
  const hookSrc = fs.readFileSync(new URL('../src/features/sticky/useStickyNotes.ts', import.meta.url), 'utf8')

  assert.ok(viewSrc.includes('cancelAddCategoryGuard'))
  assert.ok(viewSrc.includes('@keydown.esc.prevent.stop="cancelAddCategory"'))
  assert.ok(viewSrc.includes("invokeHost('update_sticky_note_window_target'"))
  assert.ok(winSrc.includes('onCloseRequested'))
  assert.ok(winSrc.includes('await stickyViewRef.value.persistNow()'))
  assert.ok(baseCss.includes(":root[data-shell='sticky-note'] .archive-readonly-list"))
  assert.ok(hookSrc.includes('createEmptyDesktopStickyStore'))
  assert.ok(hookSrc.includes('dirtyCategoryIds'))
  assert.ok(!viewSrc.includes('window.confirm') && !winSrc.includes('window.confirm'))
})

await test('Quick Look 特色主题隐私按钮样式、docx 序号、PDF 不重置 key 及内联草稿保护均就位', () => {
  const viewerSrc = fs.readFileSync(new URL('../src/features/files/QuickLookViewer.vue', import.meta.url), 'utf8')
  const winSrc = fs.readFileSync(new URL('../src/windows/QuickLookWindow.vue', import.meta.url), 'utf8')
  const midnightCss = fs.readFileSync(new URL('../src/styles/midnight.css', import.meta.url), 'utf8')
  const structCss = fs.readFileSync(new URL('../src/styles/structural-themes.css', import.meta.url), 'utf8')
  const boldCss = fs.readFileSync(new URL('../src/styles/bold-themes.css', import.meta.url), 'utf8')

  assert.ok(midnightCss.includes(":root[data-theme='midnight'] .ql-privacy-btn"))
  assert.ok(structCss.includes(":root[data-theme='mecha'] .ql-privacy-btn"))
  assert.ok(structCss.includes(":root[data-theme='pixel'] .ql-privacy-btn"))
  assert.ok(boldCss.includes(":root[data-theme='blueprint'] .ql-privacy-btn"))
  assert.ok(boldCss.includes(":root[data-theme='neon'] .ql-privacy-btn"))

  assert.ok(viewerSrc.includes('let docxReqSeq = 0'))
  assert.ok(viewerSrc.includes(':key="pdfBlobUrl"'))
  assert.ok(!viewerSrc.includes(':key="pdfFrameSrc"'))
  assert.ok(viewerSrc.includes('saveConflict'))
  assert.ok(viewerSrc.includes('editNotice'))
  assert.ok(winSrc.includes('quick-look-file-saved'))
  assert.ok(winSrc.includes('onCloseRequested'))
  assert.ok(winSrc.includes('onWindowKeydown'))
  assert.ok(!viewerSrc.includes('window.confirm') && !winSrc.includes('window.confirm'))
})

if (failed > 0) {
  process.exit(1)
}
console.log('全部 Track B 回归断言通过')
