//! 灵动岛光标避让（Cursor Dodge）状态机、物理坐标换算与自适应低功耗轮询线程。
//!
//! 设计目标：
//! - 仅当「仅底部正上方上滑」进入胶囊时允许悬停展开（`BottomHoverAllowed`），
//!   左右逼近、顶部压入或斜向平扫均自动触发方案 A 避让（优先水平滑开 `SlideAway`，
//!   空间不足或继续追逐滑开后胶囊则升级为窗口鼠标穿透 `Passthrough`）；
//! - 左右逼近需持续满 120ms 意图确认缓冲（`APPROACH_DWELL_MS`）才触发避让，防止快速斜穿乱跳；
//! - 离开 44px 滞回缓冲带（大于 36px 进入边距）并持续 420ms 后平滑复位至 `Idle`，防止边界抽搐；
//! - 纯逻辑核心（`CORE_START`..`CORE_END`）仅依赖 `std` 与 `serde`，支持 100% 离线确定性单测；
//! - 宿主后台线程通过 `Condvar` 在禁用/隐藏/展开/全屏避让态下 0% CPU 休眠，激活态按 16ms/50ms 自适应轮询。

// === CORE_START ===

use serde::{Deserialize, Serialize};

/// 广播给前端灵动岛窗口的避让状态事件名。
pub const DODGE_STATE_EVENT: &str = "island-dodge-state";
/// 广播给前端灵动岛窗口的拖拽靠近自动张口事件名。
pub const ISLAND_DRAG_PROXIMITY_EVENT: &str = "island-drag-proximity";
/// 拖拽靠近扩大热区的水平单侧外扩边距（逻辑像素）。
pub const DRAG_PROXIMITY_MARGIN_X_LOGICAL: f64 = 90.0;
/// 拖拽靠近扩大热区的顶部垂直检测高度（逻辑像素，覆盖浮空与贴顶投放区）。
pub const DRAG_PROXIMITY_TOP_BAND_LOGICAL: f64 = 96.0;
/// 尚未同步或回退几何时的默认胶囊参考宽度（逻辑像素）。
pub const DRAG_PROXIMITY_FALLBACK_WIDTH_LOGICAL: f64 = 240.0;

/// 拖拽靠近热区事件载荷。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DragProximityPayload {
    pub active: bool,
    pub source: &'static str,
}

/// 左右预备感知区外扩距离（逻辑像素）。
pub const APPROACH_MARGIN_LOGICAL: f64 = 36.0;
/// 光标进入左右预备区或非底部直接横扫后，需持续满足该意图确认缓冲时长（毫秒）才触发避让。
pub const APPROACH_DWELL_MS: u64 = 120;
/// 顶部横向带下沿容差（逻辑像素，覆盖 `y <= capsule.bottom + 4px`）。
pub const TOP_BAND_EXTRA_LOGICAL: f64 = 4.0;
/// 滞回复位缓冲带外扩距离（逻辑像素，大于进入边距 36px 以形成真正滞回防抽搐）。
pub const RESTORE_BUFFER_LOGICAL: f64 = 44.0;
/// 离开滞回缓冲带后需持续保持的复位冷静期（毫秒）。
pub const RESTORE_HOLD_MS: u64 = 420;
/// 水平滑开额外净空（逻辑像素），目标逻辑位移 = `ceil_even(capsule_width + 24.0)`。
pub const SLIDE_CLEARANCE_LOGICAL: f64 = 24.0;
/// 紧凑屏幕下允许的最小水平滑开净空（逻辑像素），确保滑开后与原胶囊严格分离、零重叠且不轻易误降级穿透。
pub const SLIDE_MIN_CLEARANCE_LOGICAL: f64 = 16.0;
/// `SlideAway` 状态下光标逼近滑开后胶囊的追逐升级边距（逻辑像素）。
pub const SLIDE_CHASE_MARGIN_LOGICAL: f64 = 10.0;
/// 刚触发 `SlideAway` 后的短追逐保护宽限期（毫秒，配合 290ms 丝滑闪开曲线），避免滑开起步误升级为穿透。
pub const SLIDE_CHASE_GRACE_MS: u64 = 240;
/// 光标处于工作区顶部该逻辑高度带内时启用 16ms 高频轮询。
pub const ACTIVE_POLL_BAND_LOGICAL: f64 = 140.0;
/// `Idle` 状态下光标距工作区顶边超过该逻辑高度时放宽至 120ms 低功耗轮询（140..=240 保持 50ms 过渡）。
pub const FAR_IDLE_POLL_BAND_LOGICAL: f64 = 240.0;
/// 收起态未激活光标避让且鼠标左键未按下时的温和空闲等待间隔（毫秒）。
pub const POLL_DORMANT_DRAG_WATCH_MS: u64 = 180;

/// 底部正常悬停激活后允许光标在胶囊周围保持的容差（逻辑像素）。
const BOTTOM_HOVER_HOLD_TOLERANCE_LOGICAL: f64 = 6.0;
/// 轮询间隔：活跃态（16ms ≈ 60Hz）、中距预备态（50ms = 20Hz）与远距空闲态（120ms ≈ 8.3Hz）。
const POLL_FAST_MS: u64 = 16;
const POLL_IDLE_MID_MS: u64 = 50;
const POLL_IDLE_FAR_MS: u64 = 120;

/// 灵动岛光标避让状态机模式。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DodgeMode {
    Idle,
    BottomHoverAllowed,
    SlideAway,
    Passthrough,
}

/// 光标逼近胶囊的方向来源。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ApproachSide {
    None,
    Left,
    Right,
    Top,
    Bottom,
}

/// 屏幕物理像素点（支持副屏负坐标）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PhysPoint {
    pub x: i32,
    pub y: i32,
}

/// 屏幕物理像素矩形（闭区间判定 `[left..=right, top..=bottom]`，支持副屏负坐标）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PhysRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl PhysRect {
    /// 判断点是否落在矩形范围内（含边界）。
    pub fn contains(self, point: PhysPoint) -> bool {
        point.x >= self.left
            && point.x <= self.right
            && point.y >= self.top
            && point.y <= self.bottom
    }

    /// 返回向四周外扩指定物理像素后的新矩形。
    pub fn expand(self, margin: i32) -> Self {
        Self {
            left: self.left.saturating_sub(margin),
            top: self.top.saturating_sub(margin),
            right: self.right.saturating_add(margin),
            bottom: self.bottom.saturating_add(margin),
        }
    }

    /// 返回沿水平方向平移指定物理像素后的新矩形。
    pub fn offset_x(self, dx: i32) -> Self {
        Self {
            left: self.left.saturating_add(dx),
            top: self.top,
            right: self.right.saturating_add(dx),
            bottom: self.bottom,
        }
    }
}

/// 灵动岛在当前显示器上的物理坐标几何描述。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DodgeScreenGeometry {
    /// 原始未偏移的胶囊在屏幕上的物理矩形
    pub capsule: PhysRect,
    /// BAR 窗口（舞台）在屏幕上的物理矩形
    pub stage: PhysRect,
    /// 当前显示器工作区（物理像素，支持副屏负坐标）
    pub work_area: PhysRect,
    /// 当前显示器缩放因子（如 1.0 / 1.25 / 1.5 / 2.0）
    pub scale_factor: f64,
}

/// 前端同步过来的胶囊几何与启用上下文（逻辑像素）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DodgeContext {
    pub enabled: bool,
    pub capsule_x: f64,
    pub capsule_y: f64,
    pub capsule_width: f64,
    pub capsule_height: f64,
    pub stage_width: f64,
    pub stage_height: f64,
    pub anchor: String,
    #[serde(default)]
    pub seq: u64,
}

/// 同步给前端与宿主窗口控制层的避让状态载荷。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DodgeStatePayload {
    pub mode: DodgeMode,
    /// 水平滑开偏移量（逻辑像素，偶数对齐；右移 > 0，左移 < 0；Idle / BottomHoverAllowed 为 0）
    pub offset_px: i32,
    pub approach: ApproachSide,
    pub passthrough: bool,
    pub allow_bottom_hover: bool,
    /// 后端单调递增状态序号，用于前端丢弃乱序到达的旧状态事件（0 表示纯逻辑测试未盖章载荷）。
    #[serde(default)]
    pub state_seq: u64,
}

impl DodgeStatePayload {
    /// 构造默认静默空闲态载荷。
    pub fn idle() -> Self {
        Self {
            mode: DodgeMode::Idle,
            offset_px: 0,
            approach: ApproachSide::None,
            passthrough: false,
            allow_bottom_hover: false,
            state_seq: 0,
        }
    }

    /// 比较两份载荷的视觉与交互语义是否一致（忽略对外广播单调序号 `state_seq`）。
    pub fn same_visual_state(&self, other: &Self) -> bool {
        self.mode == other.mode
            && self.offset_px == other.offset_px
            && self.approach == other.approach
            && self.passthrough == other.passthrough
            && self.allow_bottom_hover == other.allow_bottom_hover
    }
}

impl Default for DodgeStatePayload {
    fn default() -> Self {
        Self::idle()
    }
}

/// 校验上下文序号（`seq == 0` 或单调不减时接受，防止乱序旧包回退状态）。
pub fn should_accept_context_seq(next_seq: u64, last_seq: u64) -> bool {
    next_seq == 0 || next_seq >= last_seq
}

/// 应用前端上下文序号并在收到 `0`（如 WebView 卸载/重载复位哨兵）时归零高水位，防止重载后丢包。
pub fn apply_context_seq(next_seq: u64, last_seq: &mut u64) -> bool {
    if !should_accept_context_seq(next_seq, *last_seq) {
        return false;
    }
    *last_seq = next_seq;
    true
}

/// 校验对外状态事件单调序号：仅接受严格更新的状态包，丢弃并发乱序的旧事件。
pub fn should_accept_state_seq(next_seq: u64, last_seq: u64) -> bool {
    next_seq == 0 || next_seq > last_seq
}

/// 判断连续采样失败（如锁屏/UAC/显示器热插拔导致 `GetCursorPos`/`work_area` 返回 `None`）是否应立即安全复位。
pub fn should_self_heal_on_sample_failure(
    consecutive_failures: u8,
    applied_passthrough: bool,
    mode: DodgeMode,
) -> bool {
    if applied_passthrough {
        return true;
    }
    consecutive_failures >= 3 && mode != DodgeMode::Idle
}

/// 综合前后端运行条件判定光标避让是否应当生效（任意 POP 弹层如系统舱托盘抽屉打开期间严格暂停）。
pub fn is_dodge_effective(
    ctx_enabled: bool,
    avoid_fullscreen: bool,
    island_expanded: bool,
    fullscreen_suppressed: bool,
    panel_open: bool,
    bar_visible: bool,
) -> bool {
    ctx_enabled
        && !avoid_fullscreen
        && !island_expanded
        && !fullscreen_suppressed
        && !panel_open
        && bar_visible
}

/// 判定当前避让模式是否已处于主动躲避态（水平滑开或穿透）。
pub fn is_actively_dodged(mode: DodgeMode) -> bool {
    matches!(mode, DodgeMode::SlideAway | DodgeMode::Passthrough)
}

/// 判定收起态下是否允许基于左键按下启发式检测外部文件拖拽靠近。
/// 已处于主动躲避态（`SlideAway` / `Passthrough`）期间禁用启发式张口，
/// 防止用户在浏览器顶部标签栏拖动标签时误弹投放舱；真实文件拖入仍由原生 OLE `IDropTarget` 接管。
pub fn is_drag_proximity_eligible(
    bar_visible: bool,
    island_expanded: bool,
    native_dragging: bool,
    shelf_dragging_out: bool,
    bar_shelf_dragging_out: bool,
    current_mode: DodgeMode,
) -> bool {
    bar_visible
        && !island_expanded
        && !native_dragging
        && !shelf_dragging_out
        && !bar_shelf_dragging_out
        && !is_actively_dodged(current_mode)
}

/// 判定是否应因鼠标按键按住（如从资源管理器/桌面拖拽文件靠近灵动岛）或已处于文件拖入态而挂起光标避让。
/// 已主动躲避（`SlideAway` / `Passthrough`）期间仅真实文件拖入才挂起复位，
/// 避免用户点击或拖动顶部浏览器标签时灵动岛误弹回原位撞手。
pub fn should_suspend_dodge_for_pointer_drag(
    current_mode: DodgeMode,
    pointer_button_down: bool,
    file_drag_active: bool,
) -> bool {
    if file_drag_active {
        return true;
    }
    if is_actively_dodged(current_mode) {
        return false;
    }
    pointer_button_down
}

/// 计算拖拽靠近自动张口的扩大热区（物理坐标）：胶囊水平左右各外扩 `90` 逻辑像素，垂直覆盖顶部 `0..=96` 逻辑像素。
pub fn compute_drag_proximity_zone(
    ctx_opt: Option<&DodgeContext>,
    bar_origin: PhysPoint,
    bar_size: (u32, u32),
    work_area: PhysRect,
    scale_factor: f64,
) -> Option<PhysRect> {
    let work_w = work_area.right.saturating_sub(work_area.left);
    let work_h = work_area.bottom.saturating_sub(work_area.top);
    if !scale_factor.is_finite() || scale_factor <= 0.0 || work_w <= 0 || work_h <= 0 {
        return None;
    }
    let margin_x = logical_to_phys(DRAG_PROXIMITY_MARGIN_X_LOGICAL, scale_factor);
    let top_band = logical_to_phys(DRAG_PROXIMITY_TOP_BAND_LOGICAL, scale_factor).max(1);
    let (base_left, base_right) = if let Some(geom) =
        ctx_opt.and_then(|ctx| build_screen_geometry(ctx, bar_origin, bar_size, work_area, scale_factor))
    {
        (geom.capsule.left, geom.capsule.right)
    } else {
        let w_i32 = i32::try_from(bar_size.0).ok().unwrap_or(0);
        let fallback_half = logical_to_phys(DRAG_PROXIMITY_FALLBACK_WIDTH_LOGICAL * 0.5, scale_factor);
        let center_x = if w_i32 > 0 {
            bar_origin.x.saturating_add(w_i32 / 2)
        } else {
            work_area.left.saturating_add(work_w / 2)
        };
        (
            center_x.saturating_sub(fallback_half),
            center_x.saturating_add(fallback_half),
        )
    };
    let left = base_left.saturating_sub(margin_x).max(work_area.left);
    let right = base_right.saturating_add(margin_x).min(work_area.right);
    let top = work_area.top;
    let bottom = work_area.top.saturating_add(top_band).min(work_area.bottom);
    Some(PhysRect {
        left,
        top,
        right: right.max(left),
        bottom: bottom.max(top),
    })
}

/// 外部拖拽靠近顶部热区状态机（防内部点击误触，离开热区或松开左键即立即退出）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DragProximityTracker {
    prev_lbutton_down: bool,
    drag_started_outside: bool,
    active: bool,
}

impl DragProximityTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    /// 推进一次轮询采样；仅当激活态发生切换时返回 `Some(next_active)`。
    pub fn step(&mut self, eligible: bool, lbutton_down: bool, in_zone: bool) -> Option<bool> {
        if !lbutton_down {
            self.prev_lbutton_down = false;
            self.drag_started_outside = false;
            if self.active {
                self.active = false;
                return Some(false);
            }
            return None;
        }
        if !eligible {
            self.prev_lbutton_down = true;
            self.drag_started_outside = false;
            if self.active {
                self.active = false;
                return Some(false);
            }
            return None;
        }
        if !self.prev_lbutton_down {
            // 仅当左键在扩大热区外部按下再拖入时才激活张口，彻底避免内部点击/拖窗误触。
            self.drag_started_outside = !in_zone;
            self.prev_lbutton_down = true;
            return None;
        }
        let next_active = self.drag_started_outside && in_zone;
        if next_active != self.active {
            self.active = next_active;
            return Some(next_active);
        }
        None
    }
}

