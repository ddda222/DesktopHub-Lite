import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = fs.readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8')
// 第十二轮：applyUiState 的主题校验改为调用 themes.ts 的 normalizeThemeMode（唯一来源），离线转译后注入 vm 上下文。
const storeThemesSource = fs.readFileSync(new URL('../src/lib/themes.ts', import.meta.url), 'utf8')
const storeThemesMod = ts.transpileModule(storeThemesSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const storeThemesCtx = { exports: {} }
vm.runInNewContext(storeThemesMod, storeThemesCtx)
const normalizeThemeMode = storeThemesCtx.exports.normalizeThemeMode
function subject(names, bindings, declarations = '', text = source) {
  const file = ts.createSourceFile('subject.ts', text, ts.ScriptTarget.Latest, true)
  const found = new Map()
  const visit = node => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text) && !found.has(node.name.text)) {
      found.set(node.name.text, node.getText(file))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  const bodies = names.map(name => found.get(name)).filter(Boolean)
  assert.equal(bodies.length, names.length)
  const script = ts.transpileModule(declarations + '\n' + bodies.join('\n') + '\nexports.test = { ' + names.join(',') + ' }', { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const context = { exports: {}, isDesktop: true, pushToast() {}, normalizeThemeMode, ...bindings }
  vm.runInNewContext(script, context)
  return context.exports.test
}
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b }); return { promise, resolve, reject } }
let failed = 0
async function test(name, run) { try { await run(); console.log('通过：'+name) } catch(e) { failed++; console.error('失败：'+name+' — '+e.message) } }
await test('翻译设置旧响应不能覆盖新响应', async()=> {
  const jobs=[deferred(),deferred()], state={}; let index=0
  const api=subject(['refreshTranslationSettings'],{state,invokeHost:()=>jobs[index++].promise},'let translationSettingsRefresh=0')
  const first=api.refreshTranslationSettings(),second=api.refreshTranslationSettings();jobs[1].resolve({model:'new'});await second;jobs[0].resolve({model:'old'});await first
  assert.equal(state.translationSettings.model,'new')
})
await test('清空返回期间新增的剪贴板记录仍保留', async()=> {
  const state={clips:[{id:'old'}],ui:{detailId:'old'}}
  const api=subject(['clearClips'],{state,invokeHost:async()=>{state.clips=[{id:'new'}]},refreshClipboard:async()=>{state.clips=[{id:'new'}]}})
  await api.clearClips();assert.equal(state.clips[0]?.id,'new')
})
await test('同一应用启动中重复点击只调用一次且允许失效路径重新核对', async()=> {
  const job=deferred();let calls=0;const api=subject(['launchApp'],{invokeHost:()=>{calls++;return job.promise}},'const launchingApps=new Set<string>()')
  const app={id:'a',name:'示例',broken:true};const first=api.launchApp(app);const second=api.launchApp(app);assert.equal(calls,1);job.resolve({launched:true,reason:''});await Promise.all([first,second])
})
await test('旧入口排序在保存成功前不修改当前列表',async()=> {
  const state={apps:[{id:'a'},{id:'b'}]};let requested=false
  const api=subject(['reorderApps'],{state,persistOrder(){},reorderVisibleApps:async()=>{requested=true;return false}})
  api.reorderApps('a','b');assert.equal(state.apps[0].id,'a');assert.equal(requested,true)
})
await test('声音写入期间合并后续音量并最终写入最后值',async()=> {
  const text=fs.readFileSync(new URL('../src/features/audio/AudioMixer.vue',import.meta.url),'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
  const jobs=[deferred(),deferred()],calls=[],row={id:'a',name:'示例',volume:10};const refs={sessions:{value:[row]},busy:{value:false},exclusive:{value:false},drafts:{value:{a:80}},error:{value:''},notice:{value:''},warnings:{value:[]}}
  const api=subject(['update'],{...refs,setNotice:text=>{refs.notice.value=text},invokeHost:(_command,args)=>{calls.push(args);return jobs[calls.length-1].promise}},'let sequence=0, disposed=false, writingSession=false; const queuedUpdates=new Map(); const draftVersions={};',text)
  const first=api.update(row,20);api.update(row,50);api.update(row,80);jobs[0].resolve({...row,volume:20});for(let n=0;n<5;n++)await Promise.resolve();assert.equal(calls.length,2);assert.equal(calls[1].volume,80);jobs[1].resolve({...row,volume:80});await first;assert.equal(row.volume,80);assert.equal(refs.busy.value,false)
})
const configurationSource=fs.readFileSync(new URL('../src/features/settings/ConfigBackup.vue',import.meta.url),'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
await test('取消配置预览只释放令牌，不提交恢复',async()=> {
  const calls=[],preview={value:{token:'one'}},feedback={value:''}
  const api=subject(['cancel','discard'],{preview,feedback,busy:{value:null},failed:{value:false},importButton:{value:null},nextTick:async(fn)=>fn?.(),invokeHost:async(command,args)=>calls.push([command,args])},'let sequence=0',configurationSource)
  await api.cancel();assert.equal(preview.value,null);assert.equal(calls.length,1);assert.equal(calls[0][0],'cancel_configuration_import');assert.equal(calls[0][1].token,'one')
})
await test('关闭设置后的迟到导入预览被丢弃并释放',async()=> {
  const job=deferred(),calls=[],preview={value:null},busy={value:null}
  const api=subject(['choose','cancel','discard'],{preview,busy,feedback:{value:''},failed:{value:false},props:{blocked:false},importButton:{value:null},previewHeading:{value:null},nextTick:async(fn)=>fn?.(),invokeHost:async(command,args)=>{calls.push([command,args]);if(command==='preview_configuration_import')return job.promise}},'let sequence=0',configurationSource)
  const choosing=api.choose();await api.cancel();job.resolve({token:'late'});await choosing;assert.equal(preview.value,null);assert.equal(busy.value,null);assert.equal(calls.at(-1)[0],'cancel_configuration_import');assert.equal(calls.at(-1)[1].token,'late')
})
await test('配置恢复失败保留预览且可重试',async()=> {
  const preview={value:{token:'one'}},busy={value:null},failed={value:false}
  const api=subject(['apply'],{preview,busy,failed,feedback:{value:''},props:{blocked:false},state:{ui:{settingsOpen:true}},importButton:{value:null},nextTick:async(fn)=>fn?.(),invokeHost:async()=>{throw new Error('synthetic-write-failure')}},'',configurationSource)
  await api.apply();assert.equal(preview.value.token,'one');assert.equal(busy.value,null);assert.equal(failed.value,true)
})
await test('旧页面状态回退应用且不保留空面板，调音台保持可用',()=> {
  const state={ui:{},settings:{}}
  const api=subject(['applyUiState'],{state})
  api.applyUiState({islandPage:'compare',panel:'compare'});assert.equal(state.ui.islandPage,'applications');assert.equal(state.ui.panel,null)
  api.applyUiState({islandPage:'audio',panel:'audio'});assert.equal(state.ui.islandPage,'audio');assert.equal(state.ui.panel,'audio')
})
await test('常用短语刷新旧响应不能覆盖新响应',async()=> {
  const jobs=[deferred(),deferred()],state={snippets:[],snippetGroups:['未分组'],ui:{snippetGroup:'全部'}};let index=0
  const api=subject(['applySnippets','refreshSnippets'],{state,invokeHost:()=>jobs[index++].promise},'let snippetsRefresh=0')
  const first=api.refreshSnippets(),second=api.refreshSnippets()
  jobs[1].resolve({groups:['未分组','代码'],entries:[{id:'new',title:'新',content:'c',group:'代码',pinned:false,updatedAt:2}]});await second
  jobs[0].resolve({groups:['未分组'],entries:[{id:'old',title:'旧',content:'c',group:'未分组',pinned:false,updatedAt:1}]});await first
  assert.equal(state.snippets[0]?.id,'new');assert.deepEqual([...state.snippetGroups],['未分组','代码'])
})
await test('常用短语保存与排序在落盘失败时保持原内存不变',async()=> {
  const state={snippets:[{id:'a',title:'A',content:'1',group:'未分组',pinned:false,updatedAt:1},{id:'b',title:'B',content:'2',group:'未分组',pinned:false,updatedAt:2}],snippetGroups:['未分组'],ui:{snippetGroup:'全部'}}
  const api=subject(['applySnippets','saveSnippet','reorderVisibleSnippets'],{state,invokeHost:async()=>{throw new Error('disk-error')}},'')
  assert.equal(await api.saveSnippet({title:'C',content:'3',group:'未分组',pinned:false}),false)
  assert.equal(await api.reorderVisibleSnippets(['a','b'],'a','b'),false)
  assert.deepEqual(state.snippets.map(s=>s.id),['a','b'])
})
await test('常用短语前端预览单趟替换变量且保留未知语法',()=> {
  const api=subject(['hasSnippetVariables','renderSnippetPreview'],{},'const KNOWN_SNIPPET_VARS = new Set(["date","time","datetime","weekday","clipboard"])')
  assert.equal(api.hasSnippetVariables('{{ item.name }}'),false)
  assert.equal(api.hasSnippetVariables('{{{date}}}'),true)
  const fixed=new Date(2026,10,18,14,5,9)
  assert.equal(api.renderSnippetPreview('[{{date}} {{time}}] {{clipboard}} {{ user.id }}','含 {{date}} 原文',fixed),'[2026-11-18 14:05:09] 含 {{date}} 原文 {{ user.id }}')
})
const telemetrySource=fs.readFileSync(new URL('../src/features/island/telemetryReadout.ts',import.meta.url),'utf8')
await test('胶囊微读数智能浮现具备进入与回落回差及 3 秒最短保持期',()=> {
  const mod=ts.transpileModule(telemetrySource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const ctx={exports:{}};vm.runInNewContext(mod,ctx);const api=ctx.exports
  const prefs={telemetryMode:'smart',telemetryNet:true,telemetryCpu:true,telemetryMemory:true}
  // 闲置低水位不唤醒
  let step=api.stepSmartTelemetry({netState:'ready',downBps:8192,upBps:2048,cpuPercent:12,memoryPercent:55},prefs,0)
  assert.deepEqual({...step},{active:false,nextHold:0})
  // 下载达到 120 KB/s（>=64 KB/s）立即唤醒并置 3 秒保持
  step=api.stepSmartTelemetry({netState:'ready',downBps:120*1024,upBps:1024,cpuPercent:10,memoryPercent:55},prefs,step.nextHold)
  assert.deepEqual({...step},{active:true,nextHold:3})
  // 回落到 45 KB/s（处于 32~64 KB/s 回差区间）继续稳定保持，不减计数
  step=api.stepSmartTelemetry({netState:'ready',downBps:45*1024,upBps:1024,cpuPercent:10,memoryPercent:55},prefs,step.nextHold)
  assert.deepEqual({...step},{active:true,nextHold:3})
  // 完全跌回 0 B/s 后保持 2 拍可见，第 3 拍才平滑收回，不每秒闪烁
  const calm={netState:'ready',downBps:0,upBps:0,cpuPercent:8,memoryPercent:55}
  step=api.stepSmartTelemetry(calm,prefs,step.nextHold);assert.deepEqual({...step},{active:true,nextHold:2})
  step=api.stepSmartTelemetry(calm,prefs,step.nextHold);assert.deepEqual({...step},{active:true,nextHold:1})
  step=api.stepSmartTelemetry(calm,prefs,step.nextHold);assert.deepEqual({...step},{active:false,nextHold:0})
  // 常驻模式即使 0 流量也保持可见，关闭模式始终隐藏
  assert.equal(api.stepSmartTelemetry(calm,{...prefs,telemetryMode:'always'},0).active,true)
  assert.equal(api.stepSmartTelemetry(calm,{...prefs,telemetryMode:'off'},3).active,false)
})
await test('胶囊微读数按勾选指标数量格式化单行文案且诚实反馈未知状态',()=> {
  const mod=ts.transpileModule(telemetrySource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const ctx={exports:{}};vm.runInNewContext(mod,ctx);const api=ctx.exports
  const full=api.buildTelemetryReadout({netState:'ready',downBps:12.4*1024*1024,upBps:200*1024,cpuPercent:42,memoryPercent:68},{telemetryMode:'smart',telemetryNet:true,telemetryCpu:true,telemetryMemory:true})
  assert.equal(full.metricCount,3)
  assert.equal(full.text,'↓ 12.4M · CPU 42% · 内存 68%')
  // 上传占主导时切换 ↑ 指示，单指标使用完整 MB/s 单位
  const upOnly=api.buildTelemetryReadout({netState:'ready',downBps:10*1024,upBps:3.5*1024*1024,cpuPercent:90,memoryPercent:70},{telemetryMode:'always',telemetryNet:true,telemetryCpu:false,telemetryMemory:false})
  assert.equal(upOnly.metricCount,1)
  assert.equal(upOnly.text,'↑ 3.5 MB/s')
  // 网卡不可用时诚实显示未知，不伪造 0 KB/s
  const unavailable=api.buildTelemetryReadout({netState:'unavailable',downBps:null,upBps:null,cpuPercent:null,memoryPercent:null},{telemetryMode:'always',telemetryNet:true,telemetryCpu:false,telemetryMemory:false})
  assert.equal(unavailable.text,'网速 未知')
  // CPU 与内存段提供数值百分比用于进度条/双环/格栅动画
  assert.equal(full.segments.find(s=>s.metric==='cpu')?.percent,42)
  assert.equal(full.segments.find(s=>s.metric==='memory')?.percent,68)
  assert.equal(api.normalizeTelemetryStyle('bar'),'bar')
  assert.equal(api.normalizeTelemetryStyle('ring'),'ring')
  assert.equal(api.normalizeTelemetryStyle('pulse'),'pulse')
  assert.equal(api.normalizeTelemetryStyle('wave'),'wave')
  assert.equal(api.normalizeTelemetryStyle('dots'),'dots')
  assert.equal(api.normalizeTelemetryStyle('gauge'),'gauge')
  assert.equal(api.normalizeTelemetryStyle('tick'),'tick')
  assert.equal(api.normalizeTelemetryStyle('unknown'),'bar')
  // 新增样式与旧样式共存，顺序稳定供设置页按序渲染（跨 vm 域数组用字符串比较，避免原型不相等）
  assert.equal(api.TELEMETRY_STYLES.join(','),'bar,ring,pulse,text,wave,dots,gauge,tick')
})
await test('旧版已移除主题在状态同步时平滑降级为深色或浅色主题',()=>{
  const state={ui:{},settings:{}}
  const api=subject(['applyUiState'],{state})
  api.applyUiState({theme:'liquid'});assert.equal(state.settings.theme,'dark')
  api.applyUiState({theme:'scroll'});assert.equal(state.settings.theme,'light')
  api.applyUiState({theme:'neon'});assert.equal(state.settings.theme,'neon')
  api.applyUiState({theme:'crystal'});assert.equal(state.settings.theme,'crystal')
  api.applyUiState({theme:'ink'});assert.equal(state.settings.theme,'ink')
})
await test('普通设置入口打开通用，应用管理入口打开指定页', () => {
  const requested = []
  const api = subject(['openSettings'], { state: { ui: {} }, requestSettings: section => requested.push(section) })
  api.openSettings()
  api.openSettings('apps')
  assert.deepEqual(requested, ['general', 'apps'])
})
await test('切换标签后，重复的宿主状态不会把用户带回默认页', () => {
  const state = { ui: {}, settings: {} }
  const api = subject(['applyUiState'], { state }, 'let lastSettingsRequest = 0')
  const first = { settingsOpen: true, settingsRequest: [1, 'general'] }
  api.applyUiState(first)
  assert.equal(state.ui.settingsSection, 'general')
  state.ui.settingsSection = 'approvals'
  api.applyUiState(first)
  assert.equal(state.ui.settingsSection, 'approvals')
  api.applyUiState({ settingsOpen: true, settingsRequest: [2, 'apps'] })
  assert.equal(state.ui.settingsSection, 'apps')
})
await test('恢复灵动岛默认值只更新草稿，点应用后才提交', async () => {
  const component = fs.readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  const script = component.split('<script setup lang="ts">')[1].split('</script>')[0]
  const field = value => ({ value })
  const calls = []
  const inputs = {
    appearance: field({ scale: 120 }), anchor: field('left'), hoverMs: field(800),
    leaveMs: field(900), reducedMotion: field(true), saving: field(false),
    validSettings: field(true), applied: field(''), failed: field(false), feedback: field(''),
    signature: () => 'defaults', defaultIslandAppearance: () => ({ scale: 100 }),
    invokeHost: async (command, args) => { calls.push({ command, args }) },
  }
  const api = subject(['restore', 'save'], inputs, '', script)
  api.restore()
  assert.equal(inputs.appearance.value.scale, 100)
  assert.equal(calls.length, 0)
  await api.save()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'save_island_appearance')
  assert.equal(calls[0].args.appearance.scale, 100)
  assert.equal(calls[0].args.anchor, 'center')
})
const explanationSource = fs.readFileSync(new URL('../src/features/clipboard/error-explanation.ts', import.meta.url), 'utf8')
function explanationUi(invokeHost, isDesktop = true) {
  const api = subject(['useErrorExplanation'], { ref: require('vue').ref, invokeHost, isDesktop }, '', explanationSource)
  return api.useErrorExplanation()
}
await test('解释入口只打开所点的文字记录，图片和空文本不发起解释', () => {
  const calls = []
  const popover = fs.readFileSync(new URL('../src/features/clipboard/ClipboardPopover.vue', import.meta.url), 'utf8')
  const source = popover.split('<script setup lang="ts">')[1].split('</script>')[0]
  const api = subject(['explainClip'], {
    openDetail: id => calls.push(['detail', id]),
    explainError: id => calls.push(['explain', id]),
    nextTick: fn => fn(), explanationHeading: { value: null },
  }, '', source)
  api.explainClip({ id: 'image', kind: 'image' })
  api.explainClip({ id: 'blank', kind: 'text', text: '   ' })
  assert.deepEqual(calls, [])
  api.explainClip({ id: 'selected', kind: 'text', text: 'TypeError', note: '私人备注' })
  assert.deepEqual(calls, [['detail', 'selected'], ['explain', 'selected']])
})
await test('只在点击解释时提交选中记录，连点不会重复发送', async () => {
  const calls = [], reply = deferred()
  const ui = explanationUi((command, args) => { calls.push({ command, args }); return reply.promise })
  assert.equal(calls.length, 0)
  const pending = ui.start('selected')
  await ui.start('selected')
  await ui.submit()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'explain_clipboard_error')
  assert.deepEqual({ ...calls[0].args }, { id: 'selected', followUp: null })
  reply.resolve('第 12 行在读取空值')
  await pending
  assert.equal(ui.explanation.value.result, '第 12 行在读取空值')
})
await test('追问携带本条解释，失败后保留问题并允许重试', async () => {
  const calls = []
  const ui = explanationUi(async (_command, args) => {
    calls.push(args)
    if (calls.length === 2) throw new Error('请求超时')
    return calls.length === 1 ? '变量为空' : '先检查初始化步骤'
  })
  await ui.start('one')
  await ui.submit()
  assert.equal(calls.length, 1)
  ui.explanation.value.draft = ' 哪一步？ '
  await ui.submit()
  assert.match(ui.explanation.value.error, /请求超时/)
  assert.equal(ui.explanation.value.result, '变量为空')
  await ui.submit()
  assert.equal(calls[2].id, 'one')
  assert.deepEqual({ ...calls[2].followUp }, { explanation: '变量为空', question: '哪一步？' })
  assert.equal(ui.explanation.value.question, '哪一步？')
  assert.equal(ui.explanation.value.answer, '先检查初始化步骤')
  await ui.submit()
  assert.equal(calls.length, 3)
})
await test('退出解释并切换记录后，迟到的回复不会出现在新记录上', async () => {
  const first = deferred(), second = deferred()
  const ui = explanationUi((_command, args) => args.id === 'old' ? first.promise : second.promise)
  const oldRequest = ui.start('old')
  ui.close()
  const newRequest = ui.start('new')
  first.resolve('旧解释')
  await oldRequest
  assert.equal(ui.explanation.value.id, 'new')
  assert.equal(ui.explanation.value.result, '')
  assert.equal(ui.explanation.value.busy, true)
  second.resolve('新解释')
  await newRequest
  assert.equal(ui.explanation.value.result, '新解释')
})
await test('首次解释失败可重试，网页预览不会调用模型', async () => {
  let calls = 0
  const service = async () => { if (++calls === 1) throw new Error('请先配置模型'); return '解释成功' }
  const preview = explanationUi(service, false)
  await preview.start('one')
  assert.equal(calls, 0)
  const ui = explanationUi(service)
  await ui.start('one')
  assert.match(ui.explanation.value.error, /请先配置模型/)
  await ui.submit()
  assert.equal(ui.explanation.value.result, '解释成功')
})
const dismissSource = fs.readFileSync(new URL('../src/features/island/dismissGesture.ts', import.meta.url), 'utf8')
const dismissMod = ts.transpileModule(dismissSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const dismissCtx = { exports: {} }
vm.runInNewContext(dismissMod, dismissCtx)
const dismissApi = dismissCtx.exports
await test('空白翻译页不锁死自动收缩，加载中、有输入、有译文或报错时保持展开', () => {
  assert.equal(dismissApi.shouldKeepTranslationOpen({ status: 'idle', source: '   ', result: null, error: '' }), false)
  assert.equal(dismissApi.shouldKeepTranslationOpen({ status: 'loading', source: '', result: null, error: '' }), true)
  assert.equal(dismissApi.shouldKeepTranslationOpen({ status: 'idle', source: '你好', result: null, error: '' }), true)
  assert.equal(dismissApi.shouldKeepTranslationOpen({ status: 'done', source: '', result: { text: 'Hello' }, error: '' }), true)
  assert.equal(dismissApi.shouldKeepTranslationOpen({ status: 'error', source: '', result: null, error: '请求超时' }), true)
})
await test('窗口失焦保护矩阵：仅保护钉住、审批、文件忙碌、拖入、组字、翻译中与预览保活', () => {
  const base = {
    expanded: true, pinned: false, hasApproval: false, shelfBusy: false,
    receivingFiles: false, composing: false, translationLoading: false, previewKeepOpen: false
  }
  assert.equal(dismissApi.shouldAutoCollapseOnWindowBlur(base), true)
  assert.equal(dismissApi.shouldAutoCollapseOnWindowBlur({ ...base, expanded: false }), false)
  for (const flag of ['pinned', 'hasApproval', 'shelfBusy', 'receivingFiles', 'composing', 'translationLoading', 'previewKeepOpen']) {
    assert.equal(dismissApi.shouldAutoCollapseOnWindowBlur({ ...base, [flag]: true }), false)
  }
})
await test('底部拉条满足 1:1 跟手、边界橡皮筋阻尼、动量投影轻甩与减弱动态降级', () => {
  const linearPull = dismissApi.computeDismissPull(-20)
  assert.equal(linearPull.offsetY, -20)
  assert.equal(linearPull.ready, false)
  assert.ok(linearPull.scaleY < 1 && linearPull.scaleY >= 0.94)
  const overPull = dismissApi.computeDismissPull(-60)
  assert.ok(overPull.offsetY < -36 && overPull.offsetY > -60)
  assert.equal(overPull.ready, true)
  const downRubber = dismissApi.computeDismissPull(20)
  assert.ok(downRubber.offsetY > 0 && downRubber.offsetY < 20)
  assert.equal(downRubber.scaleY, 1)
  assert.equal(downRubber.ready, false)
  assert.equal(dismissApi.shouldCommitDismiss(-28, 0, true), true)
  assert.equal(dismissApi.shouldCommitDismiss(-12, -450, true), true)
  assert.equal(dismissApi.shouldCommitDismiss(-12, -50, true), false)
  assert.equal(dismissApi.shouldCommitDismiss(-12, -450, true, true), false)
  assert.equal(dismissApi.shouldCommitDismiss(-30, 0, true, true), true)
  assert.equal(dismissApi.shouldCommitDismiss(-40, -800, false), false)
})
await test('常用短语账密类别校验、密码保留与禁止删除内置类别', async () => {
  const calls = []
  const toasts = []
  const state = {
    snippets: [{ id: 'c1', kind: 'credential', title: '邮箱', content: '', account: 'u@example.com', hasPassword: true, group: '账密', pinned: false, updatedAt: 1 }],
    snippetGroups: ['未分组', '账密'],
    ui: { snippetGroup: '全部' }
  }
  const api = subject(
    ['applySnippets', 'saveSnippet', 'removeSnippetGroup', 'copySnippet'],
    {
      state,
      pushToast: (msg, kind) => toasts.push({ msg, kind }),
      invokeHost: async (command, args) => {
        calls.push({ command, args })
        if (command === 'save_snippet') {
          return {
            groups: ['未分组', '账密'],
            entries: [{ id: args.snippet.id || 'c-new', kind: args.snippet.kind, title: args.snippet.title, content: args.snippet.content, account: args.snippet.account, hasPassword: true, group: '账密', pinned: args.snippet.pinned, updatedAt: 2 }]
          }
        }
      }
    }
  )
  // 不可删除内置类别“账密”与“未分组”
  assert.equal(await api.removeSnippetGroup('未分组'), false)
  assert.equal(await api.removeSnippetGroup('账密'), false)
  // 新建账密缺少账号或密码均校验拦截，不发 IPC
  assert.equal(await api.saveSnippet({ kind: 'credential', title: '新账密', account: '  ', password: 'abc', content: '', group: '账密', pinned: false }), false)
  assert.equal(await api.saveSnippet({ kind: 'credential', title: '新账密', account: 'alice', password: '', content: '', group: '账密', pinned: false }), false)
  assert.equal(calls.length, 0)
  // 编辑已有账密不传 password（如置顶操作）允许保留原密码，并携带 kind 与 account
  assert.equal(await api.saveSnippet({ id: 'c1', kind: 'credential', title: '邮箱', account: 'u@example.com', content: '', group: '账密', pinned: true }), true)
  assert.equal(calls[0].command, 'save_snippet')
  assert.equal(calls[0].args.snippet.kind, 'credential')
  assert.equal(calls[0].args.snippet.password, undefined)
  // 账密分别复制账号与密码
  assert.equal(await api.copySnippet(state.snippets[0], false, 'account'), true)
  assert.equal(await api.copySnippet(state.snippets[0], false, 'password'), true)
  assert.equal(calls[1].args.field, 'account')
  assert.equal(calls[2].args.field, 'password')
  assert.match(toasts.at(-1).msg, /不记入剪贴板历史/)
})
await test('bootstrap 具备幂等与防重入保护，并发与重复调用只初始化一次', async () => {
  const job = deferred()
  let appCalls = 0
  const state = { ready: false, loadError: '', shortcuts: { bar: '', clipboard: '', translation: '', ocr: '' }, settings: {} }
  const api = subject(
    ['bootstrap'],
    {
      state,
      applyApps() {},
      refreshClipboard: async () => {},
      refreshSnippets: async () => {},
      refreshTranslationSettings: async () => {},
      applyUiState() {},
      invokeHost: async (command) => {
        if (command === 'list_applications') {
          appCalls++
          return job.promise
        }
        if (command === 'get_shortcuts') return { bar: 'Ctrl+Alt+Space', clipboard: 'Ctrl+Shift+V', translation: 'Ctrl+Shift+F', ocr: 'Ctrl+Shift+O', errors: [] }
        return {}
      }
    },
    'let bootstrapPromise: Promise<void> | null = null; let bootstrapForceQueued = false;'
  )
  const first = api.bootstrap()
  const second = api.bootstrap()
  assert.equal(appCalls, 1)
  job.resolve({ categories: [], apps: [] })
  await Promise.all([first, second])
  assert.equal(state.ready, true)
  await api.bootstrap()
  assert.equal(appCalls, 1)
})
await test('bootstrap 失败后可再次重试，且支持已就绪与在途期间的 force=true 强制重拉', async () => {
  let appCalls = 0
  let inFlightJob = null
  const state = { ready: false, loadError: '', shortcuts: { bar: '', clipboard: '', translation: '', ocr: '' }, settings: {} }
  const api = subject(
    ['bootstrap'],
    {
      state,
      applyApps() {},
      refreshClipboard: async () => {},
      refreshSnippets: async () => {},
      refreshTranslationSettings: async () => {},
      applyUiState() {},
      invokeHost: async (command) => {
        if (command === 'list_applications') {
          appCalls++
          if (appCalls === 1) throw new Error('synthetic-bootstrap-fail')
          if (appCalls === 3 && inFlightJob) return inFlightJob.promise
          return { categories: [], apps: [] }
        }
        if (command === 'get_shortcuts') return { bar: 'Ctrl+Alt+Space', clipboard: 'Ctrl+Shift+V', translation: 'Ctrl+Shift+F', ocr: 'Ctrl+Shift+O', errors: [] }
        return {}
      }
    },
    'let bootstrapPromise: Promise<void> | null = null; let bootstrapForceQueued = false;'
  )
  // 第 1 次失败：保持 ready=false 并记录错误，允许后续重试
  await api.bootstrap()
  assert.equal(appCalls, 1)
  assert.equal(state.ready, false)
  assert.match(state.loadError, /synthetic-bootstrap-fail/)
  // 第 2 次重试成功：恢复 ready=true 并清空错误
  await api.bootstrap()
  assert.equal(appCalls, 2)
  assert.equal(state.ready, true)
  assert.equal(state.loadError, '')
  // 已就绪后调用 force=true 强制重拉；且在途期间并发再次调用 force=true 会等当前轮结束后补拉一轮
  inFlightJob = deferred()
  const forcedFirst = api.bootstrap(true)
  assert.equal(appCalls, 3)
  const forcedSecond = api.bootstrap(true)
  inFlightJob.resolve({ categories: [], apps: [] })
  await Promise.all([forcedFirst, forcedSecond])
  assert.equal(appCalls, 4)
})
await test('灵动岛 sendGeometry 命中同键值去重后不会锁死，后续展开与切页 HRGN 仍可下发', async () => {
  const geometrySource = fs.readFileSync(new URL('../src/features/island/composables/useIslandGeometry.ts', import.meta.url), 'utf8')
  const calls = []
  const api = subject(
    ['sendGeometry', '__enqueue'],
    {
      resizeBar: async (width, height, regions) => {
        calls.push({ width, height, regions })
      }
    },
    'let disposed = false; let sending = false; let sendingPromise: Promise<void> | null = null; let sent = ""; let queued: any = undefined;',
    geometrySource + '\nfunction __enqueue(v: any) { queued = v }'
  )
  api.__enqueue({ width: 504, height: 620, regions: [{ x: 106, y: 2, width: 292, height: 34, radius: 4 }] })
  await api.sendGeometry()
  assert.equal(calls.length, 1)
  // 稳态重复上报相同几何，命中 sent === key 同步去重
  api.__enqueue({ width: 504, height: 620, regions: [{ x: 106, y: 2, width: 292, height: 34, radius: 4 }] })
  await api.sendGeometry()
  assert.equal(calls.length, 1)
  // 紧接着展开灵动岛与切剪贴板，必须继续下发新 HRGN（不得因去重锁死）
  api.__enqueue({ width: 504, height: 620, regions: [{ x: 12, y: 2, width: 480, height: 281, radius: 4 }] })
  await api.sendGeometry()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].regions[0].height, 281)
  api.__enqueue({ width: 504, height: 620, regions: [{ x: 12, y: 2, width: 480, height: 540, radius: 4 }] })
  await api.sendGeometry()
  assert.equal(calls.length, 3)
  assert.equal(calls[2].regions[0].height, 540)
})
await test('显卡温度预警与显存详情正确输出告警等级和悬浮提示', () => {
  const mod = ts.transpileModule(telemetrySource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const ctx = { exports: {} }
  vm.runInNewContext(mod, ctx)
  const api = ctx.exports
  const readout = api.buildTelemetryReadout(
    { netState: 'ready', downBps: 500 * 1024, upBps: 50 * 1024, cpuPercent: 30, gpuPercent: 45, gpuTempC: 86, gpuVramUsedMb: 6144, gpuVramTotalMb: 12288, gpuVramPercent: 50, memoryPercent: 52 },
    { telemetryMode: 'always', telemetryNet: true, telemetryCpu: true, telemetryGpu: true, telemetryMemory: true }
  )
  assert.equal(readout.metricCount, 4)
  const gpu = readout.segments.find(s => s.metric === 'gpu')
  assert.equal(gpu?.alertLevel, 'hot')
  assert.equal(gpu?.thermalAlert, true)
  assert.match(readout.tooltip, /86°C 高温预警/)
  assert.match(readout.tooltip, /显存 6\.0\/12\.0 GB \(50%\)/)
})
const shapeModSource = fs.readFileSync(new URL('../src/lib/islandShapes.ts', import.meta.url), 'utf8')
const shapeMod = ts.transpileModule(shapeModSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const shapeCtx = { exports: {} }
vm.runInNewContext(shapeMod, shapeCtx)
const shapeApi = shapeCtx.exports
await test('灵动岛形态 islandShape 默认值、持久化乐观更新与配置恢复兼容', async () => {
  assert.equal(shapeApi.normalizeIslandShape(undefined), 'floating')
  assert.equal(shapeApi.normalizeIslandShape('legacy-bar'), 'floating')
  assert.equal(shapeApi.normalizeIslandShape('notch'), 'notch')
  assert.equal(shapeApi.normalizeIslandShape('split'), 'split')

  const state = { ui: { islandShape: 'floating' }, settings: {} }
  const calls = []
  let failNext = false
  const api = subject(
    ['applyUiState', 'setIslandShape'],
    {
      state,
      normalizeIslandShape: shapeApi.normalizeIslandShape,
      requestIslandShape: async (shape) => {
        calls.push(shape)
        if (failNext) throw new Error('synthetic-shape-save-error')
      }
    },
    'let pendingShapeOps = 0; let latestShapeReq = 0;'
  )
  // 旧配置缺少 islandShape 字段时回退为 floating
  api.applyUiState({ islandPage: 'applications' })
  assert.equal(state.ui.islandShape, 'floating')
  // 合法形态同步生效，非法形态平滑降级
  api.applyUiState({ islandShape: 'notch', islandPage: 'applications' })
  assert.equal(state.ui.islandShape, 'notch')
  api.applyUiState({ islandShape: 'split', islandPage: 'applications' })
  assert.equal(state.ui.islandShape, 'split')
  api.applyUiState({ islandShape: 'invalid-shape', islandPage: 'applications' })
  assert.equal(state.ui.islandShape, 'floating')

  // 切换持久化成功
  api.setIslandShape('notch')
  assert.equal(state.ui.islandShape, 'notch')
  await Promise.resolve()
  assert.deepEqual(calls, ['notch'])

  // 持久化失败时自动回滚至原形态
  failNext = true
  api.setIslandShape('split')
  assert.equal(state.ui.islandShape, 'split')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(state.ui.islandShape, 'notch')
})

const notchPathSource = fs.readFileSync(new URL('../src/features/island/notchPath.ts', import.meta.url), 'utf8')
const notchMod = ts.transpileModule(notchPathSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const notchCtx = { exports: {} }
vm.runInNewContext(notchMod, notchCtx)
const notchApi = notchCtx.exports
await test('notchPath 单路径几何覆盖四大主力主题与全停靠边，路径闭合有效且无越界/NaN', () => {
  const variants = ['telemetry', 'mecha', 'pixel', 'blueprint', 'standard', 'neon']
  const anchors = ['center', 'left', 'right']
  const cases = [
    { label: '收起态', width: 320, height: 34, expandRatio: 0, line: false },
    { label: '展开态', width: 516, height: 320, expandRatio: 1, line: false },
    { label: '母舰顶栏', width: 508, height: 46, expandRatio: 0.14, line: false },
    { label: '细线避让', width: 120, height: 8, expandRatio: 0, line: true }
  ]
  const numRe = /-?\d+(?:\.\d+)?/g
  for (const variant of variants) {
    for (const anchor of anchors) {
      for (const spec of cases) {
        const res = notchApi.buildNotchPath({
          width: spec.width,
          height: spec.height,
          variant,
          anchor,
          expandRatio: spec.expandRatio,
          line: spec.line
        })
        // 闭合填充路径与连续描边路径非空、不含 NaN/Infinity
        assert.ok(res.fillPath.startsWith('M 0 0') && res.fillPath.endsWith('Z'), `${variant}/${anchor}/${spec.label} fillPath 未正确闭合`)
        assert.ok(res.strokePath.startsWith('M '), `${variant}/${anchor}/${spec.label} strokePath 起始异常`)
        assert.ok(!/NaN|Infinity/i.test(res.fillPath + res.strokePath), `${variant}/${anchor}/${spec.label} 出现 NaN/Infinity`)
        // 所有数值非负且不超出画布宽高范围
        for (const token of (res.fillPath + ' ' + res.strokePath).match(numRe) ?? []) {
          const val = Number(token)
          assert.ok(val >= 0 && val <= Math.max(spec.width, spec.height) + 0.01, `${variant}/${anchor}/${spec.label} 坐标越界: ${val}`)
        }
        // 肩部按停靠边准确隐藏/对称
        if (anchor === 'left') {
          assert.equal(res.metrics.earLeft, 0, `${variant} 靠左停靠左肩必须为 0`)
          assert.ok(res.metrics.earRight > 0, `${variant} 靠左停靠右肩必须 > 0`)
        } else if (anchor === 'right') {
          assert.equal(res.metrics.earRight, 0, `${variant} 靠右停靠右肩必须为 0`)
          assert.ok(res.metrics.earLeft > 0, `${variant} 靠右停靠左肩必须 > 0`)
        } else {
          assert.equal(res.metrics.earLeft, res.metrics.earRight, `${variant} 居中停靠左右肩必须对称`)
          assert.ok(res.metrics.earLeft > 0, `${variant} 居中停靠肩宽必须 > 0`)
        }
        // 像素掌机全整数像素坐标校验
        if (variant === 'pixel') {
          for (const token of (res.fillPath + ' ' + res.strokePath).match(numRe) ?? []) {
            assert.ok(Number.isInteger(Number(token)), `pixel/${anchor}/${spec.label} 出现非整数坐标: ${token}`)
          }
        }
        // 圆弧族满足 rTop <= H * 0.48 且 rBot <= H * 0.48
        if (variant === 'standard' || variant === 'telemetry' || variant === 'neon') {
          assert.ok(res.metrics.earHeight <= spec.height * 0.48 + 0.01, `${variant} rTop 超出 H*0.48`)
          assert.ok(res.metrics.bottomCorner <= spec.height * 0.48 + 0.01, `${variant} rBot 超出 H*0.48`)
        }
      }
    }
  }
})
await test('appendNotchRegions 靠左/靠右停靠补齐贴屏侧 90° 直角底角带且总区域数满足 <= 6 限制', () => {
  const geometrySource = fs.readFileSync(new URL('../src/features/island/composables/useIslandGeometry.ts', import.meta.url), 'utf8')
  const topEarMetrics = { value: { earLeft: 0, earRight: 16, earHeight: 16, bottomCorner: 18 } }
  const notchAnchor = { value: 'left' }
  const variant = { value: 'standard' }
  const api = subject(
    ['pushSafeRegion', 'appendNotchRegions'],
    { topEarMetrics, notchAnchor, variant },
    '',
    geometrySource
  )
  const rect = { left: 0, top: 0, width: 560, height: 620 }
  const box = { left: 0, top: 0, width: 520, height: 320 }

  // 居中：双段合并（顶带 + 主体圆角）
  notchAnchor.value = 'center'
  topEarMetrics.value = notchApi.computeNotchEarMetrics(320, 'standard', 'center', 1, false)
  const centerRegions = []
  api.appendNotchRegions(centerRegions, { left: 10, top: 0, width: 540, height: 320 }, rect, 560, 620)
  assert.equal(centerRegions.length, 2)
  assert.equal(centerRegions[0].radius, 0)
  assert.ok(centerRegions[1].radius > 0)

  // 靠左：三段合并，第 3 段紧贴 x=0 且 radius=0 补齐左下 90° 直角，且 split 总区域 3+2=5 <= 6
  notchAnchor.value = 'left'
  topEarMetrics.value = notchApi.computeNotchEarMetrics(320, 'standard', 'left', 1, false)
  const leftRegions = []
  api.appendNotchRegions(leftRegions, box, rect, 560, 620)
  assert.equal(leftRegions.length, 3)
  assert.equal(leftRegions[2].x, 0)
  assert.equal(leftRegions[2].y, 0)
  assert.equal(leftRegions[2].height, 320)
  assert.equal(leftRegions[2].radius, 0)
  assert.ok(leftRegions[2].width >= Math.round(topEarMetrics.value.bottomCorner))

  // 靠右：三段合并，第 3 段右缘紧贴 x+w 且 radius=0 补齐右下 90° 直角
  notchAnchor.value = 'right'
  topEarMetrics.value = notchApi.computeNotchEarMetrics(320, 'standard', 'right', 1, false)
  const rightRegions = []
  api.appendNotchRegions(rightRegions, { left: 40, top: 0, width: 520, height: 320 }, rect, 560, 620)
  assert.equal(rightRegions.length, 3)
  assert.equal(rightRegions[2].x + rightRegions[2].width, 560)
  assert.equal(rightRegions[2].y, 0)
  assert.equal(rightRegions[2].height, 320)
  assert.equal(rightRegions[2].radius, 0)
  assert.ok(rightRegions.length + 2 <= 6, 'split 靠边展开总 HRGN 区域数不得超过 Rust 后端 6 段上限')
})

const envelopeSource = fs.readFileSync(new URL('../src/features/island/motionEnvelope.ts', import.meta.url), 'utf8')
const envelopeMod = ts.transpileModule(envelopeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

// 第十二轮：motionEnvelope.ts 新增 `@/lib/themeMotion`（主题级动效覆盖表），离线转译后注入 vm 上下文。
const themeMotionSource = fs.readFileSync(new URL('../src/lib/themeMotion.ts', import.meta.url), 'utf8')
const themeMotionMod = ts.transpileModule(themeMotionSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
// themeMotion.ts 引入 vue 的 ref（响应式主题源），离线 vm 里用最小替身注入，不依赖 node_modules。
const themeMotionCtx = { exports: {}, require: id => (id === 'vue' ? { ref: value => ({ value }) } : undefined) }
vm.runInNewContext(themeMotionMod, themeMotionCtx)
const themeMotionApi = themeMotionCtx.exports
const motionEnvelopeCtx = () => ({
  exports: {},
  require: id => (id === '@/lib/themeMotion' ? themeMotionApi : (() => { throw new Error('motionEnvelope 出现未预期的依赖：' + id) })())
})
const envelopeCtx = motionEnvelopeCtx()
vm.runInNewContext(envelopeMod, envelopeCtx)
const envelopeApi = envelopeCtx.exports

await test('activeMotionEnvelope 运动期单调不缩，宽胶囊或途中增宽绝不输出 38px 矮 HRGN 腰斩面板', () => {
  // 场景 A：从 504x460 展开态收起至 520x38 宽胶囊（多遥测+徽标比展开更宽）
  const stepA = envelopeApi.advanceMotionEnvelope({
    current: null,
    prevWidth: 504,
    prevHeight: 460,
    targetWidth: 520,
    targetHeight: 38,
    domWidth: 480,
    domHeight: 444
  })
  assert.deepEqual({ ...stepA.envelope }, { width: 520, height: 460 })
  assert.equal(stepA.needsExpandRegion, true, '宽度超出展开态时应扩宽 HRGN，但高度必须保持 460 罩住面板')

  // 场景 B：普通收起（504x460 -> 220x38），初始不需触发 Win32 扩容
  const stepB0 = envelopeApi.advanceMotionEnvelope({
    current: null,
    prevWidth: 504,
    prevHeight: 460,
    targetWidth: 220,
    targetHeight: 38
  })
  assert.deepEqual({ ...stepB0.envelope }, { width: 504, height: 460 })
  assert.equal(stepB0.needsExpandRegion, false)

  // 场景 B 途中第 100ms：启动应用/遥测刷新把收起胶囊从 220 撑宽到 248，高度 38
  const stepB1 = envelopeApi.advanceMotionEnvelope({
    current: stepB0.envelope,
    prevWidth: 220,
    prevHeight: 38,
    targetWidth: 248,
    targetHeight: 38
  })
  assert.deepEqual({ ...stepB1.envelope }, { width: 504, height: 460 })
  assert.equal(stepB1.needsExpandRegion, false, '未超出展开包络时不得提前下发矮 HRGN')

  // 场景 B+ 途中反馈/徽标撑宽到 540 (> 504)：仅单调扩宽，高度仍锁定 460
  const stepB2 = envelopeApi.advanceMotionEnvelope({
    current: stepB1.envelope,
    prevWidth: 248,
    prevHeight: 38,
    targetWidth: 540,
    targetHeight: 38
  })
  assert.deepEqual({ ...stepB2.envelope }, { width: 540, height: 460 })
  assert.equal(stepB2.needsExpandRegion, true)
})

await test('展开→全屏细线态收起及途中 suppressed=true 不跳过动画，已收起态胶囊切细线保持立即避让', () => {
  // AN-01：背后有最大化窗口，从展开态收起到 tucked 细线态必须播动画
  assert.equal(
    envelopeApi.shouldBypassShellMotion({
      isDesktop: true,
      tucked: true,
      reducedMotion: false,
      wasExpanded: true,
      expanded: false,
      closingFromExpanded: true
    }),
    false
  )
  // AN-03：展开→收起运动途中收到 500ms 轮询广播 suppressed=true，不得 kill/瞬切
  assert.equal(
    envelopeApi.shouldBypassShellMotion({
      isDesktop: true,
      tucked: true,
      reducedMotion: false,
      wasExpanded: false,
      expanded: false,
      closingFromExpanded: true
    }),
    false
  )
  // 已收起态（普通胶囊 -> 全屏细线）应立即切换避让，不拖泥带水
  assert.equal(
    envelopeApi.shouldBypassShellMotion({
      isDesktop: true,
      tucked: true,
      reducedMotion: false,
      wasExpanded: false,
      expanded: false,
      closingFromExpanded: false
    }),
    true
  )
  // 减弱动态始终跳过补间
  assert.equal(
    envelopeApi.shouldBypassShellMotion({
      isDesktop: true,
      tucked: true,
      reducedMotion: true,
      wasExpanded: true,
      expanded: false,
      closingFromExpanded: true
    }),
    true
  )

  // P0-2：shellTransition 必须与 shouldBypassShellMotion 完全对齐，展开→细线态收起绝不返回 0ms INSTANT
  const specs = { instant: { duration: 0 }, expand: { duration: 0.32 }, collapse: { duration: 0.24 }, resize: { duration: 0.2 } }
  assert.equal(
    envelopeApi.selectShellTransition({
      isDesktop: true,
      tucked: true,
      reducedMotion: false,
      expanded: false,
      pageSwitching: false,
      closingFromExpanded: true,
      ...specs
    }),
    specs.collapse,
    '从展开态收起到细线态时必须放行 collapse 补间，不得返回 0ms instant 瞬缩'
  )
  assert.equal(
    envelopeApi.selectShellTransition({
      isDesktop: true,
      tucked: true,
      reducedMotion: false,
      expanded: false,
      pageSwitching: false,
      closingFromExpanded: false,
      ...specs
    }),
    specs.instant,
    '已收起态胶囊切细线态保持立即避让'
  )
  assert.equal(
    envelopeApi.selectShellTransition({
      isDesktop: true,
      tucked: false,
      reducedMotion: false,
      expanded: true,
      pageSwitching: true,
      closingFromExpanded: false,
      ...specs
    }),
    specs.resize
  )
  assert.equal(
    envelopeApi.selectShellTransition({
      isDesktop: true,
      tucked: false,
      reducedMotion: true,
      expanded: false,
      pageSwitching: false,
      closingFromExpanded: true,
      ...specs
    }),
    specs.instant
  )
})

await test('翻译切换方向保留已有译文上下文，OCR 收起保留结果可回看且支持显式清空', () => {
  const state = {
    translation: {
      source: '你好',
      direction: 'zh-en',
      status: 'done',
      result: { text: 'Hello', direction: 'zh-en', provider: 'test', model: 'm', elapsedMs: 100 },
      error: '',
      requestSeq: 1,
      filledFromClip: false
    },
    ocr: {
      open: true,
      status: 'done',
      text: '识别出的重要文本',
      lineCount: 1,
      charCount: 8,
      language: 'zh-Hans-CN',
      elapsedMs: 30,
      source: 'screen',
      error: ''
    },
    ui: { islandExpanded: true }
  }
  let cancelled = 0
  const api = subject(
    ['setTranslationDirection', 'closeOcrPanel', 'openOcrPanel', 'clearOcrResult'],
    { state, cancelTranslation: () => { cancelled++ } },
    'let ocrRequestSeq = 0;'
  )
  // 切换翻译方向保留已有译文结果，不无条件清空
  api.setTranslationDirection('en-zh')
  assert.equal(state.translation.direction, 'en-zh')
  assert.equal(state.translation.result?.text, 'Hello')
  assert.equal(state.translation.status, 'done')
  assert.equal(cancelled, 0)
  // 若正在请求中切方向，才中止旧请求
  state.translation.status = 'loading'
  api.setTranslationDirection('zh-en')
  assert.equal(cancelled, 1)

  // OCR 收起默认保留结果，可重新打开回看；显式清空后复位 idle
  api.closeOcrPanel()
  assert.equal(state.ocr.open, false)
  assert.equal(state.ocr.status, 'done')
  assert.equal(state.ocr.text, '识别出的重要文本')
  api.openOcrPanel()
  assert.equal(state.ocr.open, true)
  api.clearOcrResult()
  assert.equal(state.ocr.open, false)
  assert.equal(state.ocr.status, 'idle')
  assert.equal(state.ocr.text, '')
})

await test('split 悬浮卡片展开稳态彻底退出离屏合成层且保持全整数像素坐标对齐', () => {
  const layoutSource = fs.readFileSync(new URL('../src/features/island/composables/useIslandLayout.ts', import.meta.url), 'utf8')
  const geometrySource = fs.readFileSync(new URL('../src/features/island/composables/useIslandGeometry.ts', import.meta.url), 'utf8')
  const islandBaseCss = fs.readFileSync(new URL('../src/features/island/styles/island-base.css', import.meta.url), 'utf8')

  // 1) CSS：.island-body-shell.is-split-card 不得声明常驻 will-change（仅在 .moving / .dismiss-dragging 期间短暂启用）
  const splitCardCss = islandBaseCss.match(/\.island-body-shell\.is-split-card\s*\{[^}]*\}/)?.[0] ?? ''
  assert.ok(splitCardCss.length > 0, '应存在 .island-body-shell.is-split-card 样式规则')
  assert.ok(!/will-change\s*:/i.test(splitCardCss), 'split 悬浮卡片稳态不得常驻 will-change')
  assert.match(islandBaseCss, /\.moving\s+\.island-body-shell\.is-split-card[\s\S]*?will-change:\s*transform,\s*opacity/)

  // 2) 祖先居中容器不得使用 transform: translateX(-50%) 制造半像素偏移
  const hitAreaCss = islandBaseCss.match(/\.island-viewport\s*>\s*\.island-hit-area\s*\{[^}]*\}/)?.[0] ?? ''
  assert.ok(hitAreaCss.length > 0, '应存在 .island-viewport > .island-hit-area 样式规则')
  assert.ok(!/translateX\(-50%\)/.test(hitAreaCss), '.island-hit-area 居中不得使用 translateX(-50%)')

  // 3) 垂直间距与顶栏高度在 100%/125%/150%/175%/200% DPI 下保持全整数物理像素（卡片顶边为 4 的倍数）
  const gapMatch = layoutSource.match(/const\s+SPLIT_GAP\s*=\s*(\d+)/)
  assert.ok(gapMatch, '应声明 SPLIT_GAP 常量')
  const splitGap = Number(gapMatch[1])
  assert.equal(splitGap % 2, 0, `SPLIT_GAP 应为偶数像素，当前为 ${splitGap}`)
  const heightsMatch = layoutSource.match(/const\s+splitTopExpandedHeights[^=]*=\s*\{([^}]+)\}/)
  assert.ok(heightsMatch, '应声明 splitTopExpandedHeights')
  for (const [, name, valStr] of heightsMatch[1].matchAll(/(\w+)\s*:\s*(\d+)/g)) {
    const cardTopY = Number(valStr) + splitGap
    assert.equal(cardTopY % 4, 0, `${name} 主题卡片顶部坐标 ${cardTopY}px 应为 4 的倍数以适配 125%/150%/175% DPI`)
  }

  // 4) applyShellImmediate 与 syncDismissTransform 在展开稳态必须清掉 transform/filter/willChange，不残留 blur(0px)
  const setCalls = []
  const fakeCard = { id: 'card' }
  const fakeTop = { id: 'top' }
  const fakePanel = { id: 'panel' }
  const api = subject(
    ['clearRestingLayerProps', 'applyShellImmediate', 'dismissSurfaceEl', 'syncDismissTransform'],
    {
      gsap: { set: (el, vars) => setCalls.push({ el, vars }) },
      panel: { value: fakePanel },
      topShellEl: { value: fakeTop },
      cardShellEl: { value: fakeCard },
      isSplit: { value: true },
      isNotch: { value: false },
      expanded: { value: true },
      splitCardVisible: { value: false },
      topShellWidth: { value: 506 },
      topShellHeight: { value: 48 },
      splitCardWidth: { value: 480 },
      splitCardHeight: { value: 454 },
      visibleHeight: { value: 510 },
      cornerRadius: { value: 20 },
      dismissProxy: { y: 0, scaleY: 1 },
      dismissSession: undefined
    },
    "const CLEAR_RESTING_LAYER_PROPS = 'transform,translate,xPercent,yPercent,x,y,scale,scaleX,scaleY,filter,willChange';",
    geometrySource
  )
  api.applyShellImmediate()
  const cardCalls = setCalls.filter(item => item.el === fakeCard)
  assert.ok(cardCalls.some(item => typeof item.vars.clearProps === 'string' && item.vars.clearProps.includes('transform') && item.vars.clearProps.includes('filter') && item.vars.clearProps.includes('willChange')), 'applyShellImmediate 展开态必须清除 cardEl 的 transform/filter/willChange')
  assert.ok(!cardCalls.some(item => 'filter' in item.vars), 'applyShellImmediate 展开态不得写入内联 filter: blur(0px)')

  setCalls.length = 0
  api.syncDismissTransform()
  assert.equal(setCalls.length, 1)
  assert.equal(setCalls[0].el, fakeCard)
  assert.ok(typeof setCalls[0].vars.clearProps === 'string' && setCalls[0].vars.clearProps.includes('transform'), '拉条归零时必须清除 transform 而非写入 translate(0px, 0px)')
})

const ctxMenuSource = fs.readFileSync(new URL('../src/features/island/contextMenuPosition.ts', import.meta.url), 'utf8')
const ctxMenuMod = ts.transpileModule(ctxMenuSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const ctxMenuCtx = { exports: {} }
vm.runInNewContext(ctxMenuMod, ctxMenuCtx)
const ctxMenuApi = ctxMenuCtx.exports

await test('展开态自绘右键菜单在 HRGN 面板内正确翻转、夹紧并遵守刘海安全区', () => {
  // 常规区域：直接向右下展开，不翻转
  const normal = ctxMenuApi.computeContextMenuPosition({
    anchorX: 80, anchorY: 60, containerWidth: 480, containerHeight: 340, menuWidth: 196, menuHeight: 180
  })
  assert.equal(normal.left, 80)
  assert.equal(normal.top, 60)
  assert.equal(normal.flippedX, false)
  assert.equal(normal.flippedY, false)

  // 右下角点击：同时向左上翻转，保证不溢出面板右/下边缘（下边缘留出 22px 拉条区）
  const corner = ctxMenuApi.computeContextMenuPosition({
    anchorX: 465, anchorY: 320, containerWidth: 480, containerHeight: 340, menuWidth: 196, menuHeight: 180
  })
  assert.equal(corner.flippedX, true)
  assert.equal(corner.flippedY, true)
  assert.ok(corner.left >= 8 && corner.left + 196 <= 480 - 8, `右边缘越界: left=${corner.left}`)
  assert.ok(corner.top >= 8 && corner.top + 180 <= 340 - 22, `下边缘越界: top=${corner.top}`)

  // 贴顶刘海安全区 + 矮面板：左右让出肩宽且菜单 maxHeight 被严格夹紧
  const shortNotch = ctxMenuApi.computeContextMenuPosition({
    anchorX: 4, anchorY: 20, containerWidth: 500, containerHeight: 150, menuWidth: 196, menuHeight: 260,
    padding: { top: 8, right: 24, bottom: 22, left: 24 }
  })
  assert.equal(shortNotch.left, 24)
  assert.equal(shortNotch.top, 8)
  assert.equal(shortNotch.maxHeight, 120)
  assert.ok(shortNotch.top + shortNotch.maxHeight <= 150 - 22)

  // 极矮容器（如 80px 矮卡片或 46px split 顶栏）：maxHeight 严禁突破可用盒高去侵占底部拉条或顶栏边界
  const ultraShortCard = ctxMenuApi.computeContextMenuPosition({
    anchorX: 60, anchorY: 40, containerWidth: 480, containerHeight: 80, menuWidth: 196, menuHeight: 200,
    padding: { top: 8, right: 8, bottom: 22, left: 8 }
  })
  assert.equal(ultraShortCard.maxHeight, 50)
  assert.ok(ultraShortCard.top + ultraShortCard.maxHeight <= 80 - 22, '极矮容器下菜单不得侵占底部 22px 拉条区')

  const splitTopBar = ctxMenuApi.computeContextMenuPosition({
    anchorX: 420, anchorY: 22, containerWidth: 500, containerHeight: 46, menuWidth: 96, menuHeight: 32,
    padding: { top: 4, right: 24, bottom: 4, left: 24 }
  })
  assert.equal(splitTopBar.maxHeight, 38)
  assert.ok(splitTopBar.top >= 4 && splitTopBar.top + 32 <= 46 - 4, 'split 顶栏紧凑刷新菜单必须完全留在 topShellEl HRGN 内')
  assert.ok(splitTopBar.left >= 24 && splitTopBar.left + 96 <= 500 - 24)
})

await test('展开态右键菜单正确豁免输入控件并拦截普通非输入区', () => {
  assert.equal(ctxMenuApi.isEditableContextTarget({ tagName: 'INPUT' }), true)
  assert.equal(ctxMenuApi.isEditableContextTarget({ tagName: 'TEXTAREA' }), true)
  assert.equal(ctxMenuApi.isEditableContextTarget({ tagName: 'SELECT' }), true)
  assert.equal(ctxMenuApi.isEditableContextTarget({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(ctxMenuApi.isEditableContextTarget({ tagName: 'SPAN', closest: sel => sel.includes('contenteditable') ? {} : null }), true)
  assert.equal(ctxMenuApi.isEditableContextTarget({ tagName: 'BUTTON', closest: () => null }), false)
  assert.equal(ctxMenuApi.isEditableContextTarget(null), false)
})

await test('启动台拖拽排序满足 6px 防误触阈值并在全部与具体分类下保持全局顺序一致', async () => {
  // 6px 位移阈值（严格大于 6px 才进入拖拽态）
  assert.equal(ctxMenuApi.exceedsAppDragThreshold(100, 100, 106, 100), false)
  assert.equal(ctxMenuApi.exceedsAppDragThreshold(100, 100, 103, 104), false)
  assert.equal(ctxMenuApi.exceedsAppDragThreshold(100, 100, 107, 100), true)
  assert.equal(ctxMenuApi.exceedsAppDragThreshold(100, 100, 104, 105), true)

  // 「具体分类」视图内向后拖动：精准移至同分类目标锚点之后，其他分类相对顺序不变
  const allIds = ['a-dev1', 'b-work1', 'c-dev2', 'd-media1', 'e-dev3', 'h-hidden']
  const devVisible = ['a-dev1', 'c-dev2', 'e-dev3']
  assert.deepEqual(
    [...ctxMenuApi.computeReorderedAppIds(allIds, devVisible, 'a-dev1', 'e-dev3')],
    ['b-work1', 'c-dev2', 'd-media1', 'e-dev3', 'a-dev1', 'h-hidden']
  )
  // 「具体分类」视图内向前拖动：精准移至同分类目标锚点之前，其他分类相对顺序不变
  assert.deepEqual(
    [...ctxMenuApi.computeReorderedAppIds(allIds, devVisible, 'e-dev3', 'a-dev1')],
    ['e-dev3', 'a-dev1', 'b-work1', 'c-dev2', 'd-media1', 'h-hidden']
  )
  // 「全部」视图（过滤隐藏应用）拖动：保持隐藏应用不被丢弃
  const allVisible = ['a-dev1', 'b-work1', 'c-dev2', 'd-media1', 'e-dev3']
  assert.deepEqual(
    [...ctxMenuApi.computeReorderedAppIds(allIds, allVisible, 'd-media1', 'b-work1')],
    ['a-dev1', 'd-media1', 'b-work1', 'c-dev2', 'e-dev3', 'h-hidden']
  )

  // store.ts 的 reorderAppsByAnchor 持久化与失败保原样校验
  const savedCalls = []
  const storeState = {
    apps: [
      { id: 'a', name: 'A', categoryId: 'dev', hidden: false },
      { id: 'b', name: 'B', categoryId: 'work', hidden: false },
      { id: 'c', name: 'C', categoryId: 'dev', hidden: false },
      { id: 'h', name: 'H', categoryId: 'dev', hidden: true }
    ]
  }
  const api = subject(
    ['reorderAppsByAnchor'],
    {
      state: storeState,
      computeReorderedAppIds: ctxMenuApi.computeReorderedAppIds,
      applyApps: cfg => { storeState.apps = cfg.apps },
      invokeHost: async (cmd, args) => {
        savedCalls.push({ cmd, ids: [...args.ids] })
        const byId = new Map(storeState.apps.map(a => [a.id, a]))
        return { categories: [], apps: args.ids.map(id => byId.get(id)) }
      }
    }
  )
  const ok = await api.reorderAppsByAnchor(['a', 'c'], 'c', 'a')
  assert.equal(ok, true)
  assert.equal(savedCalls.length, 1)
  assert.equal(savedCalls[0].cmd, 'reorder_applications')
  assert.deepEqual([...savedCalls[0].ids], ['c', 'a', 'b', 'h'])
  assert.deepEqual([...storeState.apps.map(a => a.id)], ['c', 'a', 'b', 'h'])
})

await test('隐藏应用在启动台可见列表与搜索结果中均被过滤且保留于全量数据', () => {
  const { computed, reactive } = require('vue')
  const state = reactive({
    apps: [
      { id: 'a1', name: 'VS Code', target: 'code.exe', categoryId: 'c-dev', hidden: false },
      { id: 'a2', name: 'Hidden Tool', target: 'tool.exe', categoryId: 'c-dev', hidden: true },
      { id: 'a3', name: 'Spotify', target: 'spotify.exe', categoryId: 'c-media', hidden: false }
    ],
    ui: { activeCategoryId: 'all' }
  })
  const visible = computed(() =>
    state.apps.filter(app => !app.hidden && (state.ui.activeCategoryId === 'all' || app.categoryId === state.ui.activeCategoryId))
  )
  assert.deepEqual(visible.value.map(a => a.id), ['a1', 'a3'])
  state.ui.activeCategoryId = 'c-dev'
  assert.deepEqual(visible.value.map(a => a.id), ['a1'])
  // 搜索同样基于 visibleApps，绝不泄露出已隐藏应用
  const searchMatched = visible.value.filter(app => app.name.toLowerCase().includes('hidden'))
  assert.equal(searchMatched.length, 0)
  // 取消隐藏后立即恢复可见
  state.apps[1].hidden = false
  assert.deepEqual(visible.value.map(a => a.id), ['a1', 'a2'])
})

const capsuleVisSource = fs.readFileSync(new URL('../src/features/island/capsuleVisibility.ts', import.meta.url), 'utf8')
const capsuleVisMod = ts.transpileModule(capsuleVisSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const capsuleVisCtx = { exports: {} }
vm.runInNewContext(capsuleVisMod, capsuleVisCtx)
const capsuleVisApi = capsuleVisCtx.exports

await test('收起态胶囊常驻显示：开启后阻止非真全屏 tuck，切回 false 后恢复自动缩细线', async () => {
  // 1. 常规未开启常驻（keepCapsuleVisible = false）：fullscreenSuppressed=true 时收起态立即进入 tucked
  assert.equal(
    capsuleVisApi.resolveCapsuleTucked({
      fullscreenSuppressed: true,
      keepCapsuleVisible: false,
      exclusiveFullscreen: false,
      expanded: false,
      urgentFeedback: false
    }),
    true
  )
  // 2. 开启常驻（keepCapsuleVisible = true）：最大化等非真全屏不进入 tucked
  assert.equal(
    capsuleVisApi.resolveCapsuleTucked({
      fullscreenSuppressed: true,
      keepCapsuleVisible: true,
      exclusiveFullscreen: false,
      expanded: false,
      urgentFeedback: false
    }),
    false
  )
  assert.equal(
    capsuleVisApi.resolveCapsuleTucked({
      fullscreenSuppressed: false,
      keepCapsuleVisible: true,
      expanded: false,
      urgentFeedback: false
    }),
    false
  )
  // 3. 开启常驻但进入真全屏避让（exclusiveFullscreen = true 且 fullscreenSuppressed = true）：允许避让，退出全屏后恢复胶囊
  assert.equal(
    capsuleVisApi.resolveCapsuleTucked({
      fullscreenSuppressed: true,
      keepCapsuleVisible: true,
      exclusiveFullscreen: true,
      expanded: false,
      urgentFeedback: false
    }),
    true
  )
  // 4. 展开态或紧急提醒期间绝不 tucked
  assert.equal(
    capsuleVisApi.resolveCapsuleTucked({
      fullscreenSuppressed: true,
      keepCapsuleVisible: false,
      expanded: true,
      urgentFeedback: false
    }),
    false
  )
  assert.equal(
    capsuleVisApi.resolveCapsuleTucked({
      fullscreenSuppressed: true,
      keepCapsuleVisible: false,
      expanded: false,
      urgentFeedback: true
    }),
    false
  )

  // 5. store.ts 的 setKeepCapsuleVisible 乐观更新、并发保护与失败回滚
  const storeState = {
    ui: {
      islandAppearance: { motion: 'glide', keepCapsuleVisible: false },
      fullscreenSuppressed: true
    },
    settings: { theme: 'dark' }
  }
  const calls = []
  const toasts = []
  const req1 = deferred()
  const api = subject(
    ['applyUiState', 'setKeepCapsuleVisible'],
    {
      state: storeState,
      isDesktop: true,
      isMotionMode: () => true,
      pushToast: (text, kind) => toasts.push({ text, kind }),
      requestKeepCapsuleVisible: async val => {
        calls.push(val)
        return await req1.promise
      }
    },
    'let pendingKeepCapsuleOps = 0; let latestKeepCapsuleReq = 0;'
  )
  const p = api.setKeepCapsuleVisible(true)
  assert.equal(storeState.ui.islandAppearance.keepCapsuleVisible, true)
  // 请求未完成期间，旧广播不得覆写本地乐观值
  api.applyUiState({
    islandPage: 'applications',
    islandHoverMs: 320,
    islandLeaveMs: 450,
    islandReducedMotion: false,
    islandAppearance: { motion: 'glide', keepCapsuleVisible: false },
    mixerVisibility: { devices: {}, apps: {} },
    fullscreenSuppressed: false,
    theme: 'midnight',
    activeCategoryId: 'all'
  })
  assert.equal(storeState.ui.islandAppearance.keepCapsuleVisible, true)
  req1.reject(new Error('磁盘只读'))
  const ok = await p
  assert.equal(ok, false)
  assert.equal(storeState.ui.islandAppearance.keepCapsuleVisible, false, '持久化失败必须回滚状态')
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].kind, 'error')
  assert.deepEqual(calls, [true])
})

await test('展开态 topShellWidth 在三形态、三锚点及各缩放比例下恒为偶数像素防半像素发虚', () => {
  const shapes = ['floating', 'notch', 'split']
  const anchors = ['left', 'center', 'right']
  const scales = [0.75, 0.85, 1, 1.15, 1.25]
  // 模拟四大主力主题不同肩宽（含奇数 ear）
  const earCases = [
    [0, 0],
    [13, 13],
    [15, 0],
    [0, 17],
    [19, 19]
  ]
  for (const shape of shapes) {
    for (const anchor of anchors) {
      for (const s of scales) {
        const expandedW = capsuleVisApi.roundEvenPx(528 * s)
        const visibleW = expandedW - 24
        for (const [earLeft, earRight] of earCases) {
          const w = capsuleVisApi.computeTopShellWidth({
            shape,
            anchor,
            expanded: true,
            visibleWidth: visibleW,
            earLeft: shape === 'floating' ? 0 : earLeft,
            earRight: shape === 'floating' ? 0 : earRight,
            availableWidth: 1920
          })
          assert.equal(w % 2, 0, `展开态 topShellWidth 必须为偶数: shape=${shape} anchor=${anchor} scale=${s} ears=${earLeft}/${earRight} => ${w}`)
          assert.ok(w >= visibleW, `topShellWidth 不得小于正文宽: ${w} < ${visibleW}`)
        }
      }
    }
  }
})

await test('展开态自绘右键菜单新增常驻胶囊项后在 split 顶栏与常规卡片内均零裁切', () => {
  // split 顶栏（44px 最小高度）：横向双按钮单行菜单，必须完整留在 topShellEl HRGN 内（上下 4px、左右 24px 肩宽）
  const topEst = capsuleVisApi.estimateContextMenuSize('general', 'top')
  assert.ok(topEst.height <= 32, `split 顶栏紧凑菜单高度超限: ${topEst.height}`)
  const splitTop44 = ctxMenuApi.computeContextMenuPosition({
    anchorX: 460, anchorY: 22, containerWidth: 530, containerHeight: 44,
    menuWidth: topEst.width, menuHeight: topEst.height,
    padding: { top: 4, right: 24, bottom: 4, left: 24 }
  })
  assert.ok(splitTop44.top >= 4 && splitTop44.top + topEst.height <= 44 - 4, `split 44px 顶栏纵向越界: top=${splitTop44.top}`)
  assert.ok(splitTop44.left >= 24 && splitTop44.left + topEst.width <= 530 - 24, `split 顶栏横向越界: left=${splitTop44.left}`)

  // 常规卡片/面板：双行纵向菜单（常驻胶囊 + 刷新）
  const cardEst = capsuleVisApi.estimateContextMenuSize('general', 'card')
  const cardPos = ctxMenuApi.computeContextMenuPosition({
    anchorX: 495, anchorY: 295, containerWidth: 504, containerHeight: 320,
    menuWidth: cardEst.width, menuHeight: cardEst.height,
    padding: { top: 8, right: 8, bottom: 22, left: 8 }
  })
  assert.equal(cardPos.flippedX, true)
  assert.equal(cardPos.flippedY, true)
  assert.ok(cardPos.left >= 8 && cardPos.left + cardEst.width <= 504 - 8)
  assert.ok(cardPos.top >= 8 && cardPos.top + cardEst.height <= 320 - 22)

  // 启动台应用菜单（新增常驻胶囊项）：矮面板下 maxHeight 严格不越界
  const appEst = capsuleVisApi.estimateContextMenuSize('app', 'panel')
  const appShort = ctxMenuApi.computeContextMenuPosition({
    anchorX: 480, anchorY: 160, containerWidth: 504, containerHeight: 200,
    menuWidth: appEst.width, menuHeight: appEst.height,
    padding: { top: 6, right: 8, bottom: 22, left: 8 }
  })
  assert.ok(appShort.top >= 6 && appShort.top + appShort.maxHeight <= 200 - 22)
})

const orcaSelectionSource = fs.readFileSync(new URL('../src/features/settings/orcaAccountSelection.ts', import.meta.url), 'utf8')
const orcaSelectionMod = ts.transpileModule(orcaSelectionSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const orcaSelectionCtx = { exports: {} }
vm.runInNewContext(orcaSelectionMod, orcaSelectionCtx)
const orcaSelectionApi = orcaSelectionCtx.exports

await test('Orca 置顶账号选择逻辑：去重截断、默认前2个补足、失效回退与第3个FIFO替换', () => {
  assert.equal(orcaSelectionApi.MAX_TRACKED_ORCA_ACCOUNTS, 2)
  assert.deepEqual([...orcaSelectionApi.normalizeTrackedAccountIds(undefined)], [])
  assert.deepEqual([...orcaSelectionApi.normalizeTrackedAccountIds(['', '  ', 'a', 'a', 'b', 'c'])], ['a', 'b'])

  const makeAccount = (id, email) => ({
    id, email, shortLabel: id, authMethod: 'oauth', active: id === 'a', selected: false,
    quota: { source: 'official', fiveHourPercent: 10, sevenDayPercent: 20, localFiveHourSteps: 0, localSevenDaySteps: 0, resetAtMs: null, resetLabel: '', rateLimited: false }
  })
  const accounts = [makeAccount('a', 'a@x.dev'), makeAccount('b', 'b@x.dev'), makeAccount('c', 'c@x.dev')]

  // 无账号返回空数组
  assert.deepEqual([...orcaSelectionApi.resolveDisplayedOrcaAccounts([], ['a'])], [])
  // 未勾选时默认展示前 2 个
  assert.deepEqual([...orcaSelectionApi.resolveDisplayedOrcaAccounts(accounts, []).map(item => item.id)], ['a', 'b'])
  // 部分失效 ID 回退并按顺序补足至 2 个
  assert.deepEqual([...orcaSelectionApi.resolveDisplayedOrcaAccounts(accounts, ['missing', 'c']).map(item => item.id)], ['c', 'a'])
  // 已勾选 2 个有效账号时按勾选顺序展示
  assert.deepEqual([...orcaSelectionApi.resolveDisplayedOrcaAccounts(accounts, ['c', 'b']).map(item => item.id)], ['c', 'b'])

  // 勾选 / 取消 / 第 3 个平滑替换最早选中项
  const allIds = ['a', 'b', 'c']
  const step1 = orcaSelectionApi.toggleTrackedAccountId([], 'a', allIds)
  assert.deepEqual([...step1.nextIds], ['a'])
  assert.equal(step1.replacedOldest, false)

  const step2 = orcaSelectionApi.toggleTrackedAccountId(step1.nextIds, 'b', allIds)
  assert.deepEqual([...step2.nextIds], ['a', 'b'])
  assert.equal(step2.replacedOldest, false)

  const step3 = orcaSelectionApi.toggleTrackedAccountId(step2.nextIds, 'c', allIds)
  assert.deepEqual([...step3.nextIds], ['b', 'c'])
  assert.equal(step3.replacedOldest, true)

  const step4 = orcaSelectionApi.toggleTrackedAccountId(step3.nextIds, 'b', allIds)
  assert.deepEqual([...step4.nextIds], ['c'])
  assert.equal(step4.replacedOldest, false)
})

await test('DesktopFeatures 模板包含单行会议隐身与状态条、移除重复 Orca 项，且 Orca 唯一保留在通知与智能体', () => {
  const featuresSource = fs.readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  const orcaPanelSource = fs.readFileSync(new URL('../src/features/settings/OrcaWechatPanel.vue', import.meta.url), 'utf8')
  const settingsWindowSource = fs.readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  assert.ok(featuresSource.includes('会议 / 录屏隐身'))
  assert.ok(featuresSource.includes('会议隐身已开启，全窗口生效，可从托盘恢复'))
  assert.equal(featuresSource.includes('设置、独立翻译和钉图窗口仍可见'), false)
  assert.equal(featuresSource.includes('Orca 双账号同屏看板'), false)
  assert.equal(featuresSource.includes('胶囊显示 Orca 双账号状态环'), false)
  assert.equal(featuresSource.includes('方案 A'), false)
  assert.ok(orcaPanelSource.includes('Orca 双账号同屏看板'))
  assert.ok(orcaPanelSource.includes('胶囊显示 Orca 双账号状态环'))
  assert.ok(settingsWindowSource.includes('会议隐身中'))
})

await test('defaultIslandAppearance 默认包含 Orca 双账号显示开关与空置顶列表', () => {
  const desktopSource = fs.readFileSync(new URL('../src/lib/desktop/desktop.ts', import.meta.url), 'utf8')
  const desktopApi = subject(['defaultIslandAppearance'], {}, '', desktopSource)
  const defaults = desktopApi.defaultIslandAppearance()
  assert.deepEqual([...defaults.orcaTrackedAccountIds], [])
  assert.equal(defaults.showOrcaAccounts, true)
})

const pulseSource = fs.readFileSync(new URL('../src/features/island/notificationPulse.ts', import.meta.url), 'utf8')
const pulseMod = ts.transpileModule(pulseSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const pulseCtx = { exports: {} }
vm.runInNewContext(pulseMod, pulseCtx)
const pulseApi = pulseCtx.exports

await test('6.18s 黄金通知脉冲：悬停暂停、同源原地刷新、到点坍缩角标与常驻/潜伏细线联动', () => {
  assert.equal(pulseApi.GOLDEN_PULSE_MS, 6180)
  const first = pulseApi.triggerNotificationPulse(null, {
    id: 'orca-1', source: 'orca', summary: 'Orca · 任务已完成', action: 'focus-orca'
  }, 1000)
  assert.equal(first.refreshedInPlace, false)
  assert.equal(first.next.phase, 'pulse')
  assert.equal(first.next.remainingMs, 6180)
  assert.equal(pulseApi.shouldRevealCapsuleForPulse(first.next), true)

  // 潜伏细线模式下：脉冲阶段临时浮出胶囊（tucked = false）
  assert.equal(capsuleVisApi.resolveCapsuleTucked({
    fullscreenSuppressed: true, keepCapsuleVisible: false, expanded: false,
    urgentFeedback: false, pulseRevealing: pulseApi.shouldRevealCapsuleForPulse(first.next)
  }), false)

  // 悬停暂停倒计时：推进时间不消耗剩余毫秒
  const paused = pulseApi.setNotificationPulsePaused(first.next, true)
  const stillPaused = pulseApi.advanceNotificationPulse(paused, 4000)
  assert.equal(stillPaused.remainingMs, 6180)
  assert.equal(stillPaused.phase, 'pulse')

  // 同源新通知到达：就地刷新文案并重置 6.18s，避免抖动
  const refreshed = pulseApi.triggerNotificationPulse(stillPaused, {
    id: 'orca-2', source: 'orca', summary: 'Orca · 待你拍板', tone: 'warning', action: 'focus-orca'
  }, 2000)
  assert.equal(refreshed.refreshedInPlace, true)
  assert.equal(refreshed.next.count, 2)
  assert.equal(refreshed.next.remainingMs, 6180)

  // 恢复倒计时并走满 6.18s -> 平滑坍缩为静默未读角标态
  const resumed = pulseApi.setNotificationPulsePaused(refreshed.next, false)
  const collapsed = pulseApi.advanceNotificationPulse(resumed, 6180)
  assert.equal(collapsed.phase, 'badge')
  assert.equal(collapsed.remainingMs, 0)
  assert.equal(pulseApi.shouldRevealCapsuleForPulse(collapsed), false)
  assert.equal(pulseApi.shouldShowSilentPulseBadge(collapsed, false), true)
  assert.equal(pulseApi.shouldShowSilentPulseBadge(collapsed, true), false)

  // 坍缩为静默角标后：潜伏细线模式温和退回细线（仅留微光点），常驻胶囊模式保留完整胶囊
  assert.equal(capsuleVisApi.resolveCapsuleTucked({
    fullscreenSuppressed: true, keepCapsuleVisible: false, expanded: false,
    urgentFeedback: false, pulseRevealing: pulseApi.shouldRevealCapsuleForPulse(collapsed)
  }), true)
  assert.equal(capsuleVisApi.resolveCapsuleTucked({
    fullscreenSuppressed: true, keepCapsuleVisible: true, exclusiveFullscreen: false, expanded: false,
    urgentFeedback: false, pulseRevealing: pulseApi.shouldRevealCapsuleForPulse(collapsed)
  }), false)

  // 估算脉冲宽度严格对齐偶数像素
  const estW = pulseApi.estimatePulseCapsuleWidth('Orca · 任务已完成', 1)
  assert.equal(estW % 2, 0)
  assert.equal(pulseApi.clearNotificationPulse(collapsed, 'mail'), collapsed)
  assert.equal(pulseApi.clearNotificationPulse(collapsed, 'orca'), null)
})

const motionEnvSource2 = fs.readFileSync(new URL('../src/features/island/motionEnvelope.ts', import.meta.url), 'utf8')
const motionEnvMod2 = ts.transpileModule(motionEnvSource2, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const motionEnvCtx2 = motionEnvelopeCtx()
vm.runInNewContext(motionEnvMod2, motionEnvCtx2)
const motionEnvApi2 = motionEnvCtx2.exports

await test('动效底座：三段差异化弹簧、skipIntermediateHides 直跳、偶数像素两翼居中补偿与 150ms Tab 防误触', () => {
  // 三段差异化弹簧：展开微弹，收起零过冲，直跳平滑，减弱动态瞬切
  const exp = motionEnvApi2.resolveThreeStageSpring('glide', 'expand', false)
  const col = motionEnvApi2.resolveThreeStageSpring('glide', 'collapse', false)
  const pulse = motionEnvApi2.resolveThreeStageSpring('glide', 'pulse', false)
  const jump = motionEnvApi2.resolveThreeStageSpring('glide', 'direct-jump', false)
  const red = motionEnvApi2.resolveThreeStageSpring('glide', 'expand', true)
  assert.equal(exp.overshoot, true)
  assert.equal(col.overshoot, false)
  assert.equal(col.ease, 'power3.out')
  assert.equal(pulse.stage, 'pulse')
  assert.ok(jump.duration <= exp.duration)
  assert.equal(red.duration, 0.001)

  // skipIntermediateHides 状态直跳
  assert.equal(motionEnvApi2.shouldSkipIntermediateHide({ targetExpanded: true, fromPulse: true, fromInlineCard: false, hoverClosing: false }), true)
  assert.equal(motionEnvApi2.shouldSkipIntermediateHide({ targetExpanded: true, fromPulse: false, fromInlineCard: true, hoverClosing: false }), true)
  assert.equal(motionEnvApi2.shouldSkipIntermediateHide({ targetExpanded: false, fromPulse: true, fromInlineCard: true, hoverClosing: true }), false)

  // 两翼不对称视觉居中补偿（居中收起态返回偶数像素补偿，展开/细线/左右停靠为 0）
  const comp = motionEnvApi2.computeAsymmetricCenterCompensation({
    anchor: 'center', expanded: false, tucked: false, leftWingPx: 0, rightWingPx: 48, maxCompensationPx: 14
  })
  assert.ok(comp.padLeftPx > 0 && comp.padLeftPx % 2 === 0)
  assert.equal(comp.padRightPx, 0)
  assert.equal(comp.totalExtraWidthPx % 2, 0)
  const noCompLeft = motionEnvApi2.computeAsymmetricCenterCompensation({
    anchor: 'left', expanded: false, tucked: false, leftWingPx: 0, rightWingPx: 48
  })
  assert.deepEqual({ ...noCompLeft }, { padLeftPx: 0, padRightPx: 0, totalExtraWidthPx: 0 })

  // 顶栏 Tab 150ms 悬停防误触 + 点击 0ms 即时响应
  assert.equal(motionEnvApi2.TAB_HOVER_DWELL_MS, 150)
  assert.equal(motionEnvApi2.resolveTabSwitchDelay('click', false), 0)
  assert.equal(motionEnvApi2.resolveTabSwitchDelay('hover', false), 150)
})

function readIslandAggregatedSources() {
  const islandSource = fs.readFileSync(new URL('../src/features/island/IslandEntry.vue', import.meta.url), 'utf8')
  const composableDir = new URL('../src/features/island/composables/', import.meta.url)
  const composableSources = fs.existsSync(composableDir)
    ? fs.readdirSync(composableDir)
        .filter(name => name.endsWith('.ts'))
        .sort()
        .map(name => fs.readFileSync(new URL(name, composableDir), 'utf8'))
        .join('\n')
    : ''
  const componentDir = new URL('../src/features/island/components/', import.meta.url)
  const componentSources = fs.existsSync(componentDir)
    ? fs.readdirSync(componentDir)
        .filter(name => name.endsWith('.vue'))
        .sort()
        .map(name => fs.readFileSync(new URL(name, componentDir), 'utf8'))
        .join('\n')
    : ''
  return { islandSource, allSource: `${islandSource}\n${composableSources}\n${componentSources}` }
}

await test('灵动岛架构红线：不放会议隐身按钮、Orca 通知不强展大面板且接入无头双账号与按需遥测', () => {
  const { allSource: islandSource } = readIslandAggregatedSources()
  assert.equal(islandSource.includes('hideFromCapture'), false)
  assert.equal(islandSource.includes('会议隐身'), false)
  assert.ok(islandSource.includes("approvalItems.value.filter(item => item.kind !== 'notice')"))
  assert.ok(islandSource.includes('questionCardOpen = ref(shouldAutoExpandForPrompt())'))
  assert.ok(islandSource.includes('questionCardOpen.value && pendingPrompts.value.length > 0'))
  assert.ok(islandSource.includes('OrcaActivityCard'))
  assert.ok(islandSource.includes('island-orca-pulse'))
  assert.ok(islandSource.includes('island-orca-accounts'))
  assert.ok(islandSource.includes('OrcaAccountRing'))
  assert.ok(islandSource.includes('syncProviderDemand'))
})

const themesSource = fs.readFileSync(new URL('../src/lib/themes.ts', import.meta.url), 'utf8')
const themesMod = ts.transpileModule(themesSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const themesCtx = { exports: {} }
vm.runInNewContext(themesMod, themesCtx)
const themesApi = themesCtx.exports

await test('主题注册顺序、标签、暗色归属与已删除主题平滑回退保持完整', () => {
  assert.deepEqual([...themesApi.THEME_MODES], [
    'system', 'light', 'dark', 'midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink'
  ])
  for (const mode of ['midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink']) {
    assert.equal(themesApi.isDarkThemeMode(mode), mode !== 'crystal' && mode !== 'ink')
    assert.equal(themesApi.isStyleThemeMode(mode), true)
    assert.equal(themesApi.THEME_META[mode].row, 'style')
    assert.equal(themesApi.THEME_META[mode].category, 'style')
  }
  // 已删除的液态玻璃与疾速赛车主题平滑回退至默认深色，绝不抛错或残留无效枚举
  assert.equal(themesApi.isThemeMode('liquid-glass'), false)
  assert.equal(themesApi.isThemeMode('racing'), false)
  assert.equal(themesApi.normalizeThemeMode('liquid'), 'dark')
  assert.equal(themesApi.normalizeThemeMode('liquid-glass'), 'dark')
  assert.equal(themesApi.normalizeThemeMode('racing'), 'dark')
  assert.equal(themesApi.normalizeThemeMode('scroll'), 'light')

  const state = { ui: {}, settings: {} }
  const storeApi = subject(['applyUiState'], { state })
  storeApi.applyUiState({ theme: 'liquid-glass' })
  assert.equal(state.settings.theme, 'dark')
  storeApi.applyUiState({ theme: 'racing' })
  assert.equal(state.settings.theme, 'dark')
  storeApi.applyUiState({ theme: 'liquid' })
  assert.equal(state.settings.theme, 'dark')
  storeApi.applyUiState({ theme: 'midnight' })
  assert.equal(state.settings.theme, 'midnight')
})

await test('第六轮复审回归：脉冲悬停继承暂停、directJumpHold 防回缩、可见性同步与四主题两翼居中叠加', () => {
  // 1) 脉冲悬停继承 paused 状态（新建、跨源覆盖、同源刷新）
  const pulseSource = fs.readFileSync(new URL('../src/features/island/notificationPulse.ts', import.meta.url), 'utf8')
  const pulseMod = ts.transpileModule(pulseSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const pulseCtx = { exports: {} }
  vm.runInNewContext(pulseMod, pulseCtx)
  const pulseApi = pulseCtx.exports

  const first = pulseApi.triggerNotificationPulse(null, {
    id: 'orca-1', source: 'orca', summary: 'Orca 完成', action: 'focus-orca'
  }, 1000, true).next
  assert.equal(first.paused, true, '鼠标悬停时新到达的脉冲应初始化为暂停态')
  const afterTick = pulseApi.advanceNotificationPulse(first, 5000)
  assert.equal(afterTick.remainingMs, first.remainingMs, '暂停态脉冲倒计时不应消耗')

  const crossSource = pulseApi.triggerNotificationPulse(first, {
    id: 'mail-1', source: 'mail', summary: '新邮件', action: 'open-mail'
  }, 2000, true).next
  assert.equal(crossSource.source, 'mail')
  assert.equal(crossSource.paused, true, '悬停期间跨源覆盖脉冲也必须继承暂停态')

  // 2) directJumpHold 在宿主异步落地前锁住展开态，避免 1–2 帧中间回缩或切回细线
  assert.equal(
    motionEnvApi2.resolveEffectiveExpanded({
      blockingApproval: false, hostExpanded: false, hoverClosing: false, directJumpHold: true
    }),
    true
  )
  assert.equal(
    motionEnvApi2.resolveEffectiveExpanded({
      blockingApproval: false, hostExpanded: false, hoverClosing: true, directJumpHold: true
    }),
    false
  )
  assert.equal(
    motionEnvApi2.resolveEffectiveExpanded({
      blockingApproval: false, hostExpanded: false, hoverClosing: false, directJumpHold: false
    }),
    false
  )

  // 3) IslandEntry 监听 island-visibility、携带递增 seq、保护切号、四大主题叠加 --wing-pad-*
  const { allSource: islandSource } = readIslandAggregatedSources()
  const variantsCss = fs.readFileSync(new URL('../src/features/island/styles/island-variants.css', import.meta.url), 'utf8')
  const boldCss = fs.readFileSync(new URL('../src/features/island/bold-variants.css', import.meta.url), 'utf8')
  const desktopFeaturesSource = fs.readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  assert.ok(islandSource.includes("listenHost<boolean>('island-visibility'"))
  assert.ok(islandSource.includes('barVisible: barWindowVisible.value'))
  assert.ok(islandSource.includes('seq: providerDemandSeq'))
  assert.ok(islandSource.includes('!switchingOrcaAccountId.value'))
  assert.ok(variantsCss.includes('calc(12px + var(--wing-pad-left, 0px))'))
  assert.ok(variantsCss.includes('calc(11px + var(--wing-pad-left, 0px))'))
  assert.ok(boldCss.includes('calc(11px + var(--wing-pad-left, 0px))'))
  assert.ok(desktopFeaturesSource.includes('let disposed = false') && desktopFeaturesSource.includes('disposed = true'))
})

await test('第六轮二次复审回归：activateCapsule 直跳锁、右键快捷菜单移除、LiquidSkin 圆角同步与脉冲/刷新边界收口', () => {
  const { islandSource, allSource } = readIslandAggregatedSources()
  const interactionSource = fs.readFileSync(new URL('../src/features/island/composables/useIslandInteraction.ts', import.meta.url), 'utf8')
  const layoutSource = fs.readFileSync(new URL('../src/features/island/composables/useIslandLayout.ts', import.meta.url), 'utf8')
  const liquidSkinSource = fs.readFileSync(new URL('../src/features/island/motion/LiquidSkin.vue', import.meta.url), 'utf8')

  // 1) activateCapsule 不在 expand(true, true) 前提前清空浮卡，仅在 if (expanded.value) 分支清理
  const activateMatch = interactionSource.match(/function activateCapsule[\s\S]*?\n  \}/)
  assert.ok(activateMatch, '应存在 activateCapsule 函数')
  const activateBody = activateMatch[0]
  const expandedBranchIdx = activateBody.indexOf('if (expanded.value)')
  assert.ok(expandedBranchIdx > 0)
  const beforeExpandedBranch = activateBody.slice(0, expandedBranchIdx)
  assert.equal(beforeExpandedBranch.includes('orcaAccountCardOpen.value = false'), false, 'activateCapsule 不应在展开判断前提前清空 orcaAccountCardOpen')

  // 2) 胶囊右键快捷菜单（含模板、runQuickAction 与 quickMenuOpen 状态）已整块删除，不得回流
  assert.equal(allSource.includes('runQuickAction'), false, '胶囊右键快捷菜单 runQuickAction 应已彻底删除')
  assert.equal(allSource.includes('quickMenuOpen'), false, '胶囊右键快捷菜单状态 quickMenuOpen 应已彻底删除')
  assert.equal(allSource.includes('capsule-quick-menu'), false, '胶囊右键快捷菜单模板应已彻底删除')

  // 3) LiquidSkin 支持可选 radius；split 卡片使用固定圆角防收起跳变
  assert.ok(liquidSkinSource.includes('radius?: number'), 'LiquidSkin 应声明可选 radius prop')
  assert.ok(liquidSkinSource.includes("v !== 'telemetry' && typeof props.radius === 'number'"), 'LiquidSkin 应在 floating 标准分支优先采用 props.radius')
  const liquidSkinBlock = islandSource.match(/<LiquidSkin\s+v-if="!isSplit"[\s\S]*?\/>/)
  assert.ok(liquidSkinBlock && liquidSkinBlock[0].includes(':radius="isNotch ? topEarMetrics.bottomCorner : cornerRadius"'), '主壳体 LiquidSkin 应透传 radius')
  assert.ok(islandSource.includes(':corner-radius="floatingShellRadius[variant]"'), 'split 分体卡片 GlassLight 应使用固定卡片圆角查表')
  assert.ok(layoutSource.includes('standard: 14, telemetry: 12, mecha: 4, pixel: 4, blueprint: 2, neon: 20,') && layoutSource.includes('floatingShellRadius'), 'floatingShellRadius 应保持深浅色 14px 及各变体既有圆角数值')

  // 4) suppressed 清空悬停态时恢复脉冲倒计时；手动刷新返回空列表时保留缓存账号
  const suppressedMatch = interactionSource.match(/watch\(suppressed,[\s\S]*?\n  \}\)/)
  assert.ok(suppressedMatch && suppressedMatch[0].includes('pausePulseCountdown(false)'), 'watch(suppressed) 应恢复脉冲倒计时')
  const orcaAccountsSource = fs.readFileSync(new URL('../src/features/island/composables/useOrcaAccounts.ts', import.meta.url), 'utf8')
  const refreshMatch = orcaAccountsSource.match(/async function handleRefreshOrcaAccounts[\s\S]*?\n  \}/)
  assert.ok(refreshMatch && refreshMatch[0].includes('snap.accounts.length > 0 || orcaAccountsSnapshot.value.accounts.length === 0'), 'handleRefreshOrcaAccounts 应在空结果/失败时保留已有缓存列表')
})

const orcaActivitySource = fs.readFileSync(new URL('../src/features/island/orcaActivity.ts', import.meta.url), 'utf8')
const orcaActivityMod = ts.transpileModule(orcaActivitySource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const orcaActivityCtx = { exports: {} }
vm.runInNewContext(orcaActivityMod, orcaActivityCtx)
const orcaActivityApi = orcaActivityCtx.exports

await test('第八轮 · OrcaActivity 动态历史队列：插入去重、上限 15 条、未读计数、标已读与清空', () => {
  assert.equal(orcaActivityApi.MAX_ORCA_ACTIVITIES, 15)
  let list = []
  for (let i = 1; i <= 18; i++) {
    const res = orcaActivityApi.pushOrcaActivity(list, {
      id: `act-${i}`,
      sessionId: `sess-${i}`,
      projectName: `Proj-${i}`,
      phase: i % 3 === 0 ? 'blocked' : 'done',
      title: `Orca · Proj-${i}`,
      summary: `Orca · 任务已完成 · 完成步骤 ${i}`,
      tooltip: `详细内容 ${i}`,
      timestampMs: 1000 + i
    })
    list = res.items
  }
  // 严格裁剪为 15 条，最新记录置顶且未读数为 15
  assert.equal(list.length, 15)
  assert.equal(list[0].id, 'act-18')
  assert.equal(list[14].id, 'act-4')
  assert.equal(orcaActivityApi.countUnreadOrcaActivities(list), 15)

  // 同 ID 再次插入应去重并重新置顶为未读
  const deduped = orcaActivityApi.pushOrcaActivity(
    orcaActivityApi.markOrcaActivityRead(list, 'act-10'),
    {
      id: 'act-10',
      sessionId: 'sess-10',
      projectName: 'Proj-10',
      phase: 'done',
      title: 'Proj-10',
      summary: 'Orca · 任务已完成 · 刷新摘要 10',
      tooltip: '刷新详情 10',
      timestampMs: 9999
    }
  )
  list = deduped.items
  assert.equal(list.length, 15)
  assert.equal(list[0].id, 'act-10')
  assert.equal(list[0].unread, true)
  assert.equal(list.filter(item => item.id === 'act-10').length, 1)

  // 单条标已读、全部已读与清空
  list = orcaActivityApi.markOrcaActivityRead(list, 'act-10')
  assert.equal(list[0].unread, false)
  assert.equal(orcaActivityApi.countUnreadOrcaActivities(list), 14)

  list = orcaActivityApi.markAllOrcaActivitiesRead(list)
  assert.equal(orcaActivityApi.countUnreadOrcaActivities(list), 0)

  list = orcaActivityApi.clearOrcaActivities()
  assert.deepEqual([...list], [])
  assert.equal(orcaActivityApi.countUnreadOrcaActivities(list), 0)
})

await test('第八轮 · formatOrcaPulseSegments 剥离冗余 Orca 前缀并保留项目名与精炼首句', () => {
  assert.equal(
    orcaActivityApi.stripRedundantOrcaPrefix('Orca · 任务已完成 · 修复了登录态校验'),
    '修复了登录态校验'
  )
  assert.equal(
    orcaActivityApi.stripRedundantOrcaPrefix('Orca · 等待回复 · 请确认部署目标'),
    '请确认部署目标'
  )

  // 结构化字段优先且清洗首行
  const structured = orcaActivityApi.formatOrcaPulseSegments({
    sessionId: 's-1',
    phase: 'done',
    projectName: 'DesktopHub-Lite',
    statusLabel: '已完成',
    oneLineSummary: 'Orca · 任务已完成 · 新增 Orca 动态详情卡\n第二行详细补充',
    title: 'Orca · 任务已完成',
    summary: 'Orca · 任务已完成 · 兜底摘要',
    tooltip: '完整说明',
    timestampMs: 2000
  })
  assert.equal(structured.projectName, 'DesktopHub-Lite')
  assert.equal(structured.statusLabel, '已完成')
  assert.equal(structured.oneLineSummary, '新增 Orca 动态详情卡')

  // 无结构化 projectName 时从 title 回退解析且不带 Orca 前缀
  const fallback = orcaActivityApi.formatOrcaPulseSegments({
    sessionId: 's-2',
    phase: 'done',
    title: 'Orca · MyWorkspace · 任务已完成',
    summary: 'Orca · 任务已完成 · 完成构建与打包验证',
    tooltip: '详情内容',
    timestampMs: 3000
  })
  assert.equal(fallback.projectName, 'MyWorkspace')
  assert.equal(fallback.statusLabel, '已完成')
  assert.equal(fallback.oneLineSummary, '完成构建与打包验证')
})

await test('第八轮 · notificationPulse 支持 open-orca-activity 动作与结构化分层字段', () => {
  const pulseSource = fs.readFileSync(new URL('../src/features/island/notificationPulse.ts', import.meta.url), 'utf8')
  const pulseMod = ts.transpileModule(pulseSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const pulseCtx = { exports: {} }
  vm.runInNewContext(pulseMod, pulseCtx)
  const pulseApi = pulseCtx.exports

  const first = pulseApi.triggerNotificationPulse(null, {
    id: 'orca-p1',
    source: 'orca',
    summary: '已完成构建',
    action: 'open-orca-activity',
    projectName: 'ProjAlpha',
    statusLabel: '已完成',
    oneLineSummary: '已完成构建',
    activityId: 'act-alpha-1'
  }, 1000)

  assert.equal(first.refreshedInPlace, false)
  assert.equal(first.next.action, 'open-orca-activity')
  assert.equal(first.next.projectName, 'ProjAlpha')
  assert.equal(first.next.statusLabel, '已完成')
  assert.equal(first.next.oneLineSummary, '已完成构建')
  assert.equal(first.next.activityId, 'act-alpha-1')

  // 同源刷新时覆盖结构化字段，不残留上一项目信息
  const second = pulseApi.triggerNotificationPulse(first.next, {
    id: 'orca-p2',
    source: 'orca',
    summary: '测试全绿',
    action: 'open-orca-activity',
    projectName: 'ProjBeta',
    statusLabel: '已阻塞',
    oneLineSummary: '等待确认',
    activityId: 'act-beta-2'
  }, 2000)

  assert.equal(second.refreshedInPlace, true)
  assert.equal(second.next.count, 2)
  assert.equal(second.next.projectName, 'ProjBeta')
  assert.equal(second.next.statusLabel, '已阻塞')
  assert.equal(second.next.oneLineSummary, '等待确认')
  assert.equal(second.next.activityId, 'act-beta-2')
})

await test('第八轮 · 提问队列纯逻辑：绝不强弹、胶囊轻提示、循环导航、回复通道与剪贴板格式化', () => {
  // 1) 绝不暴力强弹大面板
  assert.equal(orcaActivityApi.shouldAutoExpandForPrompt(), false)

  // 2) 收起态胶囊轻提示文案
  assert.equal(orcaActivityApi.formatQuestionCapsulePrompt([]), null)
  const capsulePrompt = orcaActivityApi.formatQuestionCapsulePrompt([
    { projectName: 'DesktopHub-Lite', source: 'Orca', title: '选择测试方案' },
    { projectName: 'OtherRepo', source: 'Orca', title: '确认发布' }
  ])
  assert.equal(capsulePrompt.projectName, 'DesktopHub-Lite')
  assert.equal(capsulePrompt.count, 2)
  assert.equal(capsulePrompt.label, 'DesktopHub-Lite · 等待回答 · 2')
  assert.ok(capsulePrompt.ariaText.includes('DesktopHub-Lite · 等待回答 · 2'))

  // 3) < 1 / N > 安全循环导航
  assert.equal(orcaActivityApi.stepQuestionIndex(0, -1, 3), 2)
  assert.equal(orcaActivityApi.stepQuestionIndex(2, 1, 3), 0)
  assert.equal(orcaActivityApi.stepQuestionIndex(0, 1, 3), 1)
  assert.equal(orcaActivityApi.stepQuestionIndex(0, 1, 1), 0)
  assert.equal(orcaActivityApi.stepQuestionIndex(0, 1, 0), 0)

  // 4) 区分 direct 与 jump-confirm 回复通道
  assert.equal(orcaActivityApi.resolvePromptReplyMode({}), 'direct')
  assert.equal(orcaActivityApi.resolvePromptReplyMode({ replyMode: 'direct' }), 'direct')
  assert.equal(orcaActivityApi.resolvePromptReplyMode({ replyMode: 'jump-confirm' }), 'jump-confirm')

  // 5) 剪贴板答案格式化
  const formatted = orcaActivityApi.formatAnswersForClipboard(
    [
      { id: 'q1', question: '选择构建目标？' },
      { id: 'q2', question: '补充备注？' }
    ],
    [
      { id: 'q1', selected: ['Windows x64'] },
      { id: 'q2', selected: [], custom: '仅构建 release' }
    ]
  )
  assert.ok(formatted.includes('1. 选择构建目标？'))
  assert.ok(formatted.includes('回答：Windows x64'))
  assert.ok(formatted.includes('2. 补充备注？'))
  assert.ok(formatted.includes('回答：仅构建 release'))
})

await test('第八轮 · CapsuleMorphGlyph 补齐 pulse 与 question 矢量路径映射并杜绝退化圆点', () => {
  const glyphSource = fs.readFileSync(new URL('../src/features/island/CapsuleMorphGlyph.vue', import.meta.url), 'utf8')
  assert.ok(/pulse\s*:\s*\{[\s\S]*?d:\s*'M/.test(glyphSource), 'SHAPES 应定义 pulse 非空矢量路径')
  assert.ok(/question\s*:\s*\{[\s\S]*?d:\s*'M/.test(glyphSource), 'SHAPES 应定义 question 非空矢量路径')
  assert.ok(glyphSource.includes("props.kind === 'pulse'"), 'resolveKey 应显式映射 pulse')
  assert.ok(glyphSource.includes("props.kind === 'question'"), 'resolveKey 应显式映射 question')

  // 顺带校验新增与修改的视图组件不引入禁用 DOM backdrop-filter
  const activityCardSource = fs.readFileSync(new URL('../src/features/island/OrcaActivityCard.vue', import.meta.url), 'utf8')
  const questionFormSource = fs.readFileSync(new URL('../src/features/island/QuestionForm.vue', import.meta.url), 'utf8')
  const approvalPromptSource = fs.readFileSync(new URL('../src/features/island/ApprovalPrompt.vue', import.meta.url), 'utf8')
  for (const sfc of [activityCardSource, questionFormSource, approvalPromptSource]) {
    assert.equal(/backdrop-filter\s*:/i.test(sfc), false, '组件严禁使用 DOM backdrop-filter')
  }
})

await test('应用网格显示名称开关：飞行广播防闪回且网页预览态可经 localStorage 持久化恢复', async () => {
  // 1) 桌面端：saveIslandAppearancePatch({ showAppNames: false }) 立即更新 state，飞行中收到旧 ui-state 广播不闪回
  const job = deferred()
  const calls = []
  const desktopState = {
    ui: {
      islandAppearance: { showAppNames: true, keepCapsuleVisible: false, motion: 'glide', orcaTrackedAccountIds: [] },
      islandAnchor: 'center',
      islandHoverMs: 320,
      islandLeaveMs: 450,
      islandReducedMotion: false
    },
    settings: { theme: 'dark' }
  }
  const desktopApi = subject(
    ['saveIslandAppearancePatch', 'applyUiState'],
    {
      state: desktopState,
      isDesktop: true,
      invokeHost: (cmd, args) => {
        calls.push({ cmd, args })
        return job.promise
      }
    },
    'let appearancePatchQueue: Promise<void> = Promise.resolve(); let pendingAppearanceOps = 0; let lastSettingsRequest = 0;'
  )
  const saving = desktopApi.saveIslandAppearancePatch({ showAppNames: false })
  await Promise.resolve()
  assert.equal(desktopState.ui.islandAppearance.showAppNames, false, '切换后应立即乐观生效')
  // 模拟飞行途中收到一帧旧的 ui-state 广播
  desktopApi.applyUiState({
    islandExpanded: true,
    islandAnchor: 'center',
    islandShape: 'floating',
    islandPage: 'applications',
    islandHoverMs: 320,
    islandLeaveMs: 450,
    islandReducedMotion: false,
    islandAppearance: { showAppNames: true, keepCapsuleVisible: false, motion: 'glide', orcaTrackedAccountIds: [] },
    theme: 'dark'
  })
  assert.equal(desktopState.ui.islandAppearance.showAppNames, false, '飞行期间旧广播不得将 showAppNames 闪回为 true')
  job.resolve()
  await saving
  assert.equal(calls.length, 1)
  assert.equal(calls[0].cmd, 'save_island_appearance')
  assert.equal(calls[0].args.appearance.showAppNames, false)

  // 2) 网页预览态：写入 localStorage 后刷新可恢复 showAppNames=false
  const storageMap = new Map()
  const fakeLocalStorage = {
    getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)) }
  }
  const browserState = {
    ui: {
      islandAppearance: { showAppNames: true, orcaTrackedAccountIds: [] },
      islandAnchor: 'center',
      islandHoverMs: 320,
      islandLeaveMs: 450,
      islandReducedMotion: false
    }
  }
  const browserApi = subject(
    ['readBrowserAppearancePrefs', 'writeBrowserAppearancePrefs', 'saveIslandAppearancePatch'],
    {
      state: browserState,
      isDesktop: false,
      localStorage: fakeLocalStorage
    },
    'const BROWSER_APPEARANCE_STORAGE_KEY = "desktophub-lite:preview-appearance"; let appearancePatchQueue: Promise<void> = Promise.resolve(); let pendingAppearanceOps = 0;'
  )
  await browserApi.saveIslandAppearancePatch({ showAppNames: false })
  assert.equal(browserState.ui.islandAppearance.showAppNames, false)
  assert.equal(browserApi.readBrowserAppearancePrefs().showAppNames, false, '刷新后应从 localStorage 恢复 showAppNames=false')
  await browserApi.saveIslandAppearancePatch({ showAppNames: true })
  assert.equal(browserApi.readBrowserAppearancePrefs().showAppNames, true, '重新开启后应持久化恢复 showAppNames=true')
})

await test('Orca 任务动态卡片已移除「复制全文」按钮与冗余复制逻辑，保留「切至该项目」等核心操作', () => {
  const cardSource = fs.readFileSync(new URL('../src/features/island/OrcaActivityCard.vue', import.meta.url), 'utf8')
  const entrySource = fs.readFileSync(new URL('../src/features/island/IslandEntry.vue', import.meta.url), 'utf8')
  assert.equal(cardSource.includes('复制全文'), false, '任务动态卡片不得再渲染「复制全文」按钮')
  assert.equal(cardSource.includes('handleCopy'), false, '应清理无用的 handleCopy 逻辑')
  assert.equal(cardSource.includes('copiedId'), false, '应清理无用的 copiedId 状态')
  assert.equal(cardSource.includes('copyIslandText'), false, '应清理无用的 copyIslandText 导入')
  assert.equal(cardSource.includes('.secondary-btn'), false, '应清理无用的 .secondary-btn 样式')
  assert.equal(/\bcopied\s*:\s*\[/.test(cardSource), false, '应清理无用的 copied emit 声明')
  assert.equal(entrySource.includes('@copied='), false, 'IslandEntry 不应再绑定已移除的 @copied 事件')
  assert.ok(cardSource.includes('切至该项目'), '应保留「切至该项目」核心操作按钮')
  assert.ok(cardSource.includes('全部已读') && cardSource.includes('清空'), '应保留顶栏全部已读与清空操作')
})

await test('文件中转站拖放状态流、路径归一化、双通道防重与防误收起回归校验', () => {
  const dropStateSource = fs.readFileSync(new URL('../src/features/files/fileDropState.ts', import.meta.url), 'utf8')
  const dropStateMod = ts.transpileModule(dropStateSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const dropCtx = { exports: {} }
  vm.runInNewContext(dropStateMod, dropCtx)
  const dropApi = dropCtx.exports

  // 1) 路径归一化：去空白、剥离 \\?\C:\、统一反斜杠并大小写不敏感去重
  assert.deepEqual(
    [...dropApi.normalizeDropPaths([
      '  \\\\?\\C:\\Users\\demo\\a.txt  ',
      'c:/Users/demo/a.txt',
      '',
      '   ',
      'D:/docs/b.pdf',
      '\\\\?\\UNC\\srv\\share\\c.zip'
    ])],
    [
      'C:\\Users\\demo\\a.txt',
      'D:\\docs\\b.pdf',
      '\\\\?\\UNC\\srv\\share\\c.zip'
    ]
  )

  // 2) 门控与双通道防重复 drop
  assert.equal(dropApi.canAcceptFileDrop({ shelfBusy: false, blockingApproval: false }), true)
  assert.equal(dropApi.canAcceptFileDrop({ shelfBusy: true, blockingApproval: false }), false)
  assert.equal(dropApi.canAcceptFileDrop({ shelfBusy: false, blockingApproval: true }), false)

  const sig = dropApi.buildDropSignature(['C:\\a.txt', 'D:\\b.txt'])
  assert.equal(
    dropApi.shouldIgnoreDuplicateDrop({ signature: sig, atMs: 1000 }, ['c:/a.txt', 'd:/b.txt'], 1200),
    true,
    '350ms 窗口内同批路径的重复 drop 必须被去重忽略'
  )
  assert.equal(
    dropApi.shouldIgnoreDuplicateDrop({ signature: sig, atMs: 1000 }, ['c:/a.txt', 'd:/b.txt'], 1500),
    false,
    '超过去重窗口后的再次拖入应正常放行'
  )

  // 3) 状态流：收起态拖入 enter -> 高频 over 不重复切页 -> 松手 drop 入站 -> 拖离 leave 仅非悬停/非编辑时收起
  const onEnter = dropApi.reduceFileDropEvent(
    { receivingFiles: false, expanded: false, page: 'applications', hovering: false, editing: false },
    { kind: 'enter', paths: ['C:\\demo\\a.txt'] }
  )
  assert.equal(onEnter.nextReceivingFiles, true)
  assert.equal(onEnter.shouldCancelCollapseAndOverlays, true)
  assert.equal(onEnter.shouldSwitchToFiles, true)
  assert.equal(onEnter.pathsToAdd.length, 0)

  const onOver = dropApi.reduceFileDropEvent(
    { receivingFiles: true, expanded: false, page: 'applications', hovering: false, editing: true },
    { kind: 'over' }
  )
  assert.equal(onOver.nextReceivingFiles, true)
  assert.equal(onOver.shouldSwitchToFiles, false, '高频 over 不得在切页 IPC 在途时重复触发 select_island_page')

  const onDrop = dropApi.reduceFileDropEvent(
    { receivingFiles: true, expanded: true, page: 'files', hovering: false, editing: true },
    { kind: 'drop', paths: ['C:/demo/a.txt', 'D:\\demo\\b.png'] }
  )
  assert.equal(onDrop.nextReceivingFiles, false)
  assert.equal(onDrop.shouldClosePreview, true)
  assert.deepEqual([...onDrop.pathsToAdd], ['C:\\demo\\a.txt', 'D:\\demo\\b.png'])
  assert.equal(onDrop.shouldScheduleLeave, false)
  assert.equal(onDrop.postDropCollapseDelayMs, dropApi.POST_DROP_COLLAPSE_DELAY_MS)
  assert.equal(dropApi.shouldSchedulePostDropCollapse({ expanded: true, hovering: false, pinned: false, editing: false }), true)
  assert.equal(dropApi.shouldSchedulePostDropCollapse({ expanded: true, hovering: true, pinned: false, editing: false }), false)
  assert.equal(dropApi.shouldSchedulePostDropCollapse({ expanded: true, hovering: false, pinned: true, editing: false }), false)
  assert.equal(dropApi.shouldSchedulePostDropCollapse({ expanded: true, hovering: false, pinned: false, editing: true }), false)
  assert.equal(dropApi.shouldSchedulePostDropCollapse({ expanded: false, hovering: false, pinned: false, editing: false }), false)

  const onLeaveOutside = dropApi.reduceFileDropEvent(
    { receivingFiles: true, expanded: true, page: 'files', hovering: false, editing: false },
    { kind: 'leave' }
  )
  assert.equal(onLeaveOutside.nextReceivingFiles, false)
  assert.equal(onLeaveOutside.shouldScheduleLeave, true)

  const onLeaveWhileHovering = dropApi.reduceFileDropEvent(
    { receivingFiles: true, expanded: true, page: 'files', hovering: true, editing: false },
    { kind: 'leave' }
  )
  assert.equal(onLeaveWhileHovering.nextReceivingFiles, false)
  assert.equal(onLeaveWhileHovering.shouldScheduleLeave, false)

  // 4) 宿主接线与组件契约校验
  const shelfSource = fs.readFileSync(new URL('../src/features/files/FileShelf.vue', import.meta.url), 'utf8')
  const interactionSource = fs.readFileSync(new URL('../src/features/island/composables/useIslandInteraction.ts', import.meta.url), 'utf8')
  const dodgeComposableSource = fs.readFileSync(new URL('../src/features/island/composables/useCursorDodge.ts', import.meta.url), 'utf8')
  assert.ok(shelfSource.includes("invokeHost('ensure_bar_drop_target')"), 'FileShelf 挂载时应自愈校准原生拖放目标')
  assert.ok(shelfSource.includes('shelf-drop-banner'), 'FileShelf 非空态拖入时也应提供明确的高亮提示条')
  assert.ok(
    /finally\s*\{\s*shelf\.busy\s*=\s*false[\s\S]*?if\s*\(paths\?\.length\)\s*await\s+addShelfFiles\(paths\)/.test(shelfSource),
    'FileShelf pick() 必须先释放 shelf.busy 再调用 addShelfFiles，防止手动选文件被早退吞掉'
  )
  assert.ok(interactionSource.includes("'island-file-drop'"), 'useIslandInteraction 应监听原生自愈拖放通道 island-file-drop')
  assert.ok(interactionSource.includes('closeOcrPanel()') && interactionSource.includes('orcaActivityOpen.value = false'), '拖入文件时应清理遮挡中的 OCR 与任务动态浮层')
  assert.ok(dodgeComposableSource.includes('receivingFiles.value'), 'useCursorDodge 应在文件拖入期间暂停避让')
  assert.ok(interactionSource.includes('schedulePostDropCollapse(decision.postDropCollapseDelayMs)'), '外部拖放落盘完成后应调度延迟自动收起')
  assert.ok(interactionSource.includes('clearPostDropCollapseTimer()'), '指针移入/关闭时应及时取消落盘延迟收起定时器')
})

await test('P0-2：多分支共享 chrome/modeNav 引用在 rail ⇄ dock ⇄ dual 切换时不被旧分支晚卸载清零', () => {
  const refOwnSource = fs.readFileSync(new URL('../src/features/island/refOwnership.ts', import.meta.url), 'utf8')
  const refOwnMod = ts.transpileModule(refOwnSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const refOwnCtx = { exports: {} }
  vm.runInNewContext(refOwnMod, refOwnCtx)
  const { createOwnedElementBinder } = refOwnCtx.exports

  // 1) 模拟 rail -> dock（前分支先挂载 top-toolbar，后分支晚卸载 body-toolbar 传入 null）
  const chromeRef = { value: null }
  const chromeBinder = createOwnedElementBinder(chromeRef)
  const bodyEl = { tag: 'body-chrome' }
  const topEl = { tag: 'top-chrome' }
  chromeBinder.bind('body-toolbar')(bodyEl)
  assert.equal(chromeRef.value, bodyEl)
  assert.equal(chromeBinder.getOwner(), 'body-toolbar')
  // 新分支先挂载接管
  chromeBinder.bind('top-toolbar')(topEl)
  assert.equal(chromeRef.value, topEl)
  assert.equal(chromeBinder.getOwner(), 'top-toolbar')
  // 旧分支后卸载传入 null：严禁清零已挂载的新元素
  chromeBinder.bind('body-toolbar')(null)
  assert.equal(chromeRef.value, topEl)
  assert.equal(chromeBinder.getOwner(), 'top-toolbar')

  // 2) 模拟 dock -> dual -> rail -> dock 全向切换的 modeNav 引用保真
  const navRef = { value: null }
  const navBinder = createOwnedElementBinder(navRef)
  const dockNav = { tag: 'dock-nav' }
  const dualNav = { tag: 'dual-nav' }
  const railNav = { tag: 'rail-nav' }
  navBinder.set('top-dock', dockNav)
  // dock -> dual（新 dual 先挂载，旧 dock 后卸载）
  navBinder.set('top-dual', dualNav)
  navBinder.set('top-dock', null)
  assert.equal(navRef.value, dualNav)
  // dual -> rail（rail 先挂载，dual 后卸载）
  navBinder.set('nav-rail', railNav)
  navBinder.set('top-dual', null)
  assert.equal(navRef.value, railNav)
  // rail -> dock（dock 先挂载，rail 后卸载）
  navBinder.set('top-dock', dockNav)
  navBinder.set('nav-rail', null)
  assert.equal(navRef.value, dockNav)
  // 同一活跃源卸载应正常清空
  navBinder.set('top-dock', null)
  assert.equal(navRef.value, null)
  assert.equal(navBinder.getOwner(), null)

  // 3) IslandEntry / IslandToolbar / IslandNavRail 接线防回归
  const entrySource = fs.readFileSync(new URL('../src/features/island/IslandEntry.vue', import.meta.url), 'utf8')
  const toolbarSource = fs.readFileSync(new URL('../src/features/island/components/IslandToolbar.vue', import.meta.url), 'utf8')
  assert.ok(entrySource.includes('createOwnedElementBinder(chrome)') && entrySource.includes('createOwnedElementBinder(modeNav)'))
  assert.ok(toolbarSource.includes("props.bindModeNavEl(el as HTMLElement | null, 'dock')") && toolbarSource.includes("props.bindModeNavEl(el as HTMLElement | null, 'dual')"))
})

await test('任务三至八回归：展开态顶部零状态文案、三态宽度阶梯、右键菜单防压扁、Orca呼吸图标、问答闭环与Quick Look多格式解析', () => {
  // 1) 任务 3 & 4 & 6：纯函数规则校验
  const rulesSource = fs.readFileSync(new URL('../src/features/island/capsuleLayoutRules.ts', import.meta.url), 'utf8')
  const rulesMod = ts.transpileModule(rulesSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const rulesCtx = { exports: {} }
  vm.runInNewContext(rulesMod, rulesCtx)
  const rulesApi = rulesCtx.exports

  assert.equal(rulesApi.shouldHideCapsuleTopText(true), true, '展开态顶部抓手区必须始终隐藏状态文案')
  assert.equal(rulesApi.shouldHideCapsuleTopText(false), false, '收起态允许展示胶囊状态文案')

  // 瞬态胶囊宽度锚定：从宽遥测(480px)切入「已截屏」不得骤缩到 296px，且不得超过展开态内宽(504px)
  const ocrFloor = rulesApi.computeTransientCapsuleFloor({
    variant: 'standard', scale: 1, expandedInnerWidth: 504, restingWidth: 480, kind: 'quick-ocr'
  })
  assert.ok(ocrFloor >= 400 && ocrFloor <= 504, `已截屏瞬态底宽应平滑锚定在 400~504px，实测 ${ocrFloor}`)
  const idleOcrFloor = rulesApi.computeTransientCapsuleFloor({
    variant: 'standard', scale: 1, expandedInnerWidth: 504, restingWidth: 128, kind: 'quick-ocr'
  })
  assert.ok(idleOcrFloor >= 310 && idleOcrFloor <= 504, `从闲置时钟切入已截屏也应具备从容底宽，实测 ${idleOcrFloor}`)

  // Orca 紧凑呼吸图标宽度严格精简，不撑胖收起胶囊
  const orcaSingleW = rulesApi.estimateCapsuleBadgeWidth({ text: '', compactIndicator: true })
  const orcaMultiW = rulesApi.estimateCapsuleBadgeWidth({ text: '', compactIndicator: true, count: 3 })
  const textBadgeW = rulesApi.estimateCapsuleBadgeWidth({ text: 'Orca 思考中' })
  assert.ok(orcaSingleW <= 28, `Orca 单任务紧凑图标宽应 <= 28px，实测 ${orcaSingleW}`)
  assert.ok(orcaMultiW < textBadgeW / 2, `Orca 多任务紧凑图标(${orcaMultiW})应远小于旧文字徽标(${textBadgeW})`)

  // 2) 任务 3 & 5 & 6：源码契约检查
  const geomSource = fs.readFileSync(new URL('../src/features/island/composables/useIslandGeometry.ts', import.meta.url), 'utf8')
  const capsuleBarSource = fs.readFileSync(new URL('../src/features/island/components/IslandCapsuleBar.vue', import.meta.url), 'utf8')
  const telemetrySource = fs.readFileSync(new URL('../src/features/island/composables/useCapsuleTelemetry.ts', import.meta.url), 'utf8')
  const ctxMenuComposable = fs.readFileSync(new URL('../src/features/island/composables/useIslandContextMenu.ts', import.meta.url), 'utf8')
  const ctxMenuView = fs.readFileSync(new URL('../src/features/island/components/IslandContextMenu.vue', import.meta.url), 'utf8')
  const shelfSource = fs.readFileSync(new URL('../src/features/files/FileShelf.vue', import.meta.url), 'utf8')

  assert.ok(geomSource.includes('shouldHideCapsuleTopText('), 'useIslandGeometry 应使用 shouldHideCapsuleTopText 统一隐藏展开态顶部文案')
  assert.ok(capsuleBarSource.includes("'has-feedback': !expanded && isNoticeStatus"), 'IslandCapsuleBar 展开态不得隐藏 grip 显示顶部反馈')
  assert.ok(capsuleBarSource.includes('is-orca-indicator') && capsuleBarSource.includes('orca-pulse-ring'), 'IslandCapsuleBar 应支持 Orca 呼吸图标指示器')
  assert.ok(telemetrySource.includes('compactIndicator: true'), 'useCapsuleTelemetry 在 Orca working 态应下发紧凑图标而非「Orca 思考中」文字')
  assert.ok(shelfSource.includes('shelf-activity-pill'), 'FileShelf 应在自身工具栏内联展示选择文件中等忙碌态')
  assert.equal(ctxMenuComposable.includes('if (!expanded.value) return'), false, '右键菜单应支持收起态与展开态')
  assert.ok(ctxMenuView.includes('v-if="!tucked && contextMenu.open"'), 'IslandContextMenu 在收起非细线态也应可渲染')

  // 3) 任务 8：Quick Look 多格式纯逻辑单测（格式识别、CSV 引号转义、HTML 清洗、Markdown 渲染）
  const fmtSource = fs.readFileSync(new URL('../src/features/files/filePreviewFormat.ts', import.meta.url), 'utf8')
  const fmtMod = ts.transpileModule(fmtSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const fmtCtx = { exports: {} }
  vm.runInNewContext(fmtMod, fmtCtx)
  const fmtApi = fmtCtx.exports

  assert.equal(fmtApi.detectPreviewCategory('manual.pdf').kind, 'pdf')
  assert.equal(fmtApi.detectPreviewCategory('report.xlsx').kind, 'spreadsheet')
  assert.equal(fmtApi.detectPreviewCategory('legacy.xls').kind, 'spreadsheet')
  assert.equal(fmtApi.detectPreviewCategory('data.csv').kind, 'spreadsheet')
  assert.equal(fmtApi.detectPreviewCategory('spec.docx').kind, 'docx')
  assert.equal(fmtApi.detectPreviewCategory('old.doc').kind, 'legacy-office')
  assert.equal(fmtApi.detectPreviewCategory('deck.ppt').kind, 'legacy-office')
  assert.equal(fmtApi.detectPreviewCategory('shot.webp').kind, 'image')
  assert.equal(fmtApi.detectPreviewCategory('clip.mp4').kind, 'video')
  assert.equal(fmtApi.detectPreviewCategory('voice.mp3').kind, 'audio')
  assert.equal(fmtApi.detectPreviewCategory('notes.md').kind, 'text')
  assert.equal(fmtApi.detectPreviewCategory('folder', true).kind, 'folder')

  const csvSheet = fmtApi.parseCsvText('名称,值,说明\r\n"A,1",42,"含""引号"""\r\nB,100,正常', '测试表')
  assert.equal(csvSheet.name, '测试表')
  assert.equal(csvSheet.totalRows, 3)
  assert.equal(csvSheet.totalCols, 3)
  assert.deepEqual([...csvSheet.rows[1]], ['A,1', '42', '含"引号"'])

  const safeHtml = fmtApi.sanitizeDocxHtml('<h1 onclick="alert(1)">标题</h1><script>evil()</script><a href="javascript:void(0)">链接</a>')
  assert.equal(safeHtml.includes('<script'), false, 'HTML 清洗必须移除 script 标签')
  assert.equal(safeHtml.includes('onclick='), false, 'HTML 清洗必须移除内联事件属性')
  assert.equal(safeHtml.includes('javascript:'), false, 'HTML 清洗必须移除 javascript: 协议')

  const mdHtml = fmtApi.renderSimpleMarkdownHtml('# 标题\n- [x] 已完成\n> 引用')
  assert.ok(mdHtml.includes('<h1>标题</h1>') && mdHtml.includes('☑ 已完成') && mdHtml.includes('<blockquote>引用</blockquote>'))
})

await test('桌面端 Quick Look 权限配置、CSP 全格式放行与多窗口同步契约', () => {
  // 1) Tauri v2 capabilities 必须使用 quick-look* 放行全部多开预览窗，并开放无边框控制与置顶权限
  const capabilities = JSON.parse(
    fs.readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8')
  )
  assert.ok(
    Array.isArray(capabilities.windows) && capabilities.windows.includes('quick-look*'),
    'capabilities 必须包含 quick-look* 通配符放行全部多开预览窗'
  )
  for (const perm of [
    'core:default',
    'core:window:allow-start-dragging',
    'core:window:allow-minimize',
    'core:window:allow-toggle-maximize',
    'core:window:allow-is-maximized',
    'core:window:allow-close',
    'core:window:allow-destroy',
    'core:window:allow-set-always-on-top',
    'core:window:allow-is-always-on-top',
    'core:event:allow-listen',
    'core:event:allow-unlisten'
  ]) {
    assert.ok(capabilities.permissions.includes(perm), `capabilities 缺少必要权限 ${perm}`)
  }

  // 2) Tauri CSP 必须放行 PDF (frame-src/object-src/child-src) 与音视频 (media-src) 及图片的 blob:/data:
  const tauriConf = JSON.parse(
    fs.readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')
  )
  const csp = String(tauriConf?.app?.security?.csp ?? '')
  for (const clause of [
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "frame-src 'self' blob: data:",
    "object-src 'self' blob: data:",
    "child-src 'self' blob: data:"
  ]) {
    assert.ok(csp.includes(clause), `tauri.conf.json CSP 缺少放行策略：${clause}`)
  }

  // 3) QuickLookWindow 源码契约：无边框自定义主题顶栏、唯一关闭按钮、置顶、多格分屏、多窗口与独立内容深浅色
  const qlWindowSource = fs.readFileSync(new URL('../src/windows/QuickLookWindow.vue', import.meta.url), 'utf8')
  assert.ok(qlWindowSource.includes('quick_look_get_initial'), 'QuickLookWindow 应调用 quick_look_get_initial 原子拉取目标与列表')
  assert.ok(qlWindowSource.includes("listenHost<string>('quick-look-select'"), 'QuickLookWindow 应监听 quick-look-select 实时切换')
  assert.ok(qlWindowSource.includes("listenHost('file-shelf-changed'"), 'QuickLookWindow 应监听 file-shelf-changed 同步中转列表')
  assert.ok(qlWindowSource.includes('onUiState(syncTheme)'), 'QuickLookWindow 应订阅 ui-state 实时同步主题')
  assert.ok(qlWindowSource.includes('<HubMotionConfig>'), 'QuickLookWindow 应包裹 HubMotionConfig')
  assert.ok(qlWindowSource.includes('v-if="initializing"'), 'QuickLookWindow 冷启动期间不应闪现空状态')
  assert.ok(qlWindowSource.includes('data-tauri-drag-region'), 'QuickLookWindow 无边框顶栏必须带 data-tauri-drag-region')
  assert.ok(qlWindowSource.includes(':show-close-button="false"'), 'QuickLookWindow 内嵌视图不得渲染重复关闭按钮')
  assert.ok(qlWindowSource.includes('setAlwaysOnTop'), 'QuickLookWindow 应支持置顶钉屏切换')
  assert.ok(qlWindowSource.includes('newWindow: true'), 'QuickLookWindow 应支持拆出独立新窗口')

  // 4) main.ts 窗口路由与 Rust 无边框构建契约
  const mainTsSource = fs.readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  const qlRustSource = fs.readFileSync(new URL('../src-tauri/src/quick_look.rs', import.meta.url), 'utf8')
  assert.ok(mainTsSource.includes("windowLabel.startsWith('quick-look-')"), 'main.ts 路由必须匹配所有 quick-look-* 多开窗口')
  assert.ok(qlRustSource.includes('.decorations(false)'), 'quick_look.rs 应以无边框模式构建预览窗')

  // 5) resolveQuickLookTarget 目标解析与缺失回退纯函数单测
  const shelfTs = fs.readFileSync(new URL('../src/features/files/shelf.ts', import.meta.url), 'utf8')
  const shelfApi = subject(['resolveQuickLookTarget'], {}, '', shelfTs)
  const sampleEntries = [
    { id: 'id-1', path: 'C:\\测试\\elder-ui_暂存区更改清单_2026-11-15.md', name: 'elder-ui_暂存区更改清单_2026-11-15.md', isDir: false, available: true },
    { id: 'id-2', path: 'C:\\测试\\说明 文档 #1.pdf', name: '说明 文档 #1.pdf', isDir: false, available: true }
  ]
  assert.equal(shelfApi.resolveQuickLookTarget(sampleEntries, 'id-2')?.id, 'id-2')
  assert.equal(shelfApi.resolveQuickLookTarget(sampleEntries, '  id-1  ')?.id, 'id-1')
  assert.equal(shelfApi.resolveQuickLookTarget(sampleEntries, 'missing-id')?.id, 'id-1')
  assert.equal(shelfApi.resolveQuickLookTarget(sampleEntries, null)?.id, 'id-1')
  assert.equal(shelfApi.resolveQuickLookTarget([], 'id-1'), null)

  // 6) 中文/空格/特殊字符与点配置文件识别、可编辑判定、CSV 序列化与分屏格子分配单测
  const fmtSource = fs.readFileSync(new URL('../src/features/files/filePreviewFormat.ts', import.meta.url), 'utf8')
  const fmtMod = ts.transpileModule(fmtSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const fmtCtx = { exports: {}, atob: (s) => Buffer.from(s, 'base64').toString('binary') }
  vm.runInNewContext(fmtMod, fmtCtx)
  const fmtApi = fmtCtx.exports
  assert.equal(fmtApi.detectPreviewCategory('elder-ui_暂存区更改清单_2026-11-15 (终版).md').kind, 'text')
  assert.equal(fmtApi.detectPreviewCategory('.editorconfig').kind, 'text')
  assert.equal(fmtApi.detectPreviewCategory('财务 报表 #2026.xlsx').kind, 'spreadsheet')
  assert.equal(fmtApi.detectPreviewCategory('规格 说明书 (v2).docx').kind, 'docx')
  assert.equal(fmtApi.detectPreviewCategory('合同 扫描件 #1.pdf').kind, 'pdf')
  assert.equal(fmtApi.isTextEditableFile('.editorconfig'), true)
  assert.equal(fmtApi.isTextEditableFile('notes.md'), true)
  assert.equal(fmtApi.isTextEditableFile('metrics.csv'), true)
  assert.equal(fmtApi.isTextEditableFile('report.xlsx'), false)
  assert.equal(fmtApi.isTextEditableFile('spec.docx'), false)
  assert.equal(fmtApi.isComplexReadonlyFormat('report.xlsx'), true)
  assert.equal(fmtApi.isComplexReadonlyFormat('spec.docx'), true)
  assert.equal(fmtApi.isComplexReadonlyFormat('manual.pdf'), true)
  assert.equal(fmtApi.isComplexReadonlyFormat('metrics.csv'), false)

  const serializedCsv = fmtApi.serializeCsvRows([['名称', '说明'], ['A,1', '含"引号"']])
  assert.equal(serializedCsv, '名称,说明\n"A,1","含""引号"""')

  assert.equal(fmtApi.getLayoutPaneCount('single'), 1)
  assert.equal(fmtApi.getLayoutPaneCount('split-v'), 2)
  assert.equal(fmtApi.getLayoutPaneCount('split-h'), 2)
  assert.equal(fmtApi.getLayoutPaneCount('grid-4'), 4)
  assert.deepEqual([...fmtApi.buildLayoutPaneIds(['a', 'b', 'c', 'd'], 'b', 'grid-4')], ['b', 'a', 'c', 'd'])
  assert.deepEqual([...fmtApi.buildLayoutPaneIds(['a', 'b'], 'a', 'split-v')], ['a', 'b'])

  const decoded = new Uint8Array(fmtApi.base64DataUriToArrayBuffer('data:application/pdf;base64,JVBERi0xLjQ='))
  assert.equal(Buffer.from(decoded).toString('utf8'), '%PDF-1.4')
})

await test('任务一：文件中转站整行卡片悬停/选中/焦点环与全 8 套主题契约', () => {
  const shelfVue = fs.readFileSync(new URL('../src/features/files/FileShelf.vue', import.meta.url), 'utf8')
  assert.equal(/\nbutton:hover\s*\{/.test(shelfVue), false, 'FileShelf 不得再使用宽泛 button:hover 造成内部直角灰块')
  assert.ok(shelfVue.includes('.shelf-list li.is-selected'), 'FileShelf 应将选中态统一做到整行卡片容器上')
  assert.ok(shelfVue.includes('.shelf-list li:has(.file-main:focus-visible)'), 'FileShelf 键盘焦点环应贴合整行卡片')
  assert.ok(shelfVue.includes("preview(item, true)"), 'FileShelf 应支持直接从列表新窗口打开预览')

  const midnightCss = fs.readFileSync(new URL('../src/styles/midnight.css', import.meta.url), 'utf8')
  const structuralCss = fs.readFileSync(new URL('../src/styles/structural-themes.css', import.meta.url), 'utf8')
  const boldCss = fs.readFileSync(new URL('../src/styles/bold-themes.css', import.meta.url), 'utf8')
  assert.ok(midnightCss.includes(".file-shelf .shelf-list li.is-selected"), '星舰主题应覆盖文件中转选中卡片态')
  assert.ok(structuralCss.includes("[data-theme='mecha'] .file-shelf .shelf-list li.is-selected"), '琥珀重工主题应覆盖文件中转选中卡片态')
  assert.ok(structuralCss.includes("[data-theme='pixel'] .file-shelf .shelf-list li.is-selected"), '像素掌机主题应覆盖文件中转选中卡片态')
  assert.ok(boldCss.includes("[data-theme='blueprint'] .file-shelf .shelf-list li.is-selected"), '蓝晒图纸主题应覆盖文件中转选中卡片态')
  assert.ok(boldCss.includes("[data-theme='neon'] .file-shelf .shelf-list li.is-selected"), '霓虹夜行主题应覆盖文件中转选中卡片态')
})

await test('任务四：多语言自动识别（外→中 / 中→英）与「翻译 ⇄ 通用 AI 快问」双模式分流', async () => {
  // 1) 纯函数语言自动识别单测
  const langSource = fs.readFileSync(new URL('../src/features/translation/languageDetect.ts', import.meta.url), 'utf8')
  const langMod = ts.transpileModule(langSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const langCtx = { exports: {} }
  vm.runInNewContext(langMod, langCtx)
  const langApi = langCtx.exports

  assert.equal(langApi.detectAutoTranslateTarget('Hello world'), 'zh')
  assert.equal(langApi.detectAutoTranslateTarget('今日は東京電力の発表です'), 'zh')
  assert.equal(langApi.detectAutoTranslateTarget('日本語翻訳テスト'), 'zh')
  assert.equal(langApi.detectAutoTranslateTarget('안녕하세요'), 'zh')
  assert.equal(langApi.detectAutoTranslateTarget('Bonjour tout le monde'), 'zh')
  assert.equal(langApi.detectAutoTranslateTarget('Guten Morgen'), 'zh')
  assert.equal(langApi.detectAutoTranslateTarget('Привет мир'), 'zh')
  assert.equal(langApi.detectAutoTranslateTarget('今天天气很好，准备发版'), 'en')
  assert.equal(langApi.detectAutoTranslateTarget('请帮我排查 React 渲染卡顿问题'), 'en')
  assert.equal(langApi.resolveTranslateTarget('en-zh', '你好'), 'zh')
  assert.equal(langApi.resolveTranslateTarget('zh-en', 'Hello'), 'en')

  // 2) store 翻译与快问双模式调用契约
  const calls = []
  const state = {
    translation: {
      mode: 'translate',
      source: 'Bonjour',
      direction: 'auto',
      status: 'idle',
      result: null,
      error: '',
      requestSeq: 0,
      filledFromClip: false,
      askInput: '什么是 Rust 所有权？',
      askStatus: 'idle',
      askError: '',
      askHistory: []
    }
  }
  const api = subject(
    ['setTranslationMode', 'submitTranslation', 'submitQuickAsk', 'clearAskConversation'],
    {
      state,
      cancelTranslation() {},
      invokeHost: async (cmd, args) => {
        calls.push([cmd, args])
        return {
          text: args.mode === 'ask' ? '每个值有唯一所有者。' : '你好',
          provider: 'deepseek',
          model: 'deepseek-chat',
          direction: args.mode === 'ask' ? 'auto' : 'en-zh',
          mode: args.mode,
          elapsedMs: 120
        }
      }
    }
  )
  await api.submitTranslation()
  assert.equal(calls[0][0], 'translate_text')
  assert.equal(calls[0][1].mode, 'translate')
  assert.equal(calls[0][1].direction, 'auto')
  assert.equal(state.translation.result?.text, '你好')

  api.setTranslationMode('ask')
  assert.equal(state.translation.mode, 'ask')
  await api.submitQuickAsk()
  assert.equal(calls[1][1].mode, 'ask')
  assert.equal(state.translation.askHistory.length, 1)
  assert.equal(state.translation.askInput, '')

  // 连续追问应携带历史对话轮次
  state.translation.askInput = '能举个例子吗？'
  await api.submitQuickAsk()
  assert.equal(calls[2][1].mode, 'ask')
  assert.equal(calls[2][1].history.length, 2)
  assert.equal(state.translation.askHistory.length, 2)

  api.clearAskConversation()
  assert.equal(state.translation.askHistory.length, 0)
  assert.equal(state.translation.askStatus, 'idle')

  // 3) UI 源码契约：一键切换翻译/快问、保留自动默认与 Markdown 渲染
  const panelVue = fs.readFileSync(new URL('../src/features/translation/TranslationPanel.vue', import.meta.url), 'utf8')
  assert.ok(panelVue.includes("setTranslationMode('translate')") && panelVue.includes("setTranslationMode('ask')"), 'TranslationPanel 应提供翻译/快问一键切换')
  assert.ok(panelVue.includes('renderSimpleMarkdownHtml'), '快问回答应支持 Markdown 排版渲染')
})

await test('任务五：方案 A 灵动胶囊全套应用图标、多分辨率 ICO 与顶栏 Logo 契约', () => {
  const iconSvg = fs.readFileSync(new URL('../src-tauri/icons/icon.svg', import.meta.url), 'utf8')
  const faviconSvg = fs.readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8')
  assert.ok(iconSvg.includes('#38bdf8') && iconSvg.includes('#3b82f6'), 'icon.svg 必须使用方案 A 灵动胶囊矢量底稿')
  assert.equal(faviconSvg.trim(), iconSvg.trim(), 'public/favicon.svg 应与 icon.svg 保持一致')

  const indexHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  assert.ok(indexHtml.includes('favicon.svg'), 'index.html 必须引用新应用 favicon.svg')

  // 校验 icon.ico 头部的多分辨率帧列表（至少包含 16/24/32/48/64/128/256）
  const icoBuf = fs.readFileSync(new URL('../src-tauri/icons/icon.ico', import.meta.url))
  const frameCount = icoBuf.readUInt16LE(4)
  const sizes = new Set()
  for (let i = 0; i < frameCount; i += 1) {
    const base = 6 + i * 16
    const w = icoBuf.readUInt8(base) || 256
    const h = icoBuf.readUInt8(base + 1) || 256
    sizes.add(`${w}x${h}`)
  }
  for (const required of ['16x16', '24x24', '32x32', '48x48', '64x64', '128x128', '256x256']) {
    assert.ok(sizes.has(required), `icon.ico 缺少 ${required} 清晰位图帧`)
  }

  const qlWin = fs.readFileSync(new URL('../src/windows/QuickLookWindow.vue', import.meta.url), 'utf8')
  const settingsWin = fs.readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  assert.ok(qlWin.includes('<AppLogo'), 'QuickLookWindow 无边框顶栏应展示方案 A 新应用 Logo')
  assert.ok(settingsWin.includes('<AppLogo'), 'SettingsWindow 顶栏应展示方案 A 新应用 Logo')
})

await test('阶段二：截屏/剪贴板一键贴图浮窗缩放、透明度与入口契约', () => {
  const zoomSrc = fs.readFileSync(new URL('../src/windows/pinImageZoom.ts', import.meta.url), 'utf8')
  const zoomMod = ts.transpileModule(zoomSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const zoomCtx = { exports: {} }
  vm.runInNewContext(zoomMod, zoomCtx)
  const z = zoomCtx.exports

  assert.equal(z.clampPinZoom(10), 25)
  assert.equal(z.clampPinZoom(999), 400)
  assert.equal(z.nextPinZoom(100, -100), 110)
  assert.equal(z.nextPinZoom(100, 100), 90)
  assert.equal(z.cyclePinOpacity(100), 85)
  assert.equal(z.cyclePinOpacity(85), 65)
  assert.equal(z.cyclePinOpacity(65), 45)
  assert.equal(z.cyclePinOpacity(45), 100)

  const sz = z.computePinWindowSize(400, 200, 150)
  assert.equal(sz.width, 616)
  assert.equal(sz.height, 316)

  const pos = z.computeCenteredZoomPosition(100, 100, 400, 300, 500, 400)
  assert.deepEqual({ ...pos }, { x: 50, y: 50 })

  const capsuleVue = fs.readFileSync(new URL('../src/features/island/components/IslandCapsuleBar.vue', import.meta.url), 'utf8')
  assert.ok(capsuleVue.includes('triggerQuickImagePin') && capsuleVue.includes('贴图'), '灵动岛瞬态胶囊应提供「贴图」快捷按钮')

  const clipVue = fs.readFileSync(new URL('../src/features/clipboard/ClipboardPopover.vue', import.meta.url), 'utf8')
  assert.ok(clipVue.includes("invokeHost('open_pin_image'") && clipVue.includes('pinImage('), '剪贴板图片条目应提供一键贴图入口')

  const pinVue = fs.readFileSync(new URL('../src/windows/PinImageWindow.vue', import.meta.url), 'utf8')
  assert.ok(pinVue.includes('useWindowCapturePrivacy') && pinVue.includes('eye-off'), '贴图浮窗应接入单窗级会议/录屏隐身按钮')
  assert.ok(pinVue.includes('copy_pin_image') && pinVue.includes('resetToOneToOne'), '贴图浮窗应支持复制图片与 1:1 还原')
})

await test('阶段三：控制台内嵌本地端口哨兵筛选、地址构建与 UI 契约', () => {
  const logicSrc = fs.readFileSync(new URL('../src/features/pack/portSentinelLogic.ts', import.meta.url), 'utf8')
  const logicMod = ts.transpileModule(logicSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const logicCtx = { exports: {} }
  vm.runInNewContext(logicMod, logicCtx)
  const p = logicCtx.exports

  assert.equal(p.buildLocalPortUrl(5173), 'http://127.0.0.1:5173')
  assert.equal(p.formatMemoryMb(128.4), '128 MB')
  assert.equal(p.formatMemoryMb(1536), '1.5 GB')

  const devOnlyList = p.filterListeningPorts(p.MOCK_LISTENING_PORTS, true, '')
  assert.equal(devOnlyList.length, 2, '仅开发服务模式应过滤系统进程')
  const allList = p.filterListeningPorts(p.MOCK_LISTENING_PORTS, false, '')
  assert.equal(allList.length, 3, '全部端口模式应返回所有监听项')
  const byPort = p.filterListeningPorts(p.MOCK_LISTENING_PORTS, false, '4317')
  assert.equal(byPort.length, 1)
  assert.equal(byPort[0].port, 4317)

  const packVue = fs.readFileSync(new URL('../src/features/pack/PackConsole.vue', import.meta.url), 'utf8')
  assert.ok(packVue.includes('脚本任务') && packVue.includes('端口哨兵'), 'PackConsole 顶部应包含「脚本任务 | 端口哨兵」二级分段切换')
  const sentinelVue = fs.readFileSync(new URL('../src/features/pack/PortSentinel.vue', import.meta.url), 'utf8')
  assert.ok(sentinelVue.includes('list_listening_ports') && sentinelVue.includes('kill_port_process'), 'PortSentinel 应接入扫描与安全结束命令')
  assert.ok(sentinelVue.includes('确认结束') && sentinelVue.includes('item.protected'), 'PortSentinel 应具备行内轻确认与受保护进程禁杀防护')
  assert.ok(sentinelVue.includes('requiresElevation') && sentinelVue.includes('管理员授权'), 'PortSentinel 应对需要提权的后台服务给出管理员授权提示')
  assert.ok(sentinelVue.includes('confirmKillFromSlider') && sentinelVue.includes(':on-confirm="confirmKillFromSlider"'), '流晶滑动确认应透传结束结果，失败时不误显示已结束')
  assert.ok(sentinelVue.includes("'error', 6000") && sentinelVue.includes('await refreshPorts()'), '结束失败应在原面板内保留原因并刷新列表')
  assert.ok(p.MOCK_LISTENING_PORTS.every(item => item.requiresElevation === false), '模拟数据应显式携带 requiresElevation 字段')
})

await test('阶段四：周期汇报便利贴周期计算、汇报格式化、历史筛选与独立钉屏窗契约', () => {
  const cycleSrc = fs.readFileSync(new URL('../src/features/sticky/stickyCycle.ts', import.meta.url), 'utf8')
  const cycleMod = ts.transpileModule(cycleSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const cycleCtx = { exports: {} }
  vm.runInNewContext(cycleMod, cycleCtx)
  const sc = cycleCtx.exports

  const seed = sc.createDefaultBrowserStickyStore(new Date(2026, 11, 1, 23, 0, 0).getTime()) // 2026-12-01 周二 23:00
  const cat = seed.categories[0]
  cat.periodStartedAt = new Date(2026, 11, 1, 23, 0, 0).getTime()
  assert.equal(cat.name, '会议汇报')
  assert.equal(cat.cycle.mode, 'weekly')
  assert.equal(cat.cycle.archiveWeekday, 2)
  assert.equal(cat.cycle.archiveTime, '22:00')

  // 12/06 周日检查本期（12/01 周二 23:00 开启 → 截止 12/08 周二 22:00）：未超期且下一节点为周一 20:00 小会
  const midWeek = sc.computeCycleStatus(cat, new Date(2026, 11, 6, 12, 0, 0))
  assert.equal(midWeek.isOverdue, false)
  assert.ok(midWeek.rangeLabel.includes('本周'), `周期范围应含本周：${midWeek.rangeLabel}`)
  assert.ok(midWeek.nextMilestoneLabel.includes('周一') && midWeek.nextMilestoneLabel.includes('小会'), `下一节点应指向周一小会：${midWeek.nextMilestoneLabel}`)

  // 12/08 周二 22:30 已过截止时间且有条目：应触发超期归档轻提示
  const overdue = sc.computeCycleStatus(cat, new Date(2026, 11, 8, 22, 30, 0))
  assert.equal(overdue.isOverdue, true, '超过周二 22:00 且有记录时应提示一键归档')

  // 1. 2. 3. 汇报文本格式化
  const report = sc.formatStickyReportText([
    { id: '1', text: '完成功能 A', done: true, note: '', createdAt: 1, updatedAt: 1 },
    { id: '2', text: '   ', done: false, note: '', createdAt: 1, updatedAt: 1 },
    { id: '3', text: '联调功能 B', done: false, note: '周二演示', createdAt: 1, updatedAt: 1 }
  ])
  assert.equal(report, '1. 完成功能 A\n2. 联调功能 B\n   备注：周二演示')

  // 历史归档关键词过滤
  const filtered = sc.filterStickyArchives(
    [
      { id: 'a1', title: '第48周汇报', rangeLabel: '11/24–12/01', archivedAt: 100, items: [{ id: 'i1', text: '优化端口哨兵', done: true, note: '', createdAt: 1, updatedAt: 1 }] },
      { id: 'a2', title: '第47周汇报', rangeLabel: '11/17–11/24', archivedAt: 50, items: [{ id: 'i2', text: '重构翻译页', done: true, note: '', createdAt: 1, updatedAt: 1 }] }
    ],
    '端口哨兵'
  )
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].id, 'a1')

  // 独立钉屏便利贴窗与灵动岛入口契约
  const winVue = fs.readFileSync(new URL('../src/windows/StickyNoteWindow.vue', import.meta.url), 'utf8')
  assert.ok(winVue.includes('useWindowCapturePrivacy') && winVue.includes('eye-off'), '独立便利贴窗应接入单窗级会议/录屏隐身按钮')
  assert.ok(winVue.includes('setAlwaysOnTop') && winVue.includes('<AppLogo'), '独立便利贴窗应支持置顶与方案 A 顶栏 Logo')
  const stickyVue = fs.readFileSync(new URL('../src/features/sticky/StickyNotesView.vue', import.meta.url), 'utf8')
  assert.ok(stickyVue.includes('class="sticky-header"') && stickyVue.includes('class="head-meta"'), '便利贴头部应精简为两行低噪结构')
  assert.ok(!stickyVue.includes('Shift+Enter 换行'), '便利贴输入占位文案不应包含长篇快捷键科普句')
  assert.ok(stickyVue.includes('outline: none') && stickyVue.includes('box-shadow: none'), '便利贴行内输入框应彻底移除内层焦点框')
  const toolbarVue = fs.readFileSync(new URL('../src/features/island/components/IslandToolbar.vue', import.meta.url), 'utf8')
  const layoutTs = fs.readFileSync(new URL('../src/features/island/composables/useIslandLayout.ts', import.meta.url), 'utf8')
  const translationVue = fs.readFileSync(new URL('../src/features/translation/TranslationPanel.vue', import.meta.url), 'utf8')
  assert.ok(layoutTs.includes("{ value: 'sticky', label: '便签', shortLabel: '便签', icon: 'sticky-note' }"), '便签应并入主导航第 7 项')
  assert.ok(!toolbarVue.includes('openSeparateTranslation'), '全局顶栏不应再保留独立翻译窗口按钮')
  assert.ok(translationVue.includes('open_translation_window'), '独立翻译窗口入口应迁回翻译页内部头部')
})

const navLayoutModSource = fs.readFileSync(new URL('../src/lib/islandNavLayouts.ts', import.meta.url), 'utf8')
const navLayoutMod = ts.transpileModule(navLayoutModSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const navLayoutCtx = { exports: {} }
vm.runInNewContext(navLayoutMod, navLayoutCtx)
const navLayoutApi = navLayoutCtx.exports
await test('灵动岛导航形态 islandNavLayout 默认值、持久化乐观更新、失败回滚与 sticky 页面兼容', async () => {
  assert.equal(navLayoutApi.normalizeIslandNavLayout(undefined), 'dock')
  assert.equal(navLayoutApi.normalizeIslandNavLayout('legacy-layout'), 'dock')
  assert.equal(navLayoutApi.normalizeIslandNavLayout('dual'), 'dual')
  assert.equal(navLayoutApi.normalizeIslandNavLayout('rail'), 'rail')
  assert.equal(navLayoutApi.normalizeIslandNavLayout('segment'), 'segment')

  const state = { ui: { islandNavLayout: 'dock', islandPage: 'applications' }, settings: {} }
  const calls = []
  let failNext = false
  const api = subject(
    ['applyUiState', 'setIslandNavLayout'],
    {
      state,
      normalizeIslandNavLayout: navLayoutApi.normalizeIslandNavLayout,
      requestIslandNavLayout: async (layout) => {
        calls.push(layout)
        if (failNext) throw new Error('synthetic-nav-layout-save-error')
      }
    },
    'let pendingNavLayoutOps = 0; let latestNavLayoutReq = 0;'
  )
  // 旧配置缺少 islandNavLayout 字段时回退为 dock；sticky 为有效主页面
  api.applyUiState({ islandPage: 'sticky', panel: 'sticky' })
  assert.equal(state.ui.islandNavLayout, 'dock')
  assert.equal(state.ui.islandPage, 'sticky')
  assert.equal(state.ui.panel, 'sticky')

  api.applyUiState({ islandNavLayout: 'dual', islandPage: 'applications' })
  assert.equal(state.ui.islandNavLayout, 'dual')
  api.applyUiState({ islandNavLayout: 'rail', islandPage: 'applications' })
  assert.equal(state.ui.islandNavLayout, 'rail')
  api.applyUiState({ islandNavLayout: 'segment', islandPage: 'applications' })
  assert.equal(state.ui.islandNavLayout, 'segment')
  api.applyUiState({ islandNavLayout: 'unknown', islandPage: 'applications' })
  assert.equal(state.ui.islandNavLayout, 'dock')

  // 切换持久化成功
  api.setIslandNavLayout('dual')
  assert.equal(state.ui.islandNavLayout, 'dual')
  await Promise.resolve()
  api.setIslandNavLayout('segment')
  assert.equal(state.ui.islandNavLayout, 'segment')
  await Promise.resolve()
  assert.deepEqual(calls, ['dual', 'segment'])

  // 持久化失败时自动回滚
  failNext = true
  api.setIslandNavLayout('rail')
  assert.equal(state.ui.islandNavLayout, 'rail')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(state.ui.islandNavLayout, 'segment')

  // 导航按钮彻底移除自绘浮层气泡与重复 :title，改由原位既有标题槽轻预览
  const toolbarVue = fs.readFileSync(new URL('../src/features/island/components/IslandToolbar.vue', import.meta.url), 'utf8')
  const navRailVue = fs.readFileSync(new URL('../src/features/island/components/IslandNavRail.vue', import.meta.url), 'utf8')
  const controlsCss = fs.readFileSync(new URL('../src/features/island/styles/island-controls.css', import.meta.url), 'utf8')
  assert.ok(!toolbarVue.includes('has-nav-tip') && !toolbarVue.includes('data-tip'), 'IslandToolbar 不应保留导航自绘气泡类或 data-tip')
  assert.ok(!navRailVue.includes('has-nav-tip') && !navRailVue.includes('data-tip'), 'IslandNavRail 不应保留导航自绘气泡类或 data-tip')
  assert.ok(!controlsCss.includes('has-nav-tip') && !controlsCss.includes('attr(data-tip)'), 'island-controls.css 不应保留 .has-nav-tip 样式残留')
  assert.ok(!toolbarVue.includes(':title="`${section.label}'), 'dock/dual 主导航按钮不应保留重复原生 :title')
  assert.ok(!navRailVue.includes(':title="`${section.label}'), 'rail 主导航按钮不应保留重复原生 :title')
  assert.ok(toolbarVue.includes(':aria-label="section.label"') && navRailVue.includes(':aria-label="section.label"'), '主导航按钮应保留无障碍 aria-label')
  assert.ok(toolbarVue.includes('displayDockTitle') && toolbarVue.includes('displayViewTitle') && toolbarVue.includes('isNavHoverPreview'), 'dock 旁侧槽与 rail 顶标题应接入原位悬停轻预览')
  assert.ok(controlsCss.includes('.dock-current-pill.is-preview') && controlsCss.includes('.view-title-pill.is-preview'), '原位轻预览态应具备轻微柔化色样式')
})

await test('P1-3/P1-4/P1-10/P2-1/P2-11：长卡片可滚动、75% 缩放下限校准、切形态跳过冲突补间、pixel 竖轨 224 与 split 直角', () => {
  const geomSrc = fs.readFileSync(new URL('../src/features/island/composables/useIslandGeometry.ts', import.meta.url), 'utf8')
  const layoutSrc = fs.readFileSync(new URL('../src/features/island/composables/useIslandLayout.ts', import.meta.url), 'utf8')
  // P1-3：measureContent 不再硬封顶 478px，由 useIslandLayout 的 MAX_EXPANDED_PANEL_HEIGHT 与 needsOuterScroll 协同判定滚动
  assert.ok(!geomSrc.includes('Math.min(478, height)'), 'measureContent 不应硬封顶 478px 阻断 needsOuterScroll')
  assert.ok(geomSrc.includes('if (height) contentHeight.value = height'), 'measureContent 应保留真实内容高度')
  assert.ok(layoutSrc.includes('MAX_EXPANDED_PANEL_HEIGHT') && layoutSrc.includes('Math.min(MAX_EXPANDED_PANEL_HEIGHT, window.screen.availHeight - 60)'))
  // P1-4：75% 缩放下 PackStrip 高度下限 >= 32px，收起态紧凑右键菜单宽高下限 >= 264x40px（防半圆角裁角与上下裁边）
  assert.ok(layoutSrc.includes('PACK_STRIP_MIN_HEIGHT = 32'))
  const minWMatch = layoutSrc.match(/COMPACT_CONTEXT_MENU_MIN_WIDTH\s*=\s*(\d+)/)
  const minHMatch = layoutSrc.match(/COMPACT_CONTEXT_MENU_MIN_HEIGHT\s*=\s*(\d+)/)
  assert.ok(minWMatch && Number(minWMatch[1]) >= 264, 'COMPACT_CONTEXT_MENU_MIN_WIDTH 应 >= 264')
  assert.ok(minHMatch && Number(minHMatch[1]) >= 40, 'COMPACT_CONTEXT_MENU_MIN_HEIGHT 应 >= 40')
  assert.ok(layoutSrc.includes('Math.max(PACK_STRIP_MIN_HEIGHT, Math.round(PACK_STRIP_MIN_HEIGHT * scale.value))'))
  // P1-10：watch(islandShape) 与 runShellResize 通过 skipNextShellTween 协同避免同轮冲突补间误采 HRGN
  assert.ok(geomSrc.includes('let skipNextShellTween = false'))
  assert.ok(/if\s*\(skipNextShellTween\)\s*\{\s*skipNextShellTween\s*=\s*false[\s\S]*?applyShellImmediate\(\)/.test(geomSrc))
  // P2-1：pixel 主题左侧竖轨最小高度 224px
  assert.ok(layoutSrc.includes("variant.value === 'pixel' ? 224 : 218"))
  // P2-11：pixel 主题 split 悬浮卡片 HRGN cardRadius 为 0
  assert.ok(/const cardRadius = variant\.value === 'pixel'\s*\?\s*0/.test(geomSrc))
})

await test('P1-1/P1-2/P1-7：设置恢复默认保留 keepCapsuleVisible、跨窗同步 shortcuts-changed 与剪贴板 OCR 请求序号防倒灌', async () => {
  // P1-1：DesktopFeatures restore() 兜底分支保留 keepCapsuleVisible
  const desktopFeaturesSrc = fs.readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  assert.ok(desktopFeaturesSrc.includes('keepCapsuleVisible: appearance.value.keepCapsuleVisible ?? defaults.keepCapsuleVisible'))

  // P1-2：ShortcutSettings 包含 ocr 且 store 订阅 shortcuts-changed 同步 clipboardHotkey
  const typesSrc = fs.readFileSync(new URL('../src/lib/desktop/types.ts', import.meta.url), 'utf8')
  assert.match(typesSrc, /export interface ShortcutSettings\s*\{[\s\S]*?\bocr:\s*string/)
  assert.ok(source.includes("listenHost<typeof state.shortcuts>('shortcuts-changed'"))
  const scState = { shortcuts: { bar: '', clipboard: '', translation: '', ocr: '', errors: [] }, settings: { clipboardHotkey: '' } }
  const scApi = subject(['applyShortcuts'], { state: scState })
  scApi.applyShortcuts({ bar: 'Ctrl+Alt+B', clipboard: 'Ctrl+Shift+C', translation: 'Ctrl+Shift+T', ocr: 'Ctrl+Shift+X', errors: [] })
  assert.equal(scState.shortcuts.ocr, 'Ctrl+Shift+X')
  assert.equal(scState.settings.clipboardHotkey, 'Ctrl+Shift+C')

  // P1-7：runClipboardOcr 并发与清空后迟到响应不得覆写新结果或已清空状态
  const jobs = [deferred(), deferred()]
  let callIdx = 0
  const ocrState = {
    ocr: { open: false, status: 'idle', text: '', lineCount: 0, charCount: 0, language: '', elapsedMs: 0, source: 'screen', error: '' },
    ui: { islandExpanded: false }
  }
  const ocrApi = subject(
    ['applyOcrResult', 'applyOcrError', 'runClipboardOcr', 'closeOcrPanel', 'clearOcrResult'],
    {
      state: ocrState,
      invokeHost: () => jobs[callIdx++].promise
    },
    'let ocrRequestSeq = 0;'
  )
  const req1 = ocrApi.runClipboardOcr('img-1')
  const req2 = ocrApi.runClipboardOcr('img-2')
  jobs[1].resolve({ text: '新图结果', lineCount: 1, charCount: 4, language: 'zh', elapsedMs: 20, source: 'clipboard' })
  await req2
  assert.equal(ocrState.ocr.text, '新图结果')
  // 旧请求迟到返回，严禁覆写新结果
  jobs[0].resolve({ text: '旧图结果', lineCount: 1, charCount: 4, language: 'zh', elapsedMs: 50, source: 'clipboard' })
  await req1
  assert.equal(ocrState.ocr.text, '新图结果')

  // 清空结果后，在途请求迟到报错/返回均不得重新打开或污染已清空态
  const lateJob = deferred()
  const ocrApi2 = subject(
    ['applyOcrResult', 'applyOcrError', 'runClipboardOcr', 'closeOcrPanel', 'clearOcrResult'],
    {
      state: ocrState,
      invokeHost: () => lateJob.promise
    },
    'let ocrRequestSeq = 0;'
  )
  const req3 = ocrApi2.runClipboardOcr('img-3')
  ocrApi2.clearOcrResult()
  assert.equal(ocrState.ocr.open, false)
  assert.equal(ocrState.ocr.status, 'idle')
  lateJob.reject(new Error('late-error'))
  await req3
  assert.equal(ocrState.ocr.open, false)
  assert.equal(ocrState.ocr.status, 'idle')
  assert.equal(ocrState.ocr.error, '')
})

await test('P2-10/P2-11：Orca 首次空列表刷新失败仍反馈错误，且清理无用 MixerSettings 与 HubSettings.launchAtLogin', () => {
  const orcaComposableSrc = fs.readFileSync(new URL('../src/features/island/composables/useOrcaAccounts.ts', import.meta.url), 'utf8')
  const refreshFn = orcaComposableSrc.match(/async function handleRefreshOrcaAccounts\(\): Promise<void> \{[\s\S]*?\n  \}/)
  assert.ok(refreshFn, '缺少 handleRefreshOrcaAccounts')
  // snap.error 反馈不得藏在 else if 分支内，否则首次空列表刷新失败无提示
  assert.ok(!refreshFn[0].includes('else if (snap.error)'), 'if (snap.error) 必须抽离到空列表分支之外')
  assert.ok(refreshFn[0].includes('if (snap.error) {') && refreshFn[0].includes("showFeedback('app-error', '刷新 Orca 账号失败', snap.error)"))
  // 无用 MixerSettings.vue 已删除，HubSettings 与 store.state.settings 已清理 launchAtLogin 死字段
  assert.equal(fs.existsSync(new URL('../src/features/settings/MixerSettings.vue', import.meta.url)), false)
  const typesSrc = fs.readFileSync(new URL('../src/lib/desktop/types.ts', import.meta.url), 'utf8')
  assert.equal(typesSrc.includes('launchAtLogin'), false)
  assert.equal(source.includes('launchAtLogin'), false)
})
await test('图标坞导航下顶部不显示实时状态：dock 显示分类名且无状态点，dual 显示完整状态', () => {
  const vue = fs.readFileSync(new URL('../src/features/island/components/IslandToolbar.vue', import.meta.url), 'utf8')
  const open = '<script setup lang="ts">'
  const script = vue.slice(vue.indexOf(open) + open.length, vue.indexOf('</script>'))
  const names = ['auxiliaryActive', 'liveStatusFull', 'currentViewTitle', 'currentViewShortTitle', 'hoveredSectionItem', 'displayViewTitle', 'displayDockTitle', 'dockShowsStatusDot', 'dockPillTooltip', 'statusTooltip']
  const file = ts.createSourceFile('toolbar.ts', script, ts.ScriptTarget.Latest, true)
  const decls = new Map()
  for (const stmt of file.statements) {
    if (!ts.isVariableStatement(stmt)) continue
    for (const d of stmt.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && names.includes(d.name.text)) decls.set(d.name.text, stmt.getText(file))
    }
  }
  assert.equal(names.filter(n => !decls.has(n)).join(','), '')
  const out = ts.transpileModule(names.map(n => decls.get(n)).join('\n') + '\nexports.t = { ' + names.join(',') + ' }', { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const props = { navLayout: 'dock', page: 'clipboard', hoveredSection: null, viewingMail: false, viewingOrcaActivity: false, ocrPanelOpen: false, sections: [{ value: 'clipboard', label: '剪贴板', shortLabel: '剪贴' }, { value: 'audio', label: '音频', shortLabel: '音频' }] }
  const status = '正在记录 · 共 12 条'
  const ctx = { exports: {}, props, computed: fn => ({ get value() { return fn() } }), islandPageStatus: { clipboard: status } }
  vm.runInNewContext(out, ctx)
  const t = ctx.exports.t
  // dock：定宽槽显示分类名、无状态点、悬停提示为分类名
  assert.equal(t.displayDockTitle.value, '剪贴板')
  assert.equal(t.dockShowsStatusDot.value, false)
  assert.equal(t.dockPillTooltip.value, '剪贴板')
  // dock：辅助面板打开时仍显示 识字 / 动态 / 邮件
  props.ocrPanelOpen = true
  assert.equal(t.displayDockTitle.value, '识字')
  props.ocrPanelOpen = false
  props.viewingOrcaActivity = true
  assert.equal(t.displayDockTitle.value, '动态')
  props.viewingOrcaActivity = false
  props.viewingMail = true
  assert.equal(t.displayDockTitle.value, '邮件')
  props.viewingMail = false
  // dual：继续显示完整状态句子与悬停提示
  props.navLayout = 'dual'
  assert.equal(t.displayViewTitle.value, status)
  assert.equal(t.statusTooltip.value, status)
  // 模板：新版统一顶栏不再使用旧定宽标题槽，也不在展开态回灌状态句子
  assert.ok(vue.includes('class="drow"') && vue.includes('class="more-menu"'), 'dock 顶栏应为 8 分类 + ⋯ 菜单的单行图标坞')
  assert.ok(!vue.includes(':title="dockPillTooltip"'), '新版 dock 顶栏不应保留旧定宽槽 title 绑定')
  assert.ok(!vue.includes('dockShowsStatusDot ? statusTooltip'), 'dock 定宽槽 title 不应再放状态句子')
})

await test('跨分类应用搜索不受当前分类限制：games 下输入 wx 必命中微信并输出 matchedCategoryId', async () => {
  const pinyinSrc = fs.readFileSync(new URL('../src/lib/pinyinMatch.ts', import.meta.url), 'utf8')
  const appSearchSrc = fs.readFileSync(new URL('../src/features/island/appSearch.ts', import.meta.url), 'utf8')
  const pinyinOut = ts.transpileModule(pinyinSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const pinyinCtx = { exports: {} }
  vm.runInNewContext(pinyinOut, pinyinCtx)
  const appSearchOut = ts.transpileModule(appSearchSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const appSearchCtx = {
    exports: {},
    require: id => {
      if (id.includes('pinyinMatch')) return pinyinCtx.exports
      throw new Error('Unexpected require: ' + id)
    }
  }
  vm.runInNewContext(appSearchOut, appSearchCtx)
  const { searchAppsAcrossCategories, resolveMatchedCategoryId } = appSearchCtx.exports

  const categories = [
    { id: 'all', name: '全部' },
    { id: 'social', name: '社交' },
    { id: 'dev', name: '开发' },
    { id: 'games', name: '游戏' }
  ]
  const apps = [
    { id: 'steam', name: 'Steam', target: 'steam.exe', categoryId: 'games', hidden: false },
    { id: 'devtools', name: '微信开发者工具', target: 'devtools.exe', categoryId: 'dev', hidden: false },
    { id: 'wechat', name: '微信', target: 'Weixin.exe', categoryId: 'social', hidden: false },
    { id: 'hidden-wx', name: '卸载微信', target: 'Uninstall.exe', categoryId: 'social', hidden: true }
  ]

  // 在游戏分类下检索 wx / w'x / ｗｘ / weixin 均必须跨分类命中微信，且不返回隐藏项
  for (const query of ['wx', "w'x", 'ｗｘ', 'weixin']) {
    const matches = searchAppsAcrossCategories(apps, query, 'games')
    const matchedCategoryId = resolveMatchedCategoryId(query, matches, categories)
    assert.ok(matches.length >= 1, `query=${query} 必须命中结果`)
    assert.equal(matches[0].app.name, '微信', `query=${query} 首项应为微信`)
    assert.equal(matchedCategoryId, 'social', `query=${query} 应输出 matchedCategoryId=social`)
    assert.equal(matches.some(item => item.app.id === 'hidden-wx'), false, '隐藏应用不得出现在跨分类搜索结果')
  }

  // IslandEntry.vue 手动切换分类芯片保护与清空恢复逻辑校验
  const entryVue = fs.readFileSync(new URL('../src/features/island/IslandEntry.vue', import.meta.url), 'utf8')
  assert.ok(entryVue.includes('manualCategoryDuringSearch'), 'IslandEntry 应记录搜索期间手动点击分类标志')
  assert.ok(entryVue.includes('preSearchCategoryId'), 'IslandEntry 应保留清空搜索后恢复原分类的逻辑')
})

await test('灵动岛收起首帧防掉高平滑对齐与 AudioMixer 滚动边缘渐隐', async () => {
  const geomSrc = fs.readFileSync(new URL('../src/features/island/composables/useIslandGeometry.ts', import.meta.url), 'utf8')
  assert.ok(geomSrc.includes('scheduleShellTweenPlay'), '收起外壳动画应对齐到下一渲染帧从 progress=0 起步')
  assert.ok(geomSrc.includes('killShellTween'), '所有中止壳补间入口必须同步清理待播放帧回调')
  assert.ok(geomSrc.includes("ease: 'power2.inOut'"), '收起动画应采用柔和缓入缓出曲线避免首帧陡降')

  const audioVue = fs.readFileSync(new URL('../src/features/audio/AudioMixer.vue', import.meta.url), 'utf8')
  assert.ok(audioVue.includes('has-scroll-top') && audioVue.includes('has-scroll-bottom'), 'AudioMixer 应按滚动位置动态开关顶/底渐隐状态类')
  assert.ok(audioVue.includes('mask-image:linear-gradient') && audioVue.includes('16px'), 'AudioMixer 滚动边缘应启用 16px 柔和 mask-image 渐隐')
  assert.ok(audioVue.includes('padding:6px 3px 6px 4px'), 'AudioMixer 列表顶部应保留 2px 安全内距')
  assert.ok(!audioVue.includes('orient="vertical"') && !audioVue.includes('writing-mode: vertical'), '音量条必须保持横向交互')
})
await test('桌面文件预览彻底复用文件中转 QuickLookViewer 与安全适配器契约', async () => {
  const shelfTs = fs.readFileSync(new URL('../src/features/files/shelf.ts', import.meta.url), 'utf8')
  const adapterApi = subject(
    ['desktopFileToShelfItem', 'desktopFilesToShelfItems'],
    {},
    '',
    shelfTs
  )
  const rawDesktopItems = [
    { name: '工作纪要.md', path: 'C:\\Users\\Demo\\Desktop\\工作纪要.md', isDir: false, size: 1200 },
    { name: '临时素材', path: 'C:\\Users\\Demo\\Desktop\\临时素材', isDir: true, size: 0 },
    { name: '报表.csv', path: 'C:\\Users\\Demo\\Desktop\\报表.csv', isDir: false, size: 800 }
  ]
  const single = adapterApi.desktopFileToShelfItem(rawDesktopItems[0])
  assert.equal(single.id, rawDesktopItems[0].path)
  assert.equal(single.path, rawDesktopItems[0].path)
  assert.equal(single.name, '工作纪要.md')
  assert.equal(single.isDir, false)
  assert.equal(single.available, true)
  assert.equal(single.source, 'desktop')

  const adaptedList = adapterApi.desktopFilesToShelfItems(rawDesktopItems)
  assert.equal(adaptedList.length, 2, '桌面文件适配 Quick Look 列表时应自动过滤文件夹')
  assert.equal(adaptedList.every(item => item.source === 'desktop' && !item.isDir), true)

  const desktopTabSrc = fs.readFileSync(new URL('../src/features/island/components/DesktopFilesTab.vue', import.meta.url), 'utf8')
  assert.ok(desktopTabSrc.includes('openDesktopQuickLook'), 'DesktopFilesTab 必须复用 openDesktopQuickLook')
  assert.equal(desktopTabSrc.includes('read_desktop_file_preview'), false, 'DesktopFilesTab 不得残留旧简陋预览接口调用')
  assert.equal(desktopTabSrc.includes('df-preview-head'), false, 'DesktopFilesTab 不得残留旧自写预览 DOM/CSS')

  const entrySrc = fs.readFileSync(new URL('../src/features/island/IslandEntry.vue', import.meta.url), 'utf8')
  assert.ok(entrySrc.includes('<QuickLookModal v-if="!isDesktop" />'), 'IslandEntry 应全局挂载 QuickLookModal 以共享给文件中转与桌面文件')

  const fileShelfSrc = fs.readFileSync(new URL('../src/features/files/FileShelf.vue', import.meta.url), 'utf8')
  assert.equal(fileShelfSrc.includes('<QuickLookModal'), false, 'FileShelf 不应重复挂载局部 QuickLookModal')

  const interactionSrc = fs.readFileSync(new URL('../src/features/island/composables/useIslandInteraction.ts', import.meta.url), 'utf8')
  assert.ok(interactionSrc.includes('if (shelf.quickLookOpen) return'), '按 Esc 关闭 QuickLookModal 时不得误收起灵动岛')

  const qlWindowSrc = fs.readFileSync(new URL('../src/windows/QuickLookWindow.vue', import.meta.url), 'utf8')
  assert.ok(qlWindowSrc.includes("windowSource.value === 'desktop'"), 'QuickLookWindow 应支持桌面文件来源')

  const rustDesktopSrc = fs.readFileSync(new URL('../src-tauri/src/desktop_files.rs', import.meta.url), 'utf8')
  assert.ok(rustDesktopSrc.includes('pub async fn preview_desktop_file'), 'desktop_files.rs 应复用 file_preview 引擎提供 preview_desktop_file')
  assert.equal(rustDesktopSrc.includes('pub fn read_desktop_file_preview'), false, 'desktop_files.rs 应清理旧的低配 read_desktop_file_preview 命令')
})
await test('系统舱抽屉打开请求同步阻断悬停、失败/吞请求/超时释放、广播到达即释放', async()=> {
  const jobs=[deferred(),deferred(),deferred(),deferred()]
  const state={ui:{panel:null}}
  const trayDrawerOpening={value:false}
  let nextId=1
  const timers=[]
  const clearTimeoutFn=id=>{const timer=timers.find(item=>item.id===id);if(timer)timer.cleared=true}
  const setTimeoutFn=(fn,ms)=>{const timer={id:nextId++,fn,ms,cleared:false};timers.push(timer);return timer.id}
  let requestIndex=0
  const api=subject(['openTrayDrawer','clearTrayDrawerOpening'],{state,trayDrawerOpening,requestPanel:()=>jobs[requestIndex++].promise,setTimeout:setTimeoutFn,clearTimeout:clearTimeoutFn},'let trayDrawerOpeningTimer;')
  const first=api.openTrayDrawer()
  assert.equal(trayDrawerOpening.value,true,'发起 IPC 前必须同步置位以取消悬停展开计时器')
  assert.equal(timers.length,1)
  assert.equal(timers[0].ms,1200)
  jobs[0].reject(new Error('boom'))
  await first
  assert.equal(trayDrawerOpening.value,false,'打开失败必须立即释放阻断')
  assert.equal(timers[0].cleared,true)
  // 后端因「紧跟在自动收起后的点击」吞掉打开请求并返回未打开快照：立即释放，不等 1200ms 兜底。
  const second=api.openTrayDrawer()
  assert.equal(trayDrawerOpening.value,true,'重复点击重新置位')
  assert.equal(trayDrawerOpening.value,true)
  jobs[1].resolve({panel:null})
  await second
  assert.equal(trayDrawerOpening.value,false,'后端返回未打开（自动收起去重）时必须立即释放阻断')
  assert.equal(timers[1].cleared,true,'吞请求分支必须清理 1200ms 兜底定时器')
  // 后端确认已打开但 ui-state 广播尚未回写 state.ui.panel：继续阻断，直到广播或兜底超时。
  const third=api.openTrayDrawer()
  assert.equal(trayDrawerOpening.value,true)
  jobs[2].resolve({panel:'tray'})
  await third
  assert.equal(trayDrawerOpening.value,true,'后端已确认 tray 但广播尚未回写时不得提前放行')
  timers.at(-1).fn()
  assert.equal(trayDrawerOpening.value,false,'兜底超时后释放')
  const fourth=api.openTrayDrawer()
  assert.equal(trayDrawerOpening.value,true)
  state.ui.panel='tray'
  jobs[3].resolve({panel:'tray'})
  await fourth
  assert.equal(trayDrawerOpening.value,false,'面板已确认为 tray 后立即释放并依赖 panel 状态继续阻断')
  assert.equal(timers.at(-1).cleared,true)
})
if(failed)process.exitCode=1
