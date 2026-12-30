//! 自定义主题图片资产本地存储模块。
//!
//! 职责：
//! - 将前端上传或导入的图片按 SHA-256 前 16 位去重落盘至 `<数据根目录>/theme-assets/<id>.<ext>`；
//! - 严格执行魔数校验（仅允许 PNG / JPEG / WebP / AVIF，拒绝 SVG / HTML / JS）；
//! - 提供原子写入、体积上限校验、读取、列表、删除、孤儿清理与完整单元测试。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::storage::write_file_atomic;
use crate::AppState;

/// 主题图片资产子目录名（相对于应用数据根目录，如 `D:\DesktopHub-Data\theme-assets`）。
pub const THEME_ASSETS_DIR: &str = "theme-assets";
/// 单张图片资产体积上限（2 MiB）。
pub const MAX_ASSET_BYTES: usize = 2 * 1024 * 1024;
/// 资产目录允许保存的最大文件数。
pub const MAX_ASSETS_COUNT: usize = 128;

/// `.dhtheme` 单文件主题包安全上限（对齐提案第 8.2 节）。
pub const MAX_THEME_PACK_BYTES: usize = 12 * 1024 * 1024;
pub const MAX_THEME_PACK_UNCOMPRESSED_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_THEME_PACK_ENTRIES: usize = 32;
pub const MAX_THEME_PACK_JSON_BYTES: usize = 4 * 1024 * 1024;

const ZIP_LFH_SIG: u32 = 0x0403_4B50;
const ZIP_CDH_SIG: u32 = 0x0201_4B50;
const ZIP_EOCD_SIG: u32 = 0x0605_4B50;
const ZIP_FLAG_ENCRYPTED: u16 = 0x0001;
const ZIP_FLAG_DATA_DESCRIPTOR: u16 = 0x0008;
const ZIP_FLAG_UTF8: u16 = 0x0800;
const ZIP_METHOD_STORED: u16 = 0;
const ZIP_UNIX_FILE_ATTR: u32 = 0x81A4_0000;

const ALLOWED_EXTENSIONS: [&str; 4] = ["webp", "png", "jpg", "avif"];

/// `.dhtheme` 主题包导出返回值。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThemePackExportResult {
    pub cancelled: bool,
    pub pack_path: Option<String>,
    pub file_size: u64,
    pub asset_count: usize,
}

/// `.dhtheme` 主题包导入返回值。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThemePackImportResult {
    pub cancelled: bool,
    pub pack_path: Option<String>,
    pub file_name: Option<String>,
    pub theme_json: Option<Value>,
    pub asset_map: BTreeMap<String, ThemeAssetMeta>,
    pub asset_count: usize,
}

