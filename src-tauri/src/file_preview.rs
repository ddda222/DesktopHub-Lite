//! 中转文件的多格式快速预览（Quick Look）与受控纯文本原路径写回。
//! 仅按已登记条目 ID 访问原路径，绝不拷贝副本；严格限制预览上限与可编辑文本白名单。
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    time::UNIX_EPOCH,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use calamine::{open_workbook_auto, Data, Reader};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

pub const QUICK_LOOK_FILE_SAVED_EVENT: &str = "quick-look-file-saved";
pub const FILE_CONFLICT_MARKER: &str = "[FILE_CONFLICT]";

const TEXT_LIMIT: usize = 64 * 1024;
const EDIT_TEXT_LIMIT: usize = 2 * 1024 * 1024;
const SAVE_TEXT_LIMIT: usize = 4 * 1024 * 1024;
pub const IMAGE_LIMIT: u64 = 8 * 1024 * 1024;
const PDF_LIMIT: u64 = 20 * 1024 * 1024;
const DOCX_LIMIT: u64 = 12 * 1024 * 1024;
const EXCEL_LIMIT: u64 = 16 * 1024 * 1024;
const MEDIA_LIMIT: u64 = 24 * 1024 * 1024;
const MAX_SHEETS: usize = 16;
const MAX_SHEET_ROWS: usize = 500;
const MAX_SHEET_COLS: usize = 50;

/// 单个表格工作表预览数据结构（供 Excel 与 CSV 共用）。
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SheetPreview {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub total_rows: usize,
    pub total_cols: usize,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    kind: &'static str,
    size: Option<u64>,
    modified_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extension: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime: Option<String>,
    text: Option<String>,
    data_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sheets: Option<Vec<SheetPreview>>,
    #[serde(default)]
    truncated: bool,
    notice: Option<String>,
}

/// 纯文本保存写回结果（返回最新字节体积与修改时间，便于前端立即更新元信息）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveShelfTextResult {
    pub size: u64,
    pub modified_ms: Option<u64>,
}

/// 进入编辑模式时读取的磁盘原文件完整快照（正文 + 体积 + 修改时间戳，供保存乐观锁校验）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditableTextSnapshot {
    pub text: String,
    pub size: u64,
    pub modified_ms: Option<u64>,
}

/// Quick Look 保存成功后向所有窗口广播的文件刷新事件载荷。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickLookFileSavedEvent {
    pub id: String,
    pub path: String,
    pub size: u64,
    pub modified_ms: Option<u64>,
}

/// 判断路径是否为无扩展名或点开头的常见纯文本/配置文件（如 `.editorconfig` / `.gitignore` / `Dockerfile`）。
fn is_known_text_filename(filename_lower: &str) -> bool {
    matches!(
        filename_lower,
        ".editorconfig"
            | ".gitignore"
            | ".gitattributes"
            | ".gitmodules"
            | ".dockerignore"
            | ".npmrc"
            | ".yarnrc"
            | ".pnpmrc"
            | ".prettierrc"
            | ".prettierignore"
            | ".eslintrc"
            | ".eslintignore"
            | ".stylelintrc"
            | ".browserslistrc"
            | ".env"
            | ".env.local"
            | ".env.development"
            | ".env.production"
            | ".env.test"
            | ".env.example"
            | "dockerfile"
            | "makefile"
            | "procfile"
            | "readme"
            | "license"
            | "changelog"
            | "authors"
    ) || filename_lower.starts_with(".env.")
}

/// 判断路径是否为受支持的纯文本预览格式（含代码、Markdown、配置及点开头文本文件）。
fn is_plain_text_extension(ext_lower: &str) -> bool {
    matches!(
        ext_lower,
        "txt"
            | "md"
            | "markdown"
            | "json"
            | "jsonc"
            | "json5"
            | "log"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "cfg"
            | "conf"
            | "properties"
            | "xml"
            | "html"
            | "htm"
            | "css"
            | "scss"
            | "less"
            | "js"
            | "mjs"
            | "cjs"
            | "ts"
            | "mts"
            | "jsx"
            | "tsx"
            | "vue"
            | "svelte"
            | "rs"
            | "py"
            | "java"
            | "kt"
            | "kts"
            | "gradle"
            | "go"
            | "c"
            | "cc"
            | "cpp"
            | "h"
            | "hpp"
            | "cs"
            | "php"
            | "rb"
            | "sql"
            | "sh"
            | "bash"
            | "zsh"
            | "ps1"
            | "bat"
            | "cmd"
            | "env"
            | "gitignore"
            | "dockerfile"
            | "editorconfig"
            | "lock"
    )
}

