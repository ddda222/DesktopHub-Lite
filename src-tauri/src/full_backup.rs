//! 一键完整迁移包（`.zip`）全量导出与无损还原模块。
//!
//! 职责与约束：
//! - 零新增外部依赖、零 `unsafe` 实现标准 PKZIP32（STORED + UTF-8）读写引擎，
//!   完整写入 Local File Header、Central Directory 与 EOCD，兼容 Windows 资源管理器 / 7-Zip / Python zipfile；
//! - 读取时严格防范 Zip Slip 路径穿越、符号链接、加密包、分卷包、Zip Bomb 与 CRC32 损坏；
//! - 导出时绝不读取或导出 Windows 凭据管理器（keyring）中的密码/授权码/Token，
//!   自动剥离 JSON 中的明文敏感字段并在 `manifest.json` 的 `sanitizedSecrets` 中标注提醒；
//! - 还原前在 `<data_dir>/backups/pre-restore-YYYYMMDD-HHMMSS/` 自动生成覆盖前快照，
//!   并在待恢复 JSON 敏感字段为空时智能保留本机已有的非空密钥。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::{storage::write_file_atomic, windows, AppState};

pub const BACKUP_FORMAT: &str = "desktophub-lite-full-backup";
pub const BACKUP_SCHEMA_VERSION: u32 = 1;
pub const MANIFEST_FILE_NAME: &str = "manifest.json";
pub const FRONTEND_PREFS_ENTRY: &str = "frontend/preferences.json";

/// ZIP 防 Zip Bomb 安全限制。
pub const MAX_ZIP_FILES: usize = 2000;
pub const MAX_SINGLE_FILE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_TOTAL_UNCOMPRESSED_BYTES: usize = 256 * 1024 * 1024;
const MAX_ARCHIVE_FILE_BYTES: u64 = (MAX_TOTAL_UNCOMPRESSED_BYTES + 16 * 1024 * 1024) as u64;

const ZIP_LFH_SIG: u32 = 0x0403_4B50;
const ZIP_CDH_SIG: u32 = 0x0201_4B50;
const ZIP_EOCD_SIG: u32 = 0x0605_4B50;
const ZIP_FLAG_ENCRYPTED: u16 = 0x0001;
const ZIP_FLAG_DATA_DESCRIPTOR: u16 = 0x0008;
const ZIP_FLAG_UTF8: u16 = 0x0800;
const ZIP_METHOD_STORED: u16 = 0;
const ZIP_UNIX_FILE_ATTR: u32 = 0x81A4_0000;

/// 常规核心配置文件白名单（导出至 `data/<文件名>`）。
const CORE_CONFIG_FILES: &[&str] = &[
    "applications.json",
    "ui-preferences.json",
    "shortcuts.json",
    "snippets.json",
    "sticky-notes.json",
    "translation.json",
    "translation-history.json",
    "mail-accounts.json",
    "file-shelf.json",
    "audio-profiles.json",
    "window-state.json",
    "app-pack.json",
    "pack-scripts.json",
    "app-discovery.json",
    "ink-decay-config.json",
    "clipboard-index.json",
    // 兼容历史或别名命名
    "app_settings.json",
    "sticky_notes.json",
];

const ROUTING_FILE: &str = "flclash_routing.json";
const EXPENSES_FILE: &str = "expenses.json";
const THEME_ASSETS_DIR: &str = "theme-assets";

const ALLOWED_THEME_ASSET_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "avif", "json"];

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// IEEE 802.3 CRC32 标准 256 项查找表（编译期生成，零运行时初始化开销）。
const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut j = 0usize;
        while j < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            j += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

/// 计算字节切片的 IEEE 802.3 CRC32 校验值。
pub fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        let idx = ((crc ^ (b as u32)) & 0xFF) as usize;
        crc = (crc >> 8) ^ CRC32_TABLE[idx];
    }
    !crc
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// 迁移包内容数量统计。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupCounts {
    pub config_files: usize,
    pub theme_assets: usize,
    pub expense_records: usize,
    pub routing_rules: usize,
    pub custom_theme_presets: usize,
}

/// `manifest.json` 中的单文件索引条目。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupFileEntry {
    pub path: String,
    pub size: usize,
    pub crc32: u32,
    pub sha256: String,
}

/// 迁移包根目录 `manifest.json` 结构。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupManifest {
    pub format: String,
    pub schema_version: u32,
    pub app_version: String,
    pub exported_at: String,
    pub counts: FullBackupCounts,
    pub sanitized_secrets: Vec<String>,
    pub files: Vec<FullBackupFileEntry>,
}

/// 导出命令返回值。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupExportResult {
    pub cancelled: bool,
    pub zip_path: Option<String>,
    pub file_size: u64,
    pub exported_at: String,
    pub counts: FullBackupCounts,
    pub sanitized_secrets: Vec<String>,
}

/// 预检命令返回值。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupInspectResult {
    pub cancelled: bool,
    pub zip_path: Option<String>,
    pub file_name: Option<String>,
    pub file_size: u64,
    pub exported_at: String,
    pub app_version: String,
    pub counts: FullBackupCounts,
    pub sanitized_secrets: Vec<String>,
    pub warnings: Vec<String>,
}

/// 还原选项（支持按模块勾选）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupImportOptions {
    #[serde(default = "default_true")]
    pub restore_configs: bool,
    #[serde(default = "default_true")]
    pub restore_routing: bool,
    #[serde(default = "default_true")]
    pub restore_expenses: bool,
    #[serde(default = "default_true")]
    pub restore_theme_assets: bool,
    #[serde(default = "default_true")]
    pub restore_frontend_preferences: bool,
}

fn default_true() -> bool {
    true
}

impl Default for FullBackupImportOptions {
    fn default() -> Self {
        Self {
            restore_configs: true,
            restore_routing: true,
            restore_expenses: true,
            restore_theme_assets: true,
            restore_frontend_preferences: true,
        }
    }
}

/// 还原命令返回值。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupImportResult {
    pub restored_configs: usize,
    pub restored_routing: bool,
    pub restored_expenses: bool,
    pub restored_theme_assets: usize,
    pub restored_frontend_preferences: bool,
    pub backup_dir: Option<String>,
    pub frontend_payload: Option<Value>,
    pub requires_restart: bool,
    pub warnings: Vec<String>,
}

/// 纯整数 UTC 日历时间（基于 Howard Hinnant `civil_from_days` 算法，零外部时间 crate 依赖）。
#[derive(Clone, Copy, Debug)]
struct UtcDateTime {
    year: i32,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
}

fn unix_secs_to_utc(secs: u64) -> UtcDateTime {
    let days = (secs / 86_400) as i64;
    let sod = secs % 86_400;
    let hour = (sod / 3600) as u32;
    let minute = ((sod % 3600) / 60) as u32;
    let second = (sod % 60) as u32;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + if m <= 2 { 1 } else { 0 }) as i32;

    UtcDateTime {
        year,
        month: m as u32,
        day: d as u32,
        hour,
        minute,
        second,
    }
}

fn system_time_to_utc(now: SystemTime) -> UtcDateTime {
    let secs = now
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    unix_secs_to_utc(secs)
}

fn format_iso8601_utc(now: SystemTime) -> String {
    let dt = system_time_to_utc(now);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second
    )
}

fn format_compact_timestamp(now: SystemTime) -> String {
    let dt = system_time_to_utc(now);
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second
    )
}

fn dos_datetime(now: SystemTime) -> (u16, u16) {
    let dt = system_time_to_utc(now);
    if dt.year < 1980 {
        return (0, (1 << 5) | 1);
    }
    let year = (dt.year - 1980).min(127) as u16;
    let dos_date = (year << 9) | ((dt.month as u16) << 5) | (dt.day as u16);
    let dos_time =
        ((dt.hour as u16) << 11) | ((dt.minute as u16) << 5) | ((dt.second as u16) / 2);
    (dos_time, dos_date)
}

