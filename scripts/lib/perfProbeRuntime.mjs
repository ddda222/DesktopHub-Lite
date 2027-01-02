/**
 * 页面内零侵入性能探针运行时（scripts/lib/perfProbeRuntime.mjs）。
 *
 * 通过 Playwright `page.addInitScript` 或实机 WebView2 CDP `Runtime.evaluate` 幂等注入，
 * 暴露 `window.__PERF_AUDIT__`：
 * - installIpcHook()：透明统计 `window.__TAURI_INTERNALS__.invoke` 耗时与频次（不修改任何参数/返回值/异常）
 * - start(label, opts)：同步开启 rAF、LoAF、LongTask、Event Timing(INP)、CLS、MutationObserver
 * - stop()：停止采集并返回结构化统计
 */

export const PERF_PROBE_INIT_SCRIPT = `(() => {
  if (window.__PERF_AUDIT__ && window.__PERF_AUDIT__.__version === 2) {
    try { window.__PERF_AUDIT__.installIpcHook(); } catch {}
    return 'already-installed';
  }

  const round2 = (n) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
  };

  const percentile = (arr, p) => {
    if (!arr.length) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return round2(sorted[idx]);
  };

  const describeNode = (node, attrName) => {
    if (!node) return 'null';
    const tag = String(node.tagName || node.nodeName || '?').toLowerCase();
    const rawCls = typeof node.className === 'string'
      ? node.className
      : (node.className && typeof node.className.baseVal === 'string' ? node.className.baseVal : '');
    const cls = rawCls.trim().split(/\\s+/).filter(Boolean).slice(0, 3).join('.');
    const suffix = attrName ? '[' + attrName + ']' : '';
    return (cls ? tag + '.' + cls : tag) + suffix;
  };

  let active = null;
  let rafId = 0;
  let observers = [];
  let ipcHooked = false;
  let ipcHookMode = 'none';
  let activeIpcRecords = null;

  const clearObservers = () => {
    for (const obs of observers) {
      try { obs.disconnect(); } catch {}
    }
    observers = [];
  };

  const extractTauriIpcCmd = (rawUrl) => {
    if (typeof rawUrl !== 'string' || !rawUrl) return null;
    const m = /^(?:https?:\\/\\/ipc\\.localhost|ipc:\\/\\/localhost)\\/([^?#]+)/i.exec(rawUrl);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return m[1];
    }
  };

  const extractPostMessageCmd = (msg) => {
    if (!msg) return null;
    if (typeof msg === 'object' && typeof msg.cmd === 'string' && msg.cmd) {
      return msg.cmd;
    }
    if (typeof msg === 'string' && msg.charCodeAt(0) === 123) {
      try {
        const parsed = JSON.parse(msg);
        if (parsed && typeof parsed.cmd === 'string' && parsed.cmd) return parsed.cmd;
      } catch {}
    }
    return null;
  };

  const installIpcHook = () => {
    if (ipcHooked) return true;
    const internals = window.__TAURI_INTERNALS__;

    // 路径 A：若 __TAURI_INTERNALS__.invoke 可写（无头 Mock / 可写运行时），优先直接透明包装 invoke。
    if (internals && typeof internals.invoke === 'function') {
      if (internals.__perfAuditWrapped) {
        ipcHooked = true;
        ipcHookMode = 'tauri-invoke';
        return true;
      }
      const desc = Object.getOwnPropertyDescriptor(internals, 'invoke');
      const canWriteInvoke = !desc || desc.writable || desc.configurable;
      if (canWriteInvoke) {
        const origInvoke = internals.invoke;
        const wrapped = function (cmd, args, options) {
          const bucket = activeIpcRecords;
          if (!bucket) {
            return origInvoke.apply(this, arguments);
          }
          const startMs = performance.now();
          const cmdName = String(cmd || 'unknown');
          const record = (ok) => {
            bucket.push({
              cmd: cmdName,
              startMs,
              durMs: Math.max(0, performance.now() - startMs),
              ok
            });
          };
          try {
            const ret = origInvoke.apply(this, arguments);
            if (ret && typeof ret.then === 'function') {
              return ret.then(
                (val) => { record(true); return val; },
                (err) => { record(false); throw err; }
              );
            }
            record(true);
            return ret;
          } catch (err) {
            record(false);
            throw err;
          }
        };
        try {
          internals.invoke = wrapped;
          internals.__perfAuditWrapped = true;
          ipcHooked = true;
          ipcHookMode = 'tauri-invoke';
          return true;
        } catch {}
      }
    }

    // 路径 B：实机 Tauri v2 WebView2 锁死了 __TAURI_INTERNALS__.invoke，
    // 改用标准只读 PerformanceObserver('resource') 捕获 http://ipc.localhost/<cmd> 请求耗时，
    // 不改写 window.fetch（避免覆盖 WebView2 对 Origin 头的安全校验），并保留 postMessage 回退通道兼容。
    const hookedChannels = [];

    if (typeof PerformanceObserver !== 'undefined') {
      const supported = PerformanceObserver.supportedEntryTypes || [];
      if (supported.includes('resource')) {
        hookedChannels.push('resource-timing');
      }
    }

    const postTarget = (window.ipc && typeof window.ipc.postMessage === 'function')
      ? window.ipc
      : (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function'
          ? window.chrome.webview
          : null);
    if (postTarget) {
      if (postTarget.postMessage.__perfAuditPostWrapped) {
        hookedChannels.push('postMessage');
      } else {
        const origPost = postTarget.postMessage.bind(postTarget);
        const wrappedPost = function (msg) {
          const bucket = activeIpcRecords;
          const cmdName = bucket ? extractPostMessageCmd(msg) : null;
          if (!bucket || !cmdName) {
            return origPost(msg);
          }
          const startMs = performance.now();
          try {
            const ret = origPost(msg);
            bucket.push({
              cmd: cmdName,
              startMs,
              durMs: Math.max(0, performance.now() - startMs),
              ok: true
            });
            return ret;
          } catch (err) {
            bucket.push({
              cmd: cmdName,
              startMs,
              durMs: Math.max(0, performance.now() - startMs),
              ok: false
            });
            throw err;
          }
        };
        try {
          wrappedPost.__perfAuditPostWrapped = true;
          postTarget.postMessage = wrappedPost;
          hookedChannels.push('postMessage');
        } catch {}
      }
    }

    if (hookedChannels.length > 0) {
      ipcHooked = true;
      ipcHookMode = hookedChannels.join('+');
      return true;
    }
    return false;
  };

  const summarizeIpc = (records) => {
    const list = Array.isArray(records) ? records : [];
    const byCmd = new Map();
    let totalMs = 0;
    let maxMs = 0;
    for (const r of list) {
      totalMs += r.durMs;
      if (r.durMs > maxMs) maxMs = r.durMs;
      let agg = byCmd.get(r.cmd);
      if (!agg) {
        agg = { cmd: r.cmd, count: 0, totalMs: 0, maxMs: 0, failCount: 0 };
        byCmd.set(r.cmd, agg);
      }
      agg.count += 1;
      agg.totalMs += r.durMs;
      if (r.durMs > agg.maxMs) agg.maxMs = r.durMs;
      if (!r.ok) agg.failCount += 1;
    }
    const sorted = Array.from(byCmd.values())
      .sort((a, b) => b.totalMs - a.totalMs || b.count - a.count)
      .slice(0, 10)
      .map((x) => ({
        cmd: x.cmd,
        count: x.count,
        totalMs: round2(x.totalMs),
        maxMs: round2(x.maxMs),
        avgMs: round2(x.count > 0 ? x.totalMs / x.count : 0),
        failCount: x.failCount
      }));
    const stormCommands = Array.from(byCmd.values())
      .filter((x) => x.count >= 12)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((x) => ({ cmd: x.cmd, count: x.count, totalMs: round2(x.totalMs) }));
    return {
      hookMode: ipcHookMode,
      totalCalls: list.length,
      totalMs: round2(totalMs),
      maxMs: round2(maxMs),
      byCommandTop10: sorted,
      stormCommands
    };
  };

  window.__PERF_AUDIT__ = {
    __version: 2,
    installIpcHook,
    isIpcHooked() { return ipcHooked; },
    getIpcHookMode() { return ipcHookMode; },
    start(label, opts = {}) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      clearObservers();

      // 兜底刷新 Resource Timing 队列里尚未通过异步观察者投递的 ipc.localhost 条目，避免最后几毫秒的 IPC 漏记。
      if (ipcHookMode !== 'tauri-invoke' && typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
        try {
          const seen = new Set(cur.ipcRecords.map((r) => r.cmd + '@' + Math.round(r.startMs * 10)));
          const endMs = performance.now();
          for (const entry of performance.getEntriesByType('resource')) {
            const cmdName = extractTauriIpcCmd(entry.name);
            if (!cmdName) continue;
            const startMs = Number(entry.startTime) || 0;
            if (startMs + 1 < cur.startAt || startMs > endMs + 1) continue;
            const key = cmdName + '@' + Math.round(startMs * 10);
            if (seen.has(key)) continue;
            seen.add(key);
            const durMs = Math.max(0, Number(entry.duration) || 0);
            const status = Number(entry.responseStatus) || 0;
            cur.ipcRecords.push({
              cmd: cmdName,
              startMs,
              durMs,
              ok: status === 0 || (status >= 200 && status < 400)
            });
          }
        } catch {}
      }
      installIpcHook();

      const safeLabel = String(label || 'unnamed');
      const observeMutations = opts.observeMutations !== false;
      const startAt = performance.now();
      activeIpcRecords = [];

      active = {
        label: safeLabel,
        startAt,
        lastTs: 0,
        dts: [],
        worstFrames: [],
        loafCount: 0,
        loafMaxMs: 0,
        loafTotalBlockingMs: 0,
        loafDetails: [],
        longTaskCount: 0,
        eventDurations: [],
        worstEvents: [],
        cls: 0,
        clsSources: [],
        mutationCount: 0,
        mutationBuckets: Object.create(null),
        ipcRecords: activeIpcRecords,
        running: true
      };

      try { performance.mark('perf_audit:start:' + safeLabel); } catch {}

      if (typeof PerformanceObserver !== 'undefined') {
        const supported = PerformanceObserver.supportedEntryTypes || [];
        if (supported.includes('long-animation-frame')) {
          const obs = new PerformanceObserver((list) => {
            if (!active || !active.running) return;
            for (const entry of list.getEntries()) {
              const dur = Number(entry.duration) || 0;
              const blk = Number(entry.blockingDuration) || 0;
              active.loafCount += 1;
              active.loafTotalBlockingMs += blk;
              if (dur > active.loafMaxMs) active.loafMaxMs = dur;
              const styleAndLayoutStart = Number(entry.styleAndLayoutStart) || 0;
              const endTime = (Number(entry.startTime) || 0) + dur;
              const styleAndLayoutMs = styleAndLayoutStart > 0 ? Math.max(0, endTime - styleAndLayoutStart) : 0;
              active.loafDetails.push({
                duration: round2(dur),
                blockingDuration: round2(blk),
                styleAndLayoutMs: round2(styleAndLayoutMs),
                scripts: Array.isArray(entry.scripts)
                  ? entry.scripts.slice(0, 3).map((sc) => {
                      const name = String(sc.invoker || sc.sourceFunctionName || 'anon').slice(0, 48);
                      const file = sc.sourceURL ? '@' + String(sc.sourceURL).split('/').pop().split('?')[0].slice(0, 36) : '';
                      return name + ':' + Math.round(sc.duration || 0) + 'ms' + file;
                    })
                  : []
              });
              active.loafDetails.sort((a, b) => b.duration - a.duration);
              if (active.loafDetails.length > 5) active.loafDetails.length = 5;
            }
          });
          try { obs.observe({ type: 'long-animation-frame', buffered: false }); observers.push(obs); } catch {}
        }

        if (supported.includes('longtask')) {
          const obs = new PerformanceObserver((list) => {
            if (!active || !active.running) return;
            active.longTaskCount += list.getEntries().length;
          });
          try { obs.observe({ type: 'longtask', buffered: false }); observers.push(obs); } catch {}
        }

        if (supported.includes('event')) {
          const obs = new PerformanceObserver((list) => {
            if (!active || !active.running) return;
            for (const entry of list.getEntries()) {
              const name = String(entry.name || '');
              if (name !== 'click' && name !== 'keydown' && name !== 'input' && name !== 'pointerdown' && name !== 'wheel') {
                continue;
              }
              const dur = Number(entry.duration) || 0;
              active.eventDurations.push(dur);
              active.worstEvents.push({
                name,
                durationMs: round2(dur),
                target: describeNode(entry.target, '')
              });
              active.worstEvents.sort((a, b) => b.durationMs - a.durationMs);
              if (active.worstEvents.length > 5) active.worstEvents.length = 5;
            }
          });
          try { obs.observe({ type: 'event', durationThreshold: 16, buffered: false }); observers.push(obs); } catch {}
        }

        if (supported.includes('layout-shift')) {
          const obs = new PerformanceObserver((list) => {
            if (!active || !active.running) return;
            for (const entry of list.getEntries()) {
              if (entry.hadRecentInput) continue;
              const val = Number(entry.value) || 0;
              active.cls += val;
              if (Array.isArray(entry.sources) && entry.sources.length > 0 && active.clsSources.length < 3) {
                active.clsSources.push({
                  value: round2(val),
                  target: describeNode(entry.sources[0]?.node, '')
                });
              }
            }
          });
          try { obs.observe({ type: 'layout-shift', buffered: false }); observers.push(obs); } catch {}
        }

        if (ipcHookMode !== 'tauri-invoke' && supported.includes('resource')) {
          const obs = new PerformanceObserver((list) => {
            if (!active || !active.running) return;
            for (const entry of list.getEntries()) {
              const cmdName = extractTauriIpcCmd(entry.name);
              if (!cmdName) continue;
              const startMs = Number(entry.startTime) || 0;
              if (startMs + 1 < active.startAt) continue;
              const durMs = Math.max(0, Number(entry.duration) || 0);
              const status = Number(entry.responseStatus) || 0;
              active.ipcRecords.push({
                cmd: cmdName,
                startMs,
                durMs,
                ok: status === 0 || (status >= 200 && status < 400)
              });
            }
          });
          try { obs.observe({ type: 'resource', buffered: false }); observers.push(obs); } catch {}
        }
      }

      if (observeMutations && typeof MutationObserver !== 'undefined' && document.body) {
        const mo = new MutationObserver((records) => {
          if (!active || !active.running) return;
          active.mutationCount += records.length;
          for (const rec of records) {
            const key = describeNode(rec.target, rec.type === 'attributes' ? rec.attributeName : rec.type);
            active.mutationBuckets[key] = (active.mutationBuckets[key] || 0) + 1;
          }
        });
        try {
          mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
          observers.push(mo);
        } catch {}
      }

      const tick = (ts) => {
        if (!active || !active.running) return;
        if (active.lastTs > 0) {
          const dt = ts - active.lastTs;
          active.dts.push(dt);
          if (dt > 12) {
            active.worstFrames.push({
              atMs: Math.round(ts - active.startAt),
              dtMs: round2(dt)
            });
            active.worstFrames.sort((a, b) => b.dtMs - a.dtMs);
            if (active.worstFrames.length > 8) active.worstFrames.length = 8;
          }
        }
        active.lastTs = ts;
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return true;
    },
    stop() {
      if (!active) return null;
      const cur = active;
      cur.running = false;
      active = null;
      activeIpcRecords = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      clearObservers();

      // 兜底刷新 Resource Timing 队列里尚未通过异步观察者投递的 ipc.localhost 条目，避免最后几毫秒的 IPC 漏记。
      if (ipcHookMode !== 'tauri-invoke' && typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
        try {
          const seen = new Set(cur.ipcRecords.map((r) => r.cmd + '@' + Math.round(r.startMs * 10)));
          const endMs = performance.now();
          for (const entry of performance.getEntriesByType('resource')) {
            const cmdName = extractTauriIpcCmd(entry.name);
            if (!cmdName) continue;
            const startMs = Number(entry.startTime) || 0;
            if (startMs + 1 < cur.startAt || startMs > endMs + 1) continue;
            const key = cmdName + '@' + Math.round(startMs * 10);
            if (seen.has(key)) continue;
            seen.add(key);
            const durMs = Math.max(0, Number(entry.duration) || 0);
            const status = Number(entry.responseStatus) || 0;
            cur.ipcRecords.push({
              cmd: cmdName,
              startMs,
              durMs,
              ok: status === 0 || (status >= 200 && status < 400)
            });
          }
        } catch {}
      }

      try {
        performance.mark('perf_audit:end:' + cur.label);
        performance.measure('perf_audit:' + cur.label, 'perf_audit:start:' + cur.label, 'perf_audit:end:' + cur.label);
      } catch {}

      const dts = cur.dts;
      const count = dts.length;
      const avgMs = count > 0 ? round2(dts.reduce((a, b) => a + b, 0) / count) : 0;
      const maxMs = count > 0 ? round2(Math.max(...dts)) : 0;
      const dropped120 = dts.filter((d) => d > 10.5).length;
      const dropped60 = dts.filter((d) => d > 18.5).length;
      const severeHitches = dts.filter((d) => d > 33.3).length;

      const topTargets = Object.entries(cur.mutationBuckets)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([target, cnt]) => ({ target, count: cnt }));

      return {
        label: cur.label,
        elapsedMs: round2(performance.now() - cur.startAt),
        frames: {
          count: count + 1,
          avgMs,
          p50Ms: percentile(dts, 50),
          p95Ms: percentile(dts, 95),
          p99Ms: percentile(dts, 99),
          maxMs,
          dropped120,
          dropped120Rate: count > 0 ? round2((dropped120 / count) * 100) : 0,
          dropped60,
          dropped60Rate: count > 0 ? round2((dropped60 / count) * 100) : 0,
          severeHitches,
          worstFrames: cur.worstFrames
        },
        loaf: {
          count: cur.loafCount,
          maxMs: round2(cur.loafMaxMs),
          totalBlockingMs: round2(cur.loafTotalBlockingMs),
          details: cur.loafDetails
        },
        longTaskCount: cur.longTaskCount,
        inp: {
          count: cur.eventDurations.length,
          maxEventMs: cur.eventDurations.length > 0 ? round2(Math.max(...cur.eventDurations)) : 0,
          p95EventMs: percentile(cur.eventDurations, 95),
          worstEvents: cur.worstEvents
        },
        cls: Math.round(cur.cls * 10000) / 10000,
        clsSources: cur.clsSources,
        mutations: {
          total: cur.mutationCount,
          topTargets
        },
        ipc: summarizeIpc(cur.ipcRecords)
      };
    }
  };

  try { installIpcHook(); } catch {}
  return 'installed';
})();`
