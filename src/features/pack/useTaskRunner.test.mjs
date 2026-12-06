/**
 * useTaskRunner 单飞共享监听与卸载清理单元测试（验证 P1-6 并发双注册与瞬时卸载泄露修复）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function loadUseTaskRunnerModule() {
  const source = fs.readFileSync(new URL('./useTaskRunner.ts', import.meta.url), 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText

  const stubs = {
    vue: {
      ref: v => ({ value: v }),
      computed: fn => ({ get value() { return fn() } }),
      watch: () => {},
      onMounted: () => {},
      onBeforeUnmount: () => {}
    },
    '@tauri-apps/api/window': {
      getCurrentWindow: () => ({ label: 'bar' })
    },
    '@/lib/desktop/desktop': {
      isDesktop: false,
      invokeHost: async () => null,
      listenHost: async () => () => {}
    }
  }

  const mod = { exports: {} }
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: id => {
      if (id in stubs) return stubs[id]
      throw new Error(`未提供测试桩模块：${id}`)
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Promise,
    console
  }
  vm.runInNewContext(transpiled, sandbox)
  return mod.exports
}

test('并发挂载时 task-state 与 task-log 均单飞复用同一 Promise，不发生双注册', async () => {
  const { createSharedTaskSubscription } = loadUseTaskRunnerModule()
  const stateDeferred = createDeferred()
  const logDeferred = createDeferred()

  let stateListenCalls = 0
  let logListenCalls = 0
  let stateUnlistenCalls = 0
  let logUnlistenCalls = 0
  let stopAllCalls = 0

  const sub = createSharedTaskSubscription(
    {
      listenState: () => {
        stateListenCalls++
        return stateDeferred.promise
      },
      listenLog: () => {
        logListenCalls++
        return logDeferred.promise
      },
      onStopAll: () => {
        stopAllCalls++
      }
    },
    { onState: () => {}, onLog: () => {} }
  )

  // 模拟 IslandEntry 与两个 PackConsole 近乎同时挂载
  sub.acquire()
  sub.acquire()
  sub.acquire()
  const p1 = sub.subscribe(false, () => false)
  const p2 = sub.subscribe(true, () => false)
  const p3 = sub.subscribe(true, () => false)

  assert.equal(stateListenCalls, 1, '并发挂载只允许发起 1 次 task-state 监听注册')
  stateDeferred.resolve(() => { stateUnlistenCalls++ })
  await p1
  await Promise.resolve()
  assert.equal(logListenCalls, 1, '并发挂载只允许发起 1 次 task-log 监听注册')
  logDeferred.resolve(() => { logUnlistenCalls++ })
  await Promise.all([p2, p3])

  assert.equal(sub.getCount(), 3)
  assert.equal(sub.hasStateListener(), true)
  assert.equal(sub.hasLogListener(), true)

  // 依次卸载，直到最后一个组件卸载才解绑共享监听并执行 onStopAll
  sub.release()
  sub.release()
  assert.equal(stateUnlistenCalls, 0)
  assert.equal(logUnlistenCalls, 0)
  assert.equal(stopAllCalls, 0)

  sub.release()
  assert.equal(sub.getCount(), 0)
  assert.equal(stateUnlistenCalls, 1)
  assert.equal(logUnlistenCalls, 1)
  assert.equal(stopAllCalls, 1)
  assert.equal(sub.hasStateListener(), false)
  assert.equal(sub.hasLogListener(), false)
})

test('在 listenHost 尚未 resolve 前瞬时卸载，resolve 后立即解绑并复位引用防泄露', async () => {
  const { createSharedTaskSubscription } = loadUseTaskRunnerModule()
  const stateDeferred = createDeferred()

  let stateUnlistenCalls = 0
  let logListenCalls = 0
  let stopAllCalls = 0
  let disposed = false

  const sub = createSharedTaskSubscription(
    {
      listenState: () => stateDeferred.promise,
      listenLog: async () => {
        logListenCalls++
        return () => {}
      },
      onStopAll: () => {
        stopAllCalls++
      }
    },
    { onState: () => {}, onLog: () => {} }
  )

  sub.acquire()
  const init = sub.subscribe(true, () => disposed)

  // 尚未 resolve 前组件即卸载
  disposed = true
  sub.release()
  assert.equal(sub.getCount(), 0)
  assert.equal(stopAllCalls, 1)

  // 随后底层 listenHost 返回取消句柄，应立即解绑，且不再发起 task-log 注册
  stateDeferred.resolve(() => { stateUnlistenCalls++ })
  await init

  assert.equal(stateUnlistenCalls, 1, '瞬时卸载后返回的监听句柄必须立即解绑')
  assert.equal(logListenCalls, 0, '已卸载的订阅方不应继续注册 task-log')
  assert.equal(sub.hasStateListener(), false)
  assert.equal(sub.hasLogListener(), false)
})

test('注册失败后自动清理进行中的单飞 Promise，后续重试可正常恢复', async () => {
  const { createSharedTaskSubscription } = loadUseTaskRunnerModule()
  let attempt = 0
  let unlistenCalls = 0

  const sub = createSharedTaskSubscription(
    {
      listenState: async () => {
        attempt++
        if (attempt === 1) throw new Error('模拟监听初始化失败')
        return () => { unlistenCalls++ }
      },
      listenLog: async () => () => {}
    },
    { onState: () => {}, onLog: () => {} }
  )

  sub.acquire()
  await assert.rejects(() => sub.subscribe(false, () => false))
  assert.equal(sub.hasStateListener(), false)

  // 再次挂载重试应成功注册
  await sub.subscribe(false, () => false)
  assert.equal(attempt, 2)
  assert.equal(sub.hasStateListener(), true)

  sub.release()
  assert.equal(unlistenCalls, 1)
})
