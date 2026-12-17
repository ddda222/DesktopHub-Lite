import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { compileScript, parse } from 'vue/compiler-sfc'
import ts from 'typescript'
import { createRenderer, h, nextTick, reactive } from 'vue'

const require = createRequire(import.meta.url)

function read(rel) {
  return readFileSync(new URL(rel, import.meta.url), 'utf8')
}

/** 把纯 TS 模块转成 CommonJS 并在隔离上下文里执行（可用 mocks 替换依赖）。 */
function loadTs(rel, mocks = {}, globals = {}) {
  const source = read(rel)
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  return runCjs(outputText, mocks, globals)
}

/** 在主 realm 内执行 CommonJS 产物，避免跨 realm 原型导致结构与引用比较失真。 */
function runCjs(outputText, mocks = {}, globals = {}) {
  const exports = {}
  const keys = Object.keys(globals)
  const fn = new Function('exports', 'require', ...keys, outputText)
  fn(exports, id => (id in mocks ? mocks[id] : require(id)), ...keys.map(key => globals[key]))
  return exports
}

/** 压缩编译 SFC（<script setup> + 内联模板）为可执行组件。 */
function compileSfc(rel, id, mocks = {}, globals = {}) {
  const source = read(rel)
  const script = compileScript(parse(source).descriptor, { id, inlineTemplate: true })
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  return runCjs(outputText, mocks, globals).default
}

/* ---------- 内存 DOM 渲染器（与 verify-agent-settings.mjs 同一套做法） ---------- */

function node(type, text = '') {
  return {
    __v_skip: true,
    type,
    text,
    props: {},
    children: [],
    parent: null,
    offsetWidth: 360,
    offsetHeight: 87,
    getBoundingClientRect: () => ({ width: 354.6, height: 85.4 }),
    contains(target) {
      return target === this
    },
  }
}
function remove(child) {
  if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
  child.parent = null
}
function insert(child, parent, anchor = null) {
  remove(child)
  const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
  parent.children.splice(index, 0, child)
  child.parent = parent
}
const renderer = createRenderer({
  createElement: tag => node(tag),
  createText: text => node('text', text),
  createComment: () => node('comment'),
  remove,
  insert,
  setText: (n, text) => { n.text = text },
  setElementText: (n, text) => { n.text = text; n.children = [] },
  parentNode: n => n.parent,
  nextSibling: n => n.parent?.children[n.parent.children.indexOf(n) + 1],
  patchProp: (n, key, _previous, value) => { n.props[key] = value },
  insertStaticContent(content, parent, anchor) {
    const n = node('static', content)
    insert(n, parent, anchor)
    return [n, n]
  },
})
function descendants(n) {
  return [n, ...n.children.flatMap(descendants)]
}
function classOf(n) {
  const raw = n.props.class
  if (!raw) return ''
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw.map(item => (typeof item === 'string' ? item : classOf({ props: { class: item } }))).join(' ')
  return Object.keys(raw).filter(key => raw[key]).join(' ')
}
function hasClass(n, name) {
  return classOf(n).split(/\s+/).includes(name)
}
function textOf(n) {
  if (n.type === 'text') return n.text
  return `${n.text || ''}${n.children.map(textOf).join('')}`
}
const settle = async () => {
  await new Promise(resolve => setImmediate(resolve))
  await nextTick()
  await new Promise(resolve => setImmediate(resolve))
  await nextTick()
}

/** 可控虚拟时钟（同时接管 setTimeout / setInterval）。 */
function createTimers() {
  let now = 0
  let seq = 1
  const tasks = new Map()
  return {
    setTimeout(fn, ms = 0) {
      const id = seq++
      tasks.set(id, { at: now + Math.max(0, Number(ms) || 0), fn })
      return id
    },
    clearTimeout(id) { tasks.delete(id) },
    setInterval(fn, ms = 1) {
      const id = seq++
      const interval = Math.max(1, Number(ms) || 1)
      tasks.set(id, { at: now + interval, fn, interval })
      return id
    },
    clearInterval(id) { tasks.delete(id) },
    advance(ms) {
      const end = now + ms
      for (;;) {
        let nextId = null
        let nextTask = null
        for (const [id, task] of tasks) {
          if (task.at > end) continue
          if (!nextTask || task.at < nextTask.at || (task.at === nextTask.at && id < nextId)) {
            nextId = id
            nextTask = task
          }
        }
        if (!nextTask) break
        now = nextTask.at
        if (nextTask.interval) nextTask.at = now + nextTask.interval
        else tasks.delete(nextId)
        nextTask.fn()
      }
      now = end
    },
  }
}

const trayFormat = loadTs('../src/features/systemBay/trayFormat.ts')
const metrics = loadTs('../src/features/island/systemBayMetrics.ts')

/* ============================ 纯函数契约 ============================ */

test('系统舱宽度契约：全部变体锁宽且不超过展开态内宽，menuFloor 保留浮层余量', () => {
  assert.equal(metrics.SYSTEM_BAY_WIDTH, 136)
  assert.equal(metrics.SYSTEM_BAY_BAY_WIDTH, 135)
  assert.equal(metrics.SYSTEM_BAY_DIVIDER_WIDTH, 1)
  const variants = ['standard', 'telemetry', 'mecha', 'pixel', 'blueprint', 'neon']
  const widths = variants.map(v => metrics.systemBayLockedWidth(v, 1, 0))
  for (const w of widths) {
    assert.equal(w % 2, 0, '锁宽必须为偶数')
    assert.ok(w <= 504, `scale=1 锁宽 ${w} 不得超过展开态内宽 504`)
  }
  // 不同状态（遥测/复制/声波/Orca 状态）不会传入不同宽度：同一变体恒定。
  for (const v of variants) {
    assert.equal(metrics.systemBayLockedWidth(v, 1, 0), metrics.systemBayLockedWidth(v, 1, 0))
  }
  assert.equal(metrics.systemBayLockedWidth('standard', 1, 0), 488)
  assert.equal(metrics.systemBayLockedWidth('telemetry', 1, 0), 500)
  assert.equal(metrics.systemBayLockedWidth('mecha', 1, 0), 504)
  // 右键菜单 / Orca 微卡等交互浮层的宽度下限仍然生效。
  assert.equal(metrics.systemBayLockedWidth('standard', 1, 600), 600)
  assert.equal(metrics.systemBayLockedWidth('standard', 1, 601), 602)
  assert.equal(metrics.systemBayLockedWidth('standard', 1, 100), 488)
  // 缩放下取整为偶数并单调递增；系统舱宽度随 scale 缩放；未知变体回退 standard。
  assert.equal(metrics.systemBayLockedWidth('standard', 0.75, 0), 366)
  assert.equal(metrics.systemBayLockedWidth('unknown', 1, 0), metrics.systemBayLockedWidth('standard', 1, 0))
  assert.ok(metrics.systemBayLockedWidth('standard', 1.25, 0) > metrics.systemBayLockedWidth('standard', 1, 0))
  // 系统舱实际宽度随 scale 缩放（含 1px 分隔线，偶数取整）。
  assert.deepEqual(
    [0.75, 0.9, 1.0, 1.15, 1.25].map(s => metrics.systemBayWidthFor(s)),
    [102, 124, 136, 158, 170]
  )
  // 多档缩放下：锁宽恒为偶数、恒不超过展开态内壳宽与可用宽度 - 24（收起态绝不反超展开态）。
  for (const scale of [0.75, 0.9, 1.0, 1.15, 1.25]) {
    const inner = metrics.systemBayExpandedInner(scale, 1920)
    for (const variant of ['standard', 'telemetry', 'mecha', 'pixel', 'blueprint', 'neon']) {
      const w = metrics.systemBayLockedWidth(variant, scale, 0, 1920)
      assert.equal(w % 2, 0, `${variant}@${scale} 锁宽必须为偶数`)
      assert.ok(w <= inner, `${variant}@${scale} 锁宽 ${w} 不得超过展开态内壳 ${inner}`)
      assert.ok(w <= 1920 - 24)
      const narrow = metrics.systemBayLockedWidth(variant, scale, 0, 360)
      assert.equal(narrow % 2, 0)
      assert.ok(narrow <= Math.min(inner, 360 - 24) + 1e-9 || narrow <= 360 - 24, `${variant}@${scale} 窄屏锁宽不得超出可用宽度`)
    }
  }
  // 窄可用宽度下强制夹紧到 min(展开内壳, 可用宽度 - 24)。
  assert.equal(metrics.systemBayLockedWidth('standard', 1, 0, 360), 312)
  assert.equal(metrics.systemBayLockedWidth('mecha', 1.25, 0, 1920), 630)

  // A 档紧凑工作台契约：展开基准 556px（内壳 532px），收起态按变体锁宽（standard=488px、带徽标宽字体变体 <= 530px，全员严格 <= 532px 且偶数对齐）。
  assert.equal(metrics.DESK_EXPANDED_BASE_WIDTH, 556)
  assert.equal(metrics.DESK_SYSTEM_BAY_MAIN_LOCK, 398)
  assert.equal(metrics.DESK_SYSTEM_BAY_BAY_WIDTH, 89)
  assert.equal(metrics.DESK_SYSTEM_BAY_WIDTH, 90)
  assert.equal(metrics.systemBayExpandedInner(1, 1920, true), 532)
  assert.equal(metrics.systemBayLockedWidth('standard', 1, 0, 1920, true), 488)
  assert.equal(metrics.systemBayLockedWidth('telemetry', 1, 0, 1920, true), 500)
  assert.equal(metrics.systemBayLockedWidth('mecha', 1, 0, 1920, true), 526)
  assert.equal(metrics.systemBayLockedWidth('pixel', 1, 0, 1920, true), 530)
  assert.equal(metrics.systemBayLockedWidth('blueprint', 1, 0, 1920, true), 530)
  assert.equal(metrics.systemBayLockedWidth('neon', 1, 0, 1920, true), 530)
  for (const v of variants) {
    for (const scale of [0.75, 0.9, 1.0, 1.15, 1.25]) {
      const inner = metrics.systemBayExpandedInner(scale, 1920, true)
      const w = metrics.systemBayLockedWidth(v, scale, 0, 1920, true)
      assert.equal(w % 2, 0, `desk[${v}]@${scale} 锁宽必须为偶数`)
      assert.ok(w <= inner, `desk[${v}]@${scale} 锁宽 ${w} 不得超过展开内壳 ${inner}`)
    }
  }
})

