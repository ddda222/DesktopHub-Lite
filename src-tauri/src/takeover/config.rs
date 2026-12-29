//! 系统接管（Takeover）配置模型与状态快照。
//!
//! 全新配置与缺失字段默认全部接管并使用 3D 封面流切换器样式；
//! 老配置中显式关闭的分项开关仍完整保留，点击「一键还原 Windows」可即时全关。

use serde::{Deserialize, Serialize};

/// 配置文件名（存储在既有 data_dir 下，自动尊重 `HUB_LITE_TEST_ROOT` / `DESKTOPHUB_LITE_DATA` 隔离）。
pub const TAKEOVER_CONFIG_FILE: &str = "takeover.json";
/// 持久性 OS 设置修改前的原始备份文件名。
pub const TAKEOVER_BACKUP_FILE: &str = "takeover-os-backup.json";

/// Alt+Tab 窗口切换器样式：方案 A 无框镜面景深。
pub const ALT_TAB_STYLE_SPOTLIGHT: &str = "spotlight";
/// Alt+Tab 窗口切换器样式：方案 B 居中 3D 封面流（默认）。
pub const ALT_TAB_STYLE_COVERFLOW: &str = "coverflow";

/// 默认 Alt+Tab 切换器样式。
pub fn default_alt_tab_style() -> String {
    ALT_TAB_STYLE_COVERFLOW.to_string()
}

/// 归一化 Alt+Tab 切换器样式值，非法或空值一律安全回退 `"coverflow"`。
pub fn normalize_alt_tab_style(raw: &str) -> String {
    match raw.trim() {
        ALT_TAB_STYLE_SPOTLIGHT => ALT_TAB_STYLE_SPOTLIGHT.to_string(),
        _ => ALT_TAB_STYLE_COVERFLOW.to_string(),
    }
}

/// 5 项可独立勾选的系统接管开关及切换器样式（序列化 camelCase）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TakeoverConfig {
    /// 系统通知独占（屏蔽右下角原生 Toast 横幅，保留 WPN 入库与灵动岛接收）。
    pub notifications_exclusive: bool,
    /// 接管 `Win+V` 独立剪贴板窗口。
    pub win_v_clipboard: bool,
    /// 接管 `Win+N` 通知 / `Win+Ctrl+V` 调音台。
    pub island_hotkeys: bool,
    /// 接管键盘音量增减 / 静音键。
    pub volume_keys: bool,
    /// 接管 `Alt+Tab` 窗口切换器。
    pub alt_tab_switcher: bool,
    /// `Alt+Tab` 窗口切换器视觉样式（`"spotlight"` | `"coverflow"`）。
    #[serde(default = "default_alt_tab_style")]
    pub alt_tab_style: String,
}

impl Default for TakeoverConfig {
    fn default() -> Self {
        Self {
            notifications_exclusive: true,
            win_v_clipboard: true,
            island_hotkeys: true,
            volume_keys: true,
            alt_tab_switcher: true,
            alt_tab_style: default_alt_tab_style(),
        }
    }
}

impl TakeoverConfig {
    /// 归一化配置内的枚举字段，确保落盘与广播值合法。
    pub fn normalized(mut self) -> Self {
        self.alt_tab_style = normalize_alt_tab_style(&self.alt_tab_style);
        self
    }

    /// 一键全开 5 项（默认 `"coverflow"` 样式）。
    pub fn all_on() -> Self {
        Self::all_on_with_style(ALT_TAB_STYLE_COVERFLOW)
    }

    /// 一键全开 5 项并保留指定的 Alt+Tab 样式。
    pub fn all_on_with_style(style: &str) -> Self {
        Self {
            notifications_exclusive: true,
            win_v_clipboard: true,
            island_hotkeys: true,
            volume_keys: true,
            alt_tab_switcher: true,
            alt_tab_style: normalize_alt_tab_style(style),
        }
    }

    /// 一键全关 5 项（默认 `"coverflow"` 样式）。
    pub fn all_off() -> Self {
        Self::all_off_with_style(ALT_TAB_STYLE_COVERFLOW)
    }

