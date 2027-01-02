//! 应用播放会话控制。所有 COM 接口只在创建它们的 MTA 线程内使用，不记录进程路径或会话内容。
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Condvar, Mutex,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const PROFILES_FILE: &str = "audio-profiles.json";
pub const AUDIO_DEVICES_CHANGED_EVENT: &str = "audio-devices-changed";
pub const VOLUME_FEEDBACK_EVENT: &str = "island-volume-feedback";
pub const AUDIO_PLAYBACK_STATE_EVENT: &str = "island-audio-playback";
/// 播放停止后的余韵保持时长（毫秒），避免歌单切歌瞬间左侧声波小圆岛频繁抖动抽缩。
#[cfg_attr(not(test), allow(dead_code))]
pub const PLAYBACK_PAUSE_HOLD_MS: u64 = 2500;
/// 灵动岛自身写入系统音量后的外部变化静默窗口（毫秒），避免回环重触发外部回执。
const SELF_VOLUME_SUPPRESS_MS: u64 = 450;
static LAST_SELF_VOLUME_WRITE_MS: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemVolumeFeedback {
    pub volume: u8,
    pub muted: bool,
    pub source: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioPlaybackState {
    pub playing: bool,
    pub muted: bool,
    pub peak: f32,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SystemAudioOverview {
    pub volume: u8,
    pub muted: bool,
    pub playing: bool,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// 将 Windows COM 标量音量 `0.0..=1.0` 安全规整为 `0..=100` 整数百分比。
pub fn normalize_volume_scalar(scalar: f32) -> u8 {
    if !scalar.is_finite() {
        return 0;
    }
    (scalar.clamp(0.0, 1.0) * 100.0).round() as u8
}

/// 判定外部主音量或静音状态是否发生有效变化（首帧基线不触发弹窗回执）。
pub fn should_emit_volume_change(prev: Option<(u8, bool)>, next: (u8, bool)) -> bool {
    match prev {
        Some(old) => old != next,
        None => false,
    }
}

/// 基于实时电平峰值与活跃会话计算播放态，暂停后保留 2.5s 平滑余韵窗口防闪动。
#[cfg_attr(not(test), allow(dead_code))]
pub fn resolve_playback_playing(
    raw_playing: bool,
    hold_until_ms: Option<u64>,
    now_ms: u64,
) -> (bool, Option<u64>) {
    if raw_playing {
        (true, Some(now_ms.saturating_add(PLAYBACK_PAUSE_HOLD_MS)))
    } else if let Some(until) = hold_until_ms {
        if now_ms < until {
            (true, Some(until))
        } else {
            (false, None)
        }
    } else {
        (false, None)
    }
}
/// 外部主音量变化事件分流决策（将回执弹窗与静音态同步解耦）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VolumeNotifyDecision {
    pub emit_feedback: bool,
    pub emit_playback_mute: bool,
}

/// 综合上次音量、静音状态、自写静默窗口，判定本次原生回调应派发哪些前端事件。
pub fn decide_volume_notifications(
    prev_vol: Option<(u8, bool)>,
    prev_muted: Option<bool>,
    next: (u8, bool),
    now_ms: u64,
    last_self_write_ms: u64,
) -> VolumeNotifyDecision {
    let emit_feedback = should_emit_volume_change(prev_vol, next)
        && now_ms.saturating_sub(last_self_write_ms) > SELF_VOLUME_SUPPRESS_MS;
    let emit_playback_mute = prev_muted.is_some_and(|m| m != next.1);
    VolumeNotifyDecision {
        emit_feedback,
        emit_playback_mute,
    }
}

#[derive(Default)]
struct AudioWatchInbox {
    pending_volume: Option<(u8, bool)>,
    devices_changed: bool,
    rebind_endpoint: bool,
    shutdown: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct AudioWatchBatch {
    pub pending_volume: Option<(u8, bool)>,
    pub devices_changed: bool,
    pub rebind_endpoint: bool,
    pub shutdown: bool,
}

impl AudioWatchBatch {
    fn has_event(&self) -> bool {
        self.pending_volume.is_some() || self.devices_changed || self.rebind_endpoint || self.shutdown
    }
}

/// Core Audio 原生回调与后台监听线程之间的零轮询信号信箱。
#[derive(Default)]
pub(crate) struct AudioWatchSignal {
    inbox: Mutex<AudioWatchInbox>,
    cvar: Condvar,
}

impl AudioWatchSignal {
    pub fn push_volume(&self, volume: u8, muted: bool) {
        let mut guard = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        guard.pending_volume = Some((volume, muted));
        self.cvar.notify_one();
    }

    pub fn push_device_change(&self, rebind_endpoint: bool) {
        let mut guard = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        guard.devices_changed = true;
        guard.rebind_endpoint |= rebind_endpoint;
        self.cvar.notify_one();
    }

    pub fn shutdown(&self) {
        let mut guard = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        guard.shutdown = true;
        self.cvar.notify_all();
    }

    fn take_batch(guard: &mut AudioWatchInbox) -> AudioWatchBatch {
        let batch = AudioWatchBatch {
            pending_volume: guard.pending_volume.take(),
            devices_changed: guard.devices_changed,
            rebind_endpoint: guard.rebind_endpoint,
            shutdown: guard.shutdown,
        };
        guard.devices_changed = false;
        guard.rebind_endpoint = false;
        batch
    }

    /// 阻塞等待下一条音频原生回调或退出信号（静息期 0 次定时唤醒）。
    pub fn wait_next(&self) -> AudioWatchBatch {
        let mut guard = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            let batch = Self::take_batch(&mut guard);
            if batch.has_event() {
                return batch;
            }
            guard = self.cvar.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
    }

    /// 仅在极端 COM 初始化失败时退避等待，期间仍可被退出信号立即唤醒。
    #[cfg(windows)]
    pub fn wait_retry(&self, delay: Duration) -> AudioWatchBatch {
        let mut guard = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        let first = Self::take_batch(&mut guard);
        if first.has_event() {
            return first;
        }
        let deadline = std::time::Instant::now() + delay;
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Self::take_batch(&mut guard);
            }
            let (next_guard, _) = self
                .cvar
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|e| e.into_inner());
            guard = next_guard;
            let batch = Self::take_batch(&mut guard);
            if batch.has_event() {
                return batch;
            }
        }
    }
}

#[derive(Default)]
pub struct AudioState {
    operations: tokio::sync::Mutex<()>,
    profiles: Mutex<()>,
    watch: Arc<AudioWatchSignal>,
}

