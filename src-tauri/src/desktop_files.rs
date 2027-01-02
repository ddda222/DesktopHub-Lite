//! 桌面临时文件速览与 Quick Look 复用模块。
//!
//! 职责边界：
//! - 仅扫描当前用户桌面目录的真实文件与文件夹，自动跳过 `.lnk`/`.url` 快捷方式、
//!   `desktop.ini`、`thumbs.db`、点开头隐藏文件及 Windows 隐藏/系统属性条目；
//! - 文件内容预览与纯文本/CSV 原位编辑写回直接复用 `crate::file_preview` 引擎，
//!   与文件中转站共享同一套多格式能力（图片/PDF/Excel/CSV/Word/音视频/代码/Markdown）；
//! - 全部桌面文件命令均强制经过规范化与桌面目录边界校验，并支持系统打开、资源管理器定位与 OLE 拖出。

use std::{
    fs,
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

use serde::Serialize;
use tauri::AppHandle;

const MAX_DESKTOP_ITEMS: usize = 200;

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

/// 对 `canonicalize` 之后的真实路径复核一次是否仍位于（同样已规范化的）桌面目录内，
/// 挡住桌面内符号链接 / 目录联接指向桌面外的逃逸。
fn ensure_canonical_within_desktop(canonical: &Path, canonical_desktop: &Path) -> Result<(), String> {
    if is_path_within_desktop(canonical, canonical_desktop) {
        Ok(())
    } else {
        Err("目标通过链接指向桌面目录以外的位置，已拒绝访问".into())
    }
}

/// 校验并规范化桌面内目标路径（拒绝空路径、越界路径与失效路径），返回 `(规范路径, 展示路径)`。
pub(crate) fn validate_desktop_target(raw_path: &str, require_file: bool) -> Result<(PathBuf, String), String> {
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
    let canonical_desktop =
        fs::canonicalize(&desktop_dir).map_err(|_| "无法定位当前用户桌面目录".to_string())?;
    ensure_canonical_within_desktop(&canonical, &canonical_desktop)?;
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

/// 将桌面文件条目列表适配为 Quick Look 通用 `ShelfItem` 列表（自动过滤文件夹，避免切页误入目录预览）。
pub(crate) fn desktop_items_to_shelf_items(items: Vec<DesktopFileItem>) -> Vec<crate::file_shelf::ShelfItem> {
    items
        .into_iter()
        .filter(|item| !item.is_dir)
        .map(|item| crate::file_shelf::ShelfItem {
            id: item.path.clone(),
            path: item.path,
            name: item.name,
            is_dir: false,
            available: true,
            source: Some("desktop".into()),
        })
        .collect()
}

/// 读取当前桌面可预览文件并适配为 Quick Look 列表（供独立 Quick Look 窗口冷启动使用）。
pub(crate) fn list_desktop_as_shelf_items() -> Vec<crate::file_shelf::ShelfItem> {
    list_desktop_files()
        .map(desktop_items_to_shelf_items)
        .unwrap_or_default()
}

/// 列出当前用户桌面目录的真实文件与文件夹（按修改时间倒序，最多 200 条）。
/// 以 `async` 方式运行在后台线程，目录遍历与逐项 metadata 不再阻塞主线程。
#[tauri::command(async)]
pub fn list_desktop_files() -> Result<Vec<DesktopFileItem>, String> {
    let desktop_dir = resolve_desktop_dir().ok_or_else(|| "无法定位当前用户桌面目录".to_string())?;
    read_desktop_dir_items(&desktop_dir)
}

/// 复用 `file_preview` 引擎读取桌面文件的完整 Quick Look 多格式预览载荷。
#[tauri::command]
pub async fn preview_desktop_file(path: String) -> Result<crate::file_preview::FilePreview, String> {
    let (canonical, _display_path) = validate_desktop_target(&path, true)?;
    tauri::async_runtime::spawn_blocking(move || crate::file_preview::read_preview(&canonical))
        .await
        .map_err(|_| "文件预览未完成，请重试".to_string())?
}

/// 复用 `file_preview` 引擎读取桌面文本/CSV 文件的最新完整正文及磁盘修改时间戳（供 Quick Look 编辑模式使用）。
#[tauri::command]
pub async fn read_desktop_file_edit_snapshot(
    path: String,
) -> Result<crate::file_preview::EditableTextSnapshot, String> {
    let (canonical, _display_path) = validate_desktop_target(&path, true)?;
    tauri::async_runtime::spawn_blocking(move || crate::file_preview::read_editable_snapshot(&canonical))
        .await
        .map_err(|_| "读取编辑文本未完成，请重试".to_string())?
}

/// 复用 `file_preview` 引擎将 Quick Look 编辑后的桌面纯文本/CSV 内容安全写回原路径，并广播保存事件。
#[tauri::command]
pub async fn save_desktop_file_text(
    app: AppHandle,
    window: tauri::WebviewWindow,
    path: String,
    content: String,
    expected_modified_ms: Option<u64>,
    force: Option<bool>,
) -> Result<crate::file_preview::SaveShelfTextResult, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::QUICK_LOOK, "写回桌面文件")?;
    let (canonical, clean_path) = validate_desktop_target(&path, true)?;
    let force_write = force.unwrap_or(false);
    let saved = tauri::async_runtime::spawn_blocking(move || {
        crate::file_preview::write_text_atomic_in_place_checked(
            &canonical,
            &content,
            expected_modified_ms,
            force_write,
        )
    })
    .await
    .map_err(|_| "保存文件未完成，请重试".to_string())??;

    crate::windows::emit_to_matching(
        &app,
        |label, _| crate::quick_look::is_quick_look_label(label),
        crate::file_preview::QUICK_LOOK_FILE_SAVED_EVENT,
        &crate::file_preview::QuickLookFileSavedEvent {
            id: clean_path.clone(),
            path: clean_path,
            size: saved.size,
            modified_ms: saved.modified_ms,
        },
    );
    Ok(saved)
}

