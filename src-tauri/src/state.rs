//! 跨窗口共享的界面状态。
//!
//! 每个 Tauri 窗口是独立 WebView，各自有独立的 JS 上下文，所以「当前打开哪个弹层」
//! 「当前分类」「当前主题」这类状态不能放在 Vue store 里，必须由 Rust 持有并广播给所有窗口。

use crate::desktop_features::IslandAppearance;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Mutex;

pub const PANEL_APPLICATIONS: &str = "applications";
pub const PANEL_NOTIFICATIONS: &str = "notifications";
pub const PANEL_CLIPBOARD: &str = "clipboard";
pub const PANEL_TRANSLATION: &str = "translation";
pub const PANEL_FILES: &str = "files";
pub const PANEL_PACK: &str = "pack";
pub const PANEL_ROUTING: &str = "routing";
pub const PANEL_STICKY: &str = "sticky";
pub const PANEL_EXPENSES: &str = "expenses";
pub const PANEL_CATEGORY: &str = "category";
pub const PANEL_OVERFLOW: &str = "overflow";

pub const THEME_DARK: &str = "dark";
pub const THEME_ACRYLIC: &str = "acrylic";
pub const THEME_LUMINA: &str = "lumina";
pub const THEME_CUSTOM: &str = "custom";
pub const THEME_LIGHT: &str = "light";
pub const THEME_MIDNIGHT: &str = "midnight";
pub const THEME_MECHA: &str = "mecha";
pub const THEME_PIXEL: &str = "pixel";
pub const THEME_BLUEPRINT: &str = "blueprint";
pub const THEME_NEON: &str = "neon";
pub const THEME_CRYSTAL: &str = "crystal";
pub const THEME_INK: &str = "ink";
pub const THEME_SYSTEM: &str = "system";

pub fn valid_theme(theme: &str) -> bool {
    matches!(
        theme,
        THEME_DARK
            | THEME_ACRYLIC
            | THEME_LUMINA
            | THEME_CUSTOM
            | THEME_LIGHT
            | THEME_MIDNIGHT
            | THEME_MECHA
            | THEME_PIXEL
            | THEME_BLUEPRINT
            | THEME_NEON
            | THEME_CRYSTAL
            | THEME_INK
            | THEME_SYSTEM
    )
}

/// 保留极简石墨（dark）、流光内照（lumina）与自定义（custom），已移除的历史主题（含 acrylic）统一归一化为极简石墨（dark）。
pub fn normalize_theme(theme: &str) -> String {
    match theme {
        THEME_LUMINA => THEME_LUMINA.to_string(),
        THEME_CUSTOM => THEME_CUSTOM.to_string(),
        _ => THEME_DARK.to_string(),
    }
}

pub const CATEGORY_ALL: &str = "all";

pub const ISLAND_SHAPE_FLOATING: &str = "floating";
pub const ISLAND_SHAPE_NOTCH: &str = "notch";

pub fn valid_island_shape(shape: &str) -> bool {
    matches!(shape, ISLAND_SHAPE_FLOATING | ISLAND_SHAPE_NOTCH)
}

/// 兼容旧配置或异常字段：历史 `split` 自动平滑回退为 `notch`，其余未知值回退 `floating`。
pub fn normalize_island_shape(shape: &str) -> String {
    if shape == "split" {
        ISLAND_SHAPE_NOTCH.to_string()
    } else if valid_island_shape(shape) {
        shape.to_string()
    } else {
        ISLAND_SHAPE_FLOATING.to_string()
    }
}

fn default_island_shape() -> String {
    ISLAND_SHAPE_FLOATING.to_string()
}

pub const ISLAND_NAV_LAYOUT_DOCK: &str = "dock";
pub const ISLAND_NAV_LAYOUT_DUAL: &str = "dual";
pub const ISLAND_NAV_LAYOUT_RAIL: &str = "rail";
pub const ISLAND_NAV_LAYOUT_SEGMENT: &str = "segment";

pub fn valid_island_nav_layout(layout: &str) -> bool {
    matches!(
        layout,
        ISLAND_NAV_LAYOUT_DOCK
            | ISLAND_NAV_LAYOUT_DUAL
            | ISLAND_NAV_LAYOUT_RAIL
            | ISLAND_NAV_LAYOUT_SEGMENT
    )
}

