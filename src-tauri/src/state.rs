//! 跨窗口共享的界面状态。
//!
//! 每个 Tauri 窗口是独立 WebView，各自有独立的 JS 上下文，所以「当前打开哪个弹层」
//! 「当前分类」「当前主题」这类状态不能放在 Vue store 里，必须由 Rust 持有并广播给所有窗口。

use crate::desktop_features::IslandAppearance;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Mutex;

pub const PANEL_APPLICATIONS: &str = "applications";
pub const PANEL_CLIPBOARD: &str = "clipboard";
pub const PANEL_TRANSLATION: &str = "translation";
pub const PANEL_FILES: &str = "files";
pub const PANEL_PACK: &str = "pack";
pub const PANEL_CATEGORY: &str = "category";
pub const PANEL_OVERFLOW: &str = "overflow";

pub const THEME_DARK: &str = "dark";
pub const THEME_LIGHT: &str = "light";
pub const THEME_MIDNIGHT: &str = "midnight";
pub const THEME_MECHA: &str = "mecha";
pub const THEME_PIXEL: &str = "pixel";
pub const THEME_BLUEPRINT: &str = "blueprint";
pub const THEME_NEON: &str = "neon";
pub const THEME_SYSTEM: &str = "system";
pub const THEME_LIQUID_GLASS: &str = "liquid-glass";

pub fn valid_theme(theme: &str) -> bool {
    matches!(
        theme,
        THEME_DARK
            | THEME_LIGHT
            | THEME_MIDNIGHT
            | THEME_MECHA
            | THEME_PIXEL
            | THEME_BLUEPRINT
            | THEME_NEON
            | THEME_SYSTEM
            | THEME_LIQUID_GLASS
    )
}

/// 将已下线的旧版主题平滑映射到明/暗基线主题，确保旧配置文件或旧备份仍可无损加载。
pub fn normalize_theme(theme: &str) -> String {
    match theme {
        "liquid" => THEME_DARK.to_string(),
        "scroll" | "clay" => THEME_LIGHT.to_string(),
        other if valid_theme(other) => other.to_string(),
        _ => THEME_DARK.to_string(),
    }
}

pub const CATEGORY_ALL: &str = "all";

pub const ISLAND_SHAPE_FLOATING: &str = "floating";
pub const ISLAND_SHAPE_NOTCH: &str = "notch";
pub const ISLAND_SHAPE_SPLIT: &str = "split";

pub fn valid_island_shape(shape: &str) -> bool {
    matches!(
        shape,
        ISLAND_SHAPE_FLOATING | ISLAND_SHAPE_NOTCH | ISLAND_SHAPE_SPLIT
    )
}

/// 兼容旧配置或异常字段，统一回退到默认悬浮胶囊形态。
pub fn normalize_island_shape(shape: &str) -> String {
    if valid_island_shape(shape) {
        shape.to_string()
    } else {
        ISLAND_SHAPE_FLOATING.to_string()
    }
}

fn default_island_shape() -> String {
    ISLAND_SHAPE_FLOATING.to_string()
}

/// 本机调音台只保存手动隐藏的标识和名称，设备离线后仍能在设置中恢复。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerVisibility {
    pub devices: BTreeMap<String, String>,
    pub apps: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiState {
    pub island_expanded: bool,
    pub island_anchor: String,
    #[serde(default = "default_island_shape")]
    pub island_shape: String,
    pub island_page: String,
    pub island_hover_ms: u32,
    pub island_leave_ms: u32,
    pub island_reduced_motion: bool,
    pub wechat_enabled: bool,
    pub wechat_status: String,
    pub wechat_attention: bool,
    pub wechat_event: u32,
    pub island_appearance: IslandAppearance,
    #[serde(default)]
    pub mixer_visibility: MixerVisibility,
    /// 仅运行时使用，不把失败状态写入偏好文件。
    pub island_capture_error: Option<String>,
    /// 正在执行的翻译请求数，只在运行期广播。
    #[serde(default)]
    pub translation_pending: usize,
    pub fullscreen_suppressed: bool,
    /// 当前打开的弹层：clipboard / translation / category / overflow / null
    pub panel: Option<String>,
    pub settings_open: bool,
    pub settings_request: Option<(u64, String)>,
    /// 暂停记录剪贴板（阶段 1 只保存开关，不监听系统剪贴板）
    pub paused: bool,
    /// 图标条当前分类，弹层窗口也要按同一分类展示
    pub active_category_id: String,
    /// dark / light / midnight / system
    pub theme: String,
    /// 用户显式设置的开机自启意图（`None` 表示尚未记录或由旧版本升级而来）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch_at_login: Option<bool>,
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            island_expanded: false,
            island_anchor: "center".into(),
            island_shape: default_island_shape(),
            island_page: default_page(),
            island_hover_ms: default_hover(),
            island_leave_ms: default_leave(),
            island_reduced_motion: false,
            wechat_enabled: false,
            wechat_status: "off".into(),
            wechat_attention: false,
            wechat_event: 0,
            island_appearance: IslandAppearance::default(),
            mixer_visibility: MixerVisibility::default(),
            island_capture_error: None,
            translation_pending: 0,
            fullscreen_suppressed: false,
            panel: None,
            settings_open: false,
            settings_request: None,
            paused: false,
            active_category_id: CATEGORY_ALL.to_string(),
            theme: THEME_DARK.to_string(),
            launch_at_login: None,
        }
    }
}