/// 严格校验 ZIP 条目相对路径，彻底阻断 Zip Slip 路径穿越与 Windows 保留名风险。
pub fn validate_zip_entry_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("迁移包包含空路径条目".into());
    }
    if name.len() > 512 {
        return Err("迁移包包含过长路径条目".into());
    }
    if name.starts_with('/') || name.starts_with('\\') || name.ends_with('/') {
        return Err(format!("迁移包包含非法路径：{name}"));
    }
    if name.contains('\\') || name.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(format!("迁移包路径包含非法分隔符或控制字符：{name}"));
    }
    for (idx, segment) in name.split('/').enumerate() {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(format!("迁移包检测到非法相对路径穿越：{name}"));
        }
        if idx == 0 && segment.contains(':') {
            return Err(format!("迁移包检测到非法盘符路径：{name}"));
        }
        if segment
            .chars()
            .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        {
            return Err(format!("迁移包路径包含系统保留字符：{name}"));
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            return Err(format!("迁移包路径段末尾含非法空格或句点：{name}"));
        }
        let stem = segment.split('.').next().unwrap_or(segment);
        if WINDOWS_RESERVED_NAMES
            .iter()
            .any(|res| stem.eq_ignore_ascii_case(res))
        {
            return Err(format!("迁移包路径包含 Windows 保留设备名：{name}"));
        }
    }
    Ok(())
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, String> {
    let end = offset.checked_add(2).ok_or("ZIP 文件结构越界")?;
    let slice = bytes.get(offset..end).ok_or("ZIP 文件内容不完整")?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let end = offset.checked_add(4).ok_or("ZIP 文件结构越界")?;
    let slice = bytes.get(offset..end).ok_or("ZIP 文件内容不完整")?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// 将内存条目表打包为标准 PKZIP32（STORED + UTF-8）字节流。
pub fn write_zip_bytes(
    entries: &BTreeMap<String, Vec<u8>>,
    now: SystemTime,
) -> Result<Vec<u8>, String> {
    if entries.len() > MAX_ZIP_FILES {
        return Err(format!("待打包文件数量超过上限（最多 {MAX_ZIP_FILES} 个）"));
    }
    let mut total_uncompressed = 0usize;
    for (name, data) in entries {
        validate_zip_entry_name(name)?;
        if data.len() > MAX_SINGLE_FILE_BYTES {
            return Err(format!("单文件体积超过上限（最大 64 MiB）：{name}"));
        }
        total_uncompressed = total_uncompressed
            .checked_add(data.len())
            .ok_or("打包总体积溢出")?;
        if total_uncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES {
            return Err("打包总体积超过上限（最大 256 MiB）".into());
        }
    }

    let (dos_time, dos_date) = dos_datetime(now);
    let mut out = Vec::with_capacity(total_uncompressed + entries.len() * 128 + 32);
    let mut central = Vec::with_capacity(entries.len() * 96);

    for (name, data) in entries {
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len()).map_err(|_| "文件路径过长")?;
        let data_len = u32::try_from(data.len()).map_err(|_| "单文件超过 ZIP32 大小上限")?;
        let local_offset = u32::try_from(out.len()).map_err(|_| "迁移包超过 ZIP32 偏移上限")?;
        let file_crc = crc32(data);

        // Local File Header (30 bytes)
        out.extend_from_slice(&ZIP_LFH_SIG.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&ZIP_FLAG_UTF8.to_le_bytes());
        out.extend_from_slice(&ZIP_METHOD_STORED.to_le_bytes());
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&file_crc.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes()); // compressed size
        out.extend_from_slice(&data_len.to_le_bytes()); // uncompressed size
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central Directory Header (46 bytes)
        central.extend_from_slice(&ZIP_CDH_SIG.to_le_bytes());
        central.extend_from_slice(&((3u16 << 8) | 20u16).to_le_bytes()); // version made by (Unix)
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&ZIP_FLAG_UTF8.to_le_bytes());
        central.extend_from_slice(&ZIP_METHOD_STORED.to_le_bytes());
        central.extend_from_slice(&dos_time.to_le_bytes());
        central.extend_from_slice(&dos_date.to_le_bytes());
        central.extend_from_slice(&file_crc.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central.extend_from_slice(&0u16.to_le_bytes()); // disk number start
        central.extend_from_slice(&0u16.to_le_bytes()); // internal file attrs
        central.extend_from_slice(&ZIP_UNIX_FILE_ATTR.to_le_bytes());
        central.extend_from_slice(&local_offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let cd_offset = u32::try_from(out.len()).map_err(|_| "中央目录偏移超过 ZIP32 上限")?;
    let cd_size = u32::try_from(central.len()).map_err(|_| "中央目录大小超过 ZIP32 上限")?;
    let entry_count = u16::try_from(entries.len()).map_err(|_| "文件数量超过 ZIP32 上限")?;
    out.extend_from_slice(&central);

    // End of Central Directory (22 bytes)
    out.extend_from_slice(&ZIP_EOCD_SIG.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // disk number
    out.extend_from_slice(&0u16.to_le_bytes()); // disk where CD starts
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len
    Ok(out)
}

/// 解析并严格校验标准 PKZIP32（STORED）字节流。
pub fn read_zip_bytes(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    if (bytes.len() as u64) > MAX_ARCHIVE_FILE_BYTES {
        return Err("迁移包文件体积超过安全上限".into());
    }
    if bytes.len() < 22 {
        return Err("不是有效的 ZIP 迁移包（文件过短）".into());
    }

    // 兼容最长 65535 字节的 ZIP 注释，倒序查找有效 EOCD
    let max_scan = bytes.len().min(65_535 + 22);
    let min_pos = bytes.len() - max_scan;
    let mut eocd_pos = None;
    let mut pos = bytes.len() - 22;
    loop {
        if read_u32_le(bytes, pos)? == ZIP_EOCD_SIG {
            let comment_len = read_u16_le(bytes, pos + 20)? as usize;
            if pos + 22 + comment_len == bytes.len() {
                eocd_pos = Some(pos);
                break;
            }
        }
        if pos == min_pos {
            break;
        }
        pos -= 1;
    }
    let eocd_pos = eocd_pos.ok_or("不是有效的 ZIP 迁移包（未找到目录尾记录）")?;

    let disk_num = read_u16_le(bytes, eocd_pos + 4)?;
    let cd_disk = read_u16_le(bytes, eocd_pos + 6)?;
    let entries_on_disk = read_u16_le(bytes, eocd_pos + 8)? as usize;
    let total_entries = read_u16_le(bytes, eocd_pos + 10)? as usize;
    let cd_size = read_u32_le(bytes, eocd_pos + 12)? as usize;
    let cd_offset = read_u32_le(bytes, eocd_pos + 16)? as usize;

    if disk_num != 0 || cd_disk != 0 || entries_on_disk != total_entries {
        return Err("不支持分卷 ZIP 迁移包".into());
    }
    if total_entries > MAX_ZIP_FILES {
        return Err(format!("迁移包文件数量超过安全上限（最多 {MAX_ZIP_FILES} 个）"));
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or("ZIP 中央目录边界溢出")?;
    if cd_end > eocd_pos {
        return Err("ZIP 中央目录已损坏或被截断".into());
    }

    let mut out = BTreeMap::new();
    let mut cursor = cd_offset;
    let mut total_uncompressed = 0usize;

    for _ in 0..total_entries {
        let header_end = cursor.checked_add(46).ok_or("ZIP 中央目录条目越界")?;
        if header_end > cd_end {
            return Err("ZIP 中央目录条目不完整".into());
        }
        if read_u32_le(bytes, cursor)? != ZIP_CDH_SIG {
            return Err("ZIP 中央目录签名无效".into());
        }

        let version_made_by = read_u16_le(bytes, cursor + 4)?;
        let flags = read_u16_le(bytes, cursor + 8)?;
        let method = read_u16_le(bytes, cursor + 10)?;
        let expected_crc = read_u32_le(bytes, cursor + 16)?;
        let comp_size = read_u32_le(bytes, cursor + 20)? as usize;
        let uncomp_size = read_u32_le(bytes, cursor + 24)? as usize;
        let name_len = read_u16_le(bytes, cursor + 28)? as usize;
        let extra_len = read_u16_le(bytes, cursor + 30)? as usize;
        let comment_len = read_u16_le(bytes, cursor + 32)? as usize;
        let external_attr = read_u32_le(bytes, cursor + 38)?;
        let local_offset = read_u32_le(bytes, cursor + 42)? as usize;

        let name_start = header_end;
        let name_end = name_start
            .checked_add(name_len)
            .ok_or("ZIP 条目名长度溢出")?;
        let next_cursor = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or("ZIP 条目扩展字段长度溢出")?;
        if next_cursor > cd_end {
            return Err("ZIP 条目信息超出中央目录边界".into());
        }

        if (flags & ZIP_FLAG_ENCRYPTED) != 0 {
            return Err("不支持加密的 ZIP 迁移包".into());
        }
        if method != ZIP_METHOD_STORED {
            return Err(format!(
                "暂不支持压缩方法 {method}（请使用 DesktopHub 导出的标准 STORED 迁移包）"
            ));
        }

        // 拒绝 Unix 符号链接条目（S_IFLNK = 0o120000 = 0xA000）
        let os_made_by = version_made_by >> 8;
        if os_made_by == 3 && ((external_attr >> 16) & 0xF000) == 0xA000 {
            return Err("迁移包包含符号链接条目，已出于安全原因拒绝".into());
        }

        let name_slice = &bytes[name_start..name_end];
        let name = std::str::from_utf8(name_slice)
            .map_err(|_| "迁移包包含非 UTF-8 文件名")?
            .to_string();

        // 允许合法的纯目录空条目，其余全部按普通文件路径严格校验
        if let Some(dir_name) = name.strip_suffix('/') {
            validate_zip_entry_name(dir_name)?;
            if comp_size != 0 || uncomp_size != 0 {
                return Err(format!("迁移包目录条目异常携带数据：{name}"));
            }
            cursor = next_cursor;
            continue;
        }

        validate_zip_entry_name(&name)?;
        if out.contains_key(&name) {
            return Err(format!("迁移包包含重复路径条目：{name}"));
        }
        if comp_size != uncomp_size {
            return Err(format!("迁移包条目尺寸不一致：{name}"));
        }
        if uncomp_size > MAX_SINGLE_FILE_BYTES {
            return Err(format!("迁移包单文件超过 64 MiB 安全上限：{name}"));
        }
        total_uncompressed = total_uncompressed
            .checked_add(uncomp_size)
            .ok_or("迁移包解压总大小溢出")?;
        if total_uncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES {
            return Err("迁移包解压总大小超过 256 MiB 安全上限".into());
        }

        // 校验对应 Local File Header
        let lfh_end = local_offset
            .checked_add(30)
            .ok_or("ZIP 本地文件头偏移溢出")?;
        if lfh_end > cd_offset {
            return Err(format!("ZIP 本地文件头越界：{name}"));
        }
        if read_u32_le(bytes, local_offset)? != ZIP_LFH_SIG {
            return Err(format!("ZIP 本地文件头签名无效：{name}"));
        }
        let lfh_flags = read_u16_le(bytes, local_offset + 6)?;
        let lfh_method = read_u16_le(bytes, local_offset + 8)?;
        let lfh_crc = read_u32_le(bytes, local_offset + 14)?;
        let lfh_comp = read_u32_le(bytes, local_offset + 18)? as usize;
        let lfh_uncomp = read_u32_le(bytes, local_offset + 22)? as usize;
        let lfh_name_len = read_u16_le(bytes, local_offset + 26)? as usize;
        let lfh_extra_len = read_u16_le(bytes, local_offset + 28)? as usize;

        if (lfh_flags & ZIP_FLAG_ENCRYPTED) != 0 || lfh_method != ZIP_METHOD_STORED {
            return Err(format!("ZIP 本地文件头标志或压缩方法异常：{name}"));
        }
        if (lfh_flags & ZIP_FLAG_DATA_DESCRIPTOR) == 0
            && (lfh_crc != expected_crc || lfh_comp != comp_size || lfh_uncomp != uncomp_size)
        {
            return Err(format!("ZIP 本地头与中央目录信息不一致：{name}"));
        }

        let lfh_name_end = lfh_end
            .checked_add(lfh_name_len)
            .ok_or("ZIP 本地文件名越界")?;
        let data_start = lfh_name_end
            .checked_add(lfh_extra_len)
            .ok_or("ZIP 数据起始偏移溢出")?;
        let data_end = data_start
            .checked_add(uncomp_size)
            .ok_or("ZIP 数据结束偏移溢出")?;
        if data_end > cd_offset {
            return Err(format!("ZIP 条目数据已截断：{name}"));
        }
        if &bytes[lfh_end..lfh_name_end] != name_slice {
            return Err(format!("ZIP 本地文件名与中央目录不匹配：{name}"));
        }

        let data = &bytes[data_start..data_end];
        let actual_crc = crc32(data);
        if actual_crc != expected_crc {
            return Err(format!("迁移包文件 CRC32 校验失败（文件可能已损坏）：{name}"));
        }

        out.insert(name, data.to_vec());
        cursor = next_cursor;
    }

    Ok(out)
}

#[cfg(windows)]
fn is_reparse_point(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_attributes() & 0x400 != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_meta: &fs::Metadata) -> bool {
    false
}

fn is_safe_regular_file(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    meta.file_type().is_file() && !meta.file_type().is_symlink() && !is_reparse_point(&meta)
}

fn is_safe_regular_dir(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    meta.file_type().is_dir() && !meta.file_type().is_symlink() && !is_reparse_point(&meta)
}

/// 判断 JSON 键名是否属于敏感密钥/令牌字段（忽略大小写、下划线与连字符）。
fn is_secret_field_name(key: &str) -> bool {
    let normalized: String = key
        .chars()
        .filter(|c| !matches!(c, '_' | '-'))
        .map(|c| c.to_ascii_lowercase())
        .collect();
    matches!(
        normalized.as_str(),
        "apikey"
            | "secret"
            | "secretkey"
            | "password"
            | "passwd"
            | "accesstoken"
            | "refreshtoken"
            | "authtoken"
            | "oauthtoken"
            | "authorization"
            | "bearer"
            | "privatekey"
            | "clientsecret"
            | "apppassword"
    )
}

fn push_unique(list: &mut Vec<String>, item: String) {
    if !list.iter().any(|existing| existing == &item) {
        list.push(item);
    }
}

/// 递归脱敏 JSON 中的非空明文密钥字段，记录被清理的位置提示。
fn sanitize_json_secrets(value: &mut Value, path_prefix: &str, sanitized: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                let next_path = if path_prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{path_prefix}.{k}")
                };
                if is_secret_field_name(k) {
                    if let Some(s) = v.as_str() {
                        if !s.trim().is_empty() {
                            *v = Value::String(String::new());
                            push_unique(
                                sanitized,
                                format!("{next_path}（明文密钥已脱敏剥离，恢复后请按需重填）"),
                            );
                        }
                    }
                    continue;
                }
                sanitize_json_secrets(v, &next_path, sanitized);
            }
        }
        Value::Array(items) => {
            for (idx, item) in items.iter_mut().enumerate() {
                let next_path = format!("{path_prefix}[{idx}]");
                sanitize_json_secrets(item, &next_path, sanitized);
            }
        }
        _ => {}
    }
}

