//! Windows 通知接管：基于 WinRT `UserNotificationListener` 读取活动通知、
//! 实时监听新通知、按 AUMID/进程唤起对应应用、单条/全部清除、勿扰模式检测。
//!
//! - 新通知只对「监听启动之后新出现的 ID」触发 `notification-toast` 事件；
//! - 任何通知列表 / 权限 / 勿扰状态变化都会广播 `notifications-changed` 全量快照；
//! - 所有 WinRT 调用都在独立监听线程或命令线程的 MTA 公寓里执行，绝不阻塞主线程。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::notifications_wpn::{self, DismissedStore, WpnCache};

/// 通知列表 / 勿扰 / 权限变化（全量快照）。
pub const NOTIFICATIONS_EVENT: &str = "notifications-changed";
/// 新到达的一条通知（仅新 ID，payload 为 `NotificationItem`）。
pub const NOTIFICATION_TOAST_EVENT: &str = "notification-toast";

/// WinRT `NotificationChanged` 事件订阅已就绪且权限为 `allowed` 时的低频防漏兜底间隔（毫秒）。
const POLL_EVENT_DRIVEN_MS: u64 = 15_000;
/// 事件订阅未就绪或回退 `wpndatabase.db` 只读通道时的轮询间隔（毫秒）。
const POLL_FALLBACK_MS: u64 = 3_000;
/// 系统通知监听开关关闭时的低功耗休眠等待间隔（毫秒）。
const POLL_DISABLED_MS: u64 = 15_000;

