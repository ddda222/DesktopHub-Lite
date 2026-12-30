//! Windows 11 系统通知 `wpndatabase.db` 免安装只读兜底读取通道。
//!
//! - 零第三方 crate 依赖：直接通过 Windows 系统自带的 `winsqlite3.dll` 动态 FFI 读取；
//! - 仅以共享只读方式将 `%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db`
//!   （及存在时的 `-wal` / `-shm`）快照拷贝到应用数据目录下的私有临时目录，
//!   绝不写入 C 盘，也绝不锁死系统 `WpnUserService`；
//! - 结合本地 `dismissed-notifications.json` 支持应用内单条清除与全部清除。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::notifications::{
    display_name_from_aumid, filetime_to_unix_ms, sort_notifications, split_title_body,
    NotificationItem,
};
use crate::storage::write_file_atomic;

const DISMISSED_FILE: &str = "dismissed-notifications.json";
const MAX_DISMISSED_IDS: usize = 500;
const SNAPSHOT_DIR_NAME: &str = ".wpn-snapshot";
const SNAPSHOT_DB_NAME: &str = "wpn-read.db";
const FILETIME_UNIX_EPOCH_OFFSET_MS: i64 = 11_644_473_600_000;

/// 生成稳定通知指纹，兼容 `created_at == 0` 或系统复用数字 ID 的场景，防止已清除通知复生。
pub fn notification_fingerprint(item: &NotificationItem) -> String {
    format!("{}|{}|{}|{}", item.id, item.created_at, item.app_id, item.title)
}

/// 本地已清除记录（同时覆盖 `wpndb` 只读兜底与 WinRT 主通道失败/无效果时的防复生过滤）。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct DismissedStore {
    pub dismissed_ids: Vec<u32>,
    #[serde(default)]
    pub dismissed_fingerprints: Vec<String>,
    pub cleared_before_ms: i64,
}

impl DismissedStore {
    /// 从应用数据目录读取已清除记录；损坏或缺失时安全回退为空集合。
    pub fn load(data_dir: &Path) -> Self {
        let path = data_dir.join(DISMISSED_FILE);
        let Ok(bytes) = fs::read(path) else {
            return Self::default();
        };
        serde_json::from_slice::<Self>(&bytes).unwrap_or_default()
    }

