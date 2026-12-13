//! 桌面临时文件速览与轻量预览模块。
//!
//! 职责边界：
//! - 仅扫描当前用户桌面目录的真实文件与文件夹，自动跳过 `.lnk`/`.url` 快捷方式、
//!   `desktop.ini`、`thumbs.db`、点开头隐藏文件及 Windows 隐藏/系统属性条目；
//! - 严格限定按需只读预览（图片 ≤ 6 MiB 直读 / PNG 超限生成 640px 缩略图、
//!   文本前 16 KiB 有损 UTF-8 解码、PDF ≤ 8 MiB 内嵌、其余仅返回元信息）；
//! - 提供安全路径校验（规范化 + 桌面目录边界检查）与系统打开 / 资源管理器定位。

use std::{
    fs::{self, File},
    io::{Cursor, Read},
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;

const MAX_DESKTOP_ITEMS: usize = 200;
const TEXT_PREVIEW_LIMIT: usize = 16 * 1024;
const IMAGE_DIRECT_LIMIT: u64 = 6 * 1024 * 1024;
const IMAGE_THUMB_READ_LIMIT: u64 = 24 * 1024 * 1024;
const PDF_PREVIEW_LIMIT: u64 = 8 * 1024 * 1024;

#[cfg(windows)]
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x0000_0002;
#[cfg(windows)]
const FILE_ATTRIBUTE_SYSTEM: u32 = 0x0000_0004;

/// 桌面文件列表条目（与前端 `DesktopFilesTab.vue` 一一对应）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopFileItem {
    pub name: String,
    pub path: String,
    pub ext: String,
    pub size: u64,
    pub modified_ms: u64,
    pub is_dir: bool,
    pub preview_kind: String,
}

/// 桌面文件轻量预览结果。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopFilePreview {
    pub name: String,
    pub path: String,
    pub ext: String,
    pub kind: String,
    pub size: u64,
    pub modified_ms: u64,
    pub data_url: Option<String>,
    pub text: Option<String>,
    pub truncated: bool,
    pub total_bytes: u64,
    pub notice: Option<String>,
}

/// 获取当前用户桌面目录（Windows 优先使用 `SHGetKnownFolderPath(FOLDERID_Desktop)`，兼容重定向与 OneDrive 桌面）。
#[cfg(windows)]
fn resolve_desktop_dir() -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, KF_FLAG_DEFAULT, SHGetKnownFolderPath};

    unsafe {
        if let Ok(raw) = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None) {
            let text = raw.to_string().unwrap_or_default();
            CoTaskMemFree(Some(raw.0 as *const core::ffi::c_void));
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                let candidate = PathBuf::from(trimmed);
                if candidate.is_dir() {
                    return Some(candidate);
                }
            }
        }
    }

    std::env::var_os("USERPROFILE")
        .map(|home| PathBuf::from(home).join("Desktop"))
        .filter(|path| path.is_dir())
}

#[cfg(not(windows))]
fn resolve_desktop_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(|home| PathBuf::from(home).join("Desktop"))
        .filter(|path| path.is_dir())
}

fn metadata_modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|dur| dur.as_millis() as u64)
        .unwrap_or(0)
}

fn extract_ext_lower(path: &Path, is_dir: bool) -> String {
    if is_dir {
        return String::new();
    }
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.trim().to_ascii_lowercase())
        .unwrap_or_default()
}

fn image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

fn is_text_preview_ext(ext: &str) -> bool {
    matches!(
        ext,
        "txt"
            | "md"
            | "markdown"
            | "json"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "log"
            | "csv"
            | "xml"
            | "html"
            | "css"
            | "js"
            | "ts"
            | "vue"
            | "rs"
            | "py"
            | "java"
            | "go"
            | "sql"
            | "sh"
            | "ps1"
            | "bat"
            | "env"
    )
}

fn classify_preview_kind(ext: &str, is_dir: bool) -> &'static str {
    if is_dir {
        return "dir";
    }
    if image_mime_for_ext(ext).is_some() {
        return "image";
    }
    if is_text_preview_ext(ext) {
        return "text";
    }
    if ext == "pdf" {
        return "pdf";
    }
    "other"
}