/// 判断指定路径是否允许通过 Quick Look 编辑模式直接写回原路径（涵盖纯文本类与 `.csv`，严禁覆写二进制办公格式）。
pub(crate) fn is_editable_text_path(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext == "csv" || is_plain_text_extension(&ext) {
        return true;
    }
    let name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_lowercase();
    is_known_text_filename(&name)
}

fn metadata_modified_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

/// UTF-8 原子安全写回原路径（支持可选 `expected_modified_ms` 乐观锁并发校验）：
/// - 当 `force == false` 且磁盘修改时间与 `expected_modified_ms` 不一致时，拒绝覆盖并返回带冲突标记的提示；
/// - 写盘采用同目录唯一临时文件 + `sync_all` + 原子替换，防止半写入损坏原文件。
pub(crate) fn write_text_atomic_in_place_checked(
    path: &Path,
    content: &str,
    expected_modified_ms: Option<u64>,
    force: bool,
) -> Result<SaveShelfTextResult, String> {
    if content.len() > SAVE_TEXT_LIMIT {
        return Err("文本内容超过 4 MiB 安全写回上限，请用系统默认程序编辑".into());
    }
    let meta = path
        .metadata()
        .map_err(|_| "原文件已移动、删除或无法访问，无法保存")?;
    if !meta.is_file() {
        return Err("目标不是普通文件，无法写入".into());
    }
    if !is_editable_text_path(path) {
        return Err("该格式为防丢失样式/公式暂不支持内置写回，请点击「系统打开」编辑".into());
    }
    if !force {
        if let (Some(expected), Some(actual)) = (expected_modified_ms, metadata_modified_ms(&meta)) {
            if actual != expected {
                return Err(format!(
                    "{FILE_CONFLICT_MARKER} 文件已被其他窗口或外部程序修改，请选择「覆盖保存」或「重新加载」"
                ));
            }
        }
    }
    let parent = path
        .parent()
        .ok_or_else(|| "无法定位原文件所在目录".to_string())?;
    let file_name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("file");
    let tmp_name = format!(".{file_name}.dh-tmp-{}", uuid::Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> Result<(), String> {
        let mut file = File::create(&tmp_path).map_err(|e| format!("无法创建临时保存文件：{e}"))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("写入临时文件失败：{e}"))?;
        file.sync_all()
            .map_err(|e| format!("刷新磁盘缓存失败：{e}"))?;
        drop(file);
        replace_file_atomic(&tmp_path, path)
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    let updated = path.metadata().ok();
    Ok(SaveShelfTextResult {
        size: updated.as_ref().map_or(content.len() as u64, |m| m.len()),
        modified_ms: updated.as_ref().and_then(metadata_modified_ms),
    })
}

/// 兼容无乐观锁的直接原子写回包装（供已有测试复用）。
#[cfg(test)]
pub(crate) fn write_text_atomic_in_place(path: &Path, content: &str) -> Result<SaveShelfTextResult, String> {
    write_text_atomic_in_place_checked(path, content, None, true)
}

#[cfg(windows)]
fn replace_file_atomic(tmp_path: &Path, target_path: &Path) -> Result<(), String> {
    use windows::{
        core::HSTRING,
        Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH},
    };
    let src = HSTRING::from(tmp_path.as_os_str());
    let dst = HSTRING::from(target_path.as_os_str());
    unsafe {
        MoveFileExW(&src, &dst, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)
            .map_err(|e| format!("无法安全替换原文件（可能被其他程序占用）：{e}"))
    }
}

#[cfg(not(windows))]
fn replace_file_atomic(tmp_path: &Path, target_path: &Path) -> Result<(), String> {
    fs::rename(tmp_path, target_path).map_err(|e| format!("无法安全替换原文件：{e}"))
}