/// 将逻辑上下文与 `BAR` 窗口物理位置/尺寸、工作区及 DPI 缩放合成为屏幕物理几何。
///
/// 会过滤非有限浮点值、`<= 0` 的尺寸与退化工作区；完全兼容多屏/副屏负坐标。
pub fn build_screen_geometry(
    ctx: &DodgeContext,
    bar_origin: PhysPoint,
    bar_size: (u32, u32),
    work_area: PhysRect,
    scale_factor: f64,
) -> Option<DodgeScreenGeometry> {
    if !scale_factor.is_finite() || scale_factor <= 0.0 {
        return None;
    }
    if !ctx.capsule_x.is_finite()
        || !ctx.capsule_y.is_finite()
        || !ctx.capsule_width.is_finite()
        || !ctx.capsule_height.is_finite()
        || !ctx.stage_width.is_finite()
        || !ctx.stage_height.is_finite()
    {
        return None;
    }
    if ctx.capsule_width <= 0.0
        || ctx.capsule_height <= 0.0
        || ctx.stage_width <= 0.0
        || ctx.stage_height <= 0.0
    {
        return None;
    }
    if bar_size.0 == 0 || bar_size.1 == 0 {
        return None;
    }
    if work_area.right <= work_area.left || work_area.bottom <= work_area.top {
        return None;
    }

    let stage_w = i32::try_from(bar_size.0).ok()?;
    let stage_h = i32::try_from(bar_size.1).ok()?;

    // 防护：当 avoidFullscreen 开关切换或胶囊扩容导致前端 stage_width 变更、但 set_bar_size 尚未在 Win32 落地时，
    // 跳过该瞬态错位帧，避免拿新 capsule_x 叠加旧窗口尺寸算出越界胶囊坐标或误降级穿透。
    let expected_stage_w = (ctx.stage_width * scale_factor).round() as i32;
    let stage_tolerance_phys = (4.0 * scale_factor.max(1.0)).ceil() as i32;
    if (stage_w - expected_stage_w).abs() > stage_tolerance_phys {
        return None;
    }

    let cap_left = bar_origin
        .x
        .saturating_add((ctx.capsule_x * scale_factor).round() as i32);
    let cap_top = bar_origin
        .y
        .saturating_add((ctx.capsule_y * scale_factor).round() as i32);
    let cap_right = bar_origin
        .x
        .saturating_add(((ctx.capsule_x + ctx.capsule_width) * scale_factor).round() as i32)
        .max(cap_left.saturating_add(1));
    let cap_bottom = bar_origin
        .y
        .saturating_add(((ctx.capsule_y + ctx.capsule_height) * scale_factor).round() as i32)
        .max(cap_top.saturating_add(1));

    let stage = PhysRect {
        left: bar_origin.x,
        top: bar_origin.y,
        right: bar_origin.x.saturating_add(stage_w),
        bottom: bar_origin.y.saturating_add(stage_h),
    };

    Some(DodgeScreenGeometry {
        capsule: PhysRect {
            left: cap_left,
            top: cap_top,
            right: cap_right,
            bottom: cap_bottom,
        },
        stage,
        work_area,
        scale_factor,
    })
}

/// 根据光标纵坐标与当前避让模式计算自适应轮询间隔（毫秒）。
///
/// - 非 `Idle` 状态或光标位于工作区顶部 `140` 逻辑像素感知带内时返回 `16ms`；
/// - `Idle` 状态且光标位于 `140..=240` 逻辑像素中距过渡带时返回 `50ms`；
/// - `Idle` 状态且光标远离顶部超过 `240` 逻辑像素时放宽至 `120ms`。
pub fn poll_interval_ms(
    cursor_y: i32,
    work_area_top: i32,
    scale_factor: f64,
    mode: DodgeMode,
) -> u64 {
    if mode != DodgeMode::Idle {
        return POLL_FAST_MS;
    }
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let active_band_phys = (ACTIVE_POLL_BAND_LOGICAL * scale).round() as i32;
    if cursor_y <= work_area_top.saturating_add(active_band_phys) {
        return POLL_FAST_MS;
    }
    let far_band_phys = (FAR_IDLE_POLL_BAND_LOGICAL * scale).round() as i32;
    if cursor_y <= work_area_top.saturating_add(far_band_phys) {
        POLL_IDLE_MID_MS
    } else {
        POLL_IDLE_FAR_MS
    }
}

/// 判定当前轮次是否可在完全不触碰跨线程 `BAR` 窗口查询与显示器工作区的前提下直接休眠：
/// 当光标避让前置条件未开启、鼠标左键未按住、无活跃拖拽靠近态且状态机无残留偏移/穿透时返回 `true`。
#[allow(clippy::too_many_arguments)]
pub fn can_bypass_window_probe_when_dormant(
    ctx_enabled: bool,
    avoid_fullscreen: bool,
    island_expanded: bool,
    fullscreen_suppressed: bool,
    panel_open: bool,
    lbutton_held: bool,
    proximity_active: bool,
    has_active_dodge_state: bool,
) -> bool {
    let dodge_could_be_effective = ctx_enabled
        && !avoid_fullscreen
        && !island_expanded
        && !fullscreen_suppressed
        && !panel_open;
    !dodge_could_be_effective && !lbutton_held && !proximity_active && !has_active_dodge_state
}

/// 计算 `!effective_enabled` 时的休眠超时毫秒数；`None` 表示无需超时轮询（直接 `Condvar::wait` 直至唤醒）。
pub fn inactive_dodge_wait_ms(
    proximity_eligible: bool,
    lbutton_held: bool,
    proximity_active: bool,
) -> Option<u64> {
    if lbutton_held || proximity_active {
        Some(POLL_FAST_MS)
    } else if proximity_eligible {
        Some(POLL_DORMANT_DRAG_WATCH_MS)
    } else {
        None
    }
}

/// 向上取整到偶数像素（减去极小浮点容差避免二进制表示误差导致无端进位）。
fn ceil_even(value: f64) -> i32 {
    let adjusted = (value - 1e-6).ceil().max(2.0) as i32;
    if adjusted % 2 == 0 {
        adjusted
    } else {
        adjusted + 1
    }
}

/// 向下取整到偶数像素（不小于 0），用于紧凑屏幕下计算不越界的最大可用偶数位移。
fn floor_even(value: f64) -> i32 {
    if !value.is_finite() || value < 2.0 {
        return 0;
    }
    let floored = (value + 1e-6).floor() as i32;
    if floored % 2 == 0 {
        floored
    } else {
        floored.saturating_sub(1)
    }
}

/// 按显示器缩放将逻辑像素距离换算为物理像素整数。
fn logical_to_phys(logical: f64, scale_factor: f64) -> i32 {
    (logical * scale_factor).round() as i32
}

/// 在单侧可用物理净空 `avail_phys` 内计算安全偶数逻辑滑开距离：
/// 优先使用 `ceil_even(cap_w + SLIDE_CLEARANCE_LOGICAL)`；若略紧凑但仍 >= `ceil_even(cap_w + SLIDE_MIN_CLEARANCE_LOGICAL)`，
/// 则向下取偶采用不越界的最大安全位移；若确实无路可退则返回 `None`。
fn fit_side_slide_logical(cap_w_logical: f64, avail_phys: i32, scale: f64) -> Option<i32> {
    if avail_phys <= 0 {
        return None;
    }
    let ideal_logical = ceil_even(cap_w_logical + SLIDE_CLEARANCE_LOGICAL);
    if logical_to_phys(ideal_logical as f64, scale) <= avail_phys {
        return Some(ideal_logical);
    }
    let min_logical = ceil_even(cap_w_logical + SLIDE_MIN_CLEARANCE_LOGICAL);
    let mut candidate = floor_even(avail_phys as f64 / scale).min(ideal_logical);
    while candidate >= min_logical && logical_to_phys(candidate as f64, scale) > avail_phys {
        candidate -= 2;
    }
    (candidate >= min_logical).then_some(candidate)
}

/// 计算方案 A 的水平滑开安全逻辑位移（偶数对齐；右移 > 0，左移 < 0；屏幕边缘确实无路可退时返回 `None`）。
pub fn compute_slide_offset(
    approach: ApproachSide,
    dx: i32,
    geom: &DodgeScreenGeometry,
    scale: f64,
) -> Option<i32> {
    let cap_w_logical = ((geom.capsule.right - geom.capsule.left) as f64 / scale).max(1.0);
    let safe_left = geom.stage.left.max(geom.work_area.left);
    let safe_right = geom.stage.right.min(geom.work_area.right);

    let avail_right_phys = safe_right.saturating_sub(geom.capsule.right).max(0);
    let avail_left_phys = geom.capsule.left.saturating_sub(safe_left).max(0);

    let slide_right = fit_side_slide_logical(cap_w_logical, avail_right_phys, scale);
    let slide_left = fit_side_slide_logical(cap_w_logical, avail_left_phys, scale).map(|v| -v);

    match approach {
        ApproachSide::Left => slide_right,
        ApproachSide::Right => slide_left,
        ApproachSide::Top => {
            if dx >= 0 {
                slide_right.or(slide_left)
            } else {
                slide_left.or(slide_right)
            }
        }
        ApproachSide::None | ApproachSide::Bottom => None,
    }
}

/// 判断本次进入胶囊是否满足「仅从底部正上方上滑进入」条件，严格拒绝左下/右下平缓横扫擦入。
fn is_bottom_hover_entry(
    cursor: PhysPoint,
    capsule: PhysRect,
    last_outside: Option<PhysPoint>,
    dx: i32,
    dy: i32,
) -> bool {
    let Some(outside) = last_outside else {
        return false;
    };
    // 必须自胶囊底边下方向上移动进入
    if outside.y <= capsule.bottom || dy >= 0 {
        return false;
    }
    let seg_dx = (cursor.x - outside.x) as i64;
    let seg_dy = (cursor.y - outside.y) as i64;
    if seg_dy >= 0 {
        return false;
    }

    // 线段 last_outside -> cursor 穿过底边 y = capsule.bottom 时的横坐标必须落在胶囊宽度内
    let t = (capsule.bottom - outside.y) as f64 / seg_dy as f64;
    let x_cross = outside.x as f64 + (seg_dx as f64) * t;
    if x_cross < capsule.left as f64 || x_cross > capsule.right as f64 {
        return false;
    }

    let step_dx = (dx as i64).abs();
    let step_up = (-dy as i64).max(0);
    let seg_up = -seg_dy;

    // 从左下/右下外部进入时必须具备陡峭上滑倾角（>= 45°）；从正下方进入也需拒绝近乎水平擦边
    if outside.x < capsule.left || outside.x > capsule.right {
        seg_up >= seg_dx.abs() && step_up >= step_dx
    } else {
        seg_up.saturating_mul(2) >= seg_dx.abs() && step_up.saturating_mul(2) >= step_dx
    }
}

/// 当光标直接进入胶囊（跳过预备区或平缓擦边）且不符合底部悬停时，分类触发避让方向。
fn classify_direct_entry(
    cursor: PhysPoint,
    capsule: PhysRect,
    last_outside: Option<PhysPoint>,
    dx: i32,
    dy: i32,
) -> Option<ApproachSide> {
    if let Some(outside) = last_outside {
        // 胶囊因文本/多徽标/遥测扩容包住静止光标时，不应将 dx=0, dy=0 误判为顶部压入闪躲。
        if dx == 0 && dy == 0 && capsule.contains(outside) {
            return None;
        }
        if outside.x < capsule.left {
            Some(ApproachSide::Left)
        } else if outside.x > capsule.right {
            Some(ApproachSide::Right)
        } else if outside.y < capsule.top {
            Some(ApproachSide::Top)
        } else {
            // 位于底边下方但因平缓横扫被拒绝悬停：按水平移动方向归类左右逼近
            let eff_dx = if dx != 0 { dx } else { cursor.x - outside.x };
            if eff_dx > 0 {
                Some(ApproachSide::Left)
            } else if eff_dx < 0 {
                Some(ApproachSide::Right)
            } else {
                Some(ApproachSide::Top)
            }
        }
    } else if dx.abs() >= 2 && dx.abs() >= dy.abs() {
        // 初始便位于胶囊内部时，仅在发生明显横向扫动时才避让，静止/微动保持静默
        if dx > 0 {
            Some(ApproachSide::Left)
        } else {
            Some(ApproachSide::Right)
        }
    } else {
        None
    }
}

/// 按当前舞台与胶囊宽度钳制水平避让偏移量（逻辑像素），与前端 `clampDodgedRegionX` 保持同频，
/// 防止 `SlideAway` 偏移期间胶囊动态变宽导致偏移超出舞台边界并与 HRGN 错位。
pub fn clamp_logical_offset_in_stage(
    geom: &DodgeScreenGeometry,
    scale: f64,
    offset_px: i32,
) -> i32 {
    if offset_px == 0 {
        return 0;
    }
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let stage_w_phys = (geom.stage.right - geom.stage.left).max(1);
    let cap_w_phys = (geom.capsule.right - geom.capsule.left).clamp(1, stage_w_phys);
    let base_x_phys = (geom.capsule.left - geom.stage.left).max(0);
    let max_x_phys = (stage_w_phys - cap_w_phys).max(0);
    let desired_phys = base_x_phys.saturating_add(logical_to_phys(offset_px as f64, safe_scale));
    if desired_phys >= 0 && desired_phys <= max_x_phys {
        return offset_px;
    }
    let clamped_x_phys = desired_phys.clamp(0, max_x_phys);
    let clamped_delta_phys = clamped_x_phys - base_x_phys;
    ((clamped_delta_phys as f64) / safe_scale).round() as i32
}

/// 灵动岛光标避让纯逻辑状态机（无系统时间/Win32 依赖，由调用方显式注入 `now_ms`）。
#[derive(Clone, Debug)]
pub struct CursorDodgeMachine {
    mode: DodgeMode,
    offset_px: i32,
    approach: ApproachSide,
    passthrough: bool,
    allow_bottom_hover: bool,
    prev_cursor: Option<PhysPoint>,
    last_outside: Option<PhysPoint>,
    outside_since_ms: Option<u64>,
    /// 进入 `SlideAway` 态的时间戳（毫秒），用于短宽限期内区分真实追逐与原地停留。
    slide_started_ms: Option<u64>,
    /// 左右/顶部逼近意图确认缓冲计时 `(approach_side, started_ms)`。
    pending_approach: Option<(ApproachSide, u64)>,
}

impl Default for CursorDodgeMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl CursorDodgeMachine {
    /// 创建处于 `Idle` 状态的全新状态机实例。
    pub fn new() -> Self {
        Self {
            mode: DodgeMode::Idle,
            offset_px: 0,
            approach: ApproachSide::None,
            passthrough: false,
            allow_bottom_hover: false,
            prev_cursor: None,
            last_outside: None,
            outside_since_ms: None,
            slide_started_ms: None,
            pending_approach: None,
        }
    }

    /// 完全重置状态机及轨迹历史，返回静默 `Idle` 载荷。
    pub fn reset(&mut self) -> DodgeStatePayload {
        self.reset_to_idle();
        self.prev_cursor = None;
        self.last_outside = None;
        self.payload()
    }