/// 根据通知监听开关、WinRT 事件订阅状态与权限级别选择 `wait_timeout` 等待时长（毫秒）。
fn select_watcher_poll_ms(
    notifications_enabled: bool,
    has_event_token: bool,
    access: &str,
) -> u64 {
    if !notifications_enabled {
        return POLL_DISABLED_MS;
    }
    if has_event_token && access == "allowed" {
        POLL_EVENT_DRIVEN_MS
    } else {
        POLL_FALLBACK_MS
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationItem {
    /// Windows 通知 ID（`RemoveNotification` 使用；可能被系统复用）。
    pub id: u32,
    /// 应用 AUMID，例如 `com.stablyai.orca`。
    pub app_id: String,
    /// 应用显示名，例如 `Orca`。
    pub app_name: String,
    pub title: String,
    pub body: String,
    /// 通知创建时间（Unix 毫秒）。
    pub created_at: i64,
}

fn default_source() -> String {
    "none".into()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationsSnapshot {
    /// "allowed" | "denied" | "unspecified" | "unavailable"
    pub access: String,
    /// 数据来源通道："winrt" | "wpndb" | "none"
    #[serde(default = "default_source")]
    pub source: String,
    pub dnd: bool,
    pub dnd_supported: bool,
    pub items: Vec<NotificationItem>,
    /// 最近一次清除/清空未能同步清除 Windows 系统通知时的诚实提示（瞬态字段，不持久化）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_warning: Option<String>,
}

impl Default for NotificationsSnapshot {
    fn default() -> Self {
        Self {
            access: "unspecified".into(),
            source: default_source(),
            dnd: false,
            dnd_supported: false,
            items: Vec::new(),
            last_sync_warning: None,
        }
    }
}

/// 合并 WinRT 当前存活 ID 与本地快照已知 ID（去重升序），确保清空覆盖双通道全部目标。
pub(crate) fn merge_clear_target_ids(live_ids: &[u32], known_ids: &[u32]) -> Vec<u32> {
    let mut set = std::collections::BTreeSet::new();
    for &id in live_ids.iter().chain(known_ids.iter()) {
        set.insert(id);
    }
    set.into_iter().collect()
}

/// 按权限与剩余残留数生成诚实的 Windows 系统通知同步警告；全部同步成功返回 `None`。
pub(crate) fn build_sync_warning(
    action_label: &str,
    access: &str,
    remaining_count: usize,
    detail: Option<&str>,
) -> Option<String> {
    if access != "allowed" {
        return Some(format!(
            "Windows 未授予通知访问权限，仅已{action_label}，请在系统设置开启通知访问"
        ));
    }
    if remaining_count > 0 {
        return match detail.map(str::trim).filter(|s| !s.is_empty()) {
            Some(msg) => Some(format!(
                "系统仍有 {remaining_count} 条通知未能同步移除（{msg}），已先从岛内隐藏"
            )),
            None => Some(format!(
                "系统仍有 {remaining_count} 条通知未能同步移除，已先从岛内隐藏"
            )),
        };
    }
    None
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DndStatus {
    pub active: bool,
    pub supported: bool,
}

/// `wpndatabase.db` + `-wal` 文件戳 `(len, mtime_ns)`。
pub(crate) type WpnFileStamp = ((u64, u128), Option<(u64, u128)>);

/// 根据文件戳是否变化及是否强制刷新决定是否执行跨进程 WinRT RPC 轮询。
pub(crate) fn should_poll_wpn_rpc(
    last_stamp: Option<WpnFileStamp>,
    current_stamp: Option<WpnFileStamp>,
    forced: bool,
    primed: bool,
) -> bool {
    if !primed || forced {
        return true;
    }
    let Some(curr) = current_stamp else {
        // 无法读取文件戳时保守放行，防止漏收新通知。
        return true;
    };
    last_stamp != Some(curr)
}

/// 维护防回魂集合 `gone`：刚清空时纳入全部现存 ID，Windows 彻底丢弃后释放以便后续 ID 复用。
pub(crate) fn reconcile_gone_ids(
    gone: &mut std::collections::HashSet<u32>,
    present_ids: &[u32],
    cleared: bool,
) {
    if cleared {
        gone.extend(present_ids.iter().copied());
    }
    gone.retain(|id| present_ids.contains(id));
}

/// 共享运行时状态。
pub struct NotificationsState {
    data_dir: PathBuf,
    qa_mode: bool,
    snapshot: Mutex<NotificationsSnapshot>,
    dismissed: Mutex<DismissedStore>,
    gone: Mutex<std::collections::HashSet<u32>>,
    wpn_cache: Mutex<WpnCache>,
    /// 监听线程是否已成功完成首次基线采集。
    primed: AtomicBool,
    /// 供 WinRT `NotificationChanged` 与设置开关变更即时唤醒监听线程的条件变量。
    wake: std::sync::Arc<(Mutex<bool>, std::sync::Condvar)>,
}

impl Default for NotificationsState {
    fn default() -> Self {
        Self {
            data_dir: PathBuf::new(),
            qa_mode: false,
            snapshot: Mutex::new(NotificationsSnapshot::default()),
            dismissed: Mutex::new(DismissedStore::default()),
            gone: Mutex::new(std::collections::HashSet::new()),
            wpn_cache: Mutex::new(WpnCache::default()),
            primed: AtomicBool::new(false),
            wake: std::sync::Arc::new((Mutex::new(false), std::sync::Condvar::new())),
        }
    }
}

impl NotificationsState {
    /// 使用指定应用数据目录与 QA 模式标志创建通知状态。
    pub fn new(data_dir: PathBuf, qa_mode: bool) -> Self {
        let dismissed = if qa_mode {
            DismissedStore::default()
        } else {
            DismissedStore::load(&data_dir)
        };
        Self {
            data_dir,
            qa_mode,
            snapshot: Mutex::new(NotificationsSnapshot::default()),
            dismissed: Mutex::new(dismissed),
            gone: Mutex::new(std::collections::HashSet::new()),
            wpn_cache: Mutex::new(WpnCache::default()),
            primed: AtomicBool::new(false),
            wake: std::sync::Arc::new((Mutex::new(false), std::sync::Condvar::new())),
        }
    }

    /// 立即唤醒后台通知监听线程。
    pub fn wake_watcher(&self) {
        let (lock, cv) = &*self.wake;
        if let Ok(mut dirty) = lock.lock() {
            *dirty = true;
        }
        cv.notify_all();
    }

    fn snapshot(&self) -> NotificationsSnapshot {
        self.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn store(&self, next: NotificationsSnapshot) -> bool {
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        if *guard == next {
            return false;
        }
        *guard = next;
        true
    }

    fn persist_dismissed(&self, next: &DismissedStore) {
        if self.qa_mode || self.data_dir.as_os_str().is_empty() {
            return;
        }
        if let Err(error) = next.save(&self.data_dir) {
            crate::log_warn!("保存已清除系统通知记录失败：{error}");
        }
    }

    /// 对任意通道（WinRT / wpndb）返回的原始列表统一应用本地已清除记录过滤。
    pub(crate) fn filter_dismissed(&self, items: Vec<NotificationItem>) -> Vec<NotificationItem> {
        let dismissed = self.dismissed.lock().unwrap_or_else(|e| e.into_inner());
        dismissed.filter_items(items)
    }

    /// 原子应用一次轮询快照（严格锁序：`dismissed -> gone -> snapshot`）：
    /// - 先用 Windows 当前返回的原始 ID 列表维护 `gone` 防回魂集合（已彻底消失的 ID 自动释放）；
    /// - 再按 `gone` 与本地持久化 `dismissed` 双重过滤，防止刚清除的通知竞态回魂。
    pub(crate) fn apply_polled_snapshot(
        &self,
        mut next: NotificationsSnapshot,
    ) -> (NotificationsSnapshot, Vec<NotificationItem>, bool) {
        let present_ids: Vec<u32> = next.items.iter().map(|i| i.id).collect();
        let dismissed = self.dismissed.lock().unwrap_or_else(|e| e.into_inner());
        let mut gone = self.gone.lock().unwrap_or_else(|e| e.into_inner());
        // clear_local / dismiss_local 已在操作瞬间写入目标 ID；此处仅按 Windows 仍返回的集合回收已消失 ID，避免误杀清空后新到的通知。
        reconcile_gone_ids(&mut gone, &present_ids, false);
        next.items.retain(|item| !gone.contains(&item.id));
        next.items = dismissed.filter_items(next.items);
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        let prev_ids: std::collections::HashSet<u32> = guard.items.iter().map(|i| i.id).collect();
        let added: Vec<NotificationItem> = next
            .items
            .iter()
            .filter(|item| !prev_ids.contains(&item.id))
            .cloned()
            .collect();
        let changed = *guard != next;
        if changed {
            *guard = next.clone();
        }
        (next, added, changed)
    }

    /// 无条件在本地记录单条通知已清除并立刻从内存快照剔除，锁外持久化到 `dismissed-notifications.json`。
    pub(crate) fn dismiss_local(&self, id: u32) -> NotificationsSnapshot {
        let (next, to_persist) = {
            let mut dismissed = self.dismissed.lock().unwrap_or_else(|e| e.into_inner());
            let mut gone = self.gone.lock().unwrap_or_else(|e| e.into_inner());
            let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
            gone.insert(id);
            if let Some(matched) = guard.items.iter().find(|item| item.id == id) {
                dismissed.dismiss_item(matched);
            } else {
                dismissed.dismiss_id(id);
            }
            guard.items.retain(|item| item.id != id);
            (guard.clone(), dismissed.clone())
        };
        self.persist_dismissed(&to_persist);
        next
    }

    /// 无条件在本地记录全部通知已清除并立刻清空内存快照，锁外持久化到 `dismissed-notifications.json`。
    pub(crate) fn clear_local(&self, now_ms: i64) -> NotificationsSnapshot {
        let cached_raw = self
            .wpn_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .raw_items_snapshot();
        let (next, to_persist) = {
            let mut dismissed = self.dismissed.lock().unwrap_or_else(|e| e.into_inner());
            let mut gone = self.gone.lock().unwrap_or_else(|e| e.into_inner());
            let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
            let mut all_items = guard.items.clone();
            all_items.extend(cached_raw);
            for item in &all_items {
                gone.insert(item.id);
            }
            let max_ts = all_items.iter().map(|i| i.created_at).max().unwrap_or(0);
            dismissed.clear_all_items(&all_items, max_ts.max(now_ms));
            guard.items.clear();
            (guard.clone(), dismissed.clone())
        };
        self.persist_dismissed(&to_persist);
        next
    }

    fn read_fallback(&self, force: bool) -> (String, Vec<NotificationItem>) {
        if self.qa_mode || self.data_dir.as_os_str().is_empty() {
            return ("none".into(), Vec::new());
        }
        let mut cache = self.wpn_cache.lock().unwrap_or_else(|e| e.into_inner());
        let dismissed = self.dismissed.lock().unwrap_or_else(|e| e.into_inner()).clone();
        match notifications_wpn::read_fallback_notifications(&self.data_dir, &mut cache, &dismissed, force) {
            Ok(items) => ("wpndb".into(), items),
            Err(error) => {
                crate::log_warn!("wpndatabase.db 兜底读取失败：{error}");
                ("none".into(), Vec::new())
            }
        }
    }
}

// ───────────────────────────── 纯函数（可单测） ─────────────────────────────

/// 校验通知 AUMID：拒绝路径分隔符、`..` 与控制字符，避免被拼进 `shell:AppsFolder\...` 时越权。
pub fn is_safe_aumid(aumid: &str) -> bool {
    let trimmed = aumid.trim();
    !trimmed.is_empty()
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("..")
        && !trimmed.chars().any(|c| c.is_control())
}

/// 清洗通知文本：去掉零宽/方向控制字符，折叠换行与连续空白，裁剪首尾空白。
pub fn clean_notification_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut pending_space = false;
    for ch in raw.chars() {
        let code = ch as u32;
        // 零宽空格/连接符/非连接符、词连接符、BOM、方向标记、软连字符
        if matches!(code, 0x200B..=0x200F | 0x2060 | 0xFEFF | 0x00AD | 0x202A..=0x202E | 0x2066..=0x2069) {
            continue;
        }
        if ch.is_whitespace() || ch.is_control() {
            pending_space = !out.is_empty();
            continue;
        }
        if pending_space {
            out.push(' ');
            pending_space = false;
        }
        out.push(ch);
    }
    out.trim().to_string()
}

/// 把 toast 文本元素拆成标题与正文：第一条非空文本作标题，其余非空文本以空格连接作正文。
pub fn split_title_body(raw_texts: &[String]) -> (String, String) {
    let cleaned: Vec<String> = raw_texts
        .iter()
        .map(|t| clean_notification_text(t))
        .filter(|t| !t.is_empty())
        .collect();
    let mut iter = cleaned.into_iter();
    let title = iter.next().unwrap_or_default();
    let body = iter.collect::<Vec<_>>().join(" ");
    (title, body)
}

/// WinRT `DateTime.UniversalTime`（1601 年起的 100ns 计数）转 Unix 毫秒。
pub fn filetime_to_unix_ms(universal_100ns: i64) -> i64 {
    if universal_100ns <= 0 {
        return 0;
    }
    (universal_100ns / 10_000 - 11_644_473_600_000).max(0)
}

/// `SHQueryUserNotificationState` 返回值是否代表勿扰（仅 Quiet Time 视为勿扰）。
pub fn is_dnd_from_quiet_state(state: i32) -> bool {
    state == 6 // QUNS_QUIET_TIME
}

/// 从 Win11 CloudStore `windows.data.donotdisturb.quiethourssettings` 的二进制 Data 块中
/// 提取当前生效的勿扰配置名（形如 `Microsoft.QuietHoursProfile.<Name>`）。
pub fn quiet_profile_from_cloud_blob(blob: &[u8]) -> Option<String> {
    // 字符串在二进制块里按 UTF-16LE 存放，起始偏移可能是奇数（前面是变长前缀），
    // 所以直接在原始字节里按 UTF-16LE 字节序列定位，不能按 2 字节对齐整块解码。
    let marker = "Microsoft.QuietHoursProfile.";
    let needle: Vec<u8> = marker
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    let pos = blob.windows(needle.len()).position(|w| w == needle.as_slice())?;
    let mut idx = pos + needle.len();
    let mut name = String::new();
    while idx + 1 < blob.len() {
        let ch = u16::from_le_bytes([blob[idx], blob[idx + 1]]);
        if ch > 0x7f || !(ch as u8 as char).is_ascii_alphanumeric() {
            break;
        }
        name.push(ch as u8 as char);
        idx += 2;
    }
    if name.is_empty() {
        None
    } else {
        Some(name)
    }
}

/// 生效的勿扰配置名是否代表「勿扰开启」：`Unrestricted`（不限制）以外均视为勿扰态
/// （如 `PriorityOnly` / `AlarmsOnly` / 专注会话配置）。
pub fn is_dnd_profile_name(name: &str) -> bool {
    !name.is_empty() && !name.eq_ignore_ascii_case("Unrestricted")
}

/// 联合勿扰判定（任一命中即视为勿扰）：
/// - `focus_active`：`FocusSessionManager.IsFocusActive`（Win11 勿扰/专注开关）；
/// - `quiet_state`：`SHQueryUserNotificationState` 返回 `QUNS_QUIET_TIME`；
/// - `legacy_quiet_enabled`：Win10 `Notifications\Settings\QuietHours\Enabled`；
/// - `cloud_profile_active`：Win11 CloudStore 生效勿扰配置非 `Unrestricted`。
/// 普通全屏应用/游戏（`QUNS_BUSY` / `QUNS_PRESENTATION_MODE`）不视为勿扰。
pub fn is_dnd_active(
    focus_active: Option<bool>,
    quiet_state: Option<i32>,
    legacy_quiet_enabled: Option<u32>,
    cloud_profile_active: Option<bool>,
) -> bool {
    focus_active == Some(true)
        || quiet_state.map(is_dnd_from_quiet_state).unwrap_or(false)
        || legacy_quiet_enabled.map(|v| v != 0).unwrap_or(false)
        || cloud_profile_active == Some(true)
}

/// 是否存在任意可用的勿扰检测来源（用于 `DndStatus.supported`）。
pub fn dnd_supported(
    focus_active: Option<bool>,
    quiet_state: Option<i32>,
    legacy_quiet_enabled: Option<u32>,
    cloud_profile_active: Option<bool>,
) -> bool {
    focus_active.is_some()
        || quiet_state.is_some()
        || legacy_quiet_enabled.is_some()
        || cloud_profile_active.is_some()
}

/// 判断 AUMID 是否可能属于给定 exe 路径：比较去扩展名的进程名与 AUMID 的包名/应用段。
pub fn aumid_matches_exe(aumid: &str, exe_path: &str) -> bool {
    let stem = std::path::Path::new(exe_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if stem.is_empty() {
        return false;
    }
    let app_id = aumid.trim().to_ascii_lowercase();
    if app_id.is_empty() {
        return false;
    }
    // 去掉 "!App" 段与包族哈希 "_8wekyb3d8bbwe" 等后缀
    let package = app_id.split('!').next().unwrap_or("").to_string();
    let package_base = package.split('_').next().unwrap_or("").to_string();
    let mut tokens: Vec<String> = vec![app_id.clone(), package.clone(), package_base.clone()];
    for part in package_base.split('.') {
        tokens.push(part.to_string());
    }
    tokens.iter().any(|token| {
        let token = token.trim();
        if token.is_empty() {
            return false;
        }
        token == &stem || (token.len() >= 3 && (stem.contains(token) || token.contains(&stem)))
    })
}

/// 由 AUMID 推导一个可读的兜底应用名（应用未提供 DisplayName 时使用）。
pub fn display_name_from_aumid(aumid: &str) -> String {
    let package = aumid.split('!').next().unwrap_or("");
    let package_base = package.split('_').next().unwrap_or("");
    let last = package_base.rsplit('.').next().unwrap_or(package_base);
    let mut chars = last.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/// 新通知列表按创建时间倒序（新在前），同时间按 id 倒序。
pub fn sort_notifications(items: &mut [NotificationItem]) {
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
}

fn access_label(status: i32) -> &'static str {
    match status {
        1 => "allowed", // Allowed
        2 => "denied",  // Denied
        _ => "unspecified",
    }
}

// ───────────────────────────── Windows 实现 ─────────────────────────────

#[cfg(windows)]
mod platform {
    use super::*;
    use windows::core::{BOOL, PCWSTR};
    use windows::ApplicationModel::AppInfo;
    use windows::UI::Notifications::Management::{
        UserNotificationListener, UserNotificationListenerAccessStatus,
    };
    use windows::UI::Notifications::{
        KnownNotificationBindings, NotificationKinds, UserNotification,
        UserNotificationChangedEventArgs,
    };
    use windows::UI::Shell::FocusSessionManager;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_LOCAL_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Shell::{
        IApplicationActivationManager, ShellExecuteW, SHQueryUserNotificationState,
        ApplicationActivationManager, ACTIVATEOPTIONS,
    };
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
        RRF_RT_REG_BINARY, RRF_RT_REG_DWORD,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextLengthW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOWNORMAL,
    };
    use std::os::windows::io::{FromRawHandle, OwnedHandle};

    /// 命令线程的 MTA 公寓守卫：已由他处初始化时（RPC_E_CHANGED_MODE / S_FALSE）不重复反初始化。
    pub struct MtaGuard {
        owned: bool,
    }

    impl MtaGuard {
        pub fn new() -> Self {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                let owned = hr.is_ok();
                // S_FALSE 表示本线程已初始化（引用计数 +1），同样需要配对 CoUninitialize。
                Self { owned }
            }
        }
    }

    impl Drop for MtaGuard {
        fn drop(&mut self) {
            if self.owned {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn listener() -> Result<UserNotificationListener, String> {
        UserNotificationListener::Current().map_err(|e| format!("通知监听器不可用：{e}"))
    }

    fn collect_texts(n: &UserNotification) -> Vec<String> {
        let mut out = Vec::new();
        let Ok(notification) = n.Notification() else { return out; };
        let Ok(visual) = notification.Visual() else { return out; };
        let Ok(binding_name) = KnownNotificationBindings::ToastGeneric() else { return out; };
        let Ok(binding) = visual.GetBinding(&binding_name) else { return out; };
        let Ok(elements) = binding.GetTextElements() else { return out; };
        let count = elements.Size().unwrap_or(0);
        for i in 0..count {
            if let Ok(el) = elements.GetAt(i) {
                if let Ok(text) = el.Text() {
                    out.push(text.to_string_lossy());
                }
            }
        }
        out
    }

    fn app_identity(n: &UserNotification) -> (String, String) {
        let Ok(info): Result<AppInfo, _> = n.AppInfo() else {
            return (String::new(), String::new());
        };
        let aumid = info.AppUserModelId().map(|h| h.to_string_lossy()).unwrap_or_default();
        let mut name = String::new();
        if let Ok(display) = info.DisplayInfo() {
            if let Ok(text) = display.DisplayName() {
                name = text.to_string_lossy();
            }
        }
        (aumid, name)
    }

    fn map_notification(n: &UserNotification) -> Option<NotificationItem> {
        let id = n.Id().ok()?;
        let created_at = n
            .CreationTime()
            .map(|t| filetime_to_unix_ms(t.UniversalTime))
            .unwrap_or(0);
        let (app_id, mut app_name) = app_identity(n);
        let mut app_name = std::mem::take(&mut app_name);
        if app_name.trim().is_empty() {
            app_name = display_name_from_aumid(&app_id);
        }
        let texts = collect_texts(n);
        let (mut title, body) = split_title_body(&texts);
        if title.is_empty() {
            title = if !app_name.is_empty() { app_name.clone() } else { "新通知".into() };
        }
        Some(NotificationItem {
            id,
            app_id,
            app_name,
            title,
            body,
            created_at,
        })
    }

    fn access_of(listener: &UserNotificationListener) -> String {
        match listener.GetAccessStatus() {
            Ok(status) => access_label(status.0).to_string(),
            Err(_) => "unavailable".into(),
        }
    }

    /// 首次读取权限为 Unspecified 时尝试向系统申请一次。
    fn ensure_access(listener: &UserNotificationListener) -> String {
        let status = listener.GetAccessStatus();
        match status {
            Ok(s) if s == UserNotificationListenerAccessStatus::Unspecified => {
                if let Ok(op) = listener.RequestAccessAsync() {
                    let _ = op.join();
                }
                access_of(listener)
            }
            Ok(_) => access_of(listener),
            Err(_) => "unavailable".into(),
        }
    }

    fn poll_items(listener: &UserNotificationListener) -> Result<Vec<NotificationItem>, String> {
        let op = listener
            .GetNotificationsAsync(NotificationKinds::Toast)
            .map_err(|e| format!("读取通知列表失败：{e}"))?;
        let list = op.join().map_err(|e| format!("等待通知列表失败：{e}"))?;
        let count = list.Size().unwrap_or(0);
        let mut items = Vec::with_capacity(count as usize);
        for i in 0..count {
            if let Ok(n) = list.GetAt(i) {
                if let Some(item) = map_notification(&n) {
                    items.push(item);
                }
            }
        }
        sort_notifications(&mut items);
        Ok(items)
    }

    fn reg_read_dword(subkey: &str, value: &str) -> Option<u32> {
        let mut data: u32 = 0;
        let mut len: u32 = 4;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &windows::core::HSTRING::from(subkey),
                &windows::core::HSTRING::from(value),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut data as *mut u32 as *mut std::ffi::c_void),
                Some(&mut len),
            )
        };
        if status.0 == 0 && len >= 4 {
            Some(data)
        } else {
            None
        }
    }

    fn reg_read_binary(subkey: &str, value: &str) -> Option<Vec<u8>> {
        let sub = windows::core::HSTRING::from(subkey);
        let val = windows::core::HSTRING::from(value);
        let mut len: u32 = 0;
        let query = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &sub,
                &val,
                RRF_RT_REG_BINARY,
                None,
                None,
                Some(&mut len),
            )
        };
        if query.0 != 0 || len == 0 || len > 64 * 1024 {
            return None;
        }
        let mut buf = vec![0u8; len as usize];
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &sub,
                &val,
                RRF_RT_REG_BINARY,
                None,
                Some(buf.as_mut_ptr() as *mut std::ffi::c_void),
                Some(&mut len),
            )
        };
        if status.0 == 0 {
            buf.truncate(len as usize);
            Some(buf)
        } else {
            None
        }
    }

    /// Win11 CloudStore：读取当前生效的勿扰配置（`...$windows.data.donotdisturb.quiethourssettings`）。
    /// 通过枚举 `Current` 下的子键匹配后缀，避免硬编码系统 GUID；读取失败返回 `None`。
    fn cloud_quiet_profile_active() -> Option<bool> {
        const BASE: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current";
        const SUFFIX: &str = "$windows.data.donotdisturb.quiethourssettings";
        let mut root = HKEY::default();
        let base = windows::core::HSTRING::from(BASE);
        if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, &base, Some(0), KEY_READ, &mut root) }.is_err() {
            return None;
        }
        let mut found: Option<String> = None;
        let mut index: u32 = 0;
        loop {
            let mut buf = [0u16; 256];
            let mut len = buf.len() as u32;
            let res = unsafe {
                RegEnumKeyExW(root, index, Some(windows::core::PWSTR(buf.as_mut_ptr())), &mut len, None, None, None, None)
            };
            if res.0 != 0 {
                break;
            }
            index += 1;
            let name = String::from_utf16_lossy(&buf[..len as usize]);
            if name.ends_with(SUFFIX) {
                found = Some(name);
                break;
            }
        }
        let _ = unsafe { RegCloseKey(root) };
        let parent = found?;
        let data_key = format!("{BASE}\\{parent}\\windows.data.donotdisturb.quiethourssettings");
        let blob = reg_read_binary(&data_key, "Data")?;
        let profile = quiet_profile_from_cloud_blob(&blob)?;
        Some(is_dnd_profile_name(&profile))
    }

    /// 勿扰联合检测：FocusSessionManager（Win11 勿扰/专注开关）+ SHQueryUserNotificationState
    /// + Win10 QuietHours 注册表 + Win11 CloudStore 生效勿扰配置，任一命中即返回 true。
    pub fn query_dnd() -> DndStatus {
        let focus_active = FocusSessionManager::GetDefault()
            .ok()
            .and_then(|manager| {
                if FocusSessionManager::IsSupported().unwrap_or(true) {
                    manager.IsFocusActive().ok()
                } else {
                    None
                }
            });
        let quiet_state = unsafe { SHQueryUserNotificationState() }.ok().map(|s| s.0);
        let legacy_quiet = reg_read_dword(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\QuietHours",
            "Enabled",
        );
        let cloud_active = cloud_quiet_profile_active();
        let raw_active = is_dnd_active(focus_active, quiet_state, legacy_quiet, cloud_active);
        // 若当前勿扰是由「系统通知独占」自动开启且用户原本非勿扰态，避免 UI 误判为用户手动开启勿扰。
        let active = if crate::takeover::should_mask_system_dnd() {
            false
        } else {
            raw_active
        };
        DndStatus {
            active,
            supported: dnd_supported(focus_active, quiet_state, legacy_quiet, cloud_active),
        }
    }

    /// 读取 `wpndatabase.db` 与 `wpndatabase.db-wal` 文件句柄时间戳，未变化时跳过跨进程 WinRT RPC。
    fn read_wpn_file_stamp() -> Option<WpnFileStamp> {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_ALL: u32 = 0x1 | 0x2 | 0x4;
        let read_meta = |p: &std::path::Path| -> Option<(u64, u128)> {
            let file = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_ALL)
                .open(p)
                .ok()?;
            let meta = file.metadata().ok()?;
            let mtime_ns = meta
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            Some((meta.len(), mtime_ns))
        };
        let local = std::env::var_os("LOCALAPPDATA")?;
        let db = PathBuf::from(local)
            .join("Microsoft")
            .join("Windows")
            .join("Notifications")
            .join("wpndatabase.db");
        let db_stamp = read_meta(&db)?;
        let wal_stamp = read_meta(&db.with_extension("db-wal"));
        Some((db_stamp, wal_stamp))
    }

    fn process_image_path(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let _owned = OwnedHandle::from_raw_handle(process.0);
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .ok()?;
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        }
    }

    struct FindCtx<'a> {
        aumid: &'a str,
        app_name: &'a str,
        found: Option<isize>,
    }

    unsafe extern "system" fn find_window_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        if GetWindowTextLengthW(hwnd) <= 0 {
            return BOOL(1);
        }
        let ctx = &mut *(lparam.0 as *mut FindCtx);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == std::process::id() {
            return BOOL(1);
        }
        let Some(path) = process_image_path(pid) else { return BOOL(1); };
        let stem = std::path::Path::new(&path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let name = ctx.app_name.trim();
        let matched = aumid_matches_exe(ctx.aumid, &path)
            || (!name.is_empty()
                && (stem.eq_ignore_ascii_case(name) || stem.replace(' ', "").eq_ignore_ascii_case(&name.replace(' ', ""))));
        if matched {
            ctx.found = Some(hwnd.0 as isize);
            return BOOL(0);
        }
        BOOL(1)
    }

    fn focus_running_window(aumid: &str, app_name: &str) -> bool {
        let mut ctx = FindCtx { aumid, app_name, found: None };
        unsafe {
            let _ = EnumWindows(Some(find_window_cb), LPARAM(&mut ctx as *mut FindCtx as isize));
            if let Some(raw) = ctx.found {
                let hwnd = HWND(raw as *mut core::ffi::c_void);
                if IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                }
                let _ = SetForegroundWindow(hwnd);
                return true;
            }
        }
        false
    }

    fn activate_via_aumid(aumid: &str) -> bool {
        let aumid = aumid.trim();
        if aumid.is_empty() {
            return false;
        }
        let wide: Vec<u16> = aumid.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let manager: Result<IApplicationActivationManager, _> =
                CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER);
            let Ok(manager) = manager else { return false; };
            manager
                .ActivateApplication(PCWSTR(wide.as_ptr()), PCWSTR::null(), ACTIVATEOPTIONS(0))
                .is_ok()
        }
    }

    /// 唤起通知所属应用：AUMID 激活 → 运行中窗口 → `shell:AppsFolder\<AUMID>` 启动。
    pub fn activate_app(aumid: &str, app_name: &str) -> Result<(), String> {
        let _com = MtaGuard::new();
        if activate_via_aumid(aumid) {
            return Ok(());
        }
        if focus_running_window(aumid, app_name) {
            return Ok(());
        }
        if !aumid.trim().is_empty() {
            let target = format!("shell:AppsFolder\\{}", aumid.trim());
            if crate::launcher::launch(&target).is_ok() {
                return Ok(());
            }
        }
        if focus_running_window("", app_name) {
            return Ok(());
        }
        Err(format!("无法唤起应用：{}", if !app_name.trim().is_empty() { app_name } else { aumid }))
    }

    /// 打开指定的 Windows `ms-settings:` 系统设置页面（ShellExecuteW + explorer 兜底）。
    pub fn open_ms_settings_uri(uri: &str) -> Result<(), String> {
        let wide_uri = windows::core::HSTRING::from(uri);
        unsafe {
            let result = ShellExecuteW(
                None,
                windows::core::w!("open"),
                &wide_uri,
                windows::core::w!(""),
                windows::core::w!(""),
                SW_SHOWNORMAL,
            );
            if result.0 as isize > 32 {
                return Ok(());
            }
        }
        let mut cmd = crate::exec::command(std::path::Path::new("explorer.exe"));
        cmd.arg(uri);
        cmd.spawn().map_err(|e| format!("打开系统设置失败：{e}"))?;
        Ok(())
    }

    pub fn open_settings() -> Result<(), String> {
        open_ms_settings_uri("ms-settings:privacy-notifications")
    }

    pub fn open_dnd_settings() -> Result<(), String> {
        open_ms_settings_uri("ms-settings:quiethours")
    }

    /// Windows 系统通知移除/清空同步结果。
    pub struct SystemSyncOutcome {
        pub synced: bool,
        pub warning: Option<String>,
    }

    fn poll_live_ids(listener: &UserNotificationListener) -> Result<Vec<u32>, String> {
        let op = listener
            .GetNotificationsAsync(NotificationKinds::Toast)
            .map_err(|e| format!("读取通知 ID 列表失败：{e}"))?;
        let list = op.join().map_err(|e| format!("等待通知 ID 列表失败：{e}"))?;
        let count = list.Size().unwrap_or(0);
        let mut ids = Vec::with_capacity(count as usize);
        for i in 0..count {
            if let Ok(n) = list.GetAt(i) {
                if let Ok(id) = n.Id() {
                    ids.push(id);
                }
            }
        }
        Ok(ids)
    }

    fn check_live_exists(listener: &UserNotificationListener, id: u32) -> Option<bool> {
        poll_live_ids(listener).ok().map(|ids| ids.contains(&id))
    }

    /// 同步从 Windows 通知中心移除单条通知并做复核（不依赖当前快照 source 是否为 winrt）。
    pub fn sync_remove_notification(id: u32) -> SystemSyncOutcome {
        let _com = MtaGuard::new();
        let listener = match listener() {
            Ok(l) => l,
            Err(err) => {
                crate::log_warn!("初始化 UserNotificationListener 失败（id={id}）：{err}");
                return SystemSyncOutcome {
                    synced: false,
                    warning: build_sync_warning("从岛内隐藏", "unavailable", 1, Some(&err)),
                };
            }
        };
        let mut access = access_of(&listener);
        if access == "unspecified" {
            access = ensure_access(&listener);
        }
        if access != "allowed" {
            crate::log_warn!("清除系统通知（id={id}）时权限未授权：access={access}");
            return SystemSyncOutcome {
                synced: false,
                warning: build_sync_warning("从岛内隐藏", &access, 1, None),
            };
        }

        let mut last_err: Option<String> = None;
        if let Err(e) = listener.RemoveNotification(id) {
            let msg = format!("{e}");
            crate::log_warn!("WinRT RemoveNotification({id}) 失败：{msg}");
            last_err = Some(msg);
        }

        // 校验 Windows 通知中心中是否真实移除；若仍存在则短等后重试一次。
        let mut still_exists = check_live_exists(&listener, id).unwrap_or(false);
        if still_exists {
            std::thread::sleep(Duration::from_millis(45));
            if let Err(e) = listener.RemoveNotification(id) {
                let msg = format!("{e}");
                crate::log_warn!("WinRT RemoveNotification({id}) 重试失败：{msg}");
                last_err = Some(msg);
            }
            still_exists = check_live_exists(&listener, id).unwrap_or(false);
        }

        if still_exists {
            crate::log_warn!("WinRT RemoveNotification({id}) 后系统通知仍然存在");
            return SystemSyncOutcome {
                synced: false,
                warning: build_sync_warning("从岛内隐藏", "allowed", 1, last_err.as_deref()),
            };
        }
        if let Some(err) = last_err {
            // 若接口报错但系统已不存在该 ID，则按已消失处理并仅留日志。
            crate::log_warn!("RemoveNotification({id}) 曾返回错误但复核已不存在：{err}");
        }
        SystemSyncOutcome {
            synced: true,
            warning: None,
        }
    }

    /// 同步清空 Windows 通知中心全部通知：先逐条 `RemoveNotification(id)` 再 `ClearNotifications()`，并复核残留。
    pub fn sync_clear_all(known_ids: &[u32]) -> SystemSyncOutcome {
        let _com = MtaGuard::new();
        let listener = match listener() {
            Ok(l) => l,
            Err(err) => {
                crate::log_warn!("初始化 UserNotificationListener 失败（清空通知）：{err}");
                return SystemSyncOutcome {
                    synced: false,
                    warning: build_sync_warning("清空岛内列表", "unavailable", known_ids.len().max(1), Some(&err)),
                };
            }
        };
        let mut access = access_of(&listener);
        if access == "unspecified" {
            access = ensure_access(&listener);
        }
        if access != "allowed" {
            crate::log_warn!("清空系统通知时权限未授权：access={access}");
            return SystemSyncOutcome {
                synced: false,
                warning: build_sync_warning("清空岛内列表", &access, known_ids.len().max(1), None),
            };
        }

        let live_ids = poll_live_ids(&listener).unwrap_or_default();
        let targets = merge_clear_target_ids(&live_ids, known_ids);
        let target_set: std::collections::HashSet<u32> = targets.iter().copied().collect();
        let mut last_err: Option<String> = None;

        // 对非打包 Win32 进程实测逐条 RemoveNotification 最可靠，优先逐条移除。
        for id in &targets {
            if let Err(e) = listener.RemoveNotification(*id) {
                let msg = format!("{e}");
                crate::log_warn!("WinRT RemoveNotification({id}) 批量清除失败：{msg}");
                last_err = Some(msg);
            }
        }
        if let Err(e) = listener.ClearNotifications() {
            let msg = format!("{e}");
            crate::log_warn!("WinRT ClearNotifications() 失败：{msg}");
            last_err = Some(msg);
        }

        let mut remaining: Vec<u32> = poll_live_ids(&listener)
            .unwrap_or_default()
            .into_iter()
            .filter(|id| target_set.contains(id))
            .collect();
        if !remaining.is_empty() {
            std::thread::sleep(Duration::from_millis(50));
            for id in &remaining {
                if let Err(e) = listener.RemoveNotification(*id) {
                    let msg = format!("{e}");
                    crate::log_warn!("WinRT RemoveNotification({id}) 残留重试失败：{msg}");
                    last_err = Some(msg);
                }
            }
            remaining = poll_live_ids(&listener)
                .unwrap_or_default()
                .into_iter()
                .filter(|id| target_set.contains(id))
                .collect();
        }

        if !remaining.is_empty() {
            crate::log_warn!("清空系统通知后仍有 {} 条残留：{:?}", remaining.len(), remaining);
            return SystemSyncOutcome {
                synced: false,
                warning: build_sync_warning("清空岛内列表", "allowed", remaining.len(), last_err.as_deref()),
            };
        }
        SystemSyncOutcome {
            synced: true,
            warning: None,
        }
    }

    pub fn read_snapshot_now(state: &NotificationsState, force_wpn: bool) -> Result<NotificationsSnapshot, String> {
        let _com = MtaGuard::new();
        let dnd = query_dnd();
        match listener() {
            Ok(l) => {
                let mut access = access_of(&l);
                if access == "unspecified" {
                    access = ensure_access(&l);
                }
                if access == "allowed" {
                    let items = state.filter_dismissed(poll_items(&l)?);
                    return Ok(NotificationsSnapshot {
                        access,
                        source: "winrt".into(),
                        dnd: dnd.active,
                        dnd_supported: dnd.supported,
                        items,
                        last_sync_warning: None,
                    });
                }
                let (source, items) = state.read_fallback(force_wpn);
                Ok(NotificationsSnapshot {
                    access,
                    source,
                    dnd: dnd.active,
                    dnd_supported: dnd.supported,
                    items,
                    last_sync_warning: None,
                })
            }
            Err(_) => {
                let (source, items) = state.read_fallback(force_wpn);
                Ok(NotificationsSnapshot {
                    access: "unavailable".into(),
                    source,
                    dnd: dnd.active,
                    dnd_supported: dnd.supported,
                    items,
                    last_sync_warning: None,
                })
            }
        }
    }

    pub fn request_access(state: &NotificationsState) -> Result<NotificationsSnapshot, String> {
        let _com = MtaGuard::new();
        let listener = listener()?;
        let _ = ensure_access(&listener);
        let access = access_of(&listener);
        let dnd = query_dnd();
        if access == "allowed" {
            let items = state.filter_dismissed(poll_items(&listener).unwrap_or_default());
            return Ok(NotificationsSnapshot {
                access,
                source: "winrt".into(),
                dnd: dnd.active,
                dnd_supported: dnd.supported,
                items,
                last_sync_warning: None,
            });
        }
        let (source, items) = state.read_fallback(true);
        Ok(NotificationsSnapshot {
            access,
            source,
            dnd: dnd.active,
            dnd_supported: dnd.supported,
            items,
            last_sync_warning: None,
        })
    }

    /// 监听线程主循环：订阅 `NotificationChanged` 0ms 即时唤醒 + 15s 低频防漏兜底；
    /// 当 WinRT 事件订阅未就绪或回退 `wpndatabase.db` 通道时自动采用 3s 轮询。
    pub fn run_watcher(app: tauri::AppHandle) {
        use tauri::Manager;

        let _com = MtaGuard::new();
        if app.try_state::<NotificationsState>().is_some_and(|s| s.qa_mode) {
            return;
        }
        let listener = match listener() {
            Ok(l) => Some(l),
            Err(error) => {
                crate::log_warn!("{error}");
                None
            }
        };
        if let Some(ref l) = listener {
            let _ = ensure_access(l);
        }

        let wake = app.state::<NotificationsState>().wake.clone();
        let token = listener.as_ref().and_then(|l| {
            let wake_handler = wake.clone();
            let handler = windows::Foundation::TypedEventHandler::<
                UserNotificationListener,
                UserNotificationChangedEventArgs,
            >::new(move |_sender, _args| {
                let (lock, cv) = &*wake_handler;
                if let Ok(mut dirty) = lock.lock() {
                    *dirty = true;
                }
                cv.notify_all();
                Ok(())
            });
            l.NotificationChanged(&handler).ok()
        });

        let mut last_wpn_stamp: Option<WpnFileStamp> = None;
        let mut force_poll = true;
        'watch: loop {
            let app_state = app.try_state::<crate::AppState>();
            let (still_running, notifications_enabled) = match app_state.as_ref() {
                Some(s) => (
                    s.running.load(Ordering::Relaxed),
                    s.ui.read(|ui| ui.enable_system_notifications),
                ),
                None => (true, true),
            };
            if !still_running {
                break 'watch;
            }
            let state = app.state::<NotificationsState>();
            if !notifications_enabled {
                // 系统通知监听关闭时休眠降载：不轮询、不广播；重新打开开关时通过 notify_watcher 即时唤醒。
                state.primed.store(false, Ordering::Relaxed);
                last_wpn_stamp = None;
                force_poll = true;
                let wait_ms = select_watcher_poll_ms(false, token.is_some(), "");
                let (lock, cv) = &*wake;
                let mut dirty = lock.lock().unwrap_or_else(|e| e.into_inner());
                if !*dirty {
                    let (guard, _) = cv
                        .wait_timeout(dirty, Duration::from_millis(wait_ms))
                        .unwrap_or_else(|e| e.into_inner());
                    dirty = guard;
                }
                *dirty = false;
                continue;
            }

            let dnd = query_dnd();
            let primed = state.primed.load(Ordering::Relaxed);
            let current_stamp = read_wpn_file_stamp();
            if !should_poll_wpn_rpc(last_wpn_stamp, current_stamp, force_poll, primed) {
                // 文件戳未变：跳过跨进程 WinRT RPC，仅在勿扰状态变化时同步快照。
                let prev_snap = state.snapshot();
                if prev_snap.dnd != dnd.active || prev_snap.dnd_supported != dnd.supported {
                    let mut next = prev_snap;
                    next.dnd = dnd.active;
                    next.dnd_supported = dnd.supported;
                    if state.store(next.clone()) {
                        crate::windows::emit_to_existing(
                            &app,
                            &[crate::windows::BAR],
                            NOTIFICATIONS_EVENT,
                            &next,
                        );
                    }
                }
                let wait_ms = select_watcher_poll_ms(true, token.is_some(), &state.snapshot().access);
                let (lock, cv) = &*wake;
                let mut dirty = lock.lock().unwrap_or_else(|e| e.into_inner());
                if !*dirty {
                    let (guard, _) = cv
                        .wait_timeout(dirty, Duration::from_millis(wait_ms))
                        .unwrap_or_else(|e| e.into_inner());
                    dirty = guard;
                }
                force_poll = *dirty;
                *dirty = false;
                continue;
            }

            let (access, source, polled) = match listener.as_ref() {
                Some(l) => {
                    let access = access_of(l);
                    if access == "allowed" {
                        match poll_items(l) {
                            Ok(items) => (access, "winrt".to_string(), Ok(items)),
                            Err(err) => {
                                crate::log_warn!("{err}");
                                let (src, fb_items) = state.read_fallback(false);
                                (access, src, Ok(fb_items))
                            }
                        }
                    } else {
                        let (src, fb_items) = state.read_fallback(false);
                        (access, src, Ok(fb_items))
                    }
                }
                None => {
                    let (src, fb_items) = state.read_fallback(false);
                    ("unavailable".to_string(), src, Ok(fb_items))
                }
            };
            last_wpn_stamp = current_stamp;
            let wait_ms = select_watcher_poll_ms(true, token.is_some(), &access);

            match polled {
                Ok(items) => {
                    let primed = state.primed.load(Ordering::Relaxed);
                    let raw_next = NotificationsSnapshot {
                        access,
                        source,
                        dnd: dnd.active,
                        dnd_supported: dnd.supported,
                        items,
                        last_sync_warning: None,
                    };
                    // 原子过滤已清除集合与 `gone` 防回魂集合并比较更新。
                    let (next, mut added, changed) = state.apply_polled_snapshot(raw_next);
                    if changed {
                        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], NOTIFICATIONS_EVENT, &next);
                    }
                    if primed && !added.is_empty() {
                        added.sort_by_key(|item| item.created_at);
                        if let Some(newest) = added.pop() {
                            crate::windows::emit_to_existing(&app, &[crate::windows::BAR], NOTIFICATION_TOAST_EVENT, &newest);
                            if crate::takeover::is_notifications_exclusive_active() {
                                crate::windows::emit_to_existing(
                                    &app,
                                    &[crate::windows::BAR],
                                    crate::takeover::TAKEOVER_NOTIFICATION_RECEIVED_EVENT,
                                    &newest,
                                );
                            }
                        }
                    }
                    if !primed {
                        state.primed.store(true, Ordering::Relaxed);
                    }
                }
                Err(error) => {
                    let _: String = error;
                }
            }

            // 等待事件唤醒或防漏兜底超时。
            let (lock, cv) = &*wake;
            let mut dirty = lock.lock().unwrap_or_else(|e| e.into_inner());
            if !*dirty {
                let (guard, _) = cv
                    .wait_timeout(dirty, Duration::from_millis(wait_ms))
                    .unwrap_or_else(|e| e.into_inner());
                dirty = guard;
            }
            force_poll = *dirty;
            *dirty = false;
        }
        if let (Some(l), Some(token)) = (listener.as_ref(), token) {
            let _ = l.RemoveNotificationChanged(token);
        }
    }
}