test('收起态遥测按剩余像素整项裁剪：绝不半字腰斩且保留优先级靠前完整项', () => {
  const tr = loadTs('../src/features/island/telemetryReadout.ts')
  const readout = tr.buildTelemetryReadout(
    {
      netState: 'ready',
      downBps: 128 * 1024,
      upBps: 42 * 1024,
      cpuPercent: 28,
      gpuPercent: 12,
      memoryPercent: 52
    },
    { telemetryMode: 'always', telemetryNet: true, telemetryCpu: true, telemetryGpu: true, telemetryMemory: true }
  )
  assert.equal(readout.segments.length, 4)

  // 充裕宽度下完整保留全部 4 项
  const wide = tr.fitTelemetryReadout(readout, {
    capsuleWidth: 440,
    variant: 'standard',
    styleMode: 'bar',
    hasSystemBay: true,
    hasClock: true
  })
  assert.equal(wide.segments.length, 4)

  // 中等拥挤（如 03c 带时钟 + Orca 机器人 + Orca 环）整项裁剪为 2 或 3 项，绝不产生半截文案或尾部悬空分隔符
  const mid = tr.fitTelemetryReadout(readout, {
    capsuleWidth: 398,
    variant: 'standard',
    styleMode: 'bar',
    hasSystemBay: true,
    hasClock: true,
    hasOrcaBot: true,
    hasOrcaRing: true
  })
  assert.ok(mid.segments.length >= 2 && mid.segments.length <= 4, `中等拥挤应完整保留 2~4 项，实得 ${mid.segments.length}`)
  assert.ok(!mid.text.endsWith('·') && !mid.text.endsWith('· '), '整项裁剪后不得残留尾部 · 分隔符')

  // 03b 极限并发（声波 + 徽标 + 时钟 + wx + Orca + 站点 + Orca环 + 双键鼠 + 系统舱）：
  // 特色宽字体变体按宽度精确收敛为 1 项完整指标（↓ 128K），绝不把第 2 项硬塞进溢出区半字裁切
  for (const [variant, mainW] of [['standard', 398], ['telemetry', 410], ['mecha', 436], ['pixel', 440], ['blueprint', 440], ['neon', 440]]) {
    const fitted = tr.fitTelemetryReadout(readout, {
      capsuleWidth: mainW,
      variant,
      styleMode: 'bar',
      compactBarHidden: true,
      hasSystemBay: true,
      hasClock: true,
      hasEq: true,
      hasWechat: true,
      hasOrcaBot: true,
      hasSiteChip: true,
      siteChipDomainLen: 5,
      siteChipTargetLen: 1,
      hasOrcaRing: true,
      peripheralBadgeCount: 2
    })
    assert.equal(fitted.segments.length, 1, `${variant}(${mainW}px) 极限并发应整项收敛为 1 项，实得 ${fitted.segments.length}`)
    assert.equal(fitted.segments[0].metric, 'net')
    assert.equal(fitted.ariaText, readout.ariaText, '完整无障碍朗读文本应保留全部指标')
  }

  // 极窄空间且允许 minVisible=0 时优雅隐藏全部遥测项只留时钟
  const tiny = tr.fitTelemetryReadout(readout, {
    capsuleWidth: 160,
    variant: 'neon',
    styleMode: 'bar',
    hasSystemBay: true,
    hasClock: true,
    hasOrcaRing: true,
    peripheralBadgeCount: 2,
    minVisible: 0
  })
  assert.equal(tiny.segments.length, 0)
  assert.equal(tiny.text, '')
})

test('时间与日期文案：24 小时制时钟、M月D日 星期X', () => {
  const morning = new Date(2026, 11, 16, 9, 5, 0)
  assert.equal(trayFormat.formatBayClock(morning), '09:05')
  assert.equal(trayFormat.formatBayDate(morning), '12月16日 星期三')
  assert.equal(trayFormat.formatBayClock(new Date(2026, 0, 1, 23, 59)), '23:59')
  assert.equal(trayFormat.formatBayDate(new Date(2026, 0, 4, 12, 0)), '1月4日 星期日')
})

test('相对时间：刚刚 / 分钟 / 小时 / 昨天 / 日期', () => {
  const now = new Date(2026, 11, 16, 12, 0, 0).getTime()
  assert.equal(trayFormat.formatRelativeTime(now - 10_000, now), '刚刚')
  assert.equal(trayFormat.formatRelativeTime(now - 60_000, now), '1分钟前')
  assert.equal(trayFormat.formatRelativeTime(now - 59 * 60_000, now), '59分钟前')
  assert.equal(trayFormat.formatRelativeTime(now - 60 * 60_000, now), '1小时前')
  assert.equal(trayFormat.formatRelativeTime(now - 23 * 3600_000, now), '23小时前')
  assert.equal(trayFormat.formatRelativeTime(now - 25 * 3600_000, now), '昨天')
  assert.equal(trayFormat.formatRelativeTime(new Date(2026, 11, 10).getTime(), now), '12月10日')
  assert.equal(trayFormat.formatRelativeTime(0, now), '')
  assert.equal(trayFormat.formatRelativeTime(now + 5000, now), '刚刚')
})

test('托盘首字兜底、正文清洗与通知气泡视图回落', () => {
  assert.equal(trayFormat.formatTrayGlyph('微信'), '微')
  assert.equal(trayFormat.formatTrayGlyph('Clash Verge'), 'CL')
  assert.equal(trayFormat.formatTrayGlyph('obs64'), 'OB')
  assert.equal(trayFormat.formatTrayGlyph('  '), '?')
  assert.equal(trayFormat.sanitizePreview('  第一行\n\n第二行   '), '第一行 第二行')
  assert.ok(trayFormat.sanitizePreview('x'.repeat(300)).length <= 240)
  const item = { id: 1, appId: 'a', appName: '  ', title: '', body: ' 正文 ', createdAt: 1 }
  assert.deepEqual(trayFormat.resolveNoticeView(item), { appName: '通知', title: '通知', body: '正文' })
  const dup = { id: 2, appId: 'a', appName: '微信', title: '你好', body: '你好', createdAt: 1 }
  assert.deepEqual(trayFormat.resolveNoticeView(dup), { appName: '微信', title: '你好', body: '' })
})

test('气泡尺寸钳制与 Rust set_notice_size 区间一致', () => {
  assert.deepEqual(trayFormat.clampNoticeSize(352.4, 86.2), { width: 353, height: 87 })
  assert.deepEqual(trayFormat.clampNoticeSize(10, 10), { width: 200, height: 40 })
  assert.deepEqual(trayFormat.clampNoticeSize(5000, 900), { width: 1200, height: 400 })
  assert.deepEqual(trayFormat.clampNoticeSize(Number.NaN, Number.NaN), { width: 200, height: 40 })
})