    /// 导出当前对外状态载荷快照。
    pub fn payload(&self) -> DodgeStatePayload {
        DodgeStatePayload {
            mode: self.mode,
            offset_px: self.offset_px,
            approach: self.approach,
            passthrough: self.passthrough,
            allow_bottom_hover: self.allow_bottom_hover,
            state_seq: 0,
        }
    }

    /// 内部回到 `Idle`（保留 `prev_cursor` 与 `last_outside` 以维持连续轨迹判断）。
    fn reset_to_idle(&mut self) {
        self.mode = DodgeMode::Idle;
        self.offset_px = 0;
        self.approach = ApproachSide::None;
        self.passthrough = false;
        self.allow_bottom_hover = false;
        self.outside_since_ms = None;
        self.slide_started_ms = None;
        self.pending_approach = None;
    }

    /// 累积逼近意图确认缓冲时长，满 `APPROACH_DWELL_MS` 后才正式执行躲避。
    fn step_pending_approach(
        &mut self,
        side: ApproachSide,
        dx: i32,
        geom: &DodgeScreenGeometry,
        scale: f64,
        now_ms: u64,
    ) {
        let started_ms = match self.pending_approach {
            Some((prev_side, started)) if prev_side == side => started,
            _ => {
                self.pending_approach = Some((side, now_ms));
                now_ms
            }
        };
        if now_ms.saturating_sub(started_ms) >= APPROACH_DWELL_MS {
            self.pending_approach = None;
            self.apply_dodge(side, dx, geom, scale, now_ms);
        }
    }

    /// 按方案 A 解析避让动作：优先在安全舞台内水平滑开，仅在屏幕边缘确实无路可退时降级为窗口穿透。
    fn apply_dodge(
        &mut self,
        approach: ApproachSide,
        dx: i32,
        geom: &DodgeScreenGeometry,
        scale: f64,
        now_ms: u64,
    ) {
        let chosen_offset = compute_slide_offset(approach, dx, geom, scale);

        self.approach = approach;
        self.allow_bottom_hover = false;
        self.outside_since_ms = None;

        if let Some(offset_px) = chosen_offset {
            self.mode = DodgeMode::SlideAway;
            self.offset_px = offset_px;
            self.passthrough = false;
            self.slide_started_ms = Some(now_ms);
        } else {
            self.mode = DodgeMode::Passthrough;
            self.offset_px = 0;
            self.passthrough = true;
            self.slide_started_ms = None;
        }
    }

    /// 更新滞回复位倒计时：若离开全部缓冲带持续满 `RESTORE_HOLD_MS` 则回到 `Idle`。
    fn step_restore_debounce(&mut self, outside_buffers: bool, now_ms: u64) {
        if outside_buffers {
            match self.outside_since_ms {
                None => self.outside_since_ms = Some(now_ms),
                Some(since) if now_ms.saturating_sub(since) >= RESTORE_HOLD_MS => {
                    self.reset_to_idle();
                }
                Some(_) => {}
            }
        } else {
            self.outside_since_ms = None;
        }
    }

    /// 推进一步状态机判定并返回最新状态载荷（默认未按下鼠标按键，仅用于离线单测）。
    #[cfg(test)]
    pub fn step(
        &mut self,
        cursor: PhysPoint,
        geom: &DodgeScreenGeometry,
        now_ms: u64,
    ) -> DodgeStatePayload {
        self.step_with_pointer(cursor, geom, now_ms, false)
    }

    /// 推进一步状态机判定，并传入当前鼠标左右键是否按住：
    /// - `Idle` 态按住鼠标时不启动新的避让（避免拖拽文件路过时躲开）；
    /// - `SlideAway` / `Passthrough` 态按住鼠标在顶部标签工作带点击或拖动时保持躲避不弹回，
    ///   且绝不清空轨迹历史。
    pub fn step_with_pointer(
        &mut self,
        cursor: PhysPoint,
        geom: &DodgeScreenGeometry,
        now_ms: u64,
        pointer_button_down: bool,
    ) -> DodgeStatePayload {
        if geom.capsule.right <= geom.capsule.left || geom.capsule.bottom <= geom.capsule.top {
            return self.reset();
        }
        let scale = if geom.scale_factor.is_finite() && geom.scale_factor > 0.0 {
            geom.scale_factor
        } else {
            1.0
        };

        let approach_px = logical_to_phys(APPROACH_MARGIN_LOGICAL, scale).max(1);
        let top_extra_px = logical_to_phys(TOP_BAND_EXTRA_LOGICAL, scale);
        let restore_buf_px = logical_to_phys(RESTORE_BUFFER_LOGICAL, scale).max(1);
        let chase_margin_px = logical_to_phys(SLIDE_CHASE_MARGIN_LOGICAL, scale).max(1);
        let bottom_hover_tol_px = logical_to_phys(BOTTOM_HOVER_HOLD_TOLERANCE_LOGICAL, scale).max(1);

        let (dx, dy) = match self.prev_cursor {
            Some(prev) => (cursor.x - prev.x, cursor.y - prev.y),
            None => (0, 0),
        };

        let inside_capsule = geom.capsule.contains(cursor);

        match self.mode {
            DodgeMode::Idle => {
                if pointer_button_down {
                    self.pending_approach = None;
                } else if inside_capsule {
                    if is_bottom_hover_entry(cursor, geom.capsule, self.last_outside, dx, dy) {
                        self.pending_approach = None;
                        self.mode = DodgeMode::BottomHoverAllowed;
                        self.offset_px = 0;
                        self.approach = ApproachSide::Bottom;
                        self.passthrough = false;
                        self.allow_bottom_hover = true;
                        self.outside_since_ms = None;
                    } else if let Some(side) =
                        classify_direct_entry(cursor, geom.capsule, self.last_outside, dx, dy)
                    {
                        self.step_pending_approach(side, dx, geom, scale, now_ms);
                    } else if let Some((pending_side, _)) = self.pending_approach {
                        // 从预备区刚跨入胶囊内部且当帧无位移时，延续既有同侧 dwell 计时，避免重新清零等两遍
                        self.step_pending_approach(pending_side, dx, geom, scale, now_ms);
                    }
                } else {
                    let in_vertical_band = cursor.y
                        >= geom.capsule.top.saturating_sub(approach_px)
                        && cursor.y <= geom.capsule.bottom.saturating_add(top_extra_px);
                    if in_vertical_band {
                        let in_left_zone = cursor.x
                            >= geom.capsule.left.saturating_sub(approach_px)
                            && cursor.x < geom.capsule.left;
                        let in_right_zone = cursor.x > geom.capsule.right
                            && cursor.x <= geom.capsule.right.saturating_add(approach_px);

                        if in_left_zone {
                            if dx < -1 {
                                self.pending_approach = None;
                            } else if dx > 0
                                || matches!(self.pending_approach, Some((ApproachSide::Left, _)))
                            {
                                self.step_pending_approach(
                                    ApproachSide::Left,
                                    dx,
                                    geom,
                                    scale,
                                    now_ms,
                                );
                            } else {
                                self.pending_approach = None;
                            }
                        } else if in_right_zone {
                            if dx > 1 {
                                self.pending_approach = None;
                            } else if dx < 0
                                || matches!(self.pending_approach, Some((ApproachSide::Right, _)))
                            {
                                self.step_pending_approach(
                                    ApproachSide::Right,
                                    dx,
                                    geom,
                                    scale,
                                    now_ms,
                                );
                            } else {
                                self.pending_approach = None;
                            }
                        } else {
                            self.pending_approach = None;
                        }
                    } else {
                        self.pending_approach = None;
                    }
                }
            }
            DodgeMode::BottomHoverAllowed => {
                let hold_rect = geom.capsule.expand(bottom_hover_tol_px);
                if !hold_rect.contains(cursor) {
                    self.reset_to_idle();
                }
            }
            DodgeMode::SlideAway => {
                // 胶囊在滑开期间若因遥测/徽标动态变宽，按舞台边界钳制偏移量，与前端 CSS/HRGN 同频零错位。
                self.offset_px = clamp_logical_offset_in_stage(geom, scale, self.offset_px);
                let offset_phys = logical_to_phys(self.offset_px as f64, scale);
                let shifted = geom.capsule.offset_x(offset_phys);
                // 限制追逐外扩边距绝不超过原胶囊与滑开胶囊间隙的一半，确保停留在原胶囊内绝不误触发追逐穿透。
                let gap_phys = if self.offset_px > 0 {
                    shifted.left.saturating_sub(geom.capsule.right).max(0)
                } else {
                    geom.capsule.left.saturating_sub(shifted.right).max(0)
                };
                let effective_chase_margin = chase_margin_px.min((gap_phys / 2).max(1));
                let in_chase_zone = !inside_capsule && shifted.expand(effective_chase_margin).contains(cursor);
                let in_grace = self
                    .slide_started_ms
                    .is_some_and(|started| now_ms.saturating_sub(started) < SLIDE_CHASE_GRACE_MS);
                let moving_toward_shifted =
                    (self.offset_px > 0 && dx > 0) || (self.offset_px < 0 && dx < 0);
                let chasing_shifted = in_chase_zone
                    && (!in_grace || shifted.contains(cursor) || moving_toward_shifted);
                if chasing_shifted {
                    // 光标继续追逐滑开后的胶囊：保留当前偏移量并立即升级为窗口穿透
                    self.mode = DodgeMode::Passthrough;
                    self.passthrough = true;
                    self.allow_bottom_hover = false;
                    self.outside_since_ms = None;
                } else {
                    let orig_buf = geom.capsule.expand(restore_buf_px);
                    let shifted_buf = shifted.expand(restore_buf_px);
                    let holding_in_top_strip = pointer_button_down
                        && cursor.y >= geom.work_area.top.saturating_sub(restore_buf_px)
                        && cursor.y <= geom.capsule.bottom.saturating_add(restore_buf_px);
                    let outside_buffers = !holding_in_top_strip
                        && !orig_buf.contains(cursor)
                        && !shifted_buf.contains(cursor);
                    self.step_restore_debounce(outside_buffers, now_ms);
                }
            }
            DodgeMode::Passthrough => {
                self.offset_px = clamp_logical_offset_in_stage(geom, scale, self.offset_px);
                let orig_buf = geom.capsule.expand(restore_buf_px);
                let in_shifted_buf = if self.offset_px != 0 {
                    let offset_phys = logical_to_phys(self.offset_px as f64, scale);
                    geom.capsule
                        .offset_x(offset_phys)
                        .expand(restore_buf_px)
                        .contains(cursor)
                } else {
                    false
                };
                let holding_in_top_strip = pointer_button_down
                    && cursor.y >= geom.work_area.top.saturating_sub(restore_buf_px)
                    && cursor.y <= geom.capsule.bottom.saturating_add(restore_buf_px);
                let outside_buffers =
                    !holding_in_top_strip && !orig_buf.contains(cursor) && !in_shifted_buf;
                self.step_restore_debounce(outside_buffers, now_ms);
            }
        }

        self.prev_cursor = Some(cursor);
        if !inside_capsule {
            self.last_outside = Some(cursor);
        }

        self.payload()
    }
}

// === CORE_END ===

use std::sync::{
    atomic::Ordering,
    Condvar, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

struct Inner {
    context: Option<DodgeContext>,
    last_seq: u64,
    machine: CursorDodgeMachine,
    applied_passthrough: bool,
    last_emitted: Option<DodgeStatePayload>,
    /// 对外发射状态单调递增序号（在锁内分配，确保主线程严格按最新权威态串行广播）。
    state_seq: u64,
    /// 主线程已实际通过 `emit_to` 广播出去的最高状态序号。
    last_dispatched_seq: u64,
    /// 连续采样失败计数（用于锁屏/UAC/热插拔异常态自动释放穿透与偏移）。
    consecutive_sample_failures: u8,
    drag_proximity: DragProximityTracker,
    wake_epoch: u64,
    stopped: bool,
    worker_started: bool,
    worker_handle: Option<std::thread::JoinHandle<()>>,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            context: None,
            last_seq: 0,
            machine: CursorDodgeMachine::new(),
            applied_passthrough: false,
            last_emitted: None,
            state_seq: 0,
            last_dispatched_seq: 0,
            consecutive_sample_failures: 0,
            drag_proximity: DragProximityTracker::new(),
            wake_epoch: 0,
            stopped: false,
            worker_started: false,
            worker_handle: None,
        }
    }
}

impl Inner {
    /// 持锁为新对外状态盖上单调递增 `state_seq` 并更新最新权威快照。
    fn commit_emitted_state(&mut self, mut payload: DodgeStatePayload) -> DodgeStatePayload {
        self.state_seq = self.state_seq.wrapping_add(1).max(1);
        payload.state_seq = self.state_seq;
        self.last_emitted = Some(payload.clone());
        payload
    }
}

/// 供 `AppHandle::manage` 托管的光标避让共享状态与后台线程唤醒协调器。
#[derive(Default)]
pub struct CursorDodgeState {
    inner: Mutex<Inner>,
    wake: Condvar,
}

#[cfg(windows)]
fn cursor_pos() -> Option<PhysPoint> {
    use ::windows::Win32::{Foundation::POINT, UI::WindowsAndMessaging::GetCursorPos};
    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt) }.is_ok() {
        Some(PhysPoint { x: pt.x, y: pt.y })
    } else {
        None
    }
}

#[cfg(not(windows))]
fn cursor_pos() -> Option<PhysPoint> {
    None
}

#[cfg(windows)]
fn pointer_button_down() -> bool {
    use ::windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    unsafe {
        GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 || GetAsyncKeyState(VK_RBUTTON.0 as i32) < 0
    }
}

#[cfg(not(windows))]
fn pointer_button_down() -> bool {
    false
}

#[cfg(windows)]
fn lbutton_down() -> bool {
    use ::windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 }
}

#[cfg(not(windows))]
fn lbutton_down() -> bool {
    false
}

/// 原生 `BAR` 窗口句柄与显示器缩放缓存，避免后台线程通过 Tauri getter 跨线程唤醒 UI 主线程。
#[derive(Default)]
struct NativeBarProbeCache {
    hwnd_raw: isize,
    monitor_raw: isize,
    scale_factor: f64,
}

struct BarWindowGeometryProbe {
    origin: PhysPoint,
    size: (u32, u32),
    work_area: PhysRect,
    scale_factor: f64,
}

#[cfg(windows)]
fn resolve_bar_hwnd(
    app: &AppHandle,
    cache: &mut NativeBarProbeCache,
) -> Option<::windows::Win32::Foundation::HWND> {
    use ::windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::IsWindow};
    if cache.hwnd_raw != 0 {
        let cached = HWND(cache.hwnd_raw as *mut core::ffi::c_void);
        if unsafe { IsWindow(Some(cached)).as_bool() } {
            return Some(cached);
        }
        cache.hwnd_raw = 0;
        cache.monitor_raw = 0;
    }
    let bar = app.get_webview_window(crate::windows::BAR)?;
    let native = bar.hwnd().ok()?;
    if native.0.is_null() {
        return None;
    }
    cache.hwnd_raw = native.0 as isize;
    Some(HWND(native.0))
}

#[cfg(windows)]
fn is_bar_visible_native(app: &AppHandle, cache: &mut NativeBarProbeCache) -> bool {
    use ::windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    let Some(hwnd) = resolve_bar_hwnd(app, cache) else {
        return false;
    };
    unsafe { IsWindowVisible(hwnd).as_bool() }
}

