//! 胶囊轻量系统遥测：仅在本机用户态只读采集活动物理网卡吞吐、处理器总占用、显卡引擎占用与物理内存占用。
//!
//! 约束与边界：
//! - 不建立网络连接、不嗅探数据包、不将网卡名称或接口描述写入日志；
//! - 仅累加处于连接状态的物理以太网（6）与 Wi-Fi（71）硬件接口，排除隧道与虚拟接口；
//! - 显卡占用通过 Windows 原生 PDH `\GPU Engine(*)\Utilization Percentage` 复用句柄采集，跨 NVIDIA / AMD / Intel 通用并与任务管理器同源；
//! - 关闭微读数、未勾选指标、灵动岛隐藏或收为全屏避让细线时自动休眠并清空差分基线与释放查询句柄。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(test)]
use std::collections::HashMap;
use std::time::Instant;

pub const TELEMETRY_EVENT: &str = "island-telemetry";

const MIN_SAMPLE_GAP_US: u64 = 100_000;
const MAX_SAMPLE_GAP_US: u64 = 10_000_000;

/// 单块活动物理网卡的累计字节快照。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AdapterCounter {
    pub id: u64,
    pub in_octets: u64,
    pub out_octets: u64,
}

/// 网速差分状态。
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum NetRateSample {
    Ready { down_bps: f64, up_bps: f64 },
    WarmingUp,
    Unavailable,
}

/// 基于单调时钟的网卡吞吐率差分器，不受系统墙上时钟跳变影响。
#[derive(Default)]
pub struct NetRateCalculator {
    previous: Option<BTreeMap<u64, (u64, u64)>>,
    previous_us: u64,
}

impl NetRateCalculator {
    pub fn reset(&mut self) {
        self.previous = None;
        self.previous_us = 0;
    }

    pub fn sample(&mut self, counters: &[AdapterCounter], timestamp_us: u64) -> NetRateSample {
        if counters.is_empty() {
            self.reset();
            return NetRateSample::Unavailable;
        }
        let mut current = BTreeMap::new();
        for item in counters {
            if item.id == 0 || current.insert(item.id, (item.in_octets, item.out_octets)).is_some() {
                self.reset();
                return NetRateSample::Unavailable;
            }
        }
        let Some(before) = &self.previous else {
            return self.rebase(current, timestamp_us);
        };
        if current.len() != before.len() || current.keys().any(|id| !before.contains_key(id)) {
            return self.rebase(current, timestamp_us);
        }
        if timestamp_us <= self.previous_us {
            return self.rebase(current, timestamp_us);
        }
        let elapsed_us = timestamp_us - self.previous_us;
        if elapsed_us > MAX_SAMPLE_GAP_US {
            return self.rebase(current, timestamp_us);
        }
        if elapsed_us < MIN_SAMPLE_GAP_US {
            return NetRateSample::WarmingUp;
        }

        let mut down_bytes: u128 = 0;
        let mut up_bytes: u128 = 0;
        for (id, &(in_now, out_now)) in &current {
            let &(in_prev, out_prev) = &before[id];
            if in_now < in_prev || out_now < out_prev {
                return self.rebase(current, timestamp_us);
            }
            down_bytes += (in_now - in_prev) as u128;
            up_bytes += (out_now - out_prev) as u128;
        }

        self.previous = Some(current);
        self.previous_us = timestamp_us;
        let seconds = (elapsed_us as f64) / 1_000_000.0;
        NetRateSample::Ready {
            down_bps: (down_bytes as f64) / seconds,
            up_bps: (up_bytes as f64) / seconds,
        }
    }

    fn rebase(&mut self, current: BTreeMap<u64, (u64, u64)>, timestamp_us: u64) -> NetRateSample {
        self.previous = Some(current);
        self.previous_us = timestamp_us;
        NetRateSample::WarmingUp
    }
}

/// 基于系统时间片差分的处理器总占用率计算器（`kernel` 时间在 Windows 下已包含 `idle` 时间）。
#[derive(Default)]
pub struct CpuCalculator {
    previous: Option<(u64, u64, u64)>,
    previous_us: u64,
}

impl CpuCalculator {
    pub fn reset(&mut self) {
        self.previous = None;
        self.previous_us = 0;
    }

    pub fn sample(&mut self, idle: u64, kernel: u64, user: u64, timestamp_us: u64) -> Option<u8> {
        let Some((prev_idle, prev_kernel, prev_user)) = self.previous else {
            self.previous = Some((idle, kernel, user));
            self.previous_us = timestamp_us;
            return None;
        };
        if timestamp_us <= self.previous_us {
            self.previous = Some((idle, kernel, user));
            self.previous_us = timestamp_us;
            return None;
        }
        let elapsed_us = timestamp_us - self.previous_us;
        if elapsed_us > MAX_SAMPLE_GAP_US {
            self.previous = Some((idle, kernel, user));
            self.previous_us = timestamp_us;
            return None;
        }
        if elapsed_us < MIN_SAMPLE_GAP_US {
            return None;
        }
        let (Some(idle_delta), Some(kernel_delta), Some(user_delta)) = (
            idle.checked_sub(prev_idle),
            kernel.checked_sub(prev_kernel),
            user.checked_sub(prev_user),
        ) else {
            self.previous = Some((idle, kernel, user));
            self.previous_us = timestamp_us;
            return None;
        };
        self.previous = Some((idle, kernel, user));
        self.previous_us = timestamp_us;

        let total = kernel_delta.saturating_add(user_delta);
        if total == 0 {
            return None;
        }
        let busy = total.saturating_sub(idle_delta);
        let ratio = (busy as f64 / total as f64) * 100.0;
        Some(ratio.round().clamp(0.0, 100.0) as u8)
    }
}

/// 根据物理内存总量与可用量计算占用百分比（0..=100）。
pub fn compute_memory_percent(total_phys: u64, avail_phys: u64) -> Option<u8> {
    if total_phys == 0 || avail_phys > total_phys {
        return None;
    }
    let used = total_phys - avail_phys;
    let ratio = (used as f64 / total_phys as f64) * 100.0;
    Some(ratio.round().clamp(0.0, 100.0) as u8)
}

/// 聚合 Windows PDH `\GPU Engine(*)\Utilization Percentage` 各进程实例样本，
/// 与任务管理器口径一致：同一物理适配器下按引擎类型（3D/Copy/VideoDecode/Compute 等）分别求和，
/// 再取各引擎及各适配器中的最高占用率（0..=100）。
#[cfg(test)]
pub fn aggregate_gpu_engine_utilization(samples: &[(&str, f64)]) -> Option<u8> {
    if samples.is_empty() {
        return None;
    }
    let mut engine_totals: HashMap<(String, String), f64> = HashMap::new();
    let mut valid_count = 0usize;
    for &(instance, value) in samples {
        if !value.is_finite() || value < 0.0 {
            continue;
        }
        valid_count += 1;
        let adapter = instance
            .split_once("_luid_")
            .map(|(_, rest)| rest.split_once("_eng_").map(|(a, _)| a).unwrap_or(rest))
            .unwrap_or("gpu0")
            .to_ascii_lowercase();
        let engine = instance
            .rsplit_once("_engtype_")
            .map(|(_, eng)| eng)
            .unwrap_or("other")
            .to_ascii_lowercase();
        *engine_totals.entry((adapter, engine)).or_insert(0.0) += value;
    }
    if valid_count == 0 {
        return None;
    }
    let peak = engine_totals
        .into_values()
        .fold(0.0_f64, |acc, v| acc.max(v));
    Some(peak.round().clamp(0.0, 100.0) as u8)
}