/// 唤醒后台通知监听线程（供通知监听开关变更等入口调用）。
pub fn notify_watcher(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(state) = app.try_state::<NotificationsState>() {
        state.wake_watcher();
    }
}

// ───────────────────────────── 后台监听入口 ─────────────────────────────

/// 启动通知监听线程（只启动一次）。
pub fn start_watcher(app: tauri::AppHandle) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::Builder::new()
        .name("notifications-watch".into())
        .spawn(move || {
            #[cfg(windows)]
            platform::run_watcher(app);
            #[cfg(not(windows))]
            {
                let _ = app;
            }
        })
        .ok();
}

// ───────────────────────────── Tauri 命令 ─────────────────────────────

#[tauri::command(async)]
pub fn get_notifications(state: tauri::State<'_, NotificationsState>) -> NotificationsSnapshot {
    state.snapshot()
}

#[tauri::command(async)]
pub fn get_dnd_status() -> DndStatus {
    #[cfg(windows)]
    {
        platform::query_dnd()
    }
    #[cfg(not(windows))]
    {
        DndStatus { active: false, supported: false }
    }
}

/// 点击通知气泡或抽屉卡片：唤起对应应用，并从系统通知中心或本地记录移除该通知。
#[tauri::command(async)]
pub fn open_notification(
    app: tauri::AppHandle,
    state: tauri::State<'_, NotificationsState>,
    id: u32,
) -> Result<(), String> {
    let current = state.snapshot();
    let item = current.items.into_iter().find(|item| item.id == id);
    let (aumid, app_name) = item
        .map(|item| (item.app_id, item.app_name))
        .ok_or_else(|| "通知已不存在".to_string())?;
    if !is_safe_aumid(&aumid) {
        return Err("通知应用标识无效，已取消打开".into());
    }
    #[cfg(windows)]
    {
        let _com = platform::MtaGuard::new();
        // 仅当应用成功唤起后才移除通知；失败则保留通知并返回错误。
        platform::activate_app(&aumid, &app_name)?;
        // 无论当前快照来源是 winrt 还是 wpndb，均尝试同步清除 Windows 系统通知。
        let outcome = platform::sync_remove_notification(id);
        if !outcome.synced {
            if let Some(ref warn) = outcome.warning {
                crate::log_warn!("打开通知后同步移除 Windows 通知失败（id={id}）：{warn}");
            }
        }
        // 无论 WinRT 是否成功移除，均写入本地已清除集合并广播最新快照，防止轮询复生。
        let next = state.dismiss_local(id);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], NOTIFICATIONS_EVENT, &next);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, id, aumid, app_name);
        Err("仅支持 Windows".into())
    }
}

