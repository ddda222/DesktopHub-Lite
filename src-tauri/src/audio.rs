//! 应用播放会话控制。所有 COM 接口只在创建它们的 MTA 线程内使用，不记录进程路径或会话内容。
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const PROFILES_FILE: &str = "audio-profiles.json";
pub const AUDIO_DEVICES_CHANGED_EVENT: &str = "audio-devices-changed";
pub const VOLUME_FEEDBACK_EVENT: &str = "island-volume-feedback";
pub const AUDIO_PLAYBACK_STATE_EVENT: &str = "island-audio-playback";
/// 播放停止后的余韵保持时长（毫秒），避免歌单切歌瞬间左侧声波小圆岛频繁抖动抽缩。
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
#[derive(Default)]
pub struct AudioState {
    operations: tokio::sync::Mutex<()>,
    profiles: Mutex<()>,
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
#[tauri::command]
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
#[tauri::command]
pub fn save_audio_profile(app: AppHandle, audio: State<'_, AudioState>, mut profile: Profile) -> Result<Vec<Profile>, String> {
    validate_profile(&mut profile)?;
    let _guard = audio.profiles.lock().map_err(|_| "声音配置暂时不可用")?;
    let mut profiles = read_profiles(&app)?;
    if let Some(index) = profiles.iter().position(|p| p.name == profile.name) { profiles[index] = profile; }
    else { if profiles.len() >= 16 { return Err("最多保存 16 个声音配置".into()); } profiles.push(profile); }
    app.state::<crate::AppState>().store.write(PROFILES_FILE, &profiles)?;
    Ok(profiles)
}
#[tauri::command]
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

/// 轻量监测 Windows 默认输出设备、主音量变化与活跃音频播放态，按需推送给灵动岛与调音台。
pub fn start_device_watch(app: AppHandle) {
    #[cfg(windows)]
    {
        let _ = std::thread::Builder::new()
            .name("audio-device-watch".into())
            .spawn(move || {
                let state = app.state::<crate::AppState>();
                let _: Result<(), String> = platform::with_com(|| {
                    let mut last_sig: Option<String> = None;
                    let mut last_vol: Option<(u8, bool)> = None;
                    let mut last_playback: Option<(bool, bool)> = None;
                    let mut playback_hold_until: Option<u64> = None;
                    let mut tick: u64 = 0;

                    while state.running.load(std::sync::atomic::Ordering::Relaxed) {
                        let now_ms = now_epoch_ms();

                        // 1. 每 ~180ms 极轻读取主音量/静音，外部快捷键调节时即时触发胶囊横向音量条回执
                        if let Ok(cur_vol) = platform::read_master_volume() {
                            if should_emit_volume_change(last_vol, cur_vol) {
                                let last_self = LAST_SELF_VOLUME_WRITE_MS.load(Ordering::SeqCst);
                                if now_ms.saturating_sub(last_self) > SELF_VOLUME_SUPPRESS_MS {
                                    let _ = app.emit_to(
                                        crate::windows::BAR,
                                        VOLUME_FEEDBACK_EVENT,
                                        SystemVolumeFeedback {
                                            volume: cur_vol.0,
                                            muted: cur_vol.1,
                                            source: "external".into(),
                                        },
                                    );
                                }
                            }
                            last_vol = Some(cur_vol);
                        }

                        // 2. 每 ~360ms 轻量读取默认端点电平峰值，判断当前是否正在播放音频（暂停后 2.5s 余韵吸回）
                        if tick % 2 == 0 {
                            if let Ok((raw_playing, muted, peak)) = platform::read_playback_peak() {
                                let (effective_playing, next_hold) =
                                    resolve_playback_playing(raw_playing, playback_hold_until, now_ms);
                                playback_hold_until = next_hold;
                                let next_pair = (effective_playing, muted);
                                if last_playback != Some(next_pair) {
                                    last_playback = Some(next_pair);
                                    let _ = app.emit_to(
                                        crate::windows::BAR,
                                        AUDIO_PLAYBACK_STATE_EVENT,
                                        AudioPlaybackState {
                                            playing: effective_playing,
                                            muted,
                                            peak,
                                        },
                                    );
                                }
                            }
                        }

                        // 3. 每 ~1.8s 检视默认输出设备热插拔变化
                        if tick % 10 == 0 {
                            if let Ok(sig) = platform::device_signature() {
                                if let Some(ref prev) = last_sig {
                                    if prev != &sig {
                                        let _ = app.emit(AUDIO_DEVICES_CHANGED_EVENT, ());
                                    }
                                }
                                last_sig = Some(sig);
                            }
                        }

                        tick = tick.wrapping_add(1);
                        std::thread::sleep(std::time::Duration::from_millis(180));
                    }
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
    use windows::{core::{Interface, PWSTR}, Win32::{
        Foundation::{CloseHandle, PROPERTYKEY},
        Media::Audio::{Endpoints::{IAudioEndpointVolume, IAudioMeterInformation}, *},
        System::{Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ, StructuredStorage::{PropVariantClear, PropVariantToStringAlloc}}, Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_NAME_WIN32}},
    }};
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
                            Ok(Some(entry)) => result.entries.push(entry),
                            Ok(None) => {},
                            Err(_) => result.warnings.push(format!("{device_name}：部分会话已退出或无法访问")),
                        }
                    }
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

    /// 轻量读取当前默认播放设备与活跃设备集合指纹（不激活会话管理器，极低开销）。
    pub fn device_signature() -> Result<String, String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| "Windows 音频服务不可用")?;
            let default_id = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .ok()
                .and_then(|dev| dev.GetId().ok().map(|raw| owned_string(raw)))
                .unwrap_or_default();
            let devices = enumerator
                .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
                .map_err(|_| "无法枚举播放设备")?;
            let count = devices.GetCount().unwrap_or(0);
            let mut ids = Vec::with_capacity(count as usize);
            for index in 0..count {
                if let Ok(dev) = devices.Item(index) {
                    if let Ok(raw) = dev.GetId() {
                        ids.push(owned_string(raw));
                    }
                }
            }
            ids.sort();
            Ok(format!("{default_id}|{}", ids.join(",")))
        }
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
}
