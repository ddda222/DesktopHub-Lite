/**
 * Tauri v2 高保真无头注入桥（scripts/lib/tauriMockBridge.mjs）。
 *
 * 通过 Playwright `page.addInitScript` 在 React 挂载前注入 `window.__TAURI_INTERNALS__`、
 * `window.__TAURI_EVENT_PLUGIN_INTERNALS__` 与确定性内存态后端模拟器，
 * 支持：多窗口 label 路由、事件订阅/广播、写命令联动状态广播、异步 IPC 延迟仿真与未处理命令追踪。
 */

/**
 * 构建可序列化的页面初始化注入脚本字符串。
 * @param {{
 *   windowLabel?: string,
 *   fixtures: Record<string, any>,
 *   asyncDelayMs?: number,
 *   screenWidth?: number,
 *   screenHeight?: number,
 *   initialThemeStorage?: { vars?: any, v3?: any } | null,
 *   uiOverrides?: Record<string, any> | null,
 * }} config
 */
export function buildTauriMockInitScript(config) {
  const payload = JSON.stringify({
    windowLabel: config.windowLabel || 'bar',
    fixtures: config.fixtures,
    asyncDelayMs: Number(config.asyncDelayMs || 0),
    screenWidth: Number(config.screenWidth || 1920),
    screenHeight: Number(config.screenHeight || 1040),
    initialThemeStorage: config.initialThemeStorage || null,
    uiOverrides: config.uiOverrides || null
  })

  return `(() => {
    const CONFIG = ${payload};
    const urlLabel = new URLSearchParams(window.location.search).get('window');
    const CURRENT_LABEL = (urlLabel && urlLabel.trim()) || CONFIG.windowLabel || 'bar';

    // 预注入自定义主题 localStorage，避免首帧闪黑或旧状态干扰
    if (CONFIG.initialThemeStorage) {
      try {
        if (CONFIG.initialThemeStorage.v3) {
          window.localStorage.setItem('dh-theme-custom-v3-v1', JSON.stringify(CONFIG.initialThemeStorage.v3));
        }
        if (CONFIG.initialThemeStorage.vars) {
          window.localStorage.setItem('dh-theme-custom-vars-v1', JSON.stringify(CONFIG.initialThemeStorage.vars));
        }
      } catch {}
    }

    // 对 bar 窗口覆写 screen 可用宽高，模拟真实 1920×1040 桌面环境（避免 headless 800×600 触发窄屏裁切）
    if (CURRENT_LABEL === 'bar') {
      try {
        Object.defineProperty(window.screen, 'width', { configurable: true, get: () => CONFIG.screenWidth });
        Object.defineProperty(window.screen, 'height', { configurable: true, get: () => CONFIG.screenHeight + 40 });
        Object.defineProperty(window.screen, 'availWidth', { configurable: true, get: () => CONFIG.screenWidth });
        Object.defineProperty(window.screen, 'availHeight', { configurable: true, get: () => CONFIG.screenHeight });
      } catch {}
    }

    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const db = clone(CONFIG.fixtures);

    if (CONFIG.uiOverrides) {
      const ov = CONFIG.uiOverrides;
      const appOv = ov.islandAppearance;
      Object.assign(db.uiState, ov);
      if (appOv) {
        db.uiState.islandAppearance = { ...db.uiState.islandAppearance, ...appOv };
      }
    }

    const asyncDelayedCommands = new Set([
      'list_desktop_files',
      'list_shelf_files',
      'get_notifications',
      'get_agent_feed',
      'list_clipboard_entries',
      'list_snippets',
      'get_translation_history',
      'list_audio_sessions',
      'list_pack_scripts',
      'list_listening_ports',
      'flclash_get_snapshot',
      'get_sticky_notes',
      'expense_get_snapshot'
    ]);

    let asyncDelayMs = CONFIG.asyncDelayMs || 0;
    let nextCbId = 1;
    let nextEventId = 1;
    const callbacks = new Map();
    const listenersByEvent = new Map();
    const unhandledCommands = [];
    const invokeLog = [];

    const makeIconUri = (target, idx) => {
      const num = (String(target).match(/app-(\\d+)/) || [])[1] || 'AP';
      const pal = db.iconPalette || ['#2563eb', '#0d9488', '#7c3aed', '#ea580c'];
      const bg = pal[idx % pal.length];
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="12" fill="' + bg + '"/><text x="24" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="18" font-weight="700" fill="#ffffff">' + num + '</text></svg>';
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    };

    const windowSizeMap = {
      bar: [1920, 900],
      settings: [788, 628],
      'clipboard-popup': [420, 520],
      'sticky-note-1': [400, 520],
      'alt-tab-switcher': [1040, 500],
      translation: [520, 620]
    };
    const initSize = windowSizeMap[CURRENT_LABEL] || [900, 640];
    let winAlwaysOnTop = CURRENT_LABEL.startsWith('sticky-note-');
    let winFocused = true;
    let capturePrivacy = Boolean(db.uiState.islandAppearance?.hideFromCapture);
    // 量纲与真实后端一致：主音量 / 会话音量均为 0–100（src-tauri/src/audio.rs）
    let systemVolume = 64;
    // 测试可注入的命令失败（如 list_audio_sessions 读取失败态）：cmd → 错误文案
    const commandFailures = new Map();
    // 测试可注入的单条命令延迟：cmd → 毫秒
    const commandDelays = new Map();
    // Wi-Fi 网络 / 已配对蓝牙设备（可变：连接 / 断开会改写）
    const wifiNetworks = [
      { ssid: 'Studio-5G', signalQuality: 88, connected: true, secured: true, known: true, securityType: 'WPA2' },
      { ssid: 'Office-Guest', signalQuality: 62, connected: false, secured: true, known: false, securityType: 'WPA2' }
    ];
    const btDevices = [
      { id: 'bt-1', name: 'WH-1000XM5', category: 'audio', connected: true, battery: 82, transport: 'classic' },
      { id: 'bt-2', name: 'MX Mechanical Mini', category: 'keyboard', connected: true, battery: 78, transport: 'ble' }
    ];
    // copy_translation_result 收到的文本（按调用顺序），供测试读取
    const copiedTexts = [];
    // file-shelf 撤销栈：对应后端 remove/undo 的最多 10 组历史
    const shelfUndoStack = Array.from({ length: Math.max(0, Number(db.shelf?.undoCount || 0)) }, () => []);
    let systemMuted = false;

    const dispatchLocalEvent = (event, payload) => {
      const list = listenersByEvent.get(event);
      if (!list || list.length === 0) return;
      for (const entry of [...list]) {
        const fn = callbacks.get(entry.handlerId);
        if (typeof fn === 'function') {
          try {
            fn({ event, id: entry.eventId, payload: clone(payload) });
          } catch (err) {
            console.error('[tauriMock] event handler error:', event, err);
          }
        }
      }
    };

    const emitAsync = (event, payload) => {
      queueMicrotask(() => dispatchLocalEvent(event, payload));
    };

    // ---------- 消费记账写命令的共用逻辑（规则与 src-tauri/src/expense.rs 保持一致） ----------
    let nextExpenseSeq = 1;
    let nextStickyArchiveSeq = 1;
    // 与 src-tauri/src/expense/parser.rs to_cny_cents 的估算汇率一致；未知币种原样返回并标记为估算
    const FX_ESTIMATE = { USD: 7.25, HKD: 0.93, EUR: 7.85, GBP: 9.2, JPY: 0.048, SGD: 5.4, AUD: 4.7, CAD: 5.2, KRW: 0.0052, MOP: 0.9, TWD: 0.22 };
    const toCnyCents = (amountCents, currency) => {
      const code = String(currency || '').trim().toUpperCase();
      if (code === 'CNY' || code === 'RMB') return { cents: amountCents, estimated: false };
      const rate = FX_ESTIMATE[code];
      return rate ? { cents: Math.round(amountCents * rate), estimated: true } : { cents: amountCents, estimated: true };
    };
    const findExpense = (id) => {
      const target = String(id ?? '').trim();
      const rec = (db.expenses.records || []).find((r) => r.id === target);
      if (!rec) throw new Error('未找到对应的消费记录');
      return rec;
    };
    const validateManualExpense = (args) => {
      const date = String(args.date ?? '').trim();
      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00'))) {
        throw new Error('请输入有效的公历日期（YYYY-MM-DD）');
      }
      let time = typeof args.time === 'string' ? args.time.trim() : '';
      if (!time) time = '12:00:00';
      else if (time.length === 5) time += ':00';
      const tm = /^(\\d{2}):(\\d{2}):(\\d{2})$/.exec(time);
      if (!tm) throw new Error('请输入有效时间（HH:MM 或 HH:MM:SS）');
      if (Number(tm[1]) > 23 || Number(tm[2]) > 59 || Number(tm[3]) > 59) throw new Error('时间超出有效范围');
      const merchant = String(args.merchant ?? '').trim();
      if (!merchant) throw new Error('请输入商户或消费项目');
      if ([...merchant].length > 120) throw new Error('商户或项目名称过长（最多 120 字）');
      let cents;
      if (args.amountCents !== null && args.amountCents !== undefined) {
        cents = Math.trunc(Number(args.amountCents));
      } else if (args.amountYuan !== null && args.amountYuan !== undefined) {
        const y = Number(args.amountYuan);
        if (!Number.isFinite(y) || Math.abs(y) < 0.01 || Math.abs(y) > 10_000_000) throw new Error('请输入有效金额');
        cents = Math.round(y * 100);
      } else {
        throw new Error('请输入消费金额');
      }
      if (!Number.isFinite(cents) || cents === 0 || Math.abs(cents) > 1_000_000_000) {
        throw new Error('金额须非零且不超过 10,000,000.00');
      }
      const currency = (typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim() : 'CNY').toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种须为 3 位大写字母代码（如 CNY / USD）');
      const channelRaw = typeof args.channel === 'string' ? args.channel.trim() : '';
      const noteRaw = typeof args.note === 'string' ? args.note.trim() : '';
      const catRaw = typeof args.category === 'string' ? args.category.trim() : '';
      if (catRaw && !(db.expenses.categories || []).includes(catRaw)) throw new Error('请选择有效的消费分类');
      return {
        date,
        time,
        merchant,
        amountCents: cents,
        currency,
        channel: channelRaw ? [...channelRaw].slice(0, 24).join('') : '其他',
        note: noteRaw ? [...noteRaw].slice(0, 200).join('') : null,
        category: catRaw || null
      };
    };
    /** 排序 + 重算计数 + 广播 expenses-changed，返回快照（与后端 sort_and_recount / emit_changed 一致） */
    const commitExpenses = () => {
      const exp = db.expenses;
      exp.records.sort((a, b) => b.date.localeCompare(a.date) || String(b.time).localeCompare(String(a.time)) || b.id.localeCompare(a.id));
      exp.meta = {
        ...exp.meta,
        totalRecordCount: exp.records.length,
        uncategorizedCount: exp.records.filter((r) => !r.category || !String(r.category).trim()).length
      };
      emitAsync('expenses-changed', exp);
      return clone(exp);
    };

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    const handleCommand = async (cmd, args = {}) => {
      // 插件命令（event / window / webview / resources）
      if (cmd === 'plugin:event|listen') {
        const event = args.event;
        const handlerId = args.handler;
        const eventId = nextEventId++;
        if (!listenersByEvent.has(event)) listenersByEvent.set(event, []);
        listenersByEvent.get(event).push({ eventId, handlerId, target: args.target });
        return eventId;
      }
      if (cmd === 'plugin:event|unlisten') {
        const list = listenersByEvent.get(args.event);
        if (list) {
          const idx = list.findIndex((x) => x.eventId === args.eventId);
          if (idx >= 0) list.splice(idx, 1);
        }
        return null;
      }
      if (cmd === 'plugin:event|emit' || cmd === 'plugin:event|emit_to') {
        emitAsync(args.event, args.payload);
        return null;
      }
      if (cmd === 'plugin:window|inner_size' || cmd === 'plugin:window|outer_size') {
        return { width: initSize[0], height: initSize[1] };
      }
      if (cmd === 'plugin:window|scale_factor') return 1;
      if (cmd === 'plugin:window|is_focused') return winFocused;
      if (cmd === 'plugin:window|is_always_on_top') return winAlwaysOnTop;
      if (cmd === 'plugin:window|set_always_on_top') {
        winAlwaysOnTop = Boolean(args.value);
        return null;
      }
      if (cmd === 'plugin:window|get_all_windows') {
        return ['bar', 'settings', 'clipboard-popup', 'sticky-note-1', 'alt-tab-switcher', 'translation'];
      }
      if (
        cmd.startsWith('plugin:window|') ||
        cmd.startsWith('plugin:webview|') ||
        cmd.startsWith('plugin:resources|')
      ) {
        return null;
      }

      // 异步延迟仿真（仅延迟列表读取命令，抓异步到达漏播错峰动画）
      if (asyncDelayMs > 0 && asyncDelayedCommands.has(cmd)) {
        await sleep(asyncDelayMs);
      }
      // 单条命令延迟（测试经 setCommandDelay 注入，如 Wi-Fi 扫描 / 连接进行中态）
      if (commandDelays.has(cmd)) {
        await sleep(commandDelays.get(cmd));
      }

      const fnv1a32Hex = (input) => {
        let hash = 0x811c9dc5;
        for (const byte of new TextEncoder().encode(String(input))) {
          hash ^= byte;
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash.toString(16).padStart(8, '0');
      };
      const normalizeDomain = (raw) => {
        let value = String(raw ?? '').trim().toLowerCase();
        for (const prefix of ['https://', 'http://', 'wss://', 'ws://']) {
          if (value.startsWith(prefix)) value = value.slice(prefix.length);
        }
        value = value.split(/[/?]/, 1)[0].split(':', 1)[0];
        while (value.startsWith('.')) value = value.slice(1);
        while (value.endsWith('.')) value = value.slice(0, -1);
        if (value.startsWith('www.') && value.slice(4).includes('.')) value = value.slice(4);
        return value;
      };
      const normalizeProcessName = (raw) => String(raw ?? '').trim().replace(/^"|"$/g, '').split(/[\\\\/]/).pop().trim();
      const normalizeOutlet = (outlet) => {
        if (!outlet || typeof outlet !== 'object') return null;
        const next = clone(outlet);
        if (typeof next.profileId === 'string') next.profileId = next.profileId.trim();
        if (typeof next.profileLabel === 'string') next.profileLabel = next.profileLabel.trim();
        if (typeof next.nodeName === 'string') next.nodeName = next.nodeName.trim();
        if (next.kind === 'profile_node' && !next.nodeName) next.kind = 'profile_auto';
        return next;
      };
      const outletMirror = (outlet, fallback) => {
        if (!outlet || typeof outlet !== 'object') return String(fallback ?? '');
        if (outlet.kind === 'direct') return 'DIRECT';
        if (outlet.kind === 'reject') return 'REJECT';
        if (outlet.kind === 'default') return 'dhl_default';
        if (outlet.kind === 'profile_auto') return String(outlet.profileLabel || outlet.profileId || '').trim() + ' · 自动';
        if (outlet.kind === 'profile_node') return String(outlet.profileLabel || outlet.profileId || '').trim() + ' · ' + String(outlet.nodeName || '').trim();
        if (outlet.kind === 'legacy_group') return String(outlet.groupName || '').trim();
        return String(fallback ?? '');
      };
      const mutationResult = (message) => ({
        config: clone(db.flclashSnapshot.config),
        reloadedProviders: [],
        closedConnections: 0,
        needsFlclashReload: false,
        message
      });
      const emitRoutingHealth = () => emitAsync('flclash-routing-health', db.flclashSnapshot.health);

      switch (cmd) {
        // ---------- 基础窗口与 UI 状态 ----------
        case 'current_window_label':
          return CURRENT_LABEL;
        case 'ui_state':
          return clone(db.uiState);
        case 'app_info':
          return clone(db.appInfo);
        case 'take_pending_startup_coalesce':
          return false;
        case 'reveal_bar_for_coalesce':
        case 'set_bar_coalesce_passthrough':
        case 'preview_startup_splash':
        case 'raise_island_topmost':
        case 'set_island_reading_explanation':
        case 'set_bar_size':
        case 'set_pop_size':
        case 'start_bar_drag':
        case 'sync_provider_demand':
        case 'sync_cursor_dodge_context':
        case 'ensure_bar_drop_target':
        case 'activate_orca_worktree':
        case 'focus_orca_window':
        case 'copy_island_text':
        case 'open_external_url':
        case 'open_notification_settings':
        case 'open_dnd_settings':
        case 'open_connectivity_settings':
        case 'open_mail_setup_page':
        case 'open_current_data_dir':
        case 'open_deskhub_release_page':
        case 'open_existing_wechat':
        case 'open_pack_dir':
        case 'restart_for_data_change':
          return null;

        case 'set_island_expanded':
          db.uiState.islandExpanded = Boolean(args.expanded);
          if (!db.uiState.islandExpanded) db.uiState.panel = null;
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_island_anchor':
          db.uiState.islandAnchor = args.anchor || 'center';
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'select_island_page':
          db.uiState.islandPage = args.page || 'applications';
          db.uiState.panel = args.page === 'applications' ? null : args.page;
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'toggle_panel':
          db.uiState.panel = db.uiState.panel === args.panel ? null : args.panel;
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'close_panel':
          db.uiState.panel = null;
          emitAsync('ui-state', db.uiState);
          return null;
        case 'open_settings':
          db.uiState.settingsOpen = true;
          db.uiState.settingsRequest = [Date.now(), args.section || 'appearance'];
          emitAsync('ui-state', db.uiState);
          return null;
        case 'close_settings':
          db.uiState.settingsOpen = false;
          emitAsync('ui-state', db.uiState);
          return null;
        case 'set_category':
          db.uiState.activeCategoryId = args.categoryId || 'all';
          emitAsync('ui-state', db.uiState);
          return null;
        case 'set_theme':
          db.uiState.theme = args.theme || 'dark';
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_motion':
          db.uiState.islandAppearance.motion = args.motion || 'glide';
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_island_shape':
          db.uiState.islandShape = args.shape || 'notch';
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_island_nav_layout':
          db.uiState.islandNavLayout = args.layout || 'dock';
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_keep_capsule_visible':
          db.uiState.islandAppearance.keepCapsuleVisible = Boolean(args.keepVisible);
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'save_island_appearance':
          db.uiState.islandAppearance = { ...db.uiState.islandAppearance, ...(args.appearance || args.patch || {}) };
          if (typeof db.uiState.islandAppearance.hideFromCapture === 'boolean') {
            capturePrivacy = db.uiState.islandAppearance.hideFromCapture;
          }
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_orca_tracked_accounts':
          if (Array.isArray(args.accountIds)) {
            db.uiState.islandAppearance.orcaTrackedAccountIds = args.accountIds.slice(0, 2);
          }
          if (typeof args.showOrcaAccounts === 'boolean') {
            db.uiState.islandAppearance.showOrcaAccounts = args.showOrcaAccounts;
          }
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_enable_system_notifications':
          db.uiState.enableSystemNotifications = Boolean(args.enabled);
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_agent_notify_prefs':
          if (typeof args.completionNotify === 'boolean') db.uiState.agentCompletionNotify = args.completionNotify;
          if (typeof args.questionNotify === 'boolean') db.uiState.agentQuestionNotify = args.questionNotify;
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_sound_preferences':
          if (args.prefs) db.uiState.soundPreferences = clone(args.prefs);
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'set_wechat_enabled':
          db.uiState.wechatEnabled = Boolean(args.enabled);
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'clear_wechat_attention':
          db.uiState.wechatAttention = false;
          emitAsync('ui-state', db.uiState);
          return clone(db.uiState);
        case 'get_window_capture_privacy':
          return capturePrivacy;
        case 'set_window_capture_privacy':
          capturePrivacy = Boolean(args.hidden ?? args.enabled ?? args.value);
          return capturePrivacy;

        // ---------- 遥测 / 天气 / 外设 / Orca ----------
        case 'get_weather_snapshot':
        case 'refresh_weather':
          return clone(db.weatherSnapshot);
        case 'search_weather_cities':
          return [{ name: '杭州', admin1: '浙江', country: '中国', latitude: 30.2741, longitude: 120.1551 }];
        case 'peripheral_batteries':
        case 'refresh_peripheral_batteries':
          return clone(db.peripherals);
        case 'orca_status':
          return clone(db.orcaStatus);
        case 'orca_accounts_snapshot':
        case 'refresh_orca_accounts':
          return clone(db.orcaAccounts);
        case 'select_orca_account':
          db.orcaAccounts.activeAccountId = args.accountId;
          db.orcaAccounts.accounts = db.orcaAccounts.accounts.map((a) => ({
            ...a,
            active: a.id === args.accountId,
            selected: a.id === args.accountId
          }));
          emitAsync('island-orca-accounts', db.orcaAccounts);
          return clone(db.orcaAccounts);

        // ---------- 应用 / 发现 / 桌面文件 / 文件中转 ----------
        case 'list_applications':
          return clone(db.appConfig);
        case 'read_app_icons':
          return (args.targets || []).map((target, idx) => ({
            target,
            dataUri: makeIconUri(target, idx),
            error: null
          }));
        case 'open_application':
        case 'reveal_application_target':
          return null;
        case 'list_discovered_apps':
        case 'scan_discovered_apps':
          return clone(db.discoverySnapshot);
        case 'audit_applications':
          return { total: db.appConfig.apps.length, brokenIds: [] };
        case 'list_system_apps':
          return [];
        case 'list_desktop_files':
          return clone(db.desktopFiles);
        case 'get_telemetry_snapshot':
          return clone(db.telemetrySample);
        case 'list_shelf_files':
          return clone(db.shelf);
        case 'add_shelf_files': {
          const incoming = Array.isArray(args.paths) ? args.paths : [];
          let added = 0;
          for (const rawPath of incoming) {
            let cleaned = String(rawPath || '').trim().split('/').join('\\\\');
            if (cleaned.startsWith('\\\\\\\\?\\\\') && /^[a-zA-Z]:\\\\/.test(cleaned.slice(4))) {
              cleaned = cleaned.slice(4);
            }
            if (!cleaned) continue;
            const exists = db.shelf.entries.some((e) => String(e.path || '').toLowerCase() === cleaned.toLowerCase());
            if (exists) continue;
            const name = cleaned.split('\\\\').filter(Boolean).pop() || cleaned;
            db.shelf.entries.push({
              id: 'shelf-mock-' + (db.shelf.entries.length + 1) + '-' + name,
              path: cleaned,
              name,
              isDir: false,
              available: true,
              source: 'shelf'
            });
            added += 1;
          }
          if (added > 0) emitAsync('file-shelf-changed', null);
          return { entries: clone(db.shelf.entries), added };
        }
        case 'remove_shelf_files': {
          const ids = Array.isArray(args.ids) ? args.ids.map((id) => String(id)) : [];
          const idSet = new Set(ids);
          const removed = (db.shelf.entries || []).filter((entry) => idSet.has(String(entry.id)));
          if (removed.length > 0) {
            db.shelf.entries = db.shelf.entries.filter((entry) => !idSet.has(String(entry.id)));
            shelfUndoStack.push(clone(removed));
            if (shelfUndoStack.length > 10) shelfUndoStack.shift();
            db.shelf.undoCount = shelfUndoStack.length;
            emitAsync('file-shelf-changed', null);
          }
          return { entries: clone(db.shelf.entries || []), undoCount: shelfUndoStack.length };
        }
        case 'undo_shelf_remove': {
          const removed = shelfUndoStack.pop();
          if (!removed) throw new Error('没有可撤销的移除操作');
          const existingIds = new Set((db.shelf.entries || []).map((entry) => String(entry.id)));
          for (const entry of removed) {
            if (!existingIds.has(String(entry.id))) db.shelf.entries.push(entry);
          }
          db.shelf.undoCount = shelfUndoStack.length;
          emitAsync('file-shelf-changed', null);
          return { entries: clone(db.shelf.entries || []), undoCount: shelfUndoStack.length };
        }
        case 'drag_desktop_file': {
          const target = String(args.path ?? '').trim();
          if (!target) throw new Error('文件路径不能为空');
          if (!/^[A-Za-z]:[\\\\/]/.test(target) && !target.startsWith('\\\\\\\\')) {
            throw new Error('仅支持绝对路径的桌面文件');
          }
          return true;
        }
        case 'drag_shelf_files': {
          const ids = Array.isArray(args.ids) ? args.ids.map((id) => String(id)) : [];
          if (ids.length === 0) throw new Error('请先选择文件');
          const known = new Set((db.shelf.entries || []).map((entry) => String(entry.id)));
          const missing = ids.find((id) => !known.has(id));
          if (missing) throw new Error('转站项目已移除');
          return true;
        }
        case 'preview_shelf_file':
        case 'preview_desktop_file':
          return {
            kind: 'image',
            size: 18432,
            modifiedMs: Date.now(),
            extension: 'png',
            mime: 'image/svg+xml',
            text: null,
            dataUri: db.thumbA,
            html: null,
            sheets: null,
            truncated: false,
            notice: null
          };
        case 'open_desktop_file':
        case 'reveal_desktop_file':
        case 'open_desktop_html_in_browser':
        case 'open_shelf_file':
        case 'reveal_shelf_file':
        case 'open_quick_look':
        case 'open_desktop_quick_look':
        case 'open_image_preview':
        case 'open_pin_image':
          return null;

        // ---------- 通知 / 智能体 / 审批 / 邮件 ----------
        case 'get_notifications':
        case 'refresh_notifications':
          return clone(db.notifications);
        case 'get_dnd_status':
          return { active: Boolean(db.notifications.dnd), supported: true };
        case 'dismiss_notification':
          db.notifications.items = db.notifications.items.filter((i) => i.id !== args.id);
          emitAsync('notifications-changed', db.notifications);
          return clone(db.notifications);
        case 'clear_notifications':
          db.notifications.items = [];
          emitAsync('notifications-changed', db.notifications);
          return clone(db.notifications);
        case 'open_notification':
          return null;
        case 'request_notification_access':
          return clone(db.notifications);
        case 'get_agent_feed':
          return clone(db.agentFeed);
        case 'mark_agent_feed_read':
          db.agentFeed = db.agentFeed.map((i) => (i.id === args.id ? { ...i, unread: false } : i));
          return clone(db.agentFeed);
        case 'mark_all_agent_feed_read':
          db.agentFeed = db.agentFeed.map((i) => ({ ...i, unread: false }));
          return clone(db.agentFeed);
        case 'dismiss_agent_feed_item':
          db.agentFeed = db.agentFeed.filter((i) => i.id !== args.id);
          return clone(db.agentFeed);
        case 'clear_agent_feed':
          db.agentFeed = [];
          return [];
        case 'focus_agent_window':
          return null;
        case 'approval_snapshot':
          return clone(db.approvalSnapshot);
        case 'answer_approval':
          return clone(db.approvalSnapshot);
        case 'list_approval_agents':
          return [
            { agent: 'orca', label: 'Orca', installed: true, connected: true, status: '已连接' },
            { agent: 'codex', label: 'Codex', installed: true, connected: true, status: '已连接' },
            { agent: 'dsh', label: 'DSH', installed: true, connected: false, status: '未连接' }
          ];
        case 'connected_approval_agents':
          return ['orca', 'codex'];
        case 'mail_accounts':
          return clone(db.mailAccounts);
        case 'mail_notices':
          return clone(db.mailNotices);
        case 'mail_action':
          if (args.action === 'dismiss' || args.action === 'delete') {
            db.mailNotices = db.mailNotices.filter((m) => m.id !== args.id);
            emitAsync('mail-notices-changed', db.mailNotices);
          }
          return null;
        case 'mail_gmail_oauth_config_status':
          return { configured: true, clientIdMasked: '1234****.apps.googleusercontent.com', updatedAtMs: Date.now() };

        // ---------- 剪贴板 / 短语 ----------
        case 'list_clipboard_entries':
          return clone(db.clipboardEntries);
        case 'clipboard_status':
          return clone(db.clipboardStatus);
        case 'read_clipboard_thumbnail':
          return args.id === 'clip-img-2' ? db.thumbB : db.thumbA;
        case 'copy_clipboard_entry':
        case 'set_clipboard_paused':
        case 'set_clipboard_capture_images':
        case 'set_clipboard_history_limit':
        case 'paste_clipboard_popup_item':
        case 'copy_clipboard_popup_item':
        case 'hide_clipboard_popup':
        case 'open_clipboard_popup':
          return null;
        case 'set_clipboard_popup_pinned':
          return Boolean(args.pinned);
        case 'delete_clipboard_entry':
          db.clipboardEntries = db.clipboardEntries.filter((c) => c.id !== args.id);
          emitAsync('clipboard-changed', null);
          return null;
        case 'list_snippets':
          return clone(db.snippets);
        case 'copy_snippet':
        case 'reveal_snippet_password':
          return args.id ? 'demo-secret-••••' : null;

        // ---------- 翻译 ----------
        case 'get_translation_settings':
          return clone(db.translationSettings);
        case 'save_translation_settings':
          db.translationSettings = { ...db.translationSettings, ...(args.settings || args) };
          emitAsync('translation-settings-changed', null);
          return clone(db.translationSettings);
        case 'get_translation_history':
          return clone(db.translationHistory);
        case 'save_translation_history_entry': {
          // 与 src-tauri/src/translation.rs save_history_entry_in_store 一致：同 ID 原地更新（保留 createdAt），新条目置顶，按 updatedAt 倒序，最多 80 条
          const entry = { ...(args.entry || {}) };
          const mode = String(entry.mode ?? '').trim();
          if (mode !== 'translate' && mode !== 'ask') throw new Error('历史记录模式无效');
          entry.mode = mode;
          entry.id = String(entry.id ?? '').trim() || 'tr-mock-' + (db.translationHistory.length + 1) + '-' + Date.now();
          const list = Array.isArray(db.translationHistory) ? db.translationHistory : [];
          const idx = list.findIndex((it) => it.id === entry.id);
          const now = Date.now();
          if (!entry.updatedAt) entry.updatedAt = now;
          const prevCreated = idx >= 0 ? list[idx].createdAt : 0;
          entry.createdAt = prevCreated > 0 ? prevCreated : entry.createdAt > 0 ? entry.createdAt : entry.updatedAt;
          entry.messages = (Array.isArray(entry.messages) ? entry.messages : []).filter(
            (m) => (m.role === 'user' || m.role === 'assistant') && String(m.content ?? '').trim()
          );
          if (idx >= 0) list[idx] = entry;
          else list.unshift(entry);
          list.sort((a, b) => (b.updatedAt - a.updatedAt) || ((b.id === entry.id) - (a.id === entry.id)));
          db.translationHistory = list.slice(0, 80);
          return clone(db.translationHistory);
        }
        case 'delete_translation_history_entry': {
          const targetId = String(args.id ?? '').trim();
          const before = Array.isArray(db.translationHistory) ? db.translationHistory.length : 0;
          db.translationHistory = (db.translationHistory || []).filter((item) => item.id !== targetId);
          if (db.translationHistory.length !== before) {
            db.translationHistory.sort((a, b) => (b.updatedAt - a.updatedAt) || String(b.id).localeCompare(String(a.id)));
          }
          return clone(db.translationHistory);
        }
        case 'copy_translation_result': {
          // 真实后端写系统剪贴板；灵动岛（bar）发起时再发岛内复制回执。这里记下最后一次复制的文本供断言读取。
          const text = String(args.text ?? '');
          db.lastCopiedText = text;
          copiedTexts.push(text);
          const trimmed = text.trim();
          if (CURRENT_LABEL === 'bar' && trimmed) {
            const collapsed = trimmed.split(/\\s+/).join(' ');
            const chars = [...collapsed];
            emitAsync('island-copy-feedback', {
              charCount: [...trimmed].length,
              isUrl: /^https?:\\/\\//.test(trimmed),
              preview: chars.length > 16 ? chars.slice(0, 16).join('') + '…' : collapsed
            });
          }
          return null;
        }
        case 'cancel_translation':
        case 'close_translation_window':
        case 'open_translation_window':
          return null;

        // ---------- 音频 / 无线连接 ----------
        case 'get_system_audio_state':
          return { volume: systemVolume, muted: systemMuted, playing: true };
        case 'set_system_volume':
          systemVolume = Math.max(0, Math.min(100, Number(args.volume ?? systemVolume)));
          return { volume: systemVolume, muted: systemMuted, source: 'ui' };
        case 'toggle_system_mute':
          systemMuted = !systemMuted;
          return { volume: systemVolume, muted: systemMuted, source: 'ui' };
        case 'list_audio_sessions':
          return clone(db.audioSnapshot);
        case 'list_audio_profiles':
          return [];
        case 'set_default_audio_device': {
          const snap = db.audioSnapshot;
          if (!snap.devices.some((d) => d.id === args.deviceId)) throw new Error('输出设备不存在');
          snap.devices = snap.devices.map((d) => ({ ...d, isDefault: d.id === args.deviceId }));
          return clone(snap);
        }
        case 'update_audio_session': {
          const row = db.audioSnapshot.sessions.find((s) => s.id === args.id);
          if (!row) throw new Error('音频会话已结束');
          if (args.volume !== null && args.volume !== undefined) row.volume = Math.max(0, Math.min(100, Number(args.volume)));
          if (args.muted !== null && args.muted !== undefined) row.muted = Boolean(args.muted);
          return clone(row);
        }
        case 'set_mixer_item_visible': {
          const vis = db.uiState.mixerVisibility || { devices: {}, apps: {} };
          const group = args.kind === 'device' ? 'devices' : 'apps';
          const next = { ...(vis[group] || {}) };
          if (args.visible) delete next[args.id];
          else next[args.id] = args.name;
          db.uiState.mixerVisibility = { ...vis, [group]: next };
          return clone(db.uiState.mixerVisibility);
        }
        case 'get_connectivity_state':
          return clone(db.connectivity);
        case 'set_wifi_enabled':
          db.connectivity.wifi.enabled = Boolean(args.enabled);
          emitAsync('island-connectivity-state', db.connectivity);
          return clone(db.connectivity);
        case 'set_bluetooth_enabled':
          db.connectivity.bluetooth.enabled = Boolean(args.enabled);
          emitAsync('island-connectivity-state', db.connectivity);
          return clone(db.connectivity);
        case 'list_wifi_networks':
          return clone(wifiNetworks);
        case 'list_bluetooth_devices':
          return clone(btDevices);
        case 'connect_wifi_network': {
          const net = wifiNetworks.find((n) => n.ssid === args.ssid);
          if (!net) throw new Error('未找到该网络');
          if (net.secured && !net.known && String(args.password ?? '').length < 8) throw new Error('密码错误或长度不足');
          for (const n of wifiNetworks) n.connected = n === net;
          net.known = true;
          Object.assign(db.connectivity.wifi, { connected: true, ssid: net.ssid, signalQuality: net.signalQuality, statusText: '已连接 ' + net.ssid });
          emitAsync('island-connectivity-state', db.connectivity);
          return clone(db.connectivity);
        }
        case 'disconnect_wifi_network':
          for (const n of wifiNetworks) n.connected = false;
          Object.assign(db.connectivity.wifi, { connected: false, ssid: null, signalQuality: null, statusText: '未连接' });
          emitAsync('island-connectivity-state', db.connectivity);
          return clone(db.connectivity);
        case 'connect_bluetooth_device':
        case 'disconnect_bluetooth_device': {
          const dev = btDevices.find((d) => d.id === args.id);
          if (!dev) throw new Error('未找到该蓝牙设备');
          dev.connected = cmd === 'connect_bluetooth_device';
          const names = btDevices.filter((d) => d.connected).map((d) => d.name);
          Object.assign(db.connectivity.bluetooth, { connectedDevices: names, statusText: names.length ? '已连接 ' + names.length + ' 台设备' : '未连接' });
          emitAsync('island-connectivity-state', db.connectivity);
          return clone(db.connectivity);
        }

        // ---------- 控制台 / 端口哨兵 / ADB ----------
        case 'list_pack_scripts':
          return clone(db.packScripts);
        case 'pack_settings':
          return clone(db.packSettings);
        case 'save_pack_settings':
          db.packSettings = { ...db.packSettings, ...(args.settings || {}) };
          return clone(db.packSettings);
        case 'adb_status':
          return clone(db.adbStatus);
        case 'task_state':
          return clone(db.taskState);
        case 'task_log':
          return [];
        case 'list_listening_ports':
          return clone(db.listeningPorts);
        case 'kill_port_process':
          return { ok: true, message: '模拟结束进程' };

        // ---------- 分流 FlClash ----------
        case 'flclash_get_snapshot':
          return clone(db.flclashSnapshot);
        case 'flclash_get_traffic_snapshot':
          return clone(db.flclashTraffic);
        case 'flclash_get_health':
          return clone(db.flclashSnapshot.health);
        case 'flclash_get_active_site_context':
          return { domain: 'github.com', target: 'GitHub 开发', matched: true };
        case 'flclash_get_cross_sub_speedtest_cache':
          return null;
        case 'flclash_get_hub_config':
          return { path: 'C:\\Users\\Demo\\.flclash\\hub-routing.yaml', yaml: '# mock yaml\\n' };
        case 'flclash_get_universal_script':
          return '// mock universal script\\n';
        case 'flclash_upsert_domain_rule': {
          const incoming = clone(args.rule || {});
          const pattern = normalizeDomain(incoming.pattern);
          if (!pattern) throw new Error('��������Ϊ��');
          const target = String(incoming.target ?? '').trim();
          const rule = {
            id: String(incoming.id || ('dom-' + fnv1a32Hex(pattern))),
            label: String(incoming.label || ''),
            pattern,
            matchType: String(incoming.matchType || 'DOMAIN-SUFFIX').toUpperCase() === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX',
            extraDomains: Array.isArray(incoming.extraDomains) ? incoming.extraDomains.map((x) => normalizeDomain(x)).filter(Boolean) : [],
            target,
            outlet: normalizeOutlet(incoming.outlet),
            enabled: incoming.enabled !== false
          };
          const list = db.flclashSnapshot.config.domainRules || (db.flclashSnapshot.config.domainRules = []);
          const index = list.findIndex((item) => String(item.id) === rule.id || normalizeDomain(item.pattern) === pattern);
          if (index >= 0) list[index] = { ...list[index], ...rule };
          else list.push(rule);
          emitRoutingHealth();
          return mutationResult('��������' + rule.target + '���������ع���');
        }
        case 'flclash_quick_assign_domain': {
          const domain = normalizeDomain(args.domain);
          if (!domain) throw new Error('��������Ϊ��');
          const usePreset = args.includePresetExtras !== false;
          const preset = usePreset ? (db.flclashSnapshot.presets || []).find((p) => normalizeDomain(p.primaryDomain) === domain) : null;
          const outlet = normalizeOutlet(args.outlet);
          const pattern = preset?.primaryDomain || domain;
          const existing = (db.flclashSnapshot.config.domainRules || []).find((item) => normalizeDomain(item.pattern) === domain);
          return await handleCommand('flclash_upsert_domain_rule', {
            rule: {
              ...(existing || {}),
              id: existing?.id || ('dom-' + fnv1a32Hex(pattern)),
              label: existing?.label || preset?.label || '',
              pattern,
              matchType: existing?.matchType || 'DOMAIN-SUFFIX',
              extraDomains: existing?.extraDomains || (preset?.extraDomains || []),
              target: outletMirror(outlet, args.target),
              outlet,
              enabled: true
            }
          });
        }
        case 'flclash_upsert_app_rule':
        case 'flclash_quick_assign_app': {
          const incoming = cmd === 'flclash_quick_assign_app' ? {
            ...(Array.isArray(db.flclashSnapshot.config.appRules) ? db.flclashSnapshot.config.appRules.find((item) => normalizeProcessName(item.processName).toLowerCase() === normalizeProcessName(args.processName).toLowerCase()) : null),
            processName: args.processName,
            target: args.target,
            outlet: args.outlet,
            enabled: true
          } : clone(args.rule || {});
          const processName = normalizeProcessName(incoming.processName);
          if (!processName) throw new Error('����������Ϊ��');
          const outlet = normalizeOutlet(incoming.outlet);
          const rule = {
            id: String(incoming.id || ('app-' + fnv1a32Hex(processName.toLowerCase()))),
            label: String(incoming.label || ''),
            processName,
            target: outletMirror(outlet, incoming.target),
            outlet,
            enabled: incoming.enabled !== false
          };
          const list = db.flclashSnapshot.config.appRules || (db.flclashSnapshot.config.appRules = []);
          const index = list.findIndex((item) => String(item.id) === rule.id || normalizeProcessName(item.processName).toLowerCase() === processName.toLowerCase());
          if (index >= 0) list[index] = { ...list[index], ...rule };
          else list.push(rule);
          emitRoutingHealth();
          return mutationResult(rule.processName + ' ��������' + rule.target + '���������ع���');
        }
        case 'flclash_test_profile_delay': {
          const profileId = typeof args.profileId === 'string' && args.profileId.trim() ? args.profileId.trim() : null;
          const profiles = db.flclashSnapshot.profiles || [];
          const selected = profileId ? profiles.filter((profile) => profile.profileId === profileId) : profiles;
          const nodes = selected.flatMap((profile) => Array.isArray(profile.nodes) ? profile.nodes : []);
          const alive = nodes.filter((node) => node.alive !== false);
          const minDelay = alive.length ? Math.min(...alive.map((node) => Number(node.delayMs)).filter(Number.isFinite)) : null;
          emitRoutingHealth();
          return {
            profileId,
            testedCount: nodes.length,
            aliveCount: alive.length,
            minDelayMs: minDelay,
            message: nodes.length ? '������' + alive.length + '/' + nodes.length + ' ���ã���� ' + (minDelay ?? 0) + ' ms' : 'δ�������ں����ҵ��ɲ��ٽڵ�'
          };
        }
        case 'flclash_preview_script_import': {
          const snapshot = db.flclashSnapshot || {};
          const config = snapshot.config || {};
          const domainRules = Array.isArray(config.domainRules) ? clone(config.domainRules) : [];
          const appRules = Array.isArray(config.appRules) ? clone(config.appRules) : [];
          return {
            scriptPath: snapshot.scriptPath || 'C:\\Users\\Demo\\.flclash\\script.js',
            profileLabel: snapshot.activeProfileLabel || null,
            alreadyHooked: Boolean(snapshot.scriptHasHook),
            backupExists: Boolean(snapshot.backupExists),
            domainRules,
            appRules,
            corrections: [],
            rawRuleCount: domainRules.length + appRules.length
          };
        }
        case 'flclash_set_routing_mode':
          if (args.mode) db.flclashSnapshot.config.routingMode = args.mode;
          return {
            config: clone(db.flclashSnapshot.config),
            reloadedProviders: [],
            closedConnections: 0,
            needsFlclashReload: false,
            message: '已切换分流模式'
          };

        // ---------- 便签 ----------
        case 'get_sticky_notes':
          return clone(db.stickyNotes);
        case 'archive_sticky_category': {
          // 与 src-tauri/src/sticky_notes.rs archive_category_at 一致：非空条目归档到 archives 首位（最多 200 条），开启下一周期
          const cat = (db.stickyNotes.categories || []).find((c) => c.id === String(args.categoryId ?? '').trim());
          if (!cat) throw new Error('找不到指定的便签类别');
          const items = Array.isArray(cat.items) ? cat.items : [];
          const nonEmpty = items.filter((it) => String(it.text ?? '').trim());
          if (nonEmpty.length === 0) throw new Error('当前期暂无可归档的记录内容');
          const range = (typeof args.rangeLabel === 'string' && args.rangeLabel.trim()) || '本期记录';
          const title = (typeof args.title === 'string' && args.title.trim()) || cat.name + ' · ' + range;
          const now = Date.now();
          const record = { id: 'arc-mock-' + (nextStickyArchiveSeq++), title, rangeLabel: range, archivedAt: now, items: clone(nonEmpty) };
          cat.archives = [record, ...(Array.isArray(cat.archives) ? cat.archives : [])].slice(0, 200);
          cat.items = args.keepUnfinished ? nonEmpty.filter((it) => !it.done) : [];
          cat.periodStartedAt = now;
          emitAsync('sticky-notes-changed', db.stickyNotes);
          return clone(db.stickyNotes);
        }
        case 'delete_sticky_archive': {
          const cat = (db.stickyNotes.categories || []).find((c) => c.id === String(args.categoryId ?? '').trim());
          if (!cat) throw new Error('找不到指定的便签类别');
          const target = String(args.archiveId ?? '').trim();
          const before = (cat.archives || []).length;
          cat.archives = (cat.archives || []).filter((a) => a.id !== target);
          if (cat.archives.length === before) throw new Error('指定的历史归档已不存在');
          emitAsync('sticky-notes-changed', db.stickyNotes);
          return clone(db.stickyNotes);
        }
        case 'save_sticky_notes':
          if (args.store || args.notes || args.data) {
            db.stickyNotes = clone(args.store || args.notes || args.data);
          }
          emitAsync('sticky-notes-changed', db.stickyNotes);
          return clone(db.stickyNotes);
        case 'get_sticky_note_window_target':
          return { categoryId: db.stickyNotes.activeCategoryId, archiveId: null };
        case 'update_sticky_note_window_target':
        case 'open_sticky_note_window':
          return null;

        // ---------- 消费账单 ----------
        case 'expense_get_snapshot':
          return clone(db.expenses);
        case 'expense_set_monthly_budget':
          db.expenses.monthlyBudgetCents = args.cents ?? null;
          emitAsync('expenses-changed', db.expenses);
          return clone(db.expenses);
        case 'expense_add_manual': {
          const input = validateManualExpense(args);
          const fx = toCnyCents(input.amountCents, input.currency);
          db.expenses.records.push({
            id: 'exp-m-' + (nextExpenseSeq++),
            date: input.date,
            time: input.time,
            currency: input.currency,
            amountCents: input.amountCents,
            cnyCents: fx.cents,
            cnyEstimated: fx.estimated,
            isRefund: input.amountCents < 0,
            cardLast4: '',
            txType: input.amountCents < 0 ? '退货' : '消费',
            merchant: input.merchant,
            rawSummary: input.merchant,
            category: input.category,
            categoryLocked: input.category !== null,
            categorySource: input.category !== null ? 'manual' : null,
            source: 'manual',
            sourceFolder: null,
            sourceUid: null,
            channel: input.channel,
            note: input.note,
            settledCnyCents: null,
            fxCalibrated: false,
            createdAtMs: Date.now()
          });
          return commitExpenses();
        }
        case 'expense_update_manual': {
          const rec = findExpense(args.id);
          if (rec.source !== 'manual') throw new Error('仅允许编辑手动补记记录');
          const input = validateManualExpense(args);
          const currencyChanged = rec.currency.toUpperCase() !== input.currency;
          const amountChanged = rec.amountCents !== input.amountCents;
          Object.assign(rec, {
            date: input.date,
            time: input.time,
            merchant: input.merchant,
            rawSummary: input.merchant,
            currency: input.currency,
            amountCents: input.amountCents,
            isRefund: input.amountCents < 0,
            txType: input.amountCents < 0 ? '退货' : '消费',
            channel: input.channel,
            note: input.note,
            category: input.category,
            categoryLocked: input.category !== null,
            categorySource: input.category !== null ? 'manual' : null
          });
          if (rec.currency === 'CNY' || currencyChanged || amountChanged) {
            const fx = toCnyCents(rec.amountCents, rec.currency);
            rec.cnyCents = fx.cents;
            rec.cnyEstimated = fx.estimated;
            rec.settledCnyCents = null;
            rec.fxCalibrated = false;
          }
          return commitExpenses();
        }
        case 'expense_delete_manual': {
          const rec = findExpense(args.id);
          if (rec.source !== 'manual') throw new Error('仅允许删除手动补记记录，邮件账单不可通过此操作删除');
          db.expenses.records = db.expenses.records.filter((r) => r !== rec);
          return commitExpenses();
        }
        case 'expense_delete_record': {
          const target = String(args.id ?? '').trim();
          db.expenses.records = db.expenses.records.filter((r) => r.id !== target);
          return commitExpenses();
        }
        case 'expense_update_category': {
          const rec = findExpense(args.id);
          const raw = typeof args.category === 'string' ? args.category.trim() : '';
          if (raw) {
            if (!(db.expenses.categories || []).includes(raw)) throw new Error('请选择有效的消费分类');
            rec.category = raw;
            rec.categoryLocked = true;
            rec.categorySource = 'manual';
          } else {
            rec.category = null;
            rec.categoryLocked = false;
            rec.categorySource = null;
          }
          return commitExpenses();
        }
        case 'expense_set_subscription_status': {
          const rawStatus = String(args.status ?? '').trim().toLowerCase();
          if (!['candidate', 'confirmed', 'dismissed'].includes(rawStatus)) throw new Error('无效的订阅状态');
          const targetId = String(args.id ?? '').trim();
          const item = (db.expenses.subscriptions?.items || []).find((entry) => entry.id === targetId);
          if (!item) throw new Error('未找到对应的订阅记录');
          item.status = rawStatus;
          emitAsync('expenses-changed', db.expenses);
          return clone(db.expenses);
        }
        case 'expense_calibrate_fx': {
          const rec = findExpense(args.id);
          if (String(rec.currency).toUpperCase() === 'CNY') throw new Error('仅外币记录支持入账人民币校准');
          const settled = args.settledCnyCents;
          if (settled !== null && settled !== undefined) {
            const v = Math.trunc(Number(settled));
            if (!Number.isFinite(v) || v === 0 || Math.abs(v) > 1_000_000_000) {
              throw new Error('入账人民币金额须非零且不超过 10,000,000.00 元');
            }
            const finalCents = rec.isRefund || rec.amountCents < 0 ? -Math.abs(v) : Math.abs(v);
            rec.settledCnyCents = finalCents;
            rec.cnyCents = finalCents;
            rec.cnyEstimated = false;
            rec.fxCalibrated = true;
          } else {
            const fx = toCnyCents(rec.amountCents, rec.currency);
            rec.settledCnyCents = null;
            rec.cnyCents = fx.cents;
            rec.cnyEstimated = fx.estimated;
            rec.fxCalibrated = false;
          }
          return commitExpenses();
        }

        // ---------- 系统接管 / Alt+Tab ----------
        case 'get_takeover_state':
          return clone(db.takeoverState);
        case 'set_takeover_config':
          db.takeoverState.config = { ...db.takeoverState.config, ...(args.config || {}) };
          db.takeoverState.anyEnabled = Object.entries(db.takeoverState.config).some(([k, v]) => k !== 'altTabStyle' && Boolean(v));
          emitAsync('takeover-state-changed', db.takeoverState);
          return clone(db.takeoverState);
        case 'list_switch_windows':
          return clone(db.switchWindows);
        case 'set_takeover_switcher_active':
        case 'set_takeover_switcher_pinned':
          return Boolean(args.active ?? args.pinned ?? false);
        case 'sync_switch_window_selection':
        case 'activate_switch_window':
        case 'close_switch_window':
        case 'cancel_switch_window':
          return null;

        // ---------- 设置辅助 ----------
        case 'get_shortcuts':
          return clone(db.shortcuts);
        case 'save_shortcuts':
          db.shortcuts = { ...db.shortcuts, ...(args.shortcuts || args) };
          emitAsync('shortcuts-changed', db.shortcuts);
          return clone(db.shortcuts);
        case 'startup_status':
          return { enabled: false, supported: true, managedByRegistry: true };
        case 'set_startup_enabled':
          db.uiState.launchAtLogin = Boolean(args.enabled);
          emitAsync('ui-state', db.uiState);
          return { enabled: Boolean(args.enabled), supported: true };
        case 'last_deskhub_update':
          return null;
        case 'check_deskhub_updates':
          return { currentVersion: '0.1.4', latestVersion: '0.1.4', hasUpdate: false, releaseUrl: '' };
        case 'get_data_storage_status':
          return clone(db.dataStorageStatus);
        case 'theme_asset_list':
          return [];
        case 'theme_asset_load':
          return null;
        case 'theme_asset_prune':
          return 0;

        default:
          unhandledCommands.push({ cmd, args });
          return null;
      }
    };

    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(event, eventId) {
        const list = listenersByEvent.get(event);
        if (!list) return;
        const idx = list.findIndex((x) => x.eventId === eventId);
        if (idx >= 0) list.splice(idx, 1);
      }
    };

    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: CURRENT_LABEL },
        currentWebview: { label: CURRENT_LABEL, windowLabel: CURRENT_LABEL }
      },
      transformCallback(callback, once = false) {
        const id = nextCbId++;
        callbacks.set(id, (data) => {
          if (once) callbacks.delete(id);
          return callback(data);
        });
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      convertFileSrc(filePath, protocol = 'asset') {
        return protocol + '://localhost/' + encodeURIComponent(String(filePath || ''));
      },
      async invoke(cmd, args = {}) {
        invokeLog.push(cmd);
        if (commandFailures.has(cmd)) throw commandFailures.get(cmd);
        return await handleCommand(cmd, args);
      }
    };

    // 暴露给无头测试脚本的确定性控制句柄
    window.__TAURI_MOCK__ = {
      label: CURRENT_LABEL,
      emit(event, payload) {
        dispatchLocalEvent(event, payload);
      },
      emitTelemetry(patch = {}) {
        db.telemetrySample = { ...db.telemetrySample, ...patch };
        dispatchLocalEvent('island-telemetry', db.telemetrySample);
      },
      pushInitialLiveSignals() {
        dispatchLocalEvent('island-telemetry', db.telemetrySample);
        dispatchLocalEvent('island-weather', db.weatherSnapshot);
        dispatchLocalEvent('island-peripherals', db.peripherals);
        dispatchLocalEvent('island-orca-status', db.orcaStatus);
        dispatchLocalEvent('island-orca-accounts', db.orcaAccounts);
        dispatchLocalEvent('mail-notices-changed', db.mailNotices);
        dispatchLocalEvent('notifications-changed', db.notifications);
        dispatchLocalEvent('agent-feed-changed', db.agentFeed);
        if (CURRENT_LABEL === 'clipboard-popup') {
          dispatchLocalEvent('clipboard-popup-opened', { prevHwnd: 101, pinned: false });
        }
        if (CURRENT_LABEL === 'alt-tab-switcher') {
          dispatchLocalEvent('alttab-session-open', db.switchWindows);
        }
      },
      setUiState(patch = {}) {
        const appPatch = patch.islandAppearance;
        const { islandAppearance: _omitApp, ...restPatch } = patch;
        Object.assign(db.uiState, restPatch);
        if (appPatch) {
          db.uiState.islandAppearance = { ...db.uiState.islandAppearance, ...appPatch };
        }
        dispatchLocalEvent('ui-state', db.uiState);
        return clone(db.uiState);
      },
      getUiState() {
        return clone(db.uiState);
      },
      setAsyncDelay(ms) {
        asyncDelayMs = Math.max(0, Number(ms || 0));
      },
      setThemeCustomStorage(vars, v3) {
        try {
          if (v3) window.localStorage.setItem('dh-theme-custom-v3-v1', JSON.stringify(v3));
          if (vars) window.localStorage.setItem('dh-theme-custom-vars-v1', JSON.stringify(vars));
        } catch {}
      },
      clearThemeCustomStorage() {
        try {
          window.localStorage.removeItem('dh-theme-custom-vars-v1');
          window.localStorage.removeItem('dh-theme-custom-v3-v1');
          window.localStorage.removeItem('dh-theme-custom-bg-image-v1');
        } catch {}
      },
      getUnhandledCommands() {
        return clone(unhandledCommands);
      },
      clearUnhandledCommands() {
        unhandledCommands.length = 0;
      },
      getInvokeCount(cmd) {
        return cmd ? invokeLog.filter((c) => c === cmd).length : invokeLog.length;
      },
      getDb() {
        return clone(db);
      },
      /** 让某条命令此后抛出 message（传 null 恢复正常） */
      setCommandFailure(cmd, message) {
        if (message === null || message === undefined) commandFailures.delete(cmd);
        else commandFailures.set(cmd, String(message));
      },
      /** 让某条命令此后延迟 ms 毫秒返回（传 0 / null 恢复） */
      setCommandDelay(cmd, ms) {
        const v = Number(ms || 0);
        if (v > 0) commandDelays.set(cmd, v);
        else commandDelays.delete(cmd);
      },
      /** copy_translation_result 收到的全部文本（按调用顺序） */
      getCopiedTexts() {
        return copiedTexts.slice();
      },
      /** 替换音频快照（会话 / 设备），下一次轮询读回 */
      setAudioSnapshot(snapshot) {
        db.audioSnapshot = clone(snapshot);
      }
    };
  })();`
}
