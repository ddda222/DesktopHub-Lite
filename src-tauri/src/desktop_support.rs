use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use crate::{AppState, windows, toggle_panel, show_window, set_island_expanded};

pub const SHORTCUTS_FILE: &str = "shortcuts.json";
fn default_ocr_shortcut() -> String { "Ctrl+Shift+O".into() }
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortcuts {
    pub bar: String,
    pub clipboard: String,
    pub translation: String,
    #[serde(default = "default_ocr_shortcut")]
    pub ocr: String,
    #[serde(default)]
    pub errors: Vec<String>,
}
impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            bar: "Ctrl+Alt+Space".into(),
            clipboard: "Ctrl+Shift+V".into(),
            translation: "Ctrl+Shift+F".into(),
            ocr: default_ocr_shortcut(),
            errors: vec![],
        }
    }
}
/// 归一化并校验全局快捷键：先对各键位执行 `trim()`，再检查长度上限与大小写不敏感重复冲突。
pub fn normalize_and_validate_shortcuts(mut settings: Shortcuts) -> Result<Shortcuts, String> {
    settings.bar = settings.bar.trim().to_string();
    settings.clipboard = settings.clipboard.trim().to_string();
    settings.translation = settings.translation.trim().to_string();
    settings.ocr = settings.ocr.trim().to_string();
    settings.errors.clear();
    let keys = [
        &settings.bar,
        &settings.clipboard,
        &settings.translation,
        &settings.ocr,
    ];
    let mut seen = std::collections::HashSet::new();
    for key in keys {
        if !key.is_empty() && (key.len() > 80 || !seen.insert(key.to_lowercase())) {
            return Err("快捷键不能重复，且长度不能超过 80".into());
        }
    }
    Ok(settings)
}

/// 将指定快捷键集合注册到系统全局热键并返回失败提示列表。
fn register_entries(app: &AppHandle, settings: &Shortcuts) -> Vec<String> {
    let mut errors = Vec::new();
    for (key, target) in [
        (settings.bar.trim().to_string(), "bar"),
        (settings.clipboard.trim().to_string(), "clipboard"),
        (settings.translation.trim().to_string(), "translation"),
        (settings.ocr.trim().to_string(), "ocr"),
    ] {
        if key.is_empty() {
            continue;
        }
        if app
            .global_shortcut()
            .on_shortcut(key.as_str(), move |app, _, event| {
                if event.state() != ShortcutState::Pressed {
                    return;
                }
                if target == "ocr" {
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = crate::ocr::start_screen_ocr(handle.clone()).await {
                            let _ = handle.emit_to(
                                windows::BAR,
                                "island-feedback",
                                serde_json::json!({
                                    "kind": "app-error",
                                    "label": error,
                                    "urgent": true,
                                }),
                            );
                        }
                    });
                    return;
                }
                show_window(app, windows::BAR);
                if target != "bar" {
                    let _ = toggle_panel(app.clone(), target.into());
                } else {
                    set_island_expanded(app.clone(), true, Some(true));
                }
            })
            .is_err()
        {
            errors.push(format!("{key} 注册失败，可能已被占用，请更换组合键"));
        }
    }
    errors
}

pub fn register(app: &AppHandle) {
    let state = app.state::<AppState>();
    let snapshot = {
        let mut settings = state.shortcuts.lock().unwrap_or_else(|e| e.into_inner());
        settings.bar = settings.bar.trim().to_string();
        settings.clipboard = settings.clipboard.trim().to_string();
        settings.translation = settings.translation.trim().to_string();
        settings.ocr = settings.ocr.trim().to_string();
        settings.errors.clear();
        settings.clone()
    };
    let errors = register_entries(app, &snapshot);
    state
        .shortcuts
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .errors = errors;
}

#[tauri::command]
pub fn get_shortcuts(state: State<'_, AppState>) -> Shortcuts {
    state
        .shortcuts
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[tauri::command]
pub fn save_shortcuts(app: AppHandle, settings: Shortcuts) -> Result<Shortcuts, String> {
    let trimmed = normalize_and_validate_shortcuts(settings)?;
    let state = app.state::<AppState>();
    let previous = state
        .shortcuts
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    app.global_shortcut()
        .unregister_all()
        .map_err(|_| "无法释放旧快捷键".to_string())?;

    let errors = register_entries(&app, &trimmed);
    if !errors.is_empty() {
        // 新热键注册失败：释放已部分注册的新热键并立即恢复内存中的旧热键，绝不把失败配置写盘。
        let _ = app.global_shortcut().unregister_all();
        let mut restored = previous;
        restored.errors = register_entries(&app, &restored);
        *state.shortcuts.lock().unwrap_or_else(|e| e.into_inner()) = restored;
        return Err(errors.join("；"));
    }

    if let Err(err) = state.store.write(SHORTCUTS_FILE, &trimmed) {
        let _ = app.global_shortcut().unregister_all();
        let mut restored = previous;
        restored.errors = register_entries(&app, &restored);
        *state.shortcuts.lock().unwrap_or_else(|e| e.into_inner()) = restored;
        return Err(err);
    }

    *state.shortcuts.lock().unwrap_or_else(|e| e.into_inner()) = trimmed.clone();
    crate::windows::emit_to_visible(
        &app,
        &[windows::BAR, windows::SETTINGS, windows::POP],
        "shortcuts-changed",
        &trimmed,
    );
    Ok(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_shortcuts_trims_and_rejects_trimmed_duplicates() {
        let ok = normalize_and_validate_shortcuts(Shortcuts {
            bar: "  Ctrl+Alt+Space  ".into(),
            clipboard: " Ctrl+Shift+V".into(),
            translation: "Ctrl+Shift+F ".into(),
            ocr: "  Ctrl+Shift+O ".into(),
            errors: vec!["stale".into()],
        })
        .expect("去空白后的互异热键应校验通过");
        assert_eq!(ok.bar, "Ctrl+Alt+Space");
        assert_eq!(ok.clipboard, "Ctrl+Shift+V");
        assert_eq!(ok.translation, "Ctrl+Shift+F");
        assert_eq!(ok.ocr, "Ctrl+Shift+O");
        assert!(ok.errors.is_empty());

        let dup = normalize_and_validate_shortcuts(Shortcuts {
            bar: " Ctrl+Shift+V ".into(),
            clipboard: "ctrl+shift+v".into(),
            translation: "".into(),
            ocr: "Ctrl+Shift+O".into(),
            errors: vec![],
        });
        assert!(dup.is_err(), "带前后空白的重复快捷键归一化后必须被查重拦截");
    }
}
