//! 危险命令的调用窗口白名单（纵深防御）。
//!
//! capabilities/default.json 把全部自定义命令开放给所有窗口；能执行任意代码或写任意文件的命令
//! 在 Rust 侧再按调用窗口 label 校验一次，避免渲染外部内容的副窗（贴图、图片预览、截屏遮罩、
//! 便签等）一旦被注入脚本就能直接调用这些入口。命令参数里的 `tauri::WebviewWindow`
//! 由 Tauri 自动注入，前端调用无需改动。

use tauri::WebviewWindow;

/// 灵动岛主窗。
pub const BAR: &[&str] = &["bar"];
/// 灵动岛主窗与设置窗。
pub const BAR_SETTINGS: &[&str] = &["bar", "settings"];
/// 灵动岛主窗与溢出弹层。
pub const BAR_POP: &[&str] = &["bar", "pop"];
/// 灵动岛主窗、溢出弹层与设置窗。
pub const BAR_POP_SETTINGS: &[&str] = &["bar", "pop", "settings"];
/// 仅设置窗。
pub const SETTINGS: &[&str] = &["settings"];
/// Quick Look 预览窗（`quick-look` 与 `quick-look-*`）。
pub const QUICK_LOOK: &[&str] = &["quick-look", "quick-look-*"];
/// 灵动岛主窗与 Quick Look 预览窗。
pub const BAR_QUICK_LOOK: &[&str] = &["bar", "quick-look", "quick-look-*"];

/// 纯 label 匹配：条目以 `*` 结尾时按前缀匹配（前缀本身不含 `*`），否则要求完全相等。
pub fn label_allowed(label: &str, allowed: &[&str]) -> bool {
    allowed.iter().any(|pattern| match pattern.strip_suffix('*') {
        Some(prefix) => label.len() > prefix.len() && label.starts_with(prefix),
        None => label == *pattern,
    })
}

/// 校验 label 是否在白名单内，不在时返回明确的中文错误。
pub fn check_label(label: &str, allowed: &[&str], action: &str) -> Result<(), String> {
    if label_allowed(label, allowed) {
        Ok(())
    } else {
        crate::log_warn!("[安全] 已拒绝窗口「{label}」调用「{action}」");
        Err(format!("安全限制：当前窗口（{label}）无权执行「{action}」，请在对应的主界面中操作"))
    }
}

/// 校验调用命令的窗口是否在白名单内。
pub fn ensure_window(window: &WebviewWindow, allowed: &[&str], action: &str) -> Result<(), String> {
    check_label(window.label(), allowed, action)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_labels_match_only_themselves() {
        assert!(label_allowed("bar", BAR));
        assert!(!label_allowed("bar-2", BAR));
        assert!(!label_allowed("Bar", BAR));
        assert!(!label_allowed("", BAR));
        assert!(label_allowed("settings", BAR_SETTINGS));
        assert!(label_allowed("pop", BAR_POP_SETTINGS));
        assert!(!label_allowed("pop", BAR_SETTINGS));
    }

    #[test]
    fn prefix_patterns_cover_quick_look_family_only() {
        assert!(label_allowed("quick-look", QUICK_LOOK));
        assert!(label_allowed("quick-look-desktop", QUICK_LOOK));
        assert!(label_allowed("quick-look-3", QUICK_LOOK));
        // 前缀本身不带连字符时不能命中，避免 `quick-lookx` 之类的伪造 label
        assert!(!label_allowed("quick-lookx", QUICK_LOOK));
        assert!(!label_allowed("quick-look-", QUICK_LOOK));
        assert!(label_allowed("bar", BAR_QUICK_LOOK));
    }

    #[test]
    fn untrusted_secondary_windows_are_rejected_everywhere() {
        let lists: [&[&str]; 7] = [BAR, BAR_SETTINGS, BAR_POP, BAR_POP_SETTINGS, SETTINGS, QUICK_LOOK, BAR_QUICK_LOOK];
        for label in [
            "pin-image-1",
            "image-preview-2",
            "capture",
            "sticky-note-1",
            "notice",
            "translation",
            "clipboard-popup",
            "alt-tab-switcher",
        ] {
            for list in lists {
                assert!(!label_allowed(label, list), "{label} 不应命中 {list:?}");
            }
        }
    }

    #[test]
    fn check_label_returns_chinese_error() {
        assert!(check_label("bar", BAR, "执行打包脚本").is_ok());
        let error = check_label("pin-image-1", BAR, "执行打包脚本").unwrap_err();
        assert!(error.contains("安全限制"));
        assert!(error.contains("pin-image-1"));
        assert!(error.contains("执行打包脚本"));
    }
}