/// 通知音频监听线程注销 COM 回调并立即退出（供应用退出路径调用）。
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<AudioState>() {
        state.watch.shutdown();
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String, pub name: String, pub device_id: String, pub device_name: String,
    pub app_key: Option<String>, pub pid: u32, pub volume: f32, pub muted: bool, pub active: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}
#[derive(Serialize)]
pub struct Snapshot {
    pub devices: Vec<OutputDevice>,
    pub sessions: Vec<Session>,
    pub warnings: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setting { pub app_key: String, pub device_id: String, pub volume: f32, pub muted: bool }
#[derive(Clone, Deserialize, Serialize)]
pub struct Profile { pub name: String, pub settings: Vec<Setting> }
#[derive(Serialize)]
pub struct ApplyResult { applied: usize, skipped: usize, failed: Vec<String>, snapshot: Snapshot }

fn validate_profile(profile: &mut Profile) -> Result<(), String> {
    profile.name = profile.name.trim().into();
    if profile.name.is_empty() || profile.name.chars().count() > 20 { return Err("配置名称需要 1～20 个字符".into()); }
    if profile.settings.is_empty() || profile.settings.len() > 128 { return Err("配置需要包含 1～128 个应用/设备组合".into()); }
    let mut keys = std::collections::HashSet::new();
    for row in &profile.settings {
        if !row.volume.is_finite() || !(0.0..=100.0).contains(&row.volume) { return Err("音量必须在 0～100 之间".into()); }
        if row.app_key.is_empty() || row.app_key.len() > 32768 || row.device_id.is_empty() || row.device_id.len() > 4096 { return Err("应用或设备标识无效".into()); }
        if !keys.insert((&row.app_key, &row.device_id)) { return Err("同一应用/设备在配置中只能出现一次".into()); }
    }
    Ok(())
}

async fn run<T: Send + 'static>(job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    std::thread::Builder::new().name("audio-session".into()).spawn(move || {
        let result = platform::with_com(job);
        let _ = send.send(result);
    }).map_err(|_| "无法启动音频工作线程")?;
    receive.await.map_err(|_| "音频操作未完成，请刷新后重试".to_string())?
}

#[tauri::command]
pub async fn list_audio_sessions(state: State<'_, AudioState>) -> Result<Snapshot, String> {
    let _guard = state.operations.lock().await;
    run(platform::snapshot).await
}

