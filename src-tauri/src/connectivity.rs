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

pub struct ConnectivityState {
    qa_mode: bool,
    snapshot: Mutex<ConnectivitySnapshot>,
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

#[cfg(windows)]
mod platform {
    use super::*;
    use core::ffi::c_void;
    use core::mem::size_of;
    use windows::{
        core::{BOOL, HSTRING, IInspectable},
        Devices::{
            Enumeration::DeviceInformation,
            Radios::{Radio, RadioAccessStatus, RadioKind, RadioState},
        },
        Foundation::TypedEventHandler,
        Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation},
        Win32::{
            Devices::Bluetooth::{
                BluetoothFindDeviceClose, BluetoothFindFirstDevice, BluetoothFindNextDevice,
                BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS, HBLUETOOTH_DEVICE_FIND,
            },
            Foundation::{ERROR_ACCESS_DENIED, ERROR_SUCCESS, HANDLE},
            NetworkManagement::WiFi::{
                wlan_interface_state_connected, wlan_intf_opcode_current_connection,
                WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory, WlanOpenHandle,
                WlanQueryInterface, WLAN_CONNECTION_ATTRIBUTES, WLAN_INTERFACE_INFO_LIST,
            },
            System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
    };

    const BLE_CONNECTED_AQS: &str = r#"System.Devices.Aep.ProtocolId:="{bb7bb05e-5972-42b5-94fc-76eaa7084d49}" AND System.Devices.Aep.IsConnected:=System.StructuredQueryType.Boolean#True"#;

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
}
