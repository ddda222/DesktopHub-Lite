//! 自定义主题图片资产本地存储模块。
//!
//! 职责：
//! - 将前端上传或导入的图片按 SHA-256 前 16 位去重落盘至 `<数据根目录>/theme-assets/<id>.<ext>`；
//! - 严格执行魔数校验（仅允许 PNG / JPEG / WebP / AVIF，拒绝 SVG / HTML / JS）；
//! - 提供原子写入、体积上限校验、读取、列表、删除、孤儿清理与完整单元测试。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use crate::storage::write_file_atomic;
use crate::AppState;

/// 主题图片资产子目录名（相对于应用数据根目录，如 `D:\DesktopHub-Data\theme-assets`）。
pub const THEME_ASSETS_DIR: &str = "theme-assets";
/// 单张图片资产体积上限（2 MiB）。
pub const MAX_ASSET_BYTES: usize = 2 * 1024 * 1024;
/// 资产目录允许保存的最大文件数。
pub const MAX_ASSETS_COUNT: usize = 128;

const ALLOWED_EXTENSIONS: [&str; 4] = ["webp", "png", "jpg", "avif"];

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
#[tauri::command]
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
#[tauri::command]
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
#[tauri::command]
pub fn theme_asset_list(app: AppHandle) -> Result<Vec<ThemeAssetMeta>, String> {
    let state = app.state::<AppState>();
    list_theme_assets_in_dir(state.store.root())
}

/// 清理未被当前或预设引用的孤儿主题图片资产。
#[tauri::command]
pub fn theme_asset_prune(app: AppHandle, referenced_ids: Vec<String>) -> Result<usize, String> {
    let state = app.state::<AppState>();
    if state.store.is_frozen() {
        return Err("已完成数据迁移或切换，请重启程序后再清理主题图片".to_string());
    }
    prune_orphan_assets_in_dir(state.store.root(), &referenced_ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    const SAMPLE_PNG: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52,
    ];
    const SAMPLE_JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F'];
    const SAMPLE_WEBP: &[u8] = b"RIFF\x24\x00\x00\x00WEBPVP8L\x00\x00\x00\x00";
    const SAMPLE_AVIF: &[u8] = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00mif1avif";

    fn make_temp_root(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("系统时间有效")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("dh-theme-assets-{tag}-{nanos}"));
        fs::create_dir_all(&dir).expect("创建临时目录失败");
        dir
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
}