pub(crate) fn read_editable_snapshot(path: &Path) -> Result<EditableTextSnapshot, String> {
    let meta = path
        .metadata()
        .map_err(|_| "原文件已移动、删除或无法访问")?;
    if !meta.is_file() {
        return Err("目标不是普通文件，无法编辑".into());
    }
    if !is_editable_text_path(path) {
        return Err("该复杂格式暂不支持内置编辑，请用系统默认程序打开".into());
    }
    if meta.len() as usize > EDIT_TEXT_LIMIT {
        return Err("文件超过 2 MiB，为避免卡顿请点击「系统打开」用专业编辑器编辑".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| "无法读取原文件")?
        .take((EDIT_TEXT_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取原文件")?;
    if bytes.len() > EDIT_TEXT_LIMIT {
        return Err("文件超过 2 MiB，请点击「系统打开」编辑".into());
    }
    let text = decode_text(&bytes, false)
        .ok_or_else(|| "此文件不是受支持的 UTF-8 / UTF-16 文本，为防乱码暂不支持内置编辑".to_string())?;
    Ok(EditableTextSnapshot {
        text,
        size: meta.len(),
        modified_ms: metadata_modified_ms(&meta),
    })
}

fn read_editable_text(path: &Path) -> Result<String, String> {
    read_editable_snapshot(path).map(|s| s.text)
}

fn decode_text(bytes: &[u8], truncated: bool) -> Option<String> {
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little = bytes[0] == 0xff;
        if !truncated && (bytes.len() - 2) % 2 != 0 { return None; }
        let mut units: Vec<_> = bytes[2..].chunks_exact(2).map(|pair| {
            if little { u16::from_le_bytes([pair[0], pair[1]]) } else { u16::from_be_bytes([pair[0], pair[1]]) }
        }).collect();
        if truncated && units.last().is_some_and(|unit| (0xd800..=0xdbff).contains(unit)) { units.pop(); }
        return String::from_utf16(&units).ok().filter(|text| !text.contains('\0'));
    }
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    if bytes.contains(&0) { return None; }
    match std::str::from_utf8(bytes) {
        Ok(text) => Some(text.to_string()),
        Err(error) if truncated && error.error_len().is_none() =>
            std::str::from_utf8(&bytes[..error.valid_up_to()]).ok().map(str::to_string),
        Err(_) => None,
    }
}

fn format_float_clean(v: f64) -> String {
    if !v.is_finite() {
        return String::new();
    }
    if (v.fract()).abs() < 1e-10 && v.abs() < 1e15 {
        return format!("{}", v.round() as i64);
    }
    let s = format!("{v:.6}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// 将 Excel 序列日期（以 1899-12-30 为基准天，兼容 1900 闰年偏移）转为 `YYYY-MM-DD[ HH:MM:SS]` 字符串。
fn format_excel_serial_datetime(serial: f64) -> String {
    if !serial.is_finite() || serial < 0.0 || serial > 2_958_465.0 {
        return format_float_clean(serial);
    }
    let days = serial.floor() as i64;
    let frac = serial - serial.floor();
    // Howard Hinnant 公历算法：Excel 天数 0 对应 1899-12-30（1970-01-01 为 25569）
    let z = days - 25569 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    let total_secs = (frac * 86_400.0).round() as u32;
    if total_secs == 0 || total_secs >= 86_400 {
        format!("{year:04}-{m:02}-{d:02}")
    } else {
        let hh = total_secs / 3600;
        let mm = (total_secs % 3600) / 60;
        let ss = total_secs % 60;
        format!("{year:04}-{m:02}-{d:02} {hh:02}:{mm:02}:{ss:02}")
    }
}

fn format_excel_cell(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => format_float_clean(*f),
        Data::Bool(b) => if *b { "TRUE".into() } else { "FALSE".into() },
        Data::DateTime(dt) => format_excel_serial_datetime(dt.as_f64()),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("#{e:?}"),
    }
}

/// 读取 Excel 工作簿（.xlsx / .xls / .xlsb / .ods），严格限制工作表数与每表预览行列上限。
fn read_excel_sheets(path: &Path) -> Result<(Vec<SheetPreview>, Option<String>), String> {
    let mut workbook = open_workbook_auto(path).map_err(|e| format!("无法解析表格文件：{e}"))?;
    let all_names = workbook.sheet_names();
    if all_names.is_empty() {
        return Ok((Vec::new(), Some("该工作簿不包含可预览的工作表".into())));
    }
    let sheet_truncated = all_names.len() > MAX_SHEETS;
    let mut sheets = Vec::new();
    let mut any_row_truncated = false;

    for name in all_names.into_iter().take(MAX_SHEETS) {
        let Ok(range) = workbook.worksheet_range(&name) else {
            continue;
        };
        let (total_rows, total_cols) = range.get_size();
        let take_rows = total_rows.min(MAX_SHEET_ROWS);
        let take_cols = total_cols.min(MAX_SHEET_COLS);
        let truncated = total_rows > MAX_SHEET_ROWS || total_cols > MAX_SHEET_COLS;
        if truncated {
            any_row_truncated = true;
        }
        let mut rows = Vec::with_capacity(take_rows);
        for row in range.rows().take(take_rows) {
            let mut cells = Vec::with_capacity(take_cols);
            for cell in row.iter().take(take_cols) {
                cells.push(format_excel_cell(cell));
            }
            rows.push(cells);
        }
        sheets.push(SheetPreview {
            name,
            rows,
            total_rows,
            total_cols,
            truncated,
        });
    }

    let notice = if sheet_truncated {
        Some(format!("仅预览前 {MAX_SHEETS} 个工作表，每表最多 {MAX_SHEET_ROWS} 行 × {MAX_SHEET_COLS} 列"))
    } else if any_row_truncated {
        Some(format!("数据量较大，仅预览每表前 {MAX_SHEET_ROWS} 行 × {MAX_SHEET_COLS} 列，原文件未改动"))
    } else {
        None
    };
    Ok((sheets, notice))
}

/// 纯 Rust RFC-4180 兼容 CSV 解析器，支持双引号包裹、转义双引号与多行单元格，严格限制预览行列上限。
pub(crate) fn parse_csv_to_sheet(raw: &str, name: &str) -> SheetPreview {
    let mut all_rows: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut chars = raw.chars().peekable();
    let mut in_quotes = false;
    let mut total_rows: usize = 0;
    let mut total_cols: usize = 0;

    let push_row = |row: &mut Vec<String>,
                    all: &mut Vec<Vec<String>>,
                    t_rows: &mut usize,
                    t_cols: &mut usize| {
        if row.len() == 1 && row[0].is_empty() && all.is_empty() {
            row.clear();
            return;
        }
        *t_rows += 1;
        if row.len() > *t_cols {
            *t_cols = row.len();
        }
        if all.len() < MAX_SHEET_ROWS {
            let trimmed: Vec<String> = row.iter().take(MAX_SHEET_COLS).cloned().collect();
            all.push(trimmed);
        }
        row.clear();
    };

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cell.push(ch);
            }
            continue;
        }
        match ch {
            '"' if cell.is_empty() => in_quotes = true,
            ',' => {
                current_row.push(std::mem::take(&mut cell));
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                current_row.push(std::mem::take(&mut cell));
                push_row(&mut current_row, &mut all_rows, &mut total_rows, &mut total_cols);
            }
            '\n' => {
                current_row.push(std::mem::take(&mut cell));
                push_row(&mut current_row, &mut all_rows, &mut total_rows, &mut total_cols);
            }
            other => cell.push(other),
        }
    }
    if !cell.is_empty() || !current_row.is_empty() {
        current_row.push(cell);
        push_row(&mut current_row, &mut all_rows, &mut total_rows, &mut total_cols);
    }

    let truncated = total_rows > MAX_SHEET_ROWS || total_cols > MAX_SHEET_COLS;
    SheetPreview {
        name: name.to_string(),
        rows: all_rows,
        total_rows,
        total_cols,
        truncated,
    }
}

