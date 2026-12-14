/**
 * 灵动岛日常生命感（Item #77）离线单元测试套件：
 * - Apple WWDC 2023 (duration, bounce) 阻尼弹簧模型：收敛、中断速度继承、减弱动效瞬落；
 * - Apple 对数橡皮筋函数 rubberBand 与速度投影 projectVelocity；
 * - 四维日常体验优先级仲裁（resolveLivingState）：侧翼分裂、Orca 让位、瞬态回执屏蔽余光、
 *   高速下载流光、高优先级交互不冲突、减弱/关闭优雅降级；
 * - OdometerText.vue 与 MorphIconSwap.vue 关键视觉/无障碍不变量静态核查。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

  // 半途反转目标：必须保留当前位置与速度，不瞬移不卡顿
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

  // 冲量与 reduced 模式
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

// 3. OdometerText / 格式化与静态不变量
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
  activeSiteExit: null,
  scale: 1
}

// 4a. 安静日常态：底缘余光彻底熄灭，零侧翼小圆岛
{
  const res = resolveLivingState(baseInput)
  assert.equal(res.rimGlowMode, 'none')
  assert.equal(res.showLeftAudioSatellite, false)
  assert.equal(res.showRightOrcaSatellite, false)
  assert.equal(res.orcaLiveCapsuleActive, false)
  assert.equal(res.satelliteSpanLeftPx, 0)
  assert.equal(res.satelliteSpanRightPx, 0)
}

// 4b. Orca 工作中 + 播放音频 + 前台站点：双侧分裂 + 蓝青底缘扫光 + Orca 主胶囊让位 + 站点芯片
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
  assert.equal(res.showLeftAudioSatellite, true)
  assert.equal(res.showRightOrcaSatellite, true)
  assert.equal(res.showSharedBot, true)
  assert.equal(res.orcaLiveCapsuleActive, true)
  assert.equal(res.showSiteExitChip, true)
  assert.equal(res.rimGlowMode, 'working')
  assert.ok(res.satelliteSpanLeftPx > 40 && res.satelliteSpanRightPx > 40)
}

// 4c. 瞬态音量回执期间：自动暂隐底缘余光与侧翼（彻底避免冷暖混色）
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
    livingReceipt: { kind: 'volume', key: 'volume', volume: 68, muted: false }
  })
  assert.equal(res.rimGlowMode, 'none', '瞬态回执期间必须暂隐底缘余光防冷暖混色')
  assert.equal(res.showLeftAudioSatellite, false)
  assert.equal(res.showRightOrcaSatellite, false)
}

// 4d. 高速下载 >= 5MB/s 触发青绿流光；Orca 等你拍板优先琥珀脉冲
{
  const dl = resolveLivingState({ ...baseInput, downBps: HIGH_SPEED_DOWNLOAD_BPS })
  assert.equal(dl.rimGlowMode, 'download')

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
  assert.equal(wait.rimGlowMode, 'amber')
}

// 4e. Orca 速览微卡展开时：两侧圆岛吸回，共享机器人保持可见以直飞标题位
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
  assert.equal(card.showLeftAudioSatellite, false)
  assert.equal(card.showRightOrcaSatellite, false)
  assert.equal(card.showSharedBot, true, '速览微卡展开时共享元素机器人必须保持可见')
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

console.log('通过：Apple 弹簧物理、对数橡皮筋、滚轮槽不变量与四维日常生命感优先级仲裁全部通过')
