//! 独立高优先级低级键盘钩子与纯函数可测状态机 `KeyMachine`。
//!
//! 设计红线：
//! - 4 项键盘接管开关全关时立刻退出线程并 `UnhookWindowsHookEx`（零驻留钩子）；
//! - 钩子回调内严禁耗时操作或持大锁，仅做纳秒级状态机判断并 `try_send` 到消费线程；
//! - 成对吞键（`eaten[256]`）、`agree()` 物理修饰键失步自愈、掩码键（`0xE8` + `OURS_EXTRA_INFO`）
//!   防开始菜单与菜单栏误弹；
//! - 绝不拦截 `Win+L`、`Win+D`、`Win+E`、`Win+Shift+S`、`Win+Shift+V`、`Ctrl+Alt+Del` 或单独 `Win`。

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};

use super::config::TakeoverConfig;

/// 标记本程序注入的虚拟掩码键，钩子收到直接放行绝不递归。
const OURS_EXTRA_INFO: usize = 0x4448_544B; // "DHTK"
/// 虚拟无害掩码键（`VK_NONAME` 族保留值）。
const MASK_VK: u16 = 0xE8;

const VK_TAB: u16 = 0x09;
const VK_ESCAPE: u16 = 0x1B;
const VK_SHIFT: u16 = 0x10;
const VK_CONTROL: u16 = 0x11;
const VK_MENU: u16 = 0x12;
const VK_LSHIFT: u16 = 0xA0;
const VK_RSHIFT: u16 = 0xA1;
const VK_LCONTROL: u16 = 0xA2;
const VK_RCONTROL: u16 = 0xA3;
const VK_LMENU: u16 = 0xA4;
const VK_RMENU: u16 = 0xA5;
const VK_LWIN: u16 = 0x5B;
const VK_RWIN: u16 = 0x5C;
const VK_VOLUME_MUTE: u16 = 0xAD;
const VK_VOLUME_DOWN: u16 = 0xAE;
const VK_VOLUME_UP: u16 = 0xAF;
const VK_KEY_N: u16 = 0x4E;
const VK_KEY_V: u16 = 0x56;

pub static HOOK_WIN_V: AtomicBool = AtomicBool::new(false);
pub static HOOK_ISLAND_HOTKEYS: AtomicBool = AtomicBool::new(false);
pub static HOOK_VOLUME: AtomicBool = AtomicBool::new(false);
pub static HOOK_ALT_TAB: AtomicBool = AtomicBool::new(false);
pub static SWITCHER_ACTIVE: AtomicBool = AtomicBool::new(false);
static LAST_FOREGROUND_HWND: AtomicIsize = AtomicIsize::new(0);
static HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);

/// 读取 `Win+V` 触发瞬间捕获的原前台窗口句柄（供阶段二剪贴板副窗精准回贴）。
pub fn last_foreground_hwnd() -> isize {
    LAST_FOREGROUND_HWND.load(Ordering::Relaxed)
}

/// 更新 `Alt+Tab` 切换器激活状态（由阶段二切换器副窗显隐时调用）。
pub fn set_switcher_active(active: bool) -> bool {
    SWITCHER_ACTIVE.store(active, Ordering::Relaxed);
    active
}

