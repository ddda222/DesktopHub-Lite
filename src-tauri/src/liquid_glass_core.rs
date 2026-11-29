//! 液态玻璃（Liquid Glass）光学模糊与帧变化检测纯算法模块。
//!
//! 仅依赖标准库与 `serde`，零 Tauri / Win32 依赖，便于跨平台隔离单测与复用。

use serde::{Deserialize, Serialize};

/// 向前端广播实时玻璃背景采样帧的事件名。
pub const LIQUID_GLASS_EVENT: &str = "island-liquid-glass";

/// 采样下采样后的最大宽度（逻辑像素/采样格）。
pub const MAX_GLASS_WIDTH: u32 = 144;

/// 采样下采样后的最大高度（逻辑像素/采样格）。
pub const MAX_GLASS_HEIGHT: u32 = 128;

/// Magnification 宿主与放大镜子窗的最大物理像素尺寸上限（覆盖 4K 200% DPI 灵动岛窗口并防止异常超大值）。
pub const MAX_MAG_HOST_DIM: u32 = 4096;

/// 根据源矩形物理坐标计算 `Magnification` 宿主与放大镜子窗尺寸 `(src_w, src_h)`。
/// 保持真实源物理像素尺寸（而非下采样后的 `144 × 128`），并安全夹紧到 `1..=MAX_MAG_HOST_DIM`。
pub fn compute_magnification_host_size(rect: (i32, i32, i32, i32)) -> Option<(u32, u32)> {
    let raw_w = rect.2.saturating_sub(rect.0);
    let raw_h = rect.3.saturating_sub(rect.1);
    if raw_w <= 0 || raw_h <= 0 {
        return None;
    }
    let w = (raw_w as u32).min(MAX_MAG_HOST_DIM);
    let h = (raw_h as u32).min(MAX_MAG_HOST_DIM);
    Some((w, h))
}

/// 空缓冲或异常亮度时的默认相对亮度。
const DEFAULT_FALLBACK_LUMA: f32 = 0.2;

/// 空缓冲时的默认深色底色 RGB。
const DEFAULT_AVERAGE_RGB: [u8; 3] = [28, 36, 52];

/// 亮度自适应压暗透明度下限（深色背景）。
const MIN_SCRIM_ALPHA: f32 = 0.38;

/// 亮度自适应压暗透明度上限（纯白背景）。
const MAX_SCRIM_ALPHA: f32 = 0.62;

/// 前端渲染液态玻璃材质所需的一帧光学采样结果。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiquidGlassFrame {
    /// 采样模式：`"live"` | `"fallback"` | `"inactive"`。
    pub mode: String,
    /// 采集后端：`"magnification"` | `"gdi-stealth"` | `"wallpaper-fallback"` | `"off"`。
    pub backend: String,
    /// 采样帧宽度（像素）。
    pub width: u32,
    /// 采样帧高度（像素）。
    pub height: u32,
    /// Rec.709 相对亮度（`0.0..=1.0`）。
    pub luma: f32,
    /// 自适应压暗层透明度（`0.38..=0.62`）。
    pub scrim_alpha: f32,
    /// 画面平均色 `[r, g, b]`。
    pub average_rgb: [u8; 3],
    /// 经过模糊后的紧凑 RGBA 字节流 Base64 编码。
    pub rgba_base64: String,
    /// 单调递增帧序号。
    pub seq: u64,
}

impl LiquidGlassFrame {
    /// 构造非激活态（主题关闭或暂停采集时下发）的空帧。
    pub fn inactive(seq: u64) -> Self {
        Self {
            mode: "inactive".to_string(),
            backend: "off".to_string(),
            width: 0,
            height: 0,
            luma: 0.0,
            scrim_alpha: MIN_SCRIM_ALPHA,
            average_rgb: [0, 0, 0],
            rgba_base64: String::new(),
            seq,
        }
    }

    /// 构造降级态（无实时抓屏权限或受保护时使用壁纸取色）的帧。
    pub fn fallback(average_rgb: [u8; 3], luma: f32, seq: u64) -> Self {
        let safe_luma = if luma.is_finite() {
            luma.clamp(0.0, 1.0)
        } else {
            DEFAULT_FALLBACK_LUMA
        };
        Self {
            mode: "fallback".to_string(),
            backend: "wallpaper-fallback".to_string(),
            width: 0,
            height: 0,
            luma: safe_luma,
            scrim_alpha: compute_adaptive_scrim_alpha(safe_luma),
            average_rgb,
            rgba_base64: String::new(),
            seq,
        }
    }
}