fn should_skip_desktop_entry(name: &str, ext_lower: &str, is_dir: bool, meta: &fs::Metadata) -> bool {
    if name.is_empty() || name.starts_with('.') {
        return true;
    }
    let name_lower = name.to_ascii_lowercase();
    if name_lower == "desktop.ini" || name_lower == "thumbs.db" {
        return true;
    }
    if !is_dir && (ext_lower == "lnk" || ext_lower == "url") {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let attrs = meta.file_attributes();
        if (attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)) != 0 {
            return true;
        }
    }
    #[cfg(not(windows))]
    let _ = meta;
    false
}

/// 词法规范化路径（消除 `.` 与 `..` 段，不解析符号链接，用于桌面目录边界校验）。
fn lexical_normalize(path: &Path) -> Option<PathBuf> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return None;
                }
            }
            Component::Normal(part) => normalized.push(part),
        }
    }
    Some(normalized)
}

fn strip_verbatim_prefix(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text.into_owned()
    }
}

fn is_path_within_desktop(candidate: &Path, desktop_dir: &Path) -> bool {
    let Some(norm_candidate) = lexical_normalize(candidate) else {
        return false;
    };
    let Some(norm_desktop) = lexical_normalize(desktop_dir) else {
        return false;
    };
    #[cfg(windows)]
    {
        let c = strip_verbatim_prefix(&norm_candidate).to_ascii_lowercase();
        let d = strip_verbatim_prefix(&norm_desktop).to_ascii_lowercase();
        if c == d {
            return false;
        }
        let d_slash = if d.ends_with('\\') { d } else { format!("{d}\\") };
        c.starts_with(&d_slash)
    }
    #[cfg(not(windows))]
    {
        norm_candidate != norm_desktop && norm_candidate.starts_with(&norm_desktop)
    }
}

/// 校验并规范化桌面内目标路径（拒绝空路径、越界路径与失效路径），返回 `(规范路径, 展示路径)`。
fn validate_desktop_target(raw_path: &str, require_file: bool) -> Result<(PathBuf, String), String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("文件路径不能为空".into());
    }
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err("仅支持绝对路径访问桌面文件".into());
    }
    let desktop_dir = resolve_desktop_dir().ok_or_else(|| "无法定位当前用户桌面目录".to_string())?;
    if !is_path_within_desktop(path, &desktop_dir) {
        return Err("仅允许访问当前用户桌面目录内的文件".into());
    }
    let normalized = lexical_normalize(path).ok_or_else(|| "文件路径无效".to_string())?;
    let display_path = strip_verbatim_prefix(&normalized);
    let canonical = fs::canonicalize(path).map_err(|_| "文件不存在或已被移动".to_string())?;
    let meta = fs::metadata(&canonical).map_err(|_| "无法读取文件信息".to_string())?;
    if require_file {
        if meta.is_dir() {
            return Err("不支持直接预览文件夹内容".into());
        }
        if !meta.is_file() {
            return Err("目标不是有效文件".into());
        }
    }
    Ok((canonical, display_path))
}

/// 将截断后的 UTF-8 字节流尾部不完整多字节序列裁齐，再执行有损解码。
fn decode_utf8_lossy_bounded(bytes: &[u8], truncated: bool) -> String {
    let slice = if truncated && !bytes.is_empty() {
        // 从末尾回溯最多 3 字节，剔除在 16KiB 截断点被劈开的半个 UTF-8 字符
        let len = bytes.len();
        let mut cut = len;
        let check_start = len.saturating_sub(3);
        for idx in (check_start..len).rev() {
            let b = bytes[idx];
            if b & 0b1000_0000 == 0 {
                break;
            }
            if b & 0b1100_0000 == 0b1100_0000 {
                let expected_len = if b & 0b1111_1000 == 0b1111_0000 {
                    4
                } else if b & 0b1111_0000 == 0b1110_0000 {
                    3
                } else {
                    2
                };
                if idx + expected_len > len {
                    cut = idx;
                }
                break;
            }
        }
        &bytes[..cut]
    } else {
        bytes
    };

    let decoded = String::from_utf8_lossy(slice);
    decoded.strip_prefix('\u{feff}').unwrap_or(&decoded).to_string()
}