/// 当前低级键盘钩子线程是否活跃。
pub fn is_hook_active() -> bool {
    HOOK_THREAD_ID.load(Ordering::Relaxed) != 0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TakeoverKeyAction {
    Clipboard,
    OpenNotifications,
    OpenAudioMixer,
    VolumeUp,
    VolumeDown,
    VolumeMute,
    AltTabStep { reverse: bool },
    AltTabCommit,
    AltTabCancel,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HookFlags {
    pub win_v: bool,
    pub island_hotkeys: bool,
    pub volume: bool,
    pub alt_tab: bool,
    pub switcher_active: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HeldModifiers {
    pub win: bool,
    pub alt: bool,
    pub shift: bool,
    pub ctrl: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeyDecision {
    pub swallow: bool,
    /// 发送无害掩码键，防止松开 `Win` 误弹开始菜单或松开 `Alt` 激活应用菜单栏。
    pub send_mask: bool,
    pub action: Option<TakeoverKeyAction>,
}

/// 纯 Rust 状态机（零 Win32 调用，全路径可单元测试）。
#[derive(Debug)]
pub struct KeyMachine {
    win: bool,
    by_hand: bool,
    win_async: bool,
    win_at: u32,
    used: bool,
    kept: bool,
    alt: bool,
    shift: bool,
    alt_kept: bool,
    down: [bool; 256],
    eaten: [bool; 256],
}

impl Default for KeyMachine {
    fn default() -> Self {
        Self {
            win: false,
            by_hand: false,
            win_async: false,
            win_at: 0,
            used: false,
            kept: false,
            alt: false,
            shift: false,
            alt_kept: false,
            down: [false; 256],
            eaten: [false; 256],
        }
    }
}

impl KeyMachine {
    #[inline]
    fn ctrl_down(&self) -> bool {
        self.down[VK_LCONTROL as usize] || self.down[VK_RCONTROL as usize] || self.down[VK_CONTROL as usize]
    }

    /// 锁屏（`Win+L`）或切入管理员权限窗口后可能丢松键；用物理态校准修饰键防卡死。
    pub fn agree(&mut self, vk: u16, held: HeldModifiers, now_ms: u32) {
        let is_win = matches!(vk, VK_LWIN | VK_RWIN);
        if matches!(
            vk,
            VK_LMENU | VK_RMENU | VK_MENU | VK_LSHIFT | VK_RSHIFT | VK_SHIFT | VK_LCONTROL | VK_RCONTROL | VK_CONTROL
        ) {
            return;
        }
        if self.win && !is_win {
            if held.win {
                self.win_async = true;
            } else if self.win_async || self.used || now_ms.wrapping_sub(self.win_at) >= 2000 {
                self.win = false;
                self.win_async = false;
                self.used = true;
                self.kept = false;
                self.down[VK_LWIN as usize] = false;
                self.down[VK_RWIN as usize] = false;
            }
        }
        self.alt &= held.alt;
        if !held.alt {
            self.down[VK_LMENU as usize] = false;
            self.down[VK_RMENU as usize] = false;
            self.down[VK_MENU as usize] = false;
        }
        self.shift &= held.shift;
        if !held.shift {
            self.down[VK_LSHIFT as usize] = false;
            self.down[VK_RSHIFT as usize] = false;
            self.down[VK_SHIFT as usize] = false;
        }
        if !held.ctrl {
            self.down[VK_LCONTROL as usize] = false;
            self.down[VK_RCONTROL as usize] = false;
            self.down[VK_CONTROL as usize] = false;
        }
    }

    /// 决策单次按键事件，并保证同一键的按下与抬起严格成对吞掉或放行。
    pub fn step(
        &mut self,
        vk: u16,
        down: bool,
        flags: &HookFlags,
        now_ms: u32,
        injected: bool,
    ) -> KeyDecision {
        let idx = (vk as usize) & 0xFF;
        if matches!(vk, VK_LWIN | VK_RWIN) {
            // 忽略下游钩子在手指仍按住期间重放的注入 Win，或无对应按下的孤立注入抬起。
            if injected && (self.win && self.by_hand || !down && !self.down[idx]) {
                return KeyDecision::default();
            }
            if down && !self.win {
                self.by_hand = !injected;
            }
        }

        let was = std::mem::replace(&mut self.down[idx], down);
        let mut decision = self.decide(vk, down, was, flags, now_ms);
        if !down {
            decision.swallow = std::mem::take(&mut self.eaten[idx]);
        } else if !decision.swallow {
            self.eaten[idx] = false;
        } else if !was {
            self.eaten[idx] = true;
        }
        decision
    }

    fn decide(&mut self, vk: u16, down: bool, was: bool, flags: &HookFlags, now_ms: u32) -> KeyDecision {
        let mut out = KeyDecision::default();
        match vk {
            VK_LWIN | VK_RWIN => {
                if down {
                    if !was && !self.win {
                        self.win = true;
                        self.win_async = false;
                        self.used = false;
                        self.kept = false;
                        self.win_at = now_ms;
                    }
                } else if !self.down[VK_LWIN as usize] && !self.down[VK_RWIN as usize] {
                    self.win_async = false;
                    let kept = std::mem::take(&mut self.kept);
                    let active = std::mem::replace(&mut self.win, false);
                    // 若本次按住 Win 期间曾吞掉我方热键，松开时补发掩码键避免误弹开始菜单。
                    if active && kept {
                        out.send_mask = true;
                    }
                }
                return out;
            }
            VK_LMENU | VK_RMENU | VK_MENU => {
                if !down {
                    if flags.switcher_active {
                        out.action = Some(TakeoverKeyAction::AltTabCommit);
                    }
                    out.send_mask = std::mem::take(&mut self.alt_kept);
                }
                self.alt = down;
                if self.win && down {
                    self.used = true;
                }
                return out;
            }
            VK_LSHIFT | VK_RSHIFT | VK_SHIFT => {
                self.shift = down;
                return out;
            }
            VK_LCONTROL | VK_RCONTROL | VK_CONTROL => {
                // 不置 `used = true`：允许 `Win+Ctrl+V` 任意先后顺序按下。
                return out;
            }
            _ => {}
        }

        // 音量键接管（天然压制 Windows 原生音量 OSD）。
        if flags.volume && !self.win {
            let action = match vk {
                VK_VOLUME_UP => Some(TakeoverKeyAction::VolumeUp),
                VK_VOLUME_DOWN => Some(TakeoverKeyAction::VolumeDown),
                VK_VOLUME_MUTE => Some(TakeoverKeyAction::VolumeMute),
                _ => None,
            };
            if let Some(act) = action {
                let fire = down && !(was && act == TakeoverKeyAction::VolumeMute);
                return KeyDecision {
                    swallow: true,
                    send_mask: false,
                    action: fire.then_some(act),
                };
            }
        }

        // Alt+Tab / Alt+Shift+Tab 接管。
        if vk == VK_TAB && self.alt && !self.win && flags.alt_tab {
            self.alt_kept = true;
            return KeyDecision {
                swallow: true,
                send_mask: false,
                action: down.then_some(TakeoverKeyAction::AltTabStep { reverse: self.shift }),
            };
        }

        // 阶段二窗口切换器激活期间：Esc 取消并掩码防激活应用菜单栏。
        if flags.switcher_active && vk == VK_ESCAPE {
            if self.alt {
                self.alt_kept = true;
            }
            return KeyDecision {
                swallow: true,
                send_mask: false,
                action: (down && !was).then_some(TakeoverKeyAction::AltTabCancel),
            };
        }

        // Win 组合热键接管（其余系统组合如 Win+L/D/E/Shift+S/Shift+V 全部放行）。
        if self.win {
            let ctrl = self.ctrl_down();
            if !self.alt && ctrl && !self.shift && vk == VK_KEY_V && flags.island_hotkeys {
                self.kept = true;
                return KeyDecision {
                    swallow: true,
                    send_mask: down && !was,
                    action: (down && !was).then_some(TakeoverKeyAction::OpenAudioMixer),
                };
            }
            if !self.alt && !ctrl && !self.shift {
                let action = match vk {
                    VK_KEY_V if flags.win_v => Some(TakeoverKeyAction::Clipboard),
                    VK_KEY_N if flags.island_hotkeys => Some(TakeoverKeyAction::OpenNotifications),
                    _ => None,
                };
                if let Some(act) = action {
                    self.kept = true;
                    return KeyDecision {
                        swallow: true,
                        send_mask: down && !was,
                        action: (down && !was).then_some(act),
                    };
                }
            }
            if down {
                self.used = true;
            }
        }
        out
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::cell::RefCell;
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Threading::{
        GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
        VIRTUAL_KEY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetForegroundWindow, GetMessageW, PostThreadMessageW, SetWindowsHookExW,
        UnhookWindowsHookEx, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN,
        WM_QUIT, WM_SYSKEYDOWN,
    };

    thread_local! {
        static MACHINE: RefCell<KeyMachine> = RefCell::new(KeyMachine::default());
        static ACTION_TX: RefCell<Option<mpsc::SyncSender<TakeoverKeyAction>>> = const { RefCell::new(None) };
    }

    static DISPATCH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

    fn build_mask_input(up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(MASK_VK),
                    dwFlags: if up { KEYEVENTF_KEYUP } else { Default::default() },
                    dwExtraInfo: OURS_EXTRA_INFO,
                    ..Default::default()
                },
            },
        }
    }

    fn send_mask_key() {
        let inputs = [build_mask_input(false), build_mask_input(true)];
        unsafe {
            let _ = SendInput(&inputs, size_of::<INPUT>() as i32);
        }
    }

    unsafe extern "system" fn ll_keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
            if kb.dwExtraInfo != OURS_EXTRA_INFO {
                let vk = kb.vkCode as u16;
                let down = matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
                let injected = kb.flags.contains(LLKHF_INJECTED);
                let flags = HookFlags {
                    win_v: HOOK_WIN_V.load(Ordering::Relaxed),
                    island_hotkeys: HOOK_ISLAND_HOTKEYS.load(Ordering::Relaxed),
                    volume: HOOK_VOLUME.load(Ordering::Relaxed),
                    alt_tab: HOOK_ALT_TAB.load(Ordering::Relaxed),
                    switcher_active: SWITCHER_ACTIVE.load(Ordering::Relaxed),
                };
                let held_fn = |key: u16| GetAsyncKeyState(key as i32) < 0;
                let held = HeldModifiers {
                    win: held_fn(VK_LWIN) || held_fn(VK_RWIN),
                    alt: held_fn(VK_MENU),
                    shift: held_fn(VK_SHIFT),
                    ctrl: held_fn(VK_CONTROL),
                };

                let decision = MACHINE.with_borrow_mut(|m| {
                    m.agree(vk, held, kb.time);
                    m.step(vk, down, &flags, kb.time, injected)
                });

                if let Some(action) = decision.action {
                    if action == TakeoverKeyAction::Clipboard {
                        let hwnd = GetForegroundWindow().0 as isize;
                        LAST_FOREGROUND_HWND.store(hwnd, Ordering::Relaxed);
                    }
                    // 注意：阶段一不在钩子内自动把 SWITCHER_ACTIVE 置 true，
                    // 须由阶段二切换器副窗显隐时调用 set_takeover_switcher_active，防止误吞 Esc。
                    ACTION_TX.with_borrow(|tx| {
                        if let Some(sender) = tx.as_ref() {
                            let _ = sender.try_send(action);
                        }
                    });
                }

                if decision.send_mask {
                    send_mask_key();
                }
                if decision.swallow {
                    return LRESULT(1);
                }
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    pub fn start_hook(on_action: impl Fn(TakeoverKeyAction) + Send + 'static) -> Result<(), String> {
        let _guard = DISPATCH_LOCK
            .get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if HOOK_THREAD_ID.load(Ordering::Relaxed) != 0 {
            return Ok(());
        }
        let (tx, rx) = mpsc::sync_channel::<TakeoverKeyAction>(64);
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();

        std::thread::Builder::new()
            .name("takeover-dispatch".into())
            .spawn(move || {
                for action in rx {
                    on_action(action);
                }
            })
            .map_err(|e| format!("启动接管动作分发线程失败：{e}"))?;

        std::thread::Builder::new()
            .name("takeover-keys".into())
            .spawn(move || unsafe {
                let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
                MACHINE.set(KeyMachine::default());
                ACTION_TX.set(Some(tx));
                let hook = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(ll_keyboard_hook), None, 0) {
                    Ok(h) => h,
                    Err(err) => {
                        ACTION_TX.set(None);
                        let _ = ready_tx.send(Err(format!("安装低级键盘钩子失败：{err}")));
                        return;
                    }
                };
                HOOK_THREAD_ID.store(GetCurrentThreadId(), Ordering::Relaxed);
                let _ = ready_tx.send(Ok(()));
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
                let _ = UnhookWindowsHookEx(hook);
                ACTION_TX.set(None);
                HOOK_THREAD_ID.store(0, Ordering::Relaxed);
            })
            .map_err(|e| format!("启动低级键盘钩子线程失败：{e}"))?;

        match ready_rx.recv_timeout(std::time::Duration::from_secs(2)) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(err)) => Err(err),
            Err(_) => Err("启动低级键盘钩子超时".into()),
        }
    }

    pub fn stop_hook() {
        let tid = HOOK_THREAD_ID.load(Ordering::Relaxed);
        if tid != 0 {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            for _ in 0..50 {
                if HOOK_THREAD_ID.load(Ordering::Relaxed) == 0 {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(2));
            }
        }
        SWITCHER_ACTIVE.store(false, Ordering::Relaxed);
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    pub fn start_hook(_on_action: impl Fn(TakeoverKeyAction) + Send + 'static) -> Result<(), String> {
        Ok(())
    }
    pub fn stop_hook() {
        SWITCHER_ACTIVE.store(false, Ordering::Relaxed);
    }
}

/// 同步原子开关并按需启动/彻底卸载低级键盘钩子线程。
pub fn sync_hook_runtime(
    config: &TakeoverConfig,
    on_action: impl Fn(TakeoverKeyAction) + Send + 'static,
) -> Result<bool, String> {
    HOOK_WIN_V.store(config.win_v_clipboard, Ordering::Relaxed);
    HOOK_ISLAND_HOTKEYS.store(config.island_hotkeys, Ordering::Relaxed);
    HOOK_VOLUME.store(config.volume_keys, Ordering::Relaxed);
    HOOK_ALT_TAB.store(config.alt_tab_switcher, Ordering::Relaxed);
    if !config.alt_tab_switcher {
        SWITCHER_ACTIVE.store(false, Ordering::Relaxed);
    }

    if !config.needs_keyboard_hook() {
        platform::stop_hook();
        return Ok(false);
    }
    platform::start_hook(on_action)?;
    Ok(is_hook_active())
}

/// 立即清空全部开关并卸载钩子线程（用于一键还原、退出及 panic 急救）。
pub fn stop_and_clear_all() {
    HOOK_WIN_V.store(false, Ordering::Relaxed);
    HOOK_ISLAND_HOTKEYS.store(false, Ordering::Relaxed);
    HOOK_VOLUME.store(false, Ordering::Relaxed);
    HOOK_ALT_TAB.store(false, Ordering::Relaxed);
    platform::stop_hook();
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL_ON: HookFlags = HookFlags {
        win_v: true,
        island_hotkeys: true,
        volume: true,
        alt_tab: true,
        switcher_active: false,
    };

    const ALL_OFF: HookFlags = HookFlags {
        win_v: false,
        island_hotkeys: false,
        volume: false,
        alt_tab: false,
        switcher_active: false,
    };

    fn seq(m: &mut KeyMachine, flags: &HookFlags, keys: &[(u16, bool)]) -> Vec<KeyDecision> {
        keys.iter()
            .map(|&(vk, down)| m.step(vk, down, flags, 0, false))
            .collect()
    }

    #[test]
    fn everything_off_passes_all_keys_through() {
        let mut m = KeyMachine::default();
        let out = seq(
            &mut m,
            &ALL_OFF,
            &[
                (VK_LWIN, true),
                (VK_KEY_V, true),
                (VK_KEY_V, false),
                (VK_KEY_N, true),
                (VK_KEY_N, false),
                (VK_LWIN, false),
                (VK_LMENU, true),
                (VK_TAB, true),
                (VK_TAB, false),
                (VK_LMENU, false),
                (VK_VOLUME_UP, true),
                (VK_VOLUME_UP, false),
            ],
        );
        assert!(out.iter().all(|d| *d == KeyDecision::default()));
    }

    #[test]
    fn win_v_win_n_and_win_ctrl_v_swallow_pair_and_mask_start() {
        // Win+V
        let v = seq(
            &mut KeyMachine::default(),
            &ALL_ON,
            &[
                (VK_LWIN, true),
                (VK_KEY_V, true),
                (VK_KEY_V, true),
                (VK_KEY_V, false),
                (VK_LWIN, false),
            ],
        );
        assert_eq!(
            v[1],
            KeyDecision {
                swallow: true,
                send_mask: true,
                action: Some(TakeoverKeyAction::Clipboard)
            }
        );
        assert!(v[2].swallow && v[2].action.is_none());
        assert!(v[3].swallow);
        assert_eq!(
            v[4],
            KeyDecision {
                swallow: false,
                send_mask: true,
                action: None
            }
        );

        // Win+N
        let n = seq(
            &mut KeyMachine::default(),
            &ALL_ON,
            &[(VK_LWIN, true), (VK_KEY_N, true), (VK_KEY_N, false), (VK_LWIN, false)],
        );
        assert_eq!(n[1].action, Some(TakeoverKeyAction::OpenNotifications));
        assert!(n[1].swallow && n[1].send_mask && n[2].swallow && n[3].send_mask);

        // Ctrl+Win+V 与 Win+Ctrl+V 两种顺序均触发调音台
        for order in [
            [
                (VK_LCONTROL, true),
                (VK_LWIN, true),
                (VK_KEY_V, true),
                (VK_KEY_V, false),
                (VK_LWIN, false),
                (VK_LCONTROL, false),
            ],
            [
                (VK_LWIN, true),
                (VK_LCONTROL, true),
                (VK_KEY_V, true),
                (VK_KEY_V, false),
                (VK_LCONTROL, false),
                (VK_LWIN, false),
            ],
        ] {
            let res = seq(&mut KeyMachine::default(), &ALL_ON, &order);
            assert_eq!(res[2].action, Some(TakeoverKeyAction::OpenAudioMixer));
            assert!(res[2].swallow && res[2].send_mask && res[3].swallow);
            let win_up = order.iter().position(|&k| k == (VK_LWIN, false)).unwrap();
            assert!(res[win_up].send_mask);
        }
    }

    #[test]
    fn reserved_system_shortcuts_and_solo_win_stay_untouched() {
        let mut m = KeyMachine::default();
        // 单独 Win、Win+L、Win+D、Win+E、Win+Shift+S、Win+Shift+V 均放行
        let cases: &[&[(u16, bool)]] = &[
            &[(VK_LWIN, true), (VK_LWIN, false)],
            &[(VK_LWIN, true), (0x4C, true), (0x4C, false), (VK_LWIN, false)],
            &[(VK_LWIN, true), (0x44, true), (0x44, false), (VK_LWIN, false)],
            &[(VK_LWIN, true), (0x45, true), (0x45, false), (VK_LWIN, false)],
            &[
                (VK_LWIN, true),
                (VK_LSHIFT, true),
                (0x53, true),
                (0x53, false),
                (VK_LSHIFT, false),
                (VK_LWIN, false),
            ],
            &[
                (VK_LWIN, true),
                (VK_LSHIFT, true),
                (VK_KEY_V, true),
                (VK_KEY_V, false),
                (VK_LSHIFT, false),
                (VK_LWIN, false),
            ],
        ];
        for keys in cases {
            let out = seq(&mut m, &ALL_ON, keys);
            assert!(out.iter().all(|d| *d == KeyDecision::default()));
        }
    }

    #[test]
    fn agree_heals_stuck_modifiers_after_lock_screen() {
        let mut m = KeyMachine::default();
        seq(&mut m, &ALL_ON, &[(VK_LWIN, true), (0x4C, true)]);
        m.agree(0x41, HeldModifiers::default(), 50);
        assert_eq!(m.step(0x41, true, &ALL_ON, 50, false), KeyDecision::default());
        assert_eq!(
            m.step(VK_KEY_V, true, &ALL_ON, 60, false),
            KeyDecision::default(),
            "锁屏失步修复后普通 V 键不得误判为 Win+V"
        );
    }

    #[test]
    fn volume_keys_swallow_and_mute_ignores_auto_repeat() {
        let mut m = KeyMachine::default();
        let out = seq(
            &mut m,
            &ALL_ON,
            &[
                (VK_VOLUME_UP, true),
                (VK_VOLUME_UP, true),
                (VK_VOLUME_UP, false),
                (VK_VOLUME_DOWN, true),
                (VK_VOLUME_DOWN, false),
                (VK_VOLUME_MUTE, true),
                (VK_VOLUME_MUTE, true),
                (VK_VOLUME_MUTE, false),
            ],
        );
        assert_eq!(out[0].action, Some(TakeoverKeyAction::VolumeUp));
        assert_eq!(out[1].action, Some(TakeoverKeyAction::VolumeUp));
        assert!(out[2].swallow && out[2].action.is_none());
        assert_eq!(out[3].action, Some(TakeoverKeyAction::VolumeDown));
        assert_eq!(out[5].action, Some(TakeoverKeyAction::VolumeMute));
        assert!(out[6].swallow && out[6].action.is_none(), "静音长按不得重复翻转");
        assert!(out[7].swallow);
    }

    #[test]
    fn alt_tab_and_switcher_active_cancel_and_commit() {
        let mut m = KeyMachine::default();
        let start = seq(&mut m, &ALL_ON, &[(VK_LMENU, true), (VK_TAB, true)]);
        assert_eq!(
            start[1],
            KeyDecision {
                swallow: true,
                send_mask: false,
                action: Some(TakeoverKeyAction::AltTabStep { reverse: false })
            }
        );
        let active_flags = HookFlags {
            switcher_active: true,
            ..ALL_ON
        };
        let rest = seq(
            &mut m,
            &active_flags,
            &[
                (VK_TAB, false),
                (VK_LSHIFT, true),
                (VK_TAB, true),
                (VK_TAB, false),
                (VK_LSHIFT, false),
                (VK_ESCAPE, true),
                (VK_ESCAPE, false),
                (VK_LMENU, false),
            ],
        );
        assert!(rest[0].swallow);
        assert_eq!(
            rest[2].action,
            Some(TakeoverKeyAction::AltTabStep { reverse: true })
        );
        assert_eq!(rest[5].action, Some(TakeoverKeyAction::AltTabCancel));
        assert!(rest[5].swallow && rest[6].swallow);
        assert_eq!(
            rest[7],
            KeyDecision {
                swallow: false,
                send_mask: true,
                action: Some(TakeoverKeyAction::AltTabCommit)
            }
        );
    }

    #[test]
    fn eaten_release_follows_press_even_if_flag_turned_off() {
        let mut m = KeyMachine::default();
        // 先单独按下并放开 V，验证普通放行。
        assert!(!m.step(VK_KEY_V, true, &ALL_ON, 0, false).swallow);
        assert!(!m.step(VK_KEY_V, false, &ALL_ON, 5, false).swallow);
        // 再按 Win+V 触发首次吞键。
        assert!(!m.step(VK_LWIN, true, &ALL_ON, 10, false).swallow);
        assert!(m.step(VK_KEY_V, true, &ALL_ON, 20, false).swallow);
        // 中途热关闭开关后，仍应成对吞掉此前被吞的 V 松键。
        assert!(m.step(VK_KEY_V, false, &ALL_OFF, 30, false).swallow);
        assert!(!m.step(VK_KEY_V, false, &ALL_OFF, 40, false).swallow);
    }
}