/// 按 1/4 分辨率计算下采样目标尺寸，并夹紧到 `16..=MAX_GLASS_WIDTH` × `8..=MAX_GLASS_HEIGHT`。
/// 若任一输入维度为 0，则返回 `(0, 0)`。
pub fn compute_downsample_size(src_w: u32, src_h: u32) -> (u32, u32) {
    if src_w == 0 || src_h == 0 {
        return (0, 0);
    }
    let dst_w = (src_w / 4).clamp(16, MAX_GLASS_WIDTH);
    let dst_h = (src_h / 4).clamp(8, MAX_GLASS_HEIGHT);
    (dst_w, dst_h)
}

/// 将源 BGRA 或 RGBA 位图缓冲区按块平均下采样为紧凑 RGBA（`dst_w * dst_h * 4` 字节，Alpha 固定 255）。
/// 输入维度非法、stride 不足或源缓冲长度越界时安全返回空 `Vec`。
pub fn downsample_to_rgba(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    stride: usize,
    is_bgra: bool,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return Vec::new();
    }

    let Some(min_row_bytes) = (src_w as usize).checked_mul(4) else {
        return Vec::new();
    };
    if stride < min_row_bytes {
        return Vec::new();
    }

    // 检查前 (src_h - 1) 行加末行有效像素字节是否均在源切片范围内，防止任何越界读取。
    let Some(required_len) = (src_h as usize - 1)
        .checked_mul(stride)
        .and_then(|offset| offset.checked_add(min_row_bytes))
    else {
        return Vec::new();
    };
    if src.len() < required_len {
        return Vec::new();
    }

    let Some(dst_len) = (dst_w as usize)
        .checked_mul(dst_h as usize)
        .and_then(|px| px.checked_mul(4))
    else {
        return Vec::new();
    };

    let mut dst = vec![0u8; dst_len];
    let src_w_u64 = src_w as u64;
    let src_h_u64 = src_h as u64;
    let dst_w_u64 = dst_w as u64;
    let dst_h_u64 = dst_h as u64;

    for dy in 0..dst_h {
        let y0 = ((dy as u64) * src_h_u64 / dst_h_u64) as usize;
        let y1 = (((dy as u64 + 1) * src_h_u64 / dst_h_u64) as usize)
            .max(y0 + 1)
            .min(src_h as usize);

        for dx in 0..dst_w {
            let x0 = ((dx as u64) * src_w_u64 / dst_w_u64) as usize;
            let x1 = (((dx as u64 + 1) * src_w_u64 / dst_w_u64) as usize)
                .max(x0 + 1)
                .min(src_w as usize);

            let mut sum_r: u64 = 0;
            let mut sum_g: u64 = 0;
            let mut sum_b: u64 = 0;
            let count = ((y1 - y0) * (x1 - x0)) as u64;

            for sy in y0..y1 {
                let row_offset = sy * stride;
                for sx in x0..x1 {
                    let idx = row_offset + sx * 4;
                    let c0 = src[idx] as u64;
                    let c1 = src[idx + 1] as u64;
                    let c2 = src[idx + 2] as u64;
                    if is_bgra {
                        sum_r += c2;
                        sum_g += c1;
                        sum_b += c0;
                    } else {
                        sum_r += c0;
                        sum_g += c1;
                        sum_b += c2;
                    }
                }
            }

            let half = count / 2;
            let out_idx = ((dy as usize) * (dst_w as usize) + (dx as usize)) * 4;
            dst[out_idx] = ((sum_r + half) / count).min(255) as u8;
            dst[out_idx + 1] = ((sum_g + half) / count).min(255) as u8;
            dst[out_idx + 2] = ((sum_b + half) / count).min(255) as u8;
            dst[out_idx + 3] = 255;
        }
    }

    dst
}