test('勿扰提示、授权行、未读与列表规则', () => {
  const base = { access: 'allowed', dnd: false, dndSupported: true, items: [] }
  assert.equal(trayFormat.shouldShowDndHint(base), true)
  assert.equal(trayFormat.shouldShowDndHint({ ...base, dnd: true }), false)
  assert.equal(trayFormat.shouldShowDndHint({ ...base, dndSupported: false }), false)
  assert.equal(trayFormat.shouldShowDndHint({ ...base, access: 'denied' }), false)
  assert.equal(trayFormat.shouldRequestAccess({ ...base, access: 'unspecified' }), true)
  assert.equal(trayFormat.shouldRequestAccess({ ...base, access: 'denied' }), true)
  assert.equal(trayFormat.shouldRequestAccess(base), false)
  assert.equal(trayFormat.shouldRequestAccess({ ...base, access: 'unavailable' }), false)
  assert.equal(trayFormat.accessButtonLabel('unspecified'), '允许读取系统通知')
  assert.equal(trayFormat.accessButtonLabel('denied'), '重新授权读取通知')
  assert.equal(trayFormat.accessButtonLabel('allowed'), '')

  assert.equal(trayFormat.unreadAfterToast(false), true)
  assert.equal(trayFormat.unreadAfterToast(true), false)
  assert.equal(trayFormat.unreadAfterSnapshot(true, 3, false), true)
  assert.equal(trayFormat.unreadAfterSnapshot(true, 0, false), false)
  assert.equal(trayFormat.unreadAfterSnapshot(true, 3, true), false)
  assert.equal(trayFormat.unreadAfterSnapshot(false, 3, false), false)

  const items = [{ id: 1 }, { id: 2 }, { id: 3 }]
  assert.deepEqual(trayFormat.removeNotificationById(items, 2).map(i => i.id), [1, 3])
  assert.equal(items.length, 3)

  assert.equal(trayFormat.hiddenEmptyHint(true, true, 0), true)
  assert.equal(trayFormat.hiddenEmptyHint(false, true, 0), false)
  assert.equal(trayFormat.hiddenEmptyHint(true, false, 0), false)
  assert.equal(trayFormat.hiddenEmptyHint(true, true, 2), false)
  assert.deepEqual(trayFormat.visibleHiddenItems(false, items), [])
  assert.deepEqual(trayFormat.visibleHiddenItems(true, items).length, 3)

  assert.equal(trayFormat.resolveTrayCaption('  焦点项 ', '悬停项'), '焦点项')
  assert.equal(trayFormat.resolveTrayCaption('', '悬停项'), '悬停项')
  assert.equal(trayFormat.resolveTrayCaption('', ''), '')
  assert.equal(trayFormat.systemGlyphName('sys:network'), 'network')
  assert.equal(trayFormat.systemGlyphName('sys:volume'), 'volume')
  assert.equal(trayFormat.systemGlyphName('sys:bluetooth'), 'bluetooth')
  assert.equal(trayFormat.systemGlyphName('tray:v:abc:0'), 'tray')
})

/* ============================ systemBayStore 交互 ============================ */

test('systemBayStore：输入法/托盘/隐藏区/通知快照/未读红点与清除动作', async () => {
  const calls = []
  const handlers = {}
  const storeState = reactive({ ui: { panel: null } })
  const host = {
    isDesktop: true,
    async onImeChanged(handler) { handlers.ime = handler; return () => { handlers.ime = null } },
    async onNotificationsChanged(handler) { handlers.snapshot = handler; return () => { handlers.snapshot = null } },
    async onNotificationToast(handler) { handlers.toast = handler; return () => { handlers.toast = null } },
    async getImeStatus() { return { zh: true, language: 'zh' } },
    async getNotifications() {
      return { access: 'allowed', dnd: false, dndSupported: true, items: [{ id: 1, appId: 'a', appName: '微信', title: 't', body: 'b', createdAt: 1 }] }
    },
    async listTrayItems() {
      return { items: [{ id: 'tray:v:1', name: '微信', icon: '', kind: 'app', hidden: false, tooltip: '' }], cached: false, autoHideTaskbar: false }
    },
    async listHiddenTrayItems(force) {
      calls.push(['listHidden', force])
      return { items: [{ id: 'tray:h:1', name: 'OBS', icon: '', kind: 'app', hidden: true, tooltip: '' }], cached: false, autoHideTaskbar: false }
    },
    async invokeTrayItem(id) { calls.push(['invoke', id]) },
    async toggleIme() { calls.push('toggleIme'); return { zh: false, language: 'en' } },
    async setImeMode(language) { calls.push(['setIme', language]); return { zh: language === 'zh', language } },
    async refreshNotifications() {
      return { access: 'allowed', dnd: true, dndSupported: true, items: [{ id: 2, appId: 'b', appName: '钉钉', title: 't2', body: 'b2', createdAt: 2 }] }
    },
    async getDndStatus() { return { active: true, supported: true } },
    async requestNotificationAccess() {
      calls.push('requestAccess')
      return { access: 'allowed', dnd: false, dndSupported: true, items: [] }
    },
    async openNotificationSettings() { calls.push('openSettings') },
    async openNotification(id) { calls.push(['open', id]) },
    async dismissNotification(id) { calls.push(['dismiss', id]) },
    async clearNotifications() { calls.push('clearAll') },
  }
  const mod = loadTs('../src/features/systemBay/systemBayStore.ts', {
    '@/lib/desktop/desktop': host,
    '@/store': { state: storeState },
    './trayFormat': trayFormat,
  })
  const { systemBay } = mod

  mod.ensureSystemBayReady()
  await settle()
  assert.ok(handlers.ime && handlers.snapshot && handlers.toast)
  assert.deepEqual(systemBay.ime, { zh: true, language: 'zh' })
  assert.equal(systemBay.notifications.items.length, 1)
  assert.equal(systemBay.unread, false)

  // 抽屉关闭时来新通知 → 未读点亮 + 铃铛摆动计数 + 广播气泡事件。
  const toast = { id: 9, appId: 'wx', appName: '微信', title: '新消息', body: '你好', createdAt: Date.now() }
  handlers.toast(toast)
  assert.equal(systemBay.lastToast.id, 9)
  assert.equal(systemBay.toastSeq, 1)
  assert.equal(systemBay.unread, true)
  assert.equal(systemBay.bellPulse, 1)

  // 抽屉已打开时来新通知 → 不点亮未读、不再摆动。
  storeState.ui.panel = 'tray'
  await settle()
  assert.equal(systemBay.unread, false)
  handlers.toast({ ...toast, id: 10 })
  assert.equal(systemBay.unread, false)
  assert.equal(systemBay.bellPulse, 1)
  assert.equal(systemBay.toastSeq, 2)
  storeState.ui.panel = null

  // 快照更新：列表清空清除未读，列表非空保持原未读。
  handlers.toast({ ...toast, id: 11 })
  assert.equal(systemBay.unread, true)
  handlers.snapshot({ access: 'allowed', dnd: false, dndSupported: true, items: [{ id: 1, appId: 'a', appName: '微信', title: 't', body: 'b', createdAt: 1 }] })
  assert.equal(systemBay.unread, true)
  handlers.snapshot({ access: 'allowed', dnd: false, dndSupported: true, items: [] })
  assert.equal(systemBay.unread, false)

  // 托盘枚举与隐藏溢出区按需读取。
  await mod.refreshTray()
  assert.equal(systemBay.trayLoaded, true)
  assert.deepEqual(systemBay.trayItems.map(i => i.name), ['微信'])
  mod.toggleHiddenTray()
  assert.equal(systemBay.hiddenOpen, true)
  await settle()
  assert.deepEqual(calls.filter(c => Array.isArray(c) && c[0] === 'listHidden'), [['listHidden', false]])
  assert.deepEqual(systemBay.hiddenItems.map(i => i.name), ['OBS'])
  mod.toggleHiddenTray()
  assert.equal(systemBay.hiddenOpen, false)

  await mod.invokeTray('tray:v:1')
  assert.deepEqual(calls.filter(c => Array.isArray(c) && c[0] === 'invoke'), [['invoke', 'tray:v:1']])

  // 输入法切换：直接切换、指定语言（同态不重复调用）、事件回推。
  await mod.toggleImeMode()
  assert.deepEqual(systemBay.ime, { zh: false, language: 'en' })
  handlers.ime({ zh: true, language: 'zh' })
  assert.deepEqual(systemBay.ime, { zh: true, language: 'zh' })
  await mod.setImeLanguage('zh')
  assert.equal(calls.filter(c => Array.isArray(c) && c[0] === 'setIme').length, 0)
  await mod.setImeLanguage('en')
  assert.deepEqual(calls.filter(c => Array.isArray(c) && c[0] === 'setIme'), [['setIme', 'en']])
  assert.equal(systemBay.ime.language, 'en')

  // 通知列表刷新、勿扰刷新、授权、设置入口。
  await mod.refreshNotificationList()
  assert.deepEqual(systemBay.notifications.items.map(i => i.id), [2])
  await mod.refreshDnd()
  assert.equal(systemBay.notifications.dnd, true)
  assert.equal(systemBay.notifications.dndSupported, true)
  await mod.requestNotifyAccess()
  assert.deepEqual(systemBay.notifications.items, [])
  mod.openNotifySettings()
  await settle()
  assert.ok(calls.includes('requestAccess'))
  assert.ok(calls.includes('openSettings'))

  // 单条清除 / 打开 / 全部清除：本地乐观移除并调用后端。
  systemBay.notifications = { ...systemBay.notifications, items: [
    { id: 21, appId: 'a', appName: 'A', title: 'a', body: '', createdAt: 1 },
    { id: 22, appId: 'b', appName: 'B', title: 'b', body: '', createdAt: 2 },
    { id: 23, appId: 'c', appName: 'C', title: 'c', body: '', createdAt: 3 },
  ] }
  await mod.dismissNotifyItem(21)
  assert.deepEqual(systemBay.notifications.items.map(i => i.id), [22, 23])
  await mod.openNotifyItem(22)
  assert.deepEqual(systemBay.notifications.items.map(i => i.id), [23])
  systemBay.unread = true
  await mod.clearAllNotifyItems()
  assert.deepEqual(systemBay.notifications.items, [])
  assert.equal(systemBay.unread, false)
  assert.ok(calls.some(c => Array.isArray(c) && c[0] === 'dismiss' && c[1] === 21))
  assert.ok(calls.some(c => Array.isArray(c) && c[0] === 'open' && c[1] === 22))
  assert.ok(calls.includes('clearAll'))
  mod.disposeSystemBay()
})

