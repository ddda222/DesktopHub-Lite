#!/usr/bin/env node
/**
 * 纯逻辑模块行为断言（无浏览器 DOM 依赖）：
 * 通过已安装的 TypeScript 编译器即时转译并动态加载关键纯 TS 模块，验证核心修复行为。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

async function loadTsModule(relPath) {
  const fullPath = path.join(root, relPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  const encoded = Buffer.from(outputText, 'utf8').toString('base64')
  return import(`data:text/javascript;base64,${encoded}`)
}

test('pinImageZoom: 滚轮方向与边界 clamp 正确', async () => {
  const { nextPinZoom, PIN_MIN_ZOOM, PIN_MAX_ZOOM } = await loadTsModule('src/windows/pinImageZoom.ts')
  // 上滚（deltaY < 0）应放大，下滚（deltaY > 0）应缩小（单位为百分比 25–400）
  assert.ok(nextPinZoom(100, -120) > 100, '滚轮向上滚动应放大贴图')
  assert.ok(nextPinZoom(100, 120) < 100, '滚轮向下滚动应缩小贴图')
  assert.equal(nextPinZoom(PIN_MIN_ZOOM, 120), PIN_MIN_ZOOM, '缩小不得低于下限')
  assert.equal(nextPinZoom(PIN_MAX_ZOOM, -120), PIN_MAX_ZOOM, '放大不得超过上限')
})

test('portSentinelLogic: formatListenAddress 支持 IPv4、占位端口与 IPv6', async () => {
  const { formatListenAddress } = await loadTsModule('src/features/pack/portSentinelLogic.ts')
  assert.equal(formatListenAddress('', 3000), ':3000')
  assert.equal(formatListenAddress('127.0.0.1', 3000), '127.0.0.1:3000')
  assert.equal(formatListenAddress('0.0.0.0:0', 3306), '0.0.0.0:3306')
  assert.equal(formatListenAddress('127.0.0.1:8080', 3000), '127.0.0.1:8080')
  assert.equal(formatListenAddress('[::1]:0', 5173), '[::1]:5173')
  // 当前实现对方括号 IPv6 会统一规范化为传入的 safePort
  assert.equal(formatListenAddress('[::1]:3000', 5173), '[::1]:5173')
  assert.equal(formatListenAddress('::1', 5173), '[::1]:5173')
  assert.equal(formatListenAddress('fe80::1', 8080), '[fe80::1]:8080')
})

test('filePreviewFormat: 已移除 xlsx 死代码且 sanitizeDocxHtml 采用 DOMParser 白名单', () => {
  const filePath = path.join(root, 'src', 'features', 'files', 'filePreviewFormat.ts')
  const txt = fs.readFileSync(filePath, 'utf8')
  assert.ok(!txt.includes("import('xlsx')"), '不应残留 xlsx 动态导入')
  assert.ok(!txt.includes('createBrowserFilePreview'), '不应残留无调用方的 createBrowserFilePreview')
  assert.ok(txt.includes('DOMParser'), 'sanitizeDocxHtml 必须基于 DOMParser 白名单清洗')
  assert.ok(txt.includes('/^https?:\\/\\//i.test(compactHref)'), 'sanitizeDocxHtml 必须限制链接协议仅允许 http/https/#')
})