/// 使用 Windows 系统默认程序打开桌面文件或文件夹。
#[tauri::command(async)]
pub fn open_desktop_file(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR_QUICK_LOOK, "用系统程序打开桌面文件")?;
    open_desktop_file_inner(path)
}

fn open_desktop_file_inner(path: String) -> Result<(), String> {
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

/// 使用 Windows 系统默认浏览器直接打开桌面 `.html` / `.htm` 文件（即使 `.html` 默认关联到编辑器也优先调起默认浏览器）。
#[tauri::command(async)]
pub fn open_desktop_html_in_browser(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "用浏览器打开桌面网页文件")?;
    let (canonical, clean_path) = validate_desktop_target(&path, true)?;
    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ext != "html" && ext != "htm" {
        return Err("仅支持用默认浏览器打开 .html / .htm 文件".into());
    }

    #[cfg(windows)]
    {
        if let Some(browser_exe) = resolve_default_https_browser_exe() {
            if std::process::Command::new(&browser_exe)
                .arg(&clean_path)
                .spawn()
                .is_ok()
            {
                return Ok(());
            }
        }
        // 回退至系统 Shell 默认打开
        open_desktop_file_inner(clean_path)
    }

    #[cfg(not(windows))]
    {
        let _ = clean_path;
        Err("当前平台不支持用浏览器打开桌面 HTML 文件".into())
    }
}

#[cfg(windows)]
fn resolve_default_https_browser_exe() -> Option<String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER,
        KEY_READ, REG_VALUE_TYPE,
    };

    unsafe fn read_reg_string(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        let mut hkey = HKEY::default();
        let sub = HSTRING::from(subkey);
        if RegOpenKeyExW(root, &sub, Some(0), KEY_READ, &mut hkey).is_err() {
            return None;
        }
        let val_hstring = value_name.map(HSTRING::from);
        let val_ptr = val_hstring
            .as_ref()
            .map(|h| PCWSTR::from_raw(h.as_ptr()))
            .unwrap_or(PCWSTR::null());
        let mut data_type = REG_VALUE_TYPE(0);
        let mut buf_len: u32 = 0;
        let query_len = RegQueryValueExW(hkey, val_ptr, None, Some(&mut data_type), None, Some(&mut buf_len));
        if query_len.is_err() || buf_len < 2 {
            let _ = RegCloseKey(hkey);
            return None;
        }
        let mut buf = vec![0u8; buf_len as usize];
        let query_data = RegQueryValueExW(
            hkey,
            val_ptr,
            None,
            Some(&mut data_type),
            Some(buf.as_mut_ptr()),
            Some(&mut buf_len),
        );
        let _ = RegCloseKey(hkey);
        if query_data.is_err() {
            return None;
        }
        let wide: Vec<u16> = buf
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let nul = wide.iter().position(|&c| c == 0).unwrap_or(wide.len());
        let text = String::from_utf16_lossy(&wide[..nul]).trim().to_string();
        if text.is_empty() { None } else { Some(text) }
    }

    fn extract_exe_from_command(cmd: &str) -> Option<String> {
        let trimmed = cmd.trim();
        let candidate = if let Some(rest) = trimmed.strip_prefix('"') {
            rest.split('"').next().unwrap_or_default().trim()
        } else {
            trimmed.split_whitespace().next().unwrap_or_default().trim()
        };
        if candidate.is_empty() || !Path::new(candidate).is_file() {
            None
        } else {
            Some(candidate.to_string())
        }
    }

    unsafe {
        let prog_id = read_reg_string(
            HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
            Some("ProgId"),
        )?;
        let cmd = read_reg_string(
            HKEY_CLASSES_ROOT,
            &format!(r"{prog_id}\shell\open\command"),
            None,
        )?;
        extract_exe_from_command(&cmd)
    }
}