pub struct UiStateHandle(pub Mutex<UiState>);

impl UiStateHandle {
    pub fn new(initial: UiState) -> Self {
        Self(Mutex::new(initial))
    }

    pub fn snapshot(&self) -> UiState {
        self.0.lock().map(|s| s.clone()).unwrap_or_default()
    }

    /// 修改状态并返回快照。锁中毒时不 panic，返回当前默认值。
    pub fn update<F: FnOnce(&mut UiState)>(&self, f: F) -> UiState {
        match self.0.lock() {
            Ok(mut guard) => {
                f(&mut guard);
                guard.clone()
            }
            Err(_) => UiState::default(),
        }
    }
}

/// 需要跨重启保留的界面偏好（分类与主题）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPreferences {
    #[serde(default = "default_anchor")]
    pub island_anchor: String,
    #[serde(default = "default_island_shape")]
    pub island_shape: String,
    #[serde(default = "default_page")]
    pub island_page: String,
    #[serde(default = "default_hover")]
    pub island_hover_ms: u32,
    #[serde(default = "default_leave")]
    pub island_leave_ms: u32,
    #[serde(default)]
    pub island_reduced_motion: bool,
    #[serde(default)]
    pub wechat_enabled: bool,
    #[serde(default)]
    pub island_appearance: IslandAppearance,
    #[serde(default)]
    pub mixer_visibility: MixerVisibility,
    pub active_category_id: String,
    pub theme: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch_at_login: Option<bool>,
}

impl Default for UiPreferences {
    fn default() -> Self {
        Self {
            island_anchor: default_anchor(),
            island_shape: default_island_shape(),
            island_page: default_page(),
            island_hover_ms: default_hover(),
            island_leave_ms: default_leave(),
            island_reduced_motion: false,
            wechat_enabled: false,
            island_appearance: IslandAppearance::default(),
            mixer_visibility: MixerVisibility::default(),
            active_category_id: CATEGORY_ALL.to_string(),
            theme: THEME_DARK.to_string(),
            launch_at_login: None,
        }
    }
}

impl UiPreferences {
    pub fn from_state(state: &UiState) -> Self {
        Self {
            island_anchor: state.island_anchor.clone(),
            island_shape: normalize_island_shape(&state.island_shape),
            island_page: state.island_page.clone(),
            island_hover_ms: state.island_hover_ms,
            island_leave_ms: state.island_leave_ms,
            island_reduced_motion: state.island_reduced_motion,
            wechat_enabled: state.wechat_enabled,
            island_appearance: state.island_appearance.clone(),
            mixer_visibility: state.mixer_visibility.clone(),
            active_category_id: state.active_category_id.clone(),
            theme: state.theme.clone(),
            launch_at_login: state.launch_at_login,
        }
    }
}

fn default_anchor() -> String {
    "center".into()
}

fn default_page() -> String {
    PANEL_APPLICATIONS.into()
}
fn default_hover() -> u32 {
    320
}
fn default_leave() -> u32 {
    450
}

pub fn valid_island_page(page: &str) -> bool {
    matches!(
        page,
        PANEL_APPLICATIONS | PANEL_CLIPBOARD | PANEL_TRANSLATION | PANEL_FILES | "audio" | PANEL_PACK
    )
}

/// 前端按需订阅各后台采集模块的运行状态；未同步前（`synced == false`）按全量允许回退。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderDemand {
    pub synced: bool,
    pub bar_visible: bool,
    pub tucked: bool,
    pub expanded: bool,
    pub want_net: bool,
    pub want_cpu: bool,
    pub want_gpu: bool,
    pub want_memory: bool,
    pub want_peripherals: bool,
    pub want_orca_accounts: bool,
}