/* ============================ NoticeBubble 生命周期 ============================ */

test('NoticeBubble：测量上报→显示→4s 自动淡出；悬停暂停、移出 1.5s 收起；连续通知重置计时；点击唤起/清除', async () => {
  const timers = createTimers()
  const calls = []
  let pending = null
  const host = {
    async setNoticeSize(width, height) { calls.push(['size', width, height]) },
    async showNoticeBubble() { calls.push('show') },
    async hideNoticeBubble() { calls.push('hide') },
    async takePendingToast() { calls.push('take'); return pending },
  }
  const bay = reactive({ lastToast: null, toastSeq: 0 })
  const storeMock = {
    systemBay: bay,
    ensureSystemBayReady() { calls.push('ready') },
    async openNotifyItem(id) { calls.push(['open', id]) },
    async dismissNotifyItem(id) { calls.push(['dismiss', id]) },
  }
  const NoticeBubble = compileSfc('../src/features/systemBay/NoticeBubble.vue', 'notice-bubble', {
    '@/lib/desktop/desktop': host,
    './trayFormat': trayFormat,
    './systemBayStore': storeMock,
  }, {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  })
  const root = node('root')
  const nodes = () => descendants(root)
  const app = renderer.createApp({ render: () => h(NoticeBubble) })
  app.mount(root)
  try {
    await settle()
    assert.ok(calls.includes('ready'))
    assert.ok(calls.includes('take'))
    assert.equal(nodes().filter(n => hasClass(n, 'sb-notice-root')).length, 0)
    const show = (id, title) => {
      bay.lastToast = { id, appId: 'wx', appName: '微信', title, body: `正文${id}`, createdAt: Date.now() }
      bay.toastSeq += 1
      return settle()
    }
    const noticeRoot = () => nodes().find(n => hasClass(n, 'sb-notice-root'))
    const card = () => nodes().find(n => hasClass(n, 'sb-notice-card'))

    // 1) 首次通知：测布局宽高（不受首帧 scale(0.985) 导致 getBoundingClientRect 缩水影响）→ 上报 → 显示。
    await show(1, '第一条')
    assert.ok(noticeRoot())
    const sizeCall = calls.find(c => Array.isArray(c) && c[0] === 'size')
    assert.deepEqual(sizeCall, ['size', 360, 87])
    assert.ok(calls.includes('show'))
    assert.ok(textOf(noticeRoot()).includes('微信'))
    assert.ok(textOf(noticeRoot()).includes('第一条'))
    assert.ok(textOf(noticeRoot()).includes('正文1'))
    assert.ok(!classOf(noticeRoot()).includes('is-leaving'))

    // 2) 悬停暂停：3 秒后悬停，再等 10 秒也不收起；移出后 1.5 秒开始淡出，200ms 后隐藏窗口。
    timers.advance(3000)
    card().props.onMouseenter()
    timers.advance(10_000)
    await settle()
    assert.ok(noticeRoot())
    assert.ok(!calls.includes('hide'))
    card().props.onMouseleave()
    timers.advance(1499)
    await settle()
    assert.ok(!classOf(noticeRoot()).includes('is-leaving'))
    timers.advance(1)
    await settle()
    assert.ok(classOf(noticeRoot()).includes('is-leaving'))
    assert.ok(!calls.includes('hide'))
    timers.advance(200)
    await settle()
    assert.equal(calls.filter(c => c === 'hide').length, 1)
    assert.equal(noticeRoot(), undefined)

    // 3) 连续新通知：直接更新内容并重置 4 秒计时，不提前收起。
    await show(2, '第二条')
    timers.advance(3000)
    await show(3, '第三条')
    assert.ok(textOf(noticeRoot()).includes('第三条'))
    assert.ok(!textOf(noticeRoot()).includes('第二条'))
    timers.advance(3999)
    await settle()
    assert.ok(!classOf(noticeRoot()).includes('is-leaving'))
    timers.advance(1)
    await settle()
    assert.ok(classOf(noticeRoot()).includes('is-leaving'))
    timers.advance(200)
    await settle()
    assert.equal(noticeRoot(), undefined)

    // 4) 点击整卡：唤起应用并双端清除，立即隐藏。
    await show(4, '第四条')
    const hideBefore = calls.filter(c => c === 'hide').length
    card().props.onClick()
    await settle()
    assert.ok(calls.some(c => Array.isArray(c) && c[0] === 'open' && c[1] === 4))
    assert.equal(calls.filter(c => c === 'hide').length, hideBefore + 1)
    assert.equal(noticeRoot(), undefined)
    timers.advance(5000)
    await settle()
    assert.equal(calls.filter(c => c === 'hide').length, hideBefore + 1, '点击后不应再触发二次隐藏')

    // 5) 点击 ×：单条清除并立即隐藏。
    await show(5, '第五条')
    const closeBtn = nodes().find(n => hasClass(n, 'sb-notice-close'))
    closeBtn.props.onClick({ stopPropagation() {} })
    await settle()
    assert.ok(calls.some(c => Array.isArray(c) && c[0] === 'dismiss' && c[1] === 5))
    assert.equal(noticeRoot(), undefined)
  } finally {
    app.unmount()
  }

  // 6) 挂载时 take_pending_toast 竞态兜底：待弹通知直接呈现。
  pending = { id: 6, appId: 'ding', appName: '钉钉', title: '待弹通知', body: '', createdAt: Date.now() }
  const root2 = node('root')
  const app2 = renderer.createApp({ render: () => h(NoticeBubble) })
  app2.mount(root2)
  try {
    await settle()
    const presented = descendants(root2).find(n => hasClass(n, 'sb-notice-root'))
    assert.ok(presented)
    assert.ok(textOf(presented).includes('待弹通知'))
    timers.advance(4000)
    await settle()
    assert.ok(classOf(descendants(root2).find(n => hasClass(n, 'sb-notice-root'))).includes('is-leaving'))
    timers.advance(200)
    await settle()
    assert.equal(descendants(root2).find(n => hasClass(n, 'sb-notice-root')), undefined)
  } finally {
    app2.unmount()
  }
})

/* ============================ TrayDrawer 交互 ============================ */