/// IEEE 802.3 CRC32 标准 256 项查找表（编译期生成，零运行时开销）。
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
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        let idx = ((crc ^ (b as u32)) & 0xFF) as usize;
        crc = (crc >> 8) ^ CRC32_TABLE[idx];
    }
    !crc
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, String> {
    let end = offset.checked_add(2).ok_or("主题包 ZIP 结构越界")?;
    let slice = bytes.get(offset..end).ok_or("主题包 ZIP 内容不完整")?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let end = offset.checked_add(4).ok_or("主题包 ZIP 结构越界")?;
    let slice = bytes.get(offset..end).ok_or("主题包 ZIP 内容不完整")?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// 判断是否为合法的 64 位小写十六进制 SHA-256 哈希串。
fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 严格校验 `.dhtheme` 包内条目路径白名单，仅允许：
/// - `theme.json`
/// - `preview.webp`
/// - `assets/[0-9a-f]{64}\.(webp|jpg|jpeg|png|avif)`
/// 彻底拦截 Zip Slip、`..`、盘符、反斜杠、控制字符与 `.svg`/`.html`/`.js`。
fn validate_theme_pack_entry_name(name: &str) -> Result<Option<(String, String)>, String> {
    if name.is_empty() || name.len() > 160 {
        return Err("主题包包含非法路径长度".to_string());
    }
    if name.starts_with('/')
        || name.starts_with('\\')
        || name.ends_with('/')
        || name.contains('\\')
        || name.contains("..")
        || name.contains(':')
        || name.chars().any(|c| c == '\0' || c.is_control())
    {
        return Err(format!("主题包包含非法路径：{name}"));
    }
    if name == "theme.json" || name == "preview.webp" {
        return Ok(None);
    }
    let Some(rest) = name.strip_prefix("assets/") else {
        return Err(format!("主题包包含非白名单文件：{name}"));
    };
    if rest.contains('/') {
        return Err(format!("主题包资产路径不允许嵌套子目录：{name}"));
    }
    let Some((stem, ext)) = rest.split_once('.') else {
        return Err(format!("主题包资产缺少后缀：{name}"));
    };
    if !is_sha256_hex(stem) {
        return Err(format!("主题包资产文件名必须为 SHA-256 哈希：{name}"));
    }
    if !matches!(ext, "webp" | "jpg" | "jpeg" | "png" | "avif") {
        return Err(format!("主题包禁止包含此类型文件：{name}"));
    }
    Ok(Some((stem.to_string(), ext.to_string())))
}

/// 判断扩展名是否与嗅探出的真实图片格式匹配（兼容 jpg / jpeg）。
fn ext_matches_detected(ext: &str, detected_ext: &str) -> bool {
    if ext == "jpeg" {
        return detected_ext == "jpg";
    }
    ext == detected_ext
}

/// 将内存条目表打包为无压缩标准 PKZIP32（STORED + UTF-8）字节流。
fn write_pack_zip_bytes(entries: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>, String> {
    if entries.len() > MAX_THEME_PACK_ENTRIES {
        return Err(format!("主题包条目数量超过上限（最多 {MAX_THEME_PACK_ENTRIES} 个）"));
    }
    let mut total_uncompressed = 0usize;
    for (name, data) in entries {
        validate_theme_pack_entry_name(name)?;
        total_uncompressed = total_uncompressed
            .checked_add(data.len())
            .ok_or("主题包体积计算溢出")?;
        if total_uncompressed > MAX_THEME_PACK_UNCOMPRESSED_BYTES {
            return Err("主题包解压总体积超过 32 MB 上限".to_string());
        }
    }

    let dos_date: u16 = (46u16 << 9) | (12u16 << 5) | 25u16;
    let dos_time: u16 = 0;

    let mut out = Vec::with_capacity(total_uncompressed + entries.len() * 128 + 32);
    let mut central = Vec::with_capacity(entries.len() * 96);

    for (name, data) in entries {
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len()).map_err(|_| "条目路径过长")?;
        let data_len = u32::try_from(data.len()).map_err(|_| "单文件超过 ZIP32 上限")?;
        let local_offset = u32::try_from(out.len()).map_err(|_| "主题包超过 ZIP32 上限")?;
        let file_crc = crc32(data);

        // Local File Header (30 bytes)
        out.extend_from_slice(&ZIP_LFH_SIG.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&ZIP_FLAG_UTF8.to_le_bytes());
        out.extend_from_slice(&ZIP_METHOD_STORED.to_le_bytes());
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&file_crc.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central Directory Header (46 bytes)
        central.extend_from_slice(&ZIP_CDH_SIG.to_le_bytes());
        central.extend_from_slice(&((3u16 << 8) | 20u16).to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&ZIP_FLAG_UTF8.to_le_bytes());
        central.extend_from_slice(&ZIP_METHOD_STORED.to_le_bytes());
        central.extend_from_slice(&dos_time.to_le_bytes());
        central.extend_from_slice(&dos_date.to_le_bytes());
        central.extend_from_slice(&file_crc.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&ZIP_UNIX_FILE_ATTR.to_le_bytes());
        central.extend_from_slice(&local_offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let cd_offset = u32::try_from(out.len()).map_err(|_| "中央目录偏移超过 ZIP32 上限")?;
    let cd_size = u32::try_from(central.len()).map_err(|_| "中央目录大小超过 ZIP32 上限")?;
    let entry_count = u16::try_from(entries.len()).map_err(|_| "条目数量超过 ZIP32 上限")?;
    out.extend_from_slice(&central);

    // End of Central Directory (22 bytes)
    out.extend_from_slice(&ZIP_EOCD_SIG.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());

    if out.len() > MAX_THEME_PACK_BYTES {
        return Err("主题包压缩后超过 12 MB 上限".to_string());
    }
    Ok(out)
}

/// 解析并严格校验 `.dhtheme` PKZIP32（STORED）字节流。
fn read_pack_zip_bytes(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    if bytes.len() > MAX_THEME_PACK_BYTES {
        return Err("主题包文件超过 12 MB 上限".to_string());
    }
    if bytes.len() < 22 || read_u32_le(bytes, 0)? != ZIP_LFH_SIG {
        return Err("不是有效的 .dhtheme 主题包（ZIP 魔数校验失败）".to_string());
    }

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
    let eocd_pos = eocd_pos.ok_or("不是有效的 .dhtheme 主题包（未找到目录尾记录）")?;

    let disk_num = read_u16_le(bytes, eocd_pos + 4)?;
    let cd_disk = read_u16_le(bytes, eocd_pos + 6)?;
    let entries_on_disk = read_u16_le(bytes, eocd_pos + 8)? as usize;
    let total_entries = read_u16_le(bytes, eocd_pos + 10)? as usize;
    let cd_size = read_u32_le(bytes, eocd_pos + 12)? as usize;
    let cd_offset = read_u32_le(bytes, eocd_pos + 16)? as usize;

    if disk_num != 0 || cd_disk != 0 || entries_on_disk != total_entries {
        return Err("不支持分卷主题包".to_string());
    }
    if total_entries == 0 || total_entries > MAX_THEME_PACK_ENTRIES {
        return Err(format!("主题包条目数量异常（允许 1–{MAX_THEME_PACK_ENTRIES} 个）"));
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or("主题包中央目录边界溢出")?;
    if cd_end > eocd_pos {
        return Err("主题包中央目录已损坏或被截断".to_string());
    }

    let mut out = BTreeMap::new();
    let mut cursor = cd_offset;
    let mut total_uncompressed = 0usize;

    for _ in 0..total_entries {
        let header_end = cursor.checked_add(46).ok_or("主题包中央目录条目越界")?;
        if header_end > cd_end || read_u32_le(bytes, cursor)? != ZIP_CDH_SIG {
            return Err("主题包中央目录条目损坏".to_string());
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

        let name_end = header_end.checked_add(name_len).ok_or("主题包条目名越界")?;
        let next_cursor = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or("主题包扩展字段越界")?;
        if next_cursor > cd_end {
            return Err("主题包条目超出中央目录边界".to_string());
        }
        if (flags & ZIP_FLAG_ENCRYPTED) != 0 {
            return Err("不支持加密的主题包".to_string());
        }
        if method != ZIP_METHOD_STORED {
            return Err(format!("暂不支持此压缩方法（{method}），请使用标准 .dhtheme 包"));
        }
        let os_made_by = version_made_by >> 8;
        if os_made_by == 3 && ((external_attr >> 16) & 0xF000) == 0xA000 {
            return Err("主题包包含符号链接条目，已拒绝导入".to_string());
        }

        let name = std::str::from_utf8(&bytes[header_end..name_end])
            .map_err(|_| "主题包包含非 UTF-8 文件名")?
            .to_string();
        validate_theme_pack_entry_name(&name)?;
        if out.contains_key(&name) {
            return Err(format!("主题包包含重复条目：{name}"));
        }
        if comp_size != uncomp_size {
            return Err(format!("主题包条目尺寸不一致：{name}"));
        }
        total_uncompressed = total_uncompressed
            .checked_add(uncomp_size)
            .ok_or("主题包解压总体积溢出")?;
        if total_uncompressed > MAX_THEME_PACK_UNCOMPRESSED_BYTES {
            return Err("主题包解压总体积超过 32 MB 上限".to_string());
        }

        let lfh_end = local_offset.checked_add(30).ok_or("本地文件头偏移溢出")?;
        if lfh_end > cd_offset || read_u32_le(bytes, local_offset)? != ZIP_LFH_SIG {
            return Err(format!("主题包本地文件头损坏：{name}"));
        }
        let lfh_flags = read_u16_le(bytes, local_offset + 6)?;
        let lfh_method = read_u16_le(bytes, local_offset + 8)?;
        let lfh_crc = read_u32_le(bytes, local_offset + 14)?;
        let lfh_comp = read_u32_le(bytes, local_offset + 18)? as usize;
        let lfh_uncomp = read_u32_le(bytes, local_offset + 22)? as usize;
        let lfh_name_len = read_u16_le(bytes, local_offset + 26)? as usize;
        let lfh_extra_len = read_u16_le(bytes, local_offset + 28)? as usize;
        if (lfh_flags & ZIP_FLAG_ENCRYPTED) != 0 || lfh_method != ZIP_METHOD_STORED {
            return Err(format!("主题包本地文件头标志异常：{name}"));
        }
        if (lfh_flags & ZIP_FLAG_DATA_DESCRIPTOR) == 0
            && (lfh_crc != expected_crc || lfh_comp != comp_size || lfh_uncomp != uncomp_size)
        {
            return Err(format!("主题包本地头与中央目录不一致：{name}"));
        }
        let lfh_name_end = lfh_end.checked_add(lfh_name_len).ok_or("本地文件名越界")?;
        let data_start = lfh_name_end
            .checked_add(lfh_extra_len)
            .ok_or("数据偏移溢出")?;
        let data_end = data_start.checked_add(uncomp_size).ok_or("数据结束偏移溢出")?;
        if data_end > cd_offset || &bytes[lfh_end..lfh_name_end] != name.as_bytes() {
            return Err(format!("主题包数据区损坏：{name}"));
        }

        let data = &bytes[data_start..data_end];
        if crc32(data) != expected_crc {
            return Err(format!("主题包 CRC32 校验失败：{name}"));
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

fn ensure_dhtheme_extension(mut path: PathBuf) -> PathBuf {
    let ok = path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("dhtheme"));
    if !ok {
        let mut name = path.file_name().unwrap_or_default().to_os_string();
        name.push(".dhtheme");
        path.set_file_name(name);
    }
    path
}

fn sanitize_pack_file_name(raw: Option<String>) -> String {
    let cleaned = raw
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') && !c.is_control())
        .collect::<String>();
    let base = if cleaned.is_empty() {
        "desktophub-theme.dhtheme".to_string()
    } else if cleaned.to_ascii_lowercase().ends_with(".dhtheme") {
        cleaned
    } else {
        format!("{cleaned}.dhtheme")
    };
    base
}

fn reject_path_inside_data_dir(target: &Path, data_dir: &Path) -> Result<(), String> {
    let Some(parent) = target.parent() else {
        return Err("保存位置无效".to_string());
    };
    let parent_canon = parent.canonicalize().map_err(|_| "无法读取保存目录".to_string())?;
    let root_canon = data_dir.canonicalize().map_err(|_| "无法读取数据目录".to_string())?;
    if parent_canon.starts_with(root_canon) {
        return Err("请选择应用数据目录之外的保存位置".to_string());
    }
    Ok(())
}

/// 已落盘的主题图片资产元数据。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThemeAssetMeta {
    pub id: String,
    pub mime: String,
    pub ext: String,
    pub sha256: String,
    pub bytes: usize,
    pub file_name: String,
}

/// 读取图片资产时返回的数据包（含元数据与纯 base64 内容）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThemeAssetPayload {
    pub meta: ThemeAssetMeta,
    pub data_base64: String,
}

/// 资产目录完整路径。
fn assets_dir(root: &Path) -> PathBuf {
    root.join(THEME_ASSETS_DIR)
}

/// 将 `image/jpg` 统一归一化为 `image/jpeg`。
fn normalize_mime(mime: &str) -> String {
    let lower = mime.trim().to_ascii_lowercase();
    if lower == "image/jpg" {
        "image/jpeg".to_string()
    } else {
        lower
    }
}

/// 基于文件头魔数嗅探图片真实格式，严禁信任扩展名或前端声明。
pub fn detect_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    // PNG: 8 字节签名
    if bytes.len() >= 8
        && bytes[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    {
        return Some(("image/png", "png"));
    }
    // JPEG: SOI 签名
    if bytes.len() >= 3 && bytes[..3] == [0xFF, 0xD8, 0xFF] {
        return Some(("image/jpeg", "jpg"));
    }
    // WebP: RIFF....WEBP
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", "webp"));
    }
    // AVIF: ISO BMFF ftyp box 且 brand 含 avif / avis / mif1
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let header_end = bytes.len().min(32);
        let window = &bytes[8..header_end];
        if window.windows(4).any(|w| w == b"avif" || w == b"avis" || w == b"mif1") {
            return Some(("image/avif", "avif"));
        }
    }
    None
}

/// 校验资产 ID，仅允许 16–64 位小写十六进制字符，彻底杜绝路径穿越。
pub fn validate_asset_id(id: &str) -> Result<(), String> {
    let len = id.len();
    if !(16..=64).contains(&len) {
        return Err("资产 ID 长度无效".to_string());
    }
    if !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("资产 ID 包含非法字符".to_string());
    }
    Ok(())
}

/// 拆分可能带 `data:image/...;base64,` 前缀的输入为 `(可选声明 MIME, 纯 base64)`。
fn strip_data_url_prefix(input: &str) -> Result<(Option<String>, &str), String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("图片数据为空".to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("data:") {
        let Some((header, body)) = rest.split_once(',') else {
            return Err("图片 Data URL 格式无效".to_string());
        };
        let header_lower = header.to_ascii_lowercase();
        if !header_lower.ends_with(";base64") {
            return Err("仅支持 Base64 编码的图片数据".to_string());
        }
        let mime_part = header_lower.trim_end_matches(";base64").trim();
        let declared = if mime_part.is_empty() {
            None
        } else {
            Some(normalize_mime(mime_part))
        };
        Ok((declared, body.trim()))
    } else {
        Ok((None, trimmed))
    }
}

/// 计算字节数组完整 SHA-256 十六进制串（小写）。
fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// 在指定资产目录下按 ID 查找匹配的既有资产路径。
fn find_asset_file(dir: &Path, id: &str) -> Option<(PathBuf, &'static str)> {
    for ext in ALLOWED_EXTENSIONS {
        let candidate = dir.join(format!("{id}.{ext}"));
        if candidate.is_file() {
            return Some((candidate, ext));
        }
    }
    None
}

/// 构造资产元数据。
fn build_meta(id: String, mime: &str, ext: &str, sha256: String, bytes: usize) -> ThemeAssetMeta {
    let file_name = format!("{id}.{ext}");
    ThemeAssetMeta {
        id,
        mime: mime.to_string(),
        ext: ext.to_string(),
        sha256,
        bytes,
        file_name,
    }
}

/// 将图片 Base64（支持纯 Base64 或 Data URL）校验去重后原子落盘至 `<root>/theme-assets/`。
pub fn save_theme_asset_in_dir(
    root: &Path,
    data_base64: &str,
    expected_mime: Option<&str>,
) -> Result<ThemeAssetMeta, String> {
    let (prefix_mime, raw_b64) = strip_data_url_prefix(data_base64)?;
    // 粗略估算 Base64 字节上限，避免超大恶意输入占用内存解码
    let max_b64_len = (MAX_ASSET_BYTES * 4) / 3 + 128;
    if raw_b64.len() > max_b64_len {
        return Err(format!("图片体积超过上限（最大 {} MB）", MAX_ASSET_BYTES / 1024 / 1024));
    }

    let bytes = STANDARD
        .decode(raw_b64)
        .map_err(|_| "图片 Base64 解码失败".to_string())?;
    if bytes.is_empty() {
        return Err("图片内容为空".to_string());
    }
    if bytes.len() > MAX_ASSET_BYTES {
        return Err(format!("图片体积超过上限（最大 {} MB）", MAX_ASSET_BYTES / 1024 / 1024));
    }

    let Some((detected_mime, ext)) = detect_image_format(&bytes) else {
        return Err("仅允许 PNG / JPEG / WebP / AVIF 图片格式".to_string());
    };

    if let Some(exp) = expected_mime.map(normalize_mime).filter(|s| !s.is_empty()) {
        if exp != detected_mime {
            return Err(format!("图片真实格式（{detected_mime}）与声明类型（{exp}）不一致"));
        }
    }
    if let Some(pref) = prefix_mime {
        if pref != detected_mime {
            return Err(format!("图片真实格式（{detected_mime}）与 Data URL 声明（{pref}）不一致"));
        }
    }

    let sha256 = sha256_hex(&bytes);
    let id = sha256[..16].to_string();
    let dir = assets_dir(root);
    fs::create_dir_all(&dir).map_err(|_| "无法创建主题图片资产目录".to_string())?;

    let target = dir.join(format!("{id}.{ext}"));
    if target.is_file() {
        // 同哈希资产已存在，直接去重复用
        return Ok(build_meta(id, detected_mime, ext, sha256, bytes.len()));
    }

    let current_count = list_theme_assets_in_dir(root)?.len();
    if current_count >= MAX_ASSETS_COUNT {
        return Err(format!("主题图片资产数量已达上限（最多 {MAX_ASSETS_COUNT} 张）"));
    }

    write_file_atomic(&target, &bytes)?;
    Ok(build_meta(id, detected_mime, ext, sha256, bytes.len()))
}

/// 按 ID 读取已落盘的主题图片资产（重新校验魔数防篡改）。
pub fn load_theme_asset_in_dir(
    root: &Path,
    asset_id: &str,
) -> Result<Option<ThemeAssetPayload>, String> {
    let clean_id = asset_id.trim();
    validate_asset_id(clean_id)?;
    let dir = assets_dir(root);
    let Some((path, _)) = find_asset_file(&dir, clean_id) else {
        return Ok(None);
    };
    let bytes = fs::read(&path).map_err(|_| "读取主题图片资产失败".to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_ASSET_BYTES {
        return Err("主题图片资产体积异常".to_string());
    }
    let Some((detected_mime, ext)) = detect_image_format(&bytes) else {
        return Err("主题图片资产格式已损坏".to_string());
    };
    let sha256 = sha256_hex(&bytes);
    let meta = build_meta(clean_id.to_string(), detected_mime, ext, sha256, bytes.len());
    let data_base64 = STANDARD.encode(&bytes);
    Ok(Some(ThemeAssetPayload { meta, data_base64 }))
}

/// 按 ID 删除主题图片资产，返回是否实际删除了文件。
pub fn delete_theme_asset_in_dir(root: &Path, asset_id: &str) -> Result<bool, String> {
    let clean_id = asset_id.trim();
    validate_asset_id(clean_id)?;
    let dir = assets_dir(root);
    if !dir.exists() {
        return Ok(false);
    }
    let mut removed = false;
    for ext in ALLOWED_EXTENSIONS {
        let candidate = dir.join(format!("{clean_id}.{ext}"));
        if candidate.is_file() {
            fs::remove_file(&candidate).map_err(|_| "删除主题图片资产失败".to_string())?;
            removed = true;
        }
    }
    Ok(removed)
}

/// 列出资产目录下全部有效的主题图片资产元数据。
pub fn list_theme_assets_in_dir(root: &Path) -> Result<Vec<ThemeAssetMeta>, String> {
    let dir = assets_dir(root);
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(&dir).map_err(|_| "无法读取主题图片资产目录".to_string())?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if validate_asset_id(stem).is_err() {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > MAX_ASSET_BYTES {
            continue;
        }
        let Some((mime, ext)) = detect_image_format(&bytes) else {
            continue;
        };
        let sha256 = sha256_hex(&bytes);
        out.push(build_meta(stem.to_string(), mime, ext, sha256, bytes.len()));
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

/// 清理未被 `referenced_ids` 引用的孤儿图片文件，返回实际删除数量。
pub fn prune_orphan_assets_in_dir(
    root: &Path,
    referenced_ids: &[String],
) -> Result<usize, String> {
    let dir = assets_dir(root);
    if !dir.exists() {
        return Ok(0);
    }
    let keep: HashSet<String> = referenced_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| validate_asset_id(s).is_ok())
        .collect();
    let mut removed = 0usize;
    let entries = fs::read_dir(&dir).map_err(|_| "无法读取主题图片资产目录".to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !ALLOWED_EXTENSIONS.contains(&ext) || validate_asset_id(stem).is_err() {
            continue;
        }
        if !keep.contains(stem) && fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// 保存主题图片资产到本地数据目录并返回去重后的元数据。
#[tauri::command(async)]
pub fn theme_asset_save(
    app: AppHandle,
    data_base64: String,
    mime: Option<String>,
) -> Result<ThemeAssetMeta, String> {
    let state = app.state::<AppState>();
    if state.store.is_frozen() {
        return Err("已完成数据迁移或切换，请重启程序后再保存主题图片".to_string());
    }
    save_theme_asset_in_dir(state.store.root(), &data_base64, mime.as_deref())
}

/// 按资产 ID 读取本地主题图片资产。
#[tauri::command(async)]
pub fn theme_asset_load(
    app: AppHandle,
    asset_id: String,
) -> Result<Option<ThemeAssetPayload>, String> {
    let state = app.state::<AppState>();
    load_theme_asset_in_dir(state.store.root(), &asset_id)
}

/// 按资产 ID 删除本地主题图片资产。
#[tauri::command]
pub fn theme_asset_delete(app: AppHandle, asset_id: String) -> Result<bool, String> {
    let state = app.state::<AppState>();
    if state.store.is_frozen() {
        return Err("已完成数据迁移或切换，请重启程序后再删除主题图片".to_string());
    }
    delete_theme_asset_in_dir(state.store.root(), &asset_id)
}

/// 列出本地已保存的全部主题图片资产元数据。
#[tauri::command(async)]
pub fn theme_asset_list(app: AppHandle) -> Result<Vec<ThemeAssetMeta>, String> {
    let state = app.state::<AppState>();
    list_theme_assets_in_dir(state.store.root())
}

/// 清理未被当前或预设引用的孤儿主题图片资产。
#[tauri::command(async)]
pub fn theme_asset_prune(app: AppHandle, referenced_ids: Vec<String>) -> Result<usize, String> {
    let state = app.state::<AppState>();
    if state.store.is_frozen() {
        return Err("已完成数据迁移或切换，请重启程序后再清理主题图片".to_string());
    }
    prune_orphan_assets_in_dir(state.store.root(), &referenced_ids)
}

/// 将主题 JSON 与引用的本地图片资产打包为 `.dhtheme`（纯路径函数，便于单元测试）。
pub fn export_theme_pack_to_path(
    root: &Path,
    theme_json: &Value,
    asset_ids: &[String],
    target_path: &Path,
) -> Result<ThemePackExportResult, String> {
    let mut doc = theme_json.clone();
    let Some(doc_obj) = doc.as_object_mut() else {
        return Err("主题配置必须为 JSON 对象".to_string());
    };

    let mut candidate_ids = Vec::new();
    let mut seen_ids = HashSet::new();
    for raw_id in asset_ids {
        let trimmed = raw_id.trim();
        if validate_asset_id(trimmed).is_ok() && seen_ids.insert(trimmed.to_string()) {
            candidate_ids.push(trimmed.to_string());
        }
    }
    if let Some(assets_obj) = doc_obj.get("assets").and_then(|v| v.as_object()) {
        for key in assets_obj.keys() {
            if validate_asset_id(key).is_ok() && seen_ids.insert(key.clone()) {
                candidate_ids.push(key.clone());
            }
        }
    }

    let dir = assets_dir(root);
    let mut zip_entries = BTreeMap::new();
    let mut rewritten_assets = Map::new();
    let mut asset_files = Map::new();
    let mut exported_hashes = HashSet::new();

    for id in candidate_ids {
        let existing_dims = doc_obj
            .get("assets")
            .and_then(|v| v.as_object())
            .and_then(|m| m.get(&id))
            .and_then(|v| v.as_object())
            .map(|m| {
                let w = m.get("width").and_then(|x| x.as_u64()).unwrap_or(0);
                let h = m.get("height").and_then(|x| x.as_u64()).unwrap_or(0);
                (w, h)
            })
            .unwrap_or((0, 0));

        // 优先从本地 theme-assets 目录读取，缺失时允许从传入 JSON assets[id].data 回退读取
        let raw_bytes = if let Some((path, _)) = find_asset_file(&dir, &id) {
            Some(fs::read(&path).map_err(|_| format!("读取主题资产失败：{id}"))?)
        } else if let Some(b64) = doc_obj
            .get("assets")
            .and_then(|v| v.as_object())
            .and_then(|m| m.get(&id))
            .and_then(|v| v.as_object())
            .and_then(|m| m.get("data"))
            .and_then(|v| v.as_str())
        {
            let (_, raw_b64) = strip_data_url_prefix(b64)?;
            Some(STANDARD.decode(raw_b64).map_err(|_| format!("主题资产 Base64 无效：{id}"))?)
        } else {
            None
        };

        let Some(bytes) = raw_bytes else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > MAX_ASSET_BYTES {
            return Err(format!("主题资产体积超出上限：{id}"));
        }
        let Some((mime, ext)) = detect_image_format(&bytes) else {
            return Err(format!("主题资产格式非法，仅允许 PNG/JPEG/WebP/AVIF：{id}"));
        };
        let sha256 = sha256_hex(&bytes);
        let short_id = sha256[..16].to_string();
        let entry_path = format!("assets/{sha256}.{ext}");

        if exported_hashes.insert(sha256.clone()) {
            zip_entries.insert(entry_path.clone(), bytes.clone());
        }
        asset_files.insert(short_id.clone(), Value::String(entry_path.clone()));
        let mut meta_obj = Map::new();
        meta_obj.insert("id".to_string(), Value::String(short_id.clone()));
        meta_obj.insert("mime".to_string(), Value::String(mime.to_string()));
        meta_obj.insert("sha256".to_string(), Value::String(sha256));
        meta_obj.insert("bytes".to_string(), Value::Number((bytes.len() as u64).into()));
        meta_obj.insert("width".to_string(), Value::Number(existing_dims.0.into()));
        meta_obj.insert("height".to_string(), Value::Number(existing_dims.1.into()));
        meta_obj.insert("file".to_string(), Value::String(entry_path));
        rewritten_assets.insert(short_id, Value::Object(meta_obj));
    }

    // 清除 params 中可能冗余的内嵌 bgImageDataUrl，避免主题包体积翻倍
    if let Some(params_obj) = doc_obj.get_mut("params").and_then(|v| v.as_object_mut()) {
        params_obj.insert("bgImageDataUrl".to_string(), Value::String(String::new()));
    }
    doc_obj.insert("assets".to_string(), Value::Object(rewritten_assets));
    doc_obj.insert("assetFiles".to_string(), Value::Object(asset_files));

    let json_bytes = serde_json::to_vec_pretty(&doc).map_err(|_| "主题 JSON 序列化失败".to_string())?;
    if json_bytes.len() > MAX_THEME_PACK_JSON_BYTES {
        return Err("主题配置 JSON 超过 4 MB 上限".to_string());
    }
    zip_entries.insert("theme.json".to_string(), json_bytes);

    let pack_bytes = write_pack_zip_bytes(&zip_entries)?;
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|_| "无法创建主题包保存目录".to_string())?;
    }
    write_file_atomic(target_path, &pack_bytes)?;

    Ok(ThemePackExportResult {
        cancelled: false,
        pack_path: Some(target_path.to_string_lossy().into_owned()),
        file_size: pack_bytes.len() as u64,
        asset_count: exported_hashes.len(),
    })
}

/// 严格校验并导入 `.dhtheme` 主题包至 `<root>/theme-assets/`（纯路径函数，便于单元测试）。
pub fn import_theme_pack_from_path(
    root: &Path,
    pack_path: &Path,
) -> Result<ThemePackImportResult, String> {
    let meta = fs::symlink_metadata(pack_path).map_err(|_| "无法读取主题包文件".to_string())?;
    if meta.file_type().is_symlink() || is_reparse_point(&meta) || !meta.is_file() {
        return Err("主题包必须是普通本地文件，拒绝符号链接".to_string());
    }
    if meta.len() > (MAX_THEME_PACK_BYTES as u64) {
        return Err("主题包文件超过 12 MB 上限".to_string());
    }
    let bytes = fs::read(pack_path).map_err(|_| "读取主题包文件失败".to_string())?;
    let entries = read_pack_zip_bytes(&bytes)?;

    let Some(theme_bytes) = entries.get("theme.json") else {
        return Err("主题包缺少必需的 theme.json".to_string());
    };
    if theme_bytes.len() > MAX_THEME_PACK_JSON_BYTES {
        return Err("主题包内 theme.json 超过 4 MB 上限".to_string());
    }
    let theme_json: Value =
        serde_json::from_slice(theme_bytes).map_err(|_| "主题包内 theme.json 语法无效".to_string())?;
    let Some(theme_obj) = theme_json.as_object() else {
        return Err("主题包内 theme.json 必须是对象".to_string());
    };

    if let Some(preview_bytes) = entries.get("preview.webp") {
        if preview_bytes.len() > MAX_ASSET_BYTES {
            return Err("主题包预览图超过单图上限".to_string());
        }
        if detect_image_format(preview_bytes) != Some(("image/webp", "webp")) {
            return Err("主题包 preview.webp 格式校验失败".to_string());
        }
    }

    // 先完成全部图片魔数、扩展名与 SHA-256 校验，再统一落盘（防止校验中途报错留下脏文件）
    struct VerifiedPackImage {
        id: String,
        mime: &'static str,
        ext: &'static str,
        sha256: String,
        bytes: Vec<u8>,
    }
    let mut verified_images = Vec::new();
    let mut present_files = HashSet::new();

    for (entry_name, data) in &entries {
        let Some((expected_sha, ext)) = validate_theme_pack_entry_name(entry_name)? else {
            continue;
        };
        if data.is_empty() || data.len() > MAX_ASSET_BYTES {
            return Err(format!("主题包图片体积异常：{entry_name}"));
        }
        let Some((detected_mime, detected_ext)) = detect_image_format(data) else {
            return Err(format!("主题包图片魔数校验失败：{entry_name}"));
        };
        if !ext_matches_detected(&ext, detected_ext) {
            return Err(format!("主题包图片后缀与真实格式不符：{entry_name}"));
        }
        let actual_sha = sha256_hex(data);
        if actual_sha != expected_sha {
            return Err(format!("主题包图片 SHA-256 校验失败：{entry_name}"));
        }
        present_files.insert(entry_name.clone());
        verified_images.push(VerifiedPackImage {
            id: actual_sha[..16].to_string(),
            mime: detected_mime,
            ext: detected_ext,
            sha256: actual_sha,
            bytes: data.clone(),
        });
    }

    if let Some(assets_obj) = theme_obj.get("assets").and_then(|v| v.as_object()) {
        for (aid, entry_val) in assets_obj {
            if let Some(file_ref) = entry_val.get("file").and_then(|v| v.as_str()) {
                if validate_theme_pack_entry_name(file_ref).is_err() || !present_files.contains(file_ref) {
                    return Err(format!("主题包引用了缺失或非法的资源：{aid} -> {file_ref}"));
                }
            }
        }
    }

    let dir = assets_dir(root);
    let mut asset_map = BTreeMap::new();
    if !verified_images.is_empty() {
        fs::create_dir_all(&dir).map_err(|_| "无法创建主题图片资产目录".to_string())?;
        let mut current_count = list_theme_assets_in_dir(root)?.len();
        for img in verified_images {
            let target = dir.join(format!("{}.{}", img.id, img.ext));
            if !target.is_file() {
                if current_count >= MAX_ASSETS_COUNT {
                    return Err(format!("主题图片资产数量已达上限（最多 {MAX_ASSETS_COUNT} 张）"));
                }
                write_file_atomic(&target, &img.bytes)?;
                current_count += 1;
            }
            asset_map.insert(
                img.id.clone(),
                build_meta(img.id, img.mime, img.ext, img.sha256, img.bytes.len()),
            );
        }
    }

    let file_name = pack_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned());
    let asset_count = asset_map.len();

    Ok(ThemePackImportResult {
        cancelled: false,
        pack_path: Some(pack_path.to_string_lossy().into_owned()),
        file_name,
        theme_json: Some(theme_json),
        asset_map,
        asset_count,
    })
}

/// 导出 `.dhtheme` 带图单文件主题包（未传 `target_path` 时弹出原生保存对话框）。
#[tauri::command]
pub async fn theme_pack_export(
    app: AppHandle,
    theme_json: Value,
    asset_ids: Vec<String>,
    default_name: Option<String>,
    target_path: Option<String>,
) -> Result<ThemePackExportResult, String> {
    let file_name = sanitize_pack_file_name(default_name);
    let dialog = target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        .then(|| {
            app.dialog()
                .file()
                .add_filter("DesktopHub 主题包", &["dhtheme"])
                .set_file_name(&file_name)
        });

    tauri::async_runtime::spawn_blocking(move || {
        let path = match target_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(p) => ensure_dhtheme_extension(PathBuf::from(p)),
            None => {
                let Some(file) = dialog.expect("对话框已构建").blocking_save_file() else {
                    return Ok(ThemePackExportResult {
                        cancelled: true,
                        pack_path: None,
                        file_size: 0,
                        asset_count: 0,
                    });
                };
                ensure_dhtheme_extension(file.into_path().map_err(|_| "只支持本地路径".to_string())?)
            }
        };
        let state = app.state::<AppState>();
        let root = state.store.root().to_path_buf();
        reject_path_inside_data_dir(&path, &root)?;
        export_theme_pack_to_path(&root, &theme_json, &asset_ids, &path)
    })
    .await
    .map_err(|_| "主题包导出任务未完成".to_string())?
}

/// 导入 `.dhtheme` 带图单文件主题包（未传 `pack_path` 时弹出原生打开对话框）。
#[tauri::command]
pub async fn theme_pack_import(
    app: AppHandle,
    window: tauri::WebviewWindow,
    pack_path: Option<String>,
) -> Result<ThemePackImportResult, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::SETTINGS, "导入主题包")?;
    let dialog = pack_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        .then(|| {
            app.dialog()
                .file()
                .add_filter("DesktopHub 主题包", &["dhtheme"])
        });

    tauri::async_runtime::spawn_blocking(move || {
        let path = match pack_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(p) => PathBuf::from(p),
            None => {
                let Some(file) = dialog.expect("对话框已构建").blocking_pick_file() else {
                    return Ok(ThemePackImportResult {
                        cancelled: true,
                        pack_path: None,
                        file_name: None,
                        theme_json: None,
                        asset_map: BTreeMap::new(),
                        asset_count: 0,
                    });
                };
                file.into_path().map_err(|_| "只支持本地路径".to_string())?
            }
        };
        let state = app.state::<AppState>();
        if state.store.is_frozen() {
            return Err("已完成数据迁移或切换，请重启程序后再导入主题包".to_string());
        }
        import_theme_pack_from_path(state.store.root(), &path)
    })
    .await
    .map_err(|_| "主题包导入任务未完成".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    const SAMPLE_PNG: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52,
    ];
    const SAMPLE_JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F'];
    const SAMPLE_WEBP: &[u8] = b"RIFF\x24\x00\x00\x00WEBPVP8L\x00\x00\x00\x00";
    const SAMPLE_AVIF: &[u8] = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00mif1avif";

    fn make_temp_root(tag: &str) -> PathBuf {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("系统时间有效")
            .as_nanos();
        let base = PathBuf::from(r"D:\codex\DesktopHub-work\tmp\theme-pack-rust-tests");
        let dir = base.join(format!("dh-theme-assets-{tag}-{}-{seq}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).expect("创建临时目录失败");
        dir
    }

    fn build_raw_zip_entry(name: &str, data: &[u8], external_attr: u32) -> Vec<u8> {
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
    fn detects_allowed_image_magic_and_rejects_svg_or_html() {
        assert_eq!(detect_image_format(SAMPLE_PNG), Some(("image/png", "png")));
        assert_eq!(detect_image_format(SAMPLE_JPEG), Some(("image/jpeg", "jpg")));
        assert_eq!(detect_image_format(SAMPLE_WEBP), Some(("image/webp", "webp")));
        assert_eq!(detect_image_format(SAMPLE_AVIF), Some(("image/avif", "avif")));
        assert_eq!(detect_image_format(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>"), None);
        assert_eq!(detect_image_format(b"<!doctype html><html></html>"), None);
        assert_eq!(detect_image_format(b"plain text"), None);
    }

    #[test]
    fn rejects_invalid_ids_and_path_traversal() {
        assert!(validate_asset_id("0123456789abcdef").is_ok());
        assert!(validate_asset_id("0123456789abcdef0123456789abcdef").is_ok());
        assert!(validate_asset_id("../0123456789abcdef").is_err());
        assert!(validate_asset_id("0123456789abcde").is_err());
        assert!(validate_asset_id("0123456789ABCDEG").is_err());
        assert!(validate_asset_id("a/b/c/d/0123456789").is_err());
    }

    #[test]
    fn save_dedup_load_list_delete_and_prune_roundtrip() {
        let root = make_temp_root("roundtrip");
        let png_b64 = STANDARD.encode(SAMPLE_PNG);
        let jpg_data_url = format!("data:image/jpeg;base64,{}", STANDARD.encode(SAMPLE_JPEG));

        let meta1 = save_theme_asset_in_dir(&root, &png_b64, Some("image/png")).expect("保存 PNG 失败");
        let meta1_dup =
            save_theme_asset_in_dir(&root, &png_b64, Some("image/png")).expect("重复保存 PNG 应去重");
        assert_eq!(meta1, meta1_dup);
        assert_eq!(meta1.id.len(), 16);
        assert_eq!(meta1.ext, "png");

        let meta2 = save_theme_asset_in_dir(&root, &jpg_data_url, Some("image/jpg"))
            .expect("保存 JPEG 失败");
        assert_eq!(meta2.mime, "image/jpeg");
        assert_eq!(meta2.ext, "jpg");

        let loaded = load_theme_asset_in_dir(&root, &meta1.id)
            .expect("读取资产失败")
            .expect("资产应存在");
        assert_eq!(loaded.meta.sha256, meta1.sha256);
        assert_eq!(loaded.data_base64, png_b64);

        let all = list_theme_assets_in_dir(&root).expect("列出资产失败");
        assert_eq!(all.len(), 2);

        let pruned = prune_orphan_assets_in_dir(&root, &[meta1.id.clone()]).expect("清理失败");
        assert_eq!(pruned, 1);
        assert!(load_theme_asset_in_dir(&root, &meta2.id).unwrap().is_none());

        assert!(delete_theme_asset_in_dir(&root, &meta1.id).expect("删除失败"));
        assert!(!delete_theme_asset_in_dir(&root, &meta1.id).expect("二次删除返回 false"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_mismatched_mime_svg_and_oversized_payload() {
        let root = make_temp_root("reject");
        let png_b64 = STANDARD.encode(SAMPLE_PNG);
        assert!(save_theme_asset_in_dir(&root, &png_b64, Some("image/webp")).is_err());

        let svg_b64 = STANDARD.encode(b"<svg></svg>");
        assert!(save_theme_asset_in_dir(&root, &svg_b64, Some("image/svg+xml")).is_err());

        let mut big = SAMPLE_PNG.to_vec();
        big.resize(MAX_ASSET_BYTES + 1, 0);
        let big_b64 = STANDARD.encode(&big);
        assert!(save_theme_asset_in_dir(&root, &big_b64, Some("image/png")).is_err());

        assert!(load_theme_asset_in_dir(&root, "../secret").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn theme_pack_export_and_import_roundtrip_with_image() {
        let src_root = make_temp_root("pack-src");
        let dst_root = make_temp_root("pack-dst");
        let pack_path = src_root.join("sample.dhtheme");
        let webp_b64 = STANDARD.encode(SAMPLE_WEBP);
        let meta = save_theme_asset_in_dir(&src_root, &webp_b64, Some("image/webp"))
            .expect("保存测试 WebP 失败");

        let mut assets_obj = Map::new();
        assets_obj.insert(
            meta.id.clone(),
            serde_json::json!({
                "mime": meta.mime,
                "sha256": meta.sha256,
                "bytes": meta.bytes,
                "width": 128,
                "height": 64
            }),
        );
        let theme_json = serde_json::json!({
            "schemaVersion": 3,
            "presetName": "测试主题包",
            "params": { "bgColor": "#19191d", "bgMode": "image", "bgImageDataUrl": "" },
            "assets": Value::Object(assets_obj)
        });

        let exported = export_theme_pack_to_path(&src_root, &theme_json, &[meta.id.clone()], &pack_path)
            .expect("导出 .dhtheme 失败");
        assert!(!exported.cancelled);
        assert_eq!(exported.asset_count, 1);
        assert!(pack_path.is_file());

        let imported = import_theme_pack_from_path(&dst_root, &pack_path)
            .expect("导入 .dhtheme 失败");
        assert!(!imported.cancelled);
        assert_eq!(imported.asset_count, 1);
        assert!(imported.asset_map.contains_key(&meta.id));

        let loaded = load_theme_asset_in_dir(&dst_root, &meta.id)
            .expect("读取落盘资产失败")
            .expect("导入后应存在资产");
        assert_eq!(loaded.meta.sha256, meta.sha256);

        let expected_file = format!("assets/{}.webp", meta.sha256);
        let imported_json = imported.theme_json.expect("应返回 theme_json");
        assert_eq!(
            imported_json["assets"][&meta.id]["file"].as_str(),
            Some(expected_file.as_str())
        );

        let _ = fs::remove_dir_all(&src_root);
        let _ = fs::remove_dir_all(&dst_root);
    }

    #[test]
    fn theme_pack_blocks_zip_slip_symlink_and_forbidden_extensions() {
        let root = make_temp_root("pack-sec");
        let zip_slip = root.join("slip.dhtheme");
        fs::write(&zip_slip, build_raw_zip_entry("../evil.png", SAMPLE_PNG, ZIP_UNIX_FILE_ATTR)).unwrap();
        assert!(import_theme_pack_from_path(&root, &zip_slip).is_err());

        let symlink = root.join("sym.dhtheme");
        fs::write(&symlink, build_raw_zip_entry("theme.json", b"{}", 0xA1FF_0000)).unwrap();
        assert!(import_theme_pack_from_path(&root, &symlink).is_err());

        let svg_name = format!("assets/{}.svg", "a".repeat(64));
        let svg_pack = root.join("svg.dhtheme");
        fs::write(&svg_pack, build_raw_zip_entry(&svg_name, b"<svg></svg>", ZIP_UNIX_FILE_ATTR)).unwrap();
        assert!(import_theme_pack_from_path(&root, &svg_pack).is_err());

        let html_pack = root.join("html.dhtheme");
        fs::write(&html_pack, build_raw_zip_entry("index.html", b"<h1>x</h1>", ZIP_UNIX_FILE_ATTR)).unwrap();
        assert!(import_theme_pack_from_path(&root, &html_pack).is_err());

        assert!(validate_theme_pack_entry_name(r"assets\test.png").is_err());
        assert!(validate_theme_pack_entry_name("/etc/passwd").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn theme_pack_blocks_sha_tamper_crc_error_and_limits() {
        let root = make_temp_root("pack-limits");
        let fake_sha = "f".repeat(64);
        let asset_entry = format!("assets/{fake_sha}.png");
        let mut entries = BTreeMap::new();
        entries.insert("theme.json".to_string(), br#"{"schemaVersion":3}"#.to_vec());
        entries.insert(asset_entry, SAMPLE_PNG.to_vec());
        let tampered_bytes = write_pack_zip_bytes(&entries).expect("构建 tampered zip 失败");
        let tampered_path = root.join("tampered.dhtheme");
        fs::write(&tampered_path, &tampered_bytes).unwrap();
        assert!(import_theme_pack_from_path(&root, &tampered_path).is_err());

        // CRC32 损坏拦截
        let mut crc_bad = write_pack_zip_bytes(&BTreeMap::from([(
            "theme.json".to_string(),
            br#"{"schemaVersion":3}"#.to_vec(),
        )]))
        .unwrap();
        let last_data_idx = 30 + "theme.json".len();
        crc_bad[last_data_idx] ^= 0xFF;
        let crc_path = root.join("crc.dhtheme");
        fs::write(&crc_path, &crc_bad).unwrap();
        assert!(import_theme_pack_from_path(&root, &crc_path).is_err());

        // 超 32 条目拦截
        let mut too_many = BTreeMap::new();
        too_many.insert("theme.json".to_string(), b"{}".to_vec());
        for i in 0..MAX_THEME_PACK_ENTRIES {
            let fake = format!("{i:064x}");
            too_many.insert(format!("assets/{fake}.png"), SAMPLE_PNG.to_vec());
        }
        assert!(write_pack_zip_bytes(&too_many).is_err());

        // 超 12 MB 包体积拦截
        let huge_path = root.join("huge.dhtheme");
        fs::write(&huge_path, vec![0u8; MAX_THEME_PACK_BYTES + 1]).unwrap();
        assert!(import_theme_pack_from_path(&root, &huge_path).is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