/// 兼容旧配置或异常字段，统一回退到默认「图标坞（dock）」导航形态。
pub fn normalize_island_nav_layout(layout: &str) -> String {
    if valid_island_nav_layout(layout) {
        layout.to_string()
    } else {
        ISLAND_NAV_LAYOUT_DOCK.to_string()
    }
}

fn default_island_nav_layout() -> String {
    ISLAND_NAV_LAYOUT_DOCK.to_string()
}

/// 允许的提示音预设 ID 白名单（与前端 `src/lib/cueSounds.ts` 保持 100% 一致）。
pub const SOUND_PRESET_IDS: &[&str] = &[
    "silent",
    "crystal-done",
    "glass-droplet",
    "soft-chime",
    "bloom-chord",
    "crisp-send",
    "glass-ping",
    "bubble-pop",
    "wood-tok",
    "copy-double",
    "triumph-rise",
    "morning-bell",
    "stream-chime",
    "soft-warn",
    "deep-alert",
    "lock-switch",
    "silk-tap",
];

pub fn valid_sound_preset(id: &str) -> bool {
    SOUND_PRESET_IDS.contains(&id)
}

fn default_sound_volume() -> u32 {
    65
}
fn default_sound_orca_done() -> String {
    "triumph-rise".into()
}
fn default_sound_pack_done() -> String {
    "bloom-chord".into()
}
fn default_sound_notification() -> String {
    "glass-ping".into()
}
fn default_sound_copy() -> String {
    "copy-double".into()
}
fn default_sound_success() -> String {
    "crystal-done".into()
}
fn default_sound_error() -> String {
    "soft-warn".into()
}
fn default_sound_meeting_toggle() -> String {
    "lock-switch".into()
}

/// 跨窗口共享的声音与多事件提示音偏好。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SoundPreferences {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_sound_volume")]
    pub volume: u32,
    #[serde(default = "default_true")]
    pub ui_micro_sounds: bool,
    #[serde(default = "default_true")]
    pub mute_in_meeting_mode: bool,
    #[serde(default = "default_sound_orca_done")]
    pub orca_done: String,
    #[serde(default = "default_sound_pack_done")]
    pub pack_done: String,
    #[serde(default = "default_sound_notification")]
    pub notification: String,
    #[serde(default = "default_sound_copy")]
    pub copy: String,
    #[serde(default = "default_sound_success")]
    pub success: String,
    #[serde(default = "default_sound_error")]
    pub error: String,
    #[serde(default = "default_sound_meeting_toggle")]
    pub meeting_toggle: String,
}

impl Default for SoundPreferences {
    fn default() -> Self {
        Self {
            enabled: true,
            volume: default_sound_volume(),
            ui_micro_sounds: true,
            mute_in_meeting_mode: true,
            orca_done: default_sound_orca_done(),
            pack_done: default_sound_pack_done(),
            notification: default_sound_notification(),
            copy: default_sound_copy(),
            success: default_sound_success(),
            error: default_sound_error(),
            meeting_toggle: default_sound_meeting_toggle(),
        }
    }
}

impl SoundPreferences {
    /// 钳位音量并校验全部音色 ID；未知音色自动回退至该事件默认值。
    pub fn normalize(&mut self) {
        self.volume = self.volume.min(100);
        if !valid_sound_preset(&self.orca_done) {
            self.orca_done = default_sound_orca_done();
        }
        if !valid_sound_preset(&self.pack_done) {
            self.pack_done = default_sound_pack_done();
        }
        if !valid_sound_preset(&self.notification) {
            self.notification = default_sound_notification();
        }
        if !valid_sound_preset(&self.copy) {
            self.copy = default_sound_copy();
        }
        if !valid_sound_preset(&self.success) {
            self.success = default_sound_success();
        }
        if !valid_sound_preset(&self.error) {
            self.error = default_sound_error();
        }
        if !valid_sound_preset(&self.meeting_toggle) {
            self.meeting_toggle = default_sound_meeting_toggle();
        }
    }

    pub fn normalized(mut self) -> Self {
        self.normalize();
        self
    }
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
    #[serde(default = "default_island_nav_layout")]
    pub island_nav_layout: String,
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
    /// 是否启用 Windows 系统通知监听（默认开启）。
    #[serde(default = "default_true")]
    pub enable_system_notifications: bool,
    /// 是否启用智能体任务完成提醒（默认开启）。
    #[serde(default = "default_true")]
    pub agent_completion_notify: bool,
    /// 是否启用智能体中途提问/审批胶囊轻提示（默认开启）。
    #[serde(default = "default_true")]
    pub agent_question_notify: bool,
    /// 多选提示音与轻量交互音效偏好（跨窗共享）。
    #[serde(default)]
    pub sound_preferences: SoundPreferences,
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            island_expanded: false,
            island_anchor: "center".into(),
            island_shape: default_island_shape(),
            island_nav_layout: default_island_nav_layout(),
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
            enable_system_notifications: default_true(),
            agent_completion_notify: default_true(),
            agent_question_notify: default_true(),
            sound_preferences: SoundPreferences::default(),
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

