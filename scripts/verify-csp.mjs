#!/usr/bin/env node
/**
 * Tauri 内容安全策略（CSP）回归单测：防止 tauri.conf.json 的 CSP 被意外放宽。
 *
 * 断言：
 * - default-src 仅 'self'；
 * - script-src 仅 'self'，不含 'unsafe-eval' / 'unsafe-inline'；
 * - img-src 与 connect-src 不允许任何 http(s) 外部来源（Tauri IPC 本地来源 ipc.localhost 除外）；
 * - object-src 只允许本地来源（'none' / 'self' / blob: / data:）。保留 'self' blob: data: 是因为
 *   Quick Look 的 PDF 预览走 blob:/data: iframe，改成 'none' 会被 WebView2 按 object-src 拦截。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const confPath = path.join(root, 'src-tauri', 'tauri.conf.json')

/** Tauri 在 Windows 上通过该本地来源承载 IPC，不属于外部网络来源。 */
const LOCAL_IPC_SOURCES = new Set(['http://ipc.localhost', 'https://ipc.localhost'])

function readCsp() {
  const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'))
  const csp = conf?.app?.security?.csp
  assert.equal(typeof csp, 'string', 'app.security.csp 必须是字符串形式的 CSP')
  return csp
}

/** 把 CSP 字符串解析为 { 指令名: [来源…] }；重复指令按浏览器语义只取第一次出现。 */
function parseCsp(csp) {
  const directives = new Map()
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean)
    if (!tokens.length) continue
    const name = tokens[0].toLowerCase()
    if (!directives.has(name)) directives.set(name, tokens.slice(1))
  }
  return directives
}

function sources(directives, name) {
  const list = directives.get(name)
  assert.ok(list, `CSP 缺少 ${name} 指令`)
  return list
}

function externalHttpSources(list) {
  return list.filter((src) => {
    const lowered = src.toLowerCase()
    if (LOCAL_IPC_SOURCES.has(lowered)) return false
    return /^https?:/.test(lowered) || lowered === '*' || lowered.startsWith('*.')
  })
}

const directives = parseCsp(readCsp())

test("default-src 仅允许 'self'", () => {
  assert.deepEqual(sources(directives, 'default-src'), ["'self'"])
})

test("script-src 仅允许 'self'，不含 unsafe-eval / unsafe-inline", () => {
  const list = sources(directives, 'script-src')
  assert.deepEqual(list, ["'self'"])
  const lowered = list.map((s) => s.toLowerCase())
  assert.ok(!lowered.includes("'unsafe-eval'"), 'script-src 不得包含 unsafe-eval')
  assert.ok(!lowered.includes("'unsafe-inline'"), 'script-src 不得包含 unsafe-inline')
})

test('img-src 不允许 http(s) 外部来源', () => {
  const list = sources(directives, 'img-src')
  assert.deepEqual(externalHttpSources(list), [], `img-src 含外部来源：${list.join(' ')}`)
})

test('connect-src 不允许 http(s) 外部来源（仅放行 Tauri IPC 本地来源）', () => {
  const list = sources(directives, 'connect-src')
  assert.deepEqual(externalHttpSources(list), [], `connect-src 含外部来源：${list.join(' ')}`)
})

test("object-src 不允许外部来源（Quick Look PDF 预览依赖 'self' blob: data:）", () => {
  // Quick Look 用 <iframe src="blob:/data:application/pdf"> 预览 PDF；blob:/data: 文档继承父页 CSP，
  // Chromium/WebView2 对其中的 PDF 插件文档按 object-src 检查，改成 'none' 会让 PDF 预览被拦截
  // （src-tauri/src/quick_look.rs 的 capability_and_csp_cover_quick_look_multi_windows_and_frameless_controls
  // 测试同样锁定了该值）。这里锁定「只允许本地来源」，禁止任何放宽。
  const list = sources(directives, 'object-src')
  const allowed = new Set(["'none'", "'self'", 'blob:', 'data:'])
  const unexpected = list.filter((src) => !allowed.has(src.toLowerCase()))
  assert.deepEqual(unexpected, [], `object-src 含非本地来源：${list.join(' ')}`)
  assert.deepEqual(externalHttpSources(list), [])
})

test('解析器自检：能识别被放宽的 CSP', () => {
  const loose = parseCsp(
    "default-src *; script-src 'self' 'unsafe-eval'; img-src https://cdn.example.com; connect-src http://ipc.localhost https://api.example.com; object-src 'self'"
  )
  assert.deepEqual(externalHttpSources(loose.get('img-src')), ['https://cdn.example.com'])
  assert.deepEqual(externalHttpSources(loose.get('connect-src')), ['https://api.example.com'])
  assert.deepEqual(externalHttpSources(loose.get('default-src')), ['*'])
  assert.ok(loose.get('script-src').includes("'unsafe-eval'"))
  assert.deepEqual(externalHttpSources(parseCsp('object-src https://evil.example').get('object-src')), [
    'https://evil.example'
  ])
})