#[tauri::command(async)]
pub fn dismiss_notification(
    app: tauri::AppHandle,
    state: tauri::State<'_, NotificationsState>,
    id: u32,
) -> Result<NotificationsSnapshot, String> {
    #[cfg(windows)]
    {
        // 不再按 source == "winrt" 门控：wpndb 与 WinRT 的通知 ID 一致，统一尝试真正移除 Windows 通知。
        let outcome = platform::sync_remove_notification(id);
        let mut next = state.dismiss_local(id);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], NOTIFICATIONS_EVENT, &next);
        next.last_sync_warning = outcome.warning;
        Ok(next)
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, &state, id);
        Err("仅支持 Windows".into())
    }
}

#[tauri::command(async)]
pub fn clear_notifications(
    app: tauri::AppHandle,
    state: tauri::State<'_, NotificationsState>,
) -> Result<NotificationsSnapshot, String> {
    #[cfg(windows)]
    {
        let current = state.snapshot();
        let known_ids: Vec<u32> = current.items.iter().map(|i| i.id).collect();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        // 不再按 source == "winrt" 门控：逐条 RemoveNotification + ClearNotifications 并复核残留。
        let outcome = platform::sync_clear_all(&known_ids);
        let mut next = state.clear_local(now_ms);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], NOTIFICATIONS_EVENT, &next);
        next.last_sync_warning = outcome.warning;
        Ok(next)
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, &state);
        Err("仅支持 Windows".into())
    }
}