    /// 一键全关 5 项并保留指定的 Alt+Tab 样式（显式置 false，禁止复用 Default）。
    pub fn all_off_with_style(style: &str) -> Self {
        Self {
            notifications_exclusive: false,
            win_v_clipboard: false,
            island_hotkeys: false,
            volume_keys: false,
            alt_tab_switcher: false,
            alt_tab_style: normalize_alt_tab_style(style),
        }
    }

    /// 是否至少开启了一项接管。
    pub fn any_enabled(&self) -> bool {
        self.notifications_exclusive
            || self.win_v_clipboard
            || self.island_hotkeys
            || self.volume_keys
            || self.alt_tab_switcher
    }

    /// 是否全部 5 项均已开启。
    pub fn all_enabled(&self) -> bool {
        self.notifications_exclusive
            && self.win_v_clipboard
            && self.island_hotkeys
            && self.volume_keys
            && self.alt_tab_switcher
    }

    /// 是否需要挂载低级键盘钩子线程（后四项任一开启即需要，全关则零钩子零线程驻留）。
    pub fn needs_keyboard_hook(&self) -> bool {
        self.win_v_clipboard || self.island_hotkeys || self.volume_keys || self.alt_tab_switcher
    }
}

/// 暴露给前端设置页与状态监测的完整运行状态快照。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeoverState {
    pub config: TakeoverConfig,
    pub any_enabled: bool,
    pub all_enabled: bool,
    pub hook_active: bool,
    pub guard_running: bool,
    pub notifications_suppressed: bool,
    pub last_error: Option<String>,
}

impl TakeoverState {
    pub fn build(
        config: TakeoverConfig,
        hook_active: bool,
        guard_running: bool,
        notifications_suppressed: bool,
        last_error: Option<String>,
    ) -> Self {
        let any_enabled = config.any_enabled();
        let all_enabled = config.all_enabled();
        Self {
            config,
            any_enabled,
            all_enabled,
            hook_active,
            guard_running,
            notifications_suppressed,
            last_error,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alt_tab_style_defaults_and_normalizes_legacy_configs() {
        let def = TakeoverConfig::default();
        assert_eq!(def.alt_tab_style, ALT_TAB_STYLE_COVERFLOW);
        assert!(def.all_enabled());

        let off = TakeoverConfig::all_off();
        assert!(!off.any_enabled());
        assert_eq!(off.alt_tab_style, ALT_TAB_STYLE_COVERFLOW);

        // 老配置缺少 altTabStyle 时自动回退 coverflow，同时保留用户显式关闭的分项开关
        let legacy: TakeoverConfig = serde_json::from_str(
            r#"{"notificationsExclusive":true,"winVClipboard":false,"islandHotkeys":false,"volumeKeys":false,"altTabSwitcher":true}"#,
        )
        .expect("旧版 takeover.json 应兼容反序列化");
        assert_eq!(legacy.alt_tab_style, ALT_TAB_STYLE_COVERFLOW);
        assert!(legacy.notifications_exclusive && legacy.alt_tab_switcher);
        assert!(!legacy.win_v_clipboard && !legacy.island_hotkeys && !legacy.volume_keys);

        // 合法 spotlight 值原样保留
        let sp: TakeoverConfig =
            serde_json::from_str(r#"{"altTabStyle":"spotlight","altTabSwitcher":true}"#)
                .expect("spotlight 配置应可反序列化");
        assert!(sp.win_v_clipboard);
        assert_eq!(sp.normalized().alt_tab_style, ALT_TAB_STYLE_SPOTLIGHT);

        // 非法或空白值统一归一化为 coverflow
        assert_eq!(normalize_alt_tab_style(""), ALT_TAB_STYLE_COVERFLOW);
        assert_eq!(normalize_alt_tab_style("unknown"), ALT_TAB_STYLE_COVERFLOW);
        assert_eq!(
            TakeoverConfig::all_on_with_style("spotlight").alt_tab_style,
            ALT_TAB_STYLE_SPOTLIGHT
        );
        assert_eq!(
            TakeoverConfig::all_off_with_style("invalid").alt_tab_style,
            ALT_TAB_STYLE_COVERFLOW
        );
    }
}