/// 判定网卡行是否属于当前活动的物理以太网或 Wi-Fi 接口。
pub fn is_active_physical_adapter(
    oper_status: u32,
    if_type: u32,
    tunnel_type: u32,
    status_flags: u8,
    media_connect_state: u32,
) -> bool {
    const HARDWARE_INTERFACE: u8 = 0x01;
    // 过滤驱动(0x02)、已断开(0x08)、已暂停(0x10)、低电(0x20)、虚拟端点(0x40/0x80)一律排除
    const REJECTED_FLAGS: u8 = 0x02 | 0x08 | 0x10 | 0x20 | 0x40 | 0x80;
    oper_status == 1
        && (if_type == 6 || if_type == 71)
        && tunnel_type == 0
        && (status_flags & HARDWARE_INTERFACE) != 0
        && (status_flags & REJECTED_FLAGS) == 0
        && media_connect_state != 2
}

/// 发送给灵动岛前端的轻量遥测快照。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySnapshot {
    /// "ready" | "warmingUp" | "unavailable" | "disabled"
    pub net_state: String,
    pub down_bps: Option<u64>,
    pub up_bps: Option<u64>,
    pub cpu_percent: Option<u8>,
    pub gpu_percent: Option<u8>,
    pub gpu_temp_c: Option<u8>,
    pub gpu_vram_used_mb: Option<u32>,
    pub gpu_vram_total_mb: Option<u32>,
    pub gpu_vram_percent: Option<u8>,
    pub memory_percent: Option<u8>,
}

impl TelemetrySnapshot {
    /// 生成全字段置空的禁用态快照，用于停采时一次性清除前端残留的旧温度与占用率缓存。
    pub fn disabled() -> Self {
        Self {
            net_state: "disabled".to_string(),
            ..Self::default()
        }
    }
}

/// NVML 读取出的单帧显卡热与显存扩展指标。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GpuThermalVram {
    pub temp_c: Option<u8>,
    pub vram_used_mb: Option<u32>,
    pub vram_total_mb: Option<u32>,
    pub vram_percent: Option<u8>,
}

/// 显卡高温主动告警状态机（带迟滞回落与冷却时间，避免游戏场景重复打扰）。
#[derive(Default)]
pub struct GpuOverheatTracker {
    overheating: bool,
    last_alert_sec: Option<u64>,
}

impl GpuOverheatTracker {
    pub const ALERT_ENTER_C: u8 = 86;
    pub const ALERT_RESET_C: u8 = 80;
    pub const COOLDOWN_SECS: u64 = 300;

    pub fn reset(&mut self) {
        self.overheating = false;
    }

    /// 推进一步温度观测，仅在首次跨过高温阈值且超出冷却时间时返回应播报的温度值。
    pub fn observe(&mut self, temp_c: Option<u8>, now_sec: u64) -> Option<u8> {
        let Some(temp) = temp_c else {
            return None;
        };
        if temp <= Self::ALERT_RESET_C {
            self.overheating = false;
            return None;
        }
        if temp >= Self::ALERT_ENTER_C && !self.overheating {
            let cooled = self
                .last_alert_sec
                .is_none_or(|prev| now_sec.saturating_sub(prev) >= Self::COOLDOWN_SECS);
            self.overheating = true;
            if cooled {
                self.last_alert_sec = Some(now_sec);
                return Some(temp);
            }
        }
        None
    }
}

/// 组合多种采样器的有状态采集器，单线程持有。
pub struct SystemSampler {
    origin: Instant,
    net: NetRateCalculator,
    cpu: CpuCalculator,
    gpu: platform::GpuEngineReader,
    nvml: platform::NvmlGpuReader,
}

impl Default for SystemSampler {
    fn default() -> Self {
        Self {
            origin: Instant::now(),
            net: NetRateCalculator::default(),
            cpu: CpuCalculator::default(),
            gpu: platform::GpuEngineReader::default(),
            nvml: platform::NvmlGpuReader::default(),
        }
    }
}

impl SystemSampler {
    pub fn reset(&mut self) {
        self.net.reset();
        self.cpu.reset();
        self.gpu.reset();
        self.nvml.reset();
    }