/// 调用资源管理器定位并选中指定桌面文件/文件夹。
#[tauri::command(async)]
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

        // 适配为 Quick Look 条目时应过滤掉文件夹，避免误把目录喂给文件内容预览
        let shelf_items = desktop_items_to_shelf_items(list);
        assert_eq!(shelf_items.len(), 1);
        assert_eq!(shelf_items[0].name, "note.md");
        assert!(!shelf_items[0].is_dir);
        assert_eq!(shelf_items[0].source.as_deref(), Some("desktop"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reuses_file_preview_engine_for_desktop_files() {
        let dir = temp_dir("reuse-preview");
        let file = dir.join("big.md");
        // 每个汉字 3 字节，构造超过 64KiB 的文本触发 file_preview 安全截断
        let content = "桌面文件预览".repeat(5000);
        fs::write(&file, content.as_bytes()).unwrap();

        let preview = crate::file_preview::read_preview(&file).unwrap();
        let val = serde_json::to_value(&preview).unwrap();
        assert_eq!(val["kind"], "text");
        assert_eq!(val["truncated"], true);
        assert_eq!(val["size"], content.len() as u64);
        let text = val["text"].as_str().unwrap();
        assert!(!text.is_empty());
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

    #[test]
    fn canonical_recheck_accepts_verbatim_paths_inside_and_rejects_escapes() {
        let desktop = Path::new(r"\\?\C:\Users\Tester\Desktop");
        assert!(ensure_canonical_within_desktop(Path::new(r"\\?\C:\Users\Tester\Desktop\a.txt"), desktop).is_ok());
        assert!(ensure_canonical_within_desktop(Path::new(r"\\?\C:\Users\Tester\Desktop\子目录\b.md"), desktop).is_ok());
        // 链接解析后落到桌面外 / 网络共享 / 桌面目录本身都必须拒绝
        assert!(ensure_canonical_within_desktop(Path::new(r"\\?\D:\Secrets\a.txt"), desktop).is_err());
        assert!(ensure_canonical_within_desktop(Path::new(r"\\?\UNC\server\share\a.txt"), desktop).is_err());
        assert!(ensure_canonical_within_desktop(Path::new(r"\\?\C:\Users\Tester\DesktopEvil\a.txt"), desktop).is_err());
        assert!(ensure_canonical_within_desktop(desktop, desktop).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn junction_inside_desktop_pointing_outside_is_rejected_after_canonicalize() {
        let desktop = temp_dir("junction-desktop");
        let outside = temp_dir("junction-outside");
        fs::write(outside.join("secret.txt"), b"secret").unwrap();
        fs::write(desktop.join("ok.txt"), b"ok").unwrap();
        let link = desktop.join("escape");
        let created = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false);
        if created {
            let lexical = link.join("secret.txt");
            // 字面判断会被联接骗过，canonical 复核必须拦下
            assert!(is_path_within_desktop(&lexical, &desktop));
            let canonical_desktop = fs::canonicalize(&desktop).unwrap();
            let canonical = fs::canonicalize(&lexical).unwrap();
            assert!(ensure_canonical_within_desktop(&canonical, &canonical_desktop).is_err());
            let inside = fs::canonicalize(desktop.join("ok.txt")).unwrap();
            assert!(ensure_canonical_within_desktop(&inside, &canonical_desktop).is_ok());
            let _ = fs::remove_dir(&link);
        }
        let _ = fs::remove_dir_all(&desktop);
        let _ = fs::remove_dir_all(&outside);
    }
}