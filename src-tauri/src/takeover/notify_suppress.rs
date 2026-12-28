//! Windows 11 系统通知独占（抑制右下角原生 Toast 横幅，同时保留通知正常入库）。
//!
//! 实证结论（Windows 11 Build 26200.0，2026-12-28 实测）：
//! - `HKCU\Software\Microsoft\Windows\CurrentVersion\PushNotifications\ToastEnabled` 由 `wpncore.dll`
//!   读取，设为 `0` 会连带阻断 WPN 接收/入库，导致 `UserNotificationListener` 与 `wpndatabase.db`
//!   均收不到新通知，**严禁修改该键**；
//! - `CLSID_QuietHoursSettings`（`{f53321fa-34f8-4b7f-b9a3-361877cb94cf}`, `CLSCTX_LOCAL_SERVER`,
//!   宿主 `WpnUserService`）+ `IID_IQuietHoursSettings`（`{6bff4732-81ec-4ffb-ae67-b6c1bc29631f}`,
//!   直接继承 `IUnknown`）免管理员权限激活成功：
//!   - slot 3 `get_UserSelectedProfile` 读取返回 `S_OK`，原值 `Microsoft.QuietHoursProfile.Unrestricted`；
//!   - slot 4 `put_UserSelectedProfile("Microsoft.QuietHoursProfile.AlarmsOnly")` 返回 `S_OK`，
//!     读回立刻生效并在 ~250ms 内同步落入 CloudStore `windows.data.donotdisturb.quiethourssettings`；
//!   - 写回原值同样返回 `S_OK` 并 100% 精确还原；
//!   - 专注/勿扰模式下系统只抑制桌面 Toast 横幅弹出，第三方通知依然正常入库 `wpndatabase.db`
//!     且可被 `UserNotificationListener` 读取。
//! - COM 不可用时仅降级至 `Notifications\Settings\NOC_GLOBAL_SETTING_TOASTS_ENABLED = 0` 并广播
//!   `WM_SETTINGCHANGE`，仍绝不触碰 `PushNotifications\ToastEnabled`。

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use super::guard::{load_backup, remove_backup, save_backup_atomic, OsTakeoverBackup, RegistryDwordBackup};

pub const METHOD_QUIET_HOURS_COM: &str = "quiet_hours_com";
pub const METHOD_REGISTRY_NOC: &str = "registry_noc";
pub const PROFILE_UNRESTRICTED: &str = "Microsoft.QuietHoursProfile.Unrestricted";
pub const PROFILE_ALARMS_ONLY: &str = "Microsoft.QuietHoursProfile.AlarmsOnly";

static NOTIFICATIONS_SUPPRESSED: AtomicBool = AtomicBool::new(false);
static MASK_SYSTEM_DND_FOR_UI: AtomicBool = AtomicBool::new(false);

/// 当前是否由本程序主动开启了系统通知横幅静默。
pub fn is_suppressed() -> bool {
    NOTIFICATIONS_SUPPRESSED.load(Ordering::Relaxed)
}

/// 通知中心读取系统勿扰时是否应屏蔽由本程序引发的静默状态（若用户原本就开了勿扰则绝不屏蔽）。
pub fn should_mask_system_dnd() -> bool {
    MASK_SYSTEM_DND_FOR_UI.load(Ordering::Relaxed)
}

/// 根据开启通知独占前读取到的原始 QuietHours 配置判定是否需要在 UI 层屏蔽勿扰提示。
pub fn should_mask_dnd_for_original_profile(orig: Option<&str>) -> bool {
    match orig.map(str::trim).filter(|s| !s.is_empty()) {
        None => true,
        Some(name) => name.eq_ignore_ascii_case(PROFILE_UNRESTRICTED),
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use core::ffi::c_void;
    use windows::core::{GUID, HRESULT, HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegGetValueW, RegSetValueExW, HKEY,
        HKEY_CURRENT_USER, KEY_SET_VALUE, REG_DWORD, REG_OPTION_NON_VOLATILE, RRF_RT_REG_DWORD,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    const CLSID_QUIET_HOURS_SETTINGS: GUID =
        GUID::from_u128(0xf53321fa_34f8_4b7f_b9a3_361877cb94cf);
    const IID_IQUIET_HOURS_SETTINGS: GUID =
        GUID::from_u128(0x6bff4732_81ec_4ffb_ae67_b6c1bc29631f);
    const NOC_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings";
    const NOC_VALUE_NAME: &str = "NOC_GLOBAL_SETTING_TOASTS_ENABLED";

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

    struct MtaGuard {
        owned: bool,
    }

    impl MtaGuard {
        fn new() -> Self {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            Self { owned: hr.is_ok() }
        }
    }

    impl Drop for MtaGuard {
        fn drop(&mut self) {
            if self.owned {
                unsafe { CoUninitialize() };
            }
        }
    }

    unsafe fn with_quiet_hours_settings<T>(
        job: impl FnOnce(*mut c_void, *const *const c_void) -> Result<T, String>,
    ) -> Result<T, String> {
        let _com = MtaGuard::new();
        let mut raw_ptr: *mut c_void = core::ptr::null_mut();
        let hr = ole32_co_create_instance(
            &CLSID_QUIET_HOURS_SETTINGS,
            core::ptr::null_mut(),
            CLSCTX_LOCAL_SERVER.0,
            &IID_IQUIET_HOURS_SETTINGS,
            &mut raw_ptr,
        );
        if hr < 0 || raw_ptr.is_null() {
            return Err(format!("激活系统专注设置接口失败（0x{:08X}）", hr as u32));
        }
        let vtable = *(raw_ptr as *const *const *const c_void);
        let result = job(raw_ptr, vtable);
        let release: unsafe extern "system" fn(*mut c_void) -> u32 =
            core::mem::transmute(*vtable.add(2));
        release(raw_ptr);
        result
    }

    pub fn get_quiet_hours_profile() -> Result<String, String> {
        unsafe {
            with_quiet_hours_settings(|raw, vtable| {
                // 虚表布局（直接继承 IUnknown）：slot 3 = get_UserSelectedProfile(LPWSTR*)
                let getter: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT =
                    core::mem::transmute(*vtable.add(3));
                let mut out_ptr = PWSTR::null();
                let hr = getter(raw, &mut out_ptr);
                if hr.is_err() || out_ptr.is_null() {
                    return Err(format!("读取当前系统勿扰配置失败（0x{:08X}）", hr.0 as u32));
                }
                let text = out_ptr.to_string().unwrap_or_default();
                CoTaskMemFree(Some(out_ptr.0.cast()));
                Ok(text)
            })
        }
    }

    pub fn set_quiet_hours_profile(profile: &str) -> Result<(), String> {
        let wide: Vec<u16> = profile.encode_utf16().chain(core::iter::once(0)).collect();
        unsafe {
            with_quiet_hours_settings(|raw, vtable| {
                // slot 4 = put_UserSelectedProfile(LPCWSTR)
                let setter: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT =
                    core::mem::transmute(*vtable.add(4));
                let hr = setter(raw, PCWSTR(wide.as_ptr()));
                if hr.is_err() {
                    return Err(format!("设置系统勿扰配置失败（0x{:08X}）", hr.0 as u32));
                }
                Ok(())
            })
        }
    }

    pub fn read_noc_toasts_enabled() -> RegistryDwordBackup {
        let mut data: u32 = 0;
        let mut len: u32 = 4;
        let sub = HSTRING::from(NOC_SUBKEY);
        let val = HSTRING::from(NOC_VALUE_NAME);
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &sub,
                &val,
                RRF_RT_REG_DWORD,
                None,
                Some(&mut data as *mut u32 as *mut c_void),
                Some(&mut len),
            )
        };
        if status.0 == 0 && len >= 4 {
            RegistryDwordBackup {
                existed: true,
                value: Some(data),
            }
        } else {
            RegistryDwordBackup {
                existed: false,
                value: None,
            }
        }
    }

    fn broadcast_setting_change() {
        let area: Vec<u16> = "Notifications\0".encode_utf16().collect();
        unsafe {
            let _ = SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                WPARAM(0),
                LPARAM(area.as_ptr() as isize),
                SMTO_ABORTIFHUNG,
                1000,
                None,
            );
        }
        let _ = HWND(core::ptr::null_mut());
    }

    pub fn write_noc_toasts_enabled(value: u32) -> Result<(), String> {
        let sub = HSTRING::from(NOC_SUBKEY);
        let val = HSTRING::from(NOC_VALUE_NAME);
        let mut key = HKEY::default();
        let open_err = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &sub,
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut key,
                None,
            )
        };
        if open_err.0 != 0 {
            return Err(format!("打开通知注册表键失败（错误码 {}）", open_err.0));
        }
        let bytes = value.to_le_bytes();
        let set_err = unsafe { RegSetValueExW(key, &val, None, REG_DWORD, Some(&bytes)) };
        unsafe {
            let _ = RegCloseKey(key);
        }
        if set_err.0 != 0 {
            return Err(format!("写入通知注册表值失败（错误码 {}）", set_err.0));
        }
        broadcast_setting_change();
        Ok(())
    }

    pub fn delete_noc_toasts_enabled() -> Result<(), String> {
        let sub = HSTRING::from(NOC_SUBKEY);
        let val = HSTRING::from(NOC_VALUE_NAME);
        let mut key = HKEY::default();
        let open_err = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &sub,
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut key,
                None,
            )
        };
        if open_err.0 != 0 {
            return Err(format!("打开通知注册表键失败（错误码 {}）", open_err.0));
        }
        let del_err = unsafe { RegDeleteValueW(key, &val) };
        unsafe {
            let _ = RegCloseKey(key);
        }
        // ERROR_FILE_NOT_FOUND(2) 视为已还原。
        if del_err.0 != 0 && del_err.0 != 2 {
            return Err(format!("删除通知注册表值失败（错误码 {}）", del_err.0));
        }
        broadcast_setting_change();
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    pub fn get_quiet_hours_profile() -> Result<String, String> {
        Err("仅支持 Windows".into())
    }
    pub fn set_quiet_hours_profile(_profile: &str) -> Result<(), String> {
        Err("仅支持 Windows".into())
    }
    pub fn read_noc_toasts_enabled() -> RegistryDwordBackup {
        RegistryDwordBackup {
            existed: false,
            value: None,
        }
    }
    pub fn write_noc_toasts_enabled(_value: u32) -> Result<(), String> {
        Err("仅支持 Windows".into())
    }
    pub fn delete_noc_toasts_enabled() -> Result<(), String> {
        Err("仅支持 Windows".into())
    }
}

/// 先原子备份原始状态，再启用系统通知横幅静默（优先 QuietHours COM，失败降级 NOC 注册表）。
pub fn enable_suppression(data_dir: &Path, backup_path: &Path) -> Result<bool, String> {
    let existing = load_backup(backup_path)?;
    let (mut backup, created_here) = match existing {
        Some(b) => (b, false),
        None => {
            let orig_profile = platform::get_quiet_hours_profile().ok();
            let orig_noc = platform::read_noc_toasts_enabled();
            let b = OsTakeoverBackup {
                version: 1,
                data_dir: data_dir.to_string_lossy().into_owned(),
                method: METHOD_QUIET_HOURS_COM.into(),
                quiet_hours_profile: orig_profile,
                noc_toasts_enabled: Some(orig_noc),
            };
            // 先写备份并读回校验，只有备份成功才允许修改 OS。
            save_backup_atomic(backup_path, &b)?;
            (b, true)
        }
    };

    let com_res = if backup.quiet_hours_profile.is_some() {
        platform::set_quiet_hours_profile(PROFILE_ALARMS_ONLY)
    } else {
        Err("未能读取原始 QuietHours 配置".into())
    };

    match com_res {
        Ok(()) => {
            if backup.method != METHOD_QUIET_HOURS_COM {
                backup.method = METHOD_QUIET_HOURS_COM.into();
                let _ = save_backup_atomic(backup_path, &backup);
            }
            NOTIFICATIONS_SUPPRESSED.store(true, Ordering::Relaxed);
            MASK_SYSTEM_DND_FOR_UI.store(
                should_mask_dnd_for_original_profile(backup.quiet_hours_profile.as_deref()),
                Ordering::Relaxed,
            );
            Ok(true)
        }
        Err(com_err) => {
            crate::log_warn!("QuietHours COM 启用通知独占失败，尝试 NOC 注册表降级：{com_err}");
            if let Err(reg_err) = platform::write_noc_toasts_enabled(0) {
                if created_here {
                    remove_backup(backup_path);
                }
                return Err(format!("启用系统通知独占失败：{com_err}；降级失败：{reg_err}"));
            }
            backup.method = METHOD_REGISTRY_NOC.into();
            let _ = save_backup_atomic(backup_path, &backup);
            NOTIFICATIONS_SUPPRESSED.store(true, Ordering::Relaxed);
            MASK_SYSTEM_DND_FOR_UI.store(false, Ordering::Relaxed);
            Ok(true)
        }
    }
}

/// 按备份文件精准还原 OS 系统通知设置；仅还原全部成功后才删除备份文件。
pub fn restore_from_backup_file(backup_path: &Path) -> Result<bool, String> {
    let Some(backup) = load_backup(backup_path)? else {
        NOTIFICATIONS_SUPPRESSED.store(false, Ordering::Relaxed);
        MASK_SYSTEM_DND_FOR_UI.store(false, Ordering::Relaxed);
        return Ok(false);
    };

    let mut errors = Vec::new();
    if backup.method == METHOD_QUIET_HOURS_COM {
        if let Some(ref orig_profile) = backup.quiet_hours_profile {
            if let Err(err) = platform::set_quiet_hours_profile(orig_profile) {
                errors.push(err);
            }
        }
    } else if backup.method == METHOD_REGISTRY_NOC {
        if let Some(ref noc) = backup.noc_toasts_enabled {
            let res = if noc.existed {
                platform::write_noc_toasts_enabled(noc.value.unwrap_or(1))
            } else {
                platform::delete_noc_toasts_enabled()
            };
            if let Err(err) = res {
                errors.push(err);
            }
        }
    } else if let Some(ref orig_profile) = backup.quiet_hours_profile {
        if let Err(err) = platform::set_quiet_hours_profile(orig_profile) {
            errors.push(err);
        }
    }

    if !errors.is_empty() {
        return Err(errors.join("；"));
    }
    remove_backup(backup_path);
    NOTIFICATIONS_SUPPRESSED.store(false, Ordering::Relaxed);
    MASK_SYSTEM_DND_FOR_UI.store(false, Ordering::Relaxed);
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_dnd_only_when_original_profile_was_unrestricted_or_absent() {
        assert!(should_mask_dnd_for_original_profile(None));
        assert!(should_mask_dnd_for_original_profile(Some("")));
        assert!(should_mask_dnd_for_original_profile(Some(
            "Microsoft.QuietHoursProfile.Unrestricted"
        )));
        assert!(should_mask_dnd_for_original_profile(Some(
            "microsoft.quiethoursprofile.unrestricted"
        )));
        // 用户原本主动开了专注/勿扰时，绝不掩盖。
        assert!(!should_mask_dnd_for_original_profile(Some(
            "Microsoft.QuietHoursProfile.PriorityOnly"
        )));
        assert!(!should_mask_dnd_for_original_profile(Some(
            "Microsoft.QuietHoursProfile.AlarmsOnly"
        )));
    }
}