    pub fn sample(
        &mut self,
        want_net: bool,
        want_cpu: bool,
        want_gpu: bool,
        want_memory: bool,
    ) -> TelemetrySnapshot {
        let now_us = self.origin.elapsed().as_micros().min(u64::MAX as u128) as u64;

        let (net_state, down_bps, up_bps) = if !want_net {
            self.net.reset();
            ("disabled".to_string(), None, None)
        } else {
            match platform::read_network_counters() {
                Some(counters) => match self.net.sample(&counters, now_us) {
                    NetRateSample::Ready { down_bps, up_bps } => (
                        "ready".to_string(),
                        Some(down_bps.max(0.0).round() as u64),
                        Some(up_bps.max(0.0).round() as u64),
                    ),
                    NetRateSample::WarmingUp => ("warmingUp".to_string(), None, None),
                    NetRateSample::Unavailable => ("unavailable".to_string(), None, None),
                },
                None => {
                    self.net.reset();
                    ("unavailable".to_string(), None, None)
                }
            }
        };

        let cpu_percent = if !want_cpu {
            self.cpu.reset();
            None
        } else if let Some((idle, kernel, user)) = platform::read_system_times() {
            self.cpu.sample(idle, kernel, user, now_us)
        } else {
            self.cpu.reset();
            None
        };

        let (gpu_percent, gpu_extra) = if !want_gpu {
            self.gpu.reset();
            self.nvml.reset();
            (None, GpuThermalVram::default())
        } else {
            (self.gpu.sample(), self.nvml.sample())
        };

        let memory_percent = if !want_memory {
            None
        } else {
            platform::read_memory_status()
                .and_then(|(total, avail)| compute_memory_percent(total, avail))
        };

        TelemetrySnapshot {
            net_state,
            down_bps,
            up_bps,
            cpu_percent,
            gpu_percent,
            gpu_temp_c: gpu_extra.temp_c,
            gpu_vram_used_mb: gpu_extra.vram_used_mb,
            gpu_vram_total_mb: gpu_extra.vram_total_mb,
            gpu_vram_percent: gpu_extra.vram_percent,
            memory_percent,
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::{
        is_active_physical_adapter, AdapterCounter,
        GpuThermalVram,
    };
    use core::ffi::c_void;
    use std::mem::{offset_of, size_of};

    // PDH 常量（对应 Windows SDK pdh.h / pdhmsg.h）
    const PDH_FMT_DOUBLE: u32 = 0x0000_0200;
    const PDH_MORE_DATA: u32 = 0x8000_07D2;
    const PDH_CSTATUS_VALID_DATA: u32 = 0x0000_0000;
    const PDH_CSTATUS_NEW_DATA: u32 = 0x0000_0001;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct PdhFmtCounterValue {
        c_status: u32,
        double_value: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct PdhFmtCounterValueItemW {
        sz_name: *const u16,
        fmt_value: PdhFmtCounterValue,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    /// 对应 Windows SDK `netioapi.h` 中的 `MIB_IF_ROW2`（64 位布局固定为 1352 字节）。
    #[repr(C)]
    struct MibIfRow2 {
        interface_luid: u64,
        interface_index: u32,
        interface_guid: Guid,
        alias: [u16; 257],
        description: [u16; 257],
        physical_address_length: u32,
        physical_address: [u8; 32],
        permanent_physical_address: [u8; 32],
        mtu: u32,
        if_type: u32,
        tunnel_type: u32,
        media_type: u32,
        physical_medium_type: u32,
        access_type: u32,
        direction_type: u32,
        interface_and_oper_status_flags: u8,
        oper_status: u32,
        admin_status: u32,
        media_connect_state: u32,
        network_guid: Guid,
        connection_type: u32,
        transmit_link_speed: u64,
        receive_link_speed: u64,
        in_octets: u64,
        in_ucast_pkts: u64,
        in_nucast_pkts: u64,
        in_discards: u64,
        in_errors: u64,
        in_unknown_protos: u64,
        in_ucast_octets: u64,
        in_multicast_octets: u64,
        in_broadcast_octets: u64,
        out_octets: u64,
        out_ucast_pkts: u64,
        out_nucast_pkts: u64,
        out_discards: u64,
        out_errors: u64,
        out_ucast_octets: u64,
        out_multicast_octets: u64,
        out_broadcast_octets: u64,
        out_qlen: u64,
    }

    #[repr(C)]
    struct MibIfTable2 {
        num_entries: u32,
        table: [MibIfRow2; 1],
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn to_u64(self) -> u64 {
            ((self.high as u64) << 32) | (self.low as u64)
        }
    }

    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }

    const _: () = {
        assert!(size_of::<MibIfRow2>() == 1352);
        assert!(offset_of!(MibIfRow2, in_octets) == 1208);
        assert!(offset_of!(MibIfRow2, out_octets) == 1280);
        assert!(offset_of!(MibIfTable2, table) == 8);
        assert!(size_of::<MemoryStatusEx>() == 64);
        assert!(size_of::<PdhFmtCounterValue>() == 16);
        assert!(offset_of!(PdhFmtCounterValue, double_value) == 8);
        assert!(size_of::<PdhFmtCounterValueItemW>() == 24);
        assert!(offset_of!(PdhFmtCounterValueItemW, fmt_value) == 8);
    };

    #[link(name = "iphlpapi")]
    extern "system" {
        fn GetIfTable2(table: *mut *mut MibIfTable2) -> u32;
        fn FreeMibTable(memory: *mut c_void);
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemTimes(
            idle_time: *mut FileTime,
            kernel_time: *mut FileTime,
            user_time: *mut FileTime,
        ) -> i32;
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
        fn LoadLibraryExW(file_name: *const u16, file: *mut c_void, flags: u32) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, proc_name: *const u8) -> *mut c_void;
        fn FreeLibrary(module: *mut c_void) -> i32;
    }

    #[repr(C)]
    #[derive(Default)]
    struct NvmlMemory {
        total: u64,
        free: u64,
        used: u64,
    }

    type NvmlInitFn = unsafe extern "C" fn() -> i32;
    type NvmlShutdownFn = unsafe extern "C" fn() -> i32;
    type NvmlDeviceGetCountFn = unsafe extern "C" fn(*mut u32) -> i32;
    type NvmlDeviceGetHandleByIndexFn = unsafe extern "C" fn(u32, *mut *mut c_void) -> i32;
    type NvmlDeviceGetTemperatureFn = unsafe extern "C" fn(*mut c_void, u32, *mut u32) -> i32;
    type NvmlDeviceGetMemoryInfoFn = unsafe extern "C" fn(*mut c_void, *mut NvmlMemory) -> i32;

    /// 零依赖动态加载 NVIDIA `nvml.dll` 读取显卡核心温度与显存占用（<0.1ms/次，无 N 卡静默回退为空）。
    pub struct NvmlGpuReader {
        module: *mut c_void,
        initialized: bool,
        unavailable: bool,
        devices: Vec<*mut c_void>,
        shutdown_fn: Option<NvmlShutdownFn>,
        get_temp_fn: Option<NvmlDeviceGetTemperatureFn>,
        get_mem_fn: Option<NvmlDeviceGetMemoryInfoFn>,
    }

    impl Default for NvmlGpuReader {
        fn default() -> Self {
            Self {
                module: core::ptr::null_mut(),
                initialized: false,
                unavailable: false,
                devices: Vec::new(),
                shutdown_fn: None,
                get_temp_fn: None,
                get_mem_fn: None,
            }
        }
    }

    impl Drop for NvmlGpuReader {
        fn drop(&mut self) {
            self.reset();
        }
    }

    impl NvmlGpuReader {
        pub fn reset(&mut self) {
            self.devices.clear();
            if self.initialized {
                if let Some(shutdown) = self.shutdown_fn {
                    unsafe {
                        let _ = shutdown();
                    }
                }
                self.initialized = false;
            }
            if !self.module.is_null() {
                unsafe {
                    let _ = FreeLibrary(self.module);
                }
                self.module = core::ptr::null_mut();
            }
            self.shutdown_fn = None;
            self.get_temp_fn = None;
            self.get_mem_fn = None;
        }

        fn ensure_open(&mut self) -> bool {
            if self.initialized && !self.devices.is_empty() {
                return true;
            }
            if self.unavailable {
                return false;
            }
            self.reset();
            // 现代 NVIDIA 驱动把 nvml.dll 装在 System32：只在系统目录里按名查找，杜绝程序目录 /
            // 当前目录 / PATH 下的同名 DLL 劫持；旧驱动的 NVSMI 绝对路径作为回退，依赖项只从
            // 该 DLL 所在目录与 System32 解析。
            const LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR: u32 = 0x0000_0100;
            const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x0000_0800;
            let candidates: [(&str, u32); 2] = [
                ("nvml.dll", LOAD_LIBRARY_SEARCH_SYSTEM32),
                (
                    r"C:\Program Files\NVIDIA Corporation\NVSMI\nvml.dll",
                    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
                ),
            ];
            let mut module: *mut c_void = core::ptr::null_mut();
            for (path, flags) in candidates {
                let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
                let h = unsafe { LoadLibraryExW(wide.as_ptr(), core::ptr::null_mut(), flags) };
                if !h.is_null() {
                    module = h;
                    break;
                }
            }
            if module.is_null() {
                self.unavailable = true;
                return false;
            }
            unsafe {
                let p_init = GetProcAddress(module, b"nvmlInit_v2\0".as_ptr());
                let p_shutdown = GetProcAddress(module, b"nvmlShutdown\0".as_ptr());
                let p_count = GetProcAddress(module, b"nvmlDeviceGetCount_v2\0".as_ptr());
                let p_handle = GetProcAddress(module, b"nvmlDeviceGetHandleByIndex_v2\0".as_ptr());
                let p_temp = GetProcAddress(module, b"nvmlDeviceGetTemperature\0".as_ptr());
                let p_mem = GetProcAddress(module, b"nvmlDeviceGetMemoryInfo\0".as_ptr());
                if p_init.is_null()
                    || p_shutdown.is_null()
                    || p_count.is_null()
                    || p_handle.is_null()
                    || (p_temp.is_null() && p_mem.is_null())
                {
                    let _ = FreeLibrary(module);
                    self.unavailable = true;
                    return false;
                }
                let init_fn: NvmlInitFn = core::mem::transmute(p_init);
                let shutdown_fn: NvmlShutdownFn = core::mem::transmute(p_shutdown);
                let count_fn: NvmlDeviceGetCountFn = core::mem::transmute(p_count);
                let handle_fn: NvmlDeviceGetHandleByIndexFn = core::mem::transmute(p_handle);
                if init_fn() != 0 {
                    let _ = FreeLibrary(module);
                    self.unavailable = true;
                    return false;
                }
                let mut count = 0u32;
                let mut devices = Vec::new();
                if count_fn(&mut count) == 0 && count > 0 {
                    for idx in 0..count.min(8) {
                        let mut dev: *mut c_void = core::ptr::null_mut();
                        if handle_fn(idx, &mut dev) == 0 && !dev.is_null() {
                            devices.push(dev);
                        }
                    }
                }
                if devices.is_empty() {
                    let _ = shutdown_fn();
                    let _ = FreeLibrary(module);
                    self.unavailable = true;
                    return false;
                }
                self.module = module;
                self.initialized = true;
                self.devices = devices;
                self.shutdown_fn = Some(shutdown_fn);
                self.get_temp_fn = if p_temp.is_null() {
                    None
                } else {
                    Some(core::mem::transmute(p_temp))
                };
                self.get_mem_fn = if p_mem.is_null() {
                    None
                } else {
                    Some(core::mem::transmute(p_mem))
                };
                true
            }
        }

        pub fn sample(&mut self) -> GpuThermalVram {
            if !self.ensure_open() {
                return GpuThermalVram::default();
            }
            let mut max_temp: Option<u8> = None;
            let mut best_vram: Option<(u32, u32, u8)> = None;
            for &dev in &self.devices {
                if let Some(get_temp) = self.get_temp_fn {
                    let mut raw_temp = 0u32;
                    // NVML_TEMPERATURE_GPU = 0
                    if unsafe { get_temp(dev, 0, &mut raw_temp) } == 0 && raw_temp <= 150 {
                        let t = raw_temp as u8;
                        max_temp = Some(max_temp.map_or(t, |prev| prev.max(t)));
                    }
                }
                if let Some(get_mem) = self.get_mem_fn {
                    let mut mem = NvmlMemory::default();
                    if unsafe { get_mem(dev, &mut mem) } == 0 && mem.total > 0 {
                        let used_mb = (mem.used / (1024 * 1024)).min(u32::MAX as u64) as u32;
                        let total_mb = (mem.total / (1024 * 1024)).max(1).min(u32::MAX as u64) as u32;
                        let pct = ((mem.used as f64 / mem.total as f64) * 100.0)
                            .round()
                            .clamp(0.0, 100.0) as u8;
                        if best_vram.is_none_or(|(_, _, prev_pct)| pct >= prev_pct) {
                            best_vram = Some((used_mb, total_mb, pct));
                        }
                    }
                }
            }
            GpuThermalVram {
                temp_c: max_temp,
                vram_used_mb: best_vram.map(|v| v.0),
                vram_total_mb: best_vram.map(|v| v.1),
                vram_percent: best_vram.map(|v| v.2),
            }
        }
    }

    #[link(name = "pdh")]
    extern "system" {
        fn PdhOpenQueryW(
            data_source: *const u16,
            user_data: usize,
            query: *mut *mut c_void,
        ) -> u32;
        fn PdhAddEnglishCounterW(
            query: *mut c_void,
            full_counter_path: *const u16,
            user_data: usize,
            counter: *mut *mut c_void,
        ) -> u32;
        fn PdhCollectQueryData(query: *mut c_void) -> u32;
        fn PdhGetFormattedCounterArrayW(
            counter: *mut c_void,
            format: u32,
            buffer_size: *mut u32,
            item_count: *mut u32,
            item_buffer: *mut c_void,
        ) -> u32;
        fn PdhCloseQuery(query: *mut c_void) -> u32;
    }

    /// 持久化复用 PDH 查询句柄，低开销采集所有物理显卡的引擎占用率（<1ms/次）。
    pub struct GpuEngineReader {
        query: *mut c_void,
        counter: *mut c_void,
        warmed: bool,
        consecutive_errors: u8,
        /// 8 字节对齐缓冲区与活跃引擎聚合 Scratch，复用以消除每秒堆分配。
        buffer: Vec<u64>,
        scratch_name: String,
        scratch_totals: std::collections::HashMap<String, f64>,
    }

    impl Default for GpuEngineReader {
        fn default() -> Self {
            Self {
                query: core::ptr::null_mut(),
                counter: core::ptr::null_mut(),
                warmed: false,
                consecutive_errors: 0,
                buffer: Vec::new(),
                scratch_name: String::new(),
                scratch_totals: std::collections::HashMap::new(),
            }
        }
    }

    impl Drop for GpuEngineReader {
        fn drop(&mut self) {
            self.reset();
        }
    }

    impl GpuEngineReader {
        pub fn reset(&mut self) {
            if !self.query.is_null() {
                unsafe {
                    PdhCloseQuery(self.query);
                }
                self.query = core::ptr::null_mut();
            }
            self.counter = core::ptr::null_mut();
            self.warmed = false;
            self.consecutive_errors = 0;
            self.buffer.clear();
            self.buffer.shrink_to_fit();
            self.scratch_name.clear();
            self.scratch_name.shrink_to_fit();
            self.scratch_totals.clear();
            self.scratch_totals.shrink_to_fit();
        }

        fn ensure_open(&mut self) -> bool {
            if !self.query.is_null() && !self.counter.is_null() {
                return true;
            }
            self.reset();
            let mut query: *mut c_void = core::ptr::null_mut();
            let status = unsafe { PdhOpenQueryW(core::ptr::null(), 0, &mut query) };
            if status != 0 || query.is_null() {
                return false;
            }
            let path: Vec<u16> = "\\GPU Engine(*)\\Utilization Percentage\0"
                .encode_utf16()
                .collect();
            let mut counter: *mut c_void = core::ptr::null_mut();
            let add_status =
                unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) };
            if add_status != 0 || counter.is_null() {
                unsafe {
                    PdhCloseQuery(query);
                }
                return false;
            }
            self.query = query;
            self.counter = counter;
            self.warmed = false;
            true
        }

        pub fn sample(&mut self) -> Option<u8> {
            if !self.ensure_open() {
                return None;
            }
            let status = unsafe { PdhCollectQueryData(self.query) };
            if status != 0 {
                self.consecutive_errors = self.consecutive_errors.saturating_add(1);
                if self.consecutive_errors >= 3 {
                    self.reset();
                }
                return None;
            }
            self.consecutive_errors = 0;
            if !self.warmed {
                // 首次采集仅建立差分基线，下一拍返回准确占用率。
                self.warmed = true;
                return None;
            }

            let mut buffer_bytes: u32 = 0;
            let mut item_count: u32 = 0;
            let probe = unsafe {
                PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut buffer_bytes,
                    &mut item_count,
                    core::ptr::null_mut(),
                )
            };
            if probe != PDH_MORE_DATA || buffer_bytes == 0 || item_count == 0 {
                return None;
            }
            // 防御性上限（8 MiB / 65536 条实例），避免异常计数器撑爆内存。
            if buffer_bytes > 8 * 1024 * 1024 || item_count > 65_536 {
                return None;
            }

            let words = (buffer_bytes as usize).div_ceil(size_of::<u64>());
            if self.buffer.len() < words {
                self.buffer.resize(words, 0);
            }
            let mut actual_bytes = (self.buffer.len() * size_of::<u64>()) as u32;
            let mut actual_count: u32 = 0;
            let read = unsafe {
                PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut actual_bytes,
                    &mut actual_count,
                    self.buffer.as_mut_ptr() as *mut c_void,
                )
            };
            if read != 0 || actual_count == 0 {
                return None;
            }