test('TrayDrawer：时间/输入法/托盘网格/标题行提示/隐藏区/勿扰提示/授权/通知卡片与清除/Esc 与外部点击', async () => {
  const calls = []
  const timers = createTimers()
  const winListeners = {}
  const docListeners = {}
  const windowMock = {
    addEventListener(type, handler) { winListeners[type] = handler },
    removeEventListener(type, handler) { if (winListeners[type] === handler) delete winListeners[type] },
  }
  const documentMock = {
    addEventListener(type, handler) { docListeners[type] = handler },
    removeEventListener(type, handler) { if (docListeners[type] === handler) delete docListeners[type] },
  }
  const bay = reactive({
    clockText: '09:41',
    clockDate: '12月16日 星期三',
    ime: { zh: true, language: 'zh' },
    trayItems: [
      { id: 'tray:v:1', name: '微信', icon: 'data:image/png;base64,AA', kind: 'app', hidden: false, tooltip: '微信' },
      { id: 'tray:v:2', name: 'Clash Verge', icon: '', kind: 'app', hidden: false, tooltip: '' },
      { id: 'sys:network', name: '网络', icon: '', kind: 'system', hidden: false, tooltip: '' },
    ],
    trayLoaded: true,
    trayLoading: false,
    trayCached: false,
    trayAutoHideTaskbar: false,
    hiddenItems: [{ id: 'tray:h:1', name: 'OBS', icon: '', kind: 'app', hidden: true, tooltip: '' }],
    hiddenLoaded: true,
    hiddenLoading: false,
    hiddenOpen: false,
    hiddenCached: false,
    hiddenAutoHideTaskbar: false,
    notifications: {
      access: 'allowed',
      dnd: false,
      dndSupported: true,
      items: [
        { id: 11, appId: 'wx', appName: '微信', title: '新消息', body: '你好呀', createdAt: Date.now() - 120_000 },
        { id: 12, appId: 'ding', appName: '钉钉', title: '会议提醒', body: '10 点开会', createdAt: Date.now() - 10_000 },
      ],
    },
    unread: true,
    bellPulse: 2,
    lastToast: null,
    toastSeq: 0,
  })
  const storeMock = { closePanel() { calls.push('close') }, state: reactive({ ui: { panel: 'tray' } }) }
  const bayMock = {
    systemBay: bay,
    ensureSystemBayReady() { calls.push('ready') },
    refreshTray() { calls.push('refreshTray') },
    refreshNotificationList() { calls.push('refreshNotifications') },
    refreshDnd() { calls.push('refreshDnd') },
    toggleHiddenTray() { bay.hiddenOpen = !bay.hiddenOpen; calls.push(['toggleHidden', bay.hiddenOpen]) },
    invokeTray(id) { calls.push(['invoke', id]) },
    openTrayContextMenu(id) { calls.push(['contextMenu', id]) },
    openNotifyItem(id) { calls.push(['open', id]) },
    dismissNotifyItem(id) { calls.push(['dismiss', id]) },
    clearAllNotifyItems() { calls.push('clearAll') },
    requestNotifyAccess() { calls.push('requestAccess') },
    openNotifySettings() { calls.push('openSettings') },
    setImeLanguage(lang) { calls.push(['ime', lang]) },
  }
  const TrayDrawer = compileSfc('../src/features/systemBay/TrayDrawer.vue', 'tray-drawer', {
    '@/store': storeMock,
    '@/lib/desktop/desktop': {},
    './trayFormat': trayFormat,
    './systemBayStore': bayMock,
  }, {
    window: windowMock,
    document: documentMock,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  })
  const root = node('root')
  const nodes = () => descendants(root)
  const findText = text => nodes().find(n => n.text === text)
  const byClass = name => nodes().filter(n => hasClass(n, name))
  const app = renderer.createApp({ render: () => h(TrayDrawer) })
  app.mount(root)
  try {
    await settle()
    assert.ok(calls.includes('ready'))
    assert.ok(calls.includes('refreshTray'))
    assert.ok(calls.includes('refreshNotifications'))
    assert.ok(calls.includes('refreshDnd'))

    // 顶区：大号时间 / 日期 / 中英切换。
    assert.ok(findText('09:41'))
    assert.ok(findText('12月16日 星期三'))
    const imeOpts = byClass('sb-ime-opt')
    assert.equal(imeOpts.length, 2)
    assert.ok(classOf(imeOpts[0]).includes('active'))
    imeOpts[1].props.onClick()
    assert.deepEqual(calls.find(c => Array.isArray(c) && c[0] === 'ime'), ['ime', 'en'])

    // 托盘网格：真实图标优先，无图标用首字/系统矢量图标；不在图标上挂 title，不产生 ::after 浮层标记。
    const tiles = () => nodes().filter(n => hasClass(n, 'sb-tile'))
    assert.equal(tiles().length, 3)
    assert.equal(byClass('sb-app-icon').length, 1)
    assert.ok(nodes().every(n => n.props.title === undefined))
    const texts = nodes().map(n => n.text).filter(Boolean)
    assert.ok(texts.includes('CL'))
    assert.equal(byClass('sb-glyph').length, 2, '无图标项用首字/系统矢量图标兜底')
    const glyphSvgs = byClass('sb-glyph').flatMap(descendants).filter(n => n.type === 'svg' && n.props.innerHTML)
    assert.equal(glyphSvgs.length, 1, '系统项使用内置矢量图标')

    // 悬停 / 键盘聚焦仅在「托盘」右侧固定标题行显示完整名称。
    const caption = () => {
      const host = byClass('sb-tray-caption')[0]
      return host ? textOf(host) : ''
    }
    assert.equal(caption(), '')
    tiles()[0].props.onMouseenter()
    await settle()
    assert.equal(caption(), '微信')
    tiles()[0].props.onMouseleave()
    await settle()
    assert.equal(caption(), '')
    tiles()[1].props.onFocus()
    await settle()
    assert.equal(caption(), 'Clash Verge')
    tiles()[1].props.onBlur()
    await settle()
    assert.equal(caption(), '')

    // 点击托盘项调用 invoke_tray_item；右键先关闭抽屉再延迟呼出原生右键菜单；⋯ 展开 / 收起隐藏溢出区。
    tiles()[2].props.onClick()
    assert.deepEqual(calls.find(c => Array.isArray(c) && c[0] === 'invoke'), ['invoke', 'sys:network'])
    let ctxPrevented = false
    const closeBeforeCtx = calls.filter(c => c === 'close').length
    tiles()[0].props.onContextmenu({ preventDefault() { ctxPrevented = true } })
    assert.equal(ctxPrevented, true, '右键托盘图标必须阻止默认浏览器菜单')
    assert.equal(calls.filter(c => c === 'close').length, closeBeforeCtx + 1, '右键先关闭置顶抽屉让出焦点')
    assert.equal(calls.filter(c => Array.isArray(c) && c[0] === 'contextMenu').length, 0, '40ms 焦点让出等待之前不立即发送右键')
    timers.advance(40)
    assert.deepEqual(calls.find(c => Array.isArray(c) && c[0] === 'contextMenu'), ['contextMenu', 'tray:v:1'])

    byClass('sb-more-btn')[0].props.onClick()
    await settle()
    assert.deepEqual(calls.find(c => Array.isArray(c) && c[0] === 'toggleHidden'), ['toggleHidden', true])
    const hiddenTiles = nodes().filter(n => hasClass(n, 'sb-tile-sm'))
    assert.equal(hiddenTiles.length, 1)
    assert.ok(classOf(byClass('sb-hidden-wrap')[0]).includes('open'))
    hiddenTiles[0].props.onContextmenu({ preventDefault() {} })
    timers.advance(40)
    assert.deepEqual(
      calls.filter(c => Array.isArray(c) && c[0] === 'contextMenu'),
      [['contextMenu', 'tray:v:1'], ['contextMenu', 'tray:h:1']],
      '隐藏溢出区托盘项同样支持右键原生菜单'
    )
    byClass('sb-more-btn')[0].props.onClick()
    await settle()

    // 未开勿扰：极简一行提示 + 去开启；开启勿扰后提示消失。
    const dndRow = () => nodes().find(n => (n.text || '').includes('未开勿扰'))
    assert.ok(dndRow())
    assert.ok(byClass('sb-inline-row').some(row => textOf(row).includes('去开启')))
    byClass('sb-inline-action').find(btn => textOf(btn) === '去开启').props.onClick()
    assert.ok(calls.includes('openSettings'))
    bay.notifications = { ...bay.notifications, dnd: true }
    await settle()
    assert.equal(dndRow(), undefined)
    bay.notifications = { ...bay.notifications, dndSupported: false }
    await settle()
    assert.equal(dndRow(), undefined, '系统不支持勿扰检测时不显示提示')
    bay.notifications = { ...bay.notifications, dnd: false, dndSupported: true }
    await settle()

    // 通知卡片列表：应用名、标题、正文、相对时间、单条 × 与整卡点击。
    const noteCards = () => byClass('sb-note')
    assert.equal(noteCards().length, 2)
    assert.ok(textOf(noteCards()[0]).includes('微信'))
    assert.ok(textOf(noteCards()[0]).includes('新消息'))
    assert.ok(textOf(noteCards()[0]).includes('2分钟前'))
    assert.ok(textOf(noteCards()[1]).includes('刚刚'))
    noteCards()[0].props.onClick()
    assert.deepEqual(calls.find(c => Array.isArray(c) && c[0] === 'open'), ['open', 11])
    const closeBtn = byClass('sb-note-close')[1]
    closeBtn.props.onClick({ stopPropagation() {} })
    assert.deepEqual(calls.find(c => Array.isArray(c) && c[0] === 'dismiss'), ['dismiss', 12])
    const clearBtn = byClass('sb-clear-all')[0]
    assert.equal(clearBtn.props.disabled, false)
    clearBtn.props.onClick()
    assert.ok(calls.includes('clearAll'))

    // 未授权：仅显示一行授权按钮，不显示勿扰提示。
    bay.notifications = { access: 'unspecified', dnd: false, dndSupported: true, items: [] }
    await settle()
    assert.ok(nodes().some(n => n.text === '尚未授权读取系统通知'))
    const authBtn = byClass('sb-inline-action').find(btn => textOf(btn) === '允许读取系统通知')
    assert.ok(authBtn)
    authBtn.props.onClick()
    assert.ok(calls.includes('requestAccess'))
    assert.equal(byClass('sb-tray-caption').length, 1)

    // Esc 与点击抽屉外部关闭（前文右键测试已调用 2 次 close）。
    const closeBeforeDismiss = calls.filter(c => c === 'close').length
    assert.ok(typeof winListeners.keydown === 'function')
    winListeners.keydown({ key: 'Escape', preventDefault() {} })
    assert.equal(calls.filter(c => c === 'close').length, closeBeforeDismiss + 1)
    assert.ok(typeof docListeners.pointerdown === 'function')
    docListeners.pointerdown({ target: {} })
    assert.equal(calls.filter(c => c === 'close').length, closeBeforeDismiss + 2)
    // 点击抽屉内部不关闭。
    docListeners.pointerdown({ target: byClass('sb-drawer')[0] })
    assert.equal(calls.filter(c => c === 'close').length, closeBeforeDismiss + 2)
  } finally {
    app.unmount()
  }
  // 卸载后清理监听与计时器。
  assert.equal(winListeners.keydown, undefined)
  assert.equal(docListeners.pointerdown, undefined)
})