#[cfg(not(windows))]
fn is_bar_visible_native(app: &AppHandle, _cache: &mut NativeBarProbeCache) -> bool {
    app.get_webview_window(crate::windows::BAR)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

#[cfg(windows)]
fn probe_bar_geometry_native(
    app: &AppHandle,
    cache: &mut NativeBarProbeCache,
) -> Option<BarWindowGeometryProbe> {
    use ::windows::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        },
        UI::WindowsAndMessaging::{GetWindowRect, IsWindowVisible},
    };

    let hwnd = resolve_bar_hwnd(app, cache)?;
    if !unsafe { IsWindowVisible(hwnd).as_bool() } {
        return None;
    }
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
        return None;
    }
    let width = u32::try_from(rect.right.saturating_sub(rect.left)).ok()?;
    let height = u32::try_from(rect.bottom.saturating_sub(rect.top)).ok()?;
    if width == 0 || height == 0 {
        return None;
    }

    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let monitor_raw = monitor.0 as isize;
    if cache.scale_factor <= 0.0 || !cache.scale_factor.is_finite() || monitor_raw != cache.monitor_raw {
        if let Some(scale) = app
            .get_webview_window(crate::windows::BAR)
            .and_then(|w| w.scale_factor().ok())
            .filter(|s| s.is_finite() && *s > 0.0)
        {
            cache.scale_factor = scale;
            cache.monitor_raw = monitor_raw;
        } else if cache.scale_factor <= 0.0 {
            cache.scale_factor = 1.0;
        }
    }

    let work_area = if !monitor.0.is_null() {
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetMonitorInfoW(monitor, &mut info).as_bool() } {
            Some(PhysRect {
                left: info.rcWork.left,
                top: info.rcWork.top,
                right: info.rcWork.right,
                bottom: info.rcWork.bottom,
            })
        } else {
            None
        }
    } else {
        None
    }
    .or_else(|| {
        let (ax, ay, aw, ah) = crate::windows::work_area(app)?;
        let aw_i32 = i32::try_from(aw).ok()?;
        let ah_i32 = i32::try_from(ah).ok()?;
        Some(PhysRect {
            left: ax,
            top: ay,
            right: ax.saturating_add(aw_i32),
            bottom: ay.saturating_add(ah_i32),
        })
    })?;

    Some(BarWindowGeometryProbe {
        origin: PhysPoint {
            x: rect.left,
            y: rect.top,
        },
        size: (width, height),
        work_area,
        scale_factor: cache.scale_factor,
    })
}

#[cfg(not(windows))]
fn probe_bar_geometry_native(
    app: &AppHandle,
    _cache: &mut NativeBarProbeCache,
) -> Option<BarWindowGeometryProbe> {
    let bar_win = app.get_webview_window(crate::windows::BAR)?;
    if !bar_win.is_visible().ok().unwrap_or(false) {
        return None;
    }
    let pos = bar_win.outer_position().ok()?;
    let size = bar_win.inner_size().ok()?;
    let scale = bar_win.scale_factor().ok()?;
    let (ax, ay, aw, ah) = crate::windows::work_area(app)?;
    let aw_i32 = i32::try_from(aw).ok()?;
    let ah_i32 = i32::try_from(ah).ok()?;
    Some(BarWindowGeometryProbe {
        origin: PhysPoint { x: pos.x, y: pos.y },
        size: (size.width, size.height),
        work_area: PhysRect {
            left: ax,
            top: ay,
            right: ax.saturating_add(aw_i32),
            bottom: ay.saturating_add(ah_i32),
        },
        scale_factor: scale,
    })
}

/// 在当前主线程直接向灵动岛前端广播拖拽靠近事件（供 `bar_drop` OLE 主线程回调使用，保证严密有序）。
pub(crate) fn emit_drag_proximity_sync(app: &AppHandle, active: bool, source: &'static str) {
    let payload = DragProximityPayload { active, source };
    let _ = app.emit_to(crate::windows::BAR, ISLAND_DRAG_PROXIMITY_EVENT, &payload);
}

/// 将拖拽靠近事件串行派发至主线程广播，激活张口时同步解除鼠标点击穿透以确保可接收拖放。
fn emit_drag_proximity(app: &AppHandle, active: bool, source: &'static str) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if active {
            if let Some(bar) = handle.get_webview_window(crate::windows::BAR) {
                let _ = bar.set_ignore_cursor_events(false);
            }
            #[cfg(windows)]
            crate::bar_drop::ensure_bar_drop_targets(&handle);
        }
        emit_drag_proximity_sync(&handle, active, source);
    });
}

/// 在主线程串行同步窗口鼠标穿透属性，并始终持锁读取最新权威状态向 `bar` 窗口广播，
/// 从根源消除后台线程解锁与 `force_reset` 之间的事件乱序覆盖竞态。
fn dispatch_host_sync(app: &AppHandle, update_ignore_cursor: bool, emit_event: bool) {
    if !update_ignore_cursor && !emit_event {
        return;
    }
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let Some(dodge_state) = handle.try_state::<CursorDodgeState>() else {
            return;
        };
        let (want_ignore, payload_to_emit) = {
            let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
            let want_ignore = !guard.stopped && guard.applied_passthrough;
            let to_emit = if emit_event {
                match guard.last_emitted.clone() {
                    Some(latest)
                        if latest.state_seq > 0
                            && should_accept_state_seq(
                                latest.state_seq,
                                guard.last_dispatched_seq,
                            ) =>
                    {
                        guard.last_dispatched_seq = latest.state_seq;
                        Some(latest)
                    }
                    _ => None,
                }
            } else {
                None
            };
            (want_ignore, to_emit)
        };

        if update_ignore_cursor {
            // 开启穿透前在主线程二次校验最新运行态，防止线程交错导致已展开、打开弹层（如托盘抽屉）或已开启全屏避让时误锁穿透。
            let effective_ignore = if want_ignore {
                handle
                    .try_state::<crate::AppState>()
                    .map(|s| {
                        let ui = s.ui.snapshot();
                        is_dodge_effective(
                            true,
                            ui.island_appearance.avoid_fullscreen,
                            ui.island_expanded,
                            ui.fullscreen_suppressed,
                            ui.panel.is_some(),
                            s.running.load(Ordering::Relaxed),
                        )
                    })
                    .unwrap_or(false)
            } else {
                false
            };
            if let Some(bar) = handle.get_webview_window(crate::windows::BAR) {
                if let Err(err) = bar.set_ignore_cursor_events(effective_ignore) {
                    crate::log_warn!("灵动岛光标穿透状态更新失败（ignore={effective_ignore}）：{err}");
                }
            }
        }

        if let Some(payload) = payload_to_emit {
            if let Some(bar) = handle.get_webview_window(crate::windows::BAR) {
                let _ = bar.emit_to(crate::windows::BAR, DODGE_STATE_EVENT, &payload);
            }
        }
    }) {
        crate::log_warn!("派发灵动岛光标避让主线程同步任务失败：{error}");
    }
}

/// 前端同步胶囊当前布局几何与启用状态；丢弃乱序旧包，收到 `seq == 0` 归零水位，禁用时立即强制复位防卡死。
#[tauri::command]
pub fn sync_cursor_dodge_context(app: AppHandle, context: DodgeContext) {
    let Some(state) = app.try_state::<CursorDodgeState>() else {
        return;
    };
    let need_reset = {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !apply_context_seq(context.seq, &mut guard.last_seq) {
            return;
        }
        let disabled = !context.enabled;
        guard.context = Some(context);
        guard.wake_epoch = guard.wake_epoch.wrapping_add(1);
        disabled
    };
    if need_reset {
        force_reset(&app);
    } else {
        state.wake.notify_all();
    }
}

/// 唤醒光标避让轮询线程（供 `save_island_appearance`、`set_island_expanded` 等状态切换处调用）。
pub fn notify(app: &AppHandle) {
    let Some(state) = app.try_state::<CursorDodgeState>() else {
        return;
    };
    {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.wake_epoch = guard.wake_epoch.wrapping_add(1);
    }
    state.wake.notify_all();
}

/// 同步复位避让状态机并强制清除窗口鼠标穿透，确保不残留无响应状态。
pub fn force_reset(app: &AppHandle) {
    let Some(state) = app.try_state::<CursorDodgeState>() else {
        return;
    };
    let (was_non_idle, was_passthrough) = {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        let current = guard.machine.payload();
        let last_non_idle = guard
            .last_emitted
            .as_ref()
            .map(|p| p.mode != DodgeMode::Idle || p.offset_px != 0 || p.passthrough)
            .unwrap_or(false);
        let non_idle = current.mode != DodgeMode::Idle
            || current.offset_px != 0
            || current.passthrough
            || last_non_idle;
        let passthrough = guard.applied_passthrough || current.passthrough;
        guard.machine.reset();
        guard.applied_passthrough = false;
        guard.consecutive_sample_failures = 0;
        if non_idle || passthrough {
            guard.commit_emitted_state(DodgeStatePayload::idle());
        }
        guard.wake_epoch = guard.wake_epoch.wrapping_add(1);
        (non_idle, passthrough)
    };
    state.wake.notify_all();
    if was_non_idle || was_passthrough {
        dispatch_host_sync(app, was_passthrough, true);
    }
}

/// 置位停止标志、强制复位避让状态并唤醒后台轮询线程（不阻塞主线程消息泵）。
pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<CursorDodgeState>() else {
        return;
    };
    {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.stopped = true;
        guard.wake_epoch = guard.wake_epoch.wrapping_add(1);
        let _ = guard.worker_handle.take();
    }
    force_reset(app);
    state.wake.notify_all();
}

/// 启动低开销自适应光标避让后台轮询线程（线程名 `"cursor-dodge-watch"`）。
pub fn start(app: AppHandle) {
    let Some(state) = app.try_state::<CursorDodgeState>() else {
        return;
    };
    {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.worker_started || guard.stopped {
            return;
        }
        guard.worker_started = true;
    }

    let app_for_thread = app.clone();
    let spawn_result = std::thread::Builder::new()
        .name("cursor-dodge-watch".to_string())
        .spawn(move || run_watch_loop(app_for_thread));

    match spawn_result {
        Ok(handle) => {
            let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.stopped {
                drop(guard);
                let _ = handle.join();
            } else {
                guard.worker_handle = Some(handle);
            }
        }
        Err(error) => {
            crate::log_warn!("启动灵动岛光标避让监控线程失败：{error}");
            let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.worker_started = false;
        }
    }
}

