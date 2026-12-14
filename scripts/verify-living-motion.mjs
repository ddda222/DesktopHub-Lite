/**
 * 灵动岛日常生命感（Item #77）离线单元测试套件：
 * - Apple WWDC 2023 (duration, bounce) 阻尼弹簧模型：收敛、中断速度继承、减弱动效瞬落；
 * - Apple 对数橡皮筋函数 rubberBand 与速度投影 projectVelocity；
 * - 四维日常体验优先级仲裁（resolveLivingState）：主胶囊内紧凑声波、Orca 让位、瞬态回执屏蔽余光、
 *   高速下载流光、高优先级交互不冲突、无外置分裂小圆球；
 * - OdometerText.vue 与复制锁宽策略不变量核查。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

function loadTsModule(relPath) {
  const src = readFileSync(new URL(relPath, import.meta.url), 'utf8')
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
}

const springMod = await loadTsModule('../src/lib/appleSpring.ts')
const livingMod = await loadTsModule('../src/features/island/livingMotion.ts')

const {
  createAppleSpring,
  setAppleSpringTarget,
  impulseAppleSpring,
  stepAppleSpring,
  isAppleSpringSettled,
  rubberBand,
  projectVelocity
} = springMod

const {
  HIGH_SPEED_DOWNLOAD_BPS,
  formatStopwatch,
  formatVolumePercent,
  resolveLivingState,
  cycleNextSiteTarget
} = livingMod

// 0. 确认已彻底移除外置分裂小圆球组件
assert.equal(
  existsSync(new URL('../src/features/island/components/IslandLivingSatellites.vue', import.meta.url)),
  false,
  '外置左右分裂小圆球组件应已彻底移除'
)

// 1. Apple 弹簧：正常收敛 + 可随时中断并继承速度 + reduced 瞬落
{
  const s = createAppleSpring(0, 0.44, 0.18)
  setAppleSpringTarget(s, 100)
  for (let i = 0; i < 6; i++) {
    assert.equal(stepAppleSpring(s, 1 / 60), true)
  }
  const midX = s.x
  const midV = s.v
  assert.ok(midX > 0 && midX < 100, `弹簧中段应平滑前进: ${midX}`)
  assert.ok(midV > 0, `弹簧中段应持有正向速度: ${midV}`)

  setAppleSpringTarget(s, 0)
  assert.equal(s.x, midX)
  assert.equal(s.v, midV)

  let settled = false
  for (let i = 0; i < 240; i++) {
    if (!stepAppleSpring(s, 1 / 60)) {
      settled = true
      break
    }
  }
  assert.equal(settled, true, '反转后的弹簧应在合理帧数内稳定收敛')
  assert.equal(s.x, 0)
  assert.equal(s.v, 0)
  assert.equal(isAppleSpringSettled(s), true)

  impulseAppleSpring(s, 180, false)
  assert.equal(s.v, 180)
  assert.equal(stepAppleSpring(s, 1 / 60, { reduced: true }), false)
  assert.equal(s.x, 0)
  assert.equal(s.v, 0)
}

// 2. Apple 对数橡皮筋函数 rubberBand 与速度投影
{
  assert.equal(rubberBand(0, 22), 0)
  const small = rubberBand(10, 22)
  const huge = rubberBand(10000, 22)
  assert.ok(small > 0 && small < 10, `橡皮筋应产生阻力: ${small}`)
  assert.ok(huge > small && huge < 22, `极大超界位移必须严格收敛在 dim 之内: ${huge}`)
  assert.equal(rubberBand(-10, 22), -small, '正负方向应对称')
  assert.equal(projectVelocity(10, 200, 0.15), 40)
}

// 3. OdometerText / 格式化与复制锁宽不变量
{
  assert.equal(formatStopwatch(0), '00:00')
  assert.equal(formatStopwatch(102), '01:42')
  assert.equal(formatStopwatch(-5), '00:00')
  assert.equal(formatVolumePercent(6, false), '06%')
  assert.equal(formatVolumePercent(100, false), '100%')
  assert.equal(formatVolumePercent(64, true), '00%')

  const odoSrc = readFileSync(new URL('../src/features/island/components/OdometerText.vue', import.meta.url), 'utf8')
  assert.ok(odoSrc.includes('height: 1.2em') && odoSrc.includes('overflow: hidden'), 'OdometerText 必须严格锁定 1.2em 滚轮槽避免半截裁切')
  assert.ok(odoSrc.includes('tabular-nums'), 'OdometerText 必须启用等宽数字防水平抖动')

  const layoutSrc = readFileSync(new URL('../src/features/island/composables/useIslandLayout.ts', import.meta.url), 'utf8')
  assert.equal(layoutSrc.includes('siteExitExtra'), false, 'useIslandLayout 不得因浏览器站点出口出现/消失改变收起态宽度')
  assert.equal(layoutSrc.includes('inlineAudioExtra'), false, 'useIslandLayout 不得因音频声波出现/消失改变收起态宽度')
  assert.equal(layoutSrc.includes('inlineOrcaExtra'), false, 'useIslandLayout 不得因 Orca 小机器人出现/消失改变收起态宽度')
  assert.equal(layoutSrc.includes('receiptNeeded'), false, 'useIslandLayout 不得因音量/复制/完成/切出口等瞬态回执动态改变收起态宽度')

  const barSrc = readFileSync(new URL('../src/features/island/components/IslandCapsuleBar.vue', import.meta.url), 'utf8')
  assert.equal(barSrc.includes('Orca 跑着'), false, '主胶囊不得再渲染「Orca 跑着 N 项」文字遮挡 CPU/GPU/内存遥测')
  assert.ok(barSrc.includes('living-inline-orca-btn'), '主胶囊应保留极简紧凑动态小机器人图标供点击展开速览微卡')
  assert.ok(barSrc.includes("'is-active': orcaQuickCardOpen"), '展开速览微卡时小机器人按钮应保持克制激活态供再次点击收起')
  assert.ok(
    barSrc.includes('capsule-depth-stage') &&
    barSrc.includes('capsule-resting-layer') &&
    barSrc.includes('capsule-receipt-layer') &&
    barSrc.includes('living-receipt-sheen') &&
    barSrc.includes('living-receipt-timer'),
    'IslandCapsuleBar 必须提供同槽双层重叠景深切场、柔和掠光微扫与底缘 1.5px 静默倒计时微线'
  )

  const accountsSrc = readFileSync(new URL('../src/features/island/composables/useOrcaAccounts.ts', import.meta.url), 'utf8')
  assert.ok(accountsSrc.includes('isOrcaQuickCardOpen?.()'), 'useOrcaAccounts 必须在悬停入口与定时器回调中拦截对 OrcaQuickCard 的劫持')

  const motionSrc = readFileSync(new URL('../src/features/island/composables/useIslandLivingMotion.ts', import.meta.url), 'utf8')
  assert.ok(motionSrc.includes('onCancelOrcaRingHover?.()'), 'toggleOrcaQuickCard 开启时必须主动取消双账号环悬停计时器')

  // Part A 6 项精修不变量：无底缘蓝线、无裸绿点、无文件中转角标、外移整岛外轮廓进度线、单主角互斥、新透明微电槽
  const edgeSrc = readFileSync(new URL('../src/features/island/components/CapsuleEdgeProgress.vue', import.meta.url), 'utf8')
  assert.equal(edgeSrc.includes('capsule-rim-glow'), false, 'CapsuleEdgeProgress 不得再渲染收起态底部 2px 蓝线')
  assert.ok(edgeSrc.includes('customPath') && edgeSrc.includes('pathLength="100"'), 'CapsuleEdgeProgress 必须支持整岛 customPath 单路径外轮廓绘制')

  const entrySrc = readFileSync(new URL('../src/features/island/IslandEntry.vue', import.meta.url), 'utf8')
  assert.equal(entrySrc.includes('attention-dot'), false, 'IslandEntry 不得再渲染绝对定位易撞车的 .attention-dot 裸绿点')
  assert.ok(entrySrc.includes('<CapsuleEdgeProgress'), 'CapsuleEdgeProgress 必须外移至 IslandEntry 外层 .island / .island-top-shell 同级')

  const telSrc = readFileSync(new URL('../src/features/island/composables/useCapsuleTelemetry.ts', import.meta.url), 'utf8')
  assert.equal(telSrc.includes("id: 'files'"), false, '收起态胶囊不得再显示文件中转数量（files）徽标')
  assert.ok(telSrc.includes("p.source === 'wechat' ? 'wechat'"), '微信脉冲必须使用专属 wechat 图标而非 info')
  assert.ok(telSrc.includes('hasHighPriorityCapsuleHero'), 'showQuickOcr 与 showQuickCode 必须严格服从单主角高优互斥')

  assert.equal(
    existsSync(new URL('../src/features/island/components/PeripheralBatteryChip.vue', import.meta.url)),
    true,
    '必须存在重构后的轻盈透明键鼠微电槽组件 PeripheralBatteryChip.vue'
  )
}

// 4. 四维日常体验优先级仲裁（resolveLivingState）
const baseInput = {
  enabled: true,
  expanded: false,
  tucked: false,
  blockingApproval: false,
  hasQuestionPrompt: false,
  dropZoneMorphActive: false,
  liquidChargeActive: false,
  showQuickOcr: false,
  showQuickCode: false,
  orcaAccountCardOpen: false,
  orcaQuickCardOpen: false,
  hasActivePulseBanner: false,
  hasLegacyFeedback: false,
  livingReceipt: null,
  audioPlaying: false,
  orcaStatus: null,
  pendingPromptCount: 0,
  downBps: 0,
  activeSiteExit: null
}

// 4a. 安静日常态：底缘余光彻底熄灭，零胶囊内声波、零 Orca 小机器人
{
  const res = resolveLivingState(baseInput)
  assert.equal(res.rimGlowMode, 'none')
  assert.equal(res.showInlineAudioEqualizer, false)
  assert.equal(res.showInlineOrcaBot, false)
  assert.equal('showLeftAudioSatellite' in res, false)
  assert.equal('showRightOrcaSatellite' in res, false)
}

// 4b. Orca 工作中 + 播放音频 + 前台站点：胶囊内紧凑声波 + 紧凑眨眼小机器人（不遮挡遥测）+ 站点出口，且彻底无底缘蓝线
{
  const res = resolveLivingState({
    ...baseInput,
    audioPlaying: true,
    orcaStatus: {
      enabled: true,
      running: true,
      workingCount: 2,
      blockedCount: 0,
      waitingCount: 0,
      phase: 'working',
      label: 'Orca 思考中',
      tooltip: 'working'
    },
    activeSiteExit: {
      domain: 'x.com',
      label: 'X',
      currentTarget: '鹿',
      configuredTarget: '鹿',
      connectionCount: 4,
      browser: 'msedge.exe',
      availableTargets: ['鹿', '三毛', 'DIRECT']
    }
  })
  assert.equal(res.showInlineAudioEqualizer, true)
  assert.equal(res.showInlineOrcaBot, true)
  assert.equal(res.showSiteExitChip, true)
  assert.equal(res.rimGlowMode, 'none', '已彻底移除收起态底缘蓝线，仅保留干干净净的岛内小机器人')
}

// 4c. 瞬态音量 / 复制回执期间：自动暂隐底缘余光（彻底避免冷暖混色），同时常驻层整层景深退场不撕裂内部图标
{
  const res = resolveLivingState({
    ...baseInput,
    audioPlaying: true,
    orcaStatus: {
      enabled: true,
      running: true,
      workingCount: 1,
      blockedCount: 0,
      waitingCount: 1,
      phase: 'waiting',
      label: '等你拍板',
      tooltip: 'waiting'
    },
    livingReceipt: { kind: 'copy', key: 'copy-1', charCount: 24, isUrl: false, preview: '测试复制文本', lockedWidth: 220 }
  })
  assert.equal(res.rimGlowMode, 'none', '瞬态回执期间必须暂隐底缘余光防冷暖混色')
  assert.equal(res.showInlineAudioEqualizer, true, '回执期间常驻层整体虚化退场，内部声波按钮保持挂载避免退场前瞬消断层')
  assert.equal(res.showInlineOrcaBot, true, '回执期间常驻层整体虚化退场，内部机器人按钮保持挂载避免退场前瞬消断层')
}

// 4d. 彻底移除底缘余光：高速下载与 Orca 等待态亦不渲染任何底缘线；高优工作任务激活时单主角让位
{
  const dl = resolveLivingState({ ...baseInput, downBps: HIGH_SPEED_DOWNLOAD_BPS })
  assert.equal(dl.rimGlowMode, 'none')

  const wait = resolveLivingState({
    ...baseInput,
    downBps: HIGH_SPEED_DOWNLOAD_BPS * 2,
    orcaStatus: {
      enabled: true,
      running: true,
      workingCount: 0,
      blockedCount: 0,
      waitingCount: 1,
      phase: 'waiting',
      label: '待确认',
      tooltip: ''
    }
  })
  assert.equal(wait.rimGlowMode, 'none')

  const busy = resolveLivingState({
    ...baseInput,
    audioPlaying: true,
    hasWorkingTask: true,
    orcaStatus: {
      enabled: true,
      running: true,
      workingCount: 1,
      blockedCount: 0,
      waitingCount: 0,
      phase: 'working',
      label: 'running',
      tooltip: ''
    }
  })
  assert.equal(busy.showInlineAudioEqualizer, false)
  assert.equal(busy.showInlineOrcaBot, false)
}

// 4e. Orca 速览微卡展开时：底缘余光暂隐保持卡片纯净，但胶囊内声波与小机器人按钮原地保留防鼠标下滑移触发双账号环悬停劫持
{
  const card = resolveLivingState({
    ...baseInput,
    audioPlaying: true,
    orcaQuickCardOpen: true,
    orcaStatus: {
      enabled: true,
      running: true,
      workingCount: 2,
      blockedCount: 0,
      waitingCount: 0,
      phase: 'working',
      label: 'running',
      tooltip: ''
    }
  })
  assert.equal(card.showInlineAudioEqualizer, true, '速览微卡展开期间应保留胶囊内声波按钮避免顶栏骤缩移位')
  assert.equal(card.showInlineOrcaBot, true, '速览微卡展开期间应保留小机器人按钮原位激活，防止邻近双账号环滑入光标下并支持再点收起')
  assert.equal(card.rimGlowMode, 'none')
}

// 4f. cycleNextSiteTarget 轮切出口
{
  const next1 = cycleNextSiteTarget({
    domain: 'x.com',
    label: 'X',
    currentTarget: '鹿',
    configuredTarget: '鹿',
    connectionCount: 3,
    browser: 'msedge.exe',
    availableTargets: ['鹿', '三毛', 'DIRECT']
  })
  assert.equal(next1, '三毛')
}

console.log('通过：无外置小圆球、Apple 弹簧与橡皮筋、滚轮槽、复制锁宽与四维日常生命感仲裁全部通过')