            let max_items = (actual_bytes as usize) / size_of::<PdhFmtCounterValueItemW>();
            let count = (actual_count as usize).min(max_items);
            let items = unsafe {
                core::slice::from_raw_parts(
                    self.buffer.as_ptr() as *const PdhFmtCounterValueItemW,
                    count,
                )
            };

            let mut any_valid = false;
            self.scratch_totals.clear();
            for item in items {
                if item.fmt_value.c_status != PDH_CSTATUS_VALID_DATA
                    && item.fmt_value.c_status != PDH_CSTATUS_NEW_DATA
                {
                    continue;
                }
                let value = item.fmt_value.double_value;
                if !value.is_finite() || value < 0.0 {
                    continue;
                }
                any_valid = true;
                // 95% 以上空闲引擎读数为 0.0，直接跳过 UTF-16 解码与字符串分配
                if value <= 0.0 || item.sz_name.is_null() {
                    continue;
                }
                self.scratch_name.clear();
                unsafe {
                    let mut len = 0usize;
                    while len < 512 && *item.sz_name.add(len) != 0 {
                        len += 1;
                    }
                    let slice = core::slice::from_raw_parts(item.sz_name, len);
                    for ch in char::decode_utf16(slice.iter().copied()) {
                        let c = ch.unwrap_or(char::REPLACEMENT_CHARACTER);
                        self.scratch_name.push(c.to_ascii_lowercase());
                    }
                }
                let adapter = self
                    .scratch_name
                    .split_once("_luid_")
                    .map(|(_, rest)| rest.split_once("_eng_").map(|(a, _)| a).unwrap_or(rest))
                    .unwrap_or("gpu0");
                let engine = self
                    .scratch_name
                    .rsplit_once("_engtype_")
                    .map(|(_, eng)| eng)
                    .unwrap_or("other");
                let key = format!("{adapter}|{engine}");
                *self.scratch_totals.entry(key).or_insert(0.0) += value;
            }
            if !any_valid {
                return None;
            }
            let peak = self
                .scratch_totals
                .values()
                .copied()
                .fold(0.0_f64, |acc, v| acc.max(v));
            Some(peak.round().clamp(0.0, 100.0) as u8)
        }
    }

    pub fn read_network_counters() -> Option<Vec<AdapterCounter>> {
        if size_of::<MibIfRow2>() != 1352
            || offset_of!(MibIfRow2, in_octets) != 1208
            || offset_of!(MibIfTable2, table) != 8
        {
            return None;
        }
        let mut table: *mut MibIfTable2 = core::ptr::null_mut();
        unsafe {
            let status = GetIfTable2(&mut table);
            if status != 0 || table.is_null() {
                if !table.is_null() {
                    FreeMibTable(table as *mut c_void);
                }
                return None;
            }
            let result = (|| {
                let count = (*table).num_entries as usize;
                if count > 16_384 {
                    return None;
                }
                let first = core::ptr::addr_of!((*table).table) as *const MibIfRow2;
                let rows = core::slice::from_raw_parts(first, count);
                let mut counters = Vec::new();
                for row in rows {
                    if !is_active_physical_adapter(
                        row.oper_status,
                        row.if_type,
                        row.tunnel_type,
                        row.interface_and_oper_status_flags,
                        row.media_connect_state,
                    ) {
                        continue;
                    }
                    if row.interface_luid != 0 {
                        counters.push(AdapterCounter {
                            id: row.interface_luid,
                            in_octets: row.in_octets,
                            out_octets: row.out_octets,
                        });
                    }
                }
                Some(counters)
            })();
            FreeMibTable(table as *mut c_void);
            result
        }
    }

    pub fn read_system_times() -> Option<(u64, u64, u64)> {
        let mut idle = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
        if ok == 0 {
            None
        } else {
            Some((idle.to_u64(), kernel.to_u64(), user.to_u64()))
        }
    }

    pub fn read_memory_status() -> Option<(u64, u64)> {
        let mut status = MemoryStatusEx {
            length: size_of::<MemoryStatusEx>() as u32,
            memory_load: 0,
            total_phys: 0,
            avail_phys: 0,
            total_page_file: 0,
            avail_page_file: 0,
            total_virtual: 0,
            avail_virtual: 0,
            avail_extended_virtual: 0,
        };
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 || status.total_phys == 0 {
            None
        } else {
            Some((status.total_phys, status.avail_phys))
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::{AdapterCounter, GpuThermalVram};
    #[derive(Default)]
    pub struct GpuEngineReader;
    impl GpuEngineReader {
        pub fn reset(&mut self) {}
        pub fn sample(&mut self) -> Option<u8> {
            None
        }
    }
    #[derive(Default)]
    pub struct NvmlGpuReader;
    impl NvmlGpuReader {
        pub fn reset(&mut self) {}
        pub fn sample(&mut self) -> GpuThermalVram {
            GpuThermalVram::default()
        }
    }
    pub fn read_network_counters() -> Option<Vec<AdapterCounter>> {
        None
    }
    pub fn read_system_times() -> Option<(u64, u64, u64)> {
        None
    }
    pub fn read_memory_status() -> Option<(u64, u64)> {
        None
    }
}

/// 结合用户外观勾选与前端实时订阅需求，解析本轮需要采集的遥测维度；`demand` 为 `None` 时回退外观配置。
pub fn resolve_telemetry_sampling_flags(
    appearance_net: bool,
    appearance_cpu: bool,
    appearance_gpu: bool,
    appearance_memory: bool,
    demand: Option<(bool, bool, bool, bool)>,
) -> (bool, bool, bool, bool) {
    match demand {
        Some((d_net, d_cpu, d_gpu, d_mem)) => (
            appearance_net && d_net,
            appearance_cpu && d_cpu,
            appearance_gpu && d_gpu,
            appearance_memory && d_mem,
        ),
        None => (
            appearance_net,
            appearance_cpu,
            appearance_gpu,
            appearance_memory,
        ),
    }
}

/// 根据活跃状态、展开态与休眠细线态计算遥测分级轮询间隔（毫秒）。
pub fn compute_telemetry_poll_interval_ms(active: bool, expanded: bool, tucked: bool) -> u64 {
    if !active || tucked {
        2500
    } else if expanded {
        1800
    } else {
        1000
    }
}

/// 将网速字节/秒量化为前端 `formatCompactSpeed` 对应的显示档位键，
/// 用于过滤不改变界面文字的亚 KB/s 抖动，避免无意义 IPC 唤醒 WebView2 重绘。
pub fn speed_display_bucket(bps: Option<u64>) -> Option<u64> {
    let raw = bps?;
    let kb = raw as f64 / 1024.0;
    if kb < 1000.0 {
        // 0..999 KB/s 按整 KB 显示
        Some(kb.round() as u64)
    } else {
        let mb = kb / 1024.0;
        if mb < 100.0 {
            // 1.0..99.9 MB/s 按 0.1 MB 粒度编码
            Some(10_000 + (mb * 10.0).round() as u64)
        } else if mb < 1000.0 {
            // 100..999 MB/s 按整 MB 粒度编码
            Some(100_000 + mb.round() as u64)
        } else {
            // >= 1.0 GB/s 按 0.1 GB 粒度编码
            let gb = mb / 1024.0;
            Some(1_000_000 + (gb * 10.0).round() as u64)
        }
    }
}

/// 判定单个网速值所在的关键阈值分区（用于确保智能浮现 / 高速下载动效边界绝不漏推）。
fn speed_threshold_band(bps: Option<u64>) -> u8 {
    let v = bps.unwrap_or(0);
    if v >= 1024 * 1024 {
        3
    } else if v >= 64 * 1024 {
        2
    } else if v >= 32 * 1024 {
        1
    } else {
        0
    }
}

/// 判断本拍遥测样本是否处于平静低负载区间（网速 < 32KB/s 且 CPU/GPU/温度/内存均低于智能浮现维持线）。
pub fn is_snapshot_calm_idle(snap: &TelemetrySnapshot) -> bool {
    let net_calm = snap.down_bps.unwrap_or(0) < 32 * 1024 && snap.up_bps.unwrap_or(0) < 32 * 1024;
    let cpu_calm = snap.cpu_percent.unwrap_or(0) < 25;
    let gpu_calm = snap.gpu_percent.unwrap_or(0) < 25 && snap.gpu_temp_c.unwrap_or(0) < 74;
    let mem_calm = snap.memory_percent.unwrap_or(0) < 75;
    net_calm && cpu_calm && gpu_calm && mem_calm
}

/// 判定两拍遥测快照在前端视觉展示与状态机阈值上是否完全等价。
pub fn snapshots_display_equivalent(prev: &TelemetrySnapshot, next: &TelemetrySnapshot) -> bool {
    prev.net_state == next.net_state
        && speed_display_bucket(prev.down_bps) == speed_display_bucket(next.down_bps)
        && speed_display_bucket(prev.up_bps) == speed_display_bucket(next.up_bps)
        && speed_threshold_band(prev.down_bps) == speed_threshold_band(next.down_bps)
        && speed_threshold_band(prev.up_bps) == speed_threshold_band(next.up_bps)
        && prev.cpu_percent == next.cpu_percent
        && prev.gpu_percent == next.gpu_percent
        && prev.gpu_temp_c == next.gpu_temp_c
        && prev.gpu_vram_used_mb == next.gpu_vram_used_mb
        && prev.gpu_vram_total_mb == next.gpu_vram_total_mb
        && prev.gpu_vram_percent == next.gpu_vram_percent
        && prev.memory_percent == next.memory_percent
}

/// 判定本拍遥测样本是否需要向前端 `bar` 派发 `island-telemetry` 事件：
/// - `wave` 波形样式需要持续推进时间轴，始终派发；
/// - 首次采集或任意显示/阈值字段变化时立即派发；
/// - `smart` 模式下仅当上一拍与当前拍均已回落至平静低负载区间且显示等价时才抑制，保证 3 拍回落倒计时不卡住；
/// - `always` 模式下显示完全等价时直接跳过 IPC 与前端重绘。
pub fn should_emit_telemetry_snapshot(
    prev: Option<&TelemetrySnapshot>,
    next: &TelemetrySnapshot,
    mode: &str,
    style: &str,
) -> bool {
    if style == "wave" {
        return true;
    }
    let Some(old) = prev else {
        return true;
    };
    if !snapshots_display_equivalent(old, next) {
        return true;
    }
    if mode == "smart" && (!is_snapshot_calm_idle(old) || !is_snapshot_calm_idle(next)) {
        return true;
    }
    false
}

/// 在基础分级轮询间隔之上叠加静息降频策略：
/// 收起态连续平静低负载（非 `wave` 波形模式）时将间隔平滑放宽至 2000ms，
/// 一旦负载上升或展开/切设置即刻回落至 1000ms，显著降低 WebView2 静息重绘与 GPU 合成唤醒频次。
pub fn compute_adaptive_telemetry_poll_interval_ms(
    active: bool,
    expanded: bool,
    tucked: bool,
    calm_streak: u8,
    wave_style: bool,
) -> u64 {
    let base = compute_telemetry_poll_interval_ms(active, expanded, tucked);
    if active && !expanded && !tucked && !wave_style && calm_streak >= 2 {
        2000
    } else {
        base
    }
}

/// 全局最新有效遥测快照缓存与轻量唤醒信号，避免刚收起灵动岛时等待 1.8s 展开态轮询周期。
static LATEST_SNAPSHOT: std::sync::Mutex<Option<TelemetrySnapshot>> = std::sync::Mutex::new(None);
static TELEMETRY_WAKE: std::sync::OnceLock<(std::sync::Mutex<bool>, std::sync::Condvar)> =
    std::sync::OnceLock::new();

fn wake_pair() -> &'static (std::sync::Mutex<bool>, std::sync::Condvar) {
    TELEMETRY_WAKE.get_or_init(|| (std::sync::Mutex::new(false), std::sync::Condvar::new()))
}

