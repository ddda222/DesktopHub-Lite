#!/usr/bin/env python3
"""
DesktopHub-Lite 实机窗口 180Hz 抓取、垫底对比窗与像素级抖动/灰边分析服务。
通过 stdin/stdout 逐行 JSON-RPC 通信，常驻运行以避免反复启停 Python 进程。

依赖：Python 标准库 + 本机已安装的 mss、numpy、Pillow。
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import json
import os
import shutil
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import mss
import numpy as np
from PIL import Image, ImageDraw

# 强制 UTF-8 标准流，避免 Windows 中文区域默认 GBK 导致与 Node 端 JSON-RPC 中文标题/路径乱码
for _stream in (sys.stdin, sys.stdout):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

# ---------------- Win32 基础结构体与函数 ----------------

user32 = ctypes.windll.user32
dwmapi = ctypes.windll.dwmapi
kernel32 = ctypes.windll.kernel32

# 开启进程级 Per-Monitor DPI 感知，确保 GetWindowRect 与 mss 像素坐标 1:1 对齐
try:
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception:
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

DWMWA_EXTENDED_FRAME_BOUNDS = 9
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
SWP_HIDEWINDOW = 0x0080

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", wt.LONG),
        ("top", wt.LONG),
        ("right", wt.LONG),
        ("bottom", wt.LONG),
    ]


class FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", wt.DWORD), ("dwHighDateTime", wt.DWORD)]


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", wt.DWORD),
        ("PageFaultCount", wt.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


psapi = ctypes.windll.psapi


def _filetime_to_int(ft: FILETIME) -> int:
    return (int(ft.dwHighDateTime) << 32) | int(ft.dwLowDateTime)


def get_display_info() -> dict[str, Any]:
    dm = ctypes.create_string_buffer(220)
    ok = user32.EnumDisplaySettingsW(None, -1, dm)
    width = height = 0
    refresh_hz = 60
    if ok:
        width, height = struct.unpack_from("<II", dm, 172)
        hz = struct.unpack_from("<I", dm, 184)[0]
        if hz > 0:
            refresh_hz = int(hz)
    dpi = 96
    try:
        dpi = int(user32.GetDpiForSystem())
    except Exception:
        pass
    scale = round(dpi / 96.0, 2) if dpi > 0 else 1.0
    return {
        "width": int(width),
        "height": int(height),
        "refreshHz": refresh_hz,
        "dpi": dpi,
        "scale": scale,
        "frameBudgetMs": round(1000.0 / max(30, refresh_hz), 3),
    }


def get_window_rect(hwnd: int) -> tuple[int, int, int, int] | None:
    rc = RECT()
    if not user32.GetWindowRect(wt.HWND(hwnd), ctypes.byref(rc)):
        return None
    return (int(rc.left), int(rc.top), int(rc.right), int(rc.bottom))


def get_extended_frame_rect(hwnd: int) -> tuple[int, int, int, int] | None:
    rc = RECT()
    hr = dwmapi.DwmGetWindowAttribute(
        wt.HWND(hwnd),
        DWMWA_EXTENDED_FRAME_BOUNDS,
        ctypes.byref(rc),
        ctypes.sizeof(rc),
    )
    if hr != 0:
        return get_window_rect(hwnd)
    return (int(rc.left), int(rc.top), int(rc.right), int(rc.bottom))


def find_windows(pid: int) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wt.HWND, wt.LPARAM)

    def callback(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(wt.HWND(hwnd)):
            return True
        win_pid = wt.DWORD(0)
        user32.GetWindowThreadProcessId(wt.HWND(hwnd), ctypes.byref(win_pid))
        if int(win_pid.value) != pid:
            return True
        length = user32.GetWindowTextLengthW(wt.HWND(hwnd))
        buf = ctypes.create_unicode_buffer(max(1, length + 1))
        user32.GetWindowTextW(wt.HWND(hwnd), buf, length + 1)
        rc = get_window_rect(int(hwnd))
        ext = get_extended_frame_rect(int(hwnd))
        if not rc:
            return True
        w = rc[2] - rc[0]
        h = rc[3] - rc[1]
        if w <= 2 or h <= 2:
            return True
        cls_buf = ctypes.create_unicode_buffer(128)
        user32.GetClassNameW(wt.HWND(hwnd), cls_buf, 128)
        results.append(
            {
                "hwnd": int(hwnd),
                "title": buf.value,
                "className": cls_buf.value,
                "rect": list(rc),
                "extendedRect": list(ext) if ext else list(rc),
                "width": w,
                "height": h,
            }
        )
        return True

    user32.EnumWindows(EnumWindowsProc(callback), 0)
    return results


# ---------------- 无焦点垫底背景窗（纯黑 / 纯白 / 棋盘格） ----------------


class BackdropController:
    """使用独立 tkinter 线程绘制无边框不抢焦点垫底窗，并精准置于目标 QA 窗口正下方。"""

    def __init__(self) -> None:
        self._ready = threading.Event()
        self._hwnd: int = 0
        self._tk = None
        self._canvas = None
        self._checker_photo = None
        self._thread: threading.Thread | None = None
        self._cmd_lock = threading.Lock()
        self._pending: list[tuple[str, Any, threading.Event, list[Any]]] = []

    def _ensure_started(self) -> None:
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._run_loop, name="qa-backdrop", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=5.0)

    def _run_loop(self) -> None:
        import tkinter as tk
        from PIL import ImageTk

        root = tk.Tk()
        root.overrideredirect(True)
        root.attributes("-topmost", True)
        root.withdraw()
        root.configure(bg="#000000")
        canvas = tk.Canvas(root, highlightthickness=0, bd=0, bg="#000000")
        canvas.pack(fill="both", expand=True)

        # 生成 16px 灰白高对比棋盘格底图，专测透明边缘毛刺
        tile = 16
        img = Image.new("RGB", (64, 64), (242, 244, 247))
        draw = ImageDraw.Draw(img)
        for y in range(0, 64, tile):
            for x in range(0, 64, tile):
                if ((x // tile) + (y // tile)) % 2 == 1:
                    draw.rectangle([x, y, x + tile - 1, y + tile - 1], fill=(176, 184, 196))
        checker_photo = ImageTk.PhotoImage(img)

        root.update_idletasks()
        # 设为 WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE，避免出现在任务栏或抢占焦点
        hwnd = int(root.winfo_id())
        parent_hwnd = int(user32.GetParent(wt.HWND(hwnd)) or hwnd)
        GWL_EXSTYLE = -20
        WS_EX_TOOLWINDOW = 0x00000080
        WS_EX_NOACTIVATE = 0x08000000
        try:
            ex = user32.GetWindowLongW(wt.HWND(parent_hwnd), GWL_EXSTYLE)
            user32.SetWindowLongW(wt.HWND(parent_hwnd), GWL_EXSTYLE, ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)
        except Exception:
            pass

        self._hwnd = parent_hwnd
        self._tk = root
        self._canvas = canvas
        self._checker_photo = checker_photo
        self._ready.set()

        def pump() -> None:
            while True:
                with self._cmd_lock:
                    if not self._pending:
                        break
                    kind, payload, done, out = self._pending.pop(0)
                try:
                    if kind == "set":
                        mode, target_hwnd, padding, fixed_roi = payload
                        self._apply_on_thread(mode, target_hwnd, padding, fixed_roi)
                    elif kind == "destroy":
                        root.destroy()
                        done.set()
                        return
                except Exception as exc:
                    out.append(str(exc))
                finally:
                    done.set()
            root.after(16, pump)

        root.after(16, pump)
        root.mainloop()

    def _apply_on_thread(
        self,
        mode: str,
        target_hwnd: int,
        padding: int,
        fixed_roi: dict[str, int] | None = None,
    ) -> None:
        root = self._tk
        canvas = self._canvas
        if root is None or canvas is None:
            return
        if mode == "off" or target_hwnd == 0:
            user32.SetWindowPos(
                wt.HWND(self._hwnd),
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_HIDEWINDOW,
            )
            root.withdraw()
            return

        disp = get_display_info()
        dw = disp["width"] or 2560
        dh = disp["height"] or 1440
        rc = get_window_rect(target_hwnd) if target_hwnd else None
        if fixed_roi:
            fx = int(fixed_roi.get("left", 0))
            fy = int(fixed_roi.get("top", 0))
            fr = fx + int(fixed_roi.get("width", 400))
            fb = fy + int(fixed_roi.get("height", 300))
            # 与目标窗口矩形取外接并集，确保垫底布始终完整包裹目标窗口，避免扫出外部桌面/Orca 窗口边缘
            if rc:
                fx = min(fx, rc[0])
                fy = min(fy, rc[1])
                fr = max(fr, rc[2])
                fb = max(fb, rc[3])
            x = max(0, fx - padding)
            y = max(0, fy - padding)
            r = min(dw, fr + padding)
            b = min(dh, fb + padding)
        else:
            if not rc:
                return
            x = max(0, rc[0] - padding)
            y = max(0, rc[1] - padding)
            r = min(dw, rc[2] + padding)
            b = min(dh, rc[3] + padding)
        w = max(16, r - x)
        h = max(16, b - y)

        root.geometry(f"{w}x{h}+{x}+{y}")
        canvas.delete("all")
        if mode == "black":
            canvas.configure(bg="#000000")
            root.configure(bg="#000000")
        elif mode == "white":
            canvas.configure(bg="#FFFFFF")
            root.configure(bg="#FFFFFF")
        elif mode == "checker":
            canvas.configure(bg="#F2F4F7")
            root.configure(bg="#F2F4F7")
            photo = self._checker_photo
            for cy in range(0, h, 64):
                for cx in range(0, w, 64):
                    canvas.create_image(cx, cy, image=photo, anchor="nw")
        root.deiconify()
        root.update_idletasks()
        # 精准插入目标 QA 窗口正下方一层（HWND_INSERT_AFTER = target_hwnd）
        user32.SetWindowPos(
            wt.HWND(self._hwnd),
            wt.HWND(target_hwnd),
            x,
            y,
            w,
            h,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )

    def set_mode(
        self,
        mode: str,
        target_hwnd: int = 0,
        padding: int = 48,
        fixed_roi: dict[str, int] | None = None,
    ) -> dict[str, Any]:
        if mode == "off" and self._thread is None:
            return {"ok": True, "hwnd": 0, "mode": "off"}
        self._ensure_started()
        done = threading.Event()
        err: list[str] = []
        with self._cmd_lock:
            self._pending.append(("set", (mode, int(target_hwnd), int(padding), fixed_roi), done, err))
        done.wait(timeout=3.0)
        if err:
            return {"ok": False, "error": err[0]}
        time.sleep(0.05)  # 等待 DWM 完成一帧合成
        return {"ok": True, "hwnd": self._hwnd, "mode": mode}

    def close(self) -> None:
        if self._thread is None:
            return
        done = threading.Event()
        err: list[str] = []
        with self._cmd_lock:
            self._pending.append(("destroy", None, done, err))
        done.wait(timeout=2.0)


# ---------------- 截图、DWM 灰边扫描与 180Hz 帧流分析 ----------------


def _compute_roi(rect: tuple[int, int, int, int], margin: int, disp: dict[str, Any]) -> dict[str, int]:
    dw = disp["width"] or 2560
    dh = disp["height"] or 1440
    left = max(0, rect[0] - margin)
    top = max(0, rect[1] - margin)
    right = min(dw, rect[2] + margin)
    bottom = min(dh, rect[3] + margin)
    return {
        "left": int(left),
        "top": int(top),
        "width": max(4, int(right - left)),
        "height": max(4, int(bottom - top)),
    }


def _scan_dwm_border(rgb: np.ndarray, win_box_in_roi: tuple[int, int, int, int], backdrop_mode: str) -> dict[str, Any]:
    """扫描目标窗口四条外边紧邻的 1~3px 环带，检测 DWM 灰边 / 强制亮边 / 异常杂色。"""
    if backdrop_mode not in ("black", "white"):
        return {"checked": False}
    expected = 0 if backdrop_mode == "black" else 255
    tol = 28
    h, w, _ = rgb.shape
    lx, ty, rx, by = win_box_in_roi
    rings: list[np.ndarray] = []
    # 上/下/左/右各取窗口边界外侧 1~2px（避开透明窗口本身可能带有的 6~8px 内边距投影）
    for dy in (1, 2):
        if ty - dy >= 0:
            rings.append(np.abs(rgb[ty - dy, max(0, lx) : min(w, rx)].astype(np.int16) - expected).max(axis=1))
        if by + dy - 1 < h:
            rings.append(np.abs(rgb[by + dy - 1, max(0, lx) : min(w, rx)].astype(np.int16) - expected).max(axis=1))
    for dx in (1, 2):
        if lx - dx >= 0:
            rings.append(np.abs(rgb[max(0, ty) : min(h, by), lx - dx].astype(np.int16) - expected).max(axis=1))
        if rx + dx - 1 < w:
            rings.append(np.abs(rgb[max(0, ty) : min(h, by), rx + dx - 1].astype(np.int16) - expected).max(axis=1))
    suspect_pixels = 0
    max_run = 0
    for line in rings:
        bad = line > tol
        suspect_pixels += int(bad.sum())
        run = 0
        for v in bad:
            if v:
                run += 1
                if run > max_run:
                    max_run = run
            else:
                run = 0
    return {
        "checked": True,
        "backdrop": backdrop_mode,
        "suspectPixels": suspect_pixels,
        "maxRunPx": max_run,
        "borderClean": max_run < 24,
    }


def capture_snapshot(
    hwnd: int,
    margin: int,
    backdrop_mode: str,
    out_path: str,
    check_dwm_border: bool = True,
) -> dict[str, Any]:
    disp = get_display_info()
    rc = get_window_rect(hwnd)
    if not rc:
        return {"ok": False, "error": f"找不到窗口句柄 {hwnd}"}
    roi = _compute_roi(rc, margin, disp)
    with mss.MSS() as sct:
        shot = sct.grab(roi)
        arr = np.asarray(shot, dtype=np.uint8)[:, :, :3][:, :, ::-1].copy()  # BGRA -> RGB
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(arr).save(out_path, format="PNG")
    win_box = (rc[0] - roi["left"], rc[1] - roi["top"], rc[2] - roi["left"], rc[3] - roi["top"])
    border = (
        _scan_dwm_border(arr, win_box, backdrop_mode)
        if check_dwm_border
        else {"checked": False}
    )
    return {
        "ok": True,
        "path": out_path,
        "roi": roi,
        "windowRect": list(rc),
        "border": border,
    }


def _count_reversals(values: list[int], min_step: int = 2) -> int:
    reversals = 0
    last_dir = 0
    for i in range(1, len(values)):
        delta = values[i] - values[i - 1]
        if abs(delta) < min_step:
            continue
        cur_dir = 1 if delta > 0 else -1
        if last_dir != 0 and cur_dir != last_dir:
            reversals += 1
        last_dir = cur_dir
    return reversals


def _save_filmstrip(
    frames: list[np.ndarray],
    timestamps_ms: list[float],
    diffs: list[float],
    indices: list[int],
    out_path: str,
    title: str,
) -> None:
    if not indices:
        return
    cols, rows = 3, 2
    sample = frames[indices[0]]
    fh, fw, _ = sample.shape
    max_tile_w, max_tile_h = 520, 320
    scale = min(1.0, max_tile_w / max(1, fw), max_tile_h / max(1, fh))
    tw = max(120, int(round(fw * scale)))
    th = max(80, int(round(fh * scale)))
    pad = 12
    header_h = 34
    label_h = 22
    canvas_w = cols * tw + (cols + 1) * pad
    canvas_h = header_h + rows * (th + label_h) + (rows + 1) * pad
    sheet = Image.new("RGB", (canvas_w, canvas_h), (18, 20, 24))
    draw = ImageDraw.Draw(sheet)
    draw.text((pad, 10), title, fill=(235, 238, 244))

    for slot, fi in enumerate(indices[:6]):
        r_idx = slot // cols
        c_idx = slot % cols
        x0 = pad + c_idx * (tw + pad)
        y0 = header_h + pad + r_idx * (th + label_h + pad)
        im = Image.fromarray(frames[fi])
        if im.size != (tw, th):
            im = im.resize((tw, th), Image.Resampling.BILINEAR)
        sheet.paste(im, (x0, y0))
        draw.rectangle([x0 - 1, y0 - 1, x0 + tw, y0 + th], outline=(62, 68, 82), width=1)
        d_val = diffs[fi - 1] if fi > 0 and fi - 1 < len(diffs) else 0.0
        pct = int(round((slot / max(1, len(indices) - 1)) * 100))
        label = f"{pct}%  t={timestamps_ms[fi]:.1f}ms  diff={d_val:.2f}"
        draw.text((x0 + 2, y0 + th + 4), label, fill=(185, 194, 210))

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")


def _get_ffmpeg_exe() -> str | None:
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return exe
    except Exception:
        pass
    return shutil.which("ffmpeg")


def _normalize_roi_even(roi: dict[str, Any], disp: dict[str, Any]) -> dict[str, int]:
    dw = int(disp.get("width") or 2560)
    dh = int(disp.get("height") or 1440)
    left = max(0, min(dw - 32, int(roi.get("left", 0))))
    top = max(0, min(dh - 32, int(roi.get("top", 0))))
    width = max(32, min(dw - left, int(roi.get("width", 400))))
    height = max(32, min(dh - top, int(roi.get("height", 300))))
    # yuv420p 要求宽高为偶数
    width = max(32, width - (width % 2))
    height = max(32, height - (height % 2))
    return {"left": left, "top": top, "width": width, "height": height}


def _save_kymograph(
    xt_rows: list[np.ndarray],
    yt_cols: list[np.ndarray],
    ts_ms: list[float],
    diffs: list[float],
    event_markers: list[tuple[int, str, tuple[int, int, int]]],
    out_path: str,
    title: str,
    active_range: tuple[int, int] | None = None,
) -> None:
    n = len(xt_rows)
    if n < 2:
        return
    # 生成水平中轴 X-T 与垂直中轴 Y-T 时空切片图，便于一眼识别冻帧台阶、抖动锯齿与闪烁竖条
    xt_raw = np.stack(xt_rows, axis=1)  # (W, N, 3)
    yt_raw = np.stack(yt_cols, axis=1)  # (H, N, 3)

    target_w = min(1400, max(720, n * 4))
    strip_h = 220
    pad = 16
    header_h = 36
    gap_h = 28
    graph_h = 90
    footer_h = 28
    canvas_w = target_w + pad * 2
    canvas_h = header_h + strip_h + gap_h + strip_h + gap_h + graph_h + footer_h + pad

    sheet = Image.new("RGB", (canvas_w, canvas_h), (16, 18, 22))
    draw = ImageDraw.Draw(sheet)
    draw.text((pad, 10), f"{title}  |  frames={n}  total={ts_ms[-1]:.0f}ms", fill=(235, 240, 248))

    xt_im = Image.fromarray(xt_raw).resize((target_w, strip_h), Image.Resampling.NEAREST)
    yt_im = Image.fromarray(yt_raw).resize((target_w, strip_h), Image.Resampling.NEAREST)

    y_xt = header_h
    draw.text((pad, y_xt - 14), "X-T Horizontal Centerline (time ->)", fill=(160, 174, 196))
    sheet.paste(xt_im, (pad, y_xt))
    draw.rectangle([pad - 1, y_xt - 1, pad + target_w, y_xt + strip_h], outline=(60, 68, 84), width=1)

    y_yt = y_xt + strip_h + gap_h
    draw.text((pad, y_yt - 14), "Y-T Vertical Centerline (time ->)", fill=(160, 174, 196))
    sheet.paste(yt_im, (pad, y_yt))
    draw.rectangle([pad - 1, y_yt - 1, pad + target_w, y_yt + strip_h], outline=(60, 68, 84), width=1)

    y_graph = y_yt + strip_h + gap_h
    draw.text((pad, y_graph - 14), "Per-Frame Pixel Diff Curve (spikes=flash, flat-in-active=freeze)", fill=(160, 174, 196))
    draw.rectangle([pad, y_graph, pad + target_w, y_graph + graph_h], fill=(24, 27, 34), outline=(60, 68, 84), width=1)

    if active_range is not None:
        a0, a1 = active_range
        xa0 = pad + int(round((a0 / max(1, n - 1)) * (target_w - 1)))
        xa1 = pad + int(round((a1 / max(1, n - 1)) * (target_w - 1)))
        draw.line([(xa0, y_xt), (xa0, y_graph + graph_h)], fill=(56, 189, 248), width=1)
        draw.line([(xa1, y_xt), (xa1, y_graph + graph_h)], fill=(56, 189, 248), width=1)

    if diffs:
        d_max = max(2.0, max(diffs))
        pts = []
        for i, d_val in enumerate(diffs):
            px = pad + int(round(((i + 1) / max(1, n - 1)) * (target_w - 1)))
            py = y_graph + graph_h - 4 - int(round((d_val / d_max) * (graph_h - 10)))
            pts.append((px, py))
        if len(pts) >= 2:
            draw.line(pts, fill=(96, 165, 250), width=2)

    for fi, tag, color in event_markers[:12]:
        mx = pad + int(round((fi / max(1, n - 1)) * (target_w - 1)))
        draw.line([(mx, y_xt), (mx, y_xt + strip_h)], fill=color, width=1)
        draw.line([(mx, y_yt), (mx, y_yt + strip_h)], fill=color, width=1)
        draw.line([(mx, y_graph), (mx, y_graph + graph_h)], fill=color, width=1)
        draw.text((min(canvas_w - 120, mx + 2), y_graph + 2), tag, fill=color)

    # 时间刻度轴
    y_axis = y_graph + graph_h + 6
    ticks = 6
    for k in range(ticks + 1):
        frac = k / ticks
        tx = pad + int(round(frac * (target_w - 1)))
        t_val = ts_ms[int(round(frac * (n - 1)))]
        draw.line([(tx, y_graph + graph_h), (tx, y_graph + graph_h + 4)], fill=(120, 130, 150), width=1)
        draw.text((max(pad, min(canvas_w - 56, tx - 14)), y_axis), f"{t_val:.0f}ms", fill=(155, 166, 184))

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")


def _export_slowmo_video(
    ffmpeg_exe: str,
    src_video: str,
    out_video: str,
    start_sec: float,
    clip_sec: float,
    slowmo_factor: float,
    src_fps: int,
) -> bool:
    Path(out_video).parent.mkdir(parents=True, exist_ok=True)
    slowmo_factor = max(1.0, float(slowmo_factor))
    base_vf = f"setpts={slowmo_factor:.2f}*PTS"
    font_path = r"C\:/Windows/Fonts/consola.ttf"
    overlay_text = (
        f"drawtext=fontfile='{font_path}':"
        f"text='SLOW {slowmo_factor:.0f}x | frame=%{{n}} | orig_ms=%{{eif\\:t*1000/{slowmo_factor:.2f}\\:d}}':"
        "x=10:y=h-th-10:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4"
    )
    for vf in (f"{base_vf},{overlay_text}", base_vf):
        cmd = [
            ffmpeg_exe,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{max(0.0, start_sec):.3f}",
            "-t",
            f"{max(0.35, clip_sec):.3f}",
            "-i",
            src_video,
            "-vf",
            vf,
            "-r",
            "30",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "20",
            "-movflags",
            "+faststart",
            "-y",
            out_video,
        ]
        proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        if proc.returncode == 0 and Path(out_video).exists() and Path(out_video).stat().st_size > 1024:
            return True
    return False


def _save_anomaly_frame(arr: np.ndarray, out_path: str, label: str) -> None:
    im = Image.fromarray(arr)
    draw = ImageDraw.Draw(im)
    draw.rectangle([0, 0, min(im.width, max(240, len(label) * 7 + 16)), 24], fill=(18, 20, 26))
    draw.text((8, 6), label, fill=(255, 224, 102))
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    im.save(out_path, format="PNG")


def _analyze_frames_and_save_artifacts(
    *,
    video_path: str,
    slowmo_path: str,
    kymograph_path: str,
    filmstrip_path: str,
    anomaly_dir: str,
    roi: dict[str, int],
    target_fps: int,
    slowmo_factor: float,
    title: str,
    rects: list[tuple[int, int, int, int]],
    ffmpeg_exe: str | None,
    raw_frames_in_memory: list[np.ndarray] | None = None,
    ts_ms_in_memory: list[float] | None = None,
    capture_backend: str = "ddagrab",
    detect_blank_body: bool = False,
) -> dict[str, Any]:
    w, h = roi["width"], roi["height"]
    frame_bytes = w * h * 3

    diffs: list[float] = []
    luma: list[float] = []
    changed_areas: list[float] = []
    centroids_x: list[float] = []
    xt_rows: list[np.ndarray] = []
    yt_cols: list[np.ndarray] = []
    ts_ms: list[float] = []
    body_nonbg_ratios: list[float] = []
    body_rect: tuple[int, int, int, int] | None = None

    first_small: np.ndarray | None = None
    prev_small: np.ndarray | None = None
    # 轻量缓存最多约 12 帧高分辨率画面（仅供拼图与异常原图抓取，避免全量驻留内存）
    saved_ring: dict[int, np.ndarray] = {}
    max_diff_idx = 0
    max_diff_val = -1.0
    first_frame_rgb: np.ndarray | None = None
    last_frame_rgb: np.ndarray | None = None
    prev_to_last_rgb: np.ndarray | None = None
    mid_buffer_stride = max(1, target_fps // 12)

    def _consume_frame(idx: int, rgb: np.ndarray, t_val: float) -> None:
        nonlocal first_small, prev_small, max_diff_idx, max_diff_val
        nonlocal first_frame_rgb, last_frame_rgb, prev_to_last_rgb, body_rect
        ts_ms.append(t_val)
        if detect_blank_body:
            cx = w // 2
            col_luma = rgb[:, cx, :].mean(axis=1)
            ys = np.where(col_luma > 8.0)[0]
            shell_h = int(ys[-1] - ys[0]) if len(ys) >= 20 else 0
            # 收起态 36px 胶囊帧不参与展开正文空壳检测，杜绝误报 blankFrames
            if shell_h < 160:
                body_nonbg_ratios.append(1.0)
            else:
                if body_rect is None:
                    y_top, y_bot = int(ys[0]), int(ys[-1])
                    mid_y = (y_top + y_bot) // 2
                    row_luma = rgb[mid_y, :, :].mean(axis=1)
                    xs = np.where(row_luma > 8.0)[0]
                    if len(xs) >= 120:
                        x_left, x_right = int(xs[0]), int(xs[-1])
                        bx0 = max(0, x_left + 22)
                        bx1 = min(w, x_right - 22)
                        by0 = max(0, y_top + 56)
                        by1 = min(h, y_bot - 26)
                        if bx1 - bx0 >= 80 and by1 - by0 >= 80:
                            body_rect = (bx0, by0, bx1, by1)
                    if body_rect is None:
                        bx0 = max(0, cx - 220)
                        bx1 = min(w, cx + 220)
                        by0 = max(0, min(h - 40, 60))
                        by1 = min(h, max(by0 + 80, min(h - 26, 370)))
                        body_rect = (bx0, by0, bx1, by1)
                bx0, by0, bx1, by1 = body_rect
                body = rgb[by0:by1:2, bx0:bx1:2]
                med = np.median(body.reshape(-1, 3), axis=0)
                dist = np.abs(body.astype(np.int16) - med.astype(np.int16)).mean(axis=2)
                body_nonbg_ratios.append(float((dist > 5.0).mean()))
        small = rgb[::4, ::4].astype(np.int16)
        luma.append(float(small.mean()))
        xt_rows.append(rgb[h // 2, :, :].copy())
        yt_cols.append(rgb[:, w // 2, :].copy())
        if first_small is None:
            first_small = small
            first_frame_rgb = rgb.copy()
            changed_areas.append(0.0)
            centroids_x.append(0.5)
        else:
            delta_first = np.abs(small - first_small).mean(axis=2)
            mask = delta_first > 14.0
            area = float(mask.mean())
            changed_areas.append(area)
            if mask.any():
                xs = np.where(mask)[1]
                centroids_x.append(float(xs.mean() / max(1, small.shape[1] - 1)))
            else:
                centroids_x.append(centroids_x[-1])
            d_val = float(np.abs(small - prev_small).mean())  # type: ignore[operator]
            diffs.append(d_val)
            if d_val > max_diff_val:
                max_diff_val = d_val
                max_diff_idx = idx
                saved_ring[idx] = rgb.copy()
        prev_small = small
        if idx % mid_buffer_stride == 0 and len(saved_ring) < 36:
            saved_ring[idx] = rgb.copy()
        prev_to_last_rgb = last_frame_rgb
        last_frame_rgb = rgb

    if raw_frames_in_memory is not None and ts_ms_in_memory is not None:
        for idx, arr in enumerate(raw_frames_in_memory):
            _consume_frame(idx, arr, ts_ms_in_memory[idx])
    else:
        if not ffmpeg_exe or not video_path or not Path(video_path).exists():
            return {"ok": False, "error": "缺少待分析的视频文件"}
        dec = subprocess.Popen(
            [
                ffmpeg_exe,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                video_path,
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        idx = 0
        try:
            assert dec.stdout is not None
            while True:
                buf = dec.stdout.read(frame_bytes)
                if len(buf) < frame_bytes:
                    break
                rgb = np.frombuffer(buf, dtype=np.uint8).reshape((h, w, 3)).copy()
                _consume_frame(idx, rgb, idx * (1000.0 / max(1, target_fps)))
                idx += 1
        finally:
            dec.wait(timeout=15)

    n = len(ts_ms)
    if n < 2:
        return {"ok": False, "error": "采集帧数不足", "captureBackend": capture_backend}
    dt_list = [ts_ms[i] - ts_ms[i - 1] for i in range(1, n)]
    elapsed_ms = ts_ms[-1] - ts_ms[0]
    actual_fps = ((n - 1) * 1000.0 / elapsed_ms) if elapsed_ms > 0 else 0.0

    # 识别活跃运动区间（排除动画前后的静息平台）
    motion_thresh = 0.22
    active_indices = [i for i, d in enumerate(diffs) if d >= motion_thresh]
    active_start = active_indices[0] if active_indices else 0
    active_end = active_indices[-1] + 1 if active_indices else n - 1
    active_span_ms = (ts_ms[active_end] - ts_ms[active_start]) if active_indices else 0.0

    event_markers: list[tuple[int, str, tuple[int, int, int]]] = []
    # 统计活跃运动区间的重复冻帧（连续 diff < 0.06 且持续 >= 22ms）
    max_freeze_frames = 0
    max_freeze_ms = 0.0
    freeze_bursts = 0
    worst_freeze_mid = -1
    if active_indices:
        cur_run = 0
        cur_start_i = active_start
        cur_start_t = ts_ms[active_start]
        for i in range(active_start, active_end):
            if diffs[i] < 0.06:
                if cur_run == 0:
                    cur_start_i = i
                    cur_start_t = ts_ms[i]
                cur_run += 1
                span = ts_ms[i + 1] - cur_start_t
                if cur_run > max_freeze_frames:
                    max_freeze_frames = cur_run
                if span > max_freeze_ms:
                    max_freeze_ms = span
                    worst_freeze_mid = (cur_start_i + i + 1) // 2
            else:
                if cur_run > 0 and (ts_ms[i] - cur_start_t) >= 22.0:
                    freeze_bursts += 1
                    event_markers.append(((cur_start_i + i) // 2, f"FRZ {(ts_ms[i] - cur_start_t):.0f}ms", (250, 204, 21)))
                cur_run = 0
        if cur_run > 0 and (ts_ms[active_end] - cur_start_t) >= 22.0:
            freeze_bursts += 1
            event_markers.append(((cur_start_i + active_end) // 2, f"FRZ {(ts_ms[active_end] - cur_start_t):.0f}ms", (250, 204, 21)))

    # 单帧闪烁检测
    flicker_spikes = 0
    flicker_frame = -1
    for i in range(1, n - 1):
        d_prev = diffs[i - 1]
        d_next = diffs[i]
        if d_prev > 8.0 and d_next > 8.0:
            a = xt_rows[i - 1][::4].astype(np.int16)
            c = xt_rows[i + 1][::4].astype(np.int16)
            b = xt_rows[i][::4].astype(np.int16)
            d_skip = float(np.abs(c - a).mean())
            d_mid = min(float(np.abs(b - a).mean()), float(np.abs(c - b).mean()))
            if d_mid > 6.0 and d_skip < d_mid * 0.35:
                flicker_spikes += 1
                if flicker_frame < 0:
                    flicker_frame = i
                event_markers.append((i, f"FLK#{i}", (248, 113, 113)))

    # 非单调变化面积骤降检测（专抓闪黑、空壳帧或中间突然塌缩回弹）
    non_monotonic_drops = 0
    drop_frame = -1
    if active_indices:
        peak_area = max(changed_areas[active_start : active_end + 1])
        if peak_area > 0.04:
            for i in range(active_start + 1, active_end):
                prev_a = changed_areas[i - 1]
                cur_a = changed_areas[i]
                next_a = changed_areas[i + 1]
                if prev_a > peak_area * 0.45 and next_a > peak_area * 0.45 and cur_a < min(prev_a, next_a) * 0.65:
                    non_monotonic_drops += 1
                    if drop_frame < 0:
                        drop_frame = i
                    event_markers.append((i, f"DROP#{i}", (244, 114, 182)))

    # 切页正文区空壳帧检测（连续 >= 2 帧正文非背景像素占比 < 0.022 判定为空壳闪断）
    blank_runs: list[dict[str, Any]] = []
    blank_total_frames = 0
    blank_max_ms = 0.0
    blank_min_nonbg = 1.0
    worst_blank_mid = -1
    if detect_blank_body and body_nonbg_ratios:
        blank_min_nonbg = round(min(body_nonbg_ratios), 4)
        blank_thresh = 0.022
        run_start = -1
        for i, ratio in enumerate(body_nonbg_ratios):
            if ratio < blank_thresh:
                if run_start < 0:
                    run_start = i
            elif run_start >= 0:
                run_len = i - run_start
                if run_len >= 2:
                    t_start = ts_ms[run_start]
                    t_end = ts_ms[i - 1]
                    dur_ms = round(t_end - t_start + (1000.0 / max(1, target_fps)), 1)
                    run_min = round(min(body_nonbg_ratios[run_start:i]), 4)
                    blank_runs.append({
                        "startFrame": run_start,
                        "endFrame": i - 1,
                        "frames": run_len,
                        "startMs": round(t_start, 1),
                        "endMs": round(t_end, 1),
                        "durationMs": dur_ms,
                        "minNonBgRatio": run_min,
                    })
                    blank_total_frames += run_len
                    mid_f = (run_start + i - 1) // 2
                    event_markers.append((mid_f, f"BLANK {run_len}f", (239, 68, 68)))
                    if dur_ms > blank_max_ms:
                        blank_max_ms = dur_ms
                        worst_blank_mid = mid_f
                run_start = -1
        if run_start >= 0:
            run_len = len(body_nonbg_ratios) - run_start
            if run_len >= 2:
                t_start = ts_ms[run_start]
                t_end = ts_ms[-1]
                dur_ms = round(t_end - t_start + (1000.0 / max(1, target_fps)), 1)
                run_min = round(min(body_nonbg_ratios[run_start:]), 4)
                blank_runs.append({
                    "startFrame": run_start,
                    "endFrame": len(body_nonbg_ratios) - 1,
                    "frames": run_len,
                    "startMs": round(t_start, 1),
                    "endMs": round(t_end, 1),
                    "durationMs": dur_ms,
                    "minNonBgRatio": run_min,
                })
                blank_total_frames += run_len
                mid_f = (run_start + len(body_nonbg_ratios) - 1) // 2
                event_markers.append((mid_f, f"BLANK {run_len}f", (239, 68, 68)))
                if dur_ms > blank_max_ms:
                    blank_max_ms = dur_ms
                    worst_blank_mid = mid_f

    # 生成时空切片图
    if kymograph_path:
        _save_kymograph(
            xt_rows,
            yt_cols,
            ts_ms,
            diffs,
            event_markers,
            kymograph_path,
            title,
            active_range=(active_start, active_end) if active_indices else None,
        )

    # 保存最多 3 张 1:1 关键/异常原图
    anomaly_frames: list[dict[str, Any]] = []
    if anomaly_dir:
        stem = Path(filmstrip_path or video_path or "motion").stem.replace("_filmstrip", "")
        Path(anomaly_dir).mkdir(parents=True, exist_ok=True)
        pick_special: list[tuple[str, int, str]] = []
        if max_diff_idx > 0:
            pick_special.append(("peak_delta", max_diff_idx, f"PEAK #{max_diff_idx} t={ts_ms[max_diff_idx]:.1f}ms diff={max_diff_val:.2f}"))
        if flicker_frame >= 0:
            pick_special.append(("flicker", flicker_frame, f"FLICKER #{flicker_frame} t={ts_ms[flicker_frame]:.1f}ms"))
        elif drop_frame >= 0:
            pick_special.append(("drop", drop_frame, f"AREA_DROP #{drop_frame} t={ts_ms[drop_frame]:.1f}ms"))
        elif worst_freeze_mid >= 0 and freeze_bursts > 0:
            pick_special.append(("freeze_mid", worst_freeze_mid, f"FREEZE_MID #{worst_freeze_mid} t={ts_ms[worst_freeze_mid]:.1f}ms"))
        if prev_to_last_rgb is not None:
            end_i = max(0, active_end - 2)
            pick_special.append(("settle_tail", end_i, f"TAIL #{end_i} t={ts_ms[min(n-1, end_i)]:.1f}ms"))
        if detect_blank_body and worst_blank_mid >= 0:
            pick_special.append(("blank_shell", worst_blank_mid, f"BLANK_SHELL #{worst_blank_mid} t={ts_ms[min(n-1, worst_blank_mid)]:.1f}ms max={blank_max_ms:.1f}ms"))

        for kind, fi, label in pick_special[:4]:
            arr = saved_ring.get(fi)
            if arr is None:
                if kind == "settle_tail" and prev_to_last_rgb is not None:
                    arr = prev_to_last_rgb
                elif video_path and ffmpeg_exe and Path(video_path).exists():
                    # 按精确帧号提取 1:1 原帧
                    seek_t = max(0.0, fi / max(1, target_fps))
                    p = subprocess.run(
                        [ffmpeg_exe, "-hide_banner", "-loglevel", "error", "-ss", f"{seek_t:.4f}", "-i", video_path, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                        capture_output=True,
                    )
                    if p.returncode == 0 and len(p.stdout) == frame_bytes:
                        arr = np.frombuffer(p.stdout, dtype=np.uint8).reshape((h, w, 3)).copy()
            if arr is not None:
                out_p = str(Path(anomaly_dir) / f"{stem}_{kind}.png")
                _save_anomaly_frame(arr, out_p, label)
                anomaly_frames.append({"kind": kind, "frameIndex": fi, "timeMs": round(ts_ms[min(n - 1, fi)], 1), "path": out_p})

    # 生成 6 格 Filmstrip 拼图（优先从真实视频精确抽取，确保无缺失）
    span_len = max(1, active_end - active_start)
    pick_indices = [min(n - 1, active_start + int(round((k / 5.0) * span_len))) for k in range(6)]
    if filmstrip_path:
        strip_frames: list[np.ndarray] = []
        strip_ts: list[float] = []
        strip_diffs: list[float] = []
        for fi in pick_indices:
            fr = saved_ring.get(fi)
            if fr is None and fi == 0 and first_frame_rgb is not None:
                fr = first_frame_rgb
            elif fr is None and fi == n - 1 and last_frame_rgb is not None:
                fr = last_frame_rgb
            elif fr is None and video_path and ffmpeg_exe and Path(video_path).exists():
                seek_t = max(0.0, fi / max(1, target_fps))
                p = subprocess.run(
                    [ffmpeg_exe, "-hide_banner", "-loglevel", "error", "-ss", f"{seek_t:.4f}", "-i", video_path, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                    capture_output=True,
                )
                if p.returncode == 0 and len(p.stdout) == frame_bytes:
                    fr = np.frombuffer(p.stdout, dtype=np.uint8).reshape((h, w, 3)).copy()
            if fr is None and first_frame_rgb is not None:
                fr = first_frame_rgb
            if fr is not None:
                strip_frames.append(fr)
                strip_ts.append(ts_ms[fi])
                strip_diffs.append(diffs[fi - 1] if fi > 0 and fi - 1 < len(diffs) else 0.0)
        if strip_frames:
            _save_filmstrip(strip_frames, strip_ts, [0.0] + strip_diffs[1:], list(range(len(strip_frames))), filmstrip_path, title)

    # 导出 5x 慢放审片 MP4
    slowmo_ok = False
    if slowmo_path and video_path and ffmpeg_exe and Path(video_path).exists():
        if active_indices:
            start_sec = max(0.0, ts_ms[active_start] / 1000.0 - 0.15)
            end_sec = min(ts_ms[-1] / 1000.0, ts_ms[active_end] / 1000.0 + 0.15)
            clip_sec = max(0.4, end_sec - start_sec)
        else:
            start_sec = 0.0
            clip_sec = min(2.0, max(0.4, elapsed_ms / 1000.0))
        slowmo_ok = _export_slowmo_video(ffmpeg_exe, video_path, slowmo_path, start_sec, clip_sec, slowmo_factor, target_fps)

    # Win32 窗口外框抖动统计
    widths = [r[2] - r[0] for r in rects]
    heights = [r[3] - r[1] for r in rects]
    centers_x = [((r[0] + r[2]) / 2.0) for r in rects]
    center_drift_px = round(max(centers_x) - min(centers_x), 2) if centers_x else 0.0
    width_reversals = _count_reversals(widths, 2)
    height_reversals = _count_reversals(heights, 2)

    result: dict[str, Any] = {
        "ok": True,
        "captureBackend": capture_backend,
        "roi": roi,
        "frameCount": n,
        "elapsedMs": round(elapsed_ms, 2),
        "actualFps": round(actual_fps, 1),
        "avgFrameMs": round(float(np.mean(dt_list)), 2),
        "p95FrameMs": round(float(np.percentile(dt_list, 95)), 2),
        "maxFrameMs": round(float(np.max(dt_list)), 2),
        "activeFrames": len(active_indices),
        "activeSpanMs": round(active_span_ms, 2),
        "maxDiffMean": round(float(np.max(diffs)) if diffs else 0.0, 2),
        "maxFreezeFrames": max_freeze_frames,
        "maxFreezeMs": round(max_freeze_ms, 2),
        "freezeBursts": freeze_bursts,
        "flickerSpikes": flicker_spikes,
        "nonMonotonicDrops": non_monotonic_drops,
        "lumaMin": round(float(min(luma)), 2),
        "lumaMax": round(float(max(luma)), 2),
        "windowRectReversals": width_reversals + height_reversals,
        "windowWidthReversals": width_reversals,
        "windowHeightReversals": height_reversals,
        "windowCenterDriftPx": center_drift_px,
        "videoPath": video_path if (video_path and Path(video_path).exists()) else "",
        "slowmoPath": slowmo_path if slowmo_ok else "",
        "kymographPath": kymograph_path if (kymograph_path and Path(kymograph_path).exists()) else "",
        "filmstripPath": filmstrip_path if (filmstrip_path and Path(filmstrip_path).exists()) else "",
        "anomalyFrames": anomaly_frames,
    }
    if detect_blank_body:
        result["tabSwitchBlankFrames"] = blank_total_frames
        result["tabSwitchBlankBurstCount"] = len(blank_runs)
        result["tabSwitchBlankMaxMs"] = round(blank_max_ms, 1)
        result["tabSwitchBlankMinNonBg"] = blank_min_nonbg
        result["tabSwitchBlankRuns"] = blank_runs
    return result


def record_motion(
    hwnd: int,
    duration_ms: int,
    margin: int,
    filmstrip_path: str,
    title: str,
    fixed_roi: dict[str, int] | None = None,
    video_path: str = "",
    slowmo_path: str = "",
    kymograph_path: str = "",
    anomaly_dir: str = "",
    target_fps: int = 120,
    slowmo_factor: float = 5.0,
    detect_blank_body: bool = False,
) -> dict[str, Any]:
    disp = get_display_info()
    rc0 = get_window_rect(hwnd) if hwnd else None
    if not rc0 and not fixed_roi:
        return {"ok": False, "error": f"找不到窗口句柄 {hwnd}"}
    raw_roi = fixed_roi if fixed_roi else _compute_roi(rc0, margin, disp)  # type: ignore[arg-type]
    roi = _normalize_roi_even(raw_roi, disp)

    # 若未显式指定视频/切片路径，则从 filmstrip_path 自动派生
    if filmstrip_path:
        fp = Path(filmstrip_path)
        stem = fp.stem.replace("_filmstrip", "")
        if not video_path:
            video_path = str(fp.parent / f"{stem}.mp4")
        if not slowmo_path:
            slowmo_path = str(fp.parent / f"{stem}_slowmo.mp4")
        if not kymograph_path:
            kymograph_path = str(fp.parent / f"{stem}_kymograph.png")
        if not anomaly_dir:
            anomaly_dir = str(fp.parent / "anomalies")

    ffmpeg_exe = _get_ffmpeg_exe()
    target_fps = max(30, min(180, int(target_fps)))
    dur_sec = max(0.3, int(duration_ms) / 1000.0)

    # 优先使用 Windows DXGI ddagrab GPU 桌面复制直录 120fps CFR 真视频
    if ffmpeg_exe and video_path:
        Path(video_path).parent.mkdir(parents=True, exist_ok=True)
        filter_str = (
            f"ddagrab=framerate={target_fps}:offset_x={roi['left']}:offset_y={roi['top']}:"
            f"video_size={roi['width']}x{roi['height']}:draw_mouse=1,hwdownload,format=bgra,format=yuv420p"
        )
        cmd = [
            ffmpeg_exe,
            "-hide_banner",
            "-loglevel",
            "error",
            "-filter_complex",
            filter_str,
            "-fps_mode",
            "cfr",
            "-r",
            str(target_fps),
            "-t",
            f"{dur_sec:.3f}",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "18",
            "-movflags",
            "+faststart",
            "-y",
            video_path,
        ]
        rects: list[tuple[int, int, int, int]] = []
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        hard_deadline = time.perf_counter() + dur_sec + 8.0
        while proc.poll() is None:
            if hwnd:
                r = get_window_rect(hwnd)
                if r:
                    rects.append(r)
            if time.perf_counter() > hard_deadline:
                proc.kill()
                break
            time.sleep(0.008)
        rc = proc.wait(timeout=5)
        if rc == 0 and Path(video_path).exists() and Path(video_path).stat().st_size > 2048:
            return _analyze_frames_and_save_artifacts(
                video_path=video_path,
                slowmo_path=slowmo_path,
                kymograph_path=kymograph_path,
                filmstrip_path=filmstrip_path,
                anomaly_dir=anomaly_dir,
                roi=roi,
                target_fps=target_fps,
                slowmo_factor=slowmo_factor,
                title=title,
                rects=rects,
                ffmpeg_exe=ffmpeg_exe,
                capture_backend="ddagrab",
                detect_blank_body=detect_blank_body,
            )

    # 降级回退：mss 内存抓取（仍生成切片图与异常分析，并标记 mss_fallback）
    raw_frames: list[np.ndarray] = []
    ts_ms: list[float] = []
    rects = []
    start = time.perf_counter()
    deadline = start + dur_sec
    with mss.MSS() as sct:
        while True:
            now = time.perf_counter()
            if now >= deadline and len(raw_frames) >= 2:
                break
            shot = sct.grab(roi)
            t_rel = (now - start) * 1000.0
            arr = np.asarray(shot, dtype=np.uint8)[:, :, :3][:, :, ::-1].copy()
            raw_frames.append(arr)
            ts_ms.append(t_rel)
            if hwnd:
                r = get_window_rect(hwnd)
                if r:
                    rects.append(r)

    return _analyze_frames_and_save_artifacts(
        video_path="",
        slowmo_path="",
        kymograph_path=kymograph_path,
        filmstrip_path=filmstrip_path,
        anomaly_dir=anomaly_dir,
        roi=roi,
        target_fps=target_fps,
        slowmo_factor=slowmo_factor,
        title=title,
        rects=rects,
        ffmpeg_exe=ffmpeg_exe,
        raw_frames_in_memory=raw_frames,
        ts_ms_in_memory=ts_ms,
        capture_backend="mss_fallback",
        detect_blank_body=detect_blank_body,
    )


# ---------------- Win32 真机鼠标 / 滚轮 / 键盘输入 ----------------

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_VIRTUALDESK = 0x4000
KEYEVENTF_KEYUP = 0x0002


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wt.LONG),
        ("dy", wt.LONG),
        ("mouseData", wt.DWORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wt.WORD),
        ("wScan", wt.WORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ("u",)
    _fields_ = [("type", wt.DWORD), ("u", _INPUTUNION)]


def _send_abs_move(x: int, y: int) -> None:
    """用 SendInput 注入真实绝对移动（SetCursorPos 不产生 WM_MOUSEMOVE，WebView 收不到 mouseleave）。"""
    vx = user32.GetSystemMetrics(76)
    vy = user32.GetSystemMetrics(77)
    vw = max(1, user32.GetSystemMetrics(78))
    vh = max(1, user32.GetSystemMetrics(79))
    inp = INPUT()
    inp.type = INPUT_MOUSE
    inp.mi.dx = int(round((x - vx) * 65535 / max(1, vw - 1)))
    inp.mi.dy = int(round((y - vy) * 65535 / max(1, vh - 1)))
    inp.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK
    user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))


def mouse_move(x: int, y: int, steps: int = 1, duration_ms: int = 0) -> dict[str, Any]:
    pt = wt.POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    sx, sy = int(pt.x), int(pt.y)
    steps = max(1, int(steps))
    if steps == 1 or duration_ms <= 0:
        _send_abs_move(int(x), int(y))
        user32.SetCursorPos(int(x), int(y))
    else:
        dt = max(0.002, (duration_ms / 1000.0) / steps)
        for i in range(1, steps + 1):
            t = i / steps
            cx = int(round(sx + (x - sx) * t))
            cy = int(round(sy + (y - sy) * t))
            _send_abs_move(cx, cy)
            time.sleep(dt)
        user32.SetCursorPos(int(x), int(y))
    return {"ok": True, "x": int(x), "y": int(y)}


def mouse_click(x: int, y: int, button: str = "left") -> dict[str, Any]:
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.02)
    down_flag, up_flag = (
        (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
        if button == "right"
        else (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
    )
    arr = (INPUT * 2)()
    arr[0].type = INPUT_MOUSE
    arr[0].mi.dwFlags = down_flag
    arr[1].type = INPUT_MOUSE
    arr[1].mi.dwFlags = up_flag
    user32.SendInput(2, ctypes.byref(arr), ctypes.sizeof(INPUT))
    return {"ok": True, "x": int(x), "y": int(y), "button": button}


def mouse_wheel(x: int, y: int, delta: int = -120, count: int = 1, interval_ms: int = 40) -> dict[str, Any]:
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.03)
    for idx in range(max(1, int(count))):
        inp = INPUT()
        inp.type = INPUT_MOUSE
        inp.mi.dwFlags = MOUSEEVENTF_WHEEL
        inp.mi.mouseData = ctypes.c_uint32(int(delta) & 0xFFFFFFFF).value
        user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
        if idx + 1 < count and interval_ms > 0:
            time.sleep(interval_ms / 1000.0)
    return {"ok": True, "x": int(x), "y": int(y), "delta": int(delta), "count": int(count)}


def key_press(vk: int) -> dict[str, Any]:
    arr = (INPUT * 2)()
    arr[0].type = INPUT_KEYBOARD
    arr[0].ki.wVk = int(vk)
    arr[1].type = INPUT_KEYBOARD
    arr[1].ki.wVk = int(vk)
    arr[1].ki.dwFlags = KEYEVENTF_KEYUP
    user32.SendInput(2, ctypes.byref(arr), ctypes.sizeof(INPUT))
    return {"ok": True, "vk": int(vk)}


def crop_region(src_path: str, box: list[int], out_path: str) -> dict[str, Any]:
    img = Image.open(src_path)
    l, t, r, b = [int(v) for v in box]
    l = max(0, l)
    t = max(0, t)
    r = min(img.width, r)
    b = min(img.height, b)
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    img.crop((l, t, r, b)).save(out_path, format="PNG")
    return {"ok": True, "path": out_path, "size": [r - l, b - t]}


# ---------------- CDP 内部帧序列合成与 OS 区域可见性实证（会议隐身双通道专用） ----------------


def stitch_cdp_frames(
    frames_dir: str,
    fps: float = 12.0,
    filmstrip_path: str = "",
    title: str = "CDP Burst",
    video_path: str = "",
    slowmo_path: str = "",
    kymograph_path: str = "",
    slowmo_factor: float = 4.0,
) -> dict[str, Any]:
    """将 WebView2 CDP Page.captureScreenshot 连拍 PNG 序列合成为胶片、时空切片与原速/慢放视频（绕开 WDA_EXCLUDEFROMCAPTURE 屏蔽）。"""
    fdir = Path(frames_dir)
    if not fdir.exists():
        return {"ok": False, "error": f"帧目录不存在: {frames_dir}"}
    png_files = sorted(fdir.glob("*.png"))
    if not png_files:
        return {"ok": False, "error": f"帧目录为空: {frames_dir}"}

    raw_images: list[Image.Image] = []
    max_w = 0
    max_h = 0
    for fp in png_files:
        try:
            with Image.open(fp) as im:
                rgb = im.convert("RGB")
                raw_images.append(rgb)
                if rgb.width > max_w:
                    max_w = rgb.width
                if rgb.height > max_h:
                    max_h = rgb.height
        except Exception:
            continue
    if not raw_images or max_w < 2 or max_h < 2:
        return {"ok": False, "error": "未能读取任何有效 PNG 帧"}

    # yuv420p 要求宽高为偶数；若连拍期间窗口尺寸发生变化则居中贴齐到最大画布避免拼接报错
    canvas_w = max_w + (max_w % 2)
    canvas_h = max_h + (max_h % 2)
    frames: list[np.ndarray] = []
    for im in raw_images:
        if im.width == canvas_w and im.height == canvas_h:
            frames.append(np.asarray(im, dtype=np.uint8))
        else:
            canvas = Image.new("RGB", (canvas_w, canvas_h), (0, 0, 0))
            ox = max(0, (canvas_w - im.width) // 2)
            oy = 0
            canvas.paste(im, (ox, oy))
            frames.append(np.asarray(canvas, dtype=np.uint8))

    n = len(frames)
    safe_fps = max(1.0, min(60.0, float(fps or 12.0)))
    step_ms = 1000.0 / safe_fps
    timestamps_ms = [round(i * step_ms, 1) for i in range(n)]
    diffs: list[float] = []
    active_frames = 0
    flicker_spikes = 0
    xt_rows: list[np.ndarray] = []
    yt_cols: list[np.ndarray] = []
    mid_y = canvas_h // 2
    mid_x = canvas_w // 2
    for i, arr in enumerate(frames):
        xt_rows.append(arr[mid_y, :, :])
        yt_cols.append(arr[:, mid_x, :])
        if i > 0:
            prev = frames[i - 1].astype(np.int16)
            cur = arr.astype(np.int16)
            diff_val = float(np.mean(np.abs(cur - prev)))
            diffs.append(diff_val)
            if diff_val >= 0.45:
                active_frames += 1

    # 检测孤立单帧闪烁尖峰（前后帧相似但当前帧突变）
    for i in range(1, n - 1):
        d_prev = diffs[i - 1]
        d_next = diffs[i]
        span_diff = float(np.mean(np.abs(frames[i + 1].astype(np.int16) - frames[i - 1].astype(np.int16))))
        if d_prev > 6.0 and d_next > 6.0 and span_diff < min(d_prev, d_next) * 0.45:
            flicker_spikes += 1

    if filmstrip_path:
        sample_count = min(6, n)
        indices = [int(round(k * (n - 1) / max(1, sample_count - 1))) for k in range(sample_count)]
        _save_filmstrip(frames, timestamps_ms, diffs, indices, filmstrip_path, title)

    if kymograph_path and n >= 2:
        _save_kymograph(xt_rows, yt_cols, timestamps_ms, diffs, [], kymograph_path, title)

    saved_video = ""
    saved_slowmo = ""
    ffmpeg_exe = _get_ffmpeg_exe()
    if ffmpeg_exe and video_path and n >= 2:
        norm_dir = fdir / "_norm"
        norm_dir.mkdir(parents=True, exist_ok=True)
        try:
            for idx, arr in enumerate(frames):
                Image.fromarray(arr).save(norm_dir / f"f_{idx:04d}.png", format="PNG")
            Path(video_path).parent.mkdir(parents=True, exist_ok=True)
            cmd = [
                ffmpeg_exe,
                "-hide_banner",
                "-loglevel",
                "error",
                "-framerate",
                f"{safe_fps:.3f}",
                "-i",
                str(norm_dir / "f_%04d.png"),
                "-r",
                "30",
                "-pix_fmt",
                "yuv420p",
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-crf",
                "20",
                "-movflags",
                "+faststart",
                "-y",
                video_path,
            ]
            proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True)
            if proc.returncode == 0 and Path(video_path).exists() and Path(video_path).stat().st_size > 256:
                saved_video = video_path
                if slowmo_path:
                    clip_sec = max(0.35, n / safe_fps)
                    if _export_slowmo_video(
                        ffmpeg_exe,
                        video_path,
                        slowmo_path,
                        0.0,
                        clip_sec,
                        float(slowmo_factor or 4.0),
                        30,
                    ):
                        saved_slowmo = slowmo_path
        finally:
            shutil.rmtree(norm_dir, ignore_errors=True)

    return {
        "ok": True,
        "frameCount": n,
        "canvasSize": [canvas_w, canvas_h],
        "fps": safe_fps,
        "activeFrames": active_frames,
        "maxDiffMean": round(max(diffs) if diffs else 0.0, 3),
        "flickerSpikes": flicker_spikes,
        "filmstripPath": filmstrip_path if filmstrip_path and Path(filmstrip_path).exists() else "",
        "kymographPath": kymograph_path if kymograph_path and Path(kymograph_path).exists() else "",
        "videoPath": saved_video,
        "slowmoPath": saved_slowmo,
    }


def measure_roi_visibility(
    roi: dict[str, Any],
    backdrop_mode: str = "black",
    out_path: str = "",
    check_corners: bool = False,
) -> dict[str, Any]:
    """使用 mss 抓取屏幕指定 ROI 像素，量化目标区域在纯黑/纯白垫底下的真实 OS 可见性与四角灰方底嫌疑。"""
    disp = get_display_info()
    norm = _normalize_roi_even(roi or {}, disp)
    with mss.mss() as sct:
        shot = sct.grab(norm)
        bgra = np.frombuffer(shot.bgra, dtype=np.uint8).reshape((shot.height, shot.width, 4))
        rgb = bgra[:, :, [2, 1, 0]].copy()

    if out_path:
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(rgb).save(out_path, format="PNG")

    mode = str(backdrop_mode or "black").lower()
    if mode == "white":
        min_ch = rgb.min(axis=2)
        non_bg_mask = min_ch < 238
        ref_val = 255.0
    else:
        max_ch = rgb.max(axis=2)
        non_bg_mask = max_ch > 18
        ref_val = 0.0

    non_bg_pixels = int(np.count_nonzero(non_bg_mask))
    total_pixels = int(rgb.shape[0] * rgb.shape[1])
    non_bg_ratio = round(non_bg_pixels / max(1, total_pixels), 6)
    visible = non_bg_ratio >= 0.008

    corner_max_diff = 0.0
    corner_means: dict[str, list[float]] = {}
    corner_gray_plate_suspect = False
    if check_corners and rgb.shape[0] >= 20 and rgb.shape[1] >= 20:
        patch = 8
        patches = {
            "tl": rgb[:patch, :patch, :],
            "tr": rgb[:patch, -patch:, :],
            "bl": rgb[-patch:, :patch, :],
            "br": rgb[-patch:, -patch:, :],
        }
        for name, arr in patches.items():
            mean_rgb = [round(float(arr[:, :, c].mean()), 2) for c in range(3)]
            corner_means[name] = mean_rgb
            diff = max(abs(v - ref_val) for v in mean_rgb)
            if diff > corner_max_diff:
                corner_max_diff = diff
        corner_max_diff = round(corner_max_diff, 2)
        # 四角外缘平均色明显偏离纯黑/纯白垫底（>14）判定为疑似存在不透明灰方底残留
        corner_gray_plate_suspect = corner_max_diff > 14.0

    return {
        "ok": True,
        "roi": norm,
        "backdropMode": mode,
        "outPath": out_path if out_path else "",
        "nonBgPixels": non_bg_pixels,
        "totalPixels": total_pixels,
        "nonBgRatio": non_bg_ratio,
        "visible": visible,
        "cornerMaxDiff": corner_max_diff,
        "cornerMeans": corner_means,
        "cornerGrayPlateSuspect": corner_gray_plate_suspect,
    }


# ---------------- 进程 CPU / 内存采样 ----------------


def sample_process_cpu(pid: int, sample_ms: int = 1200) -> dict[str, Any]:
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return {"ok": False, "error": f"无法打开进程 {pid}"}
    try:
        c0, e0, k0, u0 = FILETIME(), FILETIME(), FILETIME(), FILETIME()
        c1, e1, k1, u1 = FILETIME(), FILETIME(), FILETIME(), FILETIME()
        t0 = time.perf_counter()
        kernel32.GetProcessTimes(handle, ctypes.byref(c0), ctypes.byref(e0), ctypes.byref(k0), ctypes.byref(u0))
        time.sleep(max(0.1, sample_ms / 1000.0))
        kernel32.GetProcessTimes(handle, ctypes.byref(c1), ctypes.byref(e1), ctypes.byref(k1), ctypes.byref(u1))
        wall = time.perf_counter() - t0
        cpu_sec = (
            (_filetime_to_int(k1) - _filetime_to_int(k0))
            + (_filetime_to_int(u1) - _filetime_to_int(u0))
        ) / 10_000_000.0
        cores = os.cpu_count() or 1
        cpu_pct = (cpu_sec / max(0.001, wall)) * 100.0 / cores
        mem = PROCESS_MEMORY_COUNTERS()
        mem.cb = ctypes.sizeof(mem)
        working_set_mb = 0.0
        if psapi.GetProcessMemoryInfo(handle, ctypes.byref(mem), mem.cb):
            working_set_mb = mem.WorkingSetSize / (1024.0 * 1024.0)
        return {
            "ok": True,
            "pid": pid,
            "wallSec": round(wall, 3),
            "cpuPercentTotal": round(cpu_pct, 3),
            "cpuPercentSingleCore": round((cpu_sec / max(0.001, wall)) * 100.0, 3),
            "workingSetMb": round(working_set_mb, 1),
        }
    finally:
        kernel32.CloseHandle(handle)


# ---------------- 确定性 QA 沙箱夹具生成 ----------------


def generate_fixtures(data_dir: str) -> dict[str, Any]:
    root = Path(data_dir)
    assets = root / "qa-assets"
    assets.mkdir(parents=True, exist_ok=True)

    # 1. 高对比全铺满横图 800x500（无深色画布外边距，专测无框悬浮边与高缩放清晰度）
    land = Image.new("RGB", (800, 500), (37, 99, 235))
    d = ImageDraw.Draw(land)
    for y in range(0, 500, 40):
        d.line([(0, y), (800, y)], fill=(59, 130, 246), width=1)
    for x in range(0, 800, 40):
        d.line([(x, 0), (x, 500)], fill=(59, 130, 246), width=1)
    d.ellipse([540, 110, 720, 290], fill=(245, 158, 11))
    d.rectangle([0, 420, 800, 500], fill=(30, 64, 175))
    d.text((64, 120), "DesktopHub-Lite QA Landscape 800x500", fill=(255, 255, 255))
    d.text((64, 165), "Full-Bleed Frameless Border / Scaling / Sharpness Check", fill=(219, 234, 254))
    land_path = assets / "landscape-800x500.png"
    land.save(land_path, format="PNG")

    # 2. 竖长图 400x900
    port = Image.new("RGB", (400, 900), (20, 26, 36))
    dp = ImageDraw.Draw(port)
    for i in range(9):
        c = 36 + i * 18
        dp.rectangle([20, i * 100 + 10, 380, (i + 1) * 100 - 10], fill=(c, c + 24, min(255, c + 70)))
        dp.text((40, i * 100 + 42), f"Section {i + 1} / 400x900", fill=(245, 248, 255))
    port_path = assets / "portrait-400x900.png"
    port.save(port_path, format="PNG")

    # 3. 透明底 PNG 512x512（专测透明通道与无灰边）
    alpha = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    da = ImageDraw.Draw(alpha)
    da.rounded_rectangle([48, 48, 464, 464], radius=96, fill=(16, 185, 129, 235), outline=(255, 255, 255, 220), width=6)
    da.ellipse([156, 156, 356, 356], fill=(255, 255, 255, 200))
    alpha_path = assets / "alpha-badge-512x512.png"
    alpha.save(alpha_path, format="PNG")

    # 4. Markdown 与 CSV 夹具（供 Quick Look 多格式预览验收）
    md_path = assets / "sample-doc.md"
    md_path.write_text(
        "# DesktopHub-Lite Quick Look 实机验收文档\n\n"
        "- 无边框一体化顶栏验证\n"
        "- 深色主题正文对比度验证\n"
        "- 外链安全拦截验证：[示例链接](https://example.com)\n\n"
        "```ts\nexport const refreshHz = 180\n```\n",
        encoding="utf-8",
    )
    csv_path = assets / "sample-table.csv"
    csv_path.write_text(
        "场景,刷新率,目标帧时(ms),状态\n"
        "灵动岛展开,180,5.56,待检\n"
        "灵动岛切页,180,5.56,待检\n"
        "无边框图片预览,180,5.56,待检\n",
        encoding="utf-8",
    )

    # 5. 写入隔离沙箱配置文件
    ui_prefs = {
        "islandAnchor": "center",
        "islandShape": "floating",
        "islandNavLayout": "dock",
        "islandPage": "applications",
        "islandHoverMs": 180,
        "islandLeaveMs": 320,
        "islandReducedMotion": False,
        "wechatEnabled": False,
        "islandAppearance": {
            "hideFromCapture": False,
            "autoCheckUpdates": False,
        },
        "activeCategoryId": "all",
        "theme": "dark",
    }
    (root / "ui-preferences.json").write_text(json.dumps(ui_prefs, ensure_ascii=False, indent=2), encoding="utf-8")

    shelf_index = {
        "entries": [
            {"id": "qa-img-landscape", "path": str(land_path)},
            {"id": "qa-img-portrait", "path": str(port_path)},
            {"id": "qa-img-alpha", "path": str(alpha_path)},
            {"id": "qa-doc-md", "path": str(md_path)},
            {"id": "qa-doc-csv", "path": str(csv_path)},
        ]
    }
    (root / "file-shelf.json").write_text(json.dumps(shelf_index, ensure_ascii=False, indent=2), encoding="utf-8")

    sys_root = os.environ.get("SystemRoot", r"C:\Windows")
    base_targets = [
        ("记事本", rf"{sys_root}\System32\notepad.exe", "c-common"),
        ("画图", rf"{sys_root}\System32\mspaint.exe", "c-common"),
        ("计算器", rf"{sys_root}\System32\calc.exe", "c-common"),
        ("命令提示符", rf"{sys_root}\System32\cmd.exe", "c-dev"),
        ("PowerShell", rf"{sys_root}\System32\WindowsPowerShell\v1.0\powershell.exe", "c-dev"),
        ("资源管理器", rf"{sys_root}\explorer.exe", "c-work"),
    ]
    apps = []
    colors = ["#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#06b6d4"]
    for i in range(18):
        name, target, cat = base_targets[i % len(base_targets)]
        apps.append(
            {
                "id": f"qa-app-{i + 1}",
                "name": f"{name} {i + 1}",
                "target": target,
                "categoryId": cat,
                "color": colors[i % len(colors)],
                "initials": f"Q{i + 1}",
                "hidden": False,
            }
        )
    app_cfg = {
        "schemaVersion": 1,
        "categories": [
            {"id": "all", "name": "全部"},
            {"id": "c-common", "name": "常用"},
            {"id": "c-dev", "name": "开发"},
            {"id": "c-work", "name": "办公"},
        ],
        "apps": apps,
    }
    (root / "applications.json").write_text(json.dumps(app_cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "ok": True,
        "dataDir": str(root),
        "assets": {
            "landscape": str(land_path),
            "portrait": str(port_path),
            "alpha": str(alpha_path),
            "markdown": str(md_path),
            "csv": str(csv_path),
        },
    }


def prepare_real_mirror(source_dir: str, mirror_dir: str) -> dict[str, Any]:
    """只读镜像用户真实数据到隔离沙箱（严禁写入源目录），并追加无害预览测试素材。"""
    import shutil

    src = Path(source_dir)
    dst = Path(mirror_dir)
    if not src.exists():
        return {"ok": False, "error": f"真实数据目录不存在: {source_dir}"}
    if dst.exists():
        shutil.rmtree(dst, ignore_errors=True)
    dst.mkdir(parents=True, exist_ok=True)

    copied = 0
    skipped = 0
    for cur_root, dirs, files in os.walk(src):
        rel = Path(cur_root).relative_to(src)
        target_root = dst / rel
        target_root.mkdir(parents=True, exist_ok=True)
        for fname in files:
            low = fname.lower()
            if low.endswith(".log") or ".bak" in low or ".backup-" in low or ".before-" in low:
                skipped += 1
                continue
            sp = Path(cur_root) / fname
            dp = target_root / fname
            try:
                shutil.copy2(sp, dp)
                copied += 1
            except Exception:
                skipped += 1

    # 对镜像后的 ui-preferences.json 仅覆写 4 个安全运行开关，完整保留用户全部外观/布局/动效偏好
    prefs_summary: dict[str, Any] = {}
    prefs_path = dst / "ui-preferences.json"
    if prefs_path.exists():
        prefs = json.loads(prefs_path.read_text(encoding="utf-8"))
        appearance = prefs.get("islandAppearance") or {}
        prefs_summary = {
            "islandShape": prefs.get("islandShape"),
            "islandAnchor": prefs.get("islandAnchor"),
            "islandNavLayout": prefs.get("islandNavLayout"),
            "islandReducedMotion": prefs.get("islandReducedMotion"),
            "theme": prefs.get("theme"),
            "scale": appearance.get("scale"),
            "motion": appearance.get("motion"),
            "telemetryMode": appearance.get("telemetryMode"),
            "telemetryStyle": appearance.get("telemetryStyle"),
            "showAppNames": appearance.get("showAppNames"),
            "livingMotion": appearance.get("livingMotion"),
        }
        appearance["hideFromCapture"] = False
        appearance["autoCheckUpdates"] = False
        prefs["islandAppearance"] = appearance
        prefs["wechatEnabled"] = False
        prefs["launchAtLogin"] = False
        prefs_path.write_text(json.dumps(prefs, ensure_ascii=False, indent=2), encoding="utf-8")

    # 额外生成两份无害测试文件，追加至镜像中转站（不改动用户原条目）
    assets = dst / "qa-assets"
    assets.mkdir(parents=True, exist_ok=True)
    # 生成无深色画布外框的全铺满图片，便于真实检验无框贴图边界与 130% 缩放清晰度
    land = Image.new("RGB", (800, 500), (37, 99, 235))
    dl = ImageDraw.Draw(land)
    for y in range(0, 500, 40):
        dl.line([(0, y), (800, y)], fill=(59, 130, 246), width=1)
    for x in range(0, 800, 40):
        dl.line([(x, 0), (x, 500)], fill=(59, 130, 246), width=1)
    dl.ellipse([540, 110, 720, 290], fill=(245, 158, 11))
    dl.rectangle([0, 420, 800, 500], fill=(30, 64, 175))
    dl.text((64, 120), "DesktopHub-Lite Real-Data QA Image 800x500", fill=(255, 255, 255))
    dl.text((64, 165), "Full-Bleed Frameless Border / Scaling / Sharpness Check", fill=(219, 234, 254))
    land_path = assets / "landscape-800x500.png"
    land.save(land_path, format="PNG")

    md_path = assets / "sample-doc.md"
    md_path.write_text(
        "# DesktopHub-Lite Quick Look 外观复测文档\n\n"
        "- 无边框外圈灰边检查\n"
        "- 深色主题阅读对比度检查\n"
        "- 代码块排版检查\n\n"
        "```ts\nexport const display = '2560x1440@180Hz'\n```\n",
        encoding="utf-8",
    )

    shelf_path = dst / "file-shelf.json"
    shelf_data = {"entries": []}
    if shelf_path.exists():
        try:
            shelf_data = json.loads(shelf_path.read_text(encoding="utf-8"))
        except Exception:
            shelf_data = {"entries": []}
    entries = [e for e in shelf_data.get("entries", []) if e.get("id") not in ("qa-img-landscape", "qa-doc-md")]
    entries.append({"id": "qa-img-landscape", "path": str(land_path)})
    entries.append({"id": "qa-doc-md", "path": str(md_path)})
    shelf_data["entries"] = entries
    shelf_path.write_text(json.dumps(shelf_data, ensure_ascii=False, indent=2), encoding="utf-8")

    # 仅输出统计计数，绝不打印隐私正文
    counts: dict[str, int] = {}
    app_path = dst / "applications.json"
    if app_path.exists():
        try:
            app_obj = json.loads(app_path.read_text(encoding="utf-8"))
            counts["apps"] = len(app_obj.get("apps", []))
            counts["categories"] = len(app_obj.get("categories", []))
        except Exception:
            pass
    clip_path = dst / "clipboard-index.json"
    if clip_path.exists():
        try:
            clip_obj = json.loads(clip_path.read_text(encoding="utf-8"))
            if isinstance(clip_obj, list):
                counts["clipboard"] = len(clip_obj)
            elif isinstance(clip_obj, dict):
                counts["clipboard"] = len(clip_obj.get("items", clip_obj.get("entries", [])))
        except Exception:
            pass
    counts["shelfEntries"] = len(entries)

    return {
        "ok": True,
        "sourceDir": str(src),
        "mirrorDir": str(dst),
        "copiedFiles": copied,
        "skippedFiles": skipped,
        "counts": counts,
        "prefsSummary": prefs_summary,
    }


def main() -> None:
    backdrop = BackdropController()
    stdout_lock = threading.Lock()

    def _emit(payload: dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False) + "\n"
        with stdout_lock:
            sys.stdout.write(line)
            sys.stdout.flush()

    def _run_async_cmd(req_id: Any, cmd_name: str, cmd_params: dict[str, Any]) -> None:
        try:
            if cmd_name == "record_motion":
                res = record_motion(
                    int(cmd_params.get("hwnd", 0)),
                    int(cmd_params.get("durationMs", 900)),
                    int(cmd_params.get("margin", 16)),
                    str(cmd_params.get("filmstripPath", "")),
                    str(cmd_params.get("title", "motion")),
                    cmd_params.get("fixedRoi"),
                    str(cmd_params.get("videoPath", "")),
                    str(cmd_params.get("slowmoPath", "")),
                    str(cmd_params.get("kymographPath", "")),
                    str(cmd_params.get("anomalyDir", "")),
                    int(cmd_params.get("targetFps", 120)),
                    float(cmd_params.get("slowmoFactor", 5.0)),
                    bool(cmd_params.get("detectBlankBody", False)),
                )
            else:
                res = sample_process_cpu(int(cmd_params["pid"]), int(cmd_params.get("sampleMs", 1200)))
            _emit({"id": req_id, "result": res})
        except Exception as exc:
            _emit({"id": req_id, "error": repr(exc)})

    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req = json.loads(line)
            req_id = req.get("id")
            cmd = req.get("cmd")
            params = req.get("params") or {}
            # 录屏与 CPU 采样在独立线程并发执行，避免阻塞 stdin 管道中的并发鼠键输入事件
            if cmd in ("record_motion", "process_cpu"):
                threading.Thread(
                    target=_run_async_cmd,
                    args=(req_id, cmd, params),
                    daemon=True,
                ).start()
                continue
            try:
                if cmd == "display_info":
                    res = get_display_info()
                elif cmd == "find_windows":
                    res = {"ok": True, "windows": find_windows(int(params["pid"]))}
                elif cmd == "set_backdrop":
                    res = backdrop.set_mode(
                        str(params.get("mode", "off")),
                        int(params.get("targetHwnd", 0)),
                        int(params.get("padding", 48)),
                        params.get("fixedRoi"),
                    )
                elif cmd == "capture_snapshot":
                    res = capture_snapshot(
                        int(params["hwnd"]),
                        int(params.get("margin", 16)),
                        str(params.get("backdropMode", "off")),
                        str(params["outPath"]),
                        bool(params.get("checkDwmBorder", True)),
                    )
                elif cmd == "generate_fixtures":
                    res = generate_fixtures(str(params["dataDir"]))
                elif cmd == "prepare_real_mirror":
                    res = prepare_real_mirror(str(params["sourceDir"]), str(params["mirrorDir"]))
                elif cmd == "mouse_move":
                    res = mouse_move(int(params["x"]), int(params["y"]), int(params.get("steps", 1)), int(params.get("durationMs", 0)))
                elif cmd == "mouse_click":
                    res = mouse_click(int(params["x"]), int(params["y"]), str(params.get("button", "left")))
                elif cmd == "mouse_wheel":
                    res = mouse_wheel(
                        int(params["x"]),
                        int(params["y"]),
                        int(params.get("delta", -120)),
                        int(params.get("count", 1)),
                        int(params.get("intervalMs", 40)),
                    )
                elif cmd == "key_press":
                    res = key_press(int(params["vk"]))
                elif cmd == "crop_region":
                    res = crop_region(str(params["srcPath"]), list(params["box"]), str(params["outPath"]))
                elif cmd == "stitch_cdp_frames":
                    res = stitch_cdp_frames(
                        str(params["framesDir"]),
                        float(params.get("fps", 12.0)),
                        str(params.get("filmstripPath", "")),
                        str(params.get("title", "CDP Burst")),
                        str(params.get("videoPath", "")),
                        str(params.get("slowmoPath", "")),
                        str(params.get("kymographPath", "")),
                        float(params.get("slowmoFactor", 4.0)),
                    )
                elif cmd == "measure_roi_visibility":
                    res = measure_roi_visibility(
                        dict(params.get("roi") or {}),
                        str(params.get("backdropMode", "black")),
                        str(params.get("outPath", "")),
                        bool(params.get("checkCorners", False)),
                    )
                elif cmd == "quit":
                    _emit({"id": req_id, "ok": True})
                    break
                else:
                    res = {"ok": False, "error": f"未知命令: {cmd}"}
                _emit({"id": req_id, "result": res})
            except Exception as exc:
                _emit({"id": req_id, "error": repr(exc)})
    finally:
        backdrop.close()


if __name__ == "__main__":
    main()