fn read_bounded_bytes(path: &Path, limit: u64, label: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| format!("无法读取{label}"))?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("无法读取{label}"))?;
    if bytes.len() as u64 > limit {
        return Err(format!("{label}已变大并超过预览上限，请用系统默认程序打开"));
    }
    Ok(bytes)
}

pub(crate) fn read_preview(path: &Path) -> Result<FilePreview, String> {
    let metadata = path.metadata().map_err(|_| "原文件已移动、删除或无法访问")?;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    let ext_badge = if extension.is_empty() { None } else { Some(extension.to_uppercase()) };

    let mut result = FilePreview {
        kind: "info",
        size: if metadata.is_file() { Some(metadata.len()) } else { None },
        modified_ms: metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|time| time.as_millis() as u64),
        extension: ext_badge,
        mime: None,
        text: None,
        data_uri: None,
        sheets: None,
        truncated: false,
        notice: None,
    };

    if metadata.is_dir() {
        result.kind = "folder";
        result.extension = Some("DIR".into());
        result.notice = Some("文件夹不展开读取，可一键打开所在位置查看内容".into());
        return Ok(result);
    }
    if !metadata.is_file() {
        return Err("暂不支持这种文件对象的预览".into());
    }

    // 1. 图片预览（含 SVG 安全按 data URI 图像展示）
    let image_mime = match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    };
    if let Some(mime) = image_mime {
        result.mime = Some(mime.into());
        if metadata.len() > IMAGE_LIMIT {
            result.notice = Some("图片超过 8 MiB，请用系统默认程序打开查看".into());
            return Ok(result);
        }
        let bytes = read_bounded_bytes(path, IMAGE_LIMIT, "图片")?;
        result.kind = "image";
        result.data_uri = Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)));
        return Ok(result);
    }

    // 2. PDF 预览（受限大小内返回 data URI，由前端转 Blob URL 交给浏览器原生 PDF 引擎渲染）
    if extension == "pdf" {
        result.mime = Some("application/pdf".into());
        if metadata.len() > PDF_LIMIT {
            result.kind = "info";
            result.notice = Some("PDF 文件超过 20 MiB，建议直接用系统默认程序打开".into());
            return Ok(result);
        }
        let bytes = read_bounded_bytes(path, PDF_LIMIT, "PDF 文件")?;
        result.kind = "pdf";
        result.data_uri = Some(format!("data:application/pdf;base64,{}", STANDARD.encode(bytes)));
        return Ok(result);
    }

    // 3. Excel 工作簿（.xlsx / .xls / .xlsb / .ods）通过 calamine 后端结构化解析
    if matches!(extension.as_str(), "xlsx" | "xls" | "xlsb" | "ods") {
        if metadata.len() > EXCEL_LIMIT {
            result.kind = "info";
            result.notice = Some("表格文件超过 16 MiB，请用系统默认程序打开".into());
            return Ok(result);
        }
        let (sheets, notice) = read_excel_sheets(path)?;
        result.kind = "spreadsheet";
        result.truncated = sheets.iter().any(|s| s.truncated) || notice.is_some();
        result.sheets = Some(sheets);
        result.notice = notice;
        return Ok(result);
    }

    // 4. CSV 表格（结构化预览，支持搜索与单元格复制）
    if extension == "csv" {
        const CSV_LIMIT: usize = 2 * 1024 * 1024;
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(|_| "无法读取 CSV 文件")?
            .take((CSV_LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "无法读取 CSV 文件")?;
        let byte_truncated = bytes.len() > CSV_LIMIT;
        bytes.truncate(CSV_LIMIT);
        if let Some(text) = decode_text(&bytes, byte_truncated) {
            let sheet_name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Sheet1");
            let mut sheet = parse_csv_to_sheet(&text, sheet_name);
            if byte_truncated {
                sheet.truncated = true;
            }
            let any_trunc = sheet.truncated;
            result.kind = "spreadsheet";
            result.truncated = any_trunc;
            result.sheets = Some(vec![sheet]);
            // 未截断的 CSV 同时附带原始文本，方便在预览窗内切换源码或就地编辑单元格后安全写回原路径。
            if !byte_truncated {
                result.text = Some(text);
            }
            if any_trunc {
                result.notice = Some(format!("数据量较大，仅预览前 {MAX_SHEET_ROWS} 行 × {MAX_SHEET_COLS} 列"));
            }
            return Ok(result);
        }
        result.notice = Some("CSV 编码暂不受支持，请用系统默认程序打开".into());
        return Ok(result);
    }

    // 5. Word (.docx)：回传二进制 data URI，交由前端 mammoth 渲染为适配全主题的干净阅读排版
    if extension == "docx" {
        const DOCX_MIME: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        result.mime = Some(DOCX_MIME.into());
        if metadata.len() > DOCX_LIMIT {
            result.kind = "legacy-office";
            result.notice = Some("Word 文档超过 12 MiB，建议直接用系统默认程序打开".into());
            return Ok(result);
        }
        let bytes = read_bounded_bytes(path, DOCX_LIMIT, "Word 文档")?;
        result.kind = "docx";
        result.data_uri = Some(format!("data:{DOCX_MIME};base64,{}", STANDARD.encode(bytes)));
        return Ok(result);
    }

    // 6. 旧版二进制 Office / 演示文稿（.doc / .ppt / .pptx）：展示元信息卡与一键系统打开
    if matches!(extension.as_str(), "doc" | "ppt" | "pptx" | "wps" | "et" | "dps") {
        result.kind = "legacy-office";
        result.notice = Some("此办公文档格式暂不支持内嵌渲染，可点击下方按钮用系统默认程序打开".into());
        return Ok(result);
    }

    // 7. 音频预览
    let audio_mime = match extension.as_str() {
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "ogg" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        "flac" => Some("audio/flac"),
        "aac" => Some("audio/aac"),
        _ => None,
    };
    if let Some(mime) = audio_mime {
        result.mime = Some(mime.into());
        if metadata.len() > MEDIA_LIMIT {
            result.notice = Some("音频超过 24 MiB，请用系统默认程序播放".into());
            return Ok(result);
        }
        let bytes = read_bounded_bytes(path, MEDIA_LIMIT, "音频文件")?;
        result.kind = "audio";
        result.data_uri = Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)));
        return Ok(result);
    }

    // 8. 视频预览
    let video_mime = match extension.as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        _ => None,
    };
    if let Some(mime) = video_mime {
        result.mime = Some(mime.into());
        if metadata.len() > MEDIA_LIMIT {
            result.notice = Some("视频超过 24 MiB，请用系统默认程序播放".into());
            return Ok(result);
        }
        let bytes = read_bounded_bytes(path, MEDIA_LIMIT, "视频文件")?;
        result.kind = "video";
        result.data_uri = Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)));
        return Ok(result);
    }

    // 9. 文本 / Markdown / JSON / 代码 / 点开头配置文件（如 .editorconfig）
    let file_name_lower = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_lowercase();
    if is_plain_text_extension(&extension) || is_known_text_filename(&file_name_lower) {
        if result.extension.is_none() {
            result.extension = Some(if file_name_lower.starts_with('.') { "CONF".into() } else { "TEXT".into() });
        }
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(|_| "无法读取文本")?
            .take((TEXT_LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "无法读取文本")?;
        let truncated = bytes.len() > TEXT_LIMIT;
        bytes.truncate(TEXT_LIMIT);
        if let Some(text) = decode_text(&bytes, truncated) {
            result.kind = "text";
            result.text = Some(text);
            result.truncated = truncated;
            if truncated {
                result.notice = Some("仅预览前 64 KiB，进入编辑将按需读取完整正文".into());
            }
        } else {
            result.notice = Some("此文件不是受支持的 UTF-8 / UTF-16 文本，请用系统默认程序打开".into());
        }
    } else {
        result.notice = Some("此格式暂不支持内容预览，可一键用系统默认程序打开或定位所在文件夹".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn preview_shelf_file(app: AppHandle, id: String) -> Result<FilePreview, String> {
    let paths = crate::file_shelf::selected_paths(&app.state::<crate::AppState>(), &[id])?;
    tauri::async_runtime::spawn_blocking(move || read_preview(Path::new(&paths[0])))
        .await
        .map_err(|_| "文件预览未完成，请重试".to_string())?
}

/// 用系统默认程序打开中转站中的指定文件（仅操作已登记的中转条目）。
#[tauri::command]
pub fn open_shelf_file(
    window: tauri::WebviewWindow,
    state: State<'_, crate::AppState>,
    id: String,
) -> Result<(), String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::QUICK_LOOK, "用系统程序打开中转站文件")?;
    let paths = crate::file_shelf::selected_paths(&state, &[id])?;
    crate::launcher::launch(&paths[0])
}

/// 读取已登记中转文本文件的完整 UTF-8 内容供 Quick Look 编辑模式使用（上限 2 MiB，不拷贝副本）。
#[tauri::command]
pub async fn read_shelf_file_text(app: AppHandle, id: String) -> Result<String, String> {
    let paths = crate::file_shelf::selected_paths(&app.state::<crate::AppState>(), &[id])?;
    tauri::async_runtime::spawn_blocking(move || read_editable_text(Path::new(&paths[0])))
        .await
        .map_err(|_| "读取编辑文本未完成，请重试".to_string())?
}

/// 读取已登记中转文本/CSV 文件的最新完整正文及磁盘修改时间戳（供 Quick Look 编辑与乐观锁基线使用）。
#[tauri::command]
pub async fn read_shelf_file_edit_snapshot(
    app: AppHandle,
    id: String,
) -> Result<EditableTextSnapshot, String> {
    let paths = crate::file_shelf::selected_paths(&app.state::<crate::AppState>(), &[id])?;
    tauri::async_runtime::spawn_blocking(move || read_editable_snapshot(Path::new(&paths[0])))
        .await
        .map_err(|_| "读取编辑文本未完成，请重试".to_string())?
}

/// 将 Quick Look 编辑后的纯文本/CSV 内容以 UTF-8 原子安全写回原路径：
/// - 支持可选 `expected_modified_ms` 乐观锁与 `force` 强制覆盖；
/// - 写回成功后向所有窗口广播 `quick-look-file-saved` 事件，联动刷新其他非脏预览窗格。
#[tauri::command]
pub async fn save_shelf_file_text(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    content: String,
    expected_modified_ms: Option<u64>,
    force: Option<bool>,
) -> Result<SaveShelfTextResult, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::QUICK_LOOK, "写回中转站文件")?;
    let paths = crate::file_shelf::selected_paths(&app.state::<crate::AppState>(), &[id.clone()])?;
    let target_path = paths[0].clone();
    let path_for_write = target_path.clone();
    let force_write = force.unwrap_or(false);
    let saved = tauri::async_runtime::spawn_blocking(move || {
        write_text_atomic_in_place_checked(
            Path::new(&path_for_write),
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
        QUICK_LOOK_FILE_SAVED_EVENT,
        &QuickLookFileSavedEvent {
            id,
            path: target_path,
            size: saved.size,
            modified_ms: saved.modified_ms,
        },
    );
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_boundary_and_encoding() {
        assert_eq!(decode_text(&[b'a', 0xe4, 0xbd], true), Some("a".into()));
        assert_eq!(decode_text(&[b'a', 0xe4, 0xbd], false), None);
        assert_eq!(decode_text(&[0xff, 0xfe, 0x60, 0x4f], false), Some("你".into()));
        assert_eq!(decode_text(&[0xfe, 0xff, 0x4f, 0x60], false), Some("你".into()));
        assert_eq!(decode_text(b"a\0b", false), None);
    }

    #[test]
    fn parses_csv_with_quotes_escaped_quotes_and_crlf() {
        let csv = "项目,金额,备注\r\n\"DesktopHub, Lite\",1280,\"含\"\"引号\"\"说明\"\r\nOrca,99.5,正常";
        let sheet = parse_csv_to_sheet(csv, "数据");
        assert_eq!(sheet.name, "数据");
        assert_eq!(sheet.total_rows, 3);
        assert_eq!(sheet.total_cols, 3);
        assert!(!sheet.truncated);
        assert_eq!(sheet.rows[0], vec!["项目", "金额", "备注"]);
        assert_eq!(sheet.rows[1], vec!["DesktopHub, Lite", "1280", "含\"引号\"说明"]);
        assert_eq!(sheet.rows[2], vec!["Orca", "99.5", "正常"]);
    }

    #[test]
    fn formats_excel_float_cleanly() {
        assert_eq!(format_float_clean(42.0), "42");
        assert_eq!(format_float_clean(3.1415), "3.1415");
        assert_eq!(format_float_clean(12.500000), "12.5");
    }

    #[test]
    fn dispatches_legacy_office_and_csv_files() {
        let dir = std::env::temp_dir().join(format!("dh-ql-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let doc_path = dir.join("old.doc");
        std::fs::write(&doc_path, b"legacy doc bytes").unwrap();
        let doc_preview = read_preview(&doc_path).unwrap();
        assert_eq!(doc_preview.kind, "legacy-office");
        assert_eq!(doc_preview.extension.as_deref(), Some("DOC"));

        let csv_path = dir.join("metrics.csv");
        std::fs::write(&csv_path, "name,value\ncpu,42\ngpu,18\n").unwrap();
        let csv_preview = read_preview(&csv_path).unwrap();
        assert_eq!(csv_preview.kind, "spreadsheet");
        assert_eq!(csv_preview.sheets.as_ref().unwrap()[0].total_rows, 3);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_chinese_and_special_char_paths_across_formats() {
        let dir = std::env::temp_dir().join(format!("dh-ql-中文 路径 (2026)-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let md_path = dir.join("elder-ui_暂存区更改清单_2026-11-15 (最终版).md");
        std::fs::write(&md_path, "# 暂存区清单\n- [x] 修复快速预览\n").unwrap();
        let md_preview = read_preview(&md_path).unwrap();
        assert_eq!(md_preview.kind, "text");
        assert!(md_preview.text.as_deref().unwrap_or("").contains("修复快速预览"));

        let pdf_path = dir.join("说明 文档 #1.pdf");
        std::fs::write(&pdf_path, b"%PDF-1.4\n%%EOF\n").unwrap();
        let pdf_preview = read_preview(&pdf_path).unwrap();
        assert_eq!(pdf_preview.kind, "pdf");
        assert_eq!(pdf_preview.mime.as_deref(), Some("application/pdf"));
        assert!(pdf_preview.data_uri.as_deref().unwrap_or("").starts_with("data:application/pdf;base64,"));

        let docx_path = dir.join("需求 说明书.docx");
        std::fs::write(&docx_path, b"PK\x03\x04dummy-docx").unwrap();
        let docx_preview = read_preview(&docx_path).unwrap();
        assert_eq!(docx_preview.kind, "docx");
        assert!(docx_preview.data_uri.as_deref().unwrap_or("").starts_with("data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,"));

        let png_path = dir.join("截图 预览.png");
        std::fs::write(&png_path, b"\x89PNG\r\n\x1a\n").unwrap();
        let png_preview = read_preview(&png_path).unwrap();
        assert_eq!(png_preview.kind, "image");
        assert!(png_preview.data_uri.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));

        let audio_path = dir.join("语音 备忘.mp3");
        std::fs::write(&audio_path, b"ID3dummy").unwrap();
        let audio_preview = read_preview(&audio_path).unwrap();
        assert_eq!(audio_preview.kind, "audio");
        assert!(audio_preview.data_uri.as_deref().unwrap_or("").starts_with("data:audio/mpeg;base64,"));

        let video_path = dir.join("录屏 演示.mp4");
        std::fs::write(&video_path, b"\x00\x00\x00\x18ftypmp42").unwrap();
        let video_preview = read_preview(&video_path).unwrap();
        assert_eq!(video_preview.kind, "video");
        assert!(video_preview.data_uri.as_deref().unwrap_or("").starts_with("data:video/mp4;base64,"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn editable_whitelist_covers_dot_config_and_rejects_complex_office() {
        assert!(is_editable_text_path(Path::new("D:\\work\\.editorconfig")));
        assert!(is_editable_text_path(Path::new("D:\\work\\.gitignore")));
        assert!(is_editable_text_path(Path::new("D:\\work\\.env.local")));
        assert!(is_editable_text_path(Path::new("D:\\work\\notes.md")));
        assert!(is_editable_text_path(Path::new("D:\\work\\data.csv")));
        assert!(is_editable_text_path(Path::new("D:\\work\\config.toml")));
        assert!(!is_editable_text_path(Path::new("D:\\work\\report.xlsx")));
        assert!(!is_editable_text_path(Path::new("D:\\work\\spec.docx")));
        assert!(!is_editable_text_path(Path::new("D:\\work\\manual.pdf")));
        assert!(!is_editable_text_path(Path::new("D:\\work\\photo.png")));
    }

    #[test]
    fn atomic_save_writes_utf8_in_place_and_rejects_non_editable_or_missing() {
        let dir = std::env::temp_dir().join(format!("dh-ql-save-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let cfg_path = dir.join(".editorconfig");
        std::fs::write(&cfg_path, "root = true\n").unwrap();
        let preview_before = read_preview(&cfg_path).unwrap();
        assert_eq!(preview_before.kind, "text");

        let saved = write_text_atomic_in_place(&cfg_path, "root = true\n[*]\ncharset = utf-8\n").unwrap();
        assert!(saved.size > 12);
        assert_eq!(
            std::fs::read_to_string(&cfg_path).unwrap(),
            "root = true\n[*]\ncharset = utf-8\n"
        );
        // 确认同目录无临时文件残留
        let entries: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![".editorconfig".to_string()]);

        // 复杂二进制格式拒绝写入，保护原文件不被破坏
        let xlsx_path = dir.join("sheet.xlsx");
        std::fs::write(&xlsx_path, b"PK\x03\x04origin").unwrap();
        assert!(write_text_atomic_in_place(&xlsx_path, "corrupt").is_err());
        assert_eq!(std::fs::read(&xlsx_path).unwrap(), b"PK\x03\x04origin");

        // 不存在的路径与目录均拒绝写入
        assert!(write_text_atomic_in_place(&dir.join("missing.txt"), "hello").is_err());
        assert!(write_text_atomic_in_place(&dir, "hello").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn optimistic_lock_detects_concurrent_modification_and_allows_force_overwrite() {
        let dir = std::env::temp_dir().join(format!("dh-ql-lock-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let txt_path = dir.join("notes.txt");
        std::fs::write(&txt_path, "v1").unwrap();

        let snap = read_editable_snapshot(&txt_path).unwrap();
        assert_eq!(snap.text, "v1");
        let base_ms = snap.modified_ms.expect("应返回文件修改时间");

        // 传入过期基线时间戳且 force=false 时应触发乐观锁冲突保护，不覆写磁盘内容
        let stale_ms = base_ms.saturating_sub(5_000);
        let err = write_text_atomic_in_place_checked(&txt_path, "stale-write", Some(stale_ms), false)
            .unwrap_err();
        assert!(err.starts_with(FILE_CONFLICT_MARKER));
        assert_eq!(std::fs::read_to_string(&txt_path).unwrap(), "v1");

        // 传入准确基线时间戳时正常写回成功
        let ok = write_text_atomic_in_place_checked(&txt_path, "v2", Some(base_ms), false).unwrap();
        assert_eq!(std::fs::read_to_string(&txt_path).unwrap(), "v2");

        // 显式 force=true 时允许覆盖保存
        let forced = write_text_atomic_in_place_checked(
            &txt_path,
            "v3-forced",
            Some(stale_ms),
            true,
        )
        .unwrap();
        assert!(forced.size == 9);
        assert!(ok.size == 2);
        assert_eq!(std::fs::read_to_string(&txt_path).unwrap(), "v3-forced");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
