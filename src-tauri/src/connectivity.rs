//! 无线连接（Wi-Fi / 蓝牙）控制与状态采集模块。
//!
//! - 所有 WinRT / Native Wifi / 蓝牙查询均在独立后台 MTA 线程中执行，绝不阻塞 Tauri 主线程或 STA；
//! - 遵循按需激活原则：仅在前端 `ProviderDemand.wantConnectivity` 为真（展开态调音台可见）时
//!   订阅 `Radio::StateChanged` 并每 3 秒低频刷新，其余时间完全休眠（0% 空闲占用）；
//! - 兼容 Windows 11 24H2 位置隐私限制：`WlanQueryInterface` 返回 `ERROR_ACCESS_DENIED (5)` 时
//!   自动回退 `NetworkInformation::GetInternetConnectionProfile()`，不影响 Wi-Fi 开关本身；
//! - `qa_mode` 下跳过系统线程与真实设置跳转，返回稳定可控的模拟快照。

use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

pub const CONNECTIVITY_EVENT: &str = "island-connectivity-state";
const ACTIVE_POLL_INTERVAL: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RadioAvailability {
    Unavailable,
    Disabled,
    Off,
    On,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RadioTarget {
    WiFi,
    Bluetooth,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WifiDetail {
    pub connected: bool,
    pub ssid: Option<String>,
    pub signal_quality: Option<u8>,
    pub location_restricted: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WifiState {
    pub available: bool,
    pub enabled: bool,
    pub connected: bool,
    pub ssid: Option<String>,
    pub signal_quality: Option<u8>,
    pub status_text: String,
    pub location_restricted: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothState {
    pub available: bool,
    pub enabled: bool,
    pub connected_devices: Vec<String>,
    pub status_text: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectivitySnapshot {
    pub wifi: WifiState,
    pub bluetooth: BluetoothState,
    pub access_status: String,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WifiNetworkItem {
    pub ssid: String,
    pub signal_quality: u8,
    pub connected: bool,
    pub secured: bool,
    pub known: bool,
    pub security_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_name: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothDeviceItem {
    pub id: String,
    pub name: String,
    /// "audio" | "keyboard" | "mouse" | "phone" | "other"
    pub category: String,
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery: Option<u8>,
    /// "classic" | "ble"
    pub transport: String,
}

impl Default for ConnectivitySnapshot {
    fn default() -> Self {
        Self {
            wifi: build_wifi_state(RadioAvailability::Unavailable, None),
            bluetooth: build_bluetooth_state(RadioAvailability::Unavailable, Vec::new()),
            access_status: "unspecified".into(),
            updated_at_ms: 0,
        }
    }
}

impl ConnectivitySnapshot {
    /// 忽略时间戳比较业务状态是否一致，避免重复广播相同快照。
    pub fn same_state(&self, other: &Self) -> bool {
        self.wifi == other.wifi
            && self.bluetooth == other.bluetooth
            && self.access_status == other.access_status
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// 聚合同类多张网卡/适配器的无线电状态。
pub fn aggregate_radio_states(states: &[RadioAvailability]) -> RadioAvailability {
    if states.is_empty() {
        return RadioAvailability::Unavailable;
    }
    if states.iter().any(|s| *s == RadioAvailability::On) {
        return RadioAvailability::On;
    }
    if states.iter().any(|s| *s == RadioAvailability::Off) {
        return RadioAvailability::Off;
    }
    if states.iter().all(|s| *s == RadioAvailability::Disabled) {
        return RadioAvailability::Disabled;
    }
    RadioAvailability::Unavailable
}

/// 映射 WinRT `RadioAccessStatus` 枚举值至前端稳定状态码。
pub fn map_radio_access_status(code: i32) -> &'static str {
    match code {
        0 => "unspecified",
        1 => "allowed",
        2 => "deniedByUser",
        3 => "deniedBySystem",
        _ => "unavailable",
    }
}

/// 安全解码 Native Wifi `DOT11_SSID` 原始字节（最多 32 字节，剔除尾部 NUL 与空白）。
pub fn decode_ssid_bytes(bytes: &[u8]) -> Option<String> {
    let capped = &bytes[..bytes.len().min(32)];
    let trimmed_end = capped
        .iter()
        .position(|&b| b == 0)
        .unwrap_or(capped.len());
    let text = String::from_utf8_lossy(&capped[..trimmed_end]);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// 将以 NUL 结尾的 UTF-16 定长缓冲区转换为去除首尾空白的字符串。
pub fn utf16_nul_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end]).trim().to_string()
}

/// 根据无线电状态与可选连接详情构造前端展示用的 Wi-Fi 状态。
pub fn build_wifi_state(radio: RadioAvailability, detail: Option<WifiDetail>) -> WifiState {
    match radio {
        RadioAvailability::Unavailable => WifiState {
            available: false,
            enabled: false,
            connected: false,
            ssid: None,
            signal_quality: None,
            status_text: "无硬件".into(),
            location_restricted: false,
        },
        RadioAvailability::Disabled => WifiState {
            available: false,
            enabled: false,
            connected: false,
            ssid: None,
            signal_quality: None,
            status_text: "已禁用".into(),
            location_restricted: false,
        },
        RadioAvailability::Off => WifiState {
            available: true,
            enabled: false,
            connected: false,
            ssid: None,
            signal_quality: None,
            status_text: "已关闭".into(),
            location_restricted: false,
        },
        RadioAvailability::On => {
            let info = detail.unwrap_or_default();
            let ssid = info
                .ssid
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let signal_quality = info.signal_quality.map(|q| q.min(100));
            if let Some(name) = ssid {
                WifiState {
                    available: true,
                    enabled: true,
                    connected: true,
                    ssid: Some(name.clone()),
                    signal_quality,
                    status_text: name,
                    location_restricted: info.location_restricted,
                }
            } else if info.connected {
                WifiState {
                    available: true,
                    enabled: true,
                    connected: true,
                    ssid: None,
                    signal_quality,
                    status_text: "已连接".into(),
                    location_restricted: info.location_restricted,
                }
            } else {
                WifiState {
                    available: true,
                    enabled: true,
                    connected: false,
                    ssid: None,
                    signal_quality: None,
                    status_text: "已开启".into(),
                    location_restricted: info.location_restricted,
                }
            }
        }
    }
}

/// 清洗并按小写不区分大小写去重蓝牙设备名称，保留首次出现顺序。
pub fn dedup_device_names(names: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in names {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }
    out
}

/// 根据无线电状态与已连接设备列表构造前端展示用的蓝牙状态。
pub fn build_bluetooth_state(radio: RadioAvailability, raw_devices: Vec<String>) -> BluetoothState {
    match radio {
        RadioAvailability::Unavailable => BluetoothState {
            available: false,
            enabled: false,
            connected_devices: Vec::new(),
            status_text: "无硬件".into(),
        },
        RadioAvailability::Disabled => BluetoothState {
            available: false,
            enabled: false,
            connected_devices: Vec::new(),
            status_text: "已禁用".into(),
        },
        RadioAvailability::Off => BluetoothState {
            available: true,
            enabled: false,
            connected_devices: Vec::new(),
            status_text: "已关闭".into(),
        },
        RadioAvailability::On => {
            let devices = dedup_device_names(raw_devices);
            let status_text = match devices.len() {
                0 => "已开启".into(),
                1 => devices[0].clone(),
                count => format!("{} 等 {} 台", devices[0], count),
            };
            BluetoothState {
                available: true,
                enabled: true,
                connected_devices: devices,
                status_text,
            }
        }
    }
}

/// 校验并返回无线连接相关的 Windows 系统设置 URI。
pub fn settings_uri_for_kind(kind: &str) -> Result<&'static str, String> {
    match kind {
        "wifi" => Ok("ms-settings:network-wifi"),
        "bluetooth" => Ok("ms-settings:bluetooth"),
        "radios" => Ok("ms-settings:privacy-radios"),
        _ => Err("未知无线连接设置类型".into()),
    }
}

/// 对 XML 文本节点进行严格转义，防止 SSID 或密码中的特殊字符破坏 WLAN Profile 或引发注入。
pub fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// 将 UTF-8 SSID 编码为大写十六进制字节串（兼容中文与特殊符号 SSID）。
pub fn encode_ssid_hex(ssid: &str) -> String {
    let mut out = String::with_capacity(ssid.len() * 2);
    for byte in ssid.as_bytes() {
        use core::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02X}");
    }
    out
}

/// 校验 Wi-Fi SSID 合法性（非空、<= 32 UTF-8 字节、无控制字符）。
pub fn validate_wifi_ssid(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("网络名称不能为空".into());
    }
    if trimmed.len() > 32 {
        return Err("网络名称长度超出上限".into());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("网络名称包含非法字符".into());
    }
    Ok(trimmed.to_string())
}

/// 校验 Wi-Fi 预共享密钥合法性（8..=63 字节，无换行/NUL 控制字符；错误消息绝不包含密码正文）。
pub fn validate_wifi_password(raw: &str) -> Result<&str, String> {
    if raw.len() < 8 {
        return Err("Wi-Fi 密码至少需要 8 位".into());
    }
    if raw.len() > 63 {
        return Err("Wi-Fi 密码不能超过 63 位".into());
    }
    if raw.chars().any(|c| c.is_control()) {
        return Err("Wi-Fi 密码包含不支持的控制字符".into());
    }
    Ok(raw)
}

/// 按安全类型构造标准 Windows WLAN Profile XML（对名称、SSID、密码全部执行严格转义）。
pub fn build_wlan_profile_xml(
    ssid: &str,
    security_type: &str,
    password: Option<&str>,
) -> Result<String, String> {
    let clean_ssid = validate_wifi_ssid(ssid)?;
    let escaped_name = xml_escape(clean_ssid.as_str());
    let hex_ssid = encode_ssid_hex(clean_ssid.as_str());
    let sec = security_type.trim().to_ascii_lowercase();

    let (auth_xml, encryption_xml, shared_key_xml) = match sec.as_str() {
        "open" | "none" | "" if password.is_none_or(|p| p.is_empty()) => ("open", "none", String::new()),
        "enterprise" | "wpa2-enterprise" | "wpa3-enterprise" | "802.1x" => {
            return Err("企业认证网络暂不支持在岛内直接输入密码连接".into());
        }
        "wpa3" | "wpa3sae" | "sae" => {
            let pwd = password.ok_or_else(|| "请输入 Wi-Fi 密码".to_string())?;
            let valid = validate_wifi_password(pwd)?;
            (
                "WPA3SAE",
                "AES",
                format!(
                    "<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey>",
                    xml_escape(valid)
                ),
            )
        }
        "wpa" | "wpapsk" | "wpa-psk" => {
            let pwd = password.ok_or_else(|| "请输入 Wi-Fi 密码".to_string())?;
            let valid = validate_wifi_password(pwd)?;
            (
                "WPAPSK",
                "TKIP",
                format!(
                    "<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey>",
                    xml_escape(valid)
                ),
            )
        }
        _ => {
            let pwd = password.ok_or_else(|| "请输入 Wi-Fi 密码".to_string())?;
            let valid = validate_wifi_password(pwd)?;
            (
                "WPA2PSK",
                "AES",
                format!(
                    "<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey>",
                    xml_escape(valid)
                ),
            )
        }
    };

    Ok(format!(
        r#"<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>{escaped_name}</name><SSIDConfig><SSID><hex>{hex_ssid}</hex><name>{escaped_name}</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>auto</connectionMode><MSM><security><authEncryption><authentication>{auth_xml}</authentication><encryption>{encryption_xml}</encryption><useOneX>false</useOneX></authEncryption>{shared_key_xml}</security></MSM></WLANProfile>"#
    ))
}

/// 按 SSID 去重合并 Wi-Fi 列表，并按「已连接置顶 → 已保存且信号强 → 其余信号降序」排序。
pub fn sort_and_dedup_wifi_networks(items: Vec<WifiNetworkItem>) -> Vec<WifiNetworkItem> {
    let mut merged: Vec<WifiNetworkItem> = Vec::new();
    for mut item in items {
        let trimmed = item.ssid.trim();
        if trimmed.is_empty() {
            continue;
        }
        item.ssid = trimmed.to_string();
        item.signal_quality = item.signal_quality.min(100);
        if let Some(existing) = merged.iter_mut().find(|x| x.ssid == item.ssid) {
            existing.connected |= item.connected;
            existing.known |= item.known;
            existing.secured |= item.secured;
            if item.signal_quality > existing.signal_quality {
                existing.signal_quality = item.signal_quality;
            }
            if existing.profile_name.is_none() && item.profile_name.is_some() {
                existing.profile_name = item.profile_name;
            }
            if existing.security_type == "open" && item.security_type != "open" {
                existing.security_type = item.security_type;
            }
        } else {
            merged.push(item);
        }
    }

    merged.sort_by(|a, b| {
        b.connected
            .cmp(&a.connected)
            .then_with(|| b.known.cmp(&a.known))
            .then_with(|| b.signal_quality.cmp(&a.signal_quality))
            .then_with(|| a.ssid.to_lowercase().cmp(&b.ssid.to_lowercase()))
    });
    merged
}

/// 将 48 位蓝牙地址格式化为标准 `AA:BB:CC:DD:EE:FF`。
pub fn format_bt_mac(addr: u64) -> String {
    let bytes = addr.to_le_bytes();
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        bytes[5], bytes[4], bytes[3], bytes[2], bytes[1], bytes[0]
    )
}

/// 解析 `bt:AA:BB:CC:DD:EE:FF` 或 `AA:BB:CC:DD:EE:FF` / `AABBCCDDEEFF` 为 48 位蓝牙地址。
pub fn parse_bt_mac(raw: &str) -> Option<u64> {
    let stripped = raw
        .trim()
        .strip_prefix("bt:")
        .or_else(|| raw.trim().strip_prefix("ble:"))
        .unwrap_or(raw.trim());
    let hex: String = stripped
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect();
    if hex.len() < 12 {
        return None;
    }
    let tail = &hex[hex.len() - 12..];
    u64::from_str_radix(tail, 16).ok()
}

/// 根据经典蓝牙 Class of Device（CoD）与设备名称推断设备类别图标标签。
pub fn classify_bluetooth_cod_and_name(cod: u32, name: &str) -> &'static str {
    let major = (cod >> 8) & 0x1F;
    let minor = (cod >> 2) & 0x3F;
    if major == 4 {
        return "audio";
    }
    if major == 5 {
        if minor & 0x10 != 0 {
            return "keyboard";
        }
        if minor & 0x20 != 0 {
            return "mouse";
        }
    }
    if major == 2 {
        return "phone";
    }
    let lower = name.to_ascii_lowercase();
    if [
        "airpods", "freeclip", "buds", "headset", "headphone", "earbud", "wh-", "wf-", "speaker",
        "audio", "bose", "beats", "耳机", "音箱", "麦克风",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
    {
        return "audio";
    }
    if ["keyboard", "kbd", "mx keys", "keychron", "键盘"]
        .iter()
        .any(|kw| lower.contains(kw))
    {
        return "keyboard";
    }
    if ["mouse", "mx master", "anywhere", "trackpad", "鼠标", "触控板"]
        .iter()
        .any(|kw| lower.contains(kw))
    {
        return "mouse";
    }
    if ["iphone", "ipad", "phone", "pixel", "galaxy", "手机"]
        .iter()
        .any(|kw| lower.contains(kw))
    {
        return "phone";
    }
    "other"
}

/// 去重合并并排序蓝牙设备列表（已连接置顶 → 同类优先音频/键鼠 → 名称升序）。
pub fn sort_and_dedup_bluetooth_devices(items: Vec<BluetoothDeviceItem>) -> Vec<BluetoothDeviceItem> {
    let mut merged: Vec<BluetoothDeviceItem> = Vec::new();
    for mut item in items {
        let trimmed = item.name.trim();
        if trimmed.is_empty() {
            continue;
        }
        item.name = trimmed.to_string();
        let item_mac = parse_bt_mac(&item.id);
        let match_idx = merged.iter().position(|existing| {
            if let (Some(a), Some(b)) = (item_mac, parse_bt_mac(&existing.id)) {
                return a == b;
            }
            existing.id == item.id || existing.name.eq_ignore_ascii_case(&item.name)
        });
        if let Some(idx) = match_idx {
            let existing = &mut merged[idx];
            existing.connected |= item.connected;
            if existing.battery.is_none() && item.battery.is_some() {
                existing.battery = item.battery;
            }
            if existing.category == "other" && item.category != "other" {
                existing.category = item.category;
            }
            if existing.transport == "ble" && item.transport == "classic" {
                existing.transport = "classic".into();
                existing.id = item.id;
            }
        } else {
            merged.push(item);
        }
    }

    let category_rank = |cat: &str| -> u8 {
        match cat {
            "audio" => 0,
            "keyboard" => 1,
            "mouse" => 2,
            "phone" => 3,
            _ => 4,
        }
    };
    merged.sort_by(|a, b| {
        b.connected
            .cmp(&a.connected)
            .then_with(|| category_rank(&a.category).cmp(&category_rank(&b.category)))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    merged
}

/// 构造 `qa_mode` 下稳定可控的无线连接模拟快照。
pub fn qa_snapshot() -> ConnectivitySnapshot {
    ConnectivitySnapshot {
        wifi: WifiState {
            available: true,
            enabled: true,
            connected: true,
            ssid: Some("Studio-5G".into()),
            signal_quality: Some(88),
            status_text: "Studio-5G".into(),
            location_restricted: false,
        },
        bluetooth: BluetoothState {
            available: true,
            enabled: true,
            connected_devices: vec!["AirPods Pro".into()],
            status_text: "AirPods Pro".into(),
        },
        access_status: "allowed".into(),
        updated_at_ms: now_epoch_ms(),
    }
}

fn apply_qa_toggle(
    snapshot: &mut ConnectivitySnapshot,
    target: RadioTarget,
    enabled: bool,
) -> ConnectivitySnapshot {
    match target {
        RadioTarget::WiFi => {
            snapshot.wifi = if enabled {
                WifiState {
                    available: true,
                    enabled: true,
                    connected: true,
                    ssid: Some("Studio-5G".into()),
                    signal_quality: Some(88),
                    status_text: "Studio-5G".into(),
                    location_restricted: false,
                }
            } else {
                build_wifi_state(RadioAvailability::Off, None)
            };
        }
        RadioTarget::Bluetooth => {
            snapshot.bluetooth = if enabled {
                build_bluetooth_state(RadioAvailability::On, vec!["AirPods Pro".into()])
            } else {
                build_bluetooth_state(RadioAvailability::Off, Vec::new())
            };
        }
    }
    snapshot.updated_at_ms = now_epoch_ms();
    snapshot.clone()
}

enum WorkerCommand {
    Refresh(oneshot::Sender<Result<ConnectivitySnapshot, String>>),
    SetRadio {
        target: RadioTarget,
        enabled: bool,
        reply: oneshot::Sender<Result<ConnectivitySnapshot, String>>,
    },
}

#[derive(Default)]
struct WorkerInbox {
    commands: VecDeque<WorkerCommand>,
    radio_dirty: bool,
    demand_changed: bool,
    shutdown: bool,
}

fn qa_default_wifi_networks() -> Vec<WifiNetworkItem> {
    vec![
        WifiNetworkItem {
            ssid: "Studio-5G".into(),
            signal_quality: 88,
            connected: true,
            secured: true,
            known: true,
            security_type: "wpa2".into(),
            profile_name: Some("Studio-5G".into()),
        },
        WifiNetworkItem {
            ssid: "Office-Guest".into(),
            signal_quality: 74,
            connected: false,
            secured: false,
            known: false,
            security_type: "open".into(),
            profile_name: None,
        },
        WifiNetworkItem {
            ssid: "Lab-WPA3".into(),
            signal_quality: 66,
            connected: false,
            secured: true,
            known: false,
            security_type: "wpa3".into(),
            profile_name: None,
        },
    ]
}

fn qa_default_bt_devices() -> Vec<BluetoothDeviceItem> {
    vec![
        BluetoothDeviceItem {
            id: "bt:AA:BB:CC:11:22:33".into(),
            name: "AirPods Pro".into(),
            category: "audio".into(),
            connected: true,
            battery: Some(85),
            transport: "classic".into(),
        },
        BluetoothDeviceItem {
            id: "bt:AA:BB:CC:44:55:66".into(),
            name: "MX Master 3S".into(),
            category: "mouse".into(),
            connected: false,
            battery: Some(64),
            transport: "classic".into(),
        },
    ]
}

pub struct ConnectivityState {
    qa_mode: bool,
    snapshot: Mutex<ConnectivitySnapshot>,
    qa_wifi_networks: Mutex<Vec<WifiNetworkItem>>,
    qa_bt_devices: Mutex<Vec<BluetoothDeviceItem>>,
    inbox: Arc<(Mutex<WorkerInbox>, Condvar)>,
}

impl ConnectivityState {
    pub fn new(qa_mode: bool) -> Self {
        let initial = if qa_mode {
            qa_snapshot()
        } else {
            ConnectivitySnapshot::default()
        };
        Self {
            qa_mode,
            snapshot: Mutex::new(initial),
            qa_wifi_networks: Mutex::new(if qa_mode {
                qa_default_wifi_networks()
            } else {
                Vec::new()
            }),
            qa_bt_devices: Mutex::new(if qa_mode {
                qa_default_bt_devices()
            } else {
                Vec::new()
            }),
            inbox: Arc::new((Mutex::new(WorkerInbox::default()), Condvar::new())),
        }
    }

    fn store_if_changed(&self, next: ConnectivitySnapshot) -> bool {
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        if guard.same_state(&next) {
            return false;
        }
        *guard = next;
        true
    }

    fn wake_demand(&self) {
        let (lock, cv) = &*self.inbox;
        if let Ok(mut inbox) = lock.lock() {
            inbox.demand_changed = true;
            cv.notify_one();
        }
    }

    fn request_shutdown(&self) {
        let (lock, cv) = &*self.inbox;
        if let Ok(mut inbox) = lock.lock() {
            inbox.shutdown = true;
            cv.notify_all();
        }
    }

    fn enqueue(&self, command: WorkerCommand) {
        let (lock, cv) = &*self.inbox;
        if let Ok(mut inbox) = lock.lock() {
            inbox.commands.push_back(command);
            cv.notify_one();
        }
    }

    fn toggle_qa(&self, target: RadioTarget, enabled: bool) -> ConnectivitySnapshot {
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        apply_qa_toggle(&mut guard, target, enabled)
    }

    fn current_snapshot(&self) -> ConnectivitySnapshot {
        self.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// 前端订阅需求变更时唤醒后台 MTA 线程（立即激活或注销事件并休眠）。
pub fn notify_demand_changed(app: &AppHandle) {
    if let Some(state) = app.try_state::<ConnectivityState>() {
        if !state.qa_mode {
            state.wake_demand();
        }
    }
}

/// 应用退出时优雅唤醒并结束无线连接后台 MTA 线程。
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<ConnectivityState>() {
        state.request_shutdown();
    }
}

fn is_demand_active(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<crate::AppState>() else {
        return false;
    };
    if !state.running.load(std::sync::atomic::Ordering::Relaxed) {
        return false;
    }
    let demand = state
        .provider_demand
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    demand.synced && demand.want_connectivity && demand.bar_visible && !demand.tucked
}

/// 启动后台独立 MTA 线程监听无线连接；`qa_mode` 下不启动任何系统线程。
pub fn start(app: AppHandle) {
    let Some(conn_state) = app.try_state::<ConnectivityState>() else {
        return;
    };
    if conn_state.qa_mode {
        return;
    }
    let inbox = conn_state.inbox.clone();
    let _ = std::thread::Builder::new()
        .name("island-connectivity-mta".into())
        .spawn(move || {
            platform::run_worker(app, inbox);
        });
}

#[tauri::command]
pub async fn get_connectivity_state(
    state: State<'_, ConnectivityState>,
) -> Result<ConnectivitySnapshot, String> {
    if state.qa_mode {
        return Ok(state.current_snapshot());
    }
    let (reply, rx) = oneshot::channel();
    state.enqueue(WorkerCommand::Refresh(reply));
    rx.await
        .map_err(|_| "无线连接状态读取已中断，请重试".to_string())?
}

#[tauri::command]
pub async fn set_wifi_enabled(
    app: AppHandle,
    state: State<'_, ConnectivityState>,
    enabled: bool,
) -> Result<ConnectivitySnapshot, String> {
    if state.qa_mode {
        let next = state.toggle_qa(RadioTarget::WiFi, enabled);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &next);
        return Ok(next);
    }
    let (reply, rx) = oneshot::channel();
    state.enqueue(WorkerCommand::SetRadio {
        target: RadioTarget::WiFi,
        enabled,
        reply,
    });
    rx.await
        .map_err(|_| "Wi-Fi 开关操作已中断，请重试".to_string())?
}

#[tauri::command]
pub async fn set_bluetooth_enabled(
    app: AppHandle,
    state: State<'_, ConnectivityState>,
    enabled: bool,
) -> Result<ConnectivitySnapshot, String> {
    if state.qa_mode {
        let next = state.toggle_qa(RadioTarget::Bluetooth, enabled);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &next);
        return Ok(next);
    }
    let (reply, rx) = oneshot::channel();
    state.enqueue(WorkerCommand::SetRadio {
        target: RadioTarget::Bluetooth,
        enabled,
        reply,
    });
    rx.await
        .map_err(|_| "蓝牙开关操作已中断，请重试".to_string())?
}

#[tauri::command]
pub fn open_connectivity_settings(
    state: State<'_, ConnectivityState>,
    kind: String,
) -> Result<(), String> {
    let uri = settings_uri_for_kind(&kind)?;
    if state.qa_mode {
        return Ok(());
    }
    platform::open_settings_uri(uri)
}

#[tauri::command]
pub async fn list_wifi_networks(
    state: State<'_, ConnectivityState>,
    rescan: Option<bool>,
) -> Result<Vec<WifiNetworkItem>, String> {
    if state.qa_mode {
        let list = state
            .qa_wifi_networks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        return Ok(sort_and_dedup_wifi_networks(list));
    }
    let trigger_scan = rescan.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || platform::scan_wifi_networks(trigger_scan))
        .await
        .map_err(|_| "扫描 Wi-Fi 网络已中断，请重试".to_string())?
}

#[tauri::command]
pub async fn connect_wifi_network(
    app: AppHandle,
    state: State<'_, ConnectivityState>,
    ssid: String,
    password: Option<String>,
    security_type: Option<String>,
) -> Result<ConnectivitySnapshot, String> {
    let clean_ssid = validate_wifi_ssid(&ssid)?;
    if state.qa_mode {
        let mut list = state
            .qa_wifi_networks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut matched_signal = 82u8;
        let mut found = false;
        for net in list.iter_mut() {
            if net.ssid == clean_ssid {
                if net.secured && !net.known {
                    let pwd = password.as_deref().unwrap_or("");
                    validate_wifi_password(pwd)?;
                }
                net.connected = true;
                net.known = true;
                net.profile_name = Some(clean_ssid.clone());
                matched_signal = net.signal_quality;
                found = true;
            } else {
                net.connected = false;
            }
        }
        if !found {
            return Err("未找到指定的 Wi-Fi 网络".into());
        }
        drop(list);
        let mut snap = state.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        snap.wifi = build_wifi_state(
            RadioAvailability::On,
            Some(WifiDetail {
                connected: true,
                ssid: Some(clean_ssid),
                signal_quality: Some(matched_signal),
                location_restricted: false,
            }),
        );
        snap.updated_at_ms = now_epoch_ms();
        let out = snap.clone();
        drop(snap);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &out);
        return Ok(out);
    }

    let sec = security_type.unwrap_or_else(|| "wpa2".into());
    let snap = tauri::async_runtime::spawn_blocking(move || {
        platform::connect_wifi_network(&clean_ssid, password.as_deref(), &sec)
    })
    .await
    .map_err(|_| "连接 Wi-Fi 操作已中断，请重试".to_string())??;
    state.store_if_changed(snap.clone());
    crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn disconnect_wifi_network(
    app: AppHandle,
    state: State<'_, ConnectivityState>,
) -> Result<ConnectivitySnapshot, String> {
    if state.qa_mode {
        let mut list = state
            .qa_wifi_networks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for net in list.iter_mut() {
            net.connected = false;
        }
        drop(list);
        let mut snap = state.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        snap.wifi = build_wifi_state(RadioAvailability::On, Some(WifiDetail::default()));
        snap.updated_at_ms = now_epoch_ms();
        let out = snap.clone();
        drop(snap);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &out);
        return Ok(out);
    }
    let snap = tauri::async_runtime::spawn_blocking(platform::disconnect_wifi_network)
        .await
        .map_err(|_| "断开 Wi-Fi 操作已中断，请重试".to_string())??;
    state.store_if_changed(snap.clone());
    crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn list_bluetooth_devices(
    state: State<'_, ConnectivityState>,
) -> Result<Vec<BluetoothDeviceItem>, String> {
    if state.qa_mode {
        let list = state
            .qa_bt_devices
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        return Ok(sort_and_dedup_bluetooth_devices(list));
    }
    tauri::async_runtime::spawn_blocking(platform::list_bluetooth_devices)
        .await
        .map_err(|_| "读取蓝牙设备列表已中断，请重试".to_string())?
}

#[tauri::command]
pub async fn connect_bluetooth_device(
    app: AppHandle,
    state: State<'_, ConnectivityState>,
    id: String,
) -> Result<ConnectivitySnapshot, String> {
    let trimmed = id.trim().to_string();
    if trimmed.is_empty() {
        return Err("未指定蓝牙设备".into());
    }
    if state.qa_mode {
        let mut list = state
            .qa_bt_devices
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut found = false;
        for dev in list.iter_mut() {
            if dev.id == trimmed {
                dev.connected = true;
                found = true;
            }
        }
        if !found {
            return Err("未找到指定蓝牙设备".into());
        }
        let connected_names: Vec<String> = list
            .iter()
            .filter(|d| d.connected)
            .map(|d| d.name.clone())
            .collect();
        drop(list);
        let mut snap = state.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        snap.bluetooth = build_bluetooth_state(RadioAvailability::On, connected_names);
        snap.updated_at_ms = now_epoch_ms();
        let out = snap.clone();
        drop(snap);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &out);
        return Ok(out);
    }
    let snap = tauri::async_runtime::spawn_blocking(move || platform::connect_bluetooth_device(&trimmed))
        .await
        .map_err(|_| "连接蓝牙设备已中断，请重试".to_string())??;
    state.store_if_changed(snap.clone());
    crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn disconnect_bluetooth_device(
    app: AppHandle,
    state: State<'_, ConnectivityState>,
    id: String,
) -> Result<ConnectivitySnapshot, String> {
    let trimmed = id.trim().to_string();
    if trimmed.is_empty() {
        return Err("未指定蓝牙设备".into());
    }
    if state.qa_mode {
        let mut list = state
            .qa_bt_devices
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut found = false;
        for dev in list.iter_mut() {
            if dev.id == trimmed {
                dev.connected = false;
                found = true;
            }
        }
        if !found {
            return Err("未找到指定蓝牙设备".into());
        }
        let connected_names: Vec<String> = list
            .iter()
            .filter(|d| d.connected)
            .map(|d| d.name.clone())
            .collect();
        drop(list);
        let mut snap = state.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        snap.bluetooth = build_bluetooth_state(RadioAvailability::On, connected_names);
        snap.updated_at_ms = now_epoch_ms();
        let out = snap.clone();
        drop(snap);
        crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &out);
        return Ok(out);
    }
    let snap =
        tauri::async_runtime::spawn_blocking(move || platform::disconnect_bluetooth_device(&trimmed))
            .await
            .map_err(|_| "断开蓝牙设备已中断，请重试".to_string())??;
    state.store_if_changed(snap.clone());
    crate::windows::emit_to_existing(&app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &snap);
    Ok(snap)
}

#[cfg(windows)]
mod platform {
    use super::*;
    use core::ffi::c_void;
    use core::mem::size_of;
    use windows::{
        core::{BOOL, GUID, HSTRING, IInspectable, Interface, PCWSTR},
        Devices::{
            Enumeration::DeviceInformation,
            Radios::{Radio, RadioAccessStatus, RadioKind, RadioState},
        },
        Foundation::TypedEventHandler,
        Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation},
        Win32::{
            Devices::Bluetooth::{
                BluetoothEnumerateInstalledServices, BluetoothFindDeviceClose,
                BluetoothFindFirstDevice, BluetoothFindFirstRadio, BluetoothFindNextDevice,
                BluetoothFindNextRadio, BluetoothFindRadioClose, BluetoothSetServiceState,
                BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS, BLUETOOTH_FIND_RADIO_PARAMS,
                BLUETOOTH_SERVICE_ENABLE, HBLUETOOTH_DEVICE_FIND, HBLUETOOTH_RADIO_FIND,
            },
            Foundation::{CloseHandle, ERROR_ACCESS_DENIED, ERROR_SUCCESS, HANDLE},
            Media::Audio::{
                eAll, IDeviceTopology, IMMDeviceEnumerator, MMDeviceEnumerator,
                DEVICE_STATE, DEVICE_STATE_ACTIVE, DEVICE_STATE_UNPLUGGED,
            },
            NetworkManagement::WiFi::{
                dot11_BSS_type_infrastructure, wlan_connection_mode_profile,
                wlan_interface_state_connected, wlan_intf_opcode_current_connection,
                WlanCloseHandle, WlanDeleteProfile, WlanDisconnect, WlanEnumInterfaces,
                WlanFreeMemory, WlanGetAvailableNetworkList, WlanGetProfileList, WlanOpenHandle,
                WlanQueryInterface, WlanScan, WlanSetProfile, DOT11_AUTH_ALGO_80211_OPEN,
                DOT11_AUTH_ALGO_RSNA, DOT11_AUTH_ALGO_RSNA_PSK, DOT11_AUTH_ALGO_WPA,
                DOT11_AUTH_ALGO_WPA3, DOT11_AUTH_ALGO_WPA3_ENT_192, DOT11_AUTH_ALGO_WPA3_SAE,
                DOT11_AUTH_ALGO_WPA_PSK, DOT11_BSS_TYPE, DOT11_SSID, WLAN_AVAILABLE_NETWORK,
                WLAN_AVAILABLE_NETWORK_CONNECTED, WLAN_AVAILABLE_NETWORK_HAS_PROFILE,
                WLAN_AVAILABLE_NETWORK_LIST, WLAN_CONNECTION_ATTRIBUTES, WLAN_CONNECTION_MODE,
                WLAN_INTERFACE_INFO_LIST, WLAN_PROFILE_INFO, WLAN_PROFILE_INFO_LIST,
                WLAN_PROFILE_USER,
            },
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
                COINIT_MULTITHREADED,
            },
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
    };

    const BLE_CONNECTED_AQS: &str = r#"System.Devices.Aep.ProtocolId:="{bb7bb05e-5972-42b5-94fc-76eaa7084d49}" AND System.Devices.Aep.IsConnected:=System.StructuredQueryType.Boolean#True"#;
    const BLE_PAIRED_AQS: &str = r#"System.Devices.Aep.ProtocolId:="{bb7bb05e-5972-42b5-94fc-76eaa7084d49}" AND System.Devices.Aep.IsPaired:=System.StructuredQueryType.Boolean#True"#;
    const IOCTL_BTH_DISCONNECT_DEVICE: u32 = 0x0041_000C;

    /// 与 Windows SDK `WLAN_CONNECTION_PARAMETERS` 逐字段对齐（规避未启用的 Ndis feature）。
    #[repr(C)]
    struct RawWlanConnectionParameters {
        wlan_connection_mode: WLAN_CONNECTION_MODE,
        str_profile: PCWSTR,
        p_dot11_ssid: *mut DOT11_SSID,
        p_desired_bssid_list: *mut c_void,
        dot11_bss_type: DOT11_BSS_TYPE,
        dw_flags: u32,
    }

    #[repr(C)]
    struct RawKsProperty {
        set: GUID,
        id: u32,
        flags: u32,
    }

    const KS_CONTROL_IID: GUID = GUID::from_u128(0x28f5_4685_06fd_11d2_b27a_00a0_c922_3196);
    const KSPROPSETID_BT_AUDIO: GUID = GUID::from_u128(0x7fa0_6c40_b8f6_4c7e_8556_e8c3_3a12_e54d);
    const KSPROPERTY_ONESHOT_RECONNECT: u32 = 0;
    const KSPROPERTY_ONESHOT_DISCONNECT: u32 = 1;
    const KSPROPERTY_TYPE_GET: u32 = 0x0000_0001;

    #[repr(C)]
    struct RawDevPropKey {
        fmtid: GUID,
        pid: u32,
    }

    const DEVPKEY_DEVICE_BATTERY: RawDevPropKey = RawDevPropKey {
        fmtid: GUID::from_u128(0x104e_a319_6ee2_4701_bd47_8ddb_f425_bbe5),
        pid: 2,
    };
    const CR_SUCCESS: u32 = 0;
    const CM_GETIDLIST_FILTER_PRESENT: u32 = 0x0000_0100;
    const CM_LOCATE_DEVNODE_NORMAL: u32 = 0x0000_0000;

    #[link(name = "wlanapi")]
    extern "system" {
        fn WlanConnect(
            h_client_handle: HANDLE,
            p_interface_guid: *const GUID,
            p_connection_parameters: *const RawWlanConnectionParameters,
            p_reserved: *const c_void,
        ) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn DeviceIoControl(
            h_device: HANDLE,
            dw_io_control_code: u32,
            lp_in_buffer: *const c_void,
            n_in_buffer_size: u32,
            lp_out_buffer: *mut c_void,
            n_out_buffer_size: u32,
            lp_bytes_returned: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
    }

    #[link(name = "cfgmgr32")]
    extern "system" {
        fn CM_Get_Device_ID_List_SizeW(pul_len: *mut u32, psz_filter: *const u16, ul_flags: u32) -> u32;
        fn CM_Get_Device_ID_ListW(
            psz_filter: *const u16,
            buffer: *mut u16,
            buffer_len: u32,
            ul_flags: u32,
        ) -> u32;
        fn CM_Locate_DevNodeW(pdn_dev_inst: *mut u32, p_device_id: *const u16, ul_flags: u32) -> u32;
        fn CM_Get_DevNode_PropertyW(
            dn_dev_inst: u32,
            property_key: *const RawDevPropKey,
            property_type: *mut u32,
            property_buffer: *mut u8,
            property_buffer_size: *mut u32,
            ul_flags: u32,
        ) -> u32;
    }

    struct BtRadioFindGuard(HBLUETOOTH_RADIO_FIND);
    impl Drop for BtRadioFindGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = BluetoothFindRadioClose(self.0);
            }
        }
    }

    struct RawHandleGuard(HANDLE);
    impl Drop for RawHandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    struct RawComGuard(*mut c_void);
    impl Drop for RawComGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let vtbl = *(self.0 as *const *const usize);
                    let release: unsafe extern "system" fn(*mut c_void) -> u32 =
                        core::mem::transmute(*vtbl.add(2));
                    let _ = release(self.0);
                }
            }
        }
    }

    struct MtaGuard {
        owned: bool,
    }

    impl MtaGuard {
        fn new() -> Self {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                Self { owned: hr.is_ok() }
            }
        }
    }

    impl Drop for MtaGuard {
        fn drop(&mut self) {
            if self.owned {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct WlanHandleGuard(HANDLE);
    impl Drop for WlanHandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = WlanCloseHandle(self.0, None);
            }
        }
    }

    struct WlanMemGuard(*const c_void);
    impl Drop for WlanMemGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { WlanFreeMemory(self.0) };
            }
        }
    }

    struct BtFindGuard(HBLUETOOTH_DEVICE_FIND);
    impl Drop for BtFindGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = BluetoothFindDeviceClose(self.0);
            }
        }
    }

    fn to_availability(state: RadioState) -> RadioAvailability {
        match state {
            RadioState::On => RadioAvailability::On,
            RadioState::Off => RadioAvailability::Off,
            RadioState::Disabled => RadioAvailability::Disabled,
            _ => RadioAvailability::Unavailable,
        }
    }

    fn list_radios() -> Result<Vec<Radio>, String> {
        let op = Radio::GetRadiosAsync().map_err(|e| format!("无法访问无线电服务：{e}"))?;
        let view = op.join().map_err(|e| format!("读取无线电列表失败：{e}"))?;
        let count = view.Size().unwrap_or(0);
        let mut out = Vec::with_capacity(count as usize);
        for i in 0..count {
            if let Ok(radio) = view.GetAt(i) {
                out.push(radio);
            }
        }
        Ok(out)
    }

    fn query_wifi_via_wlanapi() -> WifiDetail {
        let mut detail = WifiDetail::default();
        let mut negotiated_version = 0u32;
        let mut client_handle = HANDLE::default();
        let open_code =
            unsafe { WlanOpenHandle(2, None, &mut negotiated_version, &mut client_handle) };
        if open_code != ERROR_SUCCESS.0 {
            if open_code == ERROR_ACCESS_DENIED.0 {
                detail.location_restricted = true;
            }
            return detail;
        }
        let _handle_guard = WlanHandleGuard(client_handle);

        let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = core::ptr::null_mut();
        let enum_code = unsafe { WlanEnumInterfaces(client_handle, None, &mut list_ptr) };
        if enum_code != ERROR_SUCCESS.0 || list_ptr.is_null() {
            if enum_code == ERROR_ACCESS_DENIED.0 {
                detail.location_restricted = true;
            }
            return detail;
        }
        let _list_guard = WlanMemGuard(list_ptr.cast());

        let interfaces = unsafe {
            let count = (*list_ptr).dwNumberOfItems as usize;
            core::slice::from_raw_parts((*list_ptr).InterfaceInfo.as_ptr(), count)
        };

        for iface in interfaces {
            if iface.isState == wlan_interface_state_connected {
                detail.connected = true;
            }
            let mut data_size = 0u32;
            let mut data_ptr: *mut c_void = core::ptr::null_mut();
            let query_code = unsafe {
                WlanQueryInterface(
                    client_handle,
                    &iface.InterfaceGuid,
                    wlan_intf_opcode_current_connection,
                    None,
                    &mut data_size,
                    &mut data_ptr,
                    None,
                )
            };
            if query_code == ERROR_ACCESS_DENIED.0 {
                detail.location_restricted = true;
                continue;
            }
            if query_code != ERROR_SUCCESS.0 || data_ptr.is_null() {
                continue;
            }
            let _data_guard = WlanMemGuard(data_ptr);
            if (data_size as usize) < size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
                continue;
            }
            let attrs = unsafe { &*(data_ptr as *const WLAN_CONNECTION_ATTRIBUTES) };
            if attrs.isState != wlan_interface_state_connected {
                continue;
            }
            detail.connected = true;
            let assoc = &attrs.wlanAssociationAttributes;
            let len = (assoc.dot11Ssid.uSSIDLength as usize).min(assoc.dot11Ssid.ucSSID.len());
            let mut ssid = decode_ssid_bytes(&assoc.dot11Ssid.ucSSID[..len]);
            if ssid.is_none() {
                let profile = utf16_nul_to_string(&attrs.strProfileName);
                if !profile.is_empty() {
                    ssid = Some(profile);
                }
            }
            detail.signal_quality = Some((assoc.wlanSignalQuality.min(100)) as u8);
            if ssid.is_some() {
                detail.ssid = ssid;
                return detail;
            }
        }
        detail
    }

    fn fill_wifi_fallback_via_winrt(detail: &mut WifiDetail) {
        let Ok(profile) = NetworkInformation::GetInternetConnectionProfile() else {
            return;
        };
        if !profile.IsWlanConnectionProfile().unwrap_or(false) {
            return;
        }
        if let Ok(level) = profile.GetNetworkConnectivityLevel() {
            if matches!(
                level,
                NetworkConnectivityLevel::InternetAccess
                    | NetworkConnectivityLevel::LocalAccess
                    | NetworkConnectivityLevel::ConstrainedInternetAccess
            ) {
                detail.connected = true;
            }
        }
        if detail.ssid.is_none() {
            let ssid_from_wlan = profile
                .WlanConnectionProfileDetails()
                .ok()
                .and_then(|d| d.GetConnectedSsid().ok())
                .map(|s| s.to_string_lossy().trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(ssid) = ssid_from_wlan {
                detail.ssid = Some(ssid);
                detail.connected = true;
                return;
            }
            let profile_name = profile
                .ProfileName()
                .ok()
                .map(|s| s.to_string_lossy().trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(name) = profile_name {
                detail.ssid = Some(name);
                detail.connected = true;
            }
        }
    }

    fn read_wifi_detail() -> WifiDetail {
        let mut detail = query_wifi_via_wlanapi();
        if detail.ssid.is_none() {
            fill_wifi_fallback_via_winrt(&mut detail);
        }
        detail
    }

    fn map_wlan_security(net: &WLAN_AVAILABLE_NETWORK) -> &'static str {
        if !net.bSecurityEnabled.as_bool() || net.dot11DefaultAuthAlgorithm == DOT11_AUTH_ALGO_80211_OPEN {
            return "open";
        }
        let auth = net.dot11DefaultAuthAlgorithm;
        if auth == DOT11_AUTH_ALGO_WPA3_SAE {
            "wpa3"
        } else if auth == DOT11_AUTH_ALGO_RSNA_PSK {
            "wpa2"
        } else if auth == DOT11_AUTH_ALGO_WPA_PSK {
            "wpa"
        } else if auth == DOT11_AUTH_ALGO_RSNA
            || auth == DOT11_AUTH_ALGO_WPA
            || auth == DOT11_AUTH_ALGO_WPA3
            || auth == DOT11_AUTH_ALGO_WPA3_ENT_192
        {
            "enterprise"
        } else {
            "wpa2"
        }
    }

    fn read_saved_wifi_profiles(client_handle: HANDLE, iface_guid: &GUID) -> Vec<String> {
        let mut ptr: *mut WLAN_PROFILE_INFO_LIST = core::ptr::null_mut();
        let rc = unsafe { WlanGetProfileList(client_handle, iface_guid, None, &mut ptr) };
        if rc != ERROR_SUCCESS.0 || ptr.is_null() {
            return Vec::new();
        }
        let _guard = WlanMemGuard(ptr.cast());
        let profiles = unsafe {
            let count = (*ptr).dwNumberOfItems as usize;
            core::slice::from_raw_parts((*ptr).ProfileInfo.as_ptr() as *const WLAN_PROFILE_INFO, count)
        };
        profiles
            .iter()
            .map(|p| utf16_nul_to_string(&p.strProfileName))
            .filter(|s| !s.is_empty())
            .collect()
    }

    pub fn scan_wifi_networks(trigger_scan: bool) -> Result<Vec<WifiNetworkItem>, String> {
        let _com = MtaGuard::new();
        let mut negotiated_version = 0u32;
        let mut client_handle = HANDLE::default();
        let open_code =
            unsafe { WlanOpenHandle(2, None, &mut negotiated_version, &mut client_handle) };
        if open_code != ERROR_SUCCESS.0 {
            return Err(if open_code == ERROR_ACCESS_DENIED.0 {
                "系统限制了读取附近 Wi-Fi 列表的权限".into()
            } else {
                "无法打开 Windows 无线网络服务".into()
            });
        }
        let _handle_guard = WlanHandleGuard(client_handle);

        let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = core::ptr::null_mut();
        let enum_code = unsafe { WlanEnumInterfaces(client_handle, None, &mut list_ptr) };
        if enum_code != ERROR_SUCCESS.0 || list_ptr.is_null() {
            return Err("未检测到可用的无线网卡".into());
        }
        let _list_guard = WlanMemGuard(list_ptr.cast());
        let interfaces = unsafe {
            let count = (*list_ptr).dwNumberOfItems as usize;
            core::slice::from_raw_parts((*list_ptr).InterfaceInfo.as_ptr(), count)
        };
        let Some(iface) = interfaces.first() else {
            return Ok(Vec::new());
        };

        if trigger_scan {
            let _ = unsafe { WlanScan(client_handle, &iface.InterfaceGuid, None, None, None) };
            std::thread::sleep(Duration::from_millis(650));
        }

        let saved_profiles = read_saved_wifi_profiles(client_handle, &iface.InterfaceGuid);
        let current_ssid = read_wifi_detail().ssid;

        let mut net_ptr: *mut WLAN_AVAILABLE_NETWORK_LIST = core::ptr::null_mut();
        let rc = unsafe {
            WlanGetAvailableNetworkList(client_handle, &iface.InterfaceGuid, 0, None, &mut net_ptr)
        };
        if rc == ERROR_ACCESS_DENIED.0 {
            return Err("请在 Windows 隐私设置中开启位置权限以扫描 Wi-Fi".into());
        }
        if rc != ERROR_SUCCESS.0 || net_ptr.is_null() {
            return Err("未能获取附近 Wi-Fi 网络列表".into());
        }
        let _net_guard = WlanMemGuard(net_ptr.cast());
        let networks = unsafe {
            let count = (*net_ptr).dwNumberOfItems as usize;
            core::slice::from_raw_parts((*net_ptr).Network.as_ptr(), count)
        };

        let mut out = Vec::with_capacity(networks.len());
        for net in networks {
            let len = (net.dot11Ssid.uSSIDLength as usize).min(net.dot11Ssid.ucSSID.len());
            let Some(ssid) = decode_ssid_bytes(&net.dot11Ssid.ucSSID[..len]) else {
                continue;
            };
            let raw_profile = utf16_nul_to_string(&net.strProfileName);
            let has_profile_flag = (net.dwFlags & WLAN_AVAILABLE_NETWORK_HAS_PROFILE) != 0;
            let matched_saved = saved_profiles
                .iter()
                .find(|p| *p == &ssid || (!raw_profile.is_empty() && *p == &raw_profile))
                .cloned();
            let profile_name = if !raw_profile.is_empty() {
                Some(raw_profile)
            } else {
                matched_saved
            };
            let known = has_profile_flag || profile_name.is_some();
            let connected = (net.dwFlags & WLAN_AVAILABLE_NETWORK_CONNECTED) != 0
                || current_ssid.as_deref() == Some(ssid.as_str());
            let security_type = map_wlan_security(net).to_string();
            let secured = net.bSecurityEnabled.as_bool() && security_type != "open";
            out.push(WifiNetworkItem {
                ssid,
                signal_quality: (net.wlanSignalQuality.min(100)) as u8,
                connected,
                secured,
                known,
                security_type,
                profile_name,
            });
        }

        Ok(sort_and_dedup_wifi_networks(out))
    }

    fn connect_with_profile(client_handle: HANDLE, iface_guid: &GUID, profile_name: &str) -> u32 {
        let wide_profile = HSTRING::from(profile_name);
        let params = RawWlanConnectionParameters {
            wlan_connection_mode: wlan_connection_mode_profile,
            str_profile: PCWSTR::from_raw(wide_profile.as_ptr()),
            p_dot11_ssid: core::ptr::null_mut(),
            p_desired_bssid_list: core::ptr::null_mut(),
            dot11_bss_type: dot11_BSS_type_infrastructure,
            dw_flags: 0,
        };
        unsafe { WlanConnect(client_handle, iface_guid, &params, core::ptr::null()) }
    }

    fn set_wlan_profile_with_fallback(
        client_handle: HANDLE,
        iface_guid: &GUID,
        xml: &str,
    ) -> Result<(), u32> {
        let wide_xml = HSTRING::from(xml);
        let mut reason_code = 0u32;
        let rc_user = unsafe {
            WlanSetProfile(
                client_handle,
                iface_guid,
                WLAN_PROFILE_USER,
                PCWSTR::from_raw(wide_xml.as_ptr()),
                PCWSTR::null(),
                true,
                None,
                &mut reason_code,
            )
        };
        if rc_user == ERROR_SUCCESS.0 {
            return Ok(());
        }
        reason_code = 0;
        let rc_all = unsafe {
            WlanSetProfile(
                client_handle,
                iface_guid,
                0,
                PCWSTR::from_raw(wide_xml.as_ptr()),
                PCWSTR::null(),
                true,
                None,
                &mut reason_code,
            )
        };
        if rc_all == ERROR_SUCCESS.0 {
            Ok(())
        } else {
            Err(rc_all)
        }
    }

    pub fn connect_wifi_network(
        ssid: &str,
        password: Option<&str>,
        security_type: &str,
    ) -> Result<ConnectivitySnapshot, String> {
        let _com = MtaGuard::new();
        let clean_ssid = validate_wifi_ssid(ssid)?;

        let mut negotiated_version = 0u32;
        let mut client_handle = HANDLE::default();
        let open_code =
            unsafe { WlanOpenHandle(2, None, &mut negotiated_version, &mut client_handle) };
        if open_code != ERROR_SUCCESS.0 {
            return Err("无法打开 Windows 无线网络服务".into());
        }
        let _handle_guard = WlanHandleGuard(client_handle);

        let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = core::ptr::null_mut();
        let enum_code = unsafe { WlanEnumInterfaces(client_handle, None, &mut list_ptr) };
        if enum_code != ERROR_SUCCESS.0 || list_ptr.is_null() {
            return Err("未检测到可用的无线网卡".into());
        }
        let _list_guard = WlanMemGuard(list_ptr.cast());
        let interfaces = unsafe {
            let count = (*list_ptr).dwNumberOfItems as usize;
            core::slice::from_raw_parts((*list_ptr).InterfaceInfo.as_ptr(), count)
        };
        let Some(iface) = interfaces.first() else {
            return Err("未检测到可用的无线网卡".into());
        };

        let saved_profiles = read_saved_wifi_profiles(client_handle, &iface.InterfaceGuid);
        let existing_profile = saved_profiles.iter().find(|p| *p == &clean_ssid).cloned();
        let provided_password = password.filter(|p| !p.is_empty());

        let (profile_name, created_temp_profile) = if let Some(pwd) = provided_password {
            // 用户显式输入密码时，按目标安全类型写入配置（WPA3 失败时自动回退 WPA2）。
            let primary_sec = if security_type.eq_ignore_ascii_case("open") {
                "wpa2"
            } else {
                security_type
            };
            let xml = build_wlan_profile_xml(&clean_ssid, primary_sec, Some(pwd))?;
            if set_wlan_profile_with_fallback(client_handle, &iface.InterfaceGuid, &xml).is_err() {
                if primary_sec.eq_ignore_ascii_case("wpa3") {
                    let fallback_xml = build_wlan_profile_xml(&clean_ssid, "wpa2", Some(pwd))?;
                    set_wlan_profile_with_fallback(
                        client_handle,
                        &iface.InterfaceGuid,
                        &fallback_xml,
                    )
                    .map_err(|_| "写入 Wi-Fi 配置文件失败，请检查密码或安全类型".to_string())?;
                } else {
                    return Err("写入 Wi-Fi 配置文件失败，请检查密码或网络类型".into());
                }
            }
            (clean_ssid.clone(), existing_profile.is_none())
        } else if let Some(existing) = existing_profile {
            (existing, false)
        } else if security_type.eq_ignore_ascii_case("open") {
            let xml = build_wlan_profile_xml(&clean_ssid, "open", None)?;
            set_wlan_profile_with_fallback(client_handle, &iface.InterfaceGuid, &xml)
                .map_err(|_| "无法创建开放 Wi-Fi 连接配置".to_string())?;
            (clean_ssid.clone(), true)
        } else {
            return Err("请输入该 Wi-Fi 网络的密码".into());
        };

        let rc = connect_with_profile(client_handle, &iface.InterfaceGuid, &profile_name);
        if rc != ERROR_SUCCESS.0 {
            if created_temp_profile {
                let wide_name = HSTRING::from(profile_name.as_str());
                let _ = unsafe {
                    WlanDeleteProfile(
                        client_handle,
                        &iface.InterfaceGuid,
                        PCWSTR::from_raw(wide_name.as_ptr()),
                        None,
                    )
                };
            }
            return Err("发起 Wi-Fi 连接失败，请重试".into());
        }

        // 等待连接建立（最长约 6 秒）
        let mut connected_ok = false;
        for _ in 0..20 {
            std::thread::sleep(Duration::from_millis(300));
            let detail = read_wifi_detail();
            if detail.connected && detail.ssid.as_deref() == Some(clean_ssid.as_str()) {
                connected_ok = true;
                break;
            }
        }

        if !connected_ok && created_temp_profile {
            let wide_name = HSTRING::from(profile_name.as_str());
            let _ = unsafe {
                WlanDeleteProfile(
                    client_handle,
                    &iface.InterfaceGuid,
                    PCWSTR::from_raw(wide_name.as_ptr()),
                    None,
                )
            };
            return Err("连接失败，请核对密码或信号后重试".into());
        }
        if !connected_ok {
            return Err("未能连接到目标 Wi-Fi，请确认网络在范围内".into());
        }
        Ok(read_snapshot_mta(None))
    }

    pub fn disconnect_wifi_network() -> Result<ConnectivitySnapshot, String> {
        let _com = MtaGuard::new();
        let mut negotiated_version = 0u32;
        let mut client_handle = HANDLE::default();
        let open_code =
            unsafe { WlanOpenHandle(2, None, &mut negotiated_version, &mut client_handle) };
        if open_code != ERROR_SUCCESS.0 {
            return Err("无法打开 Windows 无线网络服务".into());
        }
        let _handle_guard = WlanHandleGuard(client_handle);

        let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = core::ptr::null_mut();
        let enum_code = unsafe { WlanEnumInterfaces(client_handle, None, &mut list_ptr) };
        if enum_code != ERROR_SUCCESS.0 || list_ptr.is_null() {
            return Err("未检测到可用的无线网卡".into());
        }
        let _list_guard = WlanMemGuard(list_ptr.cast());
        let interfaces = unsafe {
            let count = (*list_ptr).dwNumberOfItems as usize;
            core::slice::from_raw_parts((*list_ptr).InterfaceInfo.as_ptr(), count)
        };
        for iface in interfaces {
            let _ = unsafe { WlanDisconnect(client_handle, &iface.InterfaceGuid, None) };
        }
        for _ in 0..10 {
            std::thread::sleep(Duration::from_millis(150));
            if !read_wifi_detail().connected {
                break;
            }
        }
        Ok(read_snapshot_mta(None))
    }

    fn read_bt_battery_map() -> std::collections::HashMap<String, u8> {
        let mut out = std::collections::HashMap::new();
        let mut list_len = 0u32;
        if unsafe {
            CM_Get_Device_ID_List_SizeW(&mut list_len, core::ptr::null(), CM_GETIDLIST_FILTER_PRESENT)
        } != CR_SUCCESS
            || list_len == 0
            || list_len > 2_000_000
        {
            return out;
        }
        let mut buf = vec![0u16; list_len as usize];
        if unsafe {
            CM_Get_Device_ID_ListW(
                core::ptr::null(),
                buf.as_mut_ptr(),
                list_len,
                CM_GETIDLIST_FILTER_PRESENT,
            )
        } != CR_SUCCESS
        {
            return out;
        }

        let mut start = 0usize;
        while start < buf.len() {
            let end = buf[start..].iter().position(|&c| c == 0).unwrap_or(0);
            if end == 0 {
                break;
            }
            let slice = &buf[start..start + end];
            start += end + 1;
            let id_str = String::from_utf16_lossy(slice).to_ascii_uppercase();
            if !id_str.starts_with("BTHENUM\\")
                && !id_str.starts_with("BTHLE\\")
                && !id_str.starts_with("BTHLEDEVICE\\")
            {
                continue;
            }
            let mut wide = slice.to_vec();
            wide.push(0);
            let mut dev_inst = 0u32;
            if unsafe { CM_Locate_DevNodeW(&mut dev_inst, wide.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) }
                != CR_SUCCESS
            {
                continue;
            }
            let mut prop_type = 0u32;
            let mut bat_buf = [0u8; 4];
            let mut bat_size = bat_buf.len() as u32;
            if unsafe {
                CM_Get_DevNode_PropertyW(
                    dev_inst,
                    &DEVPKEY_DEVICE_BATTERY,
                    &mut prop_type,
                    bat_buf.as_mut_ptr(),
                    &mut bat_size,
                    0,
                )
            } == CR_SUCCESS
                && bat_size > 0
                && bat_buf[0] <= 100
            {
                let hex_only: String = id_str.chars().filter(|c| c.is_ascii_hexdigit()).collect();
                if hex_only.len() >= 12 {
                    let key = hex_only[hex_only.len() - 12..].to_string();
                    out.entry(key).or_insert(bat_buf[0]);
                }
            }
        }
        out
    }

    fn read_ble_connected_id_set() -> HashSet<String> {
        let mut set = HashSet::new();
        let filter = HSTRING::from(BLE_CONNECTED_AQS);
        let Ok(op) = DeviceInformation::FindAllAsyncAqsFilter(&filter) else {
            return set;
        };
        let Ok(collection) = op.join() else {
            return set;
        };
        let count = collection.Size().unwrap_or(0);
        for i in 0..count {
            if let Ok(item) = collection.GetAt(i) {
                if let Ok(id) = item.Id() {
                    set.insert(id.to_string_lossy().to_ascii_lowercase());
                }
            }
        }
        set
    }

    pub fn list_bluetooth_devices() -> Result<Vec<BluetoothDeviceItem>, String> {
        let _com = MtaGuard::new();
        let battery_map = read_bt_battery_map();
        let mut items = Vec::new();

        // 1. 经典蓝牙已配对/记忆设备
        let params = BLUETOOTH_DEVICE_SEARCH_PARAMS {
            dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
            fReturnAuthenticated: BOOL(1),
            fReturnRemembered: BOOL(1),
            fReturnUnknown: BOOL(0),
            fReturnConnected: BOOL(1),
            fIssueInquiry: BOOL(0),
            cTimeoutMultiplier: 0,
            hRadio: HANDLE::default(),
        };
        let mut info = BLUETOOTH_DEVICE_INFO {
            dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
            ..Default::default()
        };
        if let Ok(handle) = unsafe { BluetoothFindFirstDevice(&params, &mut info) } {
            let _find_guard = BtFindGuard(handle);
            loop {
                let name = utf16_nul_to_string(&info.szName);
                let addr = unsafe { info.Address.Anonymous.ullLong };
                if !name.is_empty() && addr != 0 {
                    let mac = format_bt_mac(addr);
                    let mac_compact = mac.replace(':', "");
                    let battery = battery_map.get(&mac_compact).copied();
                    let category = classify_bluetooth_cod_and_name(info.ulClassofDevice, &name);
                    items.push(BluetoothDeviceItem {
                        id: format!("bt:{mac}"),
                        name,
                        category: category.to_string(),
                        connected: info.fConnected.as_bool(),
                        battery,
                        transport: "classic".into(),
                    });
                }
                info = BLUETOOTH_DEVICE_INFO {
                    dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
                    ..Default::default()
                };
                if unsafe { BluetoothFindNextDevice(handle, &mut info) }.is_err() {
                    break;
                }
            }
        }

        // 2. BLE 已配对设备
        let connected_ble_ids = read_ble_connected_id_set();
        let paired_filter = HSTRING::from(BLE_PAIRED_AQS);
        if let Ok(op) = DeviceInformation::FindAllAsyncAqsFilter(&paired_filter) {
            if let Ok(collection) = op.join() {
                let count = collection.Size().unwrap_or(0);
                for i in 0..count {
                    let Ok(item) = collection.GetAt(i) else { continue };
                    let name = item
                        .Name()
                        .ok()
                        .map(|n| n.to_string_lossy().trim().to_string())
                        .unwrap_or_default();
                    if name.is_empty() {
                        continue;
                    }
                    let raw_id = item.Id().ok().map(|s| s.to_string_lossy()).unwrap_or_default();
                    let connected = connected_ble_ids.contains(&raw_id.to_ascii_lowercase());
                    let mac_opt = parse_bt_mac(&raw_id);
                    let (id, battery) = if let Some(addr) = mac_opt {
                        let mac = format_bt_mac(addr);
                        let compact = mac.replace(':', "");
                        (format!("ble:{mac}"), battery_map.get(&compact).copied())
                    } else {
                        (format!("ble:{raw_id}"), None)
                    };
                    let category = classify_bluetooth_cod_and_name(0, &name);
                    items.push(BluetoothDeviceItem {
                        id,
                        name,
                        category: category.to_string(),
                        connected,
                        battery,
                        transport: "ble".into(),
                    });
                }
            }
        }

        Ok(sort_and_dedup_bluetooth_devices(items))
    }

    fn find_bt_device_info_by_id(target_id: &str) -> Option<BLUETOOTH_DEVICE_INFO> {
        let target_mac = parse_bt_mac(target_id);
        let params = BLUETOOTH_DEVICE_SEARCH_PARAMS {
            dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
            fReturnAuthenticated: BOOL(1),
            fReturnRemembered: BOOL(1),
            fReturnUnknown: BOOL(0),
            fReturnConnected: BOOL(1),
            fIssueInquiry: BOOL(0),
            cTimeoutMultiplier: 0,
            hRadio: HANDLE::default(),
        };
        let mut info = BLUETOOTH_DEVICE_INFO {
            dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
            ..Default::default()
        };
        let handle = unsafe { BluetoothFindFirstDevice(&params, &mut info) }.ok()?;
        let _find_guard = BtFindGuard(handle);
        loop {
            let addr = unsafe { info.Address.Anonymous.ullLong };
            let name = utf16_nul_to_string(&info.szName);
            let matched = if let Some(mac) = target_mac {
                addr == mac
            } else {
                !name.is_empty() && target_id.eq_ignore_ascii_case(&name)
            };
            if matched {
                return Some(info);
            }
            info = BLUETOOTH_DEVICE_INFO {
                dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
                ..Default::default()
            };
            if unsafe { BluetoothFindNextDevice(handle, &mut info) }.is_err() {
                break;
            }
        }
        None
    }

    fn is_bt_device_connected(target_id: &str) -> bool {
        if let Some(info) = find_bt_device_info_by_id(target_id) {
            if info.fConnected.as_bool() {
                return true;
            }
        }
        let target_mac = parse_bt_mac(target_id);
        let connected_ids = read_ble_connected_id_set();
        if let Some(mac) = target_mac {
            let compact = format!("{mac:012x}");
            return connected_ids.iter().any(|id| {
                let hex: String = id.chars().filter(|c| c.is_ascii_hexdigit()).collect();
                hex.ends_with(&compact)
            });
        }
        false
    }

    /// 对匹配目标 MAC 或名称的蓝牙音频端点下发 `KSPROPSETID_BtAudio` 原生连接/断开命令。
    fn trigger_bt_audio_ks_command(target_mac_hex: Option<&str>, target_name: &str, reconnect: bool) -> bool {
        let mut triggered = false;
        unsafe {
            let Ok(enumerator): windows::core::Result<IMMDeviceEnumerator> =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return false;
            };
            let Ok(collection) = enumerator.EnumAudioEndpoints(
                eAll,
                DEVICE_STATE(DEVICE_STATE_ACTIVE.0 | DEVICE_STATE_UNPLUGGED.0),
            )
            else {
                return false;
            };
            let count = collection.GetCount().unwrap_or(0);
            let name_lower = target_name.to_ascii_lowercase();
            let prop = RawKsProperty {
                set: KSPROPSETID_BT_AUDIO,
                id: if reconnect {
                    KSPROPERTY_ONESHOT_RECONNECT
                } else {
                    KSPROPERTY_ONESHOT_DISCONNECT
                },
                flags: KSPROPERTY_TYPE_GET,
            };

            for idx in 0..count {
                let Ok(device) = collection.Item(idx) else { continue };
                let Ok(topo): windows::core::Result<IDeviceTopology> = device.Activate(CLSCTX_ALL, None)
                else {
                    continue;
                };
                let Ok(connector) = topo.GetConnector(0) else { continue };
                let Ok(raw_conn_id) = connector.GetDeviceIdConnectedTo() else { continue };
                let conn_id = raw_conn_id.to_string().unwrap_or_default();
                CoTaskMemFree(Some(raw_conn_id.0.cast()));
                if conn_id.is_empty() {
                    continue;
                }
                let conn_upper = conn_id.to_ascii_uppercase();
                let is_bt_endpoint = conn_upper.contains("BTHENUM") || conn_upper.contains("BTHLE");
                if !is_bt_endpoint {
                    continue;
                }
                let mac_match = target_mac_hex.is_some_and(|hex| conn_upper.contains(hex));
                let name_match = if !mac_match && !name_lower.is_empty() {
                    // 回退按友好名称匹配
                    let dev_id_str = device.GetId().ok().map(|p| {
                        let s = p.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(p.0.cast()));
                        s
                    }).unwrap_or_default();
                    dev_id_str.to_ascii_lowercase().contains(&name_lower)
                } else {
                    false
                };
                if !mac_match && !name_match {
                    continue;
                }
                let Ok(adapter_dev) = enumerator.GetDevice(&HSTRING::from(conn_id.as_str())) else {
                    continue;
                };
                let mut raw_ks: *mut c_void = core::ptr::null_mut();
                let vtbl = Interface::vtable(&adapter_dev);
                let hr = (vtbl.Activate)(
                    Interface::as_raw(&adapter_dev),
                    &KS_CONTROL_IID,
                    CLSCTX_ALL,
                    core::ptr::null(),
                    &mut raw_ks,
                );
                if hr.is_err() || raw_ks.is_null() {
                    continue;
                }
                let _ks_guard = RawComGuard(raw_ks);
                let ks_vtbl = *(raw_ks as *const *const usize);
                let ks_property: unsafe extern "system" fn(
                    *mut c_void,
                    *const RawKsProperty,
                    u32,
                    *mut c_void,
                    u32,
                    *mut u32,
                ) -> windows::core::HRESULT = core::mem::transmute(*ks_vtbl.add(3));
                let mut returned = 0u32;
                let prop_hr = ks_property(
                    raw_ks,
                    &prop,
                    size_of::<RawKsProperty>() as u32,
                    core::ptr::null_mut(),
                    0,
                    &mut returned,
                );
                if prop_hr.is_ok() {
                    triggered = true;
                }
            }
        }
        triggered
    }

    fn enable_classic_bt_services(info: &BLUETOOTH_DEVICE_INFO) -> bool {
        let radio_params = BLUETOOTH_FIND_RADIO_PARAMS {
            dwSize: size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
        };
        let mut h_radio = HANDLE::default();
        let Ok(h_find) = (unsafe { BluetoothFindFirstRadio(&radio_params, &mut h_radio) }) else {
            return false;
        };
        let _find_guard = BtRadioFindGuard(h_find);
        let _radio_guard = RawHandleGuard(h_radio);

        let mut count = 0u32;
        let _ = unsafe { BluetoothEnumerateInstalledServices(Some(h_radio), info, &mut count, None) };
        if count == 0 {
            return false;
        }
        let mut guids = vec![GUID::zeroed(); count as usize];
        let rc = unsafe {
            BluetoothEnumerateInstalledServices(
                Some(h_radio),
                info,
                &mut count,
                Some(guids.as_mut_ptr()),
            )
        };
        if rc != ERROR_SUCCESS.0 {
            return false;
        }
        let mut ok_any = false;
        for guid in &guids[..(count as usize).min(guids.len())] {
            let sr = unsafe {
                BluetoothSetServiceState(Some(h_radio), info, guid, BLUETOOTH_SERVICE_ENABLE)
            };
            if sr == ERROR_SUCCESS.0 {
                ok_any = true;
            }
        }
        ok_any
    }

    fn disconnect_classic_bt_radio(addr: u64) -> bool {
        let radio_params = BLUETOOTH_FIND_RADIO_PARAMS {
            dwSize: size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
        };
        let mut h_radio = HANDLE::default();
        let Ok(h_find) = (unsafe { BluetoothFindFirstRadio(&radio_params, &mut h_radio) }) else {
            return false;
        };
        let _find_guard = BtRadioFindGuard(h_find);
        let mut disconnected = false;
        loop {
            let mut bytes_returned = 0u32;
            let ok = unsafe {
                DeviceIoControl(
                    h_radio,
                    IOCTL_BTH_DISCONNECT_DEVICE,
                    (&addr as *const u64).cast(),
                    size_of::<u64>() as u32,
                    core::ptr::null_mut(),
                    0,
                    &mut bytes_returned,
                    core::ptr::null_mut(),
                )
            };
            unsafe {
                let _ = CloseHandle(h_radio);
            }
            if ok != 0 {
                disconnected = true;
                break;
            }
            h_radio = HANDLE::default();
            if unsafe { BluetoothFindNextRadio(h_find, &mut h_radio) }.is_err() {
                break;
            }
        }
        disconnected
    }

    pub fn connect_bluetooth_device(id: &str) -> Result<ConnectivitySnapshot, String> {
        let _com = MtaGuard::new();
        let bt_info = find_bt_device_info_by_id(id);
        let mac_hex = parse_bt_mac(id).map(|addr| format!("{addr:012X}"));
        let target_name = bt_info
            .as_ref()
            .map(|i| utf16_nul_to_string(&i.szName))
            .unwrap_or_default();

        let ks_ok = trigger_bt_audio_ks_command(mac_hex.as_deref(), &target_name, true);
        let svc_ok = if !ks_ok {
            bt_info.as_ref().is_some_and(enable_classic_bt_services)
        } else {
            false
        };

        if !ks_ok && !svc_ok {
            return Err("无法向该蓝牙设备发起直连，请确认设备已开机并在附近".into());
        }

        for _ in 0..18 {
            std::thread::sleep(Duration::from_millis(300));
            if is_bt_device_connected(id) {
                return Ok(read_snapshot_mta(None));
            }
        }
        Err("等待蓝牙设备连接超时，请确认设备处于可连接状态".into())
    }

    pub fn disconnect_bluetooth_device(id: &str) -> Result<ConnectivitySnapshot, String> {
        let _com = MtaGuard::new();
        let bt_info = find_bt_device_info_by_id(id);
        let mac_val = parse_bt_mac(id).or_else(|| bt_info.as_ref().map(|i| unsafe { i.Address.Anonymous.ullLong }));
        let mac_hex = mac_val.map(|addr| format!("{addr:012X}"));
        let target_name = bt_info
            .as_ref()
            .map(|i| utf16_nul_to_string(&i.szName))
            .unwrap_or_default();

        let ks_ok = trigger_bt_audio_ks_command(mac_hex.as_deref(), &target_name, false);
        let ioctl_ok = mac_val.is_some_and(disconnect_classic_bt_radio);

        if !ks_ok && !ioctl_ok {
            return Err("无法断开该蓝牙设备，请确认设备仍处于连接状态".into());
        }

        for _ in 0..18 {
            std::thread::sleep(Duration::from_millis(200));
            if !is_bt_device_connected(id) {
                break;
            }
        }
        Ok(read_snapshot_mta(None))
    }

    fn read_classic_bluetooth_devices() -> Vec<String> {
        let mut names = Vec::new();
        let params = BLUETOOTH_DEVICE_SEARCH_PARAMS {
            dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
            fReturnAuthenticated: BOOL(1),
            fReturnRemembered: BOOL(1),
            fReturnUnknown: BOOL(0),
            fReturnConnected: BOOL(1),
            // 禁止主动射频查询扫描，仅读取系统当前缓存的已连接经典蓝牙设备。
            fIssueInquiry: BOOL(0),
            cTimeoutMultiplier: 0,
            hRadio: HANDLE::default(),
        };
        let mut info = BLUETOOTH_DEVICE_INFO {
            dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
            ..Default::default()
        };
        let Ok(handle) = (unsafe { BluetoothFindFirstDevice(&params, &mut info) }) else {
            return names;
        };
        let _find_guard = BtFindGuard(handle);
        loop {
            if info.fConnected.as_bool() {
                let name = utf16_nul_to_string(&info.szName);
                if !name.is_empty() {
                    names.push(name);
                }
            }
            info = BLUETOOTH_DEVICE_INFO {
                dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
                ..Default::default()
            };
            if unsafe { BluetoothFindNextDevice(handle, &mut info) }.is_err() {
                break;
            }
        }
        names
    }

    fn read_ble_connected_devices() -> Vec<String> {
        let mut names = Vec::new();
        let filter = HSTRING::from(BLE_CONNECTED_AQS);
        let Ok(op) = DeviceInformation::FindAllAsyncAqsFilter(&filter) else {
            return names;
        };
        let Ok(collection) = op.join() else {
            return names;
        };
        let count = collection.Size().unwrap_or(0);
        for i in 0..count {
            if let Ok(item) = collection.GetAt(i) {
                if let Ok(name) = item.Name() {
                    let trimmed = name.to_string_lossy().trim().to_string();
                    if !trimmed.is_empty() {
                        names.push(trimmed);
                    }
                }
            }
        }
        names
    }

    fn read_snapshot_mta(override_access: Option<String>) -> ConnectivitySnapshot {
        let radios = list_radios().unwrap_or_default();
        let mut wifi_states = Vec::new();
        let mut bt_states = Vec::new();
        for radio in &radios {
            let Ok(kind) = radio.Kind() else { continue };
            let state = radio.State().map(to_availability).unwrap_or(RadioAvailability::Unavailable);
            match kind {
                RadioKind::WiFi => wifi_states.push(state),
                RadioKind::Bluetooth => bt_states.push(state),
                _ => {}
            }
        }

        let wifi_radio = aggregate_radio_states(&wifi_states);
        let bt_radio = aggregate_radio_states(&bt_states);

        let wifi_detail = if wifi_radio == RadioAvailability::On {
            Some(read_wifi_detail())
        } else {
            None
        };

        let bt_devices = if bt_radio == RadioAvailability::On {
            let mut list = read_classic_bluetooth_devices();
            list.extend(read_ble_connected_devices());
            list
        } else {
            Vec::new()
        };

        let access_status = override_access.unwrap_or_else(|| "allowed".to_string());
        ConnectivitySnapshot {
            wifi: build_wifi_state(wifi_radio, wifi_detail),
            bluetooth: build_bluetooth_state(bt_radio, bt_devices),
            access_status,
            updated_at_ms: now_epoch_ms(),
        }
    }

    fn set_radio_enabled_mta(
        target: RadioTarget,
        enabled: bool,
    ) -> Result<ConnectivitySnapshot, String> {
        let access_status = match Radio::RequestAccessAsync() {
            Ok(op) => op.join().ok(),
            Err(_) => None,
        };
        let access_label = match access_status {
            Some(status) => map_radio_access_status(status.0),
            None => "unavailable",
        };
        if matches!(
            access_status,
            Some(RadioAccessStatus::DeniedByUser | RadioAccessStatus::DeniedBySystem)
        ) {
            return Ok(read_snapshot_mta(Some(access_label.to_string())));
        }

        let target_kind = match target {
            RadioTarget::WiFi => RadioKind::WiFi,
            RadioTarget::Bluetooth => RadioKind::Bluetooth,
        };
        let desired_state = if enabled {
            RadioState::On
        } else {
            RadioState::Off
        };

        let radios = list_radios()?;
        let mut final_access = access_label.to_string();
        for radio in radios {
            if radio.Kind().ok() != Some(target_kind) {
                continue;
            }
            if matches!(radio.State().ok(), Some(RadioState::Disabled)) {
                continue;
            }
            let op = radio
                .SetStateAsync(desired_state)
                .map_err(|e| format!("无法切换无线电状态：{e}"))?;
            let result = op.join().map_err(|e| format!("等待无线电切换完成失败：{e}"))?;
            let code = map_radio_access_status(result.0);
            if matches!(
                result,
                RadioAccessStatus::DeniedByUser | RadioAccessStatus::DeniedBySystem
            ) {
                final_access = code.to_string();
            } else if result == RadioAccessStatus::Allowed {
                final_access = "allowed".to_string();
            }
        }

        Ok(read_snapshot_mta(Some(final_access)))
    }

    fn unsubscribe_radios(subs: &mut Vec<(Radio, i64)>) {
        for (radio, token) in subs.drain(..) {
            let _ = radio.RemoveStateChanged(token);
        }
    }

    fn subscribe_radios(
        subs: &mut Vec<(Radio, i64)>,
        inbox: &Arc<(Mutex<WorkerInbox>, Condvar)>,
    ) {
        if !subs.is_empty() {
            return;
        }
        let Ok(radios) = list_radios() else {
            return;
        };
        for radio in radios {
            let kind = radio.Kind().ok();
            if !matches!(kind, Some(RadioKind::WiFi | RadioKind::Bluetooth)) {
                continue;
            }
            let wake_ref = inbox.clone();
            let handler = TypedEventHandler::<Radio, IInspectable>::new(move |_sender, _args| {
                let (lock, cv) = &*wake_ref;
                if let Ok(mut guard) = lock.lock() {
                    guard.radio_dirty = true;
                    cv.notify_one();
                }
                Ok(())
            });
            if let Ok(token) = radio.StateChanged(&handler) {
                subs.push((radio, token));
            }
        }
    }

    fn emit_if_changed(app: &AppHandle, snapshot: ConnectivitySnapshot, force_emit: bool) {
        let Some(state) = app.try_state::<ConnectivityState>() else {
            return;
        };
        let changed = state.store_if_changed(snapshot.clone());
        if changed || force_emit {
            crate::windows::emit_to_existing(app, &[crate::windows::BAR], CONNECTIVITY_EVENT, &snapshot);
        }
    }

    pub fn run_worker(app: AppHandle, inbox: Arc<(Mutex<WorkerInbox>, Condvar)>) {
        let _com = MtaGuard::new();
        let mut subs: Vec<(Radio, i64)> = Vec::new();
        let mut last_access: Option<String> = None;

        loop {
            let (commands, dirty, shutdown) = {
                let (lock, cv) = &*inbox;
                let mut guard = match lock.lock() {
                    Ok(g) => g,
                    Err(e) => e.into_inner(),
                };
                if guard.shutdown {
                    break;
                }
                let active = is_demand_active(&app);
                if guard.commands.is_empty() && !guard.radio_dirty && !guard.demand_changed {
                    if !active {
                        // 面板未激活时先释放事件句柄再完全阻塞，保证 0% 空闲占用。
                        drop(guard);
                        unsubscribe_radios(&mut subs);
                        let mut sleep_guard = match lock.lock() {
                            Ok(g) => g,
                            Err(e) => e.into_inner(),
                        };
                        while !sleep_guard.shutdown
                            && sleep_guard.commands.is_empty()
                            && !sleep_guard.demand_changed
                            && !sleep_guard.radio_dirty
                        {
                            sleep_guard = match cv.wait(sleep_guard) {
                                Ok(g) => g,
                                Err(e) => e.into_inner(),
                            };
                        }
                        guard = sleep_guard;
                    } else {
                        let (next_guard, _) = match cv.wait_timeout(guard, ACTIVE_POLL_INTERVAL) {
                            Ok(pair) => pair,
                            Err(e) => e.into_inner(),
                        };
                        guard = next_guard;
                    }
                }
                let shutdown = guard.shutdown;
                let dirty = guard.radio_dirty || guard.demand_changed;
                guard.radio_dirty = false;
                guard.demand_changed = false;
                let commands: Vec<WorkerCommand> = guard.commands.drain(..).collect();
                (commands, dirty, shutdown)
            };

            if shutdown {
                break;
            }

            let active = is_demand_active(&app);
            if active {
                subscribe_radios(&mut subs, &inbox);
            } else {
                unsubscribe_radios(&mut subs);
            }

            for cmd in commands {
                match cmd {
                    WorkerCommand::Refresh(reply) => {
                        let snapshot = read_snapshot_mta(last_access.clone());
                        last_access = Some(snapshot.access_status.clone());
                        emit_if_changed(&app, snapshot.clone(), false);
                        let _ = reply.send(Ok(snapshot));
                    }
                    WorkerCommand::SetRadio {
                        target,
                        enabled,
                        reply,
                    } => {
                        let result = set_radio_enabled_mta(target, enabled);
                        if let Ok(ref snapshot) = result {
                            last_access = Some(snapshot.access_status.clone());
                            emit_if_changed(&app, snapshot.clone(), true);
                        }
                        let _ = reply.send(result);
                    }
                }
            }

            if active || dirty {
                if active {
                    let snapshot = read_snapshot_mta(last_access.clone());
                    last_access = Some(snapshot.access_status.clone());
                    emit_if_changed(&app, snapshot, false);
                }
            }
        }

        unsubscribe_radios(&mut subs);
    }

    pub fn open_settings_uri(uri: &str) -> Result<(), String> {
        let wide_uri = HSTRING::from(uri);
        unsafe {
            let result = ShellExecuteW(
                None,
                windows::core::w!("open"),
                &wide_uri,
                windows::core::w!(""),
                windows::core::w!(""),
                SW_SHOWNORMAL,
            );
            if result.0 as isize > 32 {
                return Ok(());
            }
        }
        let mut cmd = crate::exec::command(std::path::Path::new("explorer.exe"));
        cmd.arg(uri);
        cmd.spawn()
            .map_err(|e| format!("打开系统无线连接设置失败：{e}"))?;
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn run_worker(_app: AppHandle, inbox: Arc<(Mutex<WorkerInbox>, Condvar)>) {
        let (lock, cv) = &*inbox;
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        while !guard.shutdown {
            for cmd in guard.commands.drain(..) {
                match cmd {
                    WorkerCommand::Refresh(reply) => {
                        let _ = reply.send(Ok(ConnectivitySnapshot::default()));
                    }
                    WorkerCommand::SetRadio { reply, .. } => {
                        let _ = reply.send(Err("当前系统不支持 Windows 无线电控制".into()));
                    }
                }
            }
            guard.radio_dirty = false;
            guard.demand_changed = false;
            guard = cv.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
    }

    pub fn open_settings_uri(_uri: &str) -> Result<(), String> {
        Err("当前系统不支持打开 Windows 无线连接设置".into())
    }

    pub fn scan_wifi_networks(_trigger_scan: bool) -> Result<Vec<WifiNetworkItem>, String> {
        Err("当前系统不支持扫描 Wi-Fi 网络".into())
    }

    pub fn connect_wifi_network(
        _ssid: &str,
        _password: Option<&str>,
        _security_type: &str,
    ) -> Result<ConnectivitySnapshot, String> {
        Err("当前系统不支持连接 Wi-Fi 网络".into())
    }

    pub fn disconnect_wifi_network() -> Result<ConnectivitySnapshot, String> {
        Err("当前系统不支持断开 Wi-Fi 网络".into())
    }

    pub fn list_bluetooth_devices() -> Result<Vec<BluetoothDeviceItem>, String> {
        Err("当前系统不支持读取蓝牙设备列表".into())
    }

    pub fn connect_bluetooth_device(_id: &str) -> Result<ConnectivitySnapshot, String> {
        Err("当前系统不支持连接蓝牙设备".into())
    }

    pub fn disconnect_bluetooth_device(_id: &str) -> Result<ConnectivitySnapshot, String> {
        Err("当前系统不支持断开蓝牙设备".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregate_radio_states_handles_empty_on_off_disabled_and_mixed() {
        assert_eq!(aggregate_radio_states(&[]), RadioAvailability::Unavailable);
        assert_eq!(
            aggregate_radio_states(&[RadioAvailability::Disabled, RadioAvailability::Disabled]),
            RadioAvailability::Disabled
        );
        assert_eq!(
            aggregate_radio_states(&[RadioAvailability::Disabled, RadioAvailability::Unavailable]),
            RadioAvailability::Unavailable
        );
        assert_eq!(
            aggregate_radio_states(&[RadioAvailability::Disabled, RadioAvailability::Off]),
            RadioAvailability::Off
        );
        assert_eq!(
            aggregate_radio_states(&[RadioAvailability::Off, RadioAvailability::On]),
            RadioAvailability::On
        );
    }

    #[test]
    fn decode_ssid_bytes_and_utf16_nul_trim_properly() {
        assert_eq!(decode_ssid_bytes(b"Studio-5G\0\0\0"), Some("Studio-5G".into()));
        assert_eq!(decode_ssid_bytes(b"   \0"), None);
        assert_eq!(decode_ssid_bytes(b""), None);
        let long_ssid = vec![b'A'; 40];
        assert_eq!(decode_ssid_bytes(&long_ssid).map(|s| s.len()), Some(32));

        let wide: Vec<u16> = "  AirPods Pro \0ignored".encode_utf16().collect();
        assert_eq!(utf16_nul_to_string(&wide), "AirPods Pro");
    }

    #[test]
    fn wifi_state_formats_ssid_and_24h2_privacy_fallback_cleanly() {
        let unavailable = build_wifi_state(RadioAvailability::Unavailable, None);
        assert!(!unavailable.available);
        assert_eq!(unavailable.status_text, "无硬件");

        let disabled = build_wifi_state(RadioAvailability::Disabled, None);
        assert!(!disabled.available);
        assert_eq!(disabled.status_text, "已禁用");

        let off = build_wifi_state(RadioAvailability::Off, None);
        assert!(off.available);
        assert!(!off.enabled);
        assert_eq!(off.status_text, "已关闭");

        let connected_ssid = build_wifi_state(
            RadioAvailability::On,
            Some(WifiDetail {
                connected: true,
                ssid: Some("Office-6G".into()),
                signal_quality: Some(120),
                location_restricted: false,
            }),
        );
        assert!(connected_ssid.connected);
        assert_eq!(connected_ssid.signal_quality, Some(100));
        assert_eq!(connected_ssid.status_text, "Office-6G");

        // Win11 24H2 关闭位置权限导致无法读出 SSID，但仍已联网时应平滑降级为“已连接”
        let restricted = build_wifi_state(
            RadioAvailability::On,
            Some(WifiDetail {
                connected: true,
                ssid: None,
                signal_quality: None,
                location_restricted: true,
            }),
        );
        assert!(restricted.available);
        assert!(restricted.enabled);
        assert!(restricted.connected);
        assert!(restricted.location_restricted);
        assert_eq!(restricted.status_text, "已连接");

        let idle_on = build_wifi_state(RadioAvailability::On, Some(WifiDetail::default()));
        assert!(idle_on.enabled);
        assert!(!idle_on.connected);
        assert_eq!(idle_on.status_text, "已开启");
    }

    #[test]
    fn bluetooth_state_deduplicates_and_formats_single_and_multi_devices() {
        assert_eq!(
            build_bluetooth_state(RadioAvailability::Unavailable, vec!["X".into()]).status_text,
            "无硬件"
        );
        assert_eq!(
            build_bluetooth_state(RadioAvailability::Disabled, vec![]).status_text,
            "已禁用"
        );
        assert_eq!(
            build_bluetooth_state(RadioAvailability::Off, vec!["X".into()]).status_text,
            "已关闭"
        );
        assert_eq!(
            build_bluetooth_state(RadioAvailability::On, vec!["   ".into()]).status_text,
            "已开启"
        );

        // 经典蓝牙与 BLE 枚举出同一设备名时应不区分大小写去重
        let single = build_bluetooth_state(
            RadioAvailability::On,
            vec!["AirPods Pro".into(), " airpods pro ".into()],
        );
        assert_eq!(single.connected_devices, vec!["AirPods Pro"]);
        assert_eq!(single.status_text, "AirPods Pro");

        let multi = build_bluetooth_state(
            RadioAvailability::On,
            vec!["AirPods Pro".into(), "MX Master 3S".into()],
        );
        assert_eq!(multi.connected_devices.len(), 2);
        assert_eq!(multi.status_text, "AirPods Pro 等 2 台");
    }

    #[test]
    fn access_status_and_settings_uri_mapping() {
        assert_eq!(map_radio_access_status(0), "unspecified");
        assert_eq!(map_radio_access_status(1), "allowed");
        assert_eq!(map_radio_access_status(2), "deniedByUser");
        assert_eq!(map_radio_access_status(3), "deniedBySystem");
        assert_eq!(map_radio_access_status(99), "unavailable");

        assert_eq!(settings_uri_for_kind("wifi").unwrap(), "ms-settings:network-wifi");
        assert_eq!(settings_uri_for_kind("bluetooth").unwrap(), "ms-settings:bluetooth");
        assert_eq!(settings_uri_for_kind("radios").unwrap(), "ms-settings:privacy-radios");
        assert!(settings_uri_for_kind("other").is_err());
    }

    #[test]
    fn snapshot_same_state_ignores_timestamp_changes() {
        let mut a = qa_snapshot();
        let mut b = a.clone();
        b.updated_at_ms = a.updated_at_ms.saturating_add(5000);
        assert!(a.same_state(&b));

        a.wifi.enabled = false;
        assert!(!a.same_state(&b));
    }

    #[test]
    fn qa_mode_snapshot_and_local_toggle() {
        let state = ConnectivityState::new(true);
        let initial = state.current_snapshot();
        assert!(initial.wifi.available && initial.wifi.enabled && initial.wifi.connected);
        assert_eq!(initial.wifi.status_text, "Studio-5G");
        assert!(initial.bluetooth.available && initial.bluetooth.enabled);
        assert_eq!(initial.bluetooth.status_text, "AirPods Pro");

        let wifi_off = state.toggle_qa(RadioTarget::WiFi, false);
        assert!(!wifi_off.wifi.enabled);
        assert_eq!(wifi_off.wifi.status_text, "已关闭");
        assert!(wifi_off.bluetooth.enabled);

        let bt_off = state.toggle_qa(RadioTarget::Bluetooth, false);
        assert!(!bt_off.bluetooth.enabled);
        assert_eq!(bt_off.bluetooth.status_text, "已关闭");

        let wifi_on = state.toggle_qa(RadioTarget::WiFi, true);
        assert!(wifi_on.wifi.enabled && wifi_on.wifi.connected);
        assert_eq!(wifi_on.wifi.status_text, "Studio-5G");
    }

    #[test]
    fn wifi_xml_escape_and_profile_builder_handle_special_chars_and_validation() {
        assert_eq!(xml_escape("A&B<C>\"'"), "A&amp;B&lt;C&gt;&quot;&apos;");
        assert_eq!(encode_ssid_hex("WiFi"), "57694669");
        assert!(validate_wifi_ssid("  ").is_err());
        assert!(validate_wifi_ssid("a\nb").is_err());
        assert!(validate_wifi_password("1234567").is_err());
        let err_msg = validate_wifi_password("short\n").unwrap_err();
        assert!(!err_msg.contains("short"));

        let wpa2 = build_wlan_profile_xml("Café<&>\"'", "wpa2", Some("p@ss<>&\"'12")).unwrap();
        assert!(wpa2.contains("<name>Café&lt;&amp;&gt;&quot;&apos;</name>"));
        assert!(wpa2.contains("<authentication>WPA2PSK</authentication>"));
        assert!(wpa2.contains("<encryption>AES</encryption>"));
        assert!(wpa2.contains("<keyMaterial>p@ss&lt;&gt;&amp;&quot;&apos;12</keyMaterial>"));
        assert!(wpa2.contains(&encode_ssid_hex("Café<&>\"'")));

        let wpa3 = build_wlan_profile_xml("Lab-6G", "wpa3", Some("12345678")).unwrap();
        assert!(wpa3.contains("<authentication>WPA3SAE</authentication>"));

        let open = build_wlan_profile_xml("Guest", "open", None).unwrap();
        assert!(open.contains("<authentication>open</authentication>"));
        assert!(open.contains("<encryption>none</encryption>"));
        assert!(!open.contains("sharedKey"));

        assert!(build_wlan_profile_xml("Corp", "enterprise", Some("12345678")).is_err());
    }

    #[test]
    fn wifi_and_bluetooth_lists_dedup_and_sort_consistently() {
        let wifi = sort_and_dedup_wifi_networks(vec![
            WifiNetworkItem {
                ssid: "Weak-Open".into(),
                signal_quality: 30,
                connected: false,
                secured: false,
                known: false,
                security_type: "open".into(),
                profile_name: None,
            },
            WifiNetworkItem {
                ssid: "Strong-New".into(),
                signal_quality: 95,
                connected: false,
                secured: true,
                known: false,
                security_type: "wpa2".into(),
                profile_name: None,
            },
            WifiNetworkItem {
                ssid: "Saved-Home".into(),
                signal_quality: 50,
                connected: false,
                secured: true,
                known: true,
                security_type: "wpa2".into(),
                profile_name: Some("Saved-Home".into()),
            },
            WifiNetworkItem {
                ssid: "Current".into(),
                signal_quality: 42,
                connected: true,
                secured: true,
                known: true,
                security_type: "wpa2".into(),
                profile_name: Some("Current".into()),
            },
            WifiNetworkItem {
                ssid: "Saved-Home".into(),
                signal_quality: 77,
                connected: false,
                secured: true,
                known: false,
                security_type: "open".into(),
                profile_name: None,
            },
        ]);
        let ssids: Vec<&str> = wifi.iter().map(|w| w.ssid.as_str()).collect();
        assert_eq!(ssids, vec!["Current", "Saved-Home", "Strong-New", "Weak-Open"]);
        assert_eq!(wifi[1].signal_quality, 77);
        assert!(wifi[1].known);
        assert_eq!(wifi[1].security_type, "wpa2");

        assert_eq!(format_bt_mac(0x0011_2233_4455_66u64), "11:22:33:44:55:66");
        assert_eq!(parse_bt_mac("bt:11:22:33:44:55:66"), Some(0x0011_2233_4455_66u64));
        assert_eq!(parse_bt_mac("ble:BluetoothLE000000000000-aa:bb:cc:dd:ee:ff"), Some(0x00aa_bbcc_ddee_ffu64));
        assert_eq!(classify_bluetooth_cod_and_name(0x0024_0404, "Headset"), "audio");
        assert_eq!(classify_bluetooth_cod_and_name(0, "MX Master 3S"), "mouse");
        assert_eq!(classify_bluetooth_cod_and_name(0, "Keychron K2"), "keyboard");

        let bt = sort_and_dedup_bluetooth_devices(vec![
            BluetoothDeviceItem {
                id: "ble:AA:BB:CC:11:22:33".into(),
                name: "AirPods Pro".into(),
                category: "other".into(),
                connected: true,
                battery: Some(80),
                transport: "ble".into(),
            },
            BluetoothDeviceItem {
                id: "bt:AA:BB:CC:11:22:33".into(),
                name: "AirPods Pro".into(),
                category: "audio".into(),
                connected: false,
                battery: None,
                transport: "classic".into(),
            },
            BluetoothDeviceItem {
                id: "bt:AA:BB:CC:99:88:77".into(),
                name: "MX Keys".into(),
                category: "keyboard".into(),
                connected: false,
                battery: Some(50),
                transport: "classic".into(),
            },
        ]);
        assert_eq!(bt.len(), 2);
        assert_eq!(bt[0].id, "bt:AA:BB:CC:11:22:33");
        assert!(bt[0].connected);
        assert_eq!(bt[0].battery, Some(80));
        assert_eq!(bt[0].category, "audio");
        assert_eq!(bt[0].transport, "classic");
    }
}