/// 权限非 Allowed 时尝试向系统申请一次通知访问权限，并返回最新快照。
#[tauri::command(async)]
pub fn request_notification_access(
    app: tauri::AppHandle,
    state: tauri::State<'_, NotificationsState>,
) -> Result<NotificationsSnapshot, String> {
    #[cfg(windows)]
    {
        if state.qa_mode {
            return Ok(state.snapshot());
        }
        let snapshot = platform::request_access(&state)?;
        if state.store(snapshot.clone()) {
            crate::windows::emit_to_existing(&app, &[crate::windows::BAR], NOTIFICATIONS_EVENT, &snapshot);
        }
        Ok(snapshot)
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, &state);
        Err("仅支持 Windows".into())
    }
}

/// 一键打开系统通知隐私授权设置页（`ms-settings:privacy-notifications`）。
#[tauri::command(async)]
pub fn open_notification_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        platform::open_settings()
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".into())
    }
}

/// 一键打开系统勿扰/专注设置页（`ms-settings:quiethours`）。
#[tauri::command(async)]
pub fn open_dnd_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        platform::open_dnd_settings()
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".into())
    }
}

/// 同步读取一次最新快照（勿扰状态变化或用户切入通知页后前端可主动刷新）。
#[tauri::command(async)]
pub fn refresh_notifications(
    app: tauri::AppHandle,
    state: tauri::State<'_, NotificationsState>,
) -> Result<NotificationsSnapshot, String> {
    #[cfg(windows)]
    {
        if state.qa_mode {
            return Ok(state.snapshot());
        }
        let snapshot = platform::read_snapshot_now(&state, true)?;
        if state.store(snapshot.clone()) {
            crate::windows::emit_to_existing(&app, &[crate::windows::BAR], NOTIFICATIONS_EVENT, &snapshot);
        }
        Ok(snapshot)
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, &state);
        Err("仅支持 Windows".into())
    }
}