fn read_bounded_bytes(path: &Path, limit: u64, label: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| format!("无法读取{label}"))?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("读取{label}失败"))?;
    if bytes.len() as u64 > limit {
        return Err(format!("{label}体积超出预览限制"));
    }
    Ok(bytes)
}

fn read_desktop_dir_items(dir: &Path) -> Result<Vec<DesktopFileItem>, String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("无法读取桌面目录：{e}"))?;
    let mut items = Vec::new();

    for entry_res in entries {
        let Ok(entry) = entry_res else {
            continue;
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();

        // 若为符号链接，检查链接本身是否带隐藏/系统属性，同时用 metadata 获取目标类型与大小
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if let Ok(sym_meta) = fs::symlink_metadata(&path) {
                if (sym_meta.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)) != 0 {
                    continue;
                }
            }
        }

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let is_dir = meta.is_dir();
        if !is_dir && !meta.is_file() {
            continue;
        }
        let ext = extract_ext_lower(&path, is_dir);
        if should_skip_desktop_entry(&name, &ext, is_dir, &meta) {
            continue;
        }

        let preview_kind = classify_preview_kind(&ext, is_dir).to_string();
        items.push(DesktopFileItem {
            name,
            path: path.to_string_lossy().into_owned(),
            ext,
            size: if is_dir { 0 } else { meta.len() },
            modified_ms: metadata_modified_ms(&meta),
            is_dir,
            preview_kind,
        });
    }

    items.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    items.truncate(MAX_DESKTOP_ITEMS);
    Ok(items)
}

