/**
 * 剪贴板改版（premium）纯逻辑与源码守卫单测：
 * 1. clipModel：色值解析 / 色阶、各类型展示模型（color / otp / link / path / image / error / json / code / text）、
 *    验证码格式化与剩余时间、账号网址提取、账密判定；
 * 2. 源码守卫：premium/*.tsx 零 TODO/FIXME、零 transition: all、零 <div|span onClick>；premium/*.css 零 #hex 硬编码色。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PREMIUM_DIR = path.join(ROOT, 'src/features/clipboard/premium')

function transpileToDataUrl(source) {
  const out = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText
  return `data:text/javascript;base64,${Buffer.from(out, 'utf8').toString('base64')}`
}

/** 导入 TS 模块；extraMocks 把源码里的相对导入替换为已转译模块的 data URL。 */
async function importTsModule(relPath, extraMocks = {}) {
  let source = fs.readFileSync(path.join(ROOT, relPath), 'utf8')
  for (const [spec, mockUrl] of Object.entries(extraMocks)) {
    source = source.replaceAll(`'${spec}'`, `'${mockUrl}'`).replaceAll(`"${spec}"`, `"${mockUrl}"`)
  }
  return import(transpileToDataUrl(source))
}

const smartDetectUrl = transpileToDataUrl(
  fs.readFileSync(path.join(ROOT, 'src/features/clipboard/clipSmartDetect.ts'), 'utf8')
)
const M = await importTsModule('src/features/clipboard/premium/clipModel.ts', {
  '../clipSmartDetect': smartDetectUrl
})

const NOW = Date.UTC(2026, 4, 20, 2, 0, 0)
const MIN = 60_000

function textClip(text, extra = {}) {
  return { id: `c-${Math.random().toString(36).slice(2, 8)}`, kind: 'text', text, copiedAt: NOW, ...extra }
}

function luminance(hex) {
  const n = hex.replace('#', '')
  const ch = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255)
  const f = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(ch[0]) + 0.7152 * f(ch[1]) + 0.0722 * f(ch[2])
}

/* ------------------------------------------------------------------ */
/* parseColorValue / colorScale                                         */
/* ------------------------------------------------------------------ */

test('parseColorValue：#44bc60 → rgb 68 188 96、hsl 134 47 50', () => {
  const c = M.parseColorValue('#44bc60')
  assert.ok(c)
  assert.deepEqual(c.rgb, [68, 188, 96])
  assert.equal(c.hex, '#44bc60')
  assert.equal(c.alpha, 1)
  assert.equal(c.rgbText, '68 188 96')
  assert.equal(c.rgbCss, 'rgb(68, 188, 96)')
  assert.ok(Math.abs(c.hsl[0] - 134) <= 1, `hue ${c.hsl[0]}`)
  assert.ok(Math.abs(c.hsl[1] - 47) <= 1, `sat ${c.hsl[1]}`)
  assert.ok(Math.abs(c.hsl[2] - 50) <= 1, `light ${c.hsl[2]}`)
  assert.equal(c.hslCss, `hsl(${c.hsl[0]}, ${c.hsl[1]}%, ${c.hsl[2]}%)`)
  assert.equal(c.css, '#44bc60')
})

test('parseColorValue：#fff 三位简写与大写 hex', () => {
  const c = M.parseColorValue('#fff')
  assert.ok(c)
  assert.deepEqual(c.rgb, [255, 255, 255])
  assert.equal(c.hex, '#ffffff')
  assert.deepEqual(c.hsl, [0, 0, 100])
  const upper = M.parseColorValue('  #44BC60  ')
  assert.ok(upper)
  assert.equal(upper.hex, '#44bc60')
})

test('parseColorValue：#44bc60cc 带透明度', () => {
  const c = M.parseColorValue('#44bc60cc')
  assert.ok(c)
  assert.deepEqual(c.rgb, [68, 188, 96])
  assert.equal(c.alpha, 0.8)
  assert.equal(c.hex, '#44bc60cc')
  assert.equal(c.rgbCss, 'rgba(68, 188, 96, 0.8)')
  assert.match(c.hslCss, /^hsla\(\d+, \d+%, \d+%, 0\.8\)$/)
})

