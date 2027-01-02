/**
 * 高压大数据合成夹具（scripts/lib/perfStressFixtures.mjs）。
 *
 * 基于 `createAllFixtures()` 确定性放大各业务模块数据量，
 * 用于在无头性能体检中让隐藏的 O(n^2) 过滤、未虚拟化长列表、
 * 重渲染扩散与样式重算瓶颈充分暴露。所有 ID 唯一且字段契约严格对齐。
 */
import { createAllFixtures } from './uiFixtures.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatYmd(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/**
 * 构建指定数据规模的合成夹具。
 * @param {'heavy'|'standard'} scale
 */
export function createStressFixtures(scale = 'heavy') {
  const base = createAllFixtures()
  if (scale === 'standard') return base

  const nowMs = Date.now()
  const now = new Date(nowMs)

  // 1. 应用列表扩展至 96 个（均匀分布到 6 个已有分类）
  const catIds = base.appConfig.categories.map((c) => c.id)
  const appSeeds = base.appConfig.apps.slice()
  const palette = base.iconPalette || ['#2563eb', '#0d9488', '#7c3aed', '#ea580c', '#16a34a', '#dc2626']
  while (base.appConfig.apps.length < 96) {
    const idx = base.appConfig.apps.length + 1
    const src = appSeeds[(idx - 1) % appSeeds.length]
    const categoryId = catIds[(idx - 1) % catIds.length]
    base.appConfig.apps.push({
      id: `app-${idx}`,
      name: `${src.name} ${idx}`,
      target: `C:\\Tools\\MockApps\\app-${idx}.exe`,
      categoryId,
      color: palette[(idx - 1) % palette.length],
      initials: String(idx).slice(-2).padStart(2, '0'),
      hidden: false,
      broken: false
    })
  }
  base.dataStorageStatus.currentSummary.appCount = base.appConfig.apps.length

  // 2. 桌面文件扩展至 120 项（含长文件名与多扩展名）
  const fileExts = [
    ['md', 'text'],
    ['json', 'other'],
    ['png', 'image'],
    ['pdf', 'pdf'],
    ['log', 'text'],
    ['webp', 'image'],
    ['yaml', 'text'],
    ['xlsx', 'other']
  ]
  while (base.desktopFiles.length < 120) {
    const idx = base.desktopFiles.length + 1
    const isDir = idx % 11 === 0
    const [ext, previewKind] = isDir ? ['', 'dir'] : fileExts[idx % fileExts.length]
    const longTag = idx % 5 === 0 ? '_VeryLongPerformanceStressAuditBundle_FinalRevision_v3' : ''
    const name = isDir
      ? `压力测试归档目录_${pad2(idx)}`
      : `stress_asset_${pad2(idx)}${longTag}.${ext}`
    base.desktopFiles.push({
      name,
      path: `C:\\Users\\Demo\\Desktop\\${name}`,
      ext,
      size: isDir ? 0 : 12_400 + (idx * 17_311) % 5_200_000,
      modifiedMs: nowMs - idx * 28 * MIN,
      isDir,
      previewKind
    })
  }

  // 3. 文件中转扩展至 90 项
  const shelfExts = ['json', 'png', 'md', 'txt', 'pdf', 'zip']
  while (base.shelf.entries.length < 90) {
    const idx = base.shelf.entries.length + 1
    const isDir = idx % 9 === 0
    const ext = shelfExts[idx % shelfExts.length]
    const name = isDir ? `shelf-bundle-${pad2(idx)}` : `transfer-item-${pad2(idx)}.${ext}`
    base.shelf.entries.push({
      id: `shelf-${idx}`,
      path: `C:\\Temp\\Shelf\\${name}`,
      name,
      isDir,
      available: true
    })
  }
  base.dataStorageStatus.currentSummary.shelfCount = base.shelf.entries.length

  // 4. 剪贴板历史扩展至 360 条（含 7 种类型与 18 张 mock 图片）
  const clipGroups = ['常用', '链接', '截图', '路径', '代码']
  const clipTemplates = [
    (i) => ({ text: `#${((i * 2654435761) >>> 0).toString(16).slice(0, 6).padStart(6, '0')}`, group: '常用', note: `配色样本 ${i}` }),
    (i) => ({ text: `【示例服务】验证码 ${String(100000 + (i * 7919) % 899999)}，10 分钟内有效。`, group: '常用', note: '动态验证码' }),
    (i) => ({ text: `https://docs.example.com/perf/case-${i}?tab=timeline&view=flame`, group: '链接', note: `性能文档 #${i}` }),
    (i) => ({ text: `D:\\codex\\DesktopHub-work\\qa-reports\\perf-audit\\trace-${i}.json`, group: '路径', note: `Trace 产物 ${i}` }),
    (i) => ({ text: `Error: Forced reflow while executing animation frame callback at module-${i}.ts:${20 + (i % 180)}`, group: '代码', note: '异常堆栈' }),
    (i) => ({ text: `const item${i} = rows.filter((r) => r.group === '${clipGroups[i % clipGroups.length]}').map((r) => r.id);`, group: '代码', note: '代码片段' }),
    (i) => ({ text: `性能体检记录 #${i}：用于压力测试 360 条剪贴板历史在滚动、搜索、选中预览抽屉开关时的渲染开销与主线程占用情况。`, group: '常用', note: i % 4 === 0 ? '压测说明' : '' })
  ]
  const clips = base.clipboardEntries.slice()
  let imgCount = clips.filter((c) => c.kind === 'image').length
  let seq = clips.length + 1
  while (clips.length < 360) {
    const idx = seq++
    const makeImage = imgCount < 18 && idx % 17 === 0
    if (makeImage) {
      imgCount += 1
      clips.push({
        id: `clip-img-${imgCount}`,
        kind: 'image',
        text: null,
        imageFile: `mock-shot-${imgCount}.png`,
        favorite: imgCount % 5 === 0,
        note: `压测截图 #${imgCount}`,
        group: '截图',
        copiedAt: nowMs - clips.length * 4 * MIN,
        width: imgCount % 2 === 0 ? 1280 : 960,
        height: imgCount % 2 === 0 ? 720 : 600
      })
    } else {
      const tpl = clipTemplates[idx % clipTemplates.length](idx)
      clips.push({
        id: `clip-s-${idx}`,
        kind: 'text',
        text: tpl.text,
        imageFile: null,
        favorite: idx % 13 === 0,
        note: tpl.note,
        group: tpl.group,
        copiedAt: nowMs - clips.length * 4 * MIN,
        width: null,
        height: null
      })
    }
  }
  clips.sort((a, b) => b.copiedAt - a.copiedAt)
  base.clipboardEntries = clips
  base.clipboardStatus.count = clips.length
  base.clipboardStatus.historyLimit = 500
  base.clipboardPreferences = { captureImages: true, historyLimit: 500, defaultHistoryLimit: 120 }
  base.dataStorageStatus.currentSummary.clipCount = clips.length
  base.dataStorageStatus.currentSummary.clipImageCount = imgCount

  // 5. 常用短语扩展至 120 条（含账密短语）
  const snippetGroups = ['常用', '开发', '账号']
  while (base.snippets.entries.length < 120) {
    const idx = base.snippets.entries.length + 1
    const isCred = idx % 5 === 0
    base.snippets.entries.push(
      isCred
        ? {
            id: `sn-${idx}`,
            kind: 'credential',
            title: `测试系统账号 #${idx}`,
            content: `https://env-${idx}.internal.example.com`,
            account: `qa_user_${idx}@example.com`,
            hasPassword: true,
            group: '账号',
            pinned: idx <= 10,
            updatedAt: nowMs - idx * 15 * MIN
          }
        : {
            id: `sn-${idx}`,
            kind: 'text',
            title: `模板短语 #${idx}`,
            content: `这是用于性能压力测试的常用短语正文 #${idx}，包含字段 {date} 与状态说明。`,
            group: snippetGroups[idx % 2],
            pinned: idx <= 4,
            updatedAt: nowMs - idx * 15 * MIN
          }
    )
  }
  base.dataStorageStatus.currentSummary.snippetCount = base.snippets.entries.length

  // 6. 消费记录扩展至 320 条（保留 exp-fx-1 与 exp-uncat-1，跨当前月及最近 45 天）
  const expCategories = base.expenses.categories
  const expMerchants = [
    '星巴克咖啡', '盒马鲜生', '滴滴出行', '美团外卖', '瑞幸咖啡',
    '全家便利店', '叮咚买菜', '山姆会员店', '地铁通勤', '电费缴费',
    'Cloud 服务', '万达影城', '同仁堂药房', '书店购书', '京东超市'
  ]
  const expChannels = ['微信', '支付宝', '银行卡']
  const records = base.expenses.records.slice()
  while (records.length < 320) {
    const idx = records.length + 1
    const daysAgo = idx % 45
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo)
    const dateStr = formatYmd(d)
    const hour = 8 + ((idx * 3) % 14)
    const min = (idx * 19) % 60
    const amountCents = 1200 + ((idx * 317) % 38000)
    const merchant = `${expMerchants[idx % expMerchants.length]}·店${(idx % 9) + 1}`
    records.push({
      id: `exp-s-${idx}`,
      date: dateStr,
      time: `${pad2(hour)}:${pad2(min)}`,
      currency: 'CNY',
      amountCents,
      cnyCents: amountCents,
      cnyEstimated: false,
      isRefund: false,
      cardLast4: idx % 2 === 0 ? '8848' : '1024',
      txType: '消费',
      merchant,
      rawSummary: `${merchant} 消费`,
      category: expCategories[idx % expCategories.length],
      categoryLocked: idx % 7 === 0,
      categorySource: idx % 7 === 0 ? 'manual' : 'ai',
      source: idx % 4 === 0 ? 'manual' : 'mail',
      sourceFolder: idx % 4 === 0 ? null : 'INBOX',
      sourceUid: idx % 4 === 0 ? null : 5000 + idx,
      channel: expChannels[idx % expChannels.length],
      note: idx % 6 === 0 ? '压测备注' : null,
      settledCnyCents: amountCents,
      fxCalibrated: true,
      createdAtMs: nowMs - daysAgo * DAY - idx * MIN
    })
  }
  records.sort((a, b) => b.date.localeCompare(a.date) || String(b.time).localeCompare(String(a.time)) || b.id.localeCompare(a.id))
  base.expenses.records = records
  base.expenses.meta = {
    ...base.expenses.meta,
    totalRecordCount: records.length,
    uncategorizedCount: records.filter((r) => !r.category || !String(r.category).trim()).length
  }

  // 7. 分流域名规则 120 条、应用规则 60 条、各订阅节点 28 个
  const targets = ['默认出口', 'AI 服务', 'GitHub 开发', '视频流媒体', '社交通讯', 'DIRECT']
  const domainRules = base.flclashSnapshot.config.domainRules
  while (domainRules.length < 120) {
    const idx = domainRules.length + 1
    const target = targets[idx % targets.length]
    domainRules.push({
      id: `dr-${idx}`,
      label: `压测域名规则 #${idx}`,
      pattern: `svc-${idx}.perf-sample.example.com`,
      matchType: 'DOMAIN-SUFFIX',
      extraDomains: [],
      target,
      outlet: target === 'DIRECT'
        ? { kind: 'direct' }
        : { kind: 'profile_auto', profileId: idx % 2 === 0 ? 'prof-alpha' : 'prof-beta', profileLabel: idx % 2 === 0 ? 'Alpha 专线' : 'Beta 备用' },
      enabled: idx % 9 !== 0
    })
  }
  const appRules = base.flclashSnapshot.config.appRules
  while (appRules.length < 60) {
    const idx = appRules.length + 1
    const target = targets[idx % targets.length]
    appRules.push({
      id: `ar-${idx}`,
      label: `压测应用 #${idx}`,
      processName: `stress-app-${idx}.exe`,
      target,
      outlet: target === 'DIRECT'
        ? { kind: 'direct' }
        : { kind: 'profile_auto', profileId: 'prof-alpha', profileLabel: 'Alpha 专线' },
      enabled: idx % 10 !== 0
    })
  }
  const regions = ['香港', '台湾', '日本', '新加坡', '美国', '英国', '德国']
  for (const prof of base.flclashSnapshot.profiles) {
    while (prof.nodes.length < 28) {
      const i = prof.nodes.length
      prof.nodes.push({
        name: `${regions[i % regions.length]} ${pad2(i + 1)}`,
        kernelName: `[${prof.prefix}] ${regions[i % regions.length]} ${pad2(i + 1)}`,
        protocol: i % 2 === 0 ? 'ss' : 'vless',
        alive: i % 11 !== 0,
        delayMs: 32 + (i * 9) % 180
      })
    }
    prof.totalNodes = prof.nodes.length
    prof.aliveNodes = prof.nodes.filter((n) => n.alive).length
    const hs = base.flclashSnapshot.health.subscriptions.find((s) => s.name === prof.label)
    if (hs) {
      hs.totalNodes = prof.totalNodes
      hs.aliveNodes = prof.aliveNodes
    }
  }

  // 8. 通知 100 条、智能体动态 80 条、邮件提醒 60 条
  while (base.notifications.items.length < 100) {
    const idx = base.notifications.items.length + 1
    base.notifications.items.push({
      id: 1000 + idx,
      appId: idx % 2 === 0 ? 'Microsoft.WindowsTerminal' : 'com.example.dev',
      appName: idx % 2 === 0 ? 'Windows Terminal' : '构建通知服务',
      title: `性能压测通知 #${idx}`,
      body: `第 ${idx} 批任务执行完毕，耗时 ${120 + (idx * 7) % 900}ms，供滚动与批量渲染压测。`,
      createdAt: nowMs - idx * 6 * MIN
    })
  }
  while (base.agentFeed.length < 80) {
    const idx = base.agentFeed.length + 1
    base.agentFeed.push({
      id: `feed-${idx}`,
      source: idx % 3 === 0 ? 'Orca' : idx % 3 === 1 ? 'Codex' : 'DSH',
      kind: idx % 4 === 0 ? 'notice' : 'completion',
      phase: idx % 4 === 0 ? 'waiting' : 'done',
      projectName: 'DesktopHub-Lite',
      workspaceName: `perf-batch-${idx % 6}`,
      title: `代理动态记录 #${idx}`,
      summary: `已完成第 ${idx} 项静态与运行时体检子任务。`,
      details: `Batch #${idx}`,
      timestampMs: nowMs - idx * 8 * MIN,
      unread: idx <= 12,
      worktreeSelector: idx % 3 === 0 ? 'react' : null,
      pid: 20000 + idx,
      appHint: idx % 3 === 0 ? 'orca' : idx % 3 === 1 ? 'codex' : 'dsh'
    })
  }
  while (base.mailNotices.length < 60) {
    const idx = base.mailNotices.length + 1
    base.mailNotices.push({
      id: `mail-n-${idx}`,
      provider: idx % 2 === 0 ? 'gmail' : 'qq',
      address: idx % 2 === 0 ? 'demo.alerts@gmail.com' : 'demo.work@qq.com',
      accountAddress: idx % 2 === 0 ? 'demo.alerts@gmail.com' : 'demo.work@qq.com',
      webUrl: idx % 2 === 0 ? 'https://mail.google.com' : 'https://mail.qq.com',
      sender: `Service #${idx} <noreply-${idx}@example.com>`,
      subject: `性能压测邮件通知 #${idx}：构建与账单状态更新`,
      code: idx % 10 === 0 ? String(100000 + (idx * 3457) % 899999) : null
    })
  }

  // 9. 翻译历史 80 条、便签 40 条 + 12 份归档（共 60 条归档项）
  while (base.translationHistory.length < 80) {
    const idx = base.translationHistory.length + 1
    const isAsk = idx % 3 === 0
    base.translationHistory.push({
      id: `th-${idx}`,
      mode: isAsk ? 'ask' : 'translate',
      direction: isAsk ? 'auto' : (idx % 2 === 0 ? 'en-zh' : 'zh-en'),
      title: isAsk ? `性能排查提问 #${idx}` : `Translation entry #${idx}`,
      sourceText: `Sample source text ${idx} for scrolling and search performance stress audit.`,
      resultText: `用于性能压测滚动与搜索的第 ${idx} 条翻译结果文本。`,
      model: 'gpt-4o-mini',
      messages: isAsk
        ? [
            { role: 'user', content: `如何排查第 ${idx} 类主线程卡顿？` },
            { role: 'assistant', content: '优先抓取 CDP Trace 与 V8 CPU Profile，区分 Script / Style / Layout 净耗时。' }
          ]
        : [],
      createdAt: nowMs - idx * 30 * MIN,
      updatedAt: nowMs - idx * 30 * MIN
    })
  }

  const workCat = base.stickyNotes.categories[0]
  while (workCat.items.length < 40) {
    const idx = workCat.items.length + 1
    workCat.items.push({
      id: `st-${idx}`,
      text: `便签待办压测条目 #${idx}：核查滚动流畅度与输入框按键响应延迟`,
      done: idx % 3 === 0,
      note: idx % 4 === 0 ? '备注' : '',
      createdAt: nowMs - idx * 20 * MIN,
      updatedAt: nowMs - idx * 10 * MIN
    })
  }
  while (workCat.archives.length < 12) {
    const aIdx = workCat.archives.length + 1
    workCat.archives.push({
      id: `arch-${aIdx}`,
      title: `第 ${52 - aIdx} 周工作归档`,
      rangeLabel: `第 ${aIdx} 归档批次`,
      archivedAt: nowMs - aIdx * 7 * DAY,
      items: Array.from({ length: 5 }, (_, k) => ({
        id: `ar-${aIdx}-${k + 1}`,
        text: `归档任务 ${aIdx}-${k + 1}：核查长列表渲染开销`,
        done: k % 2 === 0,
        note: '',
        createdAt: nowMs - (aIdx * 7 * DAY + k * HOUR),
        updatedAt: nowMs - (aIdx * 7 * DAY + k * HOUR)
      }))
    })
  }

  return base
}