fn read_preview_from_path(canonical_path: &Path, display_path: &str) -> Result<DesktopFilePreview, String> {
    let meta = fs::metadata(canonical_path).map_err(|_| "无法读取文件信息".to_string())?;
    if meta.is_dir() {
        return Err("不支持直接预览文件夹内容".into());
    }
    if !meta.is_file() {
        return Err("目标不是有效文件".into());
    }

    let name = Path::new(display_path)
        .file_name()
        .or_else(|| canonical_path.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| display_path.to_string());
    let ext = extract_ext_lower(canonical_path, false);
    let size = meta.len();
    let modified_ms = metadata_modified_ms(&meta);

    // 1. 图片预览
    if let Some(mime) = image_mime_for_ext(&ext) {
        if size <= IMAGE_DIRECT_LIMIT {
            let bytes = read_bounded_bytes(canonical_path, IMAGE_DIRECT_LIMIT, "图片")?;
            return Ok(DesktopFilePreview {
                name,
                path: display_path.to_string(),
                ext,
                kind: "image".into(),
                size,
                modified_ms,
                data_url: Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes))),
                text: None,
                truncated: false,
                total_bytes: size,
                notice: None,
            });
        }

        // 大于 6 MiB 时：若为 PNG 且在安全内存限度内，用现有 image crate 生成最大边 640px 缩略图
        if ext == "png" && size <= IMAGE_THUMB_READ_LIMIT {
            if let Ok(bytes) = read_bounded_bytes(canonical_path, IMAGE_THUMB_READ_LIMIT, "大图") {
                if let Ok(decoded) = image::load_from_memory(&bytes) {
                    let thumb = decoded.thumbnail(640, 640);
                    let mut out = Cursor::new(Vec::new());
                    if thumb.write_to(&mut out, image::ImageFormat::Png).is_ok() {
                        return Ok(DesktopFilePreview {
                            name,
                            path: display_path.to_string(),
                            ext,
                            kind: "image".into(),
                            size,
                            modified_ms,
                            data_url: Some(format!(
                                "data:image/png;base64,{}",
                                STANDARD.encode(out.into_inner())
                            )),
                            text: None,
                            truncated: true,
                            total_bytes: size,
                            notice: Some("原图超过 6 MiB，已生成 640px 缩略图预览".into()),
                        });
                    }
                }
            }
        }

        return Ok(DesktopFilePreview {
            name,
            path: display_path.to_string(),
            ext,
            kind: "image".into(),
            size,
            modified_ms,
            data_url: None,
            text: None,
            truncated: false,
            total_bytes: size,
            notice: Some("图片超过 6 MiB 预览上限，请点击用系统默认程序查看大图".into()),
        });
    }

    // 2. 文本 / 代码 / 配置预览（最多前 16 KiB）
    if is_text_preview_ext(&ext) {
        let mut bytes = Vec::new();
        File::open(canonical_path)
            .map_err(|_| "无法读取文本文件".to_string())?
            .take((TEXT_PREVIEW_LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "读取文本文件失败".to_string())?;
        let truncated = bytes.len() > TEXT_PREVIEW_LIMIT;
        if truncated {
            bytes.truncate(TEXT_PREVIEW_LIMIT);
        }
        let decoded = decode_utf8_lossy_bounded(&bytes, truncated);
        return Ok(DesktopFilePreview {
            name,
            path: display_path.to_string(),
            ext,
            kind: "text".into(),
            size,
            modified_ms,
            data_url: None,
            text: Some(decoded),
            truncated,
            total_bytes: size,
            notice: if truncated {
                Some("仅预览前 16 KiB 内容，完整文件请用默认程序打开".into())
            } else {
                None
            },
        });
    }

    // 3. PDF 预览（≤ 8 MiB 内嵌 base64，超限提示用系统默认程序打开）
    if ext == "pdf" {
        if size <= PDF_PREVIEW_LIMIT {
            let bytes = read_bounded_bytes(canonical_path, PDF_PREVIEW_LIMIT, "PDF 文件")?;
            return Ok(DesktopFilePreview {
                name,
                path: display_path.to_string(),
                ext,
                kind: "pdf".into(),
                size,
                modified_ms,
                data_url: Some(format!("data:application/pdf;base64,{}", STANDARD.encode(bytes))),
                text: None,
                truncated: false,
                total_bytes: size,
                notice: None,
            });
        }
        return Ok(DesktopFilePreview {
            name,
            path: display_path.to_string(),
            ext,
            kind: "pdf".into(),
            size,
            modified_ms,
            data_url: None,
            text: None,
            truncated: false,
            total_bytes: size,
            notice: Some("PDF 文件超过 8 MiB，请点击用系统默认程序打开查看".into()),
        });
    }

    // 4. 其他文件（Office、压缩包、音视频、可执行程序等）：仅返回轻量元信息
    Ok(DesktopFilePreview {
        name,
        path: display_path.to_string(),
        ext,
        kind: "other".into(),
        size,
        modified_ms,
        data_url: None,
        text: None,
        truncated: false,
        total_bytes: size,
        notice: Some("此文件类型暂不支持内嵌预览，可用系统默认程序打开或定位所在目录".into()),
    })
}

/// 列出当前用户桌面目录的真实文件与文件夹（按修改时间倒序，最多 200 条）。
#[tauri::command]
pub fn list_desktop_files() -> Result<Vec<DesktopFileItem>, String> {
    let desktop_dir = resolve_desktop_dir().ok_or_else(|| "无法定位当前用户桌面目录".to_string())?;
    read_desktop_dir_items(&desktop_dir)
}

/// 读取桌面指定文件的轻量只读预览载荷（安全校验路径并严格限制读取体积）。
#[tauri::command]
pub fn read_desktop_file_preview(path: String) -> Result<DesktopFilePreview, String> {
    let (canonical, display_path) = validate_desktop_target(&path, true)?;
    read_preview_from_path(&canonical, &display_path)
}

