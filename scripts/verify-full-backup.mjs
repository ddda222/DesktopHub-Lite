#!/usr/bin/env node
/**
 * 一键完整迁移包（`.zip`）前端纯逻辑与前后端契约守卫校验（零新增依赖）：
 * 1. localStorage 白名单采集、非白名单与超限值过滤、自定义预设数统计
 * 2. JSON 敏感密钥字段递归脱敏（apiKey / token / secret / password 等）
 * 3. 白名单恢复合并（拦截非白名单键与超限值、保留已有本机未覆盖键）
 * 4. 辅助纯函数校验（默认全选 / 至少一项 / 体积与时间格式化）
 * 5. 前后端命令契约、安全红线（零 keyring、CRC32、Zip Slip、pre-restore 快照）与 UI 规范守卫
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

async function loadFullBackupModule() {
  const fullPath = path.join(root, 'src/lib/fullBackup.ts')
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  const tauriCoreStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export const invoke = async () => { throw new Error("stub invoke"); };',
    'utf8'
  ).toString('base64')}`
  const patched = outputText.replace(
    /['"]@tauri-apps\/api\/core['"]/g,
    JSON.stringify(tauriCoreStubUrl)
  )
  const modUrl = `data:text/javascript;base64,${Buffer.from(patched, 'utf8').toString('base64')}`
  return import(modUrl)
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value))
    },
  }
}

test('1. collectFrontendBackupPayload 仅采集白名单键、过滤超限值并统计主题预设', async () => {
  const mod = await loadFullBackupModule()
  const oversized = 'x'.repeat(mod.MAX_FRONTEND_STORAGE_VALUE_CHARS + 16)
  const presetsJson = JSON.stringify({
    activePresetId: 'p1',
    presets: [
      { id: 'p1', name: '石墨', vars: { apiKey: 'sk-leak-should-strip', enabled: true } },
      { id: 'p2', name: '亚克力', vars: { enabled: true } },
    ],
  })
  const storage = createMemoryStorage({
    'dh-theme-custom-vars-v1': JSON.stringify({ enabled: true, accent: '#5a8fff' }),
    'dh-theme-custom-v3-v1': JSON.stringify({ schemaVersion: 3 }),
    'desktophub-lite-theme-custom-presets-v1': presetsJson,
    'dh-lite-ql-reader-theme': 'light',
    'dhl.desktopFiles.viewMode': 'grid',
    'desktophub.graphiteTone.v1': 'light',
    // 超出长度上限的白名单键应被跳过
    'desktophub.innerLitConfig.v1': oversized,
    // 非白名单键与大图缓存绝不进入迁移包
    'dh-theme-custom-bg-image-v1': 'data:image/png;base64,AAAA',
    'temp-runtime-cache': 'ignore-me',
  })

  const payload = mod.collectFrontendBackupPayload(storage)
  assert.equal(payload.schemaVersion, 1)
  assert.equal(payload.customThemePresetCount, 2)
  assert.equal(payload.storage['dh-lite-ql-reader-theme'], 'light')
  assert.equal(payload.storage['dhl.desktopFiles.viewMode'], 'grid')
  assert.equal(payload.storage['desktophub.graphiteTone.v1'], 'light')
  assert.equal('dh-theme-custom-bg-image-v1' in payload.storage, false)
  assert.equal('temp-runtime-cache' in payload.storage, false)
  assert.equal('desktophub.innerLitConfig.v1' in payload.storage, false)
  assert.ok(payload.skippedKeys.includes('desktophub.innerLitConfig.v1'))

  // 确认敏感字段已脱敏剥离
  assert.equal(payload.storage['desktophub-lite-theme-custom-presets-v1'].includes('sk-leak'), false)
  assert.ok(payload.strippedSecretPaths.some((p) => p.includes('apiKey')))
})

test('2. sanitizeFrontendJsonSecrets 递归脱敏敏感键且保留普通配置', async () => {
  const mod = await loadFullBackupModule()
  const input = {
    provider: 'deepseek',
    apiKey: 'sk-123',
    nested: {
      access_token: 'tok-abc',
      oauthToken: 'oauth-xyz',
      password: 'pw',
      normalLabel: '保留我',
    },
    items: [{ clientSecret: 'cs-1', title: '主题A' }],
  }
  const { value, strippedPaths } = mod.sanitizeFrontendJsonSecrets(input)
  assert.equal(value.provider, 'deepseek')
  assert.equal(value.apiKey, '')
  assert.equal(value.nested.access_token, '')
  assert.equal(value.nested.oauthToken, '')
  assert.equal(value.nested.password, '')
  assert.equal(value.nested.normalLabel, '保留我')
  assert.equal(value.items[0].clientSecret, '')
  assert.equal(value.items[0].title, '主题A')
  assert.equal(strippedPaths.length, 5)
})

test('3. applyFrontendBackupPayload 仅写回安全白名单键并保留未覆盖的已有本机键', async () => {
  const mod = await loadFullBackupModule()
  const target = createMemoryStorage({
    'dhl.desktopFiles.viewMode': 'list',
    'local-only-key': 'keep-untouched',
  })
  const payload = {
    schemaVersion: 1,
    storage: {
      'dh-lite-ql-reader-theme': 'light',
      'desktophub.graphiteTone.v1': 'dark',
      'dh-theme-custom-vars-v1': JSON.stringify({ enabled: true, secret: 'should-be-stripped' }),
      'desktophub.innerLitConfig.v1': 'y'.repeat(mod.MAX_FRONTEND_STORAGE_VALUE_CHARS + 1),
      'evil-key': 'blocked',
      'dh-theme-custom-migrated-v1': 123, // 非字符串应跳过
    },
  }
  const res = mod.applyFrontendBackupPayload(payload, target, { skipDomSync: true })
  assert.deepEqual(res.appliedKeys.sort(), ['desktophub.graphiteTone.v1', 'dh-lite-ql-reader-theme', 'dh-theme-custom-vars-v1'].sort())
  assert.ok(res.skippedKeys.includes('evil-key'))
  assert.ok(res.skippedKeys.includes('desktophub.innerLitConfig.v1'))
  assert.ok(res.skippedKeys.includes('dh-theme-custom-migrated-v1'))
  assert.equal(target.getItem('dh-lite-ql-reader-theme'), 'light')
  assert.equal(target.getItem('desktophub.graphiteTone.v1'), 'dark')
  assert.equal(target.getItem('dhl.desktopFiles.viewMode'), 'list')
  assert.equal(target.getItem('local-only-key'), 'keep-untouched')
  assert.equal(target.getItem('evil-key'), null)
  assert.equal(target.getItem('dh-theme-custom-vars-v1').includes('should-be-stripped'), false)
  assert.ok(res.strippedSecretPaths.some((p) => p.includes('secret')))
})

test('4. 辅助纯函数校验（默认勾选 / 体积与时间格式化）', async () => {
  const mod = await loadFullBackupModule()
  const defaults = mod.createDefaultImportOptions()
  assert.equal(mod.hasAnyImportOptionSelected(defaults), true)
  assert.equal(
    mod.hasAnyImportOptionSelected({
      restoreConfigs: false,
      restoreRouting: false,
      restoreExpenses: false,
      restoreThemeAssets: false,
      restoreFrontendPreferences: false,
    }),
    false
  )
  assert.equal(mod.formatBackupSize(512), '512 B')
  assert.equal(mod.formatBackupSize(2048), '2.0 KiB')
  assert.equal(mod.formatBackupSize(2 * 1024 * 1024), '2.00 MiB')
  assert.equal(mod.formatBackupTimestamp(''), '未知时间')
  assert.match(mod.formatBackupTimestamp('2026-12-25T06:30:00Z'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})

test('5. 前后端命令契约、安全红线与 ConfigBackup UI 规范守卫', () => {
  const rs = read('src-tauri/src/full_backup.rs')
  const tsBridge = read('src/lib/fullBackup.ts')
  const ui = read('src/features/settings/ConfigBackup.tsx')

  // 三条命令名严格一致
  for (const cmd of [
    'full_backup_export_zip',
    'full_backup_inspect_zip',
    'full_backup_import_zip',
  ]) {
    assert.ok(rs.includes(`pub async fn ${cmd}(`), `full_backup.rs 缺少命令 ${cmd}`)
    assert.ok(tsBridge.includes(`'${cmd}'`), `fullBackup.ts 未调用命令 ${cmd}`)
  }

  // Rust 安全红线：零 keyring、零 unsafe、零 rfd、含 CRC32/ZipSlip/pre-restore/单元测试
  // 先剥离注释再做关键词扫描，避免文档注释中的「零 unsafe」/「不含 keyring」触发误报
  const rsCode = rs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.equal(/use\s+keyring|keyring::/.test(rsCode), false, 'full_backup.rs 严禁引用 keyring 读取系统凭据')
  assert.equal(/\bunsafe\b/.test(rsCode), false, 'full_backup.rs 不得包含 unsafe 代码')
  assert.equal(/rfd::/.test(rsCode), false, 'full_backup.rs 必须复用 tauri_plugin_dialog 而非引入 rfd')
  assert.ok(rsCode.includes('0xEDB8_8320') && rsCode.includes('0x0800'), '缺少 CRC32 或 UTF-8 ZIP 标志')
  assert.ok(rsCode.includes('pre-restore-'), '缺少还原前快照备份目录 pre-restore-*')
  assert.ok(rsCode.includes('preserve_existing_local_secrets'), '缺少本机非空密钥智能保留逻辑')
  assert.ok(rsCode.includes('#[cfg(test)]'), '缺少 Rust 单元测试')

  // 前端 UI 红线：无 TODO/FIXME、无 transition-all、保留原有单 JSON 备份、使用 UiButton 与 aria-live
  assert.equal(/\b(?:TODO|FIXME)\b/.test(ui), false, 'ConfigBackup.tsx 不得包含 TODO/FIXME')
  assert.equal(/\b(?:TODO|FIXME)\b/.test(tsBridge), false, 'fullBackup.ts 不得包含 TODO/FIXME')
  assert.equal(/transition-all|transition:\s*all/.test(ui), false, 'ConfigBackup.tsx 不得使用 transition-all')
  assert.ok(ui.includes('export_configuration') && ui.includes('apply_configuration_import'), '必须保留原有单 JSON 配置备份流程')
  assert.ok(ui.includes('UiButton') && ui.includes('aria-live="polite"'), '必须使用 UiButton 与内嵌 aria-live 提示条')
  assert.ok(ui.includes('不含明文密钥'), '缺少安全提示短标签')
  assert.ok(ui.includes('tabular-nums'), '数量胶囊与统计值应启用 tabular-nums')
})

test('6. 极简石墨明暗偏好：迁移包还原跨窗口广播、非法值归一化、matchMedia 保活与 storage clear 处理', () => {
  const backupSrc = read('src/lib/fullBackup.ts')
  const toneSrc = read('src/lib/graphiteTone.ts')
  assert.match(backupSrc, /toneMod\.reloadGraphiteTonePref\(\{\s*broadcast:\s*true\s*\}\)/)
  assert.match(toneSrc, /let lightMediaQuery:\s*MediaQueryList \| null = null/)
  assert.match(toneSrc, /getLightMediaQuery\(\)\?\.addEventListener\('change',\s*syncGraphiteToneAttribute\)/)
  assert.match(toneSrc, /if \(e\.key === null \|\| e\.key === GRAPHITE_TONE_STORAGE_KEY\)/)
  assert.match(toneSrc, /if \(raw !== null && raw !== pref\)[\s\S]{0,160}setItem\(GRAPHITE_TONE_STORAGE_KEY,\s*pref\)/)
  assert.match(toneSrc, /if \(options\.broadcast\)[\s\S]{0,140}emitHost\(SYNC_EVENT/)
})