    /// 原子落盘已清除记录至应用数据目录。
    pub fn save(&self, data_dir: &Path) -> Result<(), String> {
        fs::create_dir_all(data_dir).map_err(|e| format!("创建通知记录目录失败：{e}"))?;
        let path = data_dir.join(DISMISSED_FILE);
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| format!("序列化通知记录失败：{e}"))?;
        write_file_atomic(&path, &bytes)
    }

    /// 判断一条通知是否已被本地清除（供单测与内部核验复用）。
    #[cfg(test)]
    pub fn is_dismissed(&self, id: u32, created_at_ms: i64) -> bool {
        if self.cleared_before_ms > 0 && created_at_ms > 0 && created_at_ms <= self.cleared_before_ms
        {
            return true;
        }
        self.dismissed_ids.contains(&id)
    }

    /// 标记单条通知 ID 已清除，并按容量上限裁剪最旧记录。
    pub fn dismiss_id(&mut self, id: u32) {
        self.dismissed_ids.retain(|&existing| existing != id);
        self.dismissed_ids.push(id);
        if self.dismissed_ids.len() > MAX_DISMISSED_IDS {
            let overflow = self.dismissed_ids.len() - MAX_DISMISSED_IDS;
            self.dismissed_ids.drain(0..overflow);
        }
    }

    /// 标记单条通知指纹已清除，并按容量上限裁剪最旧记录。
    pub fn dismiss_fingerprint(&mut self, fp: String) {
        self.dismissed_fingerprints.retain(|existing| existing != &fp);
        self.dismissed_fingerprints.push(fp);
        if self.dismissed_fingerprints.len() > MAX_DISMISSED_IDS {
            let overflow = self.dismissed_fingerprints.len() - MAX_DISMISSED_IDS;
            self.dismissed_fingerprints.drain(0..overflow);
        }
    }

    /// 标记完整通知条目已清除（同时写入 ID 与稳定指纹）。
    pub fn dismiss_item(&mut self, item: &NotificationItem) {
        self.dismiss_id(item.id);
        self.dismiss_fingerprint(notification_fingerprint(item));
    }

    /// 标记全部通知已清除：推进 `cleared_before_ms` 并补齐当前可见 ID（保留供单测复用）。
    #[cfg(test)]
    pub fn clear_all(&mut self, ids: &[u32], cutoff_ms: i64) {
        if cutoff_ms > self.cleared_before_ms {
            self.cleared_before_ms = cutoff_ms;
        }
        for &id in ids {
            self.dismiss_id(id);
        }
    }

    /// 标记全部通知条目已清除（推进时间水位线，同时写入全部 ID 与指纹以覆盖 `created_at == 0` 等边界）。
    pub fn clear_all_items(&mut self, items: &[NotificationItem], cutoff_ms: i64) {
        if cutoff_ms > self.cleared_before_ms {
            self.cleared_before_ms = cutoff_ms;
        }
        for item in items {
            self.dismiss_item(item);
        }
    }

    /// 过滤掉已清除的通知项（时间水位线 + ID + 稳定指纹三重防护）。
    pub fn filter_items(&self, items: Vec<NotificationItem>) -> Vec<NotificationItem> {
        let id_set: HashSet<u32> = self.dismissed_ids.iter().copied().collect();
        let fp_set: HashSet<&str> = self
            .dismissed_fingerprints
            .iter()
            .map(String::as_str)
            .collect();
        items
            .into_iter()
            .filter(|item| {
                if self.cleared_before_ms > 0
                    && item.created_at > 0
                    && item.created_at <= self.cleared_before_ms
                {
                    return false;
                }
                if id_set.contains(&item.id) {
                    return false;
                }
                let fp = notification_fingerprint(item);
                !fp_set.contains(fp.as_str())
            })
            .collect()
    }
}

/// 源文件指纹（用于避免源文件未变化时重复拷贝与打开 SQLite）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WpnFingerprint {
    db_len: u64,
    db_mtime_ns: u128,
    wal_len: u64,
    wal_mtime_ns: u128,
}

/// 兜底通道缓存：保存最近一次源文件指纹与原始未过滤的通知列表。
#[derive(Clone, Debug, Default)]
pub struct WpnCache {
    fingerprint: Option<WpnFingerprint>,
    raw_items: Vec<NotificationItem>,
}

impl WpnCache {
    /// 返回最近一次缓存的原始通知副本（供全部清除时补全指纹记录，防止 `created_at == 0` 漏网）。
    pub fn raw_items_snapshot(&self) -> Vec<NotificationItem> {
        self.raw_items.clone()
    }
}

fn file_meta_pair(path: &Path) -> (u64, u128) {
    let Ok(meta) = fs::metadata(path) else {
        return (0, 0);
    };
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    (meta.len(), mtime_ns)
}

fn compute_fingerprint(db_path: &Path) -> WpnFingerprint {
    let wal_path = sidecar_path(db_path, "-wal");
    let (db_len, db_mtime_ns) = file_meta_pair(db_path);
    let (wal_len, wal_mtime_ns) = file_meta_pair(&wal_path);
    WpnFingerprint {
        db_len,
        db_mtime_ns,
        wal_len,
        wal_mtime_ns,
    }
}

fn sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut os = db_path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn now_filetime_100ns() -> i64 {
    (now_unix_ms() + FILETIME_UNIX_EPOCH_OFFSET_MS) * 10_000
}

