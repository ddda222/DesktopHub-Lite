//! 系统接管（Takeover）配置模型与状态快照。
//!
//! 所有开关默认全部为 `false`，确保在用户主动点击开启前绝不更改任何 Windows 行为。

use serde::{Deserialize, Serialize};

/// 配置文件名（存储在既有 data_dir 下，自动尊重 `HUB_LITE_TEST_ROOT` / `DESKTOPHUB_LITE_DATA` 隔离）。
pub const TAKEOVER_CONFIG_FILE: &str = "takeover.json";
/// 持久性 OS 设置修改前的原始备份文件名。
pub const TAKEOVER_BACKUP_FILE: &str = "takeover-os-backup.json";

/// 5 项可独立勾选的系统接管开关（序列化 camelCase）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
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
}

impl TakeoverConfig {
    /// 一键全开 5 项。
    pub fn all_on() -> Self {
        Self {
            notifications_exclusive: true,
            win_v_clipboard: true,
            island_hotkeys: true,
            volume_keys: true,
            alt_tab_switcher: true,
        }
    }

    /// 一键全关 5 项。
    pub fn all_off() -> Self {
        Self::default()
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