/// 后台轮询主循环：仅在激活态读取光标与原生 HWND 几何，非激活态零克隆、零跨线程唤醒休眠。
fn run_watch_loop(app: AppHandle) {
    let start_instant = Instant::now();
    let mut probe_cache = NativeBarProbeCache::default();
    loop {
        let Some(app_state) = app.try_state::<crate::AppState>() else {
            break;
        };
        if !app_state.running.load(Ordering::Relaxed) {
            force_reset(&app);
            break;
        }
        let Some(dodge_state) = app.try_state::<CursorDodgeState>() else {
            break;
        };

        // 先检查纳秒级轻量条件与锁内状态，绝不在静息未开启态深拷贝整份 UiState 或跨线程打醒 main 线程。
        let lbutton_held = lbutton_down();
        let native_dragging = app_state.windows.is_bar_native_dragging();
        let (stopped, ctx_opt, current_mode, prev_proximity_active, has_active_dodge, sleep_epoch) = {
            let guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
            let cur = guard.machine.payload();
            let last_non_idle = guard
                .last_emitted
                .as_ref()
                .map(|p| p.mode != DodgeMode::Idle || p.offset_px != 0 || p.passthrough)
                .unwrap_or(false);
            let active_dodge = cur.mode != DodgeMode::Idle
                || cur.offset_px != 0
                || cur.passthrough
                || guard.applied_passthrough
                || last_non_idle;
            (
                guard.stopped,
                guard.context.clone(),
                cur.mode,
                guard.drag_proximity.is_active(),
                active_dodge,
                guard.wake_epoch,
            )
        };
        if stopped {
            let deactivate = {
                let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.drag_proximity.step(false, false, false)
            };
            if let Some(false) = deactivate {
                emit_drag_proximity(&app, false, "proximity");
            }
            force_reset(&app);
            break;
        }

        let (avoid_fullscreen, island_expanded, fullscreen_suppressed, panel_open) =
            app_state.ui.read(|ui| {
                (
                    ui.island_appearance.avoid_fullscreen,
                    ui.island_expanded,
                    ui.fullscreen_suppressed,
                    ui.panel.is_some(),
                )
            });
        let ctx_enabled =
            ctx_opt.as_ref().map(|c| c.enabled).unwrap_or(false) && !native_dragging;

        if can_bypass_window_probe_when_dormant(
            ctx_enabled,
            avoid_fullscreen,
            island_expanded,
            fullscreen_suppressed,
            panel_open,
            lbutton_held,
            prev_proximity_active,
            has_active_dodge,
        ) {
            let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
            let _ = guard.drag_proximity.step(false, false, false);
            if guard.stopped || !app_state.running.load(Ordering::Relaxed) {
                break;
            }
            if guard.wake_epoch == sleep_epoch {
                let dormant_eligible = !island_expanded
                    && !native_dragging
                    && !crate::file_shelf::is_dragging_out()
                    && !app_state.windows.is_bar_shelf_dragging_out();
                match inactive_dodge_wait_ms(dormant_eligible, false, false) {
                    Some(wait_ms) => {
                        let _ = dodge_state
                            .wake
                            .wait_timeout(guard, Duration::from_millis(wait_ms));
                    }
                    None => {
                        drop(dodge_state.wake.wait(guard));
                    }
                }
            }
            continue;
        }

        let bar_visible = is_bar_visible_native(&app, &mut probe_cache);

        // 在任意折叠收起态（未处于主动躲避态时）独立检测外部拖拽靠近顶部热区。
        let proximity_eligible = is_drag_proximity_eligible(
            bar_visible,
            island_expanded,
            native_dragging,
            crate::file_shelf::is_dragging_out(),
            app_state.windows.is_bar_shelf_dragging_out(),
            current_mode,
        );
        let in_proximity_zone = if proximity_eligible && lbutton_held {
            (|| -> Option<bool> {
                let cursor = cursor_pos()?;
                let bar_geom = probe_bar_geometry_native(&app, &mut probe_cache)?;
                let zone = compute_drag_proximity_zone(
                    ctx_opt.as_ref(),
                    bar_geom.origin,
                    bar_geom.size,
                    bar_geom.work_area,
                    bar_geom.scale_factor,
                )?;
                Some(zone.contains(cursor))
            })()
            .unwrap_or(false)
        } else {
            false
        };
        let (proximity_transition, proximity_active) = {
            let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
            let transition = guard
                .drag_proximity
                .step(proximity_eligible, lbutton_held, in_proximity_zone);
            (transition, guard.drag_proximity.is_active())
        };
        if let Some(next_active) = proximity_transition {
            emit_drag_proximity(&app, next_active, "proximity");
        }

        let effective_enabled = is_dodge_effective(
            ctx_enabled,
            avoid_fullscreen,
            island_expanded,
            fullscreen_suppressed,
            panel_open,
            bar_visible,
        );

        if !effective_enabled {
            let (need_emit_idle, need_clear_ignore, before_reset_epoch) = {
                let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
                let cur = guard.machine.payload();
                let last_non_idle = guard
                    .last_emitted
                    .as_ref()
                    .map(|p| p.mode != DodgeMode::Idle || p.offset_px != 0 || p.passthrough)
                    .unwrap_or(false);
                let active = cur.mode != DodgeMode::Idle
                    || cur.offset_px != 0
                    || cur.passthrough
                    || guard.applied_passthrough
                    || last_non_idle;
                let clear_ignore = guard.applied_passthrough || cur.passthrough || active;
                if active {
                    guard.machine.reset();
                    guard.applied_passthrough = false;
                    guard.consecutive_sample_failures = 0;
                    guard.commit_emitted_state(DodgeStatePayload::idle());
                }
                (active, clear_ignore, guard.wake_epoch)
            };
            if need_emit_idle || need_clear_ignore {
                dispatch_host_sync(&app, need_clear_ignore, true);
            }

            let guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.stopped || !app_state.running.load(Ordering::Relaxed) {
                break;
            }
            if guard.wake_epoch == before_reset_epoch && guard.wake_epoch == sleep_epoch {
                match inactive_dodge_wait_ms(proximity_eligible, lbutton_held, proximity_active) {
                    Some(wait_ms) => {
                        let _ = dodge_state
                            .wake
                            .wait_timeout(guard, Duration::from_millis(wait_ms));
                    }
                    None => {
                        drop(dodge_state.wake.wait(guard));
                    }
                }
            }
            continue;
        }

        let ctx = match ctx_opt {
            Some(c) => c,
            None => continue,
        };

        // 当用户正按住鼠标键从外部拖拽文件靠近灵动岛，或已触发靠近张口/原生文件拖入时，
        // 暂停光标避让并取消点击穿透（WS_EX_TRANSPARENT），避免灵动岛躲开或吞掉拖放事件；
        // 已主动躲避期间仅真实文件拖入才挂起复位，避免点击/拖动浏览器顶部标签误弹回撞手。
        let pointer_down = lbutton_held || pointer_button_down();
        let file_drag_active = app_state.windows.is_bar_file_drag_active() || proximity_active;
        if should_suspend_dodge_for_pointer_drag(current_mode, pointer_down, file_drag_active) {
            let (need_emit_idle, need_clear_ignore, epoch_snapshot) = {
                let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
                let cur = guard.machine.payload();
                let last_non_idle = guard
                    .last_emitted
                    .as_ref()
                    .map(|p| p.mode != DodgeMode::Idle || p.offset_px != 0 || p.passthrough)
                    .unwrap_or(false);
                let active = cur.mode != DodgeMode::Idle
                    || cur.offset_px != 0
                    || cur.passthrough
                    || guard.applied_passthrough
                    || last_non_idle;
                let clear_ignore = guard.applied_passthrough || cur.passthrough || active;
                if active {
                    guard.machine.reset();
                    guard.applied_passthrough = false;
                    guard.consecutive_sample_failures = 0;
                    guard.commit_emitted_state(DodgeStatePayload::idle());
                }
                (active, clear_ignore, guard.wake_epoch)
            };
            if need_emit_idle || need_clear_ignore {
                dispatch_host_sync(&app, need_clear_ignore, need_emit_idle);
            }
            let guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.stopped || !app_state.running.load(Ordering::Relaxed) {
                break;
            }
            if guard.wake_epoch == epoch_snapshot {
                let wait_ms = if lbutton_held || proximity_active {
                    POLL_FAST_MS
                } else {
                    POLL_IDLE_FAR_MS
                };
                let _ = dodge_state
                    .wake
                    .wait_timeout(guard, Duration::from_millis(wait_ms));
            }
            continue;
        }

        let sample = (|| -> Option<(PhysPoint, DodgeScreenGeometry)> {
            let cursor = cursor_pos()?;
            let bar_geom = probe_bar_geometry_native(&app, &mut probe_cache)?;
            let geom = build_screen_geometry(
                &ctx,
                bar_geom.origin,
                bar_geom.size,
                bar_geom.work_area,
                bar_geom.scale_factor,
            )?;
            Some((cursor, geom))
        })();

        let now_ms = start_instant.elapsed().as_millis() as u64;
        let (interval_ms, epoch_snapshot, host_update) = match sample {
            Some((cursor, geom)) => {
                let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
                // 采样期间若收到禁用/复位/停止信号，放弃旧采样并立即进入下一轮重判，防止回写穿透态。
                if guard.stopped
                    || guard.wake_epoch != sleep_epoch
                    || !guard.context.as_ref().map(|c| c.enabled).unwrap_or(false)
                {
                    continue;
                }
                guard.consecutive_sample_failures = 0;
                let next_payload =
                    guard
                        .machine
                        .step_with_pointer(cursor, &geom, now_ms, pointer_down);
                let changed = !guard
                    .last_emitted
                    .as_ref()
                    .map(|prev| prev.same_visual_state(&next_payload))
                    .unwrap_or(false);
                let passthrough_changed = next_payload.passthrough != guard.applied_passthrough;
                if changed {
                    guard.commit_emitted_state(next_payload.clone());
                }
                if passthrough_changed {
                    guard.applied_passthrough = next_payload.passthrough;
                }
                let interval = poll_interval_ms(
                    cursor.y,
                    geom.work_area.top,
                    geom.scale_factor,
                    next_payload.mode,
                );
                let update = if changed || passthrough_changed {
                    Some((passthrough_changed, changed))
                } else {
                    None
                };
                (interval, guard.wake_epoch, update)
            }
            None => {
                let mut guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.consecutive_sample_failures =
                    guard.consecutive_sample_failures.saturating_add(1);
                let cur_mode = guard.machine.payload().mode;
                if should_self_heal_on_sample_failure(
                    guard.consecutive_sample_failures,
                    guard.applied_passthrough,
                    cur_mode,
                ) {
                    let clear_ignore = guard.applied_passthrough;
                    guard.machine.reset();
                    guard.applied_passthrough = false;
                    guard.consecutive_sample_failures = 0;
                    guard.commit_emitted_state(DodgeStatePayload::idle());
                    (POLL_IDLE_FAR_MS, guard.wake_epoch, Some((clear_ignore, true)))
                } else {
                    (POLL_IDLE_FAR_MS, sleep_epoch, None)
                }
            }
        };

        if let Some((passthrough_changed, changed)) = host_update {
            dispatch_host_sync(&app, passthrough_changed, changed);
        }

        let guard = dodge_state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.stopped || !app_state.running.load(Ordering::Relaxed) {
            break;
        }
        if guard.wake_epoch == epoch_snapshot {
            let _ = dodge_state
                .wake
                .wait_timeout(guard, Duration::from_millis(interval_ms));
        }
    }
}