/// 解码常见 XML 实体（含十进制 `&#...;` 与十六进制 `&#x...;` 数字实体）。
fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let Some(semi) = after.find(';') else {
            out.push('&');
            rest = after;
            continue;
        };
        let entity = &after[..semi];
        if semi <= 12 {
            let decoded = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => {
                    entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                }
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

/// 解析 Windows Toast XML 中的全部 `<text ...>...</text>` 内容。
pub fn parse_toast_xml_texts(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = xml.to_ascii_lowercase();
    let mut cursor = 0usize;
    while cursor < lower.len() {
        let Some(rel_start) = lower[cursor..].find("<text") else {
            break;
        };
        let tag_start = cursor + rel_start;
        let after_name = tag_start + 5;
        let Some(next_byte) = lower.as_bytes().get(after_name).copied() else {
            break;
        };
        // 避免误匹配 `<textarea>` 等以 text 开头的非 Toast 文本标签。
        if !matches!(next_byte, b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n') {
            cursor = after_name;
            continue;
        }
        let Some(rel_gt) = lower[after_name..].find('>') else {
            break;
        };
        let tag_end = after_name + rel_gt;
        if lower.as_bytes().get(tag_end.saturating_sub(1)) == Some(&b'/') {
            cursor = tag_end + 1;
            continue;
        }
        let content_start = tag_end + 1;
        let Some(rel_close) = lower[content_start..].find("</text>") else {
            break;
        };
        let content_end = content_start + rel_close;
        let raw_content = &xml[content_start..content_end];
        let text = if let Some(stripped) = raw_content
            .trim()
            .strip_prefix("<![CDATA[")
            .and_then(|s| s.strip_suffix("]]>"))
        {
            stripped.to_string()
        } else {
            decode_xml_entities(raw_content)
        };
        out.push(text);
        cursor = content_end + 7;
    }
    out
}

/// 定位当前用户的 `wpndatabase.db` 文件路径。
#[cfg(windows)]
fn default_wpn_db_path() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let path = PathBuf::from(local)
        .join("Microsoft")
        .join("Windows")
        .join("Notifications")
        .join("wpndatabase.db");
    path.is_file().then_some(path)
}

#[cfg(windows)]
fn copy_shared_readonly(src: &Path, dst: &Path) -> Result<(), String> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_ALL: u32 = 0x1 | 0x2 | 0x4;
    let mut reader = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_ALL)
        .open(src)
        .map_err(|e| format!("只读打开系统通知库失败：{e}"))?;
    let mut writer = fs::File::create(dst).map_err(|e| format!("创建临时通知快照失败：{e}"))?;
    std::io::copy(&mut reader, &mut writer).map_err(|e| format!("拷贝系统通知快照失败：{e}"))?;
    Ok(())
}

#[cfg(windows)]
fn snapshot_wpn_files(src_db: &Path, data_dir: &Path) -> Result<PathBuf, String> {
    let snap_dir = data_dir.join(SNAPSHOT_DIR_NAME);
    fs::create_dir_all(&snap_dir).map_err(|e| format!("创建通知快照目录失败：{e}"))?;
    let dst_db = snap_dir.join(SNAPSHOT_DB_NAME);
    copy_shared_readonly(src_db, &dst_db)?;
    for suffix in ["-wal", "-shm"] {
        let src_side = sidecar_path(src_db, suffix);
        let dst_side = sidecar_path(&dst_db, suffix);
        if src_side.is_file() {
            // WAL/SHM 若在极短时间内被系统轮转，忽略辅文件拷贝失败以免阻塞主库读取。
            let _ = copy_shared_readonly(&src_side, &dst_side);
        } else if dst_side.exists() {
            let _ = fs::remove_file(&dst_side);
        }
    }
    Ok(dst_db)
}

#[cfg(windows)]
mod sqlite_ffi {
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::path::Path;
    use std::sync::OnceLock;