/// 唤醒后台遥测线程立即执行下一轮采样（展开/收起或遥测设置变更时调用）。
pub fn notify_state_changed() {
    let (lock, cvar) = wake_pair();
    if let Ok(mut pending) = lock.lock() {
        *pending = true;
        cvar.notify_all();
    }
}

/// 返回最近一次有效的遥测快照缓存，供前端冷启动或刚切回显示态时零等待回填。
#[tauri::command]
pub fn get_telemetry_snapshot() -> Option<TelemetrySnapshot> {
    LATEST_SNAPSHOT.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn wait_poll_interval(sleep_ms: u64) {
    let (lock, cvar) = wake_pair();
    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (mut pending, _) = cvar
        .wait_timeout_while(
            guard,
            std::time::Duration::from_millis(sleep_ms),
            |flag| !*flag,
        )
        .unwrap_or_else(|e| e.into_inner());
    *pending = false;
}

/// 启动后台每秒按需遥测线程。关闭微读数、隐藏窗口或全屏收为细线时自动休眠。
pub fn start(app: tauri::AppHandle) {
    use crate::{windows, AppState};
    use std::sync::atomic::Ordering;
    use tauri::{Emitter, Manager};
    std::thread::Builder::new()
        .name("island-telemetry".into())
        .spawn(move || {
            let mut sampler = SystemSampler::default();
            let mut overheat = GpuOverheatTracker::default();
            let started = Instant::now();
            let mut was_active = false;
            let mut last_emitted: Option<TelemetrySnapshot> = None;
            let mut last_mode_style: Option<(String, String)> = None;
            let mut calm_streak: u8 = 0;
            while app.state::<AppState>().running.load(Ordering::Relaxed) {
                let state = app.state::<AppState>();
                let ui = state.ui.snapshot();
                let demand = state
                    .provider_demand
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let appearance = &ui.island_appearance;
                let demand_flags = if demand.synced {
                    Some((
                        demand.want_net,
                        demand.want_cpu,
                        demand.want_gpu,
                        demand.want_memory,
                    ))
                } else {
                    None
                };
                let (want_net, want_cpu, want_gpu, want_memory) = resolve_telemetry_sampling_flags(
                    appearance.telemetry_net,
                    appearance.telemetry_cpu,
                    appearance.telemetry_gpu,
                    appearance.telemetry_memory,
                    demand_flags,
                );
                let any_metric = want_net || want_cpu || want_gpu || want_memory;
                let mode_enabled =
                    matches!(appearance.telemetry_mode.as_str(), "smart" | "always") && any_metric;
                let native_bar_visible = crate::windows::is_window_visible_fast(&app, windows::BAR);
                let bar_visible = if demand.synced {
                    native_bar_visible && demand.bar_visible
                } else {
                    native_bar_visible
                };
                let tucked = if demand.synced {
                    demand.tucked || ui.fullscreen_suppressed
                } else {
                    ui.fullscreen_suppressed
                };
                let expanded = if demand.synced {
                    demand.expanded
                } else {
                    ui.island_expanded
                };
                let wave_style = appearance.telemetry_style == "wave";
                let active = mode_enabled && bar_visible && !tucked;

                if active {
                    was_active = true;
                    let mode_style = (
                        appearance.telemetry_mode.clone(),
                        appearance.telemetry_style.clone(),
                    );
                    if last_mode_style.as_ref() != Some(&mode_style) {
                        last_emitted = None;
                        calm_streak = 0;
                        last_mode_style = Some(mode_style);
                    }
                    let snapshot = sampler.sample(want_net, want_cpu, want_gpu, want_memory);
                    if is_snapshot_calm_idle(&snapshot) {
                        calm_streak = calm_streak.saturating_add(1);
                    } else {
                        calm_streak = 0;
                    }
                    if want_net {
                        crate::flclash::notify_telemetry_download_rate(
                            &app,
                            snapshot.down_bps.unwrap_or(0),
                            bar_visible && !tucked,
                        );
                    } else {
                        crate::flclash::notify_telemetry_idle(&app);
                    }
                    if want_gpu {
                        if let Some(hot_temp) = overheat.observe(snapshot.gpu_temp_c, started.elapsed().as_secs()) {
                            let vram_detail = match (snapshot.gpu_vram_used_mb, snapshot.gpu_vram_total_mb) {
                                (Some(used), Some(total)) if total > 0 => format!(
                                    " · 显存 {:.1}/{:.1} GB",
                                    used as f64 / 1024.0,
                                    total as f64 / 1024.0
                                ),
                                _ => String::new(),
                            };
                            let _ = app.emit_to(
                                windows::BAR,
                                "island-feedback",
                                serde_json::json!({
                                    "kind": "gpu-overheat",
                                    "label": format!("显卡高温 {hot_temp}°C"),
                                    "tooltip": format!("显卡核心温度达到 {hot_temp}°C{vram_detail}，请注意散热"),
                                    "urgent": true,
                                }),
                            );
                        }
                    } else {
                        overheat.reset();
                    }
                    *LATEST_SNAPSHOT.lock().unwrap_or_else(|e| e.into_inner()) = Some(snapshot.clone());
                    if should_emit_telemetry_snapshot(
                        last_emitted.as_ref(),
                        &snapshot,
                        &appearance.telemetry_mode,
                        &appearance.telemetry_style,
                    ) {
                        let _ = app.emit_to(windows::BAR, TELEMETRY_EVENT, &snapshot);
                        last_emitted = Some(snapshot);
                    }
                } else if was_active {
                    // 停采进入禁用态时仅向主胶囊发一次空态快照，清空前端残留的旧温度与占用率缓存。
                    was_active = false;
                    last_emitted = None;
                    last_mode_style = None;
                    calm_streak = 0;
                    sampler.reset();
                    overheat.reset();
                    *LATEST_SNAPSHOT.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    crate::flclash::notify_telemetry_idle(&app);
                    let disabled = TelemetrySnapshot::disabled();
                    let _ = app.emit_to(windows::BAR, TELEMETRY_EVENT, &disabled);
                } else {
                    calm_streak = 0;
                }

                let sleep_ms = compute_adaptive_telemetry_poll_interval_ms(
                    active,
                    expanded,
                    tucked,
                    calm_streak,
                    wave_style,
                );
                wait_poll_interval(sleep_ms);
            }
        })
        .ok();
}

// === TESTS ===
#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn net_calculator_warms_up_then_computes_exact_rates_and_rebases_on_change() {
        let mut calc = NetRateCalculator::default();
        let a1 = [AdapterCounter { id: 0x10, in_octets: 1_000, out_octets: 500 }];
        assert_eq!(calc.sample(&a1, 1_000_000), NetRateSample::WarmingUp);

        // 间隔过短（50ms）保持预热，不冲掉原基线
        let a_short = [AdapterCounter { id: 0x10, in_octets: 2_000, out_octets: 600 }];
        assert_eq!(calc.sample(&a_short, 1_050_000), NetRateSample::WarmingUp);

        // 1 秒后（相对于首次 1_000_000us）：下载 +102_400 字节，上传 +20_480 字节
        let a2 = [AdapterCounter { id: 0x10, in_octets: 103_400, out_octets: 20_980 }];
        match calc.sample(&a2, 2_000_000) {
            NetRateSample::Ready { down_bps, up_bps } => {
                assert!((down_bps - 102_400.0).abs() < 0.01);
                assert!((up_bps - 20_480.0).abs() < 0.01);
            }
            other => panic!("expected Ready, got {other:?}"),
        }

        // 计数器回绕重置时自动 rebase，不产生负数或超大溢出值
        let a_reset = [AdapterCounter { id: 0x10, in_octets: 100, out_octets: 50 }];
        assert_eq!(calc.sample(&a_reset, 3_000_000), NetRateSample::WarmingUp);

        // 活动网卡集合变化时自动 rebase
        let multi = [
            AdapterCounter { id: 0x10, in_octets: 200, out_octets: 100 },
            AdapterCounter { id: 0x20, in_octets: 5_000, out_octets: 1_000 },
        ];
        assert_eq!(calc.sample(&multi, 4_000_000), NetRateSample::WarmingUp);

        // 采样间隔超过 10 秒自动 rebase
        let multi_late = [
            AdapterCounter { id: 0x10, in_octets: 900, out_octets: 300 },
            AdapterCounter { id: 0x20, in_octets: 9_000, out_octets: 2_000 },
        ];
        assert_eq!(calc.sample(&multi_late, 15_000_000), NetRateSample::WarmingUp);
    }

    #[test]
    fn physical_adapter_filter_excludes_vpn_tunnels_virtual_and_disconnected() {
        // 标准活动物理 Wi-Fi (71) 与以太网 (6)
        assert!(is_active_physical_adapter(1, 71, 0, 0x01, 1));
        assert!(is_active_physical_adapter(1, 6, 0, 0x01, 1));
        // 隧道接口（VPN 等）必须排除
        assert!(!is_active_physical_adapter(1, 6, 1, 0x01, 1));
        assert!(!is_active_physical_adapter(1, 131, 0, 0x01, 1));
        // 非硬件接口（虚拟网卡 flags 缺少 0x01）必须排除
        assert!(!is_active_physical_adapter(1, 6, 0, 0x00, 1));
        // 含过滤驱动或暂停标记必须排除
        assert!(!is_active_physical_adapter(1, 6, 0, 0x01 | 0x02, 1));
        // 媒体已断开或非 Up 状态必须排除
        assert!(!is_active_physical_adapter(2, 6, 0, 0x01, 1));
        assert!(!is_active_physical_adapter(1, 6, 0, 0x01, 2));
    }

    #[test]
    fn cpu_calculator_subtracts_idle_from_kernel_plus_user() {
        let mut cpu = CpuCalculator::default();
        assert_eq!(cpu.sample(1_000, 1_200, 300, 1_000_000), None);
        // 经过 1s：idle +600, kernel +700（含 idle 600 + 内核忙 100）, user +300 => total=1000, busy=400 => 40%
        assert_eq!(cpu.sample(1_600, 1_900, 600, 2_000_000), Some(40));
        // 全空闲：idle +1000, kernel +1000, user +0 => 0%
        assert_eq!(cpu.sample(2_600, 2_900, 600, 3_000_000), Some(0));
        // 满载：idle +0, kernel +400, user +600 => 100%
        assert_eq!(cpu.sample(2_600, 3_300, 1_200, 4_000_000), Some(100));
    }

    #[test]
    fn memory_percentage_handles_bounds_safely() {
        assert_eq!(compute_memory_percent(0, 0), None);
        assert_eq!(compute_memory_percent(100, 120), None);
        assert_eq!(compute_memory_percent(16_000, 4_000), Some(75));
        assert_eq!(compute_memory_percent(16_000, 16_000), Some(0));
        assert_eq!(compute_memory_percent(16_000, 0), Some(100));
    }

    #[test]
    fn gpu_engine_aggregation_sums_per_engine_and_picks_adapter_peak() {
        assert_eq!(aggregate_gpu_engine_utilization(&[]), None);
        assert_eq!(
            aggregate_gpu_engine_utilization(&[
                ("pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D", f64::NAN),
                ("pid_2_luid_0x0_0x1_phys_0_eng_0_engtype_3D", -2.0),
            ]),
            None
        );
        // 同一适配器 3D 引擎多进程求和：24.4 + 10.2 = 34.6 -> 35%，高于 Copy 引擎 8.1%
        let samples = [
            ("pid_100_luid_0x00000000_0x00011ae1_phys_0_eng_0_engtype_3d", 24.4),
            ("pid_200_luid_0x00000000_0x00011ae1_phys_0_eng_0_engtype_3D", 10.2),
            ("pid_100_luid_0x00000000_0x00011ae1_phys_0_eng_4_engtype_Copy", 8.1),
            ("pid_300_luid_0x00000000_0x00022bf2_phys_0_eng_0_engtype_VideoDecode", 12.0),
        ];
        assert_eq!(aggregate_gpu_engine_utilization(&samples), Some(35));
        // 超过 100% 时安全截断到 100
        let saturated = [
            ("pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 70.0),
            ("pid_2_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 55.0),
        ];
        assert_eq!(aggregate_gpu_engine_utilization(&saturated), Some(100));
        // 全零空闲返回 Some(0)
        assert_eq!(
            aggregate_gpu_engine_utilization(&[
                ("pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 0.0),
            ]),
            Some(0)
        );
    }

    #[test]
    fn gpu_overheat_tracker_applies_hysteresis_and_cooldown() {
        let mut tracker = GpuOverheatTracker::default();
        assert_eq!(tracker.observe(Some(72), 10), None);
        assert_eq!(tracker.observe(Some(86), 20), Some(86));
        // 持续高温不重复打扰
        assert_eq!(tracker.observe(Some(89), 40), None);
        // 未降回重置阈值以下仍不重复触发
        assert_eq!(tracker.observe(Some(82), 60), None);
        assert_eq!(tracker.observe(Some(87), 80), None);
        // 降温至 <= 80°C 后重置，但在 5 分钟冷却期内仍静默
        assert_eq!(tracker.observe(Some(78), 100), None);
        assert_eq!(tracker.observe(Some(87), 200), None);
        // 超过冷却期后再升温触发
        assert_eq!(tracker.observe(Some(78), 350), None);
        assert_eq!(tracker.observe(Some(88), 360), Some(88));
    }

    #[test]
    fn resolves_sampling_flags_and_tiered_poll_intervals() {
        assert_eq!(
            resolve_telemetry_sampling_flags(true, true, false, true, None),
            (true, true, false, true)
        );
        assert_eq!(
            resolve_telemetry_sampling_flags(
                true,
                true,
                true,
                false,
                Some((true, false, true, true))
            ),
            (true, false, true, false)
        );
        assert_eq!(compute_telemetry_poll_interval_ms(true, false, false), 1000);
        assert_eq!(compute_telemetry_poll_interval_ms(true, true, false), 1800);
        assert_eq!(compute_telemetry_poll_interval_ms(true, false, true), 2500);
        assert_eq!(compute_telemetry_poll_interval_ms(false, false, false), 2500);

        // 静息自适应降频：收起态连续 2 拍平静低负载且非 wave 样式时放宽至 2000ms
        assert_eq!(compute_adaptive_telemetry_poll_interval_ms(true, false, false, 0, false), 1000);
        assert_eq!(compute_adaptive_telemetry_poll_interval_ms(true, false, false, 1, false), 1000);
        assert_eq!(compute_adaptive_telemetry_poll_interval_ms(true, false, false, 2, false), 2000);
        // wave 样式或展开态不受静息降频影响
        assert_eq!(compute_adaptive_telemetry_poll_interval_ms(true, false, false, 5, true), 1000);
        assert_eq!(compute_adaptive_telemetry_poll_interval_ms(true, true, false, 5, false), 1800);
    }

    #[test]
    fn telemetry_display_dedup_filters_sub_kb_jitter_and_preserves_meaningful_changes() {
        let base = TelemetrySnapshot {
            net_state: "ready".into(),
            down_bps: Some(14_100),
            up_bps: Some(1_100),
            cpu_percent: Some(12),
            gpu_percent: Some(4),
            gpu_temp_c: Some(45),
            gpu_vram_used_mb: Some(1200),
            gpu_vram_total_mb: Some(8192),
            gpu_vram_percent: Some(15),
            memory_percent: Some(48),
        };
        // 首次采集必发
        assert!(should_emit_telemetry_snapshot(None, &base, "always", "dots"));

        // 亚 KB 抖动（14_100 vs 14_250 均渲染为 14K/s）：always 模式下应跳过重复 IPC
        let jitter = TelemetrySnapshot {
            down_bps: Some(14_250),
            up_bps: Some(1_180),
            ..base.clone()
        };
        assert!(!should_emit_telemetry_snapshot(Some(&base), &jitter, "always", "dots"));
        // wave 样式必须每拍推送以推进折线时间轴
        assert!(should_emit_telemetry_snapshot(Some(&base), &jitter, "always", "wave"));

        // CPU 变化 1% 必须立即推送
        let cpu_changed = TelemetrySnapshot {
            cpu_percent: Some(13),
            ..base.clone()
        };
        assert!(should_emit_telemetry_snapshot(Some(&base), &cpu_changed, "always", "dots"));

        // 跨 32KB/s 智能阈值必须推送
        let cross_smart = TelemetrySnapshot {
            down_bps: Some(33 * 1024),
            ..base.clone()
        };
        assert!(should_emit_telemetry_snapshot(Some(&base), &cross_smart, "smart", "dots"));

        // smart 模式高负载保持期间即使数值不变也继续推送以维持倒计时节奏
        let busy = TelemetrySnapshot {
            cpu_percent: Some(50),
            ..base.clone()
        };
        assert!(should_emit_telemetry_snapshot(Some(&busy), &busy, "smart", "dots"));
    }

    #[test]
    fn disabled_snapshot_resets_all_cached_telemetry_metrics() {
        let disabled = TelemetrySnapshot::disabled();
        assert_eq!(disabled.net_state, "disabled");
        assert_eq!(disabled.down_bps, None);
        assert_eq!(disabled.up_bps, None);
        assert_eq!(disabled.cpu_percent, None);
        assert_eq!(disabled.gpu_percent, None);
        assert_eq!(disabled.gpu_temp_c, None);
        assert_eq!(disabled.gpu_vram_used_mb, None);
        assert_eq!(disabled.gpu_vram_total_mb, None);
        assert_eq!(disabled.gpu_vram_percent, None);
        assert_eq!(disabled.memory_percent, None);
    }

    #[test]
    #[ignore]
    fn read_only_windows_telemetry_smoke() {
        let mut sampler = SystemSampler::default();
        let first = sampler.sample(true, true, true, true);
        assert!(matches!(first.net_state.as_str(), "warmingUp" | "unavailable"));
        assert!(first.memory_percent.is_some_and(|v| v <= 100));
        std::thread::sleep(Duration::from_millis(220));
        let second = sampler.sample(true, true, true, true);
        assert!(matches!(second.net_state.as_str(), "ready" | "unavailable"));
        assert!(second.cpu_percent.is_some_and(|v| v <= 100));
        assert!(second.gpu_percent.is_some_and(|v| v <= 100));
        assert!(second.memory_percent.is_some_and(|v| v <= 100));
        println!(
            "telemetry smoke: cpu={:?}% gpu={:?}% temp={:?}C vram={:?}/{:?}MiB ({:?}%) mem={:?}%",
            second.cpu_percent,
            second.gpu_percent,
            second.gpu_temp_c,
            second.gpu_vram_used_mb,
            second.gpu_vram_total_mb,
            second.gpu_vram_percent,
            second.memory_percent
        );
    }
}