// ───────────────────────────── 单元测试 ─────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_text_strips_zero_width_and_collapses_spaces() {
        let raw = "\u{200C} 微信\u{200B} 新消息\n\n  来自：张三\u{FEFF}  ";
        assert_eq!(clean_notification_text(raw), "微信 新消息 来自：张三");
        assert_eq!(clean_notification_text("  \u{200B}\u{200C}  "), "");
    }

    #[test]
    fn split_title_body_takes_first_non_empty_as_title() {
        let texts = vec![
            " \u{200C} ".to_string(),
            "Orca".to_string(),
            "任务已完成\n请查看".to_string(),
            "第二条".to_string(),
        ];
        let (title, body) = split_title_body(&texts);
        assert_eq!(title, "Orca");
        assert_eq!(body, "任务已完成 请查看 第二条");
        let (t2, b2) = split_title_body(&[]);
        assert_eq!((t2.as_str(), b2.as_str()), ("", ""));
    }

    #[test]
    fn filetime_conversion() {
        // 2024-01-01T00:00:00Z = 1704067200000 ms；其 100ns 计数 = (ms + 11644473600000) * 10000
        let universal = (1_704_067_200_000i64 + 11_644_473_600_000) * 10_000;
        assert_eq!(filetime_to_unix_ms(universal), 1_704_067_200_000);
        assert_eq!(filetime_to_unix_ms(0), 0);
        assert_eq!(filetime_to_unix_ms(-5), 0);
    }

    #[test]
    fn aumid_matching() {
        assert!(aumid_matches_exe("com.stablyai.orca", r"C:\Program Files\Orca\Orca.exe"));
        assert!(aumid_matches_exe("magpie", r"C:\Tools\magpie.exe"));
        assert!(aumid_matches_exe(
            "Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows",
            r"C:\Program Files\WindowsApps\Microsoft.OutlookForWindows\olk.exe"
        ) || aumid_matches_exe("Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows", r"C:\x\Microsoft.OutlookForWindows.exe"));
        assert!(!aumid_matches_exe("com.tencent.wechat", r"C:\x\notepad.exe"));
        assert!(!aumid_matches_exe("", r"C:\x\notepad.exe"));
    }

    #[test]
    fn display_name_fallback() {
        assert_eq!(display_name_from_aumid("com.stablyai.orca"), "Orca");
        assert_eq!(display_name_from_aumid("Microsoft.OutlookForWindows_8wekyb3d8bbwe!App"), "OutlookForWindows");
        assert_eq!(display_name_from_aumid("magpie"), "Magpie");
        assert_eq!(display_name_from_aumid(""), "");
    }

    #[test]
    fn sort_notifications_newest_first() {
        let mut items = vec![
            NotificationItem { id: 1, app_id: String::new(), app_name: String::new(), title: String::new(), body: String::new(), created_at: 100 },
            NotificationItem { id: 2, app_id: String::new(), app_name: String::new(), title: String::new(), body: String::new(), created_at: 300 },
            NotificationItem { id: 3, app_id: String::new(), app_name: String::new(), title: String::new(), body: String::new(), created_at: 200 },
        ];
        sort_notifications(&mut items);
        assert_eq!(items.iter().map(|i| i.id).collect::<Vec<_>>(), vec![2, 3, 1]);
    }

    #[test]
    fn access_and_dnd_labels() {
        assert_eq!(access_label(1), "allowed");
        assert_eq!(access_label(2), "denied");
        assert_eq!(access_label(0), "unspecified");
        assert!(is_dnd_from_quiet_state(6));
        assert!(!is_dnd_from_quiet_state(5));
    }

    #[test]
    fn snapshot_serializes_camel_case() {
        let item = NotificationItem { id: 7, app_id: "a.b".into(), app_name: "Ab".into(), title: "T".into(), body: "".into(), created_at: 42 };
        let snapshot = NotificationsSnapshot {
            access: "allowed".into(),
            source: "winrt".into(),
            dnd: false,
            dnd_supported: true,
            items: vec![item],
            last_sync_warning: None,
        };
        let json = serde_json::to_string(&snapshot).unwrap();
        assert!(json.contains(r#""source":"winrt""#));
        assert!(json.contains(r#""appId":"a.b""#));
        assert!(json.contains(r#""appName":"Ab""#));
        assert!(json.contains(r#""createdAt":42"#));
        assert!(json.contains(r#""dndSupported":true"#));
        assert!(!json.contains("lastSyncWarning"), "无警告时应省略 lastSyncWarning 字段");

        let with_warn = NotificationsSnapshot {
            last_sync_warning: Some("系统未授权".into()),
            ..snapshot
        };
        let warn_json = serde_json::to_string(&with_warn).unwrap();
        assert!(warn_json.contains(r#""lastSyncWarning":"系统未授权""#));
    }

    #[test]
    fn clear_target_merge_and_sync_warning_logic() {
        assert_eq!(merge_clear_target_ids(&[3, 1, 2], &[2, 4, 1]), vec![1, 2, 3, 4]);
        assert!(build_sync_warning("清空岛内列表", "allowed", 0, None).is_none());
        let denied = build_sync_warning("清空岛内列表", "denied", 2, None).unwrap();
        assert!(denied.contains("未授予通知访问权限"));
        let remaining = build_sync_warning("从岛内隐藏", "allowed", 1, Some("0x80070005")).unwrap();
        assert!(remaining.contains("1 条") && remaining.contains("0x80070005"));
    }

    #[test]
    fn aumid_safety_validation() {
        assert!(is_safe_aumid("com.stablyai.orca"));
        assert!(is_safe_aumid("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"));
        assert!(!is_safe_aumid(""));
        assert!(!is_safe_aumid("   "));
        assert!(!is_safe_aumid("..\\evil"));
        assert!(!is_safe_aumid("apps/evil"));
        assert!(!is_safe_aumid("apps\\evil"));
        assert!(!is_safe_aumid("a..b"));
        assert!(!is_safe_aumid("com.app\n!evil"));
        assert!(!is_safe_aumid("com.app\x00"));
    }

    #[test]
    fn cloud_quiet_profile_parsing() {
        // 真实本机样本（关闭勿扰时生效配置为 Unrestricted）
        let hex = "434201000a0201002a0699a191d4062a2b0e5e43420100c20a01d214284d006900630072006f0073006f00660074002e005100750069006500740048006f00750072007300500072006f00660069006c0065002e0055006e007200650073007400720069006300740065006400ca280000000000";
        let bytes: Vec<u8> = (0..hex.len() / 2)
            .map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap())
            .collect();
        let profile = quiet_profile_from_cloud_blob(&bytes).expect("应解析出生效配置名");
        assert_eq!(profile, "Unrestricted");
        assert!(!is_dnd_profile_name(&profile));
        assert!(is_dnd_profile_name("PriorityOnly"));
        assert!(is_dnd_profile_name("AlarmsOnly"));
        assert!(!is_dnd_profile_name(""));
        assert_eq!(quiet_profile_from_cloud_blob(&[0u8; 8]), None);
    }

    #[test]
    fn dnd_combined_signals() {
        assert!(!is_dnd_active(Some(false), Some(1), Some(0), Some(false)));
        assert!(!is_dnd_active(None, None, None, None));
        assert!(is_dnd_active(Some(true), Some(1), Some(0), Some(false)));
        assert!(is_dnd_active(Some(false), Some(6), Some(0), Some(false)));
        assert!(is_dnd_active(Some(false), Some(4), Some(1), Some(false)));
        assert!(is_dnd_active(Some(false), Some(2), Some(0), Some(true)));
        // 普通全屏/演示态不误判为勿扰
        assert!(!is_dnd_active(Some(false), Some(2), Some(0), Some(false)));
        assert!(!is_dnd_active(Some(false), Some(4), Some(0), Some(false)));
        assert!(dnd_supported(None, Some(1), None, None));
        assert!(!dnd_supported(None, None, None, None));
    }

    #[test]
    fn winrt_and_wpndb_dismiss_and_clear_survive_repoll_and_restart() {
        let dir = std::env::temp_dir().join(format!("dh-notif-dismiss-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let state = NotificationsState::new(dir.clone(), false);

        let n1 = NotificationItem {
            id: 101,
            app_id: "com.example.a".into(),
            app_name: "AppA".into(),
            title: "消息 1".into(),
            body: "正文 1".into(),
            created_at: 1_000,
        };
        let n2 = NotificationItem {
            id: 102,
            app_id: "com.example.b".into(),
            app_name: "AppB".into(),
            title: "消息 2".into(),
            body: "正文 2".into(),
            created_at: 2_000,
        };
        let n_zero = NotificationItem {
            id: 103,
            app_id: "com.example.c".into(),
            app_name: "AppC".into(),
            title: "无时间消息".into(),
            body: String::new(),
            created_at: 0,
        };
        let n_new = NotificationItem {
            id: 104,
            app_id: "com.example.a".into(),
            app_name: "AppA".into(),
            title: "清除后的新消息".into(),
            body: String::new(),
            created_at: 9_000,
        };

        // 1) 模拟 WinRT 主通道首次轮询收到 3 条通知
        let initial = NotificationsSnapshot {
            access: "allowed".into(),
            source: "winrt".into(),
            dnd: false,
            dnd_supported: true,
            items: vec![n1.clone(), n2.clone(), n_zero.clone()],
            last_sync_warning: None,
        };
        let (applied, _, changed) = state.apply_polled_snapshot(initial.clone());
        assert!(changed);
        assert_eq!(applied.items.len(), 3);

        // 2) 单条清除 101（即使 WinRT RemoveNotification 失败或无效果返回旧列表），重轮询绝不复生
        let after_dismiss = state.dismiss_local(101);
        assert_eq!(
            after_dismiss.items.iter().map(|i| i.id).collect::<Vec<_>>(),
            vec![102, 103]
        );
        let (repolled, added, _) = state.apply_polled_snapshot(initial.clone());
        assert_eq!(
            repolled.items.iter().map(|i| i.id).collect::<Vec<_>>(),
            vec![102, 103]
        );
        assert!(added.is_empty(), "已清除通知不得再次作为新消息弹出");

        // 3) 全部清除（含 created_at == 0 的 103），重轮询绝不复生，仅新到达的 104 允许出现
        let after_clear = state.clear_local(5_000);
        assert!(after_clear.items.is_empty());
        let with_new = NotificationsSnapshot {
            access: "allowed".into(),
            source: "winrt".into(),
            dnd: false,
            dnd_supported: true,
            items: vec![n1.clone(), n2.clone(), n_zero.clone(), n_new.clone()],
            last_sync_warning: None,
        };
        let (repolled_after_clear, added_after_clear, _) = state.apply_polled_snapshot(with_new);
        assert_eq!(
            repolled_after_clear.items.iter().map(|i| i.id).collect::<Vec<_>>(),
            vec![104]
        );
        assert_eq!(
            added_after_clear.iter().map(|i| i.id).collect::<Vec<_>>(),
            vec![104]
        );

        // 4) 模拟程序重启后从磁盘 dismissed-notifications.json 恢复，wpndb 通道同样不复生
        let restarted = NotificationsState::new(dir.clone(), false);
        let wpn_snap = NotificationsSnapshot {
            access: "denied".into(),
            source: "wpndb".into(),
            dnd: false,
            dnd_supported: true,
            items: vec![n1, n2, n_zero, n_new],
            last_sync_warning: None,
        };
        let (restored_snap, _, _) = restarted.apply_polled_snapshot(wpn_snap);
        assert_eq!(
            restored_snap.items.iter().map(|i| i.id).collect::<Vec<_>>(),
            vec![104]
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn qa_mode_dismiss_still_filters_in_memory() {
        let state = NotificationsState::new(PathBuf::new(), true);
        let n1 = NotificationItem {
            id: 201,
            app_id: "qa.app".into(),
            app_name: "QA".into(),
            title: "测试通知".into(),
            body: String::new(),
            created_at: 1_000,
        };
        let snap = NotificationsSnapshot {
            access: "allowed".into(),
            source: "winrt".into(),
            dnd: false,
            dnd_supported: false,
            items: vec![n1.clone()],
            last_sync_warning: None,
        };
        state.apply_polled_snapshot(snap.clone());
        assert!(state.dismiss_local(201).items.is_empty());
        let (repolled, _, _) = state.apply_polled_snapshot(snap);
        assert!(repolled.items.is_empty());
    }

    #[test]
    fn select_watcher_poll_ms_uses_15s_when_event_subscribed_and_3s_on_fallback() {
        // WinRT NotificationChanged 订阅生效且权限为 allowed 时放宽至 15_000ms 防漏兜底
        assert_eq!(select_watcher_poll_ms(true, true, "allowed"), 15_000);
        // 事件订阅未就绪或回退 wpndatabase.db（denied / unspecified / unavailable）时采用 3_000ms 轮询
        assert_eq!(select_watcher_poll_ms(true, false, "allowed"), 3_000);
        assert_eq!(select_watcher_poll_ms(true, true, "denied"), 3_000);
        assert_eq!(select_watcher_poll_ms(true, true, "unavailable"), 3_000);
        assert_eq!(select_watcher_poll_ms(true, false, "unavailable"), 3_000);
        // 关闭系统通知监听时采用 15_000ms 低功耗待机
        assert_eq!(select_watcher_poll_ms(false, true, "allowed"), 15_000);
    }

    #[test]
    fn wpn_file_stamp_gate_skips_unchanged_timeout_polls() {
        let s1: WpnFileStamp = ((1024, 100), Some((64, 101)));
        let s2: WpnFileStamp = ((1024, 100), Some((128, 102)));
        assert!(should_poll_wpn_rpc(None, Some(s1), false, false));
        assert!(should_poll_wpn_rpc(Some(s1), Some(s1), true, true));
        assert!(should_poll_wpn_rpc(Some(s1), None, false, true));
        assert!(!should_poll_wpn_rpc(Some(s1), Some(s1), false, true));
        assert!(should_poll_wpn_rpc(Some(s1), Some(s2), false, true));
    }

    #[test]
    fn gone_ids_block_reappearance_and_release_when_windows_drops_them() {
        let mut gone = std::collections::HashSet::new();
        reconcile_gone_ids(&mut gone, &[1, 2, 3], true);
        assert_eq!(gone, std::collections::HashSet::from([1, 2, 3]));
        reconcile_gone_ids(&mut gone, &[3, 2, 1], false);
        assert_eq!(gone, std::collections::HashSet::from([1, 2, 3]));
        reconcile_gone_ids(&mut gone, &[1, 3, 4], false);
        assert_eq!(gone, std::collections::HashSet::from([1, 3]));
        assert!(!gone.contains(&4));
        reconcile_gone_ids(&mut gone, &[], false);
        assert!(gone.is_empty());
    }
}
