/**
 * 墨融（ink）主题配置、全套 19 项参数边界、自定义模板固定 CRUD 与序列化/反序列化单元测试。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

function toDataUrl(jsCode) {
  return 'data:text/javascript;base64,' + Buffer.from(jsCode, 'utf8').toString('base64')
}

// 最小离屏响应式替身，供 Node 直接加载 src/lib/inkDecayConfig.ts 纯逻辑与模板 CRUD
const vueShimUrl = toDataUrl(`
export function reactive(obj) { return obj }
export function ref(v) { return { value: v } }
export function computed(fn) { return { get value() { return fn() } } }
export function watch() { return () => {} }
`)
const desktopShimUrl = toDataUrl(`
export const isDesktop = false
export async function emitHost() {}
export async function invokeHost() { return null }
export async function listenHost() { return () => {} }
`)
const themeMotionShimUrl = toDataUrl(`
export const activeThemeMode = { value: 'ink' }
`)

const src = readFileSync(new URL('../src/lib/inkDecayConfig.ts', import.meta.url), 'utf8')
const transpiled = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText
  .replace(/from\s+['"]vue['"]/g, `from '${vueShimUrl}'`)
  .replace(/from\s+['"]@\/lib\/desktop\/desktop['"]/g, `from '${desktopShimUrl}'`)
  .replace(/from\s+['"]@\/lib\/themeMotion['"]/g, `from '${themeMotionShimUrl}'`)

const mod = await import(toDataUrl(transpiled))

// 1. 4 套内置零黑蓝模板完整性校验
{
  assert.equal(mod.BUILTIN_INK_TEMPLATES.length, 4)
  assert.deepEqual(
    mod.BUILTIN_INK_TEMPLATES.map(t => t.id),
    ['ghost', 'ivory', 'silver', 'amber']
  )
  for (const tpl of mod.BUILTIN_INK_TEMPLATES) {
    assert.equal(tpl.builtin, true)
    for (const hex of [tpl.params.colorFront, tpl.params.colorMid, tpl.params.colorBack]) {
      const [r, g, b] = mod.hexToRgba01(hex)
      const blueBias = (b - Math.max(r, g)) * 255
      assert.ok(blueBias <= 18, `内置模板 ${tpl.id} 颜色 ${hex} 存在蓝调偏色 (${blueBias})`)
    }
  }
  assert.equal(mod.resolveInkTone(mod.BUILTIN_INK_TEMPLATES[0].params), 'light')
  assert.equal(mod.resolveInkTone(mod.BUILTIN_INK_TEMPLATES[1].params), 'light')
  assert.equal(mod.resolveInkTone(mod.BUILTIN_INK_TEMPLATES[2].params), 'dark')
  assert.equal(mod.resolveInkTone(mod.BUILTIN_INK_TEMPLATES[3].params), 'dark')
}

// 2. 全套 19 项参数边界钳位与合法化
{
  const clampedHigh = mod.sanitizeInkDecayParams({
    colorFront: '#FFF',
    colorMid: 'not-a-color',
    colorBack: '#123456',
    toneMode: 'invalid-mode',
    speed: 99,
    scale: 99,
    brightness: 5,
    contrast: 5,
    decayScale: 999,
    restDecay: 999,
    turbulenceFreq: 2,
    turbulenceOctaves: 99.6,
    lerpSpeed: 5,
    mouseSensitivity: 10,
    transitionBurst: 10,
    edgeDecay: 5,
    edgeJagged: 5,
    edgeSharpness: 5,
    edgeInkRim: 5,
    splatterDensity: 5,
    splatterSize: 5,
    decayTarget: 'invalid-target',
    backdropOpacity: 5,
    scrimOpacity: 5,
  })
  assert.equal(clampedHigh.colorFront, '#ffffff')
  assert.equal(clampedHigh.colorMid, '#000000')
  assert.equal(clampedHigh.colorBack, '#123456')
  assert.equal(clampedHigh.toneMode, 'auto')
  assert.equal(clampedHigh.speed, 2.5)
  assert.equal(clampedHigh.scale, 3.0)
  assert.equal(clampedHigh.brightness, 1.0)
  assert.equal(clampedHigh.contrast, 1.0)
  assert.equal(clampedHigh.decayScale, 120)
  assert.equal(clampedHigh.restDecay, 40)
  assert.equal(clampedHigh.turbulenceFreq, 0.08)
  assert.equal(clampedHigh.turbulenceOctaves, 8)
  assert.equal(clampedHigh.lerpSpeed, 0.35)
  assert.equal(clampedHigh.mouseSensitivity, 3.0)
  assert.equal(clampedHigh.transitionBurst, 2.0)
  assert.equal(clampedHigh.edgeDecay, 2.0)
  assert.equal(clampedHigh.edgeJagged, 2.0)
  assert.equal(clampedHigh.edgeSharpness, 1.0)
  assert.equal(clampedHigh.edgeInkRim, 1.0)
  assert.equal(clampedHigh.splatterDensity, 1.0)
  assert.equal(clampedHigh.splatterSize, 2.0)
  assert.equal(clampedHigh.decayTarget, 'backdrop')
  assert.equal(clampedHigh.backdropOpacity, 1.0)
  assert.equal(clampedHigh.scrimOpacity, 0.9)

  const clampedLow = mod.sanitizeInkDecayParams({
    colorBack: '#101010',
    toneMode: 'light',
    speed: -5,
    scale: 0.01,
    brightness: -1,
    contrast: -1,
    decayScale: -20,
    restDecay: -10,
    turbulenceFreq: 0.0001,
    turbulenceOctaves: 0,
    lerpSpeed: 0.001,
    mouseSensitivity: 0.01,
    transitionBurst: -2,
    edgeDecay: -1,
    edgeJagged: -1,
    edgeSharpness: 0.01,
    edgeInkRim: -1,
    splatterDensity: -1,
    splatterSize: 0.01,
    decayTarget: 'shell',
    backdropOpacity: 0.01,
    scrimOpacity: -0.5,
  })
  assert.equal(clampedLow.toneMode, 'light')
  assert.equal(mod.resolveInkTone(clampedLow), 'light')
  assert.equal(clampedLow.speed, 0)
  assert.equal(clampedLow.scale, 0.3)
  assert.equal(clampedLow.brightness, 0)
  assert.equal(clampedLow.contrast, 0)
  assert.equal(clampedLow.decayScale, 0)
  assert.equal(clampedLow.restDecay, 0)
  assert.equal(clampedLow.turbulenceFreq, 0.005)
  assert.equal(clampedLow.turbulenceOctaves, 1)
  assert.equal(clampedLow.lerpSpeed, 0.03)
  assert.equal(clampedLow.mouseSensitivity, 0.2)
  assert.equal(clampedLow.transitionBurst, 0)
  assert.equal(clampedLow.edgeDecay, 0)
  assert.equal(clampedLow.edgeJagged, 0)
  assert.equal(clampedLow.edgeSharpness, 0.2)
  assert.equal(clampedLow.edgeInkRim, 0)
  assert.equal(clampedLow.splatterDensity, 0)
  assert.equal(clampedLow.splatterSize, 0.3)
  assert.equal(clampedLow.decayTarget, 'shell')

  // 兼容旧版 ink-decay-config.json（缺少新增 4 项毛边参数时平滑回退默认值不报错）
  const legacyRecovered = mod.sanitizeInkDecayState({
    version: 2,
    activeTemplateId: 'silver',
    params: { edgeDecay: 0.72, edgeJagged: 0.65 },
    templates: [{ id: 'custom-old', name: '旧模板', params: { edgeDecay: 0.8 } }],
  })
  assert.equal(legacyRecovered.params.edgeDecay, 0.72)
  assert.equal(legacyRecovered.params.edgeSharpness, mod.BUILTIN_INK_TEMPLATES[2].params.edgeSharpness)
  assert.equal(legacyRecovered.params.splatterDensity, mod.BUILTIN_INK_TEMPLATES[2].params.splatterDensity)
  assert.equal(legacyRecovered.templates[0].params.splatterSize, mod.DEFAULT_INK_DECAY_PARAMS.splatterSize)
  assert.equal(clampedLow.backdropOpacity, 0.15)
  assert.equal(clampedLow.scrimOpacity, 0)
}

// 3. 自定义模板固定 / 脏态检测 / 更新 / 切换 / 重置 / 删除与内置防删
{
  mod.applyInkDecayTemplate('ghost')
  assert.equal(mod.isActiveInkTemplateDirty.value, false)

  // 修改参数后变脏
  mod.setInkDecayParam('decayScale', 92)
  mod.setInkDecayParam('restDecay', 14)
  mod.setInkDecayParam('colorMid', '#8b5e34')
  assert.equal(mod.isActiveInkTemplateDirty.value, true)

  // 留空自动命名为「墨融模板 1」
  const t1 = mod.pinInkDecayTemplate('   ')
  assert.ok(t1)
  assert.equal(t1.name, '墨融模板 1')
  assert.equal(mod.inkDecayState.activeTemplateId, t1.id)
  assert.equal(mod.isActiveInkTemplateDirty.value, false)
  assert.equal(t1.params.decayScale, 92)
  assert.equal(t1.params.restDecay, 14)

  // 再留空自动递增为「墨融模板 2」
  const t2 = mod.pinInkDecayTemplate('')
  assert.ok(t2)
  assert.equal(t2.name, '墨融模板 2')

  // 自定义命名模板并修改后执行更新
  mod.setInkDecayParam('turbulenceOctaves', 6)
  assert.equal(mod.isActiveInkTemplateDirty.value, true)
  assert.equal(mod.updateInkDecayTemplate(), true)
  assert.equal(mod.isActiveInkTemplateDirty.value, false)
  assert.equal(t2.params.turbulenceOctaves, 6)

  // 修改后重置回已保存原值
  mod.setInkDecayParam('speed', 2.2)
  assert.equal(mod.isActiveInkTemplateDirty.value, true)
  mod.resetActiveInkTemplate()
  assert.equal(mod.isActiveInkTemplateDirty.value, false)
  assert.equal(mod.inkDecayState.params.speed, t2.params.speed)

  // 内置模板禁止更新和删除
  assert.equal(mod.updateInkDecayTemplate('ghost'), false)
  assert.equal(mod.deleteInkDecayTemplate('ghost'), false)

  // 删除当前激活的自定义模板，平滑回落到前一个模板
  assert.equal(mod.deleteInkDecayTemplate(t2.id), true)
  assert.equal(mod.inkDecayState.activeTemplateId, t1.id)
  assert.equal(mod.deleteInkDecayTemplate(t1.id), true)
  assert.equal(mod.inkDecayState.activeTemplateId, 'ghost')
}

// 4. 序列化 / 反序列化与 v1 历史配置兼容
{
  mod.applyInkDecayTemplate('silver')
  mod.setInkDecayParam('decayScale', 76)
  const pinned = mod.pinInkDecayTemplate('暗夜银墨')
  assert.ok(pinned)

  const json = mod.serializeInkDecayState(mod.inkDecayState)
  const restored = mod.deserializeInkDecayState(json)
  assert.equal(restored.version, 2)
  assert.equal(restored.activeTemplateId, pinned.id)
  assert.equal(restored.params.decayScale, 76)
  assert.equal(restored.templates.length, 1)
  assert.equal(restored.templates[0].name, '暗夜银墨')

  // v1 旧持久化平滑升级
  const migrated = mod.deserializeInkDecayState(JSON.stringify({ preset: 'amber', decayIntensity: 1.25, speed: 1.1 }))
  assert.equal(migrated.version, 2)
  assert.equal(migrated.activeTemplateId, 'amber')
  assert.equal(migrated.params.speed, 1.1)
  assert.equal(migrated.params.colorBack, '#0d0b09')

  // 损坏 JSON 安全回退到默认宣白水墨
  const broken = mod.deserializeInkDecayState('{bad json')
  assert.equal(broken.activeTemplateId, 'ghost')
  assert.equal(broken.params.colorBack, '#ffffff')
}

console.log('通过：墨融全套 19 项参数边界、4 套内置零蓝调模板、自定义模板 CRUD 与序列化/反序列化校验全部通过')