/// 还原时若待写入 JSON 敏感字段为空，则智能保留目标机已有的非空密钥，避免覆盖可用凭据。
fn preserve_existing_local_secrets(incoming: &mut Value, existing: &Value) {
    match (incoming, existing) {
        (Value::Object(in_map), Value::Object(ex_map)) => {
            for (k, ex_val) in ex_map {
                if is_secret_field_name(k) {
                    if let Some(ex_str) = ex_val.as_str() {
                        if !ex_str.trim().is_empty() {
                            let incoming_empty = match in_map.get(k) {
                                None | Some(Value::Null) => true,
                                Some(Value::String(s)) => s.trim().is_empty(),
                                _ => false,
                            };
                            if incoming_empty {
                                in_map.insert(k.clone(), Value::String(ex_str.to_string()));
                            }
                        }
                    }
                    continue;
                }
                if let Some(in_child) = in_map.get_mut(k) {
                    preserve_existing_local_secrets(in_child, ex_val);
                }
            }
        }
        (Value::Array(in_arr), Value::Array(ex_arr)) => {
            for (in_item, ex_item) in in_arr.iter_mut().zip(ex_arr.iter()) {
                preserve_existing_local_secrets(in_item, ex_item);
            }
        }
        _ => {}
    }
}

fn should_skip_data_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".log")
        || lower.ends_with(".tmp")
        || lower.ends_with(".bak")
        || matches!(
            lower.as_str(),
            "config-import.pending.json" | "data-location.json"
        )
}