test('parseColorValue：rgb / rgba / hsl / hsla 输入', () => {
  const rgb = M.parseColorValue('rgb(68, 188, 96)')
  assert.ok(rgb)
  assert.equal(rgb.hex, '#44bc60')
  assert.equal(rgb.alpha, 1)

  const rgba = M.parseColorValue('rgba(15, 23, 42, 0.14)')
  assert.ok(rgba)
  assert.deepEqual(rgba.rgb, [15, 23, 42])
  assert.equal(rgba.alpha, 0.14)
  assert.equal(rgba.rgbCss, 'rgba(15, 23, 42, 0.14)')
  assert.match(rgba.hex, /^#0f172a[0-9a-f]{2}$/)

  const hsl = M.parseColorValue('hsl(134, 47%, 50%)')
  assert.ok(hsl)
  hsl.rgb.forEach((v, i) => assert.ok(Math.abs(v - [68, 188, 96][i]) <= 2, `hsl→rgb[${i}] = ${v}`))

  const hsla = M.parseColorValue('hsla(0deg, 100%, 50%, .5)')
  assert.ok(hsla)
  assert.deepEqual(hsla.rgb, [255, 0, 0])
  assert.equal(hsla.alpha, 0.5)
})

test('parseColorValue：非法输入返回 null', () => {
  for (const bad of ['', 'blue', '#12345', '#ggg', '44bc60', 'rgb(300, 0, 0)', 'rgb(1, 2)', 'hsl(400, 10%, 10%)', 'hsl(10, 120%, 10%)', 'rgba(1, 2, 3, 2)']) {
    assert.equal(M.parseColorValue(bad), null, `应拒绝 ${JSON.stringify(bad)}`)
  }
})

test('colorScale：默认 7 档、#rrggbb、首浅尾深且单调', () => {
  const c = M.parseColorValue('#44bc60')
  const scale = M.colorScale(c)
  assert.equal(scale.length, 7)
  for (const hex of scale) assert.match(hex, /^#[0-9a-f]{6}$/)
  const lums = scale.map(luminance)
  assert.ok(lums[0] > 0.6, `首档应很浅，luminance=${lums[0]}`)
  assert.ok(lums[6] < 0.08, `尾档应很深，luminance=${lums[6]}`)
  for (let i = 1; i < lums.length; i++) assert.ok(lums[i] < lums[i - 1], `第 ${i} 档未比上一档更深`)
  // 保持色相
  const mid = M.parseColorValue(scale[3])
  assert.ok(Math.abs(mid.hsl[0] - c.hsl[0]) <= 3, `色相漂移 ${mid.hsl[0]} vs ${c.hsl[0]}`)
  assert.equal(M.colorScale(c, 3).length, 3)
})

/* ------------------------------------------------------------------ */
/* buildClipView                                                        */
/* ------------------------------------------------------------------ */

test('buildClipView：color', () => {
  const v = M.buildClipView(textClip('#44bc60'))
  assert.equal(v.kind, 'color')
  assert.equal(v.color.hex, '#44bc60')
  assert.equal(M.buildClipView(textClip('rgb(245, 246, 249)')).kind, 'color')
})

test('buildClipView：otp 识别来源【示例服务】与「10 分钟内有效」', () => {
  const text = '【示例服务】您的短信验证码为 604921，10 分钟内有效，请勿泄露。'
  const v = M.buildClipView(textClip(text, { copiedAt: NOW }))
  assert.equal(v.kind, 'otp')
  assert.equal(v.code, '604921')
  assert.equal(v.sender, '示例服务')
  assert.equal(v.expiresAt, NOW + 600_000)
  assert.equal(v.raw, text)

  const noSpace = M.buildClipView(textClip('【示例服务】您的短信验证码为 604921，10分钟内有效，请勿泄露。'))
  assert.equal(noSpace.kind, 'otp')
  assert.equal(noSpace.expiresAt, NOW + 600_000)

  const tailSender = M.buildClipView(textClip('您的验证码是 8848，5 分钟内有效。【某银行】'))
  assert.equal(tailSender.kind, 'otp')
  assert.equal(tailSender.code, '8848')
  assert.equal(tailSender.sender, '某银行')
  assert.equal(tailSender.expiresAt, NOW + 5 * MIN)

  const noTtl = M.buildClipView(textClip('Your verification code is 731204'))
  assert.equal(noTtl.kind, 'otp')
  assert.equal(noTtl.sender, null)
  assert.equal(noTtl.expiresAt, null)
})

test('buildClipView：link 的 domain / path / segments / monogram / hueIndex', () => {
  const url = 'https://developer.mozilla.org/zh-CN/docs/Web/API/Element/getAnimations'
  const v = M.buildClipView(textClip(url))
  assert.equal(v.kind, 'link')
  assert.equal(v.url, url)
  assert.equal(v.domain, 'developer.mozilla.org')
  assert.equal(v.path, '/zh-CN/docs/Web/API/Element/getAnimations')
  assert.deepEqual(v.segments, ['zh-CN', 'docs', 'Web', 'API', 'Element', 'getAnimations'])
  // 徽标取站点主名首字母（原型：developer.mozilla.org → M）
  assert.equal(v.monogram, 'M')
  assert.equal(M.registrableLabel('developer.mozilla.org'), 'mozilla')
  assert.equal(M.registrableLabel('news.example.com.cn'), 'example')
  assert.equal(M.registrableLabel('git.internal.example.com'), 'example')
  assert.ok(Number.isInteger(v.hueIndex) && v.hueIndex >= 1 && v.hueIndex <= 10)

  // 同一域名 hueIndex 稳定
  const other = M.buildClipView(textClip('https://developer.mozilla.org/en-US/'))
  assert.equal(other.hueIndex, v.hueIndex)
  assert.equal(M.stableHueIndex('developer.mozilla.org'), v.hueIndex)

  // www. 去除、根路径为 ''
  const root = M.buildClipView(textClip('https://www.w3.org/'))
  assert.equal(root.kind, 'link')
  assert.equal(root.domain, 'w3.org')
  assert.equal(root.path, '')
  assert.deepEqual(root.segments, [])
  assert.equal(root.monogram, 'W')

  // 查询与锚点保留在 path
  const hash = M.buildClipView(textClip('https://www.w3.org/TR/WCAG22/#contrast-minimum'))
  assert.equal(hash.path, '/TR/WCAG22/#contrast-minimum')
})

test('buildClipView：path 的 name / dir / ext / segments', () => {
  const p = 'D:\\codex\\DesktopHub-work\\qa-reports\\headless-ui\\latest\\report.json'
  const v = M.buildClipView(textClip(p))
  assert.equal(v.kind, 'path')
  assert.equal(v.fullPath, p)
  assert.equal(v.name, 'report.json')
  assert.equal(v.dir, 'D:\\codex\\DesktopHub-work\\qa-reports\\headless-ui\\latest')
  assert.equal(v.ext, 'json')
  assert.equal(v.isFile, true)
  assert.deepEqual(v.segments, ['D:', 'codex', 'DesktopHub-work', 'qa-reports', 'headless-ui', 'latest', 'report.json'])

  const dir = M.buildClipView(textClip('D:\\codex\\DesktopHub-Lite\\'))
  assert.equal(dir.kind, 'path')
  assert.equal(dir.name, 'DesktopHub-Lite')
  assert.equal(dir.dir, 'D:\\codex')
  assert.equal(dir.ext, '')
  assert.equal(dir.isFile, false)

  const slash = M.buildClipView(textClip('C:/Users/Demo/Documents/Quarterly-Review-2026Q4.PDF'))
  assert.equal(slash.kind, 'path')
  assert.equal(slash.name, 'Quarterly-Review-2026Q4.PDF')
  assert.equal(slash.ext, 'pdf')
  assert.equal(slash.dir, 'C:\\Users\\Demo\\Documents')

  const drive = M.parseWindowsPath('D:\\')
  assert.equal(drive.name, 'D:')
  assert.equal(drive.dir, 'D:')
  assert.equal(drive.isFile, false)
})

test('buildClipView：image', () => {
  const v = M.buildClipView({ id: 'img', kind: 'image', imageUrl: 'asset://x.png', width: 1280, height: 720, copiedAt: NOW })
  assert.deepEqual(v, { kind: 'image', width: 1280, height: 720, imageUrl: 'asset://x.png', missing: false })
  const missing = M.buildClipView({ id: 'img2', kind: 'image', imageUrl: '', imageMissing: true, copiedAt: NOW })
  assert.equal(missing.kind, 'image')
  assert.equal(missing.imageUrl, null)
  assert.equal(missing.missing, true)
  assert.equal(missing.width, 0)
  assert.equal(missing.height, 0)
})

test('buildClipView：error（单行 Error、Traceback、多行 at 堆栈）', () => {
  const single = M.buildClipView(textClip('Error: ResizeObserver loop completed with undelivered notifications.'))
  assert.equal(single.kind, 'error')
  assert.equal(single.headline, 'Error: ResizeObserver loop completed with undelivered notifications.')

  const withStack = M.buildClipView(textClip('Error: ResizeObserver loop completed with undelivered notifications.\n  at Window.onResize (app.js:142:9)'))
  assert.equal(withStack.kind, 'error')
  assert.equal(withStack.headline, 'Error: ResizeObserver loop completed with undelivered notifications.')

  const typeErr = M.buildClipView(textClip('Uncaught TypeError: Cannot read properties of undefined'))
  assert.equal(typeErr.kind, 'error')

  const py = M.buildClipView(textClip('Traceback (most recent call last):\n  File "main.py", line 3, in <module>\n    run()\nValueError: invalid literal'))
  assert.equal(py.kind, 'error')
  assert.equal(py.headline, 'Traceback (most recent call last):')

  const stack = M.buildClipView(textClip('渲染失败了\n    at renderRow (ClipRows.tsx:120:15)\n    at commitWork (react-dom.js:4021:7)'))
  assert.equal(stack.kind, 'error')
  assert.equal(stack.headline, '渲染失败了')

  // 只有一行 at 不算堆栈；普通说明里提到 error 也不算
  assert.equal(M.buildClipView(textClip('见下方\n    at renderRow (ClipRows.tsx:120:15)')).kind, 'text')
  assert.equal(M.buildClipView(textClip('今天修了一个 error 处理的小问题')).kind, 'text')
})

test('buildClipView：json / code / text 与缓存', () => {
  assert.equal(M.buildClipView(textClip('{"schemaVersion":3,"tone":"light"}')).kind, 'json')
  assert.equal(M.buildClipView(textClip('[1, 2, 3]')).kind, 'json')
  assert.equal(M.buildClipView(textClip('const a = 1')).kind, 'code')
  const t = M.buildClipView(textClip('待办：确认 75% 满载档位下 4 项遥测是否被窄屏预算隐藏'))
  assert.equal(t.kind, 'text')
  assert.equal(M.buildClipView(textClip('pnpm run test:ui -- --only=scroll,stagger,theme')).kind, 'text')
  assert.equal(M.buildClipView(textClip('')).kind, 'text')
  assert.equal(M.buildClipView({ id: 'n', kind: 'text', text: null, copiedAt: NOW }).kind, 'text')

  const clip = textClip('#44bc60')
  const a = M.buildClipView(clip)
  assert.equal(M.buildClipView(clip), a, '同一对象同一内容应命中缓存')
  clip.text = 'https://example.com/a'
  assert.equal(M.buildClipView(clip).kind, 'link', '文本变化后缓存应失效')
})

/* ------------------------------------------------------------------ */
/* 验证码格式化                                                         */
/* ------------------------------------------------------------------ */

test('formatOtpCode：6 位 / 8 位分组，其余原样', () => {
  assert.equal(M.formatOtpCode('604921'), '604 921')
  assert.equal(M.formatOtpCode('12345678'), '1234 5678')
  assert.equal(M.formatOtpCode('8848'), '8848')
  assert.equal(M.formatOtpCode('A1B2C'), 'A1B2C')
})

test('formatOtpRemaining：未来 / 不到 1 分钟 / 已失效 / null', () => {
  assert.equal(M.formatOtpRemaining(NOW + 5 * MIN, NOW), '约 5 分钟后失效')
  assert.equal(M.formatOtpRemaining(NOW + 5 * MIN + 59_000, NOW), '约 5 分钟后失效')
  assert.equal(M.formatOtpRemaining(NOW + 30_000, NOW), '不到 1 分钟后失效')
  assert.equal(M.formatOtpRemaining(NOW, NOW), '已失效')
  assert.equal(M.formatOtpRemaining(NOW - 1, NOW), '已失效')
  assert.equal(M.formatOtpRemaining(null, NOW), null)
})

/* ------------------------------------------------------------------ */
/* 账号                                                                 */
/* ------------------------------------------------------------------ */

function snippet(extra) {
  return { id: 's', kind: 'credential', title: '测试', content: '', group: '账号', pinned: false, ...extra }
}

test('extractAccountUrl：备注里的网址', () => {
  assert.equal(
    M.extractAccountUrl(snippet({ content: 'https://staging.example.com/admin', account: 'qa_demo@example.com' })),
    'https://staging.example.com/admin'
  )
  assert.equal(
    M.extractAccountUrl(snippet({ content: '登录入口 git.internal.example.com，仅内网可用', account: 'dev_runner' })),
    'git.internal.example.com'
  )
  assert.equal(
    M.extractAccountUrl(snippet({ content: '后台 (https://a.example.com/login).', account: 'u1' })),
    'https://a.example.com/login'
  )
})

test('extractAccountUrl：无网址返回 null', () => {
  assert.equal(M.extractAccountUrl(snippet({ content: '仅内网使用，密码每季度轮换', account: 'dev_runner' })), null)
  assert.equal(M.extractAccountUrl(snippet({ content: '' })), null)
})

test('extractAccountUrl：账号是邮箱时不把邮箱域名误判为网址', () => {
  assert.equal(M.extractAccountUrl(snippet({ content: 'design@example.com', account: 'design@example.com' })), null)
  assert.equal(
    M.extractAccountUrl(snippet({ content: '用 design@example.com 登录', account: 'design@example.com' })),
    null
  )
  // 账号是邮箱、备注里另有真实网址：返回网址
  assert.equal(
    M.extractAccountUrl(snippet({ content: 'https://www.figma.com/team/demo', account: 'design@example.com' })),
    'https://www.figma.com/team/demo'
  )
})

test('isCredentialLike / displayUrl / toOpenableUrl / snippetMonogram', () => {
  assert.equal(M.isCredentialLike(snippet({ kind: 'credential', group: '账号' })), true)
  assert.equal(M.isCredentialLike(snippet({ kind: 'text', group: '账密' })), true)
  assert.equal(M.isCredentialLike(snippet({ kind: 'text', group: '常用' })), false)
  assert.equal(M.isCredentialLike(snippet({ kind: undefined, group: '开发' })), false)
  assert.equal(M.displayUrl('https://staging.example.com/admin/'), 'staging.example.com/admin')
  assert.equal(M.toOpenableUrl('git.internal.example.com'), 'https://git.internal.example.com')
  assert.equal(M.toOpenableUrl('http://a.com'), 'http://a.com')
  assert.equal(M.snippetMonogram('  figma 团队'), 'F')
  assert.equal(M.snippetMonogram(''), '?')
})

test('describeClipView 与行高表覆盖全部类型', () => {
  assert.equal(M.describeClipView(M.buildClipView(textClip('#44bc60'))), '色值 #44bc60')
  assert.match(M.describeClipView(M.buildClipView(textClip('【示例服务】您的短信验证码为 604921，10 分钟内有效'))), /验证码 604921，来自示例服务/)
  for (const k of ['color', 'otp', 'link', 'path', 'image', 'error', 'json', 'code', 'text']) {
    assert.ok(M.CLIP_ROW_HEIGHTS[k] > 0, `CLIP_ROW_HEIGHTS 缺 ${k}`)
  }
})

test('行高常量 = 原型 a-quiet-list 实测行高（Math.ceil，不含 2px 行距）', () => {
  // 原型 dark 实测：color 53.7 / otp 62 / link·path 54.4 / image 79 / error 54.8 / 两行 text 57.8；.sec 32.1
  assert.deepEqual(
    { ...M.CLIP_ROW_HEIGHTS },
    { color: 54, otp: 62, link: 55, path: 55, image: 79, error: 55, json: 55, code: 55, text: 58 }
  )
  assert.deepEqual({ ...M.SNIPPET_ROW_HEIGHTS }, { phrase: 55, account: 55, section: 32 })
})

test('useQuietListNav 纯函数：isQuietTypingTarget / shouldToggleQuietPreview / stepQuietIndex', async () => {
  const reactStub = transpileToDataUrl('export const useCallback = (f) => f; export const useMemo = (f) => f(); export const useRef = (v) => ({ current: v });')
  const N = await importTsModule('src/components/quiet/useQuietListNav.ts', { react: reactStub })
  const search = { tag: 'search', closest: () => null }
  const button = { closest: (sel) => (sel.includes('button') ? {} : null) }
  const plain = { closest: () => null }
  const editable = { isContentEditable: true, closest: () => null }
  assert.equal(N.isQuietTypingTarget(null, search), false)
  assert.equal(N.isQuietTypingTarget(search, search), false)
  assert.equal(N.isQuietTypingTarget(button, search), true)
  assert.equal(N.isQuietTypingTarget(editable, search), true)
  assert.equal(N.isQuietTypingTarget(plain, search), false)

  const ctx = (over = {}) => ({ searchInput: search, query: '', navSinceTyping: false, previewOpen: false, ...over })
  const space = (target, over = {}) => ({ key: ' ', code: 'Space', target, ...over })
  assert.equal(N.shouldToggleQuietPreview(space(plain), ctx()), true)
  // 焦点在搜索框时空格永远是输入字符（空搜索框、按过方向键、预览已开都一样），多词检索不被打断
  assert.equal(N.shouldToggleQuietPreview(space(search), ctx()), false, '空搜索框里空格也是输入字符')
  assert.equal(N.shouldToggleQuietPreview(space(search), ctx({ query: 'ab' })), false, '刚打过字时空格照常输入')
  assert.equal(N.shouldToggleQuietPreview(space(search), ctx({ query: 'ab', navSinceTyping: true })), false)
  assert.equal(N.shouldToggleQuietPreview(space(search), ctx({ query: 'git', previewOpen: true })), false, '预览打开时在搜索框打多词不关预览')
  assert.equal(N.shouldToggleQuietPreview(space(button), ctx()), false, '按钮上的空格交给按钮')
  assert.equal(N.shouldToggleQuietPreview(space(plain, { ctrlKey: true }), ctx()), false)
  assert.equal(N.shouldToggleQuietPreview(space(plain, { nativeEvent: { isComposing: true } }), ctx()), false)
  assert.equal(N.shouldToggleQuietPreview({ key: 'a', target: plain }, ctx()), false)

  assert.equal(N.stepQuietIndex(0, -1, 5), 0)
  assert.equal(N.stepQuietIndex(4, 1, 5), 4)
  assert.equal(N.stepQuietIndex(4, 1, 5, true), 0)
  assert.equal(N.stepQuietIndex(0, -1, 5, true), 4)
  assert.equal(N.stepQuietIndex(2, 1, 0), 0)
})

test('quiet P0 通用能力：行内控件不被行导航拦截、单击/激活分离、主动作禁用、紧凑档、主题映射', async () => {
  const reactStub = transpileToDataUrl('export const useCallback = (f) => f; export const useMemo = (f) => f(); export const useRef = (v) => ({ current: v });')
  const N = await importTsModule('src/components/quiet/useQuietListNav.ts', { react: reactStub })
  const search = { closest: () => null }
  for (const sel of ['[role="slider"]', 'textarea', '[role="switch"]', '[data-quiet-interactive]', 'select']) {
    const target = { closest: (s) => (s.includes(sel) ? {} : null) }
    assert.equal(N.isQuietTypingTarget(target, search), true, `${sel} 应自己消费按键`)
    assert.equal(
      N.shouldToggleQuietPreview({ key: ' ', code: 'Space', target }, { searchInput: search, query: '', navSinceTyping: false, previewOpen: false }),
      false,
      `${sel} 上的空格不得开预览`
    )
  }

  // 滑杆上的方向键不移动列表选中；canActivate=false 时 Enter 不激活
  let moved = 0
  let activated = 0
  const nav = N.useQuietListNav({
    count: 3,
    index: 0,
    setIndex: () => { moved++ },
    onActivate: () => { activated++ },
    previewOpen: false,
    setPreviewOpen: () => {},
    canActivate: () => false
  })
  const slider = { closest: (s) => (s.includes('[role="slider"]') ? {} : null) }
  const ev = (key, target) => ({ key, target, preventDefault() {}, nativeEvent: {} })
  assert.equal(nav.handleKeyDown(ev('ArrowDown', slider)), false)
  assert.equal(moved, 0)
  assert.equal(nav.handleKeyDown(ev('Enter', { closest: () => null })), false)
  assert.equal(activated, 0)

  const rowSrc = fs.readFileSync(path.join(ROOT, 'src/components/quiet/QuietRow.tsx'), 'utf8')
  for (const tok of ['onSelect', 'clickBehavior', 'activateOnDoubleClick', 'primaryDisabled', 'data-busy', 'data-dimmed', 'onDoubleClick']) {
    assert.ok(rowSrc.includes(tok), `QuietRow 缺少 ${tok}`)
  }
  const rowCss = fs.readFileSync(path.join(ROOT, 'src/components/quiet/quiet-row.css'), 'utf8')
  assert.ok(/\[data-size='dense'\]\s*\{[^}]*min-height:\s*44px/.test(rowCss), 'dense 档 44px')
  assert.ok(/\[data-size='mini'\]\s*\{[^}]*min-height:\s*32px/.test(rowCss), 'mini 档 32px')
  assert.ok(/\[role='slider'\][\s\S]{0,400}pointer-events:\s*auto/.test(rowCss), '滑杆等行内控件恢复指针')
  assert.ok(/\.quiet-row-go:disabled/.test(rowCss), '主动作禁用样式')
  assert.ok(!/\b2[3-9]\dms\b|\b[3-9]\d\dms\b/.test(rowCss.replace(/\/\*[\s\S]*?\*\//g, '').split('quiet-tabs')[1] ?? ''), '页签指示器动效不超过 220ms')

  const custom = fs.readFileSync(path.join(ROOT, 'src/styles/theme-custom.css'), 'utf8')
  const lumina = fs.readFileSync(path.join(ROOT, 'src/styles/lumina-theme.css'), 'utf8')
  assert.ok(custom.includes("[data-dhl-row-surface='convex']) .quiet-row"), '自定义主题行面映射到 .quiet-row')
  assert.ok(custom.includes("[data-dhl-row-accent-bar='semantic'] .quiet-row"), '自定义主题强调竖条映射到 .quiet-row')
  assert.ok(custom.includes('.dhl-row-flat:not(.quiet-row)'), '旧竖条 ::before 不得覆盖 .quiet-row 悬停层')
  assert.ok(/:root\[data-theme='lumina'\]\s*\{[^}]*--quiet-sel-bg/.test(lumina), '流光主题映射 --quiet-*')
  assert.ok(!lumina.includes('.drow .glass-lens-host'), '流光失效的 glass-lens 导航规则已删除')
  assert.ok(custom.includes('var(--topbar-slot-active-bg, transparent)'), '自定义主题导航当前项默认无胶囊底')
})

/* ------------------------------------------------------------------ */
/* 源码守卫                                                             */
/* ------------------------------------------------------------------ */

function listPremium(ext) {
  return fs
    .readdirSync(PREMIUM_DIR)
    .filter((f) => f.endsWith(ext))
    .map((f) => ({ name: f, text: fs.readFileSync(path.join(PREMIUM_DIR, f), 'utf8') }))
}

test('源码守卫：premium/*.tsx 零 TODO / FIXME', () => {
  const files = [...listPremium('.tsx'), ...listPremium('.ts')]
  assert.ok(files.length > 0)
  for (const { name, text } of files) {
    assert.doesNotMatch(text, /\b(?:TODO|FIXME)\b/, `${name} 含 TODO/FIXME`)
  }
})

test('源码守卫：premium/*.{tsx,css} 零 transition: all / transition-all', () => {
  for (const { name, text } of [...listPremium('.tsx'), ...listPremium('.css')]) {
    assert.doesNotMatch(text, /transition\s*:\s*all\b/i, `${name} 含 transition: all`)
    assert.doesNotMatch(text, /\btransition-all\b/, `${name} 含 transition-all`)
    assert.doesNotMatch(text, /transition(?:Property)?\s*:\s*['"`]all\b/, `${name} 内联样式含 transition all`)
  }
})

test('源码守卫：premium/*.tsx 零 <div|span onClick>', () => {
  const offenders = []
  for (const { name, text } of listPremium('.tsx')) {
    const sf = ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
    const visit = (node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(sf)
        if (tag === 'div' || tag === 'span') {
          for (const attr of node.attributes.properties) {
            if (ts.isJsxAttribute(attr) && attr.name.getText(sf) === 'onClick') {
              const { line } = sf.getLineAndCharacterOfPosition(attr.getStart(sf))
              offenders.push(`${name}:${line + 1} <${tag} onClick>`)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  assert.deepEqual(offenders, [])
})

test('源码守卫：premium/*.css 零 #hex 硬编码颜色（注释除外）', () => {
  const files = listPremium('.css')
  assert.ok(files.length > 0)
  for (const { name, text } of files) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '')
    const hits = code.match(/#[0-9a-fA-F]{3,8}\b/g) || []
    assert.deepEqual(hits, [], `${name} 含硬编码色 ${hits.join(', ')}`)
  }
})

/* ------------------------------------------------------------------ */
/* 源码守卫：src/components/quiet（全站安静组件族）                     */
/* ------------------------------------------------------------------ */

const QUIET_DIR = path.join(ROOT, 'src/components/quiet')

function listQuiet(ext) {
  if (!fs.existsSync(QUIET_DIR)) return []
  return fs
    .readdirSync(QUIET_DIR)
    .filter((f) => f.endsWith(ext))
    .map((f) => ({ name: `quiet/${f}`, text: fs.readFileSync(path.join(QUIET_DIR, f), 'utf8') }))
}

test('源码守卫：quiet/*.{ts,tsx,css} 零 TODO / FIXME、零 transition: all', () => {
  for (const { name, text } of [...listQuiet('.ts'), ...listQuiet('.tsx'), ...listQuiet('.css')]) {
    assert.doesNotMatch(text, /\b(?:TODO|FIXME)\b/, `${name} 含 TODO/FIXME`)
    assert.doesNotMatch(text, /transition\s*:\s*all\b/i, `${name} 含 transition: all`)
    assert.doesNotMatch(text, /\btransition-all\b/, `${name} 含 transition-all`)
    assert.doesNotMatch(text, /transition(?:Property)?\s*:\s*['"`]all\b/, `${name} 内联样式含 transition all`)
  }
})

test('源码守卫：quiet/*.tsx 零 <div|span onClick>', () => {
  const offenders = []
  for (const { name, text } of listQuiet('.tsx')) {
    const sf = ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
    const visit = (node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(sf)
        if (tag === 'div' || tag === 'span') {
          for (const attr of node.attributes.properties) {
            if (ts.isJsxAttribute(attr) && attr.name.getText(sf) === 'onClick') {
              const { line } = sf.getLineAndCharacterOfPosition(attr.getStart(sf))
              offenders.push(`${name}:${line + 1} <${tag} onClick>`)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  assert.deepEqual(offenders, [])
})

test('源码守卫：quiet/*.css 的 #hex 只允许出现在 var(--x, #hex) fallback 里', () => {
  for (const { name, text } of listQuiet('.css')) {
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/var\(\s*--[\w-]+\s*,\s*#[0-9a-fA-F]{3,8}\s*\)/g, '')
    const hits = code.match(/#[0-9a-fA-F]{3,8}\b/g) || []
    assert.deepEqual(hits, [], `${name} 含 var() fallback 以外的硬编码色 ${hits.join(', ')}`)
  }
})

test('灵动岛剪贴板历史 / 短语：滚动列表（无页码条、overflow-y:auto、底部 16px 渐隐、选中 scrollIntoView、错峰仍绑筛选）', () => {
  const tsx = fs.readFileSync(path.join(ROOT, 'src/features/clipboard/ClipboardPopover.tsx'), 'utf8')
  const css = fs.readFileSync(path.join(ROOT, 'src/features/clipboard/clipboard.css'), 'utf8')
  // 分页组件与分页 hooks 全部移除
  for (const banned of ['PagedStrip', 'useVariableHeightPagedItems', 'useContainerPageSize', 'usePagedItems', 'clipPager', 'snippetPager', 'pageTurnSeq', '.onWheel(']) {
    assert.ok(!tsx.includes(banned), `ClipboardPopover 不得再含 ${banned}`)
  }
  assert.ok(!/\.paged-strip/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'clipboard.css 不得再给 .paged-strip 写样式')
  // 滚动容器：overflow-y:auto、padding 8px 0 18px、底部 16px mask 渐隐
  const listRule = css.match(/\.clipboard-pop \.clip-list \{([^}]*)\}/)
  assert.ok(listRule, 'clipboard.css 必须有 .clipboard-pop .clip-list 滚动容器规则')
  assert.match(listRule[1], /overflow-y:\s*auto/)
  assert.match(listRule[1], /padding:\s*8px 0 18px/)
  assert.match(listRule[1], /(?<!-)mask-image:\s*linear-gradient\(#000 calc\(100% - 16px\), transparent\)/)
  // 两个列表都挂悬浮细滚动条，原生条隐藏
  assert.ok(tsx.includes('<OverlayScrollbarRail scrollRef={listRef} compact />'))
  assert.ok(tsx.includes('<OverlayScrollbarRail scrollRef={snippetListRef} compact />'))
  assert.equal((tsx.match(/className="clip-list quiet-list dhl-overlay-scroll-hide/g) || []).length, 2)
  // 键盘移动选中后滚进可视区；日期分组气泡挂真实滚动
  assert.match(tsx, /scrollIntoView\(\{ block: 'nearest' \}\)/)
  assert.ok(tsx.includes('<ScrollGroupBubble') && tsx.includes('scrollRef={listRef}'), 'ScrollGroupBubble 必须改挂真实滚动容器')
  // 缩略图懒加载按窗口，不再按页
  assert.ok(tsx.includes('ensureClipThumbnails(thumbWindowClips)'))
  // 短语分组标题：普通 .sec 行，不再包分页单元
  assert.ok(!tsx.includes('clip-section-block'))
})
test('审查回归（review-1）：键盘焦点、空历史暂停入口、残留行菜单、账号主按钮、账密判定统一', async () => {
  const reactStub = transpileToDataUrl('export const useCallback = (f) => f; export const useMemo = (f) => f(); export const useRef = (v) => ({ current: v });')
  const N = await importTsModule('src/components/quiet/useQuietListNav.ts', { react: reactStub })

  // 第 7 条：Tab 只在焦点位于列表且预览未开时切页；搜索框里 Tab 走原生焦点序；方向键从搜索框把焦点移进列表
  const list = { focused: 0, focus() { this.focused++ }, contains: (n) => n === list || n === rowChild }
  const rowChild = { closest: () => null }
  const search = { closest: () => null }
  let tabs = 0
  let idx = 0
  const make = (previewOpen) =>
    N.useQuietListNav({
      count: 5,
      index: idx,
      setIndex: (n) => { idx = n },
      onActivate: () => {},
      previewOpen,
      setPreviewOpen: () => {},
      onTab: () => { tabs++ },
      searchRef: { current: search },
      listRef: { current: list }
    })
  const ev = (key, target, extra = {}) => ({ key, target, preventDefault() {}, nativeEvent: {}, ...extra })
  assert.equal(make(false).handleKeyDown(ev('Tab', search)), false, '搜索框里的 Tab 不拦截')
  assert.equal(tabs, 0)
  assert.equal(make(false).handleKeyDown(ev('Tab', list)), true, '列表焦点时 Tab 切页')
  assert.equal(tabs, 1)
  assert.equal(make(true).handleKeyDown(ev('Tab', list)), false, '预览打开时 Tab 留给预览内按钮')
  assert.equal(tabs, 1)
  assert.equal(make(false).handleKeyDown(ev('ArrowDown', search)), true)
  assert.equal(list.focused, 1, '方向键从搜索框把焦点移进列表')
  assert.equal(N.isQuietListFocus(rowChild, list), true)
  assert.equal(N.isQuietListFocus(search, list), false)
  assert.equal(N.isQuietPrintableKey({ key: 'a', target: list }), true)
  assert.equal(N.isQuietPrintableKey({ key: ' ', target: list }), false)
  assert.equal(N.isQuietPrintableKey({ key: 'a', ctrlKey: true, target: list }), false)

  const popover = fs.readFileSync(path.join(ROOT, 'src/features/clipboard/ClipboardPopover.tsx'), 'utf8')
  const popup = fs.readFileSync(path.join(ROOT, 'src/features/clipboard/ClipboardPopupWindow.tsx'), 'utf8')
  const preview = fs.readFileSync(path.join(ROOT, 'src/features/clipboard/premium/ClipPreview.tsx'), 'utf8')

  // 第 2 条：Win+V 键盘不只挂在 main 上，焦点落空自动归位，「返回」后焦点交回列表
  assert.ok(/window\.addEventListener\('keydown'/.test(popup), 'Win+V 需在 window 兜底监听按键（焦点落到 body 时 Esc 仍能关窗）')
  assert.ok(/addEventListener\('focusout'/.test(popup), 'Win+V 焦点离开落空时自动归位')
  assert.ok(/setPreviewOpen\(false\)[\s\S]{0,200}listRef\.current\?\.focus/.test(popup), '预览「返回」后焦点交回列表')
  assert.ok(popup.includes('data-quiet-focus-root') && popover.includes('data-quiet-focus-root'), '列表容器可聚焦')

  // 第 3 条：空历史仍有暂停入口；暂停且为空用 paused 变体
  assert.ok(/if \(clips\.length === 0\) return \[pauseItem\]/.test(popover), '历史为空时 ··· 仍提供「暂停记录」')
  assert.ok(!/clips\.length > 0 && \(\s*<ClipMoreMenu/.test(popover), '历史 ··· 不得被 clips.length > 0 整体隐藏')
  assert.ok(/variant=\{paused \? 'paused' : 'history'\}/.test(popover), '暂停且为空时显示 paused 空状态')

  // 第 4 条：预览 / 批量下右键不写 rowMenu，进出这两种模式清掉 rowMenu
  assert.ok(/if \(previewShown \|\| selecting\) return\s*\n\s*select\(\)/.test(popover), '预览 / 批量模式下右键不写 rowMenu')
  assert.ok(/setRowMenu\(null\)\s*\n\s*\}, \[previewShown, selecting\]\)/.test(popover), '进出预览 / 批量时清掉 rowMenu')

  // 第 8 条：账号预览底栏主按钮与 Enter 一致（作用于账号）
  assert.ok(!/label: '复制密码'/.test(preview), '底栏主按钮不得写「复制密码」')
  assert.ok(preview.includes('label: `${primaryLabel}账号`'), '底栏主按钮为「复制账号 / 粘贴账号」')

  // 第 9 条：复制 / 回贴的账密判定统一用 isCredentialLike
  assert.ok(!/snippet\.kind === 'credential' \? 'account'/.test(popup), 'Win+V 复制 / 回贴不得只认 kind')
  assert.ok(/isCredentialLike\(snippet\) \? \(field \?\? 'account'\)/.test(popover), '灵动岛复制短语用 isCredentialLike 判定')
})