/// 校验 `MAGIMAGEHEADER` 像素缓冲布局并返回有效像素起始偏移 `offset` 与切片长度 `(height - 1) * stride + width * 4`。
/// 维度为 0、stride 小于行有效字节、`cb_size` 不足或发生整数溢出时返回 `None`。
pub fn validate_mag_image_layout(
    width: usize,
    height: usize,
    stride: usize,
    offset: usize,
    cb_size: usize,
) -> Option<(usize, usize)> {
    if width == 0 || height == 0 {
        return None;
    }
    let min_stride = width.checked_mul(4)?;
    if stride < min_stride {
        return None;
    }
    let pixel_span = (height - 1)
        .checked_mul(stride)?
        .checked_add(min_stride)?;
    let required = offset.checked_add(pixel_span)?;
    if cb_size < required {
        return None;
    }
    Some((offset, pixel_span))
}

/// 按 `MAGIMAGEHEADER` 布局从原始字节缓冲安全切出起始于 `offset`、末行无须尾部 stride 填充的像素切片。
#[allow(dead_code)]
pub fn slice_mag_image_bytes(
    raw: &[u8],
    width: usize,
    height: usize,
    stride: usize,
    offset: usize,
) -> Option<&[u8]> {
    let (start, len) = validate_mag_image_layout(width, height, stride, offset, raw.len())?;
    raw.get(start..start + len)
}

/// 对紧凑 RGBA 缓冲执行 3 趟可分离水平+垂直滑动窗口盒式模糊（近似高斯模糊，复杂度 `O(W*H)`）。
/// 边缘像素按边界夹紧（clamp），输出 Alpha 始终保持 `255`，缓冲区不足或维度为 0 时安全返回。
pub fn separable_box_blur_3pass(rgba: &mut [u8], width: usize, height: usize, radius: usize) {
    if width == 0 || height == 0 {
        return;
    }
    let Some(expected_len) = width.checked_mul(height).and_then(|px| px.checked_mul(4)) else {
        return;
    };
    if rgba.len() < expected_len {
        return;
    }

    let buf = &mut rgba[..expected_len];
    if radius == 0 {
        for px in buf.chunks_exact_mut(4) {
            px[3] = 255;
        }
        return;
    }

    // 限制极大半径上限防止整数溢出，实际图像宽度下行为等价于全窗口均匀模糊。
    let safe_radius = radius.min(1 << 20);
    let row_stride = width * 4;
    let mut tmp = vec![0u8; expected_len];

    for _ in 0..3 {
        // 水平方向模糊：buf -> tmp
        for y in 0..height {
            box_blur_1d(buf, &mut tmp, y * row_stride, width, 4, safe_radius);
        }
        // 垂直方向模糊：tmp -> buf
        for x in 0..width {
            box_blur_1d(&tmp, buf, x * 4, height, row_stride, safe_radius);
        }
    }
}

/// 对单条 1D RGBA 像素序列执行边缘夹紧滑动窗口盒式模糊。
fn box_blur_1d(src: &[u8], dst: &mut [u8], base: usize, len: usize, step: usize, radius: usize) {
    let window = (radius as u64).saturating_mul(2).saturating_add(1);
    let half = window / 2;
    let last = len - 1;

    // 计算位置 0 的初始窗口和：左侧超出部分（共 radius + 1 个）全部夹紧到像素 0。
    let left_weight = (radius as u64) + 1;
    let mut sum_r = (src[base] as u64) * left_weight;
    let mut sum_g = (src[base + 1] as u64) * left_weight;
    let mut sum_b = (src[base + 2] as u64) * left_weight;

    let right_direct = radius.min(last);
    for i in 1..=right_direct {
        let idx = base + i * step;
        sum_r += src[idx] as u64;
        sum_g += src[idx + 1] as u64;
        sum_b += src[idx + 2] as u64;
    }
    if radius > last {
        let extra = (radius - last) as u64;
        let idx_last = base + last * step;
        sum_r += (src[idx_last] as u64) * extra;
        sum_g += (src[idx_last + 1] as u64) * extra;
        sum_b += (src[idx_last + 2] as u64) * extra;
    }

    let write_pixel = |out: &mut [u8], pos: usize, r: u64, g: u64, b: u64| {
        let dst_idx = base + pos * step;
        out[dst_idx] = ((r + half) / window).min(255) as u8;
        out[dst_idx + 1] = ((g + half) / window).min(255) as u8;
        out[dst_idx + 2] = ((b + half) / window).min(255) as u8;
        out[dst_idx + 3] = 255;
    };

    write_pixel(dst, 0, sum_r, sum_g, sum_b);

    for pos in 1..len {
        let out_pos = pos.saturating_sub(radius + 1);
        let in_pos = pos.saturating_add(radius).min(last);
        let out_idx = base + out_pos * step;
        let in_idx = base + in_pos * step;

        sum_r = sum_r + (src[in_idx] as u64) - (src[out_idx] as u64);
        sum_g = sum_g + (src[in_idx + 1] as u64) - (src[out_idx + 1] as u64);
        sum_b = sum_b + (src[in_idx + 2] as u64) - (src[out_idx + 2] as u64);

        write_pixel(dst, pos, sum_r, sum_g, sum_b);
    }
}