fn is_allowed_theme_asset_file(name: &str) -> bool {
    if should_skip_data_file_name(name) {
        return false;
    }
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    let lower_ext = ext.to_ascii_lowercase();
    ALLOWED_THEME_ASSET_EXTS.contains(&lower_ext.as_str())
}

fn count_routing_rules(val: &Value) -> usize {
    let domain = val
        .get("domainRules")
        .or_else(|| val.get("domain_rules"))
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let app = val
        .get("appRules")
        .or_else(|| val.get("app_rules"))
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    if domain > 0 || app > 0 {
        return domain + app;
    }
    val.get("rules")
        .and_then(Value::as_array)
        .map_or(0, Vec::len)
}

fn count_expense_records(val: &Value) -> usize {
    if let Some(arr) = val.get("records").and_then(Value::as_array) {
        return arr.len();
    }
    val.as_array().map_or(0, Vec::len)
}

fn count_custom_theme_presets(frontend_payload: &Value) -> usize {
    if let Some(n) = frontend_payload
        .get("customThemePresetCount")
        .and_then(Value::as_u64)
    {
        return n as usize;
    }
    let Some(raw) = frontend_payload
        .get("storage")
        .and_then(|s| s.get("desktophub-lite-theme-custom-presets-v1"))
        .and_then(Value::as_str)
    else {
        return 0;
    };
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.get("presets").and_then(Value::as_array).map(Vec::len))
        .unwrap_or(0)
}

fn mail_accounts_has_bindings(val: &Value) -> bool {
    let Some(accounts) = val.get("accounts") else {
        return false;
    };
    match accounts {
        Value::Array(arr) => !arr.is_empty(),
        Value::Object(map) => map.values().any(|v| match v {
            Value::Array(arr) => !arr.is_empty(),
            Value::Object(_) => true,
            _ => false,
        }),
        _ => false,
    }
}

fn collect_theme_assets_recursive(
    base_dir: &Path,
    cur_dir: &Path,
    entries: &mut BTreeMap<String, Vec<u8>>,
    asset_count: &mut usize,
) -> Result<(), String> {
    let dir_entries = fs::read_dir(cur_dir).map_err(|e| format!("无法读取主题资产目录：{e}"))?;
    for entry in dir_entries {
        let entry = entry.map_err(|e| format!("遍历主题资产目录失败：{e}"))?;
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if is_safe_regular_dir(&path) {
            collect_theme_assets_recursive(base_dir, &path, entries, asset_count)?;
            continue;
        }
        if !is_safe_regular_file(&path) || !is_allowed_theme_asset_file(&file_name) {
            continue;
        }
        let rel = path
            .strip_prefix(base_dir)
            .map_err(|_| "计算主题资产相对路径失败")?;
        let mut segments = Vec::new();
        for comp in rel.components() {
            match comp {
                Component::Normal(s) => segments.push(s.to_string_lossy().into_owned()),
                _ => return Err("主题资产目录包含非法路径组件".into()),
            }
        }
        if segments.is_empty() {
            continue;
        }
        let zip_key = format!("{THEME_ASSETS_DIR}/{}", segments.join("/"));
        validate_zip_entry_name(&zip_key)?;
        let bytes = fs::read(&path).map_err(|e| format!("读取主题资产失败（{zip_key}）：{e}"))?;
        if bytes.len() > MAX_SINGLE_FILE_BYTES {
            return Err(format!("主题资产体积超过上限：{zip_key}"));
        }
        entries.insert(zip_key, bytes);
        *asset_count += 1;
    }
    Ok(())
}

fn read_and_sanitize_config_json(
    path: &Path,
    file_name: &str,
    sanitized_secrets: &mut Vec<String>,
) -> Result<(Vec<u8>, Value), String> {
    let raw = fs::read(path).map_err(|e| format!("读取配置文件失败（{file_name}）：{e}"))?;
    let mut val: Value = serde_json::from_slice(&raw)
        .map_err(|e| format!("配置文件 JSON 格式无效（{file_name}）：{e}"))?;
    sanitize_json_secrets(&mut val, &format!("data/{file_name}"), sanitized_secrets);
    if file_name == "translation.json" {
        if let Some(obj) = val.as_object_mut() {
            if obj.get("hasSecret").and_then(Value::as_bool) == Some(true) {
                obj.insert("hasSecret".into(), Value::Bool(false));
                push_unique(
                    sanitized_secrets,
                    "翻译 API 密钥（存放在 Windows 凭据管理器，未导出，恢复后按需重填）".into(),
                );
            }
        }
    }
    if file_name == "mail-accounts.json" && mail_accounts_has_bindings(&val) {
        push_unique(
            sanitized_secrets,
            "邮箱授权码（存放在 Windows 凭据管理器，未导出，恢复后需重新绑定）".into(),
        );
    }
    let out = serde_json::to_vec_pretty(&val)
        .map_err(|e| format!("序列化脱敏配置失败（{file_name}）：{e}"))?;
    Ok((out, val))
}

fn is_allowed_data_json_entry(rel_name: &str) -> bool {
    !rel_name.contains('/')
        && !should_skip_data_file_name(rel_name)
        && (CORE_CONFIG_FILES.contains(&rel_name)
            || rel_name == ROUTING_FILE
            || rel_name == EXPENSES_FILE)
}

fn verify_manifest_and_entries(
    entries: &BTreeMap<String, Vec<u8>>,
) -> Result<(FullBackupManifest, Vec<String>), String> {
    let manifest_bytes = entries
        .get(MANIFEST_FILE_NAME)
        .ok_or("迁移包缺少 manifest.json 清单文件")?;
    let manifest: FullBackupManifest = serde_json::from_slice(manifest_bytes)
        .map_err(|e| format!("manifest.json 格式无效：{e}"))?;
    if manifest.format != BACKUP_FORMAT {
        return Err(format!("不支持的迁移包格式：{}", manifest.format));
    }
    if manifest.schema_version != BACKUP_SCHEMA_VERSION {
        return Err(format!(
            "不支持的迁移包版本：v{}（当前仅支持 v{}）",
            manifest.schema_version, BACKUP_SCHEMA_VERSION
        ));
    }

    let mut warnings = Vec::new();
    let mut listed = BTreeSet::new();
    for item in &manifest.files {
        validate_zip_entry_name(&item.path)?;
        listed.insert(item.path.clone());
        let Some(data) = entries.get(&item.path) else {
            return Err(format!("迁移包缺少清单声明的文件：{}", item.path));
        };
        if data.len() != item.size {
            return Err(format!("迁移包文件大小与清单不符：{}", item.path));
        }
        if crc32(data) != item.crc32 {
            return Err(format!("迁移包文件 CRC32 与清单不符：{}", item.path));
        }
        if !item.sha256.is_empty() && sha256_hex(data) != item.sha256 {
            return Err(format!("迁移包文件 SHA-256 与清单不符：{}", item.path));
        }
    }

    for key in entries.keys() {
        if key != MANIFEST_FILE_NAME && !listed.contains(key) {
            warnings.push(format!("迁移包存在未登记在清单中的额外条目：{key}"));
        }
    }
    Ok((manifest, warnings))
}

