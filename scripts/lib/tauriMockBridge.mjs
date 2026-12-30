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
    let systemVolume = 0.64;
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
        case 'cancel_translation':
        case 'close_translation_window':
        case 'open_translation_window':
          return null;

        // ---------- 音频 / 无线连接 ----------
        case 'get_system_audio_state':
          return { volume: systemVolume, muted: systemMuted, playing: true };
        case 'set_system_volume':
          systemVolume = Math.max(0, Math.min(1, Number(args.volume ?? systemVolume)));
          return { volume: systemVolume, muted: systemMuted, source: 'ui' };
        case 'toggle_system_mute':
          systemMuted = !systemMuted;
          return { volume: systemVolume, muted: systemMuted, source: 'ui' };
        case 'list_audio_sessions':
          return clone(db.audioSnapshot);
        case 'list_audio_profiles':
          return [];
        case 'set_default_audio_device':
        case 'update_audio_session':
        case 'set_mixer_item_visible':
          return null;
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
          return [
            { ssid: 'Studio-5G', signalQuality: 88, connected: true, secured: true, known: true, securityType: 'WPA2' },
            { ssid: 'Office-Guest', signalQuality: 62, connected: false, secured: true, known: false, securityType: 'WPA2' }
          ];
        case 'list_bluetooth_devices':
          return [
            { id: 'bt-1', name: 'WH-1000XM5', category: 'audio', connected: true, battery: 82, transport: 'classic' },
            { id: 'bt-2', name: 'MX Mechanical Mini', category: 'keyboard', connected: true, battery: 78, transport: 'ble' }
          ];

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
      }
    };
  })();`
}