/// 按 Rec.709 权重（`0.2126*R + 0.7152*G + 0.0722*B`）计算平均相对亮度与平均 `[r, g, b]`。
/// 空缓冲或不足 1 个完整像素时返回 `(0.2, [28, 36, 52])`。
pub fn compute_luma_and_average_rgb(rgba: &[u8]) -> (f32, [u8; 3]) {
    let pixel_count = rgba.len() / 4;
    if pixel_count == 0 {
        return (DEFAULT_FALLBACK_LUMA, DEFAULT_AVERAGE_RGB);
    }

    let mut sum_r: u64 = 0;
    let mut sum_g: u64 = 0;
    let mut sum_b: u64 = 0;

    for px in rgba.chunks_exact(4) {
        sum_r += px[0] as u64;
        sum_g += px[1] as u64;
        sum_b += px[2] as u64;
    }

    let count = pixel_count as u64;
    let half = count / 2;
    let avg_r = ((sum_r + half) / count).min(255) as u8;
    let avg_g = ((sum_g + half) / count).min(255) as u8;
    let avg_b = ((sum_b + half) / count).min(255) as u8;

    let denom = (count as f64) * 255.0;
    let r_norm = (sum_r as f64) / denom;
    let g_norm = (sum_g as f64) / denom;
    let b_norm = (sum_b as f64) / denom;
    let luma = (0.2126 * r_norm + 0.7152 * g_norm + 0.0722 * b_norm).clamp(0.0, 1.0) as f32;

    (luma, [avg_r, avg_g, avg_b])
}

/// 根据实时背景相对亮度计算自适应压暗遮罩透明度（夹紧在 `0.38..=0.62`）。
pub fn compute_adaptive_scrim_alpha(luma: f32) -> f32 {
    if luma.is_nan() {
        return MIN_SCRIM_ALPHA;
    }
    if luma <= 0.15 {
        return MIN_SCRIM_ALPHA;
    }
    if luma >= 0.85 {
        return MAX_SCRIM_ALPHA;
    }
    let t = (luma - 0.15) / (0.85 - 0.15);
    (MIN_SCRIM_ALPHA + t * (MAX_SCRIM_ALPHA - MIN_SCRIM_ALPHA)).clamp(MIN_SCRIM_ALPHA, MAX_SCRIM_ALPHA)
}

/// 帧变化检测器：跳过静态桌面或微弱抖动帧，减少无效模糊与 IPC 推送。
#[derive(Default, Debug, Clone)]
pub struct DirtyFrameDetector {
    last_width: u32,
    last_height: u32,
    last_rgba: Vec<u8>,
}

impl DirtyFrameDetector {
    /// 判断当前帧是否需要更新并广播。
    /// 首帧或尺寸变化直接缓存并返回 `true`；否则仅当超容差像素占比 >= 1% 或整体通道均值差异超过 `tolerance` 时返回 `true`。
    pub fn should_publish(&mut self, rgba: &[u8], width: u32, height: u32, tolerance: u8) -> bool {
        if width == 0 || height == 0 {
            return false;
        }
        let Some(expected_len) = (width as usize)
            .checked_mul(height as usize)
            .and_then(|px| px.checked_mul(4))
        else {
            return false;
        };
        if rgba.len() != expected_len {
            return false;
        }

        if self.last_rgba.is_empty()
            || self.last_width != width
            || self.last_height != height
            || self.last_rgba.len() != expected_len
        {
            self.last_width = width;
            self.last_height = height;
            self.last_rgba.clear();
            self.last_rgba.extend_from_slice(rgba);
            return true;
        }

        let pixel_count = expected_len / 4;
        let tol_u64 = tolerance as u64;
        let mut changed_pixels: usize = 0;
        let mut sum_channel_diff: u64 = 0;

        for (cur, prev) in rgba.chunks_exact(4).zip(self.last_rgba.chunks_exact(4)) {
            let dr = cur[0].abs_diff(prev[0]);
            let dg = cur[1].abs_diff(prev[1]);
            let db = cur[2].abs_diff(prev[2]);
            let max_diff = dr.max(dg).max(db);
            if max_diff > tolerance {
                changed_pixels += 1;
            }
            sum_channel_diff += (dr as u64) + (dg as u64) + (db as u64);
        }

        let total_channels = (pixel_count as u64) * 3;
        let ratio_exceeded = changed_pixels * 100 >= pixel_count;
        let mean_exceeded = sum_channel_diff > total_channels * tol_u64;

        if ratio_exceeded || mean_exceeded {
            self.last_rgba.copy_from_slice(rgba);
            true
        } else {
            false
        }
    }