// === TESTS ===

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造标准居中灵动岛场景：1920x1080（工作区高度 1040），100% DPI，胶囊宽 140、高 36。
    fn standard_geom() -> DodgeScreenGeometry {
        DodgeScreenGeometry {
            capsule: PhysRect {
                left: 890,
                top: 0,
                right: 1030,
                bottom: 36,
            },
            stage: PhysRect {
                left: 660,
                top: 0,
                right: 1260,
                bottom: 64,
            },
            work_area: PhysRect {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1040,
            },
            scale_factor: 1.0,
        }
    }

    fn make_context(capsule_x: f64, capsule_y: f64, width: f64, height: f64) -> DodgeContext {
        DodgeContext {
            enabled: true,
            capsule_x,
            capsule_y,
            capsule_width: width,
            capsule_height: height,
            stage_width: 600.0,
            stage_height: 64.0,
            anchor: "center".to_string(),
            seq: 1,
        }
    }

    #[test]
    fn approach_from_left_prep_zone_triggers_slide_away_right() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 左侧预备区外：保持 Idle
        let s1 = machine.step(PhysPoint { x: 840, y: 18 }, &geom, 100);
        assert_eq!(s1.mode, DodgeMode::Idle);

        // 进入左侧 36px 预备区且向右逼近（dx > 0）：首帧进入 120ms 意图确认缓冲，尚未硬跳
        let s2 = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 116);
        assert_eq!(s2.mode, DodgeMode::Idle);
        assert_eq!(s2.offset_px, 0);

        // 未满 120ms（经过 119ms）仍保持 Idle
        let s3 = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 235);
        assert_eq!(s3.mode, DodgeMode::Idle);

        // 满 120ms 后平滑触发向右滑开 ceil_even(140 + 24) = 164
        let s4 = machine.step(PhysPoint { x: 866, y: 18 }, &geom, 236);
        assert_eq!(s4.mode, DodgeMode::SlideAway);
        assert_eq!(s4.approach, ApproachSide::Left);
        assert_eq!(s4.offset_px, 164);
        assert!(!s4.passthrough);
        assert!(!s4.allow_bottom_hover);
    }

    #[test]
    fn approach_from_left_moving_away_stays_idle() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        let _ = machine.step(PhysPoint { x: 880, y: 18 }, &geom, 100);
        // 位于左侧预备区内但向左远离（dx < 0），不应误触发避让
        let s2 = machine.step(PhysPoint { x: 860, y: 18 }, &geom, 116);
        assert_eq!(s2.mode, DodgeMode::Idle);
        assert_eq!(s2.offset_px, 0);
    }

    #[test]
    fn approach_from_right_prep_zone_triggers_slide_away_left() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        let _ = machine.step(PhysPoint { x: 1080, y: 12 }, &geom, 100);
        // 进入右侧 36px 预备区且向左逼近（dx < 0）：经过 120ms dwell 后向左滑开 -164
        let s_wait = machine.step(PhysPoint { x: 1055, y: 12 }, &geom, 116);
        assert_eq!(s_wait.mode, DodgeMode::Idle);
        let s2 = machine.step(PhysPoint { x: 1054, y: 12 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(s2.mode, DodgeMode::SlideAway);
        assert_eq!(s2.approach, ApproachSide::Right);
        assert_eq!(s2.offset_px, -164);
        assert!(!s2.passthrough);
    }

    #[test]
    fn bottom_up_entry_allows_bottom_hover_and_exits_to_idle() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 光标位于胶囊正下方
        let s1 = machine.step(PhysPoint { x: 960, y: 70 }, &geom, 100);
        assert_eq!(s1.mode, DodgeMode::Idle);

        // 垂直向上滑入胶囊底边内
        let s2 = machine.step(PhysPoint { x: 962, y: 24 }, &geom, 116);
        assert_eq!(s2.mode, DodgeMode::BottomHoverAllowed);
        assert_eq!(s2.approach, ApproachSide::Bottom);
        assert_eq!(s2.offset_px, 0);
        assert!(!s2.passthrough);
        assert!(s2.allow_bottom_hover);

        // 在 6px 容差带内微调保持 BottomHoverAllowed
        let s3 = machine.step(PhysPoint { x: 962, y: 40 }, &geom, 132);
        assert_eq!(s3.mode, DodgeMode::BottomHoverAllowed);
        assert!(s3.allow_bottom_hover);

        // 离开容差带后立即恢复 Idle
        let s4 = machine.step(PhysPoint { x: 962, y: 55 }, &geom, 148);
        assert_eq!(s4.mode, DodgeMode::Idle);
        assert!(!s4.allow_bottom_hover);
    }

    #[test]
    fn bottom_diagonal_shallow_sweep_rejects_hover_and_dodges() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 左下平缓横扫擦入胶囊（交点虽在底边但斜率极平缓）
        let _ = machine.step(PhysPoint { x: 870, y: 42 }, &geom, 100);
        let s_wait = machine.step(PhysPoint { x: 930, y: 33 }, &geom, 116);
        assert_eq!(s_wait.mode, DodgeMode::Idle);
        assert!(!s_wait.allow_bottom_hover);
        let s2 = machine.step(PhysPoint { x: 930, y: 33 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(s2.mode, DodgeMode::SlideAway);
        assert_eq!(s2.approach, ApproachSide::Left);
        assert_eq!(s2.offset_px, 164);
        assert!(!s2.allow_bottom_hover);

        // 右下正下方极平缓向左横扫擦入，同样拒绝展开并触发向左侧滑开
        let mut machine2 = CursorDodgeMachine::new();
        let _ = machine2.step(PhysPoint { x: 1015, y: 39 }, &geom, 100);
        let r_wait = machine2.step(PhysPoint { x: 940, y: 34 }, &geom, 116);
        assert_eq!(r_wait.mode, DodgeMode::Idle);
        let r2 = machine2.step(PhysPoint { x: 940, y: 34 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(r2.mode, DodgeMode::SlideAway);
        assert_eq!(r2.approach, ApproachSide::Right);
        assert_eq!(r2.offset_px, -164);
        assert!(!r2.allow_bottom_hover);
    }

    #[test]
    fn top_entry_rejects_hover_and_dodges() {
        // 悬浮胶囊距顶部有一定距离，允许从正上方压入
        let geom = DodgeScreenGeometry {
            capsule: PhysRect {
                left: 890,
                top: 12,
                right: 1030,
                bottom: 48,
            },
            ..standard_geom()
        };
        let mut machine = CursorDodgeMachine::new();

        let _ = machine.step(PhysPoint { x: 950, y: 4 }, &geom, 100);
        let s_wait = machine.step(PhysPoint { x: 955, y: 20 }, &geom, 116);
        assert_eq!(s_wait.mode, DodgeMode::Idle);
        let s2 = machine.step(PhysPoint { x: 955, y: 20 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(s2.mode, DodgeMode::SlideAway);
        assert_eq!(s2.approach, ApproachSide::Top);
        assert_eq!(s2.offset_px, 164);
        assert!(!s2.allow_bottom_hover);
    }

    #[test]
    fn slide_away_upgrades_to_passthrough_when_cursor_chases_shifted_capsule() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 1. 左侧逼近满 120ms 触发滑开（新胶囊位置 [1054..1194]）
        let _ = machine.step(PhysPoint { x: 840, y: 18 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 116);
        let s2 = machine.step(PhysPoint { x: 866, y: 18 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(s2.mode, DodgeMode::SlideAway);
        assert_eq!(s2.offset_px, 164);
        assert!(!s2.passthrough);

        // 2. 光标继续向右追击，进入滑开后胶囊外扩 10px 区域（1054 - 10 = 1044）
        let s3 = machine.step(PhysPoint { x: 1046, y: 18 }, &geom, 132 + APPROACH_DWELL_MS);
        assert_eq!(s3.mode, DodgeMode::Passthrough);
        assert_eq!(s3.offset_px, 164);
        assert!(s3.passthrough);
        assert!(!s3.allow_bottom_hover);
    }

    #[test]
    fn insufficient_edge_space_falls_back_directly_to_passthrough() {
        // 胶囊贴近屏幕左边缘，左侧舞台已无 164px 滑开空间
        let left_docked = DodgeScreenGeometry {
            capsule: PhysRect {
                left: 16,
                top: 0,
                right: 156,
                bottom: 36,
            },
            stage: PhysRect {
                left: 0,
                top: 0,
                right: 400,
                bottom: 64,
            },
            work_area: PhysRect {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1040,
            },
            scale_factor: 1.0,
        };
        let mut machine = CursorDodgeMachine::new();
        let _ = machine.step(PhysPoint { x: 205, y: 16 }, &left_docked, 100);
        let _ = machine.step(PhysPoint { x: 180, y: 16 }, &left_docked, 116);
        let s2 = machine.step(PhysPoint { x: 179, y: 16 }, &left_docked, 116 + APPROACH_DWELL_MS);
        assert_eq!(s2.mode, DodgeMode::Passthrough);
        assert_eq!(s2.approach, ApproachSide::Right);
        assert_eq!(s2.offset_px, 0);
        assert!(s2.passthrough);

        // 胶囊贴近屏幕右边缘，右侧工作区已无 164px 空间
        let right_docked = DodgeScreenGeometry {
            capsule: PhysRect {
                left: 1764,
                top: 0,
                right: 1904,
                bottom: 36,
            },
            stage: PhysRect {
                left: 1520,
                top: 0,
                right: 1920,
                bottom: 64,
            },
            work_area: PhysRect {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1040,
            },
            scale_factor: 1.0,
        };
        let mut machine_r = CursorDodgeMachine::new();
        let _ = machine_r.step(PhysPoint { x: 1720, y: 16 }, &right_docked, 100);
        let _ = machine_r.step(PhysPoint { x: 1740, y: 16 }, &right_docked, 116);
        let r2 = machine_r.step(PhysPoint { x: 1741, y: 16 }, &right_docked, 116 + APPROACH_DWELL_MS);
        assert_eq!(r2.mode, DodgeMode::Passthrough);
        assert_eq!(r2.approach, ApproachSide::Left);
        assert_eq!(r2.offset_px, 0);
        assert!(r2.passthrough);
    }

    #[test]
    fn restore_debounce_requires_full_420ms_with_44px_hysteresis_and_resets_on_reentry() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 触发 SlideAway (+164 -> shifted [1054..1194])，再追逐升级 Passthrough
        let _ = machine.step(PhysPoint { x: 840, y: 18 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 116);
        let _ = machine.step(PhysPoint { x: 866, y: 18 }, &geom, 116 + APPROACH_DWELL_MS);
        let p = machine.step(PhysPoint { x: 1046, y: 18 }, &geom, 132 + APPROACH_DWELL_MS);
        assert_eq!(p.mode, DodgeMode::Passthrough);

        // 滞回检查：离开 36px 进入区但在 44px 退出缓冲带内（y = 76 <= 36 + 44 = 80），不得启动或完成复位
        let h1 = machine.step(PhysPoint { x: 960, y: 76 }, &geom, 1000);
        assert_eq!(h1.mode, DodgeMode::Passthrough);
        let h2 = machine.step(PhysPoint { x: 960, y: 76 }, &geom, 1600);
        assert_eq!(h2.mode, DodgeMode::Passthrough);

        // 离开 44px 缓冲带（y = 100 > 80），倒计时起点 2000ms
        let t0 = machine.step(PhysPoint { x: 960, y: 100 }, &geom, 2000);
        assert_eq!(t0.mode, DodgeMode::Passthrough);

        // 250ms 时回扫进入 44px 滞回缓冲带（y = 78 <= 80），倒计时必须清零
        let reenter = machine.step(PhysPoint { x: 960, y: 78 }, &geom, 2250);
        assert_eq!(reenter.mode, DodgeMode::Passthrough);
        assert!(reenter.passthrough);

        // 2400ms 重新离开缓冲带
        let t1 = machine.step(PhysPoint { x: 960, y: 100 }, &geom, 2400);
        assert_eq!(t1.mode, DodgeMode::Passthrough);

        // 2819ms（经过 419ms < 420ms）仍保持 Passthrough
        let t419 = machine.step(PhysPoint { x: 960, y: 100 }, &geom, 2819);
        assert_eq!(t419.mode, DodgeMode::Passthrough);
        assert!(t419.passthrough);

        // 2820ms（满 420ms）完整恢复 Idle 并取消穿透
        let t420 = machine.step(PhysPoint { x: 960, y: 100 }, &geom, 2820);
        assert_eq!(t420.mode, DodgeMode::Idle);
        assert_eq!(t420.offset_px, 0);
        assert_eq!(t420.approach, ApproachSide::None);
        assert!(!t420.passthrough);
    }

    #[test]
    fn brief_pass_through_under_dwell_stays_idle_and_continuous_entry_accumulates() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 快速斜穿擦过左侧预备区（仅 80ms < 120ms 后离开）-> 不得误跳
        let _ = machine.step(PhysPoint { x: 840, y: 18 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 120);
        let _ = machine.step(PhysPoint { x: 870, y: 18 }, &geom, 200);
        let left = machine.step(PhysPoint { x: 820, y: 90 }, &geom, 216);
        assert_eq!(left.mode, DodgeMode::Idle);
        assert_eq!(left.offset_px, 0);

        // 预备区停留 80ms 后无缝进入胶囊内部再过 40ms（合计 120ms）-> 连续累加触发 SlideAway
        let _ = machine.step(PhysPoint { x: 840, y: 18 }, &geom, 300);
        let _ = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 320);
        let mid = machine.step(PhysPoint { x: 905, y: 18 }, &geom, 400);
        assert_eq!(mid.mode, DodgeMode::Idle);
        let done = machine.step(PhysPoint { x: 905, y: 18 }, &geom, 440);
        assert_eq!(done.mode, DodgeMode::SlideAway);
        assert_eq!(done.approach, ApproachSide::Left);
        assert_eq!(done.offset_px, 164);
    }

    #[test]
    fn reset_clears_passthrough_and_offset_immediately() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        let _ = machine.step(PhysPoint { x: 840, y: 18 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 116);
        let _ = machine.step(PhysPoint { x: 866, y: 18 }, &geom, 116 + APPROACH_DWELL_MS);
        let chased = machine.step(PhysPoint { x: 1046, y: 18 }, &geom, 132 + APPROACH_DWELL_MS);
        assert_eq!(chased.mode, DodgeMode::Passthrough);
        assert!(chased.passthrough);
        assert_eq!(chased.offset_px, 164);

        let cleared = machine.reset();
        assert_eq!(cleared, DodgeStatePayload::idle());
        assert_eq!(machine.payload(), DodgeStatePayload::idle());
    }

    #[test]
    fn high_dpi_and_negative_secondary_monitor_geometry_and_dodge() {
        // 副屏在主屏左侧：work_area = (-1920, 0, 0, 1080)，bar_origin = (-1290, 0)
        // 测试 125%、150%、200% 三档 DPI 缩放换算
        let work_area = PhysRect {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
        };
        for scale in [1.25_f64, 1.5_f64, 2.0_f64] {
            let ctx = make_context(230.0, 0.0, 140.0, 36.0);
            let bar_size = (
                (600.0 * scale).round() as u32,
                (64.0 * scale).round() as u32,
            );
            let geom = build_screen_geometry(
                &ctx,
                PhysPoint { x: -1290, y: 0 },
                bar_size,
                work_area,
                scale,
            )
            .expect("有效副屏与高 DPI 几何应成功构造");

            let expected_left = -1290 + (230.0 * scale).round() as i32;
            let expected_right = -1290 + (370.0 * scale).round() as i32;
            assert_eq!(geom.capsule.left, expected_left);
            assert_eq!(geom.capsule.right, expected_right);
            assert_eq!(geom.capsule.top, 0);
            assert_eq!(geom.capsule.bottom, (36.0 * scale).round() as i32);

            // 在负坐标副屏中从左侧 36 逻辑像素预备区向右逼近
            let mut machine = CursorDodgeMachine::new();
            let start_x = expected_left - (50.0 * scale).round() as i32;
            let enter_x = expected_left - (20.0 * scale).round() as i32;
            let probe_y = (16.0 * scale).round() as i32;
            let _ = machine.step(PhysPoint { x: start_x, y: probe_y }, &geom, 100);
            let _ = machine.step(PhysPoint { x: enter_x, y: probe_y }, &geom, 116);
            let res = machine.step(
                PhysPoint { x: enter_x + 1, y: probe_y },
                &geom,
                116 + APPROACH_DWELL_MS,
            );
            assert_eq!(res.mode, DodgeMode::SlideAway);
            assert_eq!(res.approach, ApproachSide::Left);
            assert_eq!(res.offset_px, 164);
        }
    }

    #[test]
    fn build_screen_geometry_rejects_invalid_inputs() {
        let valid_ctx = make_context(230.0, 0.0, 140.0, 36.0);
        let work_area = PhysRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };

        assert!(build_screen_geometry(
            &valid_ctx,
            PhysPoint { x: 0, y: 0 },
            (600, 64),
            work_area,
            0.0,
        )
        .is_none());
        assert!(build_screen_geometry(
            &valid_ctx,
            PhysPoint { x: 0, y: 0 },
            (600, 64),
            work_area,
            f64::NAN,
        )
        .is_none());
        assert!(build_screen_geometry(
            &valid_ctx,
            PhysPoint { x: 0, y: 0 },
            (0, 64),
            work_area,
            1.0,
        )
        .is_none());

        let zero_cap = make_context(0.0, 0.0, 0.0, 36.0);
        assert!(build_screen_geometry(
            &zero_cap,
            PhysPoint { x: 0, y: 0 },
            (600, 64),
            work_area,
            1.0,
        )
        .is_none());

        let nan_cap = make_context(f64::INFINITY, 0.0, 140.0, 36.0);
        assert!(build_screen_geometry(
            &nan_cap,
            PhysPoint { x: 0, y: 0 },
            (600, 64),
            work_area,
            1.0,
        )
        .is_none());
    }

    #[test]
    fn poll_interval_adapts_for_dpi_secondary_monitor_and_mode() {
        // 100% DPI，工作区顶部 y = 0：0..=140px 为 16ms，141..=240px 为 50ms，>240px 远距空闲放宽至 120ms
        assert_eq!(poll_interval_ms(0, 0, 1.0, DodgeMode::Idle), 16);
        assert_eq!(poll_interval_ms(140, 0, 1.0, DodgeMode::Idle), 16);
        assert_eq!(poll_interval_ms(141, 0, 1.0, DodgeMode::Idle), 50);
        assert_eq!(poll_interval_ms(240, 0, 1.0, DodgeMode::Idle), 50);
        assert_eq!(poll_interval_ms(241, 0, 1.0, DodgeMode::Idle), 120);
        assert_eq!(poll_interval_ms(900, 0, 1.0, DodgeMode::Idle), 120);

        // 150% DPI，副屏工作区顶部 y = -200：活跃带 = -200 + 210 = 10，远距阈值 = -200 + 360 = 160
        assert_eq!(poll_interval_ms(10, -200, 1.5, DodgeMode::Idle), 16);
        assert_eq!(poll_interval_ms(11, -200, 1.5, DodgeMode::Idle), 50);
        assert_eq!(poll_interval_ms(160, -200, 1.5, DodgeMode::Idle), 50);
        assert_eq!(poll_interval_ms(161, -200, 1.5, DodgeMode::Idle), 120);

        // 只要处于非 Idle 态，即使光标已在远端也必须保持 16ms 以保障 420ms 复位准时
        assert_eq!(poll_interval_ms(900, 0, 1.0, DodgeMode::SlideAway), 16);
        assert_eq!(poll_interval_ms(900, 0, 1.0, DodgeMode::Passthrough), 16);
        assert_eq!(poll_interval_ms(900, 0, 1.0, DodgeMode::BottomHoverAllowed), 16);
    }

    #[test]
    fn dormant_bypass_and_wait_schedule_prevent_idle_main_thread_wakeups() {
        // 收起态未启用光标避让（或启用了全屏避让/打开弹层）且未按住左键：跳过一切跨线程窗口探测，温和休眠 180ms
        assert!(can_bypass_window_probe_when_dormant(
            false, false, false, false, false, false, false, false
        ));
        assert!(can_bypass_window_probe_when_dormant(
            true, true, false, false, false, false, false, false
        ));
        assert!(can_bypass_window_probe_when_dormant(
            true, false, false, false, true, false, false, false
        ));
        assert_eq!(inactive_dodge_wait_ms(true, false, false), Some(180));

        // 一旦按下左键或已进入拖拽靠近态：立即退出跳过分支，切换至 16ms 满速热区几何检测
        assert!(!can_bypass_window_probe_when_dormant(
            false, false, false, false, false, true, false, false
        ));
        assert!(!can_bypass_window_probe_when_dormant(
            false, false, false, false, false, false, true, false
        ));
        assert_eq!(inactive_dodge_wait_ms(true, true, false), Some(16));
        assert_eq!(inactive_dodge_wait_ms(false, false, true), Some(16));

        // 若刚禁用避让时状态机尚有残留偏移/穿透未复位：不得跳过，必须先执行复位广播
        assert!(!can_bypass_window_probe_when_dormant(
            false, false, false, false, false, false, false, true
        ));

        // 展开态下既不避让也不检测收起态拖拽靠近：跳过探测并进入无限 Condvar::wait（None）
        assert!(can_bypass_window_probe_when_dormant(
            true, false, true, false, false, false, false, false
        ));
        assert_eq!(inactive_dodge_wait_ms(false, false, false), None);
    }

    #[test]
    fn serde_contracts_and_helper_guards_match_frontend_spec() {
        let payload = DodgeStatePayload {
            mode: DodgeMode::SlideAway,
            offset_px: 164,
            approach: ApproachSide::Left,
            passthrough: false,
            allow_bottom_hover: false,
            state_seq: 7,
        };
        let json = serde_json::to_string(&payload).expect("payload 应可序列化");
        assert!(json.contains("\"mode\":\"slide-away\""));
        assert!(json.contains("\"offsetPx\":164"));
        assert!(json.contains("\"approach\":\"left\""));
        assert!(json.contains("\"allowBottomHover\":false"));
        assert!(json.contains("\"stateSeq\":7"));

        // seq 丢弃旧包逻辑
        assert!(should_accept_context_seq(0, 5));
        assert!(should_accept_context_seq(5, 5));
        assert!(should_accept_context_seq(6, 5));
        assert!(!should_accept_context_seq(4, 5));

        // 有效激活开关门控（含 panel_open / 系统舱抽屉暂停）
        assert!(is_dodge_effective(true, false, false, false, false, true));
        assert!(!is_dodge_effective(false, false, false, false, false, true));
        assert!(!is_dodge_effective(true, true, false, false, false, true));
        assert!(!is_dodge_effective(true, false, true, false, false, true));
        assert!(!is_dodge_effective(true, false, false, true, false, true));
        assert!(!is_dodge_effective(true, false, false, false, true, true));
        assert!(!is_dodge_effective(true, false, false, false, false, false));
    }

    #[test]
    fn panel_open_such_as_tray_drawer_pauses_dodge_and_allows_clean_reset() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();
        let _ = machine.step(PhysPoint { x: 840, y: 18 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 865, y: 18 }, &geom, 116);
        let dodged = machine.step(PhysPoint { x: 866, y: 18 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(dodged.mode, DodgeMode::SlideAway);
        assert_ne!(dodged.offset_px, 0);

        // 打开托盘抽屉（panel_open=true）后避让必须立即失效，且强制复位后保持静默 Idle；
        // 关闭抽屉（panel_open=false）后避让条件重新满足。
        assert!(!is_dodge_effective(true, false, false, false, true, true));
        let reset = machine.reset();
        assert_eq!(reset, DodgeStatePayload::idle());
        let stay = machine.step(PhysPoint { x: 960, y: 18 }, &geom, 132);
        assert_eq!(stay.mode, DodgeMode::Idle);
        assert!(!stay.passthrough);
        assert!(is_dodge_effective(true, false, false, false, false, true));
    }

    #[test]
    fn fast_horizontal_jump_skipping_prep_zone_still_dodges() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 光标从 36px 预备区外直接高速甩进胶囊内部，跳过左侧预备区
        let _ = machine.step(PhysPoint { x: 800, y: 18 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 940, y: 18 }, &geom, 116);
        let s2 = machine.step(PhysPoint { x: 942, y: 18 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(s2.mode, DodgeMode::SlideAway);
        assert_eq!(s2.approach, ApproachSide::Left);
        assert_eq!(s2.offset_px, 164);
    }

    #[test]
    fn stationary_cursor_starting_inside_capsule_stays_silent_until_horizontal_sweep() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 刚启用时指针本来就停在胶囊内：保持静默，不无故闪躲也不误触发底部展开
        let s1 = machine.step(PhysPoint { x: 960, y: 18 }, &geom, 100);
        assert_eq!(s1.mode, DodgeMode::Idle);

        let s2 = machine.step(PhysPoint { x: 961, y: 18 }, &geom, 116);
        assert_eq!(s2.mode, DodgeMode::Idle);

        // 在胶囊内发生明显横向横扫（|dx| >= 2）并在确认缓冲满 120ms 后触发避让
        let s3_wait = machine.step(PhysPoint { x: 975, y: 18 }, &geom, 132);
        assert_eq!(s3_wait.mode, DodgeMode::Idle);
        let s3 = machine.step(PhysPoint { x: 975, y: 18 }, &geom, 132 + APPROACH_DWELL_MS);
        assert_eq!(s3.mode, DodgeMode::SlideAway);
        assert_eq!(s3.approach, ApproachSide::Left);
    }

    #[test]
    fn capsule_expansion_engulfing_stationary_cursor_does_not_misclassify_as_top() {
        let mut geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 光标原本静止在胶囊右侧外 5px 处，记下 last_outside
        let s1 = machine.step(PhysPoint { x: 1035, y: 18 }, &geom, 100);
        assert_eq!(s1.mode, DodgeMode::Idle);

        // 随后胶囊因状态文案/多徽标变宽包住该静止光标，鼠标未移动（dx=0, dy=0）
        geom.capsule.right = 1080;
        let s2 = machine.step(PhysPoint { x: 1035, y: 18 }, &geom, 116);
        assert_eq!(s2.mode, DodgeMode::Idle);
        assert_eq!(s2.approach, ApproachSide::None);
        assert!(!s2.passthrough);
    }

    #[test]
    fn state_seq_context_seq_reset_and_sample_failure_self_heal_guards() {
        // 状态事件单调序号校验（防止旧 SlideAway 覆盖新 Idle）
        assert!(should_accept_state_seq(1, 0));
        assert!(should_accept_state_seq(6, 5));
        assert!(!should_accept_state_seq(5, 6));
        assert!(!should_accept_state_seq(6, 6));

        // 视觉语义比较忽略 state_seq
        let mut a = DodgeStatePayload::idle();
        a.state_seq = 1;
        let mut b = DodgeStatePayload::idle();
        b.state_seq = 2;
        assert!(a.same_visual_state(&b));

        // WebView 卸载/重载发 seq=0 归零高水位，后续从 seq=1 重新接收
        let mut last_ctx_seq = 42;
        assert!(!apply_context_seq(10, &mut last_ctx_seq));
        assert_eq!(last_ctx_seq, 42);
        assert!(apply_context_seq(0, &mut last_ctx_seq));
        assert_eq!(last_ctx_seq, 0);
        assert!(apply_context_seq(1, &mut last_ctx_seq));
        assert_eq!(last_ctx_seq, 1);

        // 锁屏/UAC 导致采样返回 None 时：穿透态首帧即自愈，普通 SlideAway 连续 3 帧自愈
        assert!(should_self_heal_on_sample_failure(1, true, DodgeMode::Passthrough));
        assert!(!should_self_heal_on_sample_failure(2, false, DodgeMode::SlideAway));
        assert!(should_self_heal_on_sample_failure(3, false, DodgeMode::SlideAway));
        assert!(!should_self_heal_on_sample_failure(5, false, DodgeMode::Idle));
    }

    #[test]
    fn wide_centered_capsules_always_slide_away_and_never_misenter_passthrough() {
        // 覆盖 260px / 360px / 440px 宽胶囊（如用户开启遥测+外设+刘海形态）在 1920/2560 屏居中停靠场景
        let cases = [
            (1920, 260, 284),
            (1920, 360, 384),
            (2560, 440, 464),
        ];
        for (screen_w, cap_w, expected_slide) in cases {
            let stage_w = cap_w + expected_slide * 2;
            let stage_left = (screen_w - stage_w) / 2;
            let cap_left = (screen_w - cap_w) / 2;
            let geom = DodgeScreenGeometry {
                capsule: PhysRect {
                    left: cap_left,
                    top: 0,
                    right: cap_left + cap_w,
                    bottom: 34,
                },
                stage: PhysRect {
                    left: stage_left,
                    top: 0,
                    right: stage_left + stage_w,
                    bottom: 620,
                },
                work_area: PhysRect {
                    left: 0,
                    top: 0,
                    right: screen_w,
                    bottom: 1040,
                },
                scale_factor: 1.0,
            };

            // 1. 从左侧移入 -> 必须进入 SlideAway（向右滑开），绝不误入 Passthrough
            let mut left_machine = CursorDodgeMachine::new();
            let _ = left_machine.step(PhysPoint { x: cap_left - 48, y: 16 }, &geom, 100);
            let _ = left_machine.step(PhysPoint { x: cap_left - 20, y: 16 }, &geom, 116);
            let s_left = left_machine.step(
                PhysPoint { x: cap_left - 19, y: 16 },
                &geom,
                116 + APPROACH_DWELL_MS,
            );
            assert_eq!(s_left.mode, DodgeMode::SlideAway, "screen={screen_w} cap={cap_w}");
            assert_eq!(s_left.offset_px, expected_slide);
            assert_eq!(s_left.offset_px % 2, 0);
            assert!(!s_left.passthrough);

            // 2. 光标继续移入原胶囊内部并停留（准备点击底层浏览器标签）-> 必须保持 SlideAway
            let stay1 = left_machine.step(
                PhysPoint { x: cap_left + cap_w / 2, y: 16 },
                &geom,
                132 + APPROACH_DWELL_MS,
            );
            assert_eq!(stay1.mode, DodgeMode::SlideAway);
            assert_eq!(stay1.offset_px, expected_slide);
            assert!(!stay1.passthrough);

            let stay2 = left_machine.step(
                PhysPoint { x: cap_left + cap_w - 2, y: 16 },
                &geom,
                200 + APPROACH_DWELL_MS,
            );
            assert_eq!(stay2.mode, DodgeMode::SlideAway);
            assert!(!stay2.passthrough);

            // 3. 光标越过原胶囊继续向右追入滑开后的新胶囊区域 -> 正确升级为 Passthrough
            let chase_x = cap_left + cap_w + expected_slide - cap_w + 2;
            let chased = left_machine.step(
                PhysPoint { x: chase_x, y: 16 },
                &geom,
                240 + APPROACH_DWELL_MS,
            );
            assert_eq!(chased.mode, DodgeMode::Passthrough);
            assert!(chased.passthrough);
            assert_eq!(chased.offset_px, expected_slide);

            // 4. 从右侧移入 -> 必须进入 SlideAway（向左滑开），绝不误入 Passthrough
            let mut right_machine = CursorDodgeMachine::new();
            let _ = right_machine.step(PhysPoint { x: cap_left + cap_w + 48, y: 16 }, &geom, 100);
            let _ = right_machine.step(PhysPoint { x: cap_left + cap_w + 20, y: 16 }, &geom, 116);
            let s_right = right_machine.step(
                PhysPoint { x: cap_left + cap_w + 19, y: 16 },
                &geom,
                116 + APPROACH_DWELL_MS,
            );
            assert_eq!(s_right.mode, DodgeMode::SlideAway, "screen={screen_w} cap={cap_w}");
            assert_eq!(s_right.offset_px, -expected_slide);
            assert_eq!(s_right.offset_px % 2, 0);
            assert!(!s_right.passthrough);
        }
    }

    #[test]
    fn compact_screen_uses_fit_even_slide_before_falling_back_to_passthrough() {
        // 模拟 1080p@150%（逻辑宽 1280），宽胶囊 408px 居中：
        // 理想滑开 = 408 + 24 = 432，实际单侧净空 = (1280 - 408) / 2 = 436? 若胶囊为 416px，单侧净空 = 432 刚好；
        // 若胶囊为 420px，理想滑开 444，单侧净空 430 >= 最小安全滑开 420 + 16 = 436? 取胶囊 416、舞台 1280、单侧 432，
        // 换算成单侧净空 426（介于 min 424 与 ideal 432 之间），应滑开 426 而非误降级 Passthrough。
        let geom = DodgeScreenGeometry {
            capsule: PhysRect {
                left: 426,
                top: 0,
                right: 834, // 宽 408
                bottom: 34,
            },
            stage: PhysRect {
                left: 0,
                top: 0,
                right: 1260, // 左右各剩 426px（>= 408 + 16 = 424，< 408 + 24 = 432）
                bottom: 620,
            },
            work_area: PhysRect {
                left: 0,
                top: 0,
                right: 1260,
                bottom: 720,
            },
            scale_factor: 1.0,
        };
        let mut machine = CursorDodgeMachine::new();
        let _ = machine.step(PhysPoint { x: 380, y: 16 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 405, y: 16 }, &geom, 116);
        let s = machine.step(PhysPoint { x: 406, y: 16 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(s.mode, DodgeMode::SlideAway);
        assert_eq!(s.offset_px, 426);
        assert!(!s.passthrough);
    }

    #[test]
    fn build_screen_geometry_rejects_transient_stage_width_mismatch_and_recovers_after_resize() {
        // 模拟 avoidFullscreen: true -> false 瞬态窗口：前端已上报 1644px 宽舞台（capsuleX=556, width=532），
        // 但 Win32 BAR 原生窗口尚未完成 set_bar_size 扩容（仍为旧宽 556px）。
        let work_area = PhysRect {
            left: 0,
            top: 0,
            right: 2560,
            bottom: 1392,
        };
        let ctx = DodgeContext {
            enabled: true,
            capsule_x: 556.0,
            capsule_y: 0.0,
            capsule_width: 532.0,
            capsule_height: 32.0,
            stage_width: 1644.0,
            stage_height: 620.0,
            anchor: "center".to_string(),
            seq: 7,
        };

        // 错位瞬态帧必须返回 None，防止拿新 capsule_x 叠加旧窗口坐标导致误判或误降级穿透
        assert!(build_screen_geometry(
            &ctx,
            PhysPoint { x: 1002, y: 0 },
            (556, 620),
            work_area,
            1.0,
        )
        .is_none());

        // set_bar_size(1644, 620) 落地后，立即构造精确几何并丝滑向右滑开 +556px（绝不误降级穿透）
        let geom = build_screen_geometry(
            &ctx,
            PhysPoint { x: 458, y: 0 },
            (1644, 620),
            work_area,
            1.0,
        )
        .expect("舞台尺寸同步后应成功构造精确物理几何");
        assert_eq!(geom.capsule.left, 1014);
        assert_eq!(geom.capsule.right, 1546);
        let mut machine = CursorDodgeMachine::new();
        let _ = machine.step(PhysPoint { x: 960, y: 16 }, &geom, 100);
        let _ = machine.step(PhysPoint { x: 995, y: 16 }, &geom, 116);
        let res = machine.step(PhysPoint { x: 996, y: 16 }, &geom, 116 + APPROACH_DWELL_MS);
        assert_eq!(res.mode, DodgeMode::SlideAway);
        assert_eq!(res.offset_px, 556);
        assert!(!res.passthrough);
    }

    #[test]
    fn pointer_drag_or_active_file_drop_suspends_cursor_dodge() {
        // 未躲避态（Idle / BottomHoverAllowed）：按住鼠标键或真实文件拖入均暂停避让，防止拖文件路过时躲开。
        for mode in [DodgeMode::Idle, DodgeMode::BottomHoverAllowed] {
            assert!(!should_suspend_dodge_for_pointer_drag(mode, false, false));
            assert!(should_suspend_dodge_for_pointer_drag(mode, true, false));
            assert!(should_suspend_dodge_for_pointer_drag(mode, false, true));
            assert!(should_suspend_dodge_for_pointer_drag(mode, true, true));
        }
        // 已主动躲避态（SlideAway / Passthrough）：普通左右键点击/拖动绝不挂起复位，仅真实文件拖入才挂起。
        for mode in [DodgeMode::SlideAway, DodgeMode::Passthrough] {
            assert!(!should_suspend_dodge_for_pointer_drag(mode, false, false));
            assert!(!should_suspend_dodge_for_pointer_drag(mode, true, false));
            assert!(should_suspend_dodge_for_pointer_drag(mode, false, true));
            assert!(should_suspend_dodge_for_pointer_drag(mode, true, true));
            assert!(!is_drag_proximity_eligible(true, false, false, false, false, mode));
        }
        assert!(is_drag_proximity_eligible(true, false, false, false, false, DodgeMode::Idle));
        assert!(is_drag_proximity_eligible(
            true,
            false,
            false,
            false,
            false,
            DodgeMode::BottomHoverAllowed
        ));
    }

    #[test]
    fn left_dodge_stays_dodged_on_top_tab_clicks_and_dwell() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 1. 鼠标从左侧移入触发向右躲避（+164）
        let _ = machine.step_with_pointer(PhysPoint { x: 840, y: 18 }, &geom, 100, false);
        let _ = machine.step_with_pointer(PhysPoint { x: 865, y: 18 }, &geom, 116, false);
        let slid = machine.step_with_pointer(
            PhysPoint { x: 866, y: 18 },
            &geom,
            116 + APPROACH_DWELL_MS,
            false,
        );
        assert_eq!(slid.mode, DodgeMode::SlideAway);
        assert_eq!(slid.approach, ApproachSide::Left);
        assert_eq!(slid.offset_px, 164);
        assert!(!slid.passthrough);
        assert!(!should_suspend_dodge_for_pointer_drag(slid.mode, true, false));
        assert!(!is_drag_proximity_eligible(true, false, false, false, false, slid.mode));

        // 2. 光标移入原中央顶部（模拟浏览器顶部标签栏），依次单击、松开、双击与连续多拍停留
        let tab_pt = PhysPoint { x: 960, y: 18 };
        let steps = [
            (300, false),
            (316, true),
            (348, true),
            (364, false),
            (460, true),
            (492, false),
            (540, true),
            (580, false),
            (1200, false),
            (2500, false),
        ];
        for (ts, down) in steps {
            let cur = machine.step_with_pointer(tab_pt, &geom, ts, down);
            assert_eq!(cur.mode, DodgeMode::SlideAway, "ts={ts} down={down}");
            assert_eq!(cur.offset_px, 164, "ts={ts} down={down}");
            assert!(!cur.passthrough, "ts={ts} down={down}");
            assert!(!should_suspend_dodge_for_pointer_drag(cur.mode, down, false));
        }
    }

    #[test]
    fn right_dodge_stays_dodged_on_top_tab_clicks_and_dwell() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 1. 鼠标从右侧移入触发向左躲避（-164）
        let _ = machine.step_with_pointer(PhysPoint { x: 1080, y: 16 }, &geom, 100, false);
        let _ = machine.step_with_pointer(PhysPoint { x: 1055, y: 16 }, &geom, 116, false);
        let slid = machine.step_with_pointer(
            PhysPoint { x: 1054, y: 16 },
            &geom,
            116 + APPROACH_DWELL_MS,
            false,
        );
        assert_eq!(slid.mode, DodgeMode::SlideAway);
        assert_eq!(slid.approach, ApproachSide::Right);
        assert_eq!(slid.offset_px, -164);
        assert!(!slid.passthrough);
        assert!(!should_suspend_dodge_for_pointer_drag(slid.mode, true, false));
        assert!(!is_drag_proximity_eligible(true, false, false, false, false, slid.mode));

        // 2. 光标移入原中央顶部并发生多次点击与长时间静止
        let tab_pt = PhysPoint { x: 960, y: 16 };
        let steps = [
            (300, false),
            (316, true),
            (348, true),
            (364, false),
            (600, true),
            (650, false),
            (2000, false),
        ];
        for (ts, down) in steps {
            let cur = machine.step_with_pointer(tab_pt, &geom, ts, down);
            assert_eq!(cur.mode, DodgeMode::SlideAway, "ts={ts} down={down}");
            assert_eq!(cur.offset_px, -164, "ts={ts} down={down}");
            assert!(!cur.passthrough, "ts={ts} down={down}");
        }
    }

    #[test]
    fn dodge_stays_active_during_horizontal_tab_drag_and_passthrough_click() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 左侧移入触发向右躲避（+164，shifted [1054..1194]）
        let _ = machine.step_with_pointer(PhysPoint { x: 840, y: 18 }, &geom, 100, false);
        let _ = machine.step_with_pointer(PhysPoint { x: 865, y: 18 }, &geom, 116, false);
        let slid = machine.step_with_pointer(
            PhysPoint { x: 866, y: 18 },
            &geom,
            116 + APPROACH_DWELL_MS,
            false,
        );
        assert_eq!(slid.mode, DodgeMode::SlideAway);
        assert_eq!(slid.offset_px, 164);

        // 按住左键在顶部标签栏左右微拖，并故意越过原胶囊左侧 44px 缓冲带（890 - 44 = 846）停留超过 420ms
        let drag_seq = [
            (300, 960, 18, true),
            (360, 920, 18, true),
            (420, 810, 18, true),
            (920, 760, 20, true), // 持续按住左键超过 RESTORE_HOLD_MS
            (1050, 940, 18, true),
            (1100, 940, 18, false),
        ];
        for (ts, x, y, down) in drag_seq {
            let cur = machine.step_with_pointer(PhysPoint { x, y }, &geom, ts, down);
            assert_eq!(cur.mode, DodgeMode::SlideAway, "ts={ts} x={x} down={down}");
            assert_eq!(cur.offset_px, 164, "ts={ts} x={x} down={down}");
            assert!(!cur.passthrough, "ts={ts} x={x} down={down}");
        }

        // 追入滑开后的胶囊进入 Passthrough，随后在穿透位点击/释放左键仍保持 Passthrough 与偏移量
        let chased = machine.step_with_pointer(PhysPoint { x: 1046, y: 18 }, &geom, 1160, false);
        assert_eq!(chased.mode, DodgeMode::Passthrough);
        assert!(chased.passthrough);
        assert_eq!(chased.offset_px, 164);
        assert!(!should_suspend_dodge_for_pointer_drag(chased.mode, true, false));

        for (ts, down) in [(1180, true), (1220, true), (1260, false), (1700, false)] {
            let cur = machine.step_with_pointer(PhysPoint { x: 1046, y: 18 }, &geom, ts, down);
            assert_eq!(cur.mode, DodgeMode::Passthrough, "ts={ts} down={down}");
            assert!(cur.passthrough);
            assert_eq!(cur.offset_px, 164);
        }
    }

    #[test]
    fn dodge_restores_smoothly_after_leaving_top_hysteresis_and_hold() {
        let geom = standard_geom();
        let mut machine = CursorDodgeMachine::new();

        // 左侧移入触发向右躲避并在顶部点击
        let _ = machine.step_with_pointer(PhysPoint { x: 840, y: 18 }, &geom, 100, false);
        let _ = machine.step_with_pointer(PhysPoint { x: 865, y: 18 }, &geom, 116, false);
        let _ = machine.step_with_pointer(
            PhysPoint { x: 866, y: 18 },
            &geom,
            116 + APPROACH_DWELL_MS,
            false,
        );
        let clicked = machine.step_with_pointer(PhysPoint { x: 960, y: 18 }, &geom, 300, true);
        assert_eq!(clicked.mode, DodgeMode::SlideAway);
        let released = machine.step_with_pointer(PhysPoint { x: 960, y: 18 }, &geom, 340, false);
        assert_eq!(released.mode, DodgeMode::SlideAway);

        // 1. 向下移出顶部滞回区（y = 120 > 36 + 44 = 80）：419ms 仍保持躲避，满 420ms 平滑归位
        let leave_0 = machine.step_with_pointer(PhysPoint { x: 960, y: 120 }, &geom, 1000, false);
        assert_eq!(leave_0.mode, DodgeMode::SlideAway);
        let leave_419 = machine.step_with_pointer(PhysPoint { x: 960, y: 120 }, &geom, 1419, false);
        assert_eq!(leave_419.mode, DodgeMode::SlideAway);
        let leave_420 = machine.step_with_pointer(PhysPoint { x: 960, y: 120 }, &geom, 1420, false);
        assert_eq!(leave_420.mode, DodgeMode::Idle);
        assert_eq!(leave_420.offset_px, 0);
        assert!(!leave_420.passthrough);

        // 2. 归位后从正下方上滑仍正常触发 BottomHoverAllowed
        let hover = machine.step_with_pointer(PhysPoint { x: 960, y: 20 }, &geom, 1450, false);
        assert_eq!(hover.mode, DodgeMode::BottomHoverAllowed);
        assert!(hover.allow_bottom_hover);

        // 3. 再次触发躲避后按住左键向下拖离顶部工作带（y = 200）：满 420ms 正常归位不锁死
        let _ = machine.step_with_pointer(PhysPoint { x: 840, y: 18 }, &geom, 2000, false);
        let _ = machine.step_with_pointer(PhysPoint { x: 865, y: 18 }, &geom, 2016, false);
        let dodged = machine.step_with_pointer(
            PhysPoint { x: 866, y: 18 },
            &geom,
            2016 + APPROACH_DWELL_MS,
            false,
        );
        assert_eq!(dodged.mode, DodgeMode::SlideAway);
        let drag_out_0 = machine.step_with_pointer(PhysPoint { x: 960, y: 200 }, &geom, 2300, true);
        assert_eq!(drag_out_0.mode, DodgeMode::SlideAway);
        let drag_out_done =
            machine.step_with_pointer(PhysPoint { x: 960, y: 200 }, &geom, 2720, true);
        assert_eq!(drag_out_done.mode, DodgeMode::Idle);
        assert_eq!(drag_out_done.offset_px, 0);
    }

    #[test]
    fn slide_away_clamps_offset_when_capsule_widens_dynamically() {
        // 舞台宽 660，初始胶囊宽 180 居中（[240..420]），左侧逼近触发向右滑开 +204（[444..624]）
        let work_area = PhysRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        let stage = PhysRect {
            left: 630,
            top: 0,
            right: 1290,
            bottom: 620,
        };
        let initial = DodgeScreenGeometry {
            capsule: PhysRect {
                left: 630 + 240,
                top: 2,
                right: 630 + 420,
                bottom: 36,
            },
            stage,
            work_area,
            scale_factor: 1.0,
        };
        let mut machine = CursorDodgeMachine::new();
        let _ = machine.step(PhysPoint { x: 630 + 210, y: 18 }, &initial, 100);
        let _ = machine.step(PhysPoint { x: 630 + 230, y: 18 }, &initial, 116);
        let slid = machine.step(
            PhysPoint { x: 630 + 231, y: 18 },
            &initial,
            116 + APPROACH_DWELL_MS,
        );
        assert_eq!(slid.mode, DodgeMode::SlideAway);
        assert_eq!(slid.offset_px, 204);

        // 滑开期间胶囊动态变宽至 280（居中 [190..470]）：若仍按 +204 平移则右缘 674 超出舞台 660，必须钳制为 +190（右缘贴齐 660）
        let widened = DodgeScreenGeometry {
            capsule: PhysRect {
                left: 630 + 190,
                top: 2,
                right: 630 + 470,
                bottom: 36,
            },
            stage,
            work_area,
            scale_factor: 1.0,
        };
        let clamped = machine.step(PhysPoint { x: 630 + 230, y: 18 }, &widened, 132);
        assert_eq!(clamped.mode, DodgeMode::SlideAway);
        assert_eq!(clamped.offset_px, 190);
    }

    #[test]
    fn drag_proximity_requires_drag_started_outside_and_ignores_internal_clicks() {
        let mut tracker = DragProximityTracker::new();
        // 热区内直接按下左键（如点击胶囊/内部拖拽）：禁止张口，即使拖动也不触发。
        assert_eq!(tracker.step(true, true, true), None);
        assert!(!tracker.is_active());
        assert_eq!(tracker.step(true, true, false), None);
        assert_eq!(tracker.step(true, true, true), None);
        assert!(!tracker.is_active());

        // 松开左键后在热区外重新抓起文件拖入：进入热区立刻触发张口。
        assert_eq!(tracker.step(true, false, false), None);
        assert_eq!(tracker.step(true, true, false), None);
        assert_eq!(tracker.step(true, true, true), Some(true));
        assert!(tracker.is_active());
        // 持续悬停于热区内不重复发送。
        assert_eq!(tracker.step(true, true, true), None);
    }

    #[test]
    fn drag_proximity_retracts_on_exit_release_or_ineligible() {
        let mut tracker = DragProximityTracker::new();
        assert_eq!(tracker.step(true, true, false), None);
        assert_eq!(tracker.step(true, true, true), Some(true));

        // 移出热区：立即收回，再次回到热区重新张口。
        assert_eq!(tracker.step(true, true, false), Some(false));
        assert_eq!(tracker.step(true, true, true), Some(true));

        // 应用向外拖出或面板展开导致 ineligible：立即关闭且本轮按住不再误张口。
        assert_eq!(tracker.step(false, true, true), Some(false));
        assert_eq!(tracker.step(true, true, true), None);
        assert!(!tracker.is_active());

        // 重新从外部拖入后松手：立即收回。
        assert_eq!(tracker.step(true, false, false), None);
        assert_eq!(tracker.step(true, true, false), None);
        assert_eq!(tracker.step(true, true, true), Some(true));
        assert_eq!(tracker.step(true, false, true), Some(false));
    }

    #[test]
    fn drag_proximity_zone_expands_horizontally_and_covers_top_band() {
        let work_area = PhysRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        let zone = compute_drag_proximity_zone(
            None,
            PhysPoint { x: 850, y: 8 },
            (220, 36),
            work_area,
            1.0,
        )
        .expect("应成功构造默认兜底热区");
        // 中心 960，默认宽度 240（[840..1080]），左右各扩 90 -> [750..1170]，垂直 [0..96]。
        assert_eq!(zone.left, 750);
        assert_eq!(zone.right, 1170);
        assert_eq!(zone.top, 0);
        assert_eq!(zone.bottom, 96);
        assert!(zone.contains(PhysPoint { x: 755, y: 80 }));
        assert!(!zone.contains(PhysPoint { x: 960, y: 120 }));
    }

    #[test]
    fn packing_double_height_capsule_dodges_symmetrically_under_frequent_refreshes() {
        let work_area = PhysRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        let make_pack_geom = |cap_w: f64| {
            let ctx = DodgeContext {
                enabled: true,
                capsule_x: (1500.0 - cap_w) * 0.5,
                capsule_y: 0.0,
                capsule_width: cap_w,
                capsule_height: 68.0, // 双层收起态打包胶囊：36px 顶栏 + 32px LOG 副条
                stage_width: 1500.0,
                stage_height: 620.0,
                anchor: "center".to_string(),
                seq: 1,
            };
            build_screen_geometry(&ctx, PhysPoint { x: 210, y: 0 }, (1500, 620), work_area, 1.0)
                .expect("双层打包态几何应有效")
        };

        // 1. 从左侧在顶部标签栏高度（y=18）移入，满 dwell 后向右滑开 +508
        let geom = make_pack_geom(484.0);
        let mut left_machine = CursorDodgeMachine::new();
        let _ = left_machine.step_with_pointer(PhysPoint { x: 670, y: 18 }, &geom, 100, false);
        let _ = left_machine.step_with_pointer(PhysPoint { x: 700, y: 18 }, &geom, 116, false);
        let slid = left_machine.step_with_pointer(
            PhysPoint { x: 701, y: 18 },
            &geom,
            116 + APPROACH_DWELL_MS,
            false,
        );
        assert_eq!(slid.mode, DodgeMode::SlideAway);
        assert_eq!(slid.approach, ApproachSide::Left);
        assert_eq!(slid.offset_px, 508);
        assert!(!slid.passthrough);
        assert!(!should_suspend_dodge_for_pointer_drag(slid.mode, true, false));
        assert!(!is_drag_proximity_eligible(true, false, false, false, false, slid.mode));

        // 2. 模拟打包期间每秒计时/日志高频刷新（seq 递增、宽度微调 484..=488）与顶部标签点击/拖动：绝不归零或误弹回
        let mut last_seq = 1u64;
        for tick in 1..=10u64 {
            assert!(apply_context_seq(tick + 1, &mut last_seq));
            let refreshed_geom = make_pack_geom(if tick % 2 == 0 { 488.0 } else { 484.0 });
            let down = tick == 3 || tick == 4 || tick == 7;
            let cursor = PhysPoint {
                x: if down { 940 } else { 960 },
                y: 18,
            };
            let cur = left_machine.step_with_pointer(
                cursor,
                &refreshed_geom,
                300 + tick * 1000,
                down,
            );
            assert_eq!(cur.mode, DodgeMode::SlideAway, "tick={tick}");
            assert!(cur.offset_px >= 506, "tick={tick} offset={}", cur.offset_px);
            assert!(!cur.passthrough, "tick={tick}");
        }

        // 3. 向下离开双层高度 + 44px 滞回缓冲带（y = 140 > 68 + 44 = 112）满 420ms 后平滑归位
        let leave_0 = left_machine.step_with_pointer(PhysPoint { x: 960, y: 140 }, &geom, 12_000, false);
        assert_eq!(leave_0.mode, DodgeMode::SlideAway);
        let leave_done = left_machine.step_with_pointer(
            PhysPoint { x: 960, y: 140 },
            &geom,
            12_000 + RESTORE_HOLD_MS,
            false,
        );
        assert_eq!(leave_done.mode, DodgeMode::Idle);
        assert_eq!(leave_done.offset_px, 0);

        // 4. 从左侧副条高度（y=52）移入同样触发向右滑开 +508
        let mut sub_machine = CursorDodgeMachine::new();
        let _ = sub_machine.step_with_pointer(PhysPoint { x: 670, y: 52 }, &geom, 100, false);
        let _ = sub_machine.step_with_pointer(PhysPoint { x: 700, y: 52 }, &geom, 116, false);
        let sub_slid = sub_machine.step_with_pointer(
            PhysPoint { x: 701, y: 52 },
            &geom,
            116 + APPROACH_DWELL_MS,
            false,
        );
        assert_eq!(sub_slid.mode, DodgeMode::SlideAway);
        assert_eq!(sub_slid.offset_px, 508);

        // 5. 从右侧移入对称触发向左滑开 -508
        let mut right_machine = CursorDodgeMachine::new();
        let _ = right_machine.step_with_pointer(PhysPoint { x: 1250, y: 18 }, &geom, 100, false);
        let _ = right_machine.step_with_pointer(PhysPoint { x: 1220, y: 18 }, &geom, 116, false);
        let r_slid = right_machine.step_with_pointer(
            PhysPoint { x: 1219, y: 18 },
            &geom,
            116 + APPROACH_DWELL_MS,
            false,
        );
        assert_eq!(r_slid.mode, DodgeMode::SlideAway);
        assert_eq!(r_slid.approach, ApproachSide::Right);
        assert_eq!(r_slid.offset_px, -508);
        assert!(!r_slid.passthrough);
    }
}