/// 使用 Windows 系统默认程序打开桌面文件或文件夹。
#[tauri::command]
pub fn open_desktop_file(path: String) -> Result<(), String> {
    let (_canonical, clean_path) = validate_desktop_target(&path, false)?;

    #[cfg(windows)]
    {
        use windows::core::{HSTRING, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let verb = HSTRING::from("open");
        let file = HSTRING::from(clean_path.as_str());
        let result = unsafe {
            ShellExecuteW(
                None,
                &verb,
                &file,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (result.0 as isize) > 32 {
            Ok(())
        } else {
            Err("系统无法打开该桌面文件，可能缺少关联默认程序".into())
        }
    }

    #[cfg(not(windows))]
    {
        let _ = clean_path;
        Err("当前平台不支持打开桌面文件".into())
    }
}

/// 调用资源管理器定位并选中指定桌面文件/文件夹。
#[tauri::command]
pub fn reveal_desktop_file(path: String) -> Result<(), String> {
    let (_canonical, clean_path) = validate_desktop_target(&path, false)?;

    #[cfg(windows)]
    {
        use windows::core::{HSTRING, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let verb = HSTRING::from("open");
        let explorer = HSTRING::from("explorer.exe");
        let arg = HSTRING::from(format!("/select,\"{clean_path}\""));
        let result = unsafe {
            ShellExecuteW(
                None,
                &verb,
                &explorer,
                &arg,
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (result.0 as isize) > 32 {
            Ok(())
        } else {
            Err("资源管理器打开定位失败".into())
        }
    }

    #[cfg(not(windows))]
    {
        let _ = clean_path;
        Err("当前平台不支持定位桌面文件".into())
    }
}

/// 将桌面指定文件或文件夹通过原生 OLE 拖放到微信、浏览器或资源管理器等外部目标应用。
#[tauri::command]
pub fn drag_desktop_file(path: String) -> Result<bool, String> {
    let (_canonical, clean_path) = validate_desktop_target(&path, false)?;
    let resolved = PathBuf::from(&clean_path);
    crate::file_shelf::drag_paths_native(&[resolved])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "dh-desktop-files-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn filters_shortcuts_and_hidden_dotfiles() {
        let dir = temp_dir("filter");
        fs::write(dir.join("note.md"), b"# hello").unwrap();
        fs::write(dir.join("app.lnk"), b"shortcut").unwrap();
        fs::write(dir.join("site.url"), b"[InternetShortcut]").unwrap();
        fs::write(dir.join("desktop.ini"), b"[]").unwrap();
        fs::write(dir.join("Thumbs.db"), b"thumb").unwrap();
        fs::write(dir.join(".hidden"), b"secret").unwrap();
        fs::create_dir_all(dir.join("WorkFolder")).unwrap();

        let list = read_desktop_dir_items(&dir).unwrap();
        let names: Vec<&str> = list.iter().map(|i| i.name.as_str()).collect();
        assert!(names.contains(&"note.md"));
        assert!(names.contains(&"WorkFolder"));
        assert!(!names.contains(&"app.lnk"));
        assert!(!names.contains(&"site.url"));
        assert!(!names.contains(&"desktop.ini"));
        assert!(!names.contains(&"Thumbs.db"));
        assert!(!names.contains(&".hidden"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn truncates_large_text_safely_on_utf8_boundary() {
        let dir = temp_dir("text-limit");
        let file = dir.join("big.txt");
        // 每个汉字 3 字节，构造略超 16KiB 的文本触发中途截断
        let content = "桌面文件".repeat(1500);
        fs::write(&file, content.as_bytes()).unwrap();

        let display = file.to_string_lossy().into_owned();
        let preview = read_preview_from_path(&file, &display).unwrap();
        assert_eq!(preview.kind, "text");
        assert!(preview.truncated);
        assert_eq!(preview.total_bytes, content.len() as u64);
        let text = preview.text.unwrap();
        assert!(text.len() <= TEXT_PREVIEW_LIMIT);
        assert!(!text.ends_with('\u{fffd}'));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_path_traversal_outside_desktop() {
        let desktop = Path::new(r"C:\Users\Tester\Desktop");
        assert!(is_path_within_desktop(
            Path::new(r"C:\Users\Tester\Desktop\report.pdf"),
            desktop
        ));
        assert!(!is_path_within_desktop(
            Path::new(r"C:\Users\Tester\Desktop\..\Documents\secret.txt"),
            desktop
        ));
        assert!(!is_path_within_desktop(
            Path::new(r"C:\Windows\System32\cmd.exe"),
            desktop
        ));
    }
}