/// 纯路径导出：将指定数据目录与前端快照全量打包为标准 `.zip` 迁移包（原子写入）。
pub fn export_zip_from_dir(
    data_dir: &Path,
    target_zip: &Path,
    frontend_payload: &Value,
) -> Result<FullBackupExportResult, String> {
    if !data_dir.is_dir() || !is_safe_regular_dir(data_dir) {
        return Err("当前数据目录不可用或包含异常链接".into());
    }
    if let Some(parent) = target_zip.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|_| "无法创建导出目标目录")?;
        }
    }

    let now = SystemTime::now();
    let exported_at = format_iso8601_utc(now);
    let mut entries = BTreeMap::new();
    let mut counts = FullBackupCounts::default();
    let mut sanitized_secrets = Vec::new();
    let mut seen_configs = BTreeSet::new();

    // 1. 常规核心配置（自动脱敏明文密钥）
    for &file_name in CORE_CONFIG_FILES {
        if should_skip_data_file_name(file_name) || !seen_configs.insert(file_name) {
            continue;
        }
        let path = data_dir.join(file_name);
        if !is_safe_regular_file(&path) {
            continue;
        }
        let (bytes, _val) = read_and_sanitize_config_json(&path, file_name, &mut sanitized_secrets)?;
        entries.insert(format!("data/{file_name}"), bytes);
        counts.config_files += 1;
    }

    // 2. 分流规则 flclash_routing.json
    let routing_path = data_dir.join(ROUTING_FILE);
    if is_safe_regular_file(&routing_path) {
        let (bytes, val) =
            read_and_sanitize_config_json(&routing_path, ROUTING_FILE, &mut sanitized_secrets)?;
        counts.routing_rules = count_routing_rules(&val);
        entries.insert(format!("data/{ROUTING_FILE}"), bytes);
    }

    // 3. 消费账单 expenses.json（完整原样备份，校验 JSON 合法性）
    let expenses_path = data_dir.join(EXPENSES_FILE);
    if is_safe_regular_file(&expenses_path) {
        let raw = fs::read(&expenses_path)
            .map_err(|e| format!("读取消费账单文件失败（{EXPENSES_FILE}）：{e}"))?;
        let val: Value = serde_json::from_slice(&raw)
            .map_err(|e| format!("消费账单 JSON 格式无效（{EXPENSES_FILE}）：{e}"))?;
        counts.expense_records = count_expense_records(&val);
        entries.insert(format!("data/{EXPENSES_FILE}"), raw);
    }

    // 4. 主题图片资产目录 theme-assets/
    let assets_root = data_dir.join(THEME_ASSETS_DIR);
    if is_safe_regular_dir(&assets_root) {
        collect_theme_assets_recursive(
            &assets_root,
            &assets_root,
            &mut entries,
            &mut counts.theme_assets,
        )?;
    }

    // 5. 前端偏好与自定义主题预设快照 frontend/preferences.json（同样执行脱敏）
    let mut sanitized_frontend = if frontend_payload.is_null() {
        serde_json::json!({})
    } else {
        frontend_payload.clone()
    };
    sanitize_json_secrets(
        &mut sanitized_frontend,
        "frontend/preferences.json",
        &mut sanitized_secrets,
    );
    counts.custom_theme_presets = count_custom_theme_presets(&sanitized_frontend);
    let frontend_bytes = serde_json::to_vec_pretty(&sanitized_frontend)
        .map_err(|e| format!("序列化前端偏好快照失败：{e}"))?;
    entries.insert(FRONTEND_PREFS_ENTRY.to_string(), frontend_bytes);

    // 6. 构建 manifest.json
    let files = entries
        .iter()
        .map(|(path, data)| FullBackupFileEntry {
            path: path.clone(),
            size: data.len(),
            crc32: crc32(data),
            sha256: sha256_hex(data),
        })
        .collect();
    let manifest = FullBackupManifest {
        format: BACKUP_FORMAT.into(),
        schema_version: BACKUP_SCHEMA_VERSION,
        app_version: env!("CARGO_PKG_VERSION").into(),
        exported_at: exported_at.clone(),
        counts: counts.clone(),
        sanitized_secrets: sanitized_secrets.clone(),
        files,
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| format!("序列化 manifest.json 失败：{e}"))?;
    entries.insert(MANIFEST_FILE_NAME.to_string(), manifest_bytes);

    // 7. 打包并通过临时文件原子替换落盘
    let zip_bytes = write_zip_bytes(&entries, now)?;
    let file_size = zip_bytes.len() as u64;
    write_file_atomic(target_zip, &zip_bytes)?;

    Ok(FullBackupExportResult {
        cancelled: false,
        zip_path: Some(target_zip.to_string_lossy().into_owned()),
        file_size,
        exported_at,
        counts,
        sanitized_secrets,
    })
}

/// 纯路径预检：校验 ZIP 完整性、CRC32、防路径穿越与 `manifest.json`。
pub fn inspect_zip_file(zip_path: &Path) -> Result<FullBackupInspectResult, String> {
    if !is_safe_regular_file(zip_path) {
        return Err("迁移包文件不存在或不是有效的本地文件".into());
    }
    let meta = fs::metadata(zip_path).map_err(|_| "无法读取迁移包文件信息")?;
    if meta.len() > MAX_ARCHIVE_FILE_BYTES {
        return Err("迁移包文件体积超过安全上限".into());
    }
    let bytes = fs::read(zip_path).map_err(|e| format!("无法读取迁移包文件：{e}"))?;
    let entries = read_zip_bytes(&bytes)?;
    let (manifest, warnings) = verify_manifest_and_entries(&entries)?;

    Ok(FullBackupInspectResult {
        cancelled: false,
        zip_path: Some(zip_path.to_string_lossy().into_owned()),
        file_name: zip_path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned()),
        file_size: meta.len(),
        exported_at: manifest.exported_at,
        app_version: manifest.app_version,
        counts: manifest.counts,
        sanitized_secrets: manifest.sanitized_secrets,
        warnings,
    })
}

/// 确保目标相对路径的父目录链中没有符号链接或重解析点。
fn safe_join_under_dir(base: &Path, rel_posix: &str) -> Result<PathBuf, String> {
    validate_zip_entry_name(rel_posix)?;
    let mut path = base.to_path_buf();
    for seg in rel_posix.split('/') {
        path.push(seg);
        if path.exists() {
            let meta = fs::symlink_metadata(&path)
                .map_err(|_| format!("无法检查目标路径：{rel_posix}"))?;
            if meta.file_type().is_symlink() || is_reparse_point(&meta) {
                return Err(format!("目标路径包含符号链接，已拒绝写入：{rel_posix}"));
            }
        }
    }
    Ok(path)
}

fn create_pre_restore_snapshot_dir(data_dir: &Path, now: SystemTime) -> Result<PathBuf, String> {
    let backups_root = data_dir.join("backups");
    fs::create_dir_all(&backups_root).map_err(|_| "无法创建还原前备份目录 backups/")?;
    let stamp = format_compact_timestamp(now);
    let base_name = format!("pre-restore-{stamp}");
    let mut candidate = backups_root.join(&base_name);
    let mut suffix = 1u32;
    while candidate.exists() {
        candidate = backups_root.join(format!("{base_name}-{suffix}"));
        suffix += 1;
    }
    fs::create_dir_all(&candidate).map_err(|_| "无法创建还原前快照目录")?;
    Ok(candidate)
}

