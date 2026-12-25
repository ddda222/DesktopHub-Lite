#!/usr/bin/env node
/**
 * Gmail OAuth 443 API 前端纯逻辑与前后端契约静态守卫测试（零外部依赖）：
 * 1. Google client_secret_*.json 解析（installed / web / flat）与非法拦截且绝不回显密钥
 * 2. 手动 Client ID / Secret 校验与脱敏预览
 * 3. 账号通道徽标映射（Gmail 443 API / 993 IMAP / 旧数据缺省兼容 / QQ 无徽标）
 * 4. 前后端 IPC 命令对齐、最小只读 scope 守卫、像素红线与无 TODO/FIXME 守卫
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

async function loadMailOAuthModule() {
  const rawTs = read('src/lib/desktop/mailOAuth.ts')
  const jsCode = stripTypeScriptTypes(rawTs, { mode: 'transform' })
  const tauriCoreStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export async function invoke() { throw new Error("stubbed in unit test"); }',
    'utf8'
  ).toString('base64')}`
  const patched = jsCode.replace(/['"]@tauri-apps\/api\/core['"]/g, JSON.stringify(tauriCoreStubUrl))
  const modUrl = `data:text/javascript;base64,${Buffer.from(patched, 'utf8').toString('base64')}`
  return await import(modUrl)
}

test('1. parseGoogleOAuthClientJson 支持 installed/web/flat 并严防密钥回显', async () => {
  const { parseGoogleOAuthClientJson } = await loadMailOAuthModule()

  const installed = parseGoogleOAuthClientJson(
    JSON.stringify({
      installed: {
        client_id: '1234567890-desktop.apps.googleusercontent.com',
        client_secret: 'GOCSPX-secret-installed',
        redirect_uris: ['http://localhost']
      }
    })
  )
  assert.equal(installed.ok, true)
  assert.equal(installed.value.source, 'installed')
  assert.equal(installed.value.clientId, '1234567890-desktop.apps.googleusercontent.com')
  assert.equal(installed.value.clientSecret, 'GOCSPX-secret-installed')

  const web = parseGoogleOAuthClientJson(
    JSON.stringify({
      web: {
        client_id: '9876543210-web.apps.googleusercontent.com',
        client_secret: '   '
      }
    })
  )
  assert.equal(web.ok, true)
  assert.equal(web.value.source, 'web')
  assert.equal(web.value.clientSecret, null)

  const flat = parseGoogleOAuthClientJson(
    JSON.stringify({
      client_id: '1111222233-flat.apps.googleusercontent.com',
      client_secret: 'GOCSPX-flat'
    })
  )
  assert.equal(flat.ok, true)
  assert.equal(flat.value.source, 'flat')

  // 非法 JSON / 缺字段 / 错误域名 / 含空白均被拦截且错误信息不包含明文 secret
  const badCases = [
    '',
    '{"installed":{"client_secret":"GOCSPX-LEAK-A"',
    '[]',
    JSON.stringify({ installed: { client_secret: 'GOCSPX-LEAK-B' } }),
    JSON.stringify({
      installed: { client_id: 'bad-id.example.com', client_secret: 'GOCSPX-LEAK-C' }
    }),
    JSON.stringify({
      installed: {
        client_id: '1234567890-ok.apps.googleusercontent.com',
        client_secret: 'GOCSPX-BAD SECRET WITH SPACE'
      }
    })
  ]
  for (const raw of badCases) {
    const res = parseGoogleOAuthClientJson(raw)
    assert.equal(res.ok, false, `预期被拦截但通过：${raw}`)
    assert.equal(res.error.includes('GOCSPX-'), false, `错误文案不得回显 client_secret：${res.error}`)
  }
})

test('2. validateManualOAuthClient 与 maskOAuthClientId 行为正确', async () => {
  const { validateManualOAuthClient, maskOAuthClientId } = await loadMailOAuthModule()

  assert.equal(validateManualOAuthClient('').ok, false)
  assert.equal(validateManualOAuthClient('foo.example.com').ok, false)

  const okNoSecret = validateManualOAuthClient('1234567890-abc.apps.googleusercontent.com', '')
  assert.equal(okNoSecret.ok, true)
  assert.equal(okNoSecret.value.clientSecret, null)

  const okWithSecret = validateManualOAuthClient(
    '1234567890-abc.apps.googleusercontent.com',
    '  GOCSPX-123  '
  )
  assert.equal(okWithSecret.ok, true)
  assert.equal(okWithSecret.value.clientSecret, 'GOCSPX-123')

  assert.equal(
    maskOAuthClientId('1234567890-abc.apps.googleusercontent.com'),
    '12345678….apps.googleusercontent.com'
  )
  assert.equal(maskOAuthClientId('short.apps.googleusercontent.com'), 'short.apps.googleusercontent.com')
  assert.equal(maskOAuthClientId(''), '')
})

test('3. getMailChannelBadge 正确映射 Gmail 443 API / 993 IMAP 与 QQ', async () => {
  const { getMailChannelBadge } = await loadMailOAuthModule()

  assert.deepEqual(getMailChannelBadge({ provider: 'gmail', authMode: 'oauth_api' }), {
    label: '443 API',
    mode: 'oauth_api',
    isApi: true
  })
  assert.deepEqual(getMailChannelBadge({ provider: 'gmail', authMode: 'imap' }), {
    label: '993 IMAP',
    mode: 'imap',
    isApi: false
  })
  // 旧数据缺省 authMode 必须兼容为 993 IMAP
  assert.deepEqual(getMailChannelBadge({ provider: 'gmail' }), {
    label: '993 IMAP',
    mode: 'imap',
    isApi: false
  })
  assert.equal(getMailChannelBadge({ provider: 'qq' }), null)
  assert.equal(getMailChannelBadge({ provider: 'qq', authMode: 'imap' }), null)
})

test('4. 前后端 IPC 对齐、最小只读 scope 与像素红线守卫', () => {
  const libRs = read('src-tauri/src/lib.rs')
  const mailRs = read('src-tauri/src/mail.rs')
  const oauthRs = read('src-tauri/src/mail/gmail_oauth.rs')
  const oauthTs = read('src/lib/desktop/mailOAuth.ts')
  const mailSettings = read('src/features/settings/MailSettings.tsx')

  const commands = [
    'mail_gmail_oauth_config_status',
    'mail_gmail_oauth_save_client',
    'mail_gmail_oauth_clear_client',
    'mail_gmail_oauth_bind_start',
    'mail_gmail_oauth_bind_cancel'
  ]
  for (const cmd of commands) {
    assert.ok(libRs.includes(`mail::${cmd}`), `lib.rs 缺少注册命令：${cmd}`)
    assert.ok(mailRs.includes(`fn ${cmd}`), `mail.rs 缺少命令实现：${cmd}`)
    assert.ok(oauthTs.includes(`'${cmd}'`), `mailOAuth.ts 缺少 IPC 调用：${cmd}`)
  }

  // 严格限定只读 scope，禁止出现写/删/发信/修改权限
  assert.ok(
    oauthRs.includes('https://www.googleapis.com/auth/gmail.readonly'),
    'gmail_oauth.rs 必须使用 gmail.readonly 只读权限'
  )
  for (const forbiddenScope of [
    'gmail.modify',
    'gmail.send',
    'gmail.compose',
    'https://mail.google.com/'
  ]) {
    assert.equal(oauthRs.includes(forbiddenScope), false, `严禁申请越权 scope：${forbiddenScope}`)
  }

  // 前端严禁 TODO/FIXME、transition-all 或非 4px 网格圆角
  for (const [name, src] of [
    ['src/lib/desktop/mailOAuth.ts', oauthTs],
    ['src/features/settings/MailSettings.tsx', mailSettings]
  ]) {
    assert.equal(/\b(?:TODO|FIXME)\b/.test(src), false, `${name} 不得包含 TODO/FIXME`)
    assert.equal(/transition\s*:\s*all\b|\btransition-all\b/.test(src), false, `${name} 不得使用 transition:all`)
    assert.equal(/\brounded-\[(?:5|7|9)px\]/.test(src), false, `${name} 不得使用违规圆角`)
  }
})