/* ============================ systemBayStore 初始化顺序 / 系统舱门控 ============================ */

test('systemBayStore：ensureSystemBayReady 先注册 toast 监听再 resolve；关闭系统舱后不再触发气泡与未读（P1-5/P1-3）', async () => {
  const order = []
  let toastHandler = null
  const storeState = reactive({ ui: { panel: null, showSystemBay: true } })
  const host = {
    isDesktop: true,
    async onImeChanged() { order.push('ime'); return () => {} },
    async onNotificationsChanged() { order.push('snapshot'); return () => {} },
    async onNotificationToast(handler) {
      await new Promise(resolve => setImmediate(resolve))
      toastHandler = handler
      order.push('toast')
      return () => { toastHandler = null }
    },
    async getImeStatus() { return { zh: true, language: 'zh' } },
    async getNotifications() { return { access: 'allowed', dnd: false, dndSupported: true, items: [] } },
  }
  const mod = loadTs('../src/features/systemBay/systemBayStore.ts', {
    '@/lib/desktop/desktop': host,
    '@/store': { state: storeState },
    './trayFormat': trayFormat,
  })
  const ready = mod.ensureSystemBayReady()
  assert.ok(ready && typeof ready.then === 'function', 'ensureSystemBayReady 必须返回 Promise')
  assert.equal(toastHandler, null, 'resolve 之前尚未完成注册')
  await ready
  assert.ok(order.includes('toast'), 'toast 监听注册完成后 Promise 才 resolve')
  assert.ok(toastHandler, 'resolve 时 notification-toast 监听已就绪，随后 takePendingToast 不会漏弹')
  assert.equal(mod.systemBay.showSystemBay, true)

  toastHandler({ id: 1, appId: 'a', appName: '微信', title: 't', body: 'b', createdAt: 1 })
  assert.equal(mod.systemBay.toastSeq, 1)
  assert.equal(mod.systemBay.unread, true)
  assert.equal(mod.systemBay.bellPulse, 1)

  storeState.ui.showSystemBay = false
  await settle()
  assert.equal(mod.systemBay.showSystemBay, false)
  toastHandler({ id: 2, appId: 'a', appName: '微信', title: 't2', body: 'b', createdAt: 2 })
  assert.equal(mod.systemBay.toastSeq, 1, '关闭系统舱后不再广播气泡事件')
  assert.equal(mod.systemBay.bellPulse, 1)

  storeState.ui.showSystemBay = true
  await settle()
  toastHandler({ id: 3, appId: 'a', appName: '微信', title: 't3', body: 'b', createdAt: 3 })
  assert.equal(mod.systemBay.toastSeq, 2)
  mod.disposeSystemBay()
})

/* ============================ IslandCapsuleBar 渲染（P0-6） ============================ */

test('IslandCapsuleBar：右侧 3 紧凑图标（中/英 + 托盘 + 铃铛）、左侧时钟悬停隔离与关遥测保底显示', async () => {
  const bayState = reactive({
    bellPulse: 0,
    clockText: '09:41',
    ime: { zh: true, language: 'zh' },
    unread: false,
  })
  const storeState = reactive({ settings: { theme: 'midnight' }, ui: { showSystemBay: true, panel: null, islandReducedMotion: false } })
  const Null = { name: 'Null', render() { return null } }
  let drawerToggles = 0
  const bayMock = {
    ensureSystemBayReady() {},
    systemBay: bayState,
    toggleImeMode() {},
  }
  const storeMock = { state: storeState, toggleTrayDrawer() { drawerToggles += 1 } }
  const Bar = compileSfc('../src/features/island/components/IslandCapsuleBar.vue', 'island-capsule-bar', {
    '@/components/GsapPresence.vue': { default: Null },
    '@/components/Icon.vue': { default: Null },
    '@/lib/gsapMotion': { vGsapPress: {} },
    '@/lib/themeMotion': { activeThemeMode: { value: '' } },
    '@/store': storeMock,
    '../CapsuleMorphGlyph.vue': { default: Null },
    '../OrcaAccountRing.vue': { default: Null },
    '../TelemetryCapsuleReadout.vue': { default: Null },
    '../telemetryReadout': loadTs('../src/features/island/telemetryReadout.ts'),
    '../edgeProgress': { resolveEdgeProgressTheme: () => 'midnight' },
    './MorphIconSwap.vue': { default: Null },
    './OdometerText.vue': { default: Null },
    './PeripheralBatteryChip.vue': { default: Null },
    '@/features/systemBay/systemBayStore': bayMock,
  })
  const baseProps = (overrides = {}) => ({
    expanded: false,
    revealed: true,
    telemetry: false,
    variant: 'standard',
    motionReduced: false,
    liquidChargeActive: false,
    capsuleReceipt: null,
    hasExpandedReceipt: false,
    isNoticeStatus: false,
    capsuleStatus: { kind: 'idle', text: '就绪', tooltip: '', ariaText: '就绪' },
    blockingApprovalTitle: null,
    clockText: '',
    systemBay: true,
    telemetryReadout: null,
    telemetryStyle: 'text',
    questionPromptCount: 0,
    activePulseBanner: null,
    silentPulseBadge: null,
    runTaskStage: 'idle',
    runProgress: null,
    runPercentText: '',
    neonSign: '',
    showOrcaAccountRing: false,
    orcaAccountCardOpen: false,
    activeOrcaAccount: null,
    standbyOrcaAccount: null,
    switchingOrcaAccountId: null,
    capsuleBadges: [],
    showQuickOcr: false,
    quickOcrClip: null,
    showQuickCode: false,
    quickMailCode: null,
    copyingQuickCode: false,
    pillTransition: { duration: 0.2, ease: 'power2.out' },
    bindCapsuleTextEl() {},
    bindCapsuleStatusLabelEl() {},
    bindQuickCodeTextEl() {},
    livingReceipt: null,
    capsuleWidth: 352,
    ...overrides,
  })
  // 1) 开启系统舱：右侧渲染 .sb-divider + .sb-bay（中英 / 托盘 / 铃铛 3 钮），左侧时钟可点且悬停隔离，关闭或卸载时不残留悬停锁。
  const root = node('root')
  const telemetryProps = { capsuleStatus: { kind: 'telemetry', text: '', tooltip: '', ariaText: '' }, telemetryReadout: { metricCount: 1 }, telemetry: true }
  let bayHoverEnter = 0
  let bayHoverLeave = 0
  const barProps = reactive(baseProps({
    ...telemetryProps,
    systemBay: true,
    clockText: '09:41',
    onSystemBayHoverEnter: () => { bayHoverEnter += 1 },
    onSystemBayHoverLeave: () => { bayHoverLeave += 1 },
  }))
  const app = renderer.createApp({ render: () => h(Bar, barProps) })
  app.mount(root)
  try {
    await settle()
    const nodes = () => descendants(root)
    const sbBay = nodes().find(n => hasClass(n, 'sb-bay'))
    assert.ok(sbBay)
    assert.equal(nodes().filter(n => hasClass(n, 'sb-bay')).length, 1)
    assert.equal(nodes().filter(n => hasClass(n, 'sb-divider')).length, 1)
    assert.equal(nodes().find(n => hasClass(n, 'sb-ime')) !== undefined, true)
    const sbTray = nodes().find(n => hasClass(n, 'sb-tray'))
    assert.ok(sbTray, '右侧系统舱必须包含托盘图标按钮 .sb-tray')
    assert.equal(nodes().find(n => hasClass(n, 'sb-bell')) !== undefined, true)
    const clock = nodes().find(n => hasClass(n, 'capsule-pinned-clock'))
    assert.ok(clock && hasClass(clock, 'is-clickable'), '开启系统舱时左侧时钟可点击打开抽屉')
    assert.equal(textOf(clock), '09:41')

    // 点击托盘按钮与左侧时钟均触发 toggleTrayDrawer
    sbTray.props.onClick({ stopPropagation() {} })
    clock.props.onClick({ stopPropagation() {} })
    assert.equal(drawerToggles, 2)

    // 悬停左侧时钟同样触发悬停隔离，移开后释放
    clock.props.onPointerenter({ stopPropagation() {} })
    assert.equal(bayHoverEnter, 1)
    clock.props.onPointerleave({ stopPropagation() {} })
    assert.equal(bayHoverLeave, 1)

    // 悬停系统舱进入与离开：正确发出隔离事件
    sbBay.props.onPointerenter()
    assert.equal(bayHoverEnter, 2)
    sbBay.props.onPointerleave()
    assert.equal(bayHoverLeave, 2)

    // 停留在系统舱期间 systemBay 切为 false，必须自动补发 Leave 复位悬停占锁
    sbBay.props.onPointerenter()
    assert.equal(bayHoverEnter, 3)
    barProps.systemBay = false
    await settle()
    assert.equal(bayHoverLeave, 3, 'systemBay 变为 false 时不得残留 hoveringQuickAction=true')

    // 关遥测（idle 就绪态）下时钟依然保留显示，绝不丢失时间
    barProps.systemBay = true
    barProps.telemetry = false
    barProps.telemetryReadout = null
    barProps.capsuleStatus = { kind: 'idle', text: '就绪', tooltip: '', ariaText: '就绪' }
    await settle()
    const idleClock = nodes().find(n => hasClass(n, 'capsule-pinned-clock'))
    assert.ok(idleClock && textOf(idleClock) === '09:41', '关闭遥测时左侧时钟不得消失')
    assert.ok(textOf(root).includes('就绪'))

    // 停留在左侧时钟期间直接卸载组件，同样必须自动补发 Leave 复位
    idleClock.props.onPointerenter({ stopPropagation() {} })
    assert.equal(bayHoverEnter, 4)
  } finally {
    app.unmount()
  }
  assert.equal(bayHoverLeave, 4, '组件卸载时不得残留 hoveringQuickAction=true')
  // 2) 关闭系统舱（showSystemBay=false）：.sb-bay / .sb-divider 完全卸载，左侧原时间保留显示且不带 is-clickable。
  const root2 = node('root')
  const app2 = renderer.createApp({ render: () => h(Bar, baseProps({ ...telemetryProps, systemBay: false, clockText: '09:41' })) })
  app2.mount(root2)
  try {
    await settle()
    const nodes = () => descendants(root2)
    assert.equal(nodes().filter(n => hasClass(n, 'sb-bay')).length, 0, '关闭系统舱后 .sb-bay 必须完全卸载')
    assert.equal(nodes().filter(n => hasClass(n, 'sb-divider')).length, 0)
    assert.equal(nodes().filter(n => hasClass(n, 'sb-tray')).length, 0)
    const clock = nodes().find(n => hasClass(n, 'capsule-pinned-clock'))
    assert.ok(clock, '关闭系统舱后恢复左侧原时间')
    assert.equal(hasClass(clock, 'is-clickable'), false, '关闭系统舱后左侧时钟不抢占点击')
    assert.equal(textOf(clock), '09:41')
  } finally {
    app2.unmount()
  }
})