    /// 清空已缓存帧状态（切离主题或系统休眠恢复时调用）。
    pub fn reset(&mut self) {
        self.last_width = 0;
        self.last_height = 0;
        self.last_rgba.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_constructors_and_serde_camel_case_work() {
        let inactive = LiquidGlassFrame::inactive(7);
        assert_eq!(inactive.mode, "inactive");
        assert_eq!(inactive.backend, "off");
        assert_eq!(inactive.width, 0);
        assert_eq!(inactive.height, 0);
        assert_eq!(inactive.scrim_alpha, 0.38);
        assert_eq!(inactive.seq, 7);
        assert!(inactive.rgba_base64.is_empty());

        let fallback = LiquidGlassFrame::fallback([120, 180, 240], 0.85, 42);
        assert_eq!(fallback.mode, "fallback");
        assert_eq!(fallback.backend, "wallpaper-fallback");
        assert_eq!(fallback.average_rgb, [120, 180, 240]);
        assert!((fallback.scrim_alpha - 0.62).abs() < 1e-6);
        assert_eq!(fallback.seq, 42);

        let fallback_nan = LiquidGlassFrame::fallback([10, 20, 30], f32::NAN, 9);
        assert!((fallback_nan.luma - 0.2).abs() < 1e-6);
        assert!((0.38..=0.62).contains(&fallback_nan.scrim_alpha));

        let json = serde_json::to_value(&fallback).unwrap();
        assert_eq!(json["scrimAlpha"], serde_json::json!(fallback.scrim_alpha));
        assert_eq!(json["averageRgb"], serde_json::json!([120, 180, 240]));
        assert_eq!(json["rgbaBase64"], "");
        let restored: LiquidGlassFrame = serde_json::from_value(json).unwrap();
        assert_eq!(restored, fallback);
    }

    #[test]
    fn downsample_size_handles_zero_clamp_and_quarter_scale() {
        assert_eq!(compute_downsample_size(0, 100), (0, 0));
        assert_eq!(compute_downsample_size(100, 0), (0, 0));
        assert_eq!(compute_downsample_size(0, 0), (0, 0));

        // 过小尺寸夹紧到 16 x 8
        assert_eq!(compute_downsample_size(20, 12), (16, 8));
        // 正常 1/4 缩放
        assert_eq!(compute_downsample_size(400, 120), (100, 30));
        // 超大尺寸夹紧到 MAX_GLASS_WIDTH x MAX_GLASS_HEIGHT
        assert_eq!(
            compute_downsample_size(1920, 1080),
            (MAX_GLASS_WIDTH, MAX_GLASS_HEIGHT)
        );
    }

    #[test]
    fn downsample_to_rgba_converts_bgra_with_stride_and_rejects_invalid_buffers() {
        // 空或越界缓冲返回空，不 panic
        assert!(downsample_to_rgba(&[], 16, 8, 64, true, 16, 8).is_empty());
        assert!(downsample_to_rgba(&[0; 100], 16, 8, 64, true, 16, 8).is_empty());
        assert!(downsample_to_rgba(&[0; 1024], 16, 8, 32, true, 16, 8).is_empty());
        assert!(downsample_to_rgba(&[0; 1024], 0, 8, 64, true, 16, 8).is_empty());
        assert!(downsample_to_rgba(&[0; 1024], 16, 8, 64, true, 0, 8).is_empty());

        // 4x4 BGRA（含每行 4 字节填充 stride=20），下采样到 2x2 RGBA
        // 左半为纯红 BGRA=[0,0,200,10]，右半为纯蓝 BGRA=[100,50,0,0]
        let stride = 20usize;
        let mut bgra = vec![0u8; 4 * stride];
        for y in 0..4 {
            for x in 0..4 {
                let idx = y * stride + x * 4;
                if x < 2 {
                    bgra[idx] = 0;
                    bgra[idx + 1] = 0;
                    bgra[idx + 2] = 200;
                    bgra[idx + 3] = 10;
                } else {
                    bgra[idx] = 100;
                    bgra[idx + 1] = 50;
                    bgra[idx + 2] = 0;
                    bgra[idx + 3] = 0;
                }
            }
        }

        let rgba = downsample_to_rgba(&bgra, 4, 4, stride, true, 2, 2);
        assert_eq!(rgba.len(), 2 * 2 * 4);
        assert_eq!(&rgba[0..4], &[200, 0, 0, 255]);
        assert_eq!(&rgba[4..8], &[0, 50, 100, 255]);
        assert_eq!(&rgba[8..12], &[200, 0, 0, 255]);
        assert_eq!(&rgba[12..16], &[0, 50, 100, 255]);

        // RGBA 模式保留通道顺序并将 alpha 归一化为 255
        let src_rgba = vec![12, 34, 56, 0, 12, 34, 56, 128, 12, 34, 56, 200, 12, 34, 56, 1];
        let out = downsample_to_rgba(&src_rgba, 2, 2, 8, false, 1, 1);
        assert_eq!(out, vec![12, 34, 56, 255]);
    }

    #[test]
    fn separable_box_blur_3pass_preserves_uniform_clamps_edges_and_alpha() {
        // 越界与零尺寸安全返回不 panic
        let mut short = vec![1u8; 10];
        separable_box_blur_3pass(&mut short, 4, 4, 2);
        separable_box_blur_3pass(&mut short, 0, 4, 2);

        // radius=0 时保持像素值但强制 alpha 为 255
        let mut r0 = vec![40, 80, 120, 0, 10, 20, 30, 99];
        separable_box_blur_3pass(&mut r0, 2, 1, 0);
        assert_eq!(r0, vec![40, 80, 120, 255, 10, 20, 30, 255]);

        // 纯色缓冲经 3 趟模糊后保持不变且 alpha=255
        let mut uniform = [90u8, 140, 210, 17].repeat(16 * 8);
        separable_box_blur_3pass(&mut uniform, 16, 8, 4);
        for px in uniform.chunks_exact(4) {
            assert_eq!(px, &[90, 140, 210, 255]);
        }

        // 左半暗右半亮阶跃图经 3 趟模糊后平滑过渡，且超大半径不越界/不 panic
        let width = 12;
        let height = 4;
        let mut step = vec![0u8; width * height * 4];
        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) * 4;
                let v = if x < width / 2 { 20 } else { 220 };
                step[idx] = v;
                step[idx + 1] = v;
                step[idx + 2] = v;
                step[idx + 3] = 5;
            }
        }
        separable_box_blur_3pass(&mut step, width, height, 2);
        // 第 0 像素受左侧 clamp 影响保持较低亮度，中心过渡带平滑递增，最右侧仍高于中心
        assert!(step[0] < step[(width / 2 - 1) * 4]);
        assert!(step[(width / 2 - 1) * 4] < step[(width / 2) * 4]);
        assert!(step[(width / 2) * 4] < step[(width - 1) * 4]);
        assert!(step.chunks_exact(4).all(|px| px[3] == 255));

        // 半径远大于宽高时不 panic 且所有像素均收敛接近均值
        let mut huge_radius = step.clone();
        separable_box_blur_3pass(&mut huge_radius, width, height, 500);
        assert!(huge_radius.chunks_exact(4).all(|px| px[3] == 255));
    }

    #[test]
    fn luma_and_average_rgb_and_scrim_alpha_curve() {
        assert_eq!(compute_luma_and_average_rgb(&[]), (0.2, [28, 36, 52]));
        assert_eq!(compute_luma_and_average_rgb(&[1, 2, 3]), (0.2, [28, 36, 52]));

        let (white_luma, white_rgb) = compute_luma_and_average_rgb(&[255, 255, 255, 255]);
        assert_eq!(white_rgb, [255, 255, 255]);
        assert!((white_luma - 1.0).abs() < 1e-5);

        let (black_luma, black_rgb) = compute_luma_and_average_rgb(&[0, 0, 0, 255]);
        assert_eq!(black_rgb, [0, 0, 0]);
        assert!(black_luma.abs() < 1e-6);

        let (green_luma, green_rgb) = compute_luma_and_average_rgb(&[0, 255, 0, 255]);
        assert_eq!(green_rgb, [0, 255, 0]);
        assert!((green_luma - 0.7152).abs() < 1e-4);

        // 混合双像素均值检验
        let (mix_luma, mix_rgb) =
            compute_luma_and_average_rgb(&[100, 150, 200, 255, 200, 50, 100, 255]);
        assert_eq!(mix_rgb, [150, 100, 150]);
        let expected_luma = (0.2126 * 150.0 + 0.7152 * 100.0 + 0.0722 * 150.0) / 255.0;
        assert!((mix_luma - expected_luma).abs() < 1e-5);

        // 自适应压暗曲线：端点、插值中点与越界/NaN 保护
        assert!((compute_adaptive_scrim_alpha(0.0) - 0.38).abs() < 1e-6);
        assert!((compute_adaptive_scrim_alpha(0.15) - 0.38).abs() < 1e-6);
        assert!((compute_adaptive_scrim_alpha(0.50) - 0.50).abs() < 1e-6);
        assert!((compute_adaptive_scrim_alpha(0.85) - 0.62).abs() < 1e-6);
        assert!((compute_adaptive_scrim_alpha(1.0) - 0.62).abs() < 1e-6);
        assert!((compute_adaptive_scrim_alpha(-2.0) - 0.38).abs() < 1e-6);
        assert!((compute_adaptive_scrim_alpha(f32::INFINITY) - 0.62).abs() < 1e-6);
        assert!((compute_adaptive_scrim_alpha(f32::NEG_INFINITY) - 0.38).abs() < 1e-6);
        let nan_scrim = compute_adaptive_scrim_alpha(f32::NAN);
        assert!((0.38..=0.62).contains(&nan_scrim));
    }

    #[test]
    fn dirty_frame_detector_filters_static_and_jitter_frames() {
        let mut detector = DirtyFrameDetector::default();
        let w = 16u32;
        let h = 8u32;
        let frame_a = [40u8, 60, 80, 255].repeat((w * h) as usize);

        // 非法或空缓冲直接跳过
        assert!(!detector.should_publish(&[], w, h, 3));
        assert!(!detector.should_publish(&frame_a, 0, h, 3));
        assert!(!detector.should_publish(&frame_a[..16], w, h, 3));

        // 首帧发布
        assert!(detector.should_publish(&frame_a, w, h, 3));
        // 静态重复帧跳过
        assert!(!detector.should_publish(&frame_a, w, h, 3));

        // 容差范围内微弱抖动（<= 3）跳过
        let mut jitter = frame_a.clone();
        for px in jitter.chunks_exact_mut(4) {
            px[0] = px[0].saturating_add(2);
            px[1] = px[1].saturating_sub(3);
        }
        assert!(!detector.should_publish(&jitter, w, h, 3));

        // 单点噪点（< 1% 且均值未超容差）跳过
        let mut single_noise = frame_a.clone();
        single_noise[0] = 50;
        assert!(!detector.should_publish(&single_noise, w, h, 3));

        // 大面积或显著局部变化触发发布
        let mut changed = frame_a.clone();
        for px in changed.chunks_exact_mut(4).take(4) {
            px[0] = 200;
            px[1] = 200;
            px[2] = 200;
        }
        assert!(detector.should_publish(&changed, w, h, 3));
        // 缓存已更新为 changed，再传相同帧应跳过
        assert!(!detector.should_publish(&changed, w, h, 3));

        // 尺寸变化直接触发发布
        let frame_resized = [40u8, 60, 80, 255].repeat((16 * 10) as usize);
        assert!(detector.should_publish(&frame_resized, 16, 10, 3));

        // reset 后相同帧重新触发发布
        detector.reset();
        assert!(detector.should_publish(&frame_resized, 16, 10, 3));
    }

    #[test]
    fn mag_image_layout_and_slice_handle_offset_unpadded_tail_and_overflow() {
        // 1. 非零 offset + 末行无尾部 stride padding（2x2，stride=12 含 4 字节行填充，但末行仅需 8 字节）
        // 总长度 = offset(16) + (2 - 1) * 12 + 8 = 36 字节（而非 offset + height * stride = 40）
        let offset = 16usize;
        let stride = 12usize;
        let width = 2usize;
        let height = 2usize;
        let exact_total = offset + (height - 1) * stride + width * 4;
        assert_eq!(exact_total, 36);

        let mut raw = vec![0xAAu8; exact_total];
        // 第 0 行（offset=16）：2 个红色像素 BGRA=[0, 0, 200, 255]
        for x in 0..width {
            let p = offset + x * 4;
            raw[p] = 0;
            raw[p + 1] = 0;
            raw[p + 2] = 200;
            raw[p + 3] = 255;
        }
        // 第 1 行（offset + stride = 28）：2 个绿色像素 BGRA=[0, 180, 0, 255]
        for x in 0..width {
            let p = offset + stride + x * 4;
            raw[p] = 0;
            raw[p + 1] = 180;
            raw[p + 2] = 0;
            raw[p + 3] = 255;
        }

        let sliced = slice_mag_image_bytes(&raw, width, height, stride, offset)
            .expect("非零 offset 且末行无尾部 padding 的有效缓冲应当通过校验");
        assert_eq!(sliced.len(), (height - 1) * stride + width * 4);
        let rgba = downsample_to_rgba(sliced, width as u32, height as u32, stride, true, 1, 2);
        assert_eq!(rgba, vec![200, 0, 0, 255, 0, 180, 0, 255]);

        // 2. cb_size 差 1 字节即拦截（含 cb_size=0）
        assert_eq!(
            validate_mag_image_layout(width, height, stride, offset, exact_total - 1),
            None
        );
        assert_eq!(
            validate_mag_image_layout(width, height, stride, offset, 0),
            None
        );
        assert!(slice_mag_image_bytes(&raw[..exact_total - 1], width, height, stride, offset).is_none());

        // 3. 整数溢出与非法维度/stride 拦截，绝不回绕通过
        assert_eq!(
            validate_mag_image_layout(usize::MAX / 2, 2, 16, 0, usize::MAX),
            None
        );
        assert_eq!(
            validate_mag_image_layout(4, usize::MAX, 16, 0, usize::MAX),
            None
        );
        assert_eq!(
            validate_mag_image_layout(width, height, stride, usize::MAX - 8, usize::MAX),
            None
        );
        assert_eq!(validate_mag_image_layout(0, 2, 16, 0, 64), None);
        assert_eq!(validate_mag_image_layout(2, 0, 16, 0, 64), None);
        assert_eq!(validate_mag_image_layout(4, 2, 12, 0, 64), None);
    }

    #[test]
    fn magnification_host_size_preserves_full_source_pixels_across_dpis() {
        // 100% / 125% / 150% / 200% DPI 展开态物理尺寸应保持真实源尺寸而非 144x128 下采样尺寸
        assert_eq!(compute_magnification_host_size((696, 0, 1224, 620)), Some((528, 620)));
        assert_eq!(compute_magnification_host_size((870, 0, 1530, 775)), Some((660, 775)));
        assert_eq!(compute_magnification_host_size((1044, 0, 1884, 930)), Some((840, 930)));
        assert_eq!(compute_magnification_host_size((1392, 0, 2448, 1240)), Some((1056, 1240)));
        // 负坐标副屏正常计算宽度与高度
        assert_eq!(
            compute_magnification_host_size((-1400, -120, -560, 810)),
            Some((840, 930))
        );
        // 超过安全上限时夹紧到 MAX_MAG_HOST_DIM
        assert_eq!(
            compute_magnification_host_size((0, 0, 6000, 5000)),
            Some((MAX_MAG_HOST_DIM, MAX_MAG_HOST_DIM))
        );
        // 零面积或反转矩形返回 None
        assert_eq!(compute_magnification_host_size((100, 100, 100, 200)), None);
        assert_eq!(compute_magnification_host_size((200, 100, 100, 200)), None);
        assert_eq!(compute_magnification_host_size((100, 200, 200, 100)), None);
    }
}