#[tauri::command]
pub async fn set_default_audio_device(state: State<'_, AudioState>, device_id: String) -> Result<Snapshot, String> {
    let trimmed = device_id.trim().to_string();
    if trimmed.is_empty() || trimmed.len() > 4096 {
        return Err("播放设备标识无效".into());
    }
    let _guard = state.operations.lock().await;
    run(move || platform::set_default_device(&trimmed)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MixerItemKind {
    Device,
    App,
}

#[tauri::command]
pub fn set_mixer_item_visible(
    app: AppHandle,
    kind: MixerItemKind,
    id: String,
    name: String,
    visible: bool,
) -> Result<crate::state::MixerVisibility, String> {
    let next = crate::update_ui_preferences(&app, |ui| {
        let hidden = match kind {
            MixerItemKind::Device => &mut ui.mixer_visibility.devices,
            MixerItemKind::App => &mut ui.mixer_visibility.apps,
        };
        if visible {
            hidden.remove(&id);
        } else {
            hidden.insert(id, name);
        }
    })?;
    crate::broadcast_ui(&app);
    Ok(next.mixer_visibility)
}
#[tauri::command]
pub async fn update_audio_session(state: State<'_, AudioState>, id: String, volume: Option<f32>, muted: Option<bool>) -> Result<Session, String> {
    if volume.is_some_and(|v| !v.is_finite() || !(0.0..=100.0).contains(&v)) { return Err("音量必须在 0～100 之间".into()); }
    if volume.is_none() && muted.is_none() { return Err("没有指定音频操作".into()); }
    let _guard = state.operations.lock().await;
    run(move || platform::update(&id, volume, muted)).await
}
#[tauri::command(async)]
pub fn list_audio_profiles(app: AppHandle, audio: State<'_, AudioState>) -> Result<Vec<Profile>, String> {
    let _guard = audio.profiles.lock().map_err(|_| "声音配置暂时不可用")?;
    read_profiles(&app)
}
fn read_profiles(app: &AppHandle) -> Result<Vec<Profile>, String> {
    let state = app.state::<crate::AppState>();
    let exists = state.store.root().join(PROFILES_FILE).exists();
    let value: Option<Vec<Profile>> = state.store.read(PROFILES_FILE);
    match value { Some(mut rows) => { if rows.len() > 16 { return Err("声音配置数量异常，原文件已保留".into()); } for row in &mut rows { validate_profile(row)?; } Ok(rows) }, None if exists => Err("声音配置无法读取，原文件已保留".into()), None => Ok(vec![]) }
}
#[tauri::command(async)]
pub fn save_audio_profile(app: AppHandle, audio: State<'_, AudioState>, mut profile: Profile) -> Result<Vec<Profile>, String> {
    validate_profile(&mut profile)?;
    let _guard = audio.profiles.lock().map_err(|_| "声音配置暂时不可用")?;
    let mut profiles = read_profiles(&app)?;
    if let Some(index) = profiles.iter().position(|p| p.name == profile.name) { profiles[index] = profile; }
    else { if profiles.len() >= 16 { return Err("最多保存 16 个声音配置".into()); } profiles.push(profile); }
    app.state::<crate::AppState>().store.write(PROFILES_FILE, &profiles)?;
    Ok(profiles)
}
#[tauri::command(async)]
pub fn delete_audio_profile(app: AppHandle, audio: State<'_, AudioState>, name: String) -> Result<Vec<Profile>, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() { return Err("请指定要删除的声音配置".into()); }
    let _guard = audio.profiles.lock().map_err(|_| "声音配置暂时不可用")?;
    let mut profiles = read_profiles(&app)?;
    let before = profiles.len();
    profiles.retain(|p| p.name != trimmed);
    if profiles.len() == before {
        return Err("未找到对应的声音配置".into());
    }
    app.state::<crate::AppState>().store.write(PROFILES_FILE, &profiles)?;
    Ok(profiles)
}
#[tauri::command]
pub async fn apply_audio_profile(app: AppHandle, audio: State<'_, AudioState>, name: String) -> Result<ApplyResult, String> {
    let profile = {
        let _guard = audio.profiles.lock().map_err(|_| "声音配置暂时不可用")?;
        read_profiles(&app)?.into_iter().find(|p| p.name == name).ok_or("声音配置不存在")?
    };
    let _guard = audio.operations.lock().await;
    run(move || {
        let snapshot = platform::snapshot()?;
        let mut applied = 0; let mut skipped = 0; let mut failed = Vec::new();
        let mut offline_devices = 0usize;
        for setting in profile.settings {
            if !snapshot.devices.iter().any(|d| d.id == setting.device_id) {
                offline_devices += 1;
                skipped += 1;
                continue;
            }
            let matches: Vec<_> = snapshot.sessions.iter().filter(|s| s.app_key.as_deref() == Some(&setting.app_key) && s.device_id == setting.device_id).collect();
            if matches.is_empty() { skipped += 1; continue; }
            for session in matches {
                match platform::update(&session.id, Some(setting.volume), Some(setting.muted)) {
                    Ok(_) => applied += 1,
                    Err(error) => failed.push(format!("{}：{error}", session.name)),
                }
            }
        }
        // 写入后即使刷新失败，也保留已执行的结果，不能把部分操作描述成未执行。
        let mut snapshot = platform::snapshot().unwrap_or_else(|error| Snapshot { devices: vec![], sessions: vec![], warnings: vec![format!("操作后刷新失败：{error}")] });
        if offline_devices > 0 {
            snapshot.warnings.push(format!("预设中有 {offline_devices} 项对应的播放设备当前已断开或未连接"));
        }
        Ok(ApplyResult { applied, skipped, failed, snapshot })
    }).await
}

#[tauri::command]
pub async fn get_system_audio_state(state: State<'_, AudioState>) -> Result<SystemAudioOverview, String> {
    let _guard = state.operations.lock().await;
    run(platform::read_system_audio_overview).await
}

#[tauri::command]
pub async fn set_system_volume(
    state: State<'_, AudioState>,
    volume: Option<f32>,
    muted: Option<bool>,
) -> Result<SystemVolumeFeedback, String> {
    if volume.is_some_and(|v| !v.is_finite() || !(0.0..=100.0).contains(&v)) {
        return Err("音量必须在 0～100 之间".into());
    }
    if volume.is_none() && muted.is_none() {
        return Err("没有指定音量操作".into());
    }
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    let _guard = state.operations.lock().await;
    let (actual_vol, actual_muted) = run(move || platform::set_master_volume(volume, muted)).await?;
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    Ok(SystemVolumeFeedback {
        volume: actual_vol,
        muted: actual_muted,
        source: "island".into(),
    })
}

/// 根据当前音量、静音态与步进值计算目标音量与静音态（上调自动解静音，归零自动静音）。
pub fn compute_stepped_volume(cur_vol: u8, cur_muted: bool, delta: i8) -> (u8, bool) {
    let next_vol = (cur_vol as i16 + delta as i16).clamp(0, 100) as u8;
    let next_muted = if delta > 0 && next_vol > 0 {
        false
    } else if next_vol == 0 {
        true
    } else {
        cur_muted
    };
    (next_vol, next_muted)
}

/// 同步步进默认输出设备系统主音量（供低级键盘钩子消费线程在独立 MTA 内调用）。
pub fn step_master_volume_sync(delta: i8) -> Result<(u8, bool), String> {
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    let result = platform::with_com(|| {
        let (cur_vol, cur_muted) = platform::read_master_volume()?;
        let (next_vol, next_muted) = compute_stepped_volume(cur_vol, cur_muted, delta);
        platform::set_master_volume(Some(next_vol as f32), Some(next_muted))
    });
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    result
}

/// 同步翻转默认输出设备系统静音态（供低级键盘钩子消费线程在独立 MTA 内调用）。
pub fn toggle_master_mute_sync() -> Result<(u8, bool), String> {
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    let result = platform::with_com(|| {
        let (_, muted) = platform::read_master_volume()?;
        platform::set_master_volume(None, Some(!muted))
    });
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    result
}

#[tauri::command]
pub async fn toggle_system_mute(state: State<'_, AudioState>) -> Result<SystemVolumeFeedback, String> {
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    let _guard = state.operations.lock().await;
    let (actual_vol, actual_muted) = run(|| {
        let (_, muted) = platform::read_master_volume()?;
        platform::set_master_volume(None, Some(!muted))
    })
    .await?;
    LAST_SELF_VOLUME_WRITE_MS.store(now_epoch_ms(), Ordering::SeqCst);
    Ok(SystemVolumeFeedback {
        volume: actual_vol,
        muted: actual_muted,
        source: "island".into(),
    })
}

/// 轻量监听 Windows 默认输出设备、系统主音量与静音状态（全原生 COM 回调，静息态 0 次轮询唤醒）。
pub fn start_device_watch(app: AppHandle) {
    #[cfg(windows)]
    {
        let signal = app
            .try_state::<AudioState>()
            .map(|s| s.watch.clone())
            .unwrap_or_default();
        let _ = std::thread::Builder::new()
            .name("audio-device-watch".into())
            .spawn(move || {
                let _: Result<(), String> = platform::with_com(|| {
                    platform::run_event_watch(&app, &signal);
                    Ok(())
                });
            });
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use sha2::{Digest, Sha256};
    use core::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::AtomicU32;
    use windows::{
        core::{GUID, HRESULT, IUnknown, IUnknown_Vtbl, Interface, PCWSTR, PWSTR},
        Win32::{
            Foundation::{CloseHandle, E_NOINTERFACE, E_POINTER, PROPERTYKEY, S_OK},
            Media::Audio::{
                Endpoints::{
                    IAudioEndpointVolume, IAudioEndpointVolumeCallback,
                    IAudioEndpointVolumeCallback_Vtbl, IAudioMeterInformation,
                },
                *,
            },
            System::{
                Com::{
                    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
                    COINIT_MULTITHREADED, STGM_READ,
                    StructuredStorage::{PropVariantClear, PropVariantToStringAlloc},
                },
                Threading::{
                    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                    PROCESS_QUERY_LIMITED_INFORMATION,
                },
            },
        },
    };
    struct ComGuard;
    impl Drop for ComGuard { fn drop(&mut self) { unsafe { CoUninitialize() } } }
    pub fn with_com<T>(job: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|_| "无法初始化 Windows 音频接口")?; }
        let _guard = ComGuard;
        job()
    }
    unsafe fn owned_string(value: PWSTR) -> String {
        if value.is_null() { return String::new(); }
        let text = value.to_string().unwrap_or_default();
        CoTaskMemFree(Some(value.0.cast())); text
    }
    fn process_name(pid: u32) -> Option<String> {
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut path = vec![0u16; 32768]; let mut length = path.len() as u32;
            let result = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut length);
            let _ = CloseHandle(process);
            result.ok()?; Some(String::from_utf16_lossy(&path[..length as usize]))
        }
    }
    unsafe fn device_name(device: &IMMDevice, index: u32) -> String {
        const FRIENDLY: PROPERTYKEY = PROPERTYKEY { fmtid: windows::core::GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0), pid: 14 };
        if let Ok(store) = device.OpenPropertyStore(STGM_READ) {
            if let Ok(mut value) = store.GetValue(&FRIENDLY) {
                let name = PropVariantToStringAlloc(&value).ok().map(|text| owned_string(text));
                let _ = PropVariantClear(&mut value);
                if let Some(name) = name.filter(|name| !name.is_empty()) { return name; }
            }
        }
        format!("播放设备 {}", index + 1)
    }
    struct Entry { info: Session, volume: ISimpleAudioVolume }
    #[derive(Default)]
    struct AudioEnumeration {
        devices: Vec<OutputDevice>,
        entries: Vec<Entry>,
        warnings: Vec<String>,
    }
    fn enumerate() -> Result<AudioEnumeration, String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|_| "Windows 音频服务不可用")?;
            let default_device_id = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .ok()
                .and_then(|dev| dev.GetId().ok().map(|raw| owned_string(raw)));
            let devices = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).map_err(|_| "无法枚举播放设备")?;
            let count = devices.GetCount().map_err(|_| "无法读取播放设备数量")?;
            let mut result = AudioEnumeration::default();
            for index in 0..count {
                let device_result = (|| -> windows::core::Result<()> {
                    let device = devices.Item(index)?;
                    let device_id = owned_string(device.GetId()?);
                    let device_name = device_name(&device, index);
                    let is_default = default_device_id.as_deref() == Some(device_id.as_str());
                    result.devices.push(OutputDevice { id: device_id.clone(), name: device_name.clone(), is_default });
                    let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)?;
                    let sessions = manager.GetSessionEnumerator()?;
                    let mut result_device_entries: Vec<Entry> = Vec::new();
                    let mut system_sounds_idx: Option<usize> = None;
                    for number in 0..sessions.GetCount()? {
                        let session_result = (|| -> windows::core::Result<Option<Entry>> {
                            let control = sessions.GetSession(number)?;
                            let status = control.GetState()?;
                            if status == AudioSessionStateExpired { return Ok(None); }
                            let control2: IAudioSessionControl2 = control.cast()?;
                            let volume: ISimpleAudioVolume = control.cast()?;
                            let instance = owned_string(control2.GetSessionInstanceIdentifier()?);
                            let pid = control2.GetProcessId()?;
                            let system = control2.IsSystemSoundsSession().0 == 0;
                            let path = if system { None } else { process_name(pid) };
                            let display = owned_string(control.GetDisplayName()?);
                            let name = if system { "系统声音".into() } else if !display.is_empty() && !display.starts_with('@') { display } else {
                                path.as_deref().and_then(|p| std::path::Path::new(p).file_stem()).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| format!("应用 PID {pid}"))
                            };
                            let key = if system { Some("system-sounds".into()) } else { path.map(|p| p.to_lowercase()) };
                            let id = format!("{:x}", Sha256::digest(format!("{device_id}\n{instance}")));
                            Ok(Some(Entry { info: Session { id, name, device_id: device_id.clone(), device_name: device_name.clone(), app_key: key, pid,
                                volume: (volume.GetMasterVolume()? * 100.0).round(), muted: volume.GetMute()?.as_bool(), active: status == AudioSessionStateActive }, volume }))
                        })();
                        match session_result {
                            Ok(Some(entry)) => {
                                // 同一输出设备内若出现多条系统声音会话，仅保留更活跃/未静音的一条。
                                if entry.info.app_key.as_deref() == Some("system-sounds") {
                                    if let Some(existing_idx) = system_sounds_idx {
                                        let existing = &result_device_entries[existing_idx].info;
                                        let candidate_better =
                                            (entry.info.active && !existing.active)
                                                || (entry.info.active == existing.active
                                                    && !entry.info.muted
                                                    && existing.muted);
                                        if candidate_better {
                                            result_device_entries[existing_idx] = entry;
                                        }
                                        continue;
                                    }
                                    system_sounds_idx = Some(result_device_entries.len());
                                }
                                result_device_entries.push(entry);
                            }
                            Ok(None) => {},
                            Err(_) => result.warnings.push(format!("{device_name}：部分会话已退出或无法访问")),
                        }
                    }
                    result.entries.extend(result_device_entries);
                    Ok(())
                })();
                if device_result.is_err() { result.warnings.push(format!("播放设备 {} 暂时不可用，请刷新", index + 1)); }
            }
            if count == 0 { result.warnings.push("没有可用的播放设备".into()); }
            result.warnings.sort(); result.warnings.dedup();
            Ok(result)
        }
    }
    pub fn snapshot() -> Result<Snapshot, String> {
        let result = enumerate()?;
        Ok(Snapshot {
            devices: result.devices,
            sessions: result.entries.into_iter().map(|e| e.info).collect(),
            warnings: result.warnings,
        })
    }

    /// 读取默认输出设备系统主音量（0..=100）与静音状态。
    pub fn read_master_volume() -> Result<(u8, bool), String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| "Windows 音频服务不可用")?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|_| "暂无默认播放设备")?;
            let endpoint: IAudioEndpointVolume = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|_| "无法读取主音量接口")?;
            let scalar = endpoint
                .GetMasterVolumeLevelScalar()
                .map_err(|_| "无法读取系统主音量")?;
            let muted = endpoint
                .GetMute()
                .map_err(|_| "无法读取系统静音状态")?
                .as_bool();
            Ok((normalize_volume_scalar(scalar), muted))
        }
    }

    /// 写入默认输出设备系统主音量（0..=100）或静音状态，并返回系统读回值。
    pub fn set_master_volume(volume: Option<f32>, muted: Option<bool>) -> Result<(u8, bool), String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| "Windows 音频服务不可用")?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|_| "暂无默认播放设备")?;
            let endpoint: IAudioEndpointVolume = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|_| "无法访问主音量接口")?;
            if let Some(value) = volume {
                endpoint
                    .SetMasterVolumeLevelScalar((value / 100.0).clamp(0.0, 1.0), std::ptr::null())
                    .map_err(|_| "系统音量设置失败")?;
            }
            if let Some(value) = muted {
                endpoint
                    .SetMute(value, std::ptr::null())
                    .map_err(|_| "系统静音设置失败")?;
            }
            let scalar = endpoint
                .GetMasterVolumeLevelScalar()
                .map_err(|_| "无法读回系统音量")?;
            let actual_muted = endpoint
                .GetMute()
                .map_err(|_| "无法读回系统静音状态")?
                .as_bool();
            Ok((normalize_volume_scalar(scalar), actual_muted))
        }
    }

    /// 轻量读取默认输出设备实时电平峰值（零会话遍历，极低 CPU 开销），判定是否正在发声。
    pub fn read_playback_peak() -> Result<(bool, bool, f32), String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| "Windows 音频服务不可用")?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|_| "暂无默认播放设备")?;
            let muted = device
                .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
                .ok()
                .and_then(|ep| ep.GetMute().ok())
                .map(|m| m.as_bool())
                .unwrap_or(false);
            let peak = device
                .Activate::<IAudioMeterInformation>(CLSCTX_ALL, None)
                .ok()
                .and_then(|meter| meter.GetPeakValue().ok())
                .unwrap_or(0.0);
            let raw_playing = peak.is_finite() && peak > 0.0025;
            Ok((raw_playing, muted, if peak.is_finite() { peak } else { 0.0 }))
        }
    }

    pub fn read_system_audio_overview() -> Result<SystemAudioOverview, String> {
        let (volume, muted) = read_master_volume()?;
        let (playing, _, _) = read_playback_peak().unwrap_or((false, muted, 0.0));
        Ok(SystemAudioOverview {
            volume,
            muted,
            playing,
        })
    }

    /// 手工实现的 Core Audio `IAudioEndpointVolumeCallback` COM 对象：
    /// 回调内仅写入互斥信箱并唤醒 `Condvar`，绝不直接重绑或注销 COM 接口，避免死锁。
    #[repr(C)]
    struct VolumeCallbackCom {
        vtable: &'static IAudioEndpointVolumeCallback_Vtbl,
        ref_count: AtomicU32,
        signal: Arc<AudioWatchSignal>,
    }

    impl VolumeCallbackCom {
        const VTABLE: IAudioEndpointVolumeCallback_Vtbl = IAudioEndpointVolumeCallback_Vtbl {
            base__: IUnknown_Vtbl {
                QueryInterface: Self::query_interface,
                AddRef: Self::add_ref,
                Release: Self::release,
            },
            OnNotify: Self::on_notify,
        };

        fn create(signal: Arc<AudioWatchSignal>) -> IAudioEndpointVolumeCallback {
            let boxed = Box::new(Self {
                vtable: &Self::VTABLE,
                ref_count: AtomicU32::new(1),
                signal,
            });
            let raw = Box::into_raw(boxed) as *mut c_void;
            unsafe { IAudioEndpointVolumeCallback::from_raw(raw) }
        }

        unsafe extern "system" fn query_interface(
            this: *mut c_void,
            iid: *const GUID,
            interface: *mut *mut c_void,
        ) -> HRESULT {
            if interface.is_null() {
                return E_POINTER;
            }
            if iid.is_null() {
                *interface = ptr::null_mut();
                return E_NOINTERFACE;
            }
            let target_iid = *iid;
            if target_iid == IUnknown::IID || target_iid == IAudioEndpointVolumeCallback::IID {
                let obj = &*(this as *const Self);
                obj.ref_count.fetch_add(1, Ordering::Relaxed);
                *interface = this;
                S_OK
            } else {
                *interface = ptr::null_mut();
                E_NOINTERFACE
            }
        }

        unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
            let obj = &*(this as *const Self);
            obj.ref_count.fetch_add(1, Ordering::Relaxed) + 1
        }

        unsafe extern "system" fn release(this: *mut c_void) -> u32 {
            let obj = &*(this as *const Self);
            let prev = obj.ref_count.fetch_sub(1, Ordering::Release);
            if prev == 1 {
                std::sync::atomic::fence(Ordering::Acquire);
                drop(Box::from_raw(this as *mut Self));
            }
            prev.saturating_sub(1)
        }

        unsafe extern "system" fn on_notify(
            this: *mut c_void,
            pnotify: *mut AUDIO_VOLUME_NOTIFICATION_DATA,
        ) -> HRESULT {
            if !pnotify.is_null() {
                let obj = &*(this as *const Self);
                let data = &*pnotify;
                obj.signal
                    .push_volume(normalize_volume_scalar(data.fMasterVolume), data.bMuted.as_bool());
            }
            S_OK
        }
    }

    /// 手工实现的 Core Audio `IMMNotificationClient` COM 对象：
    /// 监听默认输出设备切换与设备热插拔，通知监听线程即时发事件并重绑端点。
    #[repr(C)]
    struct NotificationClientCom {
        vtable: &'static IMMNotificationClient_Vtbl,
        ref_count: AtomicU32,
        signal: Arc<AudioWatchSignal>,
    }

    impl NotificationClientCom {
        const VTABLE: IMMNotificationClient_Vtbl = IMMNotificationClient_Vtbl {
            base__: IUnknown_Vtbl {
                QueryInterface: Self::query_interface,
                AddRef: Self::add_ref,
                Release: Self::release,
            },
            OnDeviceStateChanged: Self::on_device_state_changed,
            OnDeviceAdded: Self::on_device_added,
            OnDeviceRemoved: Self::on_device_removed,
            OnDefaultDeviceChanged: Self::on_default_device_changed,
            OnPropertyValueChanged: Self::on_property_value_changed,
        };

        fn create(signal: Arc<AudioWatchSignal>) -> IMMNotificationClient {
            let boxed = Box::new(Self {
                vtable: &Self::VTABLE,
                ref_count: AtomicU32::new(1),
                signal,
            });
            let raw = Box::into_raw(boxed) as *mut c_void;
            unsafe { IMMNotificationClient::from_raw(raw) }
        }

        unsafe extern "system" fn query_interface(
            this: *mut c_void,
            iid: *const GUID,
            interface: *mut *mut c_void,
        ) -> HRESULT {
            if interface.is_null() {
                return E_POINTER;
            }
            if iid.is_null() {
                *interface = ptr::null_mut();
                return E_NOINTERFACE;
            }
            let target_iid = *iid;
            if target_iid == IUnknown::IID || target_iid == IMMNotificationClient::IID {
                let obj = &*(this as *const Self);
                obj.ref_count.fetch_add(1, Ordering::Relaxed);
                *interface = this;
                S_OK
            } else {
                *interface = ptr::null_mut();
                E_NOINTERFACE
            }
        }

        unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
            let obj = &*(this as *const Self);
            obj.ref_count.fetch_add(1, Ordering::Relaxed) + 1
        }

        unsafe extern "system" fn release(this: *mut c_void) -> u32 {
            let obj = &*(this as *const Self);
            let prev = obj.ref_count.fetch_sub(1, Ordering::Release);
            if prev == 1 {
                std::sync::atomic::fence(Ordering::Acquire);
                drop(Box::from_raw(this as *mut Self));
            }
            prev.saturating_sub(1)
        }

        unsafe extern "system" fn on_device_state_changed(
            this: *mut c_void,
            _pwstrdeviceid: PCWSTR,
            _dwnewstate: DEVICE_STATE,
        ) -> HRESULT {
            let obj = &*(this as *const Self);
            obj.signal.push_device_change(true);
            S_OK
        }

        unsafe extern "system" fn on_device_added(
            this: *mut c_void,
            _pwstrdeviceid: PCWSTR,
        ) -> HRESULT {
            let obj = &*(this as *const Self);
            obj.signal.push_device_change(false);
            S_OK
        }

        unsafe extern "system" fn on_device_removed(
            this: *mut c_void,
            _pwstrdeviceid: PCWSTR,
        ) -> HRESULT {
            let obj = &*(this as *const Self);
            obj.signal.push_device_change(true);
            S_OK
        }

        unsafe extern "system" fn on_default_device_changed(
            this: *mut c_void,
            flow: EDataFlow,
            role: ERole,
            _pwstrdefaultdeviceid: PCWSTR,
        ) -> HRESULT {
            if flow == eRender {
                let obj = &*(this as *const Self);
                obj.signal.push_device_change(role == eConsole);
            }
            S_OK
        }

        unsafe extern "system" fn on_property_value_changed(
            _this: *mut c_void,
            _pwstrdeviceid: PCWSTR,
            _key: PROPERTYKEY,
        ) -> HRESULT {
            S_OK
        }
    }

    unsafe fn unbind_endpoint(
        bound: &mut Option<(IMMDevice, IAudioEndpointVolume)>,
        vol_cb: &IAudioEndpointVolumeCallback,
    ) {
        if let Some((_device, endpoint)) = bound.take() {
            let _ = endpoint.UnregisterControlChangeNotify(vol_cb);
        }
    }

    unsafe fn bind_default_endpoint(
        enumerator: &IMMDeviceEnumerator,
        vol_cb: &IAudioEndpointVolumeCallback,
    ) -> Option<(IMMDevice, IAudioEndpointVolume, (u8, bool))> {
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let endpoint: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None).ok()?;
        let scalar = endpoint.GetMasterVolumeLevelScalar().ok()?;
        let muted = endpoint.GetMute().ok()?.as_bool();
        endpoint.RegisterControlChangeNotify(vol_cb).ok()?;
        Some((device, endpoint, (normalize_volume_scalar(scalar), muted)))
    }

    /// 在单一 MTA 线程内持久化持有 `IMMDeviceEnumerator` 与默认端点 `IAudioEndpointVolume`，
    /// 通过原生回调驱动音量、静音与设备变化通知；静息期完全阻塞在 `Condvar` 上（0 轮询）。
    pub fn run_event_watch(app: &AppHandle, signal: &Arc<AudioWatchSignal>) {
        let Some(state) = app.try_state::<crate::AppState>() else {
            return;
        };
        let vol_cb = VolumeCallbackCom::create(signal.clone());
        let notif_cb = NotificationClientCom::create(signal.clone());
        let mut enumerator: Option<IMMDeviceEnumerator> = None;
        let mut bound: Option<(IMMDevice, IAudioEndpointVolume)> = None;
        let mut last_vol: Option<(u8, bool)> = None;
        let mut last_muted: Option<bool> = None;

        while state.running.load(Ordering::Relaxed) {
            if enumerator.is_none() {
                let created = unsafe {
                    CoCreateInstance::<_, IMMDeviceEnumerator>(
                        &MMDeviceEnumerator,
                        None,
                        CLSCTX_ALL,
                    )
                };
                match created {
                    Ok(en) => {
                        if let Err(err) =
                            unsafe { en.RegisterEndpointNotificationCallback(&notif_cb) }
                        {
                            crate::log_warn!("注册音频设备变更回调失败：{err}");
                            let batch = signal.wait_retry(Duration::from_secs(10));
                            if batch.shutdown {
                                break;
                            }
                            continue;
                        }
                        if let Some((dev, ep, initial)) =
                            unsafe { bind_default_endpoint(&en, &vol_cb) }
                        {
                            last_vol = Some(initial);
                            last_muted = Some(initial.1);
                            bound = Some((dev, ep));
                        }
                        enumerator = Some(en);
                    }
                    Err(err) => {
                        crate::log_warn!("初始化 Windows 音频枚举器失败，将在 10 秒后重试：{err}");
                        let batch = signal.wait_retry(Duration::from_secs(10));
                        if batch.shutdown {
                            break;
                        }
                        continue;
                    }
                }
            }

            let batch = signal.wait_next();
            if batch.shutdown || !state.running.load(Ordering::Relaxed) {
                break;
            }

            if batch.devices_changed {
                let _ = app.emit_to(crate::windows::BAR, AUDIO_DEVICES_CHANGED_EVENT, ());
                if batch.rebind_endpoint || bound.is_none() {
                    unsafe { unbind_endpoint(&mut bound, &vol_cb) };
                    if let Some(ref en) = enumerator {
                        match unsafe { bind_default_endpoint(en, &vol_cb) } {
                            Some((dev, ep, initial)) => {
                                let prev_muted = last_muted;
                                last_vol = Some(initial);
                                last_muted = Some(initial.1);
                                bound = Some((dev, ep));
                                if prev_muted.is_some_and(|m| m != initial.1) {
                                    let _ = app.emit_to(
                                        crate::windows::BAR,
                                        AUDIO_PLAYBACK_STATE_EVENT,
                                        AudioPlaybackState {
                                            playing: false,
                                            muted: initial.1,
                                            peak: 0.0,
                                        },
                                    );
                                }
                            }
                            None => {
                                // 默认设备暂不可用（如全部拔出或 AUDCLNT_E_DEVICE_INVALIDATED），
                                // 保持未绑定状态静默等待下一次设备插入/变更回调。
                                last_vol = None;
                            }
                        }
                    }
                }
            }

            if let Some(next_vol) = batch.pending_volume {
                let now_ms = now_epoch_ms();
                let last_self = LAST_SELF_VOLUME_WRITE_MS.load(Ordering::SeqCst);
                let decision =
                    decide_volume_notifications(last_vol, last_muted, next_vol, now_ms, last_self);
                if decision.emit_feedback {
                    let _ = app.emit_to(
                        crate::windows::BAR,
                        VOLUME_FEEDBACK_EVENT,
                        SystemVolumeFeedback {
                            volume: next_vol.0,
                            muted: next_vol.1,
                            source: "external".into(),
                        },
                    );
                }
                if decision.emit_playback_mute {
                    let _ = app.emit_to(
                        crate::windows::BAR,
                        AUDIO_PLAYBACK_STATE_EVENT,
                        AudioPlaybackState {
                            playing: false,
                            muted: next_vol.1,
                            peak: 0.0,
                        },
                    );
                }
                last_vol = Some(next_vol);
                last_muted = Some(next_vol.1);
            }
        }

        // 在 ComGuard 执行 CoUninitialize 之前必须先注销回调并释放全部 COM 接口。
        unsafe {
            unbind_endpoint(&mut bound, &vol_cb);
            if let Some(en) = enumerator.take() {
                let _ = en.UnregisterEndpointNotificationCallback(&notif_cb);
            }
        }
        drop(vol_cb);
        drop(notif_cb);
    }
    pub fn update(id: &str, volume: Option<f32>, muted: Option<bool>) -> Result<Session, String> {
        let entry = enumerate()?.entries.into_iter().find(|e| e.info.id == id);
        let mut entry = entry.ok_or("会话已退出或设备已变化，请刷新")?;
        unsafe {
            if let Some(value) = volume { entry.volume.SetMasterVolume(value / 100.0, std::ptr::null()).map_err(|_| "音量设置失败，请刷新实际状态")?; }
            if let Some(value) = muted { entry.volume.SetMute(value, std::ptr::null()).map_err(|_| "静音设置失败；音量可能已更新，请刷新")?; }
            entry.info.volume = (entry.volume.GetMasterVolume().map_err(|_| "设置后无法读回音量，请刷新")? * 100.0).round();
            entry.info.muted = entry.volume.GetMute().map_err(|_| "设置后无法读回静音状态，请刷新")?.as_bool();
            if volume.is_some_and(|v| (v - entry.info.volume).abs() > 1.0) || muted.is_some_and(|m| m != entry.info.muted) { return Err("系统读回值与请求不同，可能被其他应用修改，请刷新".into()); }
        }
        Ok(entry.info)
    }

    /// 通过 Windows COM `IPolicyConfig::SetDefaultEndpoint` 切换系统默认音频播放设备（同时覆盖控制台/多媒体/通信三角色）。
    pub fn set_default_device(device_id: &str) -> Result<Snapshot, String> {
        use core::ffi::c_void;
        use windows::core::{GUID, HRESULT};

        // 先校验目标设备确实处于当前活动的播放端点列表
        let before = enumerate()?;
        if !before.devices.iter().any(|d| d.id == device_id) {
            return Err("目标播放设备已断开或不可用，请刷新列表".into());
        }

        // CLSID_CPolicyConfigClient: {870AF99C-171D-4F9E-AF0D-E63DF40C2BC9}
        const CLSID_POLICY_CONFIG_CLIENT: GUID =
            GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
        // IID_IPolicyConfig (Win7/10/11): {F8679F50-850A-41CF-9C72-430F290290C8}
        const IID_POLICY_CONFIG: GUID =
            GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);
        // IID_IPolicyConfigVista (兼容回退): {568B9108-44BF-40B4-9006-86AFE5B5A620}
        const IID_POLICY_CONFIG_VISTA: GUID =
            GUID::from_u128(0x568b9108_44bf_40b4_9006_86afe5b5a620);

        #[link(name = "ole32")]
        extern "system" {
            #[link_name = "CoCreateInstance"]
            fn ole32_co_create_instance(
                rclsid: *const GUID,
                punk_outer: *mut c_void,
                dw_cls_context: u32,
                riid: *const GUID,
                ppv: *mut *mut c_void,
            ) -> i32;
        }

        let wide_id: Vec<u16> = device_id.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let mut raw_ptr: *mut c_void = core::ptr::null_mut();
            let mut hr = ole32_co_create_instance(
                &CLSID_POLICY_CONFIG_CLIENT,
                core::ptr::null_mut(),
                CLSCTX_ALL.0,
                &IID_POLICY_CONFIG,
                &mut raw_ptr,
            );
            if hr < 0 || raw_ptr.is_null() {
                raw_ptr = core::ptr::null_mut();
                hr = ole32_co_create_instance(
                    &CLSID_POLICY_CONFIG_CLIENT,
                    core::ptr::null_mut(),
                    CLSCTX_ALL.0,
                    &IID_POLICY_CONFIG_VISTA,
                    &mut raw_ptr,
                );
            }
            if hr < 0 || raw_ptr.is_null() {
                return Err("当前系统不支持快速切换默认播放设备".into());
            }

            // COM 虚表布局：slot 2 = IUnknown::Release，slot 13 = IPolicyConfig::SetDefaultEndpoint(PCWSTR, ERole)
            let vtable = *(raw_ptr as *const *const *const c_void);
            let release: unsafe extern "system" fn(*mut c_void) -> u32 =
                core::mem::transmute(*vtable.add(2));
            let set_default: unsafe extern "system" fn(*mut c_void, *const u16, u32) -> HRESULT =
                core::mem::transmute(*vtable.add(13));

            let mut failed_role = false;
            for role in [0u32, 1u32, 2u32] {
                if set_default(raw_ptr, wide_id.as_ptr(), role).is_err() {
                    failed_role = true;
                }
            }
            release(raw_ptr);

            if failed_role {
                let after = snapshot()?;
                if after.devices.iter().any(|d| d.id == device_id && d.is_default) {
                    return Ok(after);
                }
                return Err("切换系统默认音频输出设备失败，请重试".into());
            }
        }
        snapshot()
    }
}
#[cfg(not(windows))]
mod platform {
    use super::*;
    pub fn with_com<T>(job: impl FnOnce() -> Result<T, String>) -> Result<T, String> { job() }
    pub fn snapshot() -> Result<Snapshot, String> { Err("当前系统不支持 Windows 应用声音调节".into()) }
    pub fn update(_: &str, _: Option<f32>, _: Option<bool>) -> Result<Session, String> { Err("当前系统不支持 Windows 应用声音调节".into()) }
    pub fn set_default_device(_: &str) -> Result<Snapshot, String> { Err("当前系统不支持 Windows 音频设备切换".into()) }
    pub fn read_master_volume() -> Result<(u8, bool), String> { Err("当前系统不支持系统音量读取".into()) }
    pub fn set_master_volume(_: Option<f32>, _: Option<bool>) -> Result<(u8, bool), String> { Err("当前系统不支持系统音量调节".into()) }
    pub fn read_playback_peak() -> Result<(bool, bool, f32), String> { Ok((false, false, 0.0)) }
    pub fn read_system_audio_overview() -> Result<SystemAudioOverview, String> { Err("当前系统不支持系统音频概览".into()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "手动运行的只读 Windows 会话检查，不设置音量"]
    fn read_only_windows_sessions() {
        let snapshot = platform::with_com(platform::snapshot).expect("读取 Windows 会话");
        for session in &snapshot.sessions { assert!((0.0..=100.0).contains(&session.volume)); assert!(!session.id.is_empty()); }
        for dev in &snapshot.devices {
            println!("播放设备：{} [default={}] ({})", dev.name, dev.is_default, dev.id);
        }
        println!("实际设备 {}，会话 {}，设备提示 {}；没有执行音量或静音写入", snapshot.devices.len(), snapshot.sessions.len(), snapshot.warnings.len());
    }
    fn profile() -> Profile { Profile { name: " 开会 ".into(), settings: vec![Setting { app_key: "meeting.exe".into(), device_id: "speakers".into(), volume: 65.0, muted: false }] } }
    #[test] fn profile_bounds_and_identity() {
        let mut p = profile(); assert!(validate_profile(&mut p).is_ok()); assert_eq!(p.name, "开会");
        p.settings[0].volume = f32::NAN; assert!(validate_profile(&mut p).is_err());
        p.settings[0].volume = 101.0; assert!(validate_profile(&mut p).is_err());
        p.settings[0].volume = 0.0; assert!(validate_profile(&mut p).is_ok());
        p.settings.push(p.settings[0].clone()); assert!(validate_profile(&mut p).is_err());
        p.settings[1].device_id = "headphones".into(); assert!(validate_profile(&mut p).is_ok());
        p.settings[1].app_key.clear(); assert!(validate_profile(&mut p).is_err());
    }