struct PlannedWrite {
    rel_disk_path: String,
    target_path: PathBuf,
    bytes: Vec<u8>,
    kind: WriteKind,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum WriteKind {
    Config,
    Routing,
    Expenses,
    ThemeAsset,
}

/// 纯路径无损还原：先全量校验、生成 `pre-restore-*` 快照，再逐项原子写入。
pub fn import_zip_into_dir(
    data_dir: &Path,
    zip_path: &Path,
    options: &FullBackupImportOptions,
) -> Result<FullBackupImportResult, String> {
    if !options.restore_configs
        && !options.restore_routing
        && !options.restore_expenses
        && !options.restore_theme_assets
        && !options.restore_frontend_preferences
    {
        return Err("请至少勾选一项要恢复的内容".into());
    }
    if !is_safe_regular_file(zip_path) {
        return Err("迁移包文件不存在或不是有效的本地文件".into());
    }
    let meta = fs::metadata(zip_path).map_err(|_| "无法读取迁移包文件信息")?;
    if meta.len() > MAX_ARCHIVE_FILE_BYTES {
        return Err("迁移包文件体积超过安全上限".into());
    }
    let bytes = fs::read(zip_path).map_err(|e| format!("无法读取迁移包文件：{e}"))?;
    let entries = read_zip_bytes(&bytes)?;
    let (_manifest, mut warnings) = verify_manifest_and_entries(&entries)?;

    let mut planned: Vec<PlannedWrite> = Vec::new();
    let mut restored_frontend_payload: Option<Value> = None;

    for (entry_key, raw_bytes) in &entries {
        if entry_key == MANIFEST_FILE_NAME {
            continue;
        }
        if entry_key == FRONTEND_PREFS_ENTRY {
            if options.restore_frontend_preferences {
                let parsed: Value = serde_json::from_slice(raw_bytes)
                    .map_err(|e| format!("前端偏好快照 JSON 无效：{e}"))?;
                restored_frontend_payload = Some(parsed);
            }
            continue;
        }
        if let Some(rel_name) = entry_key.strip_prefix("data/") {
            if !is_allowed_data_json_entry(rel_name) {
                warnings.push(format!("已跳过非白名单数据文件：{entry_key}"));
                continue;
            }
            let kind = if rel_name == ROUTING_FILE {
                if !options.restore_routing {
                    continue;
                }
                WriteKind::Routing
            } else if rel_name == EXPENSES_FILE {
                if !options.restore_expenses {
                    continue;
                }
                WriteKind::Expenses
            } else {
                if !options.restore_configs {
                    continue;
                }
                WriteKind::Config
            };

            let mut incoming_val: Value = serde_json::from_slice(raw_bytes)
                .map_err(|e| format!("待恢复配置 JSON 格式无效（{rel_name}）：{e}"))?;
            let target_path = safe_join_under_dir(data_dir, rel_name)?;

            // 智能保留本机已有的非空敏感密钥（例如未被导出覆盖的明文 apiKey）
            if matches!(kind, WriteKind::Config | WriteKind::Routing)
                && is_safe_regular_file(&target_path)
            {
                if let Ok(existing_raw) = fs::read(&target_path) {
                    if let Ok(existing_val) = serde_json::from_slice::<Value>(&existing_raw) {
                        preserve_existing_local_secrets(&mut incoming_val, &existing_val);
                    }
                }
            }

            let out_bytes = if kind == WriteKind::Expenses {
                raw_bytes.clone()
            } else {
                serde_json::to_vec_pretty(&incoming_val)
                    .map_err(|e| format!("序列化待恢复配置失败（{rel_name}）：{e}"))?
            };
            planned.push(PlannedWrite {
                rel_disk_path: rel_name.to_string(),
                target_path,
                bytes: out_bytes,
                kind,
            });
            continue;
        }
        if let Some(asset_rel) = entry_key.strip_prefix(&format!("{THEME_ASSETS_DIR}/")) {
            if !options.restore_theme_assets {
                continue;
            }
            let file_name = asset_rel.rsplit('/').next().unwrap_or(asset_rel);
            if !is_allowed_theme_asset_file(file_name) {
                warnings.push(format!("已跳过不受支持的主题资产文件：{entry_key}"));
                continue;
            }
            let rel_disk_path = format!("{THEME_ASSETS_DIR}/{asset_rel}");
            let target_path = safe_join_under_dir(data_dir, &rel_disk_path)?;
            planned.push(PlannedWrite {
                rel_disk_path,
                target_path,
                bytes: raw_bytes.clone(),
                kind: WriteKind::ThemeAsset,
            });
        }
    }

    let mut backup_dir: Option<PathBuf> = None;
    let mut restored_configs = 0usize;
    let mut restored_routing = false;
    let mut restored_expenses = false;
    let mut restored_theme_assets = 0usize;

    if !planned.is_empty() {
        fs::create_dir_all(data_dir).map_err(|_| "无法创建或访问目标数据目录")?;
        let now = SystemTime::now();
        let snap_dir = create_pre_restore_snapshot_dir(data_dir, now)?;
        let mut backed_up_files = Vec::new();

        // 先将所有即将覆盖的本机原文件完整快照备份至 backups/pre-restore-YYYYMMDD-HHMMSS/
        for item in &planned {
            if is_safe_regular_file(&item.target_path) {
                let snap_target = safe_join_under_dir(&snap_dir, &item.rel_disk_path)?;
                if let Some(parent) = snap_target.parent() {
                    fs::create_dir_all(parent).map_err(|_| "无法创建快照子目录")?;
                }
                let orig = fs::read(&item.target_path)
                    .map_err(|e| format!("备份原文件失败（{}）：{e}", item.rel_disk_path))?;
                write_file_atomic(&snap_target, &orig)?;
                backed_up_files.push(item.rel_disk_path.clone());
            }
        }
        let snap_meta = serde_json::json!({
            "createdAt": format_iso8601_utc(now),
            "sourceZip": zip_path.file_name().map(|s| s.to_string_lossy().into_owned()),
            "backedUpFiles": backed_up_files,
            "plannedFileCount": planned.len(),
        });
        let snap_meta_bytes = serde_json::to_vec_pretty(&snap_meta)
            .map_err(|_| "无法生成还原前快照元数据")?;
        write_file_atomic(&snap_dir.join("snapshot-meta.json"), &snap_meta_bytes)?;
        backup_dir = Some(snap_dir);

        // 逐项原子写入
        for item in planned {
            if let Some(parent) = item.target_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|_| format!("无法创建目标子目录：{}", item.rel_disk_path))?;
            }
            write_file_atomic(&item.target_path, &item.bytes)?;
            match item.kind {
                WriteKind::Config => restored_configs += 1,
                WriteKind::Routing => restored_routing = true,
                WriteKind::Expenses => restored_expenses = true,
                WriteKind::ThemeAsset => restored_theme_assets += 1,
            }
        }
    }

    let restored_frontend_preferences = restored_frontend_payload.is_some();
    let requires_restart =
        restored_configs > 0 || restored_routing || restored_expenses || restored_theme_assets > 0;

    Ok(FullBackupImportResult {
        restored_configs,
        restored_routing,
        restored_expenses,
        restored_theme_assets,
        restored_frontend_preferences,
        backup_dir: backup_dir.map(|p| p.to_string_lossy().into_owned()),
        frontend_payload: restored_frontend_payload,
        requires_restart,
        warnings,
    })
}

fn settings_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == windows::SETTINGS {
        Ok(())
    } else {
        Err("请在设置窗口操作完整迁移包".into())
    }
}

fn ensure_zip_extension(mut path: PathBuf) -> PathBuf {
    let is_zip = path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    if !is_zip {
        let mut name = path.file_name().unwrap_or_default().to_os_string();
        name.push(".zip");
        path.set_file_name(name);
    }
    path
}

fn reject_path_inside_data_dir(target: &Path, data_dir: &Path) -> Result<(), String> {
    let Some(parent) = target.parent() else {
        return Err("保存位置无效".into());
    };
    let parent_canon = parent.canonicalize().map_err(|_| "无法读取保存目录")?;
    let root_canon = data_dir.canonicalize().map_err(|_| "无法读取数据目录")?;
    if parent_canon.starts_with(root_canon) {
        return Err("请选择应用数据目录之外的保存位置".into());
    }
    Ok(())
}