    use windows::core::{s, w};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};

    /// 只在 System32 中按名加载系统自带的 winsqlite3.dll，杜绝程序目录 / 当前目录 / PATH 下的同名 DLL 劫持。
    unsafe fn load_winsqlite() -> windows::core::Result<windows::Win32::Foundation::HMODULE> {
        LoadLibraryExW(w!("winsqlite3.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32)
    }

    use super::*;

    const SQLITE_OK: c_int = 0;
    const SQLITE_ROW: c_int = 100;
    const SQLITE_OPEN_READONLY: c_int = 0x0000_0001;
    const SQLITE_OPEN_URI: c_int = 0x0000_0040;

    type OpenV2Fn =
        unsafe extern "system" fn(*const c_char, *mut *mut c_void, c_int, *const c_char) -> c_int;
    type PrepareV2Fn = unsafe extern "system" fn(
        *mut c_void,
        *const c_char,
        c_int,
        *mut *mut c_void,
        *mut *const c_char,
    ) -> c_int;
    type StepFn = unsafe extern "system" fn(*mut c_void) -> c_int;
    type ColumnInt64Fn = unsafe extern "system" fn(*mut c_void, c_int) -> i64;
    type ColumnBlobFn = unsafe extern "system" fn(*mut c_void, c_int) -> *const c_void;
    type ColumnBytesFn = unsafe extern "system" fn(*mut c_void, c_int) -> c_int;
    type FinalizeFn = unsafe extern "system" fn(*mut c_void) -> c_int;
    type CloseFn = unsafe extern "system" fn(*mut c_void) -> c_int;

    struct WinSqliteApi {
        open_v2: OpenV2Fn,
        prepare_v2: PrepareV2Fn,
        step: StepFn,
        column_int64: ColumnInt64Fn,
        column_blob: ColumnBlobFn,
        column_bytes: ColumnBytesFn,
        finalize: FinalizeFn,
        close: CloseFn,
    }

    unsafe fn load_symbol<T: Copy>(
        module: windows::Win32::Foundation::HMODULE,
        name: windows::core::PCSTR,
    ) -> Result<T, String> {
        let addr = GetProcAddress(module, name)
            .ok_or_else(|| format!("winsqlite3.dll 缺少导出符号：{:?}", name.to_string()))?;
        Ok(std::mem::transmute_copy(&addr))
    }

    fn api() -> Result<&'static WinSqliteApi, String> {
        static API: OnceLock<Result<WinSqliteApi, String>> = OnceLock::new();
        match API.get_or_init(|| unsafe {
            let module = load_winsqlite()
                .map_err(|e| format!("无法加载系统 winsqlite3.dll：{e}"))?;
            Ok(WinSqliteApi {
                open_v2: load_symbol(module, s!("sqlite3_open_v2"))?,
                prepare_v2: load_symbol(module, s!("sqlite3_prepare_v2"))?,
                step: load_symbol(module, s!("sqlite3_step"))?,
                column_int64: load_symbol(module, s!("sqlite3_column_int64"))?,
                column_blob: load_symbol(module, s!("sqlite3_column_blob"))?,
                column_bytes: load_symbol(module, s!("sqlite3_column_bytes"))?,
                finalize: load_symbol(module, s!("sqlite3_finalize"))?,
                close: load_symbol(module, s!("sqlite3_close"))?,
            })
        }) {
            Ok(api) => Ok(api),
            Err(err) => Err(err.clone()),
        }
    }

    struct DbGuard {
        api: &'static WinSqliteApi,
        db: *mut c_void,
    }

    impl Drop for DbGuard {
        fn drop(&mut self) {
            if !self.db.is_null() {
                unsafe {
                    let _ = (self.api.close)(self.db);
                }
            }
        }
    }

    struct StmtGuard {
        api: &'static WinSqliteApi,
        stmt: *mut c_void,
    }

    impl Drop for StmtGuard {
        fn drop(&mut self) {
            if !self.stmt.is_null() {
                unsafe {
                    let _ = (self.api.finalize)(self.stmt);
                }
            }
        }
    }

    unsafe fn read_column_lossy_utf8(
        api: &WinSqliteApi,
        stmt: *mut c_void,
        col: c_int,
    ) -> String {
        let len = (api.column_bytes)(stmt, col);
        if len <= 0 {
            return String::new();
        }
        let ptr = (api.column_blob)(stmt, col) as *const u8;
        if ptr.is_null() {
            return String::new();
        }
        let slice = std::slice::from_raw_parts(ptr, len as usize);
        String::from_utf8_lossy(slice).into_owned()
    }

    fn open_readonly(api: &'static WinSqliteApi, db_path: &Path) -> Result<DbGuard, String> {
        let plain = CString::new(db_path.to_string_lossy().as_bytes())
            .map_err(|_| "快照路径包含非法字符".to_string())?;
        let mut db: *mut c_void = std::ptr::null_mut();
        let rc = unsafe {
            (api.open_v2)(plain.as_ptr(), &mut db, SQLITE_OPEN_READONLY, std::ptr::null())
        };
        if rc == SQLITE_OK && !db.is_null() {
            return Ok(DbGuard { api, db });
        }
        if !db.is_null() {
            unsafe {
                let _ = (api.close)(db);
            }
            db = std::ptr::null_mut();
        }

        // 若 WAL 快照在普通只读模式下失败，回退为 immutable 只读 URI 打开。
        let normalized = db_path.to_string_lossy().replace('\\', "/");
        let uri_text = if normalized.starts_with('/') {
            format!("file:{normalized}?mode=ro&immutable=1")
        } else {
            format!("file:/{normalized}?mode=ro&immutable=1")
        };
        let uri = CString::new(uri_text).map_err(|_| "快照 URI 包含非法字符".to_string())?;
        let rc_uri = unsafe {
            (api.open_v2)(
                uri.as_ptr(),
                &mut db,
                SQLITE_OPEN_READONLY | SQLITE_OPEN_URI,
                std::ptr::null(),
            )
        };
        if rc_uri == SQLITE_OK && !db.is_null() {
            return Ok(DbGuard { api, db });
        }
        if !db.is_null() {
            unsafe {
                let _ = (api.close)(db);
            }
        }
        Err(format!("只读打开通知快照失败（code={rc}/{rc_uri}）"))
    }

    pub fn query_toast_notifications(
        db_path: &Path,
        now_ft_100ns: i64,
    ) -> Result<Vec<NotificationItem>, String> {
        let api = api()?;
        let db_guard = open_readonly(api, db_path)?;
        let sql = CString::new(
            "SELECT n.Id, COALESCE(h.PrimaryId, ''), n.Payload, n.ArrivalTime, n.ExpiryTime \
             FROM Notification n \
             LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId \
             WHERE LOWER(COALESCE(n.Type, '')) = 'toast' \
             ORDER BY n.ArrivalTime DESC \
             LIMIT 80",
        )
        .unwrap();

        let mut stmt: *mut c_void = std::ptr::null_mut();
        let rc = unsafe {
            (api.prepare_v2)(
                db_guard.db,
                sql.as_ptr(),
                -1,
                &mut stmt,
                std::ptr::null_mut(),
            )
        };
        if rc != SQLITE_OK || stmt.is_null() {
            return Err(format!("预处理通知查询失败（code={rc}）"));
        }
        let stmt_guard = StmtGuard { api, stmt };

        let mut items = Vec::new();
        loop {
            let step_rc = unsafe { (api.step)(stmt_guard.stmt) };
            if step_rc != SQLITE_ROW {
                break;
            }
            let raw_id = unsafe { (api.column_int64)(stmt_guard.stmt, 0) };
            let app_id = unsafe { read_column_lossy_utf8(api, stmt_guard.stmt, 1) };
            let payload = unsafe { read_column_lossy_utf8(api, stmt_guard.stmt, 2) };
            let arrival_ft = unsafe { (api.column_int64)(stmt_guard.stmt, 3) };
            let expiry_ft = unsafe { (api.column_int64)(stmt_guard.stmt, 4) };

            if expiry_ft > 0 && now_ft_100ns > 0 && expiry_ft < now_ft_100ns {
                continue;
            }

            let texts = parse_toast_xml_texts(&payload);
            let (mut title, body) = split_title_body(&texts);
            let app_name = {
                let name = display_name_from_aumid(&app_id);
                if name.is_empty() {
                    "系统通知".to_string()
                } else {
                    name
                }
            };
            if title.is_empty() {
                title = app_name.clone();
            }
            let created_at = filetime_to_unix_ms(arrival_ft);
            let id = (raw_id as u64 & 0xFFFF_FFFF) as u32;
            items.push(NotificationItem {
                id,
                app_id,
                app_name,
                title,
                body,
                created_at,
            });
        }
        sort_notifications(&mut items);
        Ok(items)
    }

    #[cfg(test)]
    pub fn exec_for_test(db_path: &Path, sql_text: &str) -> Result<(), String> {
        const SQLITE_OPEN_READWRITE: c_int = 0x0000_0002;
        const SQLITE_OPEN_CREATE: c_int = 0x0000_0004;
        type ExecFn = unsafe extern "system" fn(
            *mut c_void,
            *const c_char,
            Option<unsafe extern "system" fn(*mut c_void, c_int, *mut *mut c_char, *mut *mut c_char) -> c_int>,
            *mut c_void,
            *mut *mut c_char,
        ) -> c_int;

        let api = api()?;
        let module = unsafe { load_winsqlite() }.map_err(|e| e.to_string())?;
        let exec: ExecFn = unsafe { load_symbol(module, s!("sqlite3_exec"))? };
        let path_c = CString::new(db_path.to_string_lossy().as_bytes()).unwrap();
        let mut db: *mut c_void = std::ptr::null_mut();
        let rc = unsafe {
            (api.open_v2)(
                path_c.as_ptr(),
                &mut db,
                SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE,
                std::ptr::null(),
            )
        };
        if rc != SQLITE_OK || db.is_null() {
            return Err(format!("测试建库失败：{rc}"));
        }
        let guard = DbGuard { api, db };
        let sql_c = CString::new(sql_text).unwrap();
        let exec_rc = unsafe {
            exec(
                guard.db,
                sql_c.as_ptr(),
                None,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if exec_rc != SQLITE_OK {
            return Err(format!("测试建表/写入失败：{exec_rc}"));
        }
        Ok(())
    }
}

/// 读取只读兜底通道的系统通知列表，并自动应用指纹缓存与本地已清除过滤。
pub fn read_fallback_notifications(
    data_dir: &Path,
    cache: &mut WpnCache,
    dismissed: &DismissedStore,
    force: bool,
) -> Result<Vec<NotificationItem>, String> {
    #[cfg(windows)]
    {
        let Some(src_db) = default_wpn_db_path() else {
            return Ok(Vec::new());
        };
        let fp = compute_fingerprint(&src_db);
        let raw_items = if !force && cache.fingerprint.as_ref() == Some(&fp) {
            cache.raw_items.clone()
        } else {
            let snap_db = snapshot_wpn_files(&src_db, data_dir)?;
            let parsed = sqlite_ffi::query_toast_notifications(&snap_db, now_filetime_100ns())?;
            cache.fingerprint = Some(fp);
            cache.raw_items = parsed.clone();
            parsed
        };
        Ok(dismissed.filter_items(raw_items))
    }
    #[cfg(not(windows))]
    {
        let _ = (data_dir, cache, dismissed, force);
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_toast_xml_entities_and_cdata() {
        let xml = r#"<?xml version="1.0"?><toast><visual><binding template="ToastGeneric">
            <text hint-style="title">Orca &amp; Codex</text>
            <text><![CDATA[任务完成 · 100% <OK>]]></text>
            <text>第&#x4E09;行 &#65;</text>
            <textarea>忽略非 text 标签</textarea>
            <text/>
        </binding></visual></toast>"#;
        let texts = parse_toast_xml_texts(xml);
        assert_eq!(texts.len(), 3);
        let (title, body) = split_title_body(&texts);
        assert_eq!(title, "Orca & Codex");
        assert_eq!(body, "任务完成 · 100% <OK> 第三行 A");
    }

    #[test]
    fn dismissed_store_filters_caps_and_roundtrips() {
        let mut store = DismissedStore::default();
        for i in 1..=(MAX_DISMISSED_IDS + 5) {
            store.dismiss_id(i as u32);
        }
        assert_eq!(store.dismissed_ids.len(), MAX_DISMISSED_IDS);
        assert!(!store.is_dismissed(1, 500));
        assert!(store.is_dismissed((MAX_DISMISSED_IDS + 5) as u32, 500));

        store.clear_all(&[999], 2_000);
        let items = vec![
            NotificationItem {
                id: 10,
                app_id: "a".into(),
                app_name: "A".into(),
                title: "旧".into(),
                body: String::new(),
                created_at: 1_500,
            },
            NotificationItem {
                id: 999,
                app_id: "a".into(),
                app_name: "A".into(),
                title: "明确清除".into(),
                body: String::new(),
                created_at: 3_000,
            },
            NotificationItem {
                id: 1000,
                app_id: "a".into(),
                app_name: "A".into(),
                title: "新".into(),
                body: String::new(),
                created_at: 3_500,
            },
        ];
        let kept = store.filter_items(items);
        assert_eq!(kept.iter().map(|i| i.id).collect::<Vec<_>>(), vec![1000]);

        let dir = std::env::temp_dir().join(format!("dh-wpn-store-{}", std::process::id()));
        store.save(&dir).unwrap();
        let loaded = DismissedStore::load(&dir);
        assert_eq!(loaded, store);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dismissed_store_filters_by_fingerprint_and_zero_timestamp() {
        let zero_ts_item = NotificationItem {
            id: 42,
            app_id: "com.demo.app".into(),
            app_name: "Demo".into(),
            title: "无时间戳通知".into(),
            body: String::new(),
            created_at: 0,
        };
        let fresh_item = NotificationItem {
            id: 43,
            app_id: "com.demo.app".into(),
            app_name: "Demo".into(),
            title: "新通知".into(),
            body: String::new(),
            created_at: 5_000,
        };
        let mut store = DismissedStore::default();
        store.clear_all_items(&[zero_ts_item.clone()], 4_000);
        let kept = store.filter_items(vec![zero_ts_item.clone(), fresh_item.clone()]);
        assert_eq!(kept.iter().map(|i| i.id).collect::<Vec<_>>(), vec![43]);

        // 模拟旧版 JSON 仅含 dismissedIds（不含 dismissedFingerprints）时仍能向后兼容反序列化
        let legacy: DismissedStore =
            serde_json::from_str(r#"{"dismissedIds":[7],"clearedBeforeMs":100}"#).unwrap();
        assert_eq!(legacy.dismissed_ids, vec![7]);
        assert!(legacy.dismissed_fingerprints.is_empty());
        assert_eq!(legacy.cleared_before_ms, 100);
    }

    #[cfg(windows)]
    #[test]
    fn sqlite_ffi_reads_toast_rows_and_filters_expired() {
        let dir = std::env::temp_dir().join(format!("dh-wpn-sqlite-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let db_path = dir.join("mock-wpn.db");
        let _ = fs::remove_file(&db_path);

        let now_ft = now_filetime_100ns();
        let future_ft = now_ft + 3_600_000_000_i64;
        let past_ft = now_ft - 3_600_000_000_i64;

        let setup_sql = format!(
            "CREATE TABLE NotificationHandler (RecordId INTEGER PRIMARY KEY, PrimaryId TEXT); \
             CREATE TABLE Notification (Id INTEGER, HandlerId INTEGER, Type TEXT, Payload BLOB, ArrivalTime INT64, ExpiryTime INT64); \
             INSERT INTO NotificationHandler VALUES (1, 'com.stablyai.orca'); \
             INSERT INTO Notification VALUES (101, 1, 'toast', '<toast><visual><binding><text>Orca 提醒</text><text>构建成功</text></binding></visual></toast>', {now_ft}, {future_ft}); \
             INSERT INTO Notification VALUES (102, 1, 'toast', '<toast><visual><binding><text>已过期</text></binding></visual></toast>', {past_ft}, {past_ft}); \
             INSERT INTO Notification VALUES (103, 1, 'tile', '<tile><text>非 Toast</text></tile>', {now_ft}, {future_ft});"
        );
        sqlite_ffi::exec_for_test(&db_path, &setup_sql).unwrap();

        let rows = sqlite_ffi::query_toast_notifications(&db_path, now_ft).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, 101);
        assert_eq!(rows[0].app_name, "Orca");
        assert_eq!(rows[0].title, "Orca 提醒");
        assert_eq!(rows[0].body, "构建成功");

        let _ = fs::remove_dir_all(&dir);
    }
}