    /// 零克隆只读读取 `UiState` 字段，避免后台轮询线程高频深拷贝整份界面状态。
    pub fn read<R, F: FnOnce(&UiState) -> R>(&self, f: F) -> R {
        match self.0.lock() {
            Ok(guard) => f(&guard),
            Err(poisoned) => f(&poisoned.into_inner()),
        }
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
    #[serde(default = "default_island_nav_layout")]
    pub island_nav_layout: String,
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
    #[serde(default = "default_true")]
    pub enable_system_notifications: bool,
    #[serde(default = "default_true")]
    pub agent_completion_notify: bool,
    #[serde(default = "default_true")]
    pub agent_question_notify: bool,
    #[serde(default)]
    pub sound_preferences: SoundPreferences,
}

impl Default for UiPreferences {
    fn default() -> Self {
        Self {
            island_anchor: default_anchor(),
            island_shape: default_island_shape(),
            island_nav_layout: default_island_nav_layout(),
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
            enable_system_notifications: default_true(),
            agent_completion_notify: default_true(),
            agent_question_notify: default_true(),
            sound_preferences: SoundPreferences::default(),
        }
    }
}

impl UiPreferences {
    pub fn from_state(state: &UiState) -> Self {
        Self {
            island_anchor: state.island_anchor.clone(),
            island_shape: normalize_island_shape(&state.island_shape),
            island_nav_layout: normalize_island_nav_layout(&state.island_nav_layout),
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
            enable_system_notifications: state.enable_system_notifications,
            agent_completion_notify: state.agent_completion_notify,
            agent_question_notify: state.agent_question_notify,
            sound_preferences: state.sound_preferences.clone().normalized(),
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
fn default_true() -> bool {
    true
}

pub fn valid_island_page(page: &str) -> bool {
    matches!(
        page,
        PANEL_APPLICATIONS
            | PANEL_NOTIFICATIONS
            | PANEL_CLIPBOARD
            | PANEL_TRANSLATION
            | PANEL_FILES
            | "audio"
            | PANEL_PACK
            | PANEL_ROUTING
            | PANEL_STICKY
            | PANEL_EXPENSES
    )
}

/// 前端按需订阅各后台采集模块的运行状态；未同步前（`synced == false`）按全量允许回退。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderDemand {
    pub seq: u64,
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
    pub want_connectivity: bool,
}

/// 仅在来包序号单调不减（或为 0 的兼容旧调用）时更新订阅状态，防止异步乱序包回滚最新状态。
pub fn apply_demand_if_newer(current: &mut ProviderDemand, incoming: ProviderDemand) -> bool {
    if incoming.seq == 0 || incoming.seq >= current.seq {
        *current = incoming;
        true
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_demand_rejects_out_of_order_seq_and_accepts_monotonic_updates() {
        let mut current = ProviderDemand::default();

        // 递增序号正常生效
        let pkg1 = ProviderDemand {
            seq: 1,
            synced: true,
            bar_visible: true,
            want_cpu: true,
            want_connectivity: true,
            ..ProviderDemand::default()
        };
        assert!(apply_demand_if_newer(&mut current, pkg1));
        assert_eq!(current.seq, 1);
        assert!(current.want_cpu);
        assert!(current.want_connectivity);

        let pkg5 = ProviderDemand {
            seq: 5,
            synced: true,
            bar_visible: false,
            want_gpu: true,
            want_connectivity: false,
            ..ProviderDemand::default()
        };
        assert!(apply_demand_if_newer(&mut current, pkg5));
        assert_eq!(current.seq, 5);
        assert!(!current.bar_visible);
        assert!(current.want_gpu);
        assert!(!current.want_connectivity);

        // 乱序旧包（seq=3 < current.seq=5）必须被丢弃
        let stale_pkg = ProviderDemand {
            seq: 3,
            synced: true,
            bar_visible: true,
            want_net: true,
            want_connectivity: true,
            ..ProviderDemand::default()
        };
        assert!(!apply_demand_if_newer(&mut current, stale_pkg));
        assert_eq!(current.seq, 5);
        assert!(!current.bar_visible);
        assert!(!current.want_net);
        assert!(!current.want_connectivity);

        // 相同序号或 seq == 0 的兼容包允许生效
        let equal_pkg = ProviderDemand {
            seq: 5,
            synced: true,
            bar_visible: true,
            ..ProviderDemand::default()
        };
        assert!(apply_demand_if_newer(&mut current, equal_pkg));
        assert!(current.bar_visible);

        let compat_zero = ProviderDemand {
            seq: 0,
            synced: true,
            tucked: true,
            ..ProviderDemand::default()
        };
        assert!(apply_demand_if_newer(&mut current, compat_zero));
        assert_eq!(current.seq, 0);
        assert!(current.tucked);
    }

    #[test]
    fn removed_themes_gracefully_fallback_to_valid_defaults() {
        for valid in [
            THEME_SYSTEM,
            THEME_LIGHT,
            THEME_DARK,
            THEME_ACRYLIC,
            THEME_LUMINA,
            THEME_CUSTOM,
            THEME_MIDNIGHT,
            THEME_MECHA,
            THEME_PIXEL,
            THEME_BLUEPRINT,
            THEME_NEON,
            THEME_CRYSTAL,
            THEME_INK,
        ] {
            assert!(valid_theme(valid), "保留主题应有效：{valid}");
            let expected = match valid {
                THEME_LUMINA => THEME_LUMINA,
                THEME_CUSTOM => THEME_CUSTOM,
                _ => THEME_DARK,
            };
            assert_eq!(normalize_theme(valid), expected);
        }
        assert_eq!(normalize_theme("acrylic"), THEME_DARK);

        // 已删除的液态玻璃与疾速赛车主题不得再属于有效主题白名单，且启动加载时须平滑回退到默认深色
        for removed in ["liquid-glass", "racing", "liquid", "unknown-theme"] {
            assert!(!valid_theme(removed), "已移除或未知主题应无效：{removed}");
            assert_eq!(normalize_theme(removed), THEME_DARK);
        }
        assert!(!valid_theme("scroll"));
        assert_eq!(normalize_theme("scroll"), THEME_DARK);
    }

    #[test]
    fn island_nav_layout_and_sticky_page_validate_and_fallback_cleanly() {
        for layout in [
            ISLAND_NAV_LAYOUT_DOCK,
            ISLAND_NAV_LAYOUT_DUAL,
            ISLAND_NAV_LAYOUT_RAIL,
            ISLAND_NAV_LAYOUT_SEGMENT,
        ] {
            assert!(valid_island_nav_layout(layout));
            assert_eq!(normalize_island_nav_layout(layout), layout);
        }
        assert!(!valid_island_nav_layout("legacy-bar"));
        assert_eq!(normalize_island_nav_layout("legacy-bar"), ISLAND_NAV_LAYOUT_DOCK);
        assert!(valid_island_page(PANEL_STICKY));
        assert!(valid_island_page(PANEL_EXPENSES));
        assert!(valid_island_page(PANEL_ROUTING));
        assert!(valid_island_page(PANEL_NOTIFICATIONS));
    }

    #[test]
    fn removed_split_shape_gracefully_falls_back_to_notch() {
        assert!(valid_island_shape(ISLAND_SHAPE_FLOATING));
        assert!(valid_island_shape(ISLAND_SHAPE_NOTCH));
        assert!(!valid_island_shape("split"));
        assert_eq!(normalize_island_shape("floating"), ISLAND_SHAPE_FLOATING);
        assert_eq!(normalize_island_shape("notch"), ISLAND_SHAPE_NOTCH);
        assert_eq!(normalize_island_shape("split"), ISLAND_SHAPE_NOTCH);
        assert_eq!(normalize_island_shape("unknown-shape"), ISLAND_SHAPE_FLOATING);
    }

    #[test]
    fn enable_system_notifications_defaults_true_and_roundtrips() {
        assert!(UiState::default().enable_system_notifications);
        assert!(UiState::default().agent_completion_notify);
        assert!(UiState::default().agent_question_notify);
        assert!(UiPreferences::default().enable_system_notifications);
        assert!(UiPreferences::default().agent_completion_notify);
        assert!(UiPreferences::default().agent_question_notify);
        // 旧偏好文件缺字段或残留已废弃 showSystemBay 字段时保持默认开启
        let prefs: UiPreferences =
            serde_json::from_str(r#"{"activeCategoryId":"all","theme":"dark"}"#).unwrap();
        assert!(prefs.enable_system_notifications);
        assert!(prefs.agent_completion_notify);
        assert!(prefs.agent_question_notify);
        let legacy: UiPreferences = serde_json::from_str(
            r#"{"activeCategoryId":"all","theme":"dark","showSystemBay":false}"#,
        )
        .unwrap();
        assert!(legacy.enable_system_notifications);
        let prefs: UiPreferences = serde_json::from_str(
            r#"{"activeCategoryId":"all","theme":"dark","enableSystemNotifications":false,"agentCompletionNotify":false,"agentQuestionNotify":false}"#,
        )
        .unwrap();
        assert!(!prefs.enable_system_notifications);
        assert!(!prefs.agent_completion_notify);
        assert!(!prefs.agent_question_notify);
        let mut state = UiState::default();
        state.enable_system_notifications = false;
        state.agent_completion_notify = false;
        state.agent_question_notify = false;
        let saved = UiPreferences::from_state(&state);
        assert!(!saved.enable_system_notifications);
        assert!(!saved.agent_completion_notify);
        assert!(!saved.agent_question_notify);
        let json = serde_json::to_string(&state).unwrap();
        assert!(json.contains(r#""enableSystemNotifications":false"#));
        assert!(json.contains(r#""agentCompletionNotify":false"#));
        assert!(json.contains(r#""agentQuestionNotify":false"#));
        assert!(!json.contains("showSystemBay"));
    }

    #[test]
    fn particle_effects_default_off_in_ui_state_and_preferences() {
        assert!(!UiState::default().island_appearance.particle_effects);
        assert!(UiState::default().island_appearance.startup_splash);
        assert!(!UiPreferences::default().island_appearance.particle_effects);
        assert!(UiPreferences::default().island_appearance.startup_splash);

        // 缺失 particleEffects 字段的旧偏好文件反序列化后保持默认关闭且开机动画开启
        let legacy: UiPreferences = serde_json::from_str(
            r#"{"activeCategoryId":"all","theme":"dark","islandAppearance":{"scale":100}}"#,
        )
        .unwrap();
        assert!(!legacy.island_appearance.particle_effects);
        assert!(legacy.island_appearance.startup_splash);

        // 显式开启 particleEffects 后可正常往返序列化
        let mut state = UiState::default();
        state.island_appearance.particle_effects = true;
        let saved = UiPreferences::from_state(&state);
        assert!(saved.island_appearance.particle_effects);
        let json = serde_json::to_string(&saved).unwrap();
        assert!(json.contains(r#""particleEffects":true"#));
        assert!(json.contains(r#""startupSplash":true"#));
    }

    #[test]
    fn sound_preferences_default_normalize_and_compat_legacy() {
        let defaults = SoundPreferences::default();
        assert!(defaults.enabled);
        assert_eq!(defaults.volume, 65);
        assert!(defaults.ui_micro_sounds);
        assert!(defaults.mute_in_meeting_mode);
        assert_eq!(defaults.orca_done, "triumph-rise");
        assert_eq!(defaults.pack_done, "bloom-chord");

        // 兼容旧偏好文件（完全无 soundPreferences 字段）
        let legacy: UiPreferences =
            serde_json::from_str(r#"{"activeCategoryId":"all","theme":"dark"}"#).unwrap();
        assert_eq!(legacy.sound_preferences, defaults);

        // 非法音色与越界音量自动归一化
        let mut bad = SoundPreferences {
            enabled: true,
            volume: 999,
            ui_micro_sounds: false,
            mute_in_meeting_mode: true,
            orca_done: "unknown-id".into(),
            pack_done: "silent".into(),
            notification: "bad".into(),
            copy: "glass-droplet".into(),
            success: "nope".into(),
            error: "deep-alert".into(),
            meeting_toggle: "invalid".into(),
        };
        bad.normalize();
        assert_eq!(bad.volume, 100);
        assert!(!bad.ui_micro_sounds);
        assert_eq!(bad.orca_done, "triumph-rise");
        assert_eq!(bad.pack_done, "silent");
        assert_eq!(bad.notification, "glass-ping");
        assert_eq!(bad.copy, "glass-droplet");
        assert_eq!(bad.success, "crystal-done");
        assert_eq!(bad.error, "deep-alert");
        assert_eq!(bad.meeting_toggle, "lock-switch");
    }
}