/// 导出完整迁移包（`.zip`），未传 `target_path` 时弹出原生保存对话框。
#[tauri::command]
pub async fn full_backup_export_zip(
    app: AppHandle,
    window: WebviewWindow,
    frontend_payload: Value,
    target_path: Option<String>,
) -> Result<FullBackupExportResult, String> {
    settings_only(&window)?;
    let default_name = format!(
        "DesktopHub-FullBackup-{}.zip",
        format_compact_timestamp(SystemTime::now())
    );
    let dialog = target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        .then(|| {
            app.dialog()
                .file()
                .add_filter("DesktopHub 完整迁移包", &["zip"])
                .set_file_name(&default_name)
        });

    tauri::async_runtime::spawn_blocking(move || {
        let path = match target_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(p) => ensure_zip_extension(PathBuf::from(p)),
            None => {
                let Some(file) = dialog.expect("对话框已构建").blocking_save_file() else {
                    return Ok(FullBackupExportResult {
                        cancelled: true,
                        zip_path: None,
                        file_size: 0,
                        exported_at: String::new(),
                        counts: FullBackupCounts::default(),
                        sanitized_secrets: Vec::new(),
                    });
                };
                ensure_zip_extension(file.into_path().map_err(|_| "只支持本地路径")?)
            }
        };

        let state = app.state::<AppState>();
        let data_dir = state.store.root().to_path_buf();
        reject_path_inside_data_dir(&path, &data_dir)?;
        let _gate = state
            .configuration_gate
            .lock()
            .map_err(|_| "配置正在写入，请稍后重试")?;
        export_zip_from_dir(&data_dir, &path, &frontend_payload)
    })
    .await
    .map_err(|_| "完整迁移包导出任务未完成".to_string())?
}

/// 选择并预检完整迁移包（`.zip`），未传 `zip_path` 时弹出原生打开对话框。
#[tauri::command]
pub async fn full_backup_inspect_zip(
    app: AppHandle,
    window: WebviewWindow,
    zip_path: Option<String>,
) -> Result<FullBackupInspectResult, String> {
    settings_only(&window)?;
    let dialog = zip_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        .then(|| {
            app.dialog()
                .file()
                .add_filter("DesktopHub 完整迁移包", &["zip"])
        });

    tauri::async_runtime::spawn_blocking(move || {
        let path = match zip_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(p) => PathBuf::from(p),
            None => {
                let Some(file) = dialog.expect("对话框已构建").blocking_pick_file() else {
                    return Ok(FullBackupInspectResult {
                        cancelled: true,
                        zip_path: None,
                        file_name: None,
                        file_size: 0,
                        exported_at: String::new(),
                        app_version: String::new(),
                        counts: FullBackupCounts::default(),
                        sanitized_secrets: Vec::new(),
                        warnings: Vec::new(),
                    });
                };
                file.into_path().map_err(|_| "只支持本地路径")?
            }
        };
        inspect_zip_file(&path)
    })
    .await
    .map_err(|_| "完整迁移包预检任务未完成".to_string())?
}