    #[test]
    fn volume_scalar_and_change_detection() {
        assert_eq!(normalize_volume_scalar(0.0), 0);
        assert_eq!(normalize_volume_scalar(0.644), 64);
        assert_eq!(normalize_volume_scalar(1.0), 100);
        assert_eq!(normalize_volume_scalar(1.5), 100);
        assert_eq!(normalize_volume_scalar(-0.2), 0);
        assert_eq!(normalize_volume_scalar(f32::NAN), 0);

        // 首帧采样不误报外部音量弹窗
        assert!(!should_emit_volume_change(None, (64, false)));
        assert!(!should_emit_volume_change(Some((64, false)), (64, false)));
        assert!(should_emit_volume_change(Some((64, false)), (68, false)));
        assert!(should_emit_volume_change(Some((64, false)), (64, true)));
    }

    #[test]
    fn playback_hold_window_prevents_jitter() {
        let (playing, hold) = resolve_playback_playing(true, None, 10_000);
        assert!(playing);
        assert_eq!(hold, Some(10_000 + PLAYBACK_PAUSE_HOLD_MS));

        // 暂停后 1.2s 仍保持声波可见，避免切歌闪烁
        let (playing_mid, hold_mid) = resolve_playback_playing(false, hold, 11_200);
        assert!(playing_mid);
        assert_eq!(hold_mid, hold);

        // 超过 2.5s 后平滑收起
        let (playing_after, hold_after) =
            resolve_playback_playing(false, hold_mid, 10_000 + PLAYBACK_PAUSE_HOLD_MS);
        assert!(!playing_after);
        assert_eq!(hold_after, None);
    }