/* ============================ 源码契约回归 ============================ */

test('源码红线：系统舱组件不叠加 ::after 浮层 Tooltip、不写重复 title；设置页为极简开关', () => {
  const drawer = read('../src/features/systemBay/TrayDrawer.vue')
  const drawerStyle = drawer.slice(drawer.indexOf('<style'))
  const drawerTemplate = drawer.slice(drawer.indexOf('<template>'), drawer.indexOf('</template>'))
  assert.ok(!/::after/.test(drawerStyle), '托盘图标严禁叠加 ::after 浮层 Tooltip')
  assert.ok(!/\s:title=|\stitle="/.test(drawerTemplate), '托盘项不得使用重复 title 属性')
  const bar = read('../src/features/island/components/IslandCapsuleBar.vue')
  assert.ok(bar.includes('sb-bell') && bar.includes('has-unread') && bar.includes('sb-ime') && bar.includes('sb-tray'))
  assert.ok(bar.includes('toggleTrayDrawer') && bar.includes('toggleImeMode'))
  // 变量名不再遮蔽：store 别名 systemBayState，prop systemBay 保持布尔。
  assert.ok(bar.includes('systemBay as systemBayState'))
  assert.ok(!/\bsystemBay\.(clockText|ime|unread)\b/.test(bar), 'store 访问必须走 systemBayState，禁止与 prop 同名遮蔽')
  assert.ok(bar.includes('--sb-bay-w') && bar.includes('--sb-bay-scale'), '系统舱宽度/内部尺寸必须随 scale 缩放')
  assert.ok(bar.includes('onCapsuleMouseDown') && bar.includes('onCapsuleContextMenu'), '右键不得给左半胶囊留下焦点框')
  const settings = read('../src/features/settings/DesktopFeatures.vue')
  const settingsTpl = settings.slice(settings.indexOf('<template>'), settings.lastIndexOf('</template>'))
  assert.ok(settingsTpl.includes('<span class="set-label">一体式系统舱</span>'), '设置页模板必须渲染「一体式系统舱」标签（不能只出现在注释里）')
  assert.ok(/<MotionSwitch\s+:checked="state\.ui\.showSystemBay !== false"\s+label="一体式系统舱"\s+@toggle="onToggleSystemBay"\s*\/>/.test(settingsTpl), '设置页模板必须真实渲染绑定 showSystemBay 的开关控件')
  assert.ok(!/<input[^>]*type="search"/.test(settingsTpl), '设置页严禁搜索框')
  const layout = read('../src/features/island/composables/useIslandLayout.ts')
  assert.ok(layout.includes('systemBayLockedWidth'))
  assert.ok(layout.includes("'--sb-bay-w'") && layout.includes("'--sb-bay-scale'"))
  const main = read('../src/main.ts')
  assert.ok(main.includes("case 'notice'") && main.includes('NoticeWindow.vue'))
  assert.ok(main.includes("shell === 'notice'"), 'notice 壳必须走轻量初始化，不阻塞全量 bootstrap')
  const pop = read('../src/windows/PopWindow.vue')
  assert.ok(pop.includes('ResizeObserver') && pop.includes('disconnect()'), 'PopWindow 必须随内容尺寸变化自动上报高度')
  assert.ok(/let\s+disposed\s*=\s*false[\s\S]*subscribeHostEvents\(\)[\s\S]*if\s*\(disposed\)/.test(pop), 'PopWindow 必须具备 subscribeHostEvents 异步返回时的 disposed 卸载守卫')
  const noticeSrc = read('../src/features/systemBay/NoticeBubble.vue')
  assert.ok(!noticeSrc.includes('--sb-panel') && !noticeSrc.includes('--sb-muted'), '通知气泡不得引用未定义变量')
  assert.ok(noticeSrc.includes('presentSeq'), '通知气泡 present 必须有单调序号守卫')
  assert.ok(noticeSrc.includes('await ensureSystemBayReady()'), '必须先 await 监听注册再取待弹通知')
  assert.ok(noticeSrc.includes('offsetWidth') && noticeSrc.includes('offsetHeight'), 'NoticeBubble 上报尺寸必须优先采用不受入场 scale 影响的 offsetWidth/offsetHeight')
  const storeSrc = read('../src/store.ts')
  assert.ok(!storeSrc.includes('restoreDefaultPopAnchor') && !storeSrc.includes("setPopAnchor('end'"), '前端不得并发发 set_pop_anchor，锚点由 Rust 状态机收口')
  const css = read('../src/styles/system-bay.css')
  for (const theme of ['midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink']) {
    assert.ok(css.includes(`data-theme='${theme}'`) || css.includes(`data-theme="${theme}"`), `缺少主题 ${theme} 的系统舱变量`)
  }
  assert.ok(css.includes("data-theme='ink'][data-ink-tone='dark'"), '墨融暗色预设缺少亮色系统舱令牌')
  assert.ok(css.includes("data-crystal-backdrop-tone='dark'"), '流晶暗底缺少亮冰蓝印章令牌')
  const crystalDarkRule = css.slice(css.indexOf("data-crystal-backdrop-tone='dark'"))
  assert.ok(crystalDarkRule.includes('--sb-tile-hover') && crystalDarkRule.includes('--sb-dot-ring'), '流晶暗底必须补齐 --sb-tile-hover 与 --sb-dot-ring')
  assert.ok(bar.includes('systemBayHoverEnter') && bar.includes('systemBayHoverLeave'), 'IslandCapsuleBar 必须声明系统舱悬停隔离事件')
  const islandEntry = read('../src/features/island/IslandEntry.vue')
  assert.ok(
    islandEntry.includes('@system-bay-hover-enter="hoveringQuickAction = true; interaction.cancelHover()"') &&
    islandEntry.includes('@system-bay-hover-leave="hoveringQuickAction = false;'),
    'IslandEntry 必须将系统舱悬停事件接入 hoveringQuickAction 隔离'
  )
})

test('系统舱抽屉与主岛悬停展开互斥：点击当帧取消计时器，抽屉打开期间鼠标移动/点击/重入全部被阻断', () => {
  const policy = loadTs('../src/features/island/composables/trayDrawerHover.ts')
  // 纯策略行为级验证：抽屉打开/在途期间阻断；关闭抽屉后指针仍在胶囊上时补排悬停展开。
  assert.equal(policy.trayBlocksHover('tray', false), true)
  assert.equal(policy.trayBlocksHover(null, true), true)
  assert.equal(policy.trayBlocksHover(null, false), false)
  assert.equal(policy.shouldRecordReenterAfterClose(true), false, '抽屉阻断期间不得记下收起后重入')
  assert.equal(policy.shouldRecordReenterAfterClose(false), true)
  const collapseBase = { hostExpanded: false, hovering: true, reenterAfterClose: true, hoveringQuickAction: false, trayBlocked: false }
  assert.equal(policy.shouldReopenAfterHostCollapse(collapseBase), true)
  assert.equal(policy.shouldReopenAfterHostCollapse({ ...collapseBase, trayBlocked: true }), false, '面板切换为 tray 后迟到的 hostExpanded=false 不得重开主岛')
  assert.equal(policy.shouldReopenAfterHostCollapse({ ...collapseBase, hostExpanded: true }), false)
  assert.equal(policy.shouldReopenAfterHostCollapse({ ...collapseBase, hovering: false }), false)
  assert.equal(policy.shouldReopenAfterHostCollapse({ ...collapseBase, reenterAfterClose: false }), false)
  assert.equal(policy.shouldReopenAfterHostCollapse({ ...collapseBase, hoveringQuickAction: true }), false)
  const closeBase = { prevPanel: 'tray', panel: null, hovering: true, hostExpanded: false, hoveringQuickAction: false, trayBlocked: false }
  assert.equal(policy.shouldRescheduleHoverAfterTrayClose(closeBase), true, '指针回到左侧主胶囊且抽屉关闭时允许补排悬停展开')
  assert.equal(policy.shouldRescheduleHoverAfterTrayClose({ ...closeBase, hoveringQuickAction: true }), false, '指针停在系统舱铃铛上再次点击关闭抽屉时不得 320ms 后突然弹出主岛')
  assert.equal(policy.shouldRescheduleHoverAfterTrayClose({ ...closeBase, hovering: false }), false)
  assert.equal(policy.shouldRescheduleHoverAfterTrayClose({ ...closeBase, hostExpanded: true }), false)
  assert.equal(policy.shouldRescheduleHoverAfterTrayClose({ ...closeBase, panel: 'clipboard' }), false)
  assert.equal(policy.shouldRescheduleHoverAfterTrayClose({ ...closeBase, prevPanel: null }), false)
  assert.equal(policy.shouldRescheduleHoverAfterTrayClose({ ...closeBase, trayBlocked: true }), false)

  const store = read('../src/store.ts')
  assert.match(store, /export const trayDrawerOpening = ref\(false\)/)
  assert.match(store, /function clearTrayDrawerOpening\(\): void \{/)
  const openStart = store.indexOf('export async function openTrayDrawer')
  const openEnd = store.indexOf('\n}', openStart)
  const openFn = store.slice(openStart, openEnd)
  const flagAt = openFn.indexOf('trayDrawerOpening.value = true')
  const awaitAt = openFn.indexOf('await requestPanel')
  assert.ok(flagAt >= 0 && awaitAt > flagAt, 'openTrayDrawer 必须在 await requestPanel 之前同步置位 trayDrawerOpening')
  assert.ok(openFn.includes('trayDrawerOpeningTimer = setTimeout'), '必须有兜底超时释放阻断')
  assert.ok(openFn.includes('clearTrayDrawerOpening()'), '无论成功失败都必须清理在途阻断')
  assert.ok(openFn.includes('next?.panel'), 'openTrayDrawer 必须检查 requestPanel 返回的后端面板快照以及时释放吞请求分支')
  const panelWatch = store.slice(store.indexOf('watch(() => state.ui.panel'))
  assert.ok(panelWatch.slice(0, 500).includes("if (panel === 'tray') clearTrayDrawerOpening()"), '面板切换为 tray 后必须清理在途标记')
  const interaction = read('../src/features/island/composables/useIslandInteraction.ts')
  assert.match(interaction, /trayDrawerOpening[\s\S]*from '@\/store'/, '交互 composable 必须引入同步标记')
  const helper = interaction.match(/function trayDrawerBlocksHover\(\): boolean \{[\s\S]*?\n  \}/)
  assert.ok(helper && helper[0].includes('trayBlocksHover(state.ui.panel, trayDrawerOpening.value)'), '阻断条件必须同时覆盖面板状态与同步在途标记')
  const schedule = interaction.match(/function scheduleHoverOpen\(\): void \{[\s\S]*?\n  \}/)
  assert.ok(schedule, 'scheduleHoverOpen 必须存在')
  assert.ok(schedule[0].includes('if (trayDrawerBlocksHover() ||'), '排程入口必须先检查抽屉阻断')
  assert.ok(schedule[0].includes('if (!trayDrawerBlocksHover() && !dropZoneMorphActive'), '320ms 计时器到点回调必须再次检查抽屉阻断')
  const enter = interaction.match(/function enter\(event\?: MouseEvent\): void \{[\s\S]*?\n  \}/)
  assert.ok(enter && enter[0].includes('if (!trayDrawerBlocksHover() && !hostExpanded.value'), '鼠标重新进入路径必须检查抽屉阻断')
  assert.ok(enter && enter[0].includes('shouldRecordReenterAfterClose(trayDrawerBlocksHover())'), '收起提交后的重入标记必须受抽屉阻断约束')
  assert.ok(/const shouldReopen = shouldReopenAfterHostCollapse\(\{[\s\S]*?trayBlocked: trayDrawerBlocksHover\(\)[\s\S]*?\}\)/.test(interaction), 'hostExpanded 收起后的重开判断必须接入抽屉阻断策略')
  const move = interaction.match(/function trackPointerSpeed\(event: PointerEvent\): void \{[\s\S]*?\n  \}/)
  assert.ok(move && move[0].includes('!hostExpanded.value && !trayDrawerBlocksHover()'), '鼠标移动路径必须检查抽屉阻断')
  assert.ok(/watch\(trayDrawerOpening,[\s\S]*?cancelHover\(\)[\s\S]*?flush: 'sync'/.test(interaction), '同步标记置位时必须同步取消悬停计时器')
  assert.ok(/watch\(\(\) => state\.ui\.panel,[\s\S]*?cancelHover\(\)[\s\S]*?shouldRescheduleHoverAfterTrayClose\(\{[\s\S]*?hoveringQuickAction:\s*hoveringQuickAction\.value[\s\S]*?\}\)[\s\S]*?flush: 'sync'/.test(interaction), '面板切换时必须同步取消悬停计时器，并在抽屉关闭且非系统舱悬停时补排悬停展开')

  // P1-New：系统舱抽屉打开/在途期间必须暂停方案 A 光标避让并归零偏移
  const cursorDodgeApi = loadTs('../src/features/island/cursorDodge.ts')
  const isTrayModalOpen = (panel, opening) => panel === 'tray' || opening
  assert.equal(cursorDodgeApi.shouldEnableCursorDodge({
    avoidFullscreen: false, expanded: false, tucked: false, dragging: false,
    modalOpen: isTrayModalOpen(null, false), interactiveOverlay: false, barVisible: true,
  }), true)
  assert.equal(cursorDodgeApi.shouldEnableCursorDodge({
    avoidFullscreen: false, expanded: false, tucked: false, dragging: false,
    modalOpen: isTrayModalOpen(null, true), interactiveOverlay: false, barVisible: true,
  }), false, '系统舱抽屉在途打开窗口期间必须立即暂停光标避让')
  assert.equal(cursorDodgeApi.shouldEnableCursorDodge({
    avoidFullscreen: false, expanded: false, tucked: false, dragging: false,
    modalOpen: isTrayModalOpen('tray', false), interactiveOverlay: false, barVisible: true,
  }), false, '系统舱抽屉打开期间必须暂停光标避让防止将 POP 拖偏或穿透')
})