/// 按所选模块无损还原完整迁移包（`.zip`），还原前自动备份原文件并冻结内存覆写。
#[tauri::command]
pub async fn full_backup_import_zip(
    app: AppHandle,
    window: WebviewWindow,
    zip_path: String,
    options: FullBackupImportOptions,
) -> Result<FullBackupImportResult, String> {
    settings_only(&window)?;
    let trimmed = zip_path.trim().to_string();
    if trimmed.is_empty() {
        return Err("迁移包路径不能为空".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if state.store.is_frozen() {
            return Err("已完成数据迁移或还原，请先重启程序后再操作".into());
        }
        let data_dir = state.store.root().to_path_buf();
        let _gate = state
            .configuration_gate
            .lock()
            .map_err(|_| "配置正在写入，请稍后重试")?;
        let result = import_zip_into_dir(&data_dir, Path::new(&trimmed), &options)?;
        if result.requires_restart {
            state.store.freeze_until_restart();
        }
        Ok(result)
    })
    .await
    .map_err(|_| "完整迁移包还原任务未完成".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_test_dir(tag: &str) -> PathBuf {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        #[cfg(windows)]
        let base = if Path::new(r"D:\codex\DesktopHub-work\tmp").is_dir() {
            PathBuf::from(r"D:\codex\DesktopHub-work\tmp\full-backup-rust-tests")
        } else {
            PathBuf::from(r"D:\codex\DesktopHub-work\tmp\full-backup-rust-tests")
        };
        #[cfg(not(windows))]
        let base = std::env::temp_dir().join("full-backup-rust-tests");

        let dir = base.join(format!("{tag}-{}-{seq}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        dir
    }

    fn build_raw_zip_with_custom_entry(name: &str, data: &[u8], external_attr: u32) -> Vec<u8> {
        let name_bytes = name.as_bytes();
        let name_len = name_bytes.len() as u16;
        let data_len = data.len() as u32;
        let file_crc = crc32(data);
        let mut out = Vec::new();
        out.extend_from_slice(&ZIP_LFH_SIG.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&ZIP_FLAG_UTF8.to_le_bytes());
        out.extend_from_slice(&ZIP_METHOD_STORED.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&file_crc.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        let cd_offset = out.len() as u32;
        let mut central = Vec::new();
        central.extend_from_slice(&ZIP_CDH_SIG.to_le_bytes());
        central.extend_from_slice(&((3u16 << 8) | 20u16).to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&ZIP_FLAG_UTF8.to_le_bytes());
        central.extend_from_slice(&ZIP_METHOD_STORED.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&file_crc.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&external_attr.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(name_bytes);

        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(&ZIP_EOCD_SIG.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn zip_roundtrip_crc32_and_utf8_names() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        let mut entries = BTreeMap::new();
        entries.insert("data/配置.json".to_string(), br#"{"ok":true}"#.to_vec());
        entries.insert(
            "theme-assets/壁纸-深色.png".to_string(),
            vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3],
        );

        let zip_bytes = write_zip_bytes(&entries, SystemTime::now()).expect("打包 ZIP 失败");
        let flags = read_u16_le(&zip_bytes, 6).expect("读取 LFH 标志失败");
        assert_eq!(flags & ZIP_FLAG_UTF8, ZIP_FLAG_UTF8);

        let parsed = read_zip_bytes(&zip_bytes).expect("解包 ZIP 失败");
        assert_eq!(parsed, entries);
    }

    #[test]
    fn full_backup_export_inspect_import_roundtrip() {
        let root = temp_test_dir("roundtrip");
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        let zip_path = root.join("backup.zip");
        fs::create_dir_all(src_dir.join("theme-assets")).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        fs::write(src_dir.join("applications.json"), br#"{"apps":[{"id":"a1"}]}"#).unwrap();
        fs::write(src_dir.join("shortcuts.json"), br#"{"toggle":"Alt+Space"}"#).unwrap();
        fs::write(src_dir.join("snippets.json"), br#"{"entries":[{"id":"s1"}]}"#).unwrap();
        fs::write(src_dir.join("sticky-notes.json"), br#"{"categories":[{"id":"c1"}]}"#).unwrap();
        fs::write(
            src_dir.join("translation.json"),
            br#"{"providerId":"deepseek","model":"deepseek-chat","hasSecret":false}"#,
        )
        .unwrap();
        fs::write(
            src_dir.join("mail-accounts.json"),
            br#"{"accounts":{"qq":[{"address":"a@qq.com"}]}}"#,
        )
        .unwrap();
        fs::write(
            src_dir.join("flclash_routing.json"),
            br#"{"domainRules":[{"domain":"example.com"}],"appRules":[{"exe":"code.exe"}]}"#,
        )
        .unwrap();
        fs::write(
            src_dir.join("expenses.json"),
            br#"{"schemaVersion":1,"records":[{"id":"e1"},{"id":"e2"}]}"#,
        )
        .unwrap();
        // 应被跳过的临时/日志文件
        fs::write(src_dir.join("runtime.log"), b"log").unwrap();
        fs::write(src_dir.join("applications.json.tmp"), b"tmp").unwrap();
        fs::write(src_dir.join("expenses.json.bak"), b"bak").unwrap();

        let img_a = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 10, 20];
        let img_b = vec![0xFF, 0xD8, 0xFF, 0xE0, 30, 40, 50];
        fs::write(src_dir.join("theme-assets/0123456789abcdef.png"), &img_a).unwrap();
        fs::write(src_dir.join("theme-assets/fedcba9876543210.jpg"), &img_b).unwrap();
        fs::write(src_dir.join("theme-assets/index.json"), br#"{"count":2}"#).unwrap();
        fs::write(src_dir.join("theme-assets/ignored.tmp"), b"ignore").unwrap();

        let frontend_payload = serde_json::json!({
            "schemaVersion": 1,
            "customThemePresetCount": 2,
            "storage": {
                "desktophub-lite-theme-custom-presets-v1": "{\"activePresetId\":\"p1\",\"presets\":[{\"id\":\"p1\"},{\"id\":\"p2\"}]}"
            }
        });

        let exported =
            export_zip_from_dir(&src_dir, &zip_path, &frontend_payload).expect("导出迁移包失败");
        assert!(!exported.cancelled);
        assert_eq!(exported.counts.config_files, 6);
        assert_eq!(exported.counts.routing_rules, 2);
        assert_eq!(exported.counts.expense_records, 2);
        assert_eq!(exported.counts.theme_assets, 3);
        assert_eq!(exported.counts.custom_theme_presets, 2);
        assert!(exported
            .sanitized_secrets
            .iter()
            .any(|s| s.contains("邮箱授权码")));

        let inspected = inspect_zip_file(&zip_path).expect("预检迁移包失败");
        assert_eq!(inspected.counts, exported.counts);
        assert!(inspected.warnings.is_empty());

        let imported = import_zip_into_dir(&dst_dir, &zip_path, &FullBackupImportOptions::default())
            .expect("导入迁移包失败");
        assert_eq!(imported.restored_configs, 6);
        assert!(imported.restored_routing);
        assert!(imported.restored_expenses);
        assert_eq!(imported.restored_theme_assets, 3);
        assert!(imported.restored_frontend_preferences);
        assert!(imported.requires_restart);
        assert_eq!(
            fs::read(dst_dir.join("theme-assets/0123456789abcdef.png")).unwrap(),
            img_a
        );
        assert!(!dst_dir.join("runtime.log").exists());
        assert!(!dst_dir.join("applications.json.tmp").exists());
        assert!(!dst_dir.join("theme-assets/ignored.tmp").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitizes_secrets_on_export_and_preserves_local_api_key_on_import() {
        let root = temp_test_dir("secrets");
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        let zip_path = root.join("secrets.zip");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        fs::write(
            src_dir.join("translation.json"),
            br#"{"providerId":"openai","model":"gpt-4.1-mini","apiKey":"sk-source-secret","hasSecret":true}"#,
        )
        .unwrap();
        fs::write(
            dst_dir.join("translation.json"),
            br#"{"providerId":"openai","model":"gpt-4o-mini","apiKey":"sk-target-keep","hasSecret":true}"#,
        )
        .unwrap();

        let exported = export_zip_from_dir(&src_dir, &zip_path, &serde_json::json!({}))
            .expect("导出脱敏迁移包失败");
        assert!(exported
            .sanitized_secrets
            .iter()
            .any(|s| s.contains("apiKey")));
        assert!(exported
            .sanitized_secrets
            .iter()
            .any(|s| s.contains("翻译 API 密钥")));

        let zip_entries = read_zip_bytes(&fs::read(&zip_path).unwrap()).unwrap();
        let archived_tr: Value = serde_json::from_slice(&zip_entries["data/translation.json"]).unwrap();
        assert_eq!(archived_tr["apiKey"], "");
        assert_eq!(archived_tr["hasSecret"], false);

        import_zip_into_dir(&dst_dir, &zip_path, &FullBackupImportOptions::default())
            .expect("导入失败");
        let restored: Value =
            serde_json::from_slice(&fs::read(dst_dir.join("translation.json")).unwrap()).unwrap();
        assert_eq!(restored["model"], "gpt-4.1-mini");
        assert_eq!(restored["apiKey"], "sk-target-keep");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_zip_slip_path_traversal_and_symlinks() {
        let evil_paths = [
            "../evil.txt",
            "/abs/evil.txt",
            "C:\\evil.txt",
            "a\\..\\evil.txt",
            "data/CON.json",
        ];
        for path in evil_paths {
            let bytes = build_raw_zip_with_custom_entry(path, b"boom", ZIP_UNIX_FILE_ATTR);
            assert!(read_zip_bytes(&bytes).is_err(), "应当拦截恶意路径: {path}");
        }

        let symlink_zip =
            build_raw_zip_with_custom_entry("data/link.json", b"/etc/passwd", 0xA1FF_0000);
        assert!(
            read_zip_bytes(&symlink_zip).is_err(),
            "应当拦截 Unix 符号链接条目"
        );
    }

    #[test]
    fn rejects_corrupted_crc_and_invalid_zip_without_touching_target() {
        let root = temp_test_dir("corrupt");
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        let zip_path = root.join("good.zip");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        fs::write(src_dir.join("applications.json"), br#"{"apps":[{"id":"new"}]}"#).unwrap();
        let original_bytes = br#"{"apps":[{"id":"keep-me"}]}"#.to_vec();
        fs::write(dst_dir.join("applications.json"), &original_bytes).unwrap();

        export_zip_from_dir(&src_dir, &zip_path, &serde_json::json!({})).unwrap();
        let mut tampered = fs::read(&zip_path).unwrap();
        let marker = b"new";
        let pos = tampered
            .windows(marker.len())
            .position(|w| w == marker)
            .expect("应定位到数据字节");
        tampered[pos] = b'X';
        let bad_zip = root.join("tampered.zip");
        fs::write(&bad_zip, tampered).unwrap();

        assert!(inspect_zip_file(&bad_zip).is_err());
        assert!(
            import_zip_into_dir(&dst_dir, &bad_zip, &FullBackupImportOptions::default()).is_err()
        );
        assert_eq!(
            fs::read(dst_dir.join("applications.json")).unwrap(),
            original_bytes
        );

        let garbage_zip = root.join("garbage.zip");
        fs::write(&garbage_zip, b"not a zip archive at all").unwrap();
        assert!(
            import_zip_into_dir(&dst_dir, &garbage_zip, &FullBackupImportOptions::default())
                .is_err()
        );
        assert_eq!(
            fs::read(dst_dir.join("applications.json")).unwrap(),
            original_bytes
        );
        assert!(!dst_dir.join("backups").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn creates_pre_restore_snapshot_before_overwriting() {
        let root = temp_test_dir("snapshot");
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        let zip_path = root.join("pack.zip");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let old_apps = br#"{"apps":[{"id":"old-app"}]}"#.to_vec();
        let new_apps = br#"{"apps":[{"id":"new-app"}]}"#.to_vec();
        fs::write(dst_dir.join("applications.json"), &old_apps).unwrap();
        fs::write(src_dir.join("applications.json"), &new_apps).unwrap();

        export_zip_from_dir(&src_dir, &zip_path, &serde_json::json!({})).unwrap();
        let res = import_zip_into_dir(&dst_dir, &zip_path, &FullBackupImportOptions::default())
            .expect("导入失败");
        let snap_dir = PathBuf::from(res.backup_dir.expect("应生成快照目录"));
        let snap_str = snap_dir.to_string_lossy();
        assert!(snap_str.contains("backups"));
        assert!(snap_str.contains("pre-restore-"));
        assert_eq!(fs::read(snap_dir.join("applications.json")).unwrap(), old_apps);
        assert!(snap_dir.join("snapshot-meta.json").is_file());
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(dst_dir.join("applications.json")).unwrap())
                .unwrap(),
            serde_json::from_slice::<Value>(&new_apps).unwrap()
        );

        let _ = fs::remove_dir_all(&root);
    }
}