    #[test]
    fn volume_callback_decision_respects_self_suppress_and_mute_sync() {
        // 首帧基线不误弹窗，也不误发静音变化
        let init = decide_volume_notifications(None, None, (50, false), 10_000, 0);
        assert!(!init.emit_feedback);
        assert!(!init.emit_playback_mute);

        // 外部快捷键调音量：超出自写静默窗口时发出回执
        let ext = decide_volume_notifications(
            Some((50, false)),
            Some(false),
            (58, false),
            10_000,
            9_000,
        );
        assert!(ext.emit_feedback);
        assert!(!ext.emit_playback_mute);

        // 自身写入静音后的静默窗口内：抑制外部回执弹窗，但仍同步最新静音态
        let self_mute = decide_volume_notifications(
            Some((58, false)),
            Some(false),
            (58, true),
            10_200,
            10_000,
        );
        assert!(!self_mute.emit_feedback);
        assert!(self_mute.emit_playback_mute);
    }

    #[test]
    fn watch_signal_coalesces_events_and_wakes_immediately_on_shutdown() {
        let signal = Arc::new(AudioWatchSignal::default());
        signal.push_volume(30, false);
        signal.push_volume(42, true);
        signal.push_device_change(false);
        signal.push_device_change(true);

        let batch = signal.wait_next();
        assert_eq!(batch.pending_volume, Some((42, true)));
        assert!(batch.devices_changed);
        assert!(batch.rebind_endpoint);
        assert!(!batch.shutdown);

        let worker_sig = signal.clone();
        let handle = std::thread::spawn(move || worker_sig.wait_next());
        std::thread::sleep(Duration::from_millis(20));
        signal.shutdown();
        let exit_batch = handle.join().expect("音频信号线程应立即退出");
        assert!(exit_batch.shutdown);
    }

    #[test]
    fn compute_stepped_volume_clamps_and_handles_mute() {
        assert_eq!(compute_stepped_volume(50, false, 2), (52, false));
        assert_eq!(compute_stepped_volume(50, false, -2), (48, false));
        assert_eq!(compute_stepped_volume(99, false, 2), (100, false));
        assert_eq!(compute_stepped_volume(1, false, -2), (0, true));
        assert_eq!(compute_stepped_volume(0, true, 2), (2, false));
        assert_eq!(compute_stepped_volume(30, true, 2), (32, false));
        assert_eq!(compute_stepped_volume(30, true, -2), (28, true));
        assert_eq!(compute_stepped_volume(0, true, -2), (0, true));
    }
}
