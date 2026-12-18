# DesktopHub-Lite React + Tailwind CSS + Liquid Glass 全量玻璃版迁移说明

## 1. 版本亮点（全窗口 Liquid Glass 光学材质）

本版本在 **React 19 + TypeScript 5.7 + Tailwind CSS v3 + Zustand 5** 的基础上，直接集成了官方 WebGL2 **`Liquid Glass UI`**（`https://liquidglass.onemorethink.dev`，MIT 协议，零外部 npm 依赖），并将打包成 `.exe` 后**全部 10 个可见窗口与核心功能面板**统一升级为液态玻璃视觉体系：

1. **官方 WebGL2 光学玻璃引擎（`src/components/liquid-glass/`）**：
   - `engine.ts`、`dom-snapshot.ts`、`glass-layer.tsx`、`glass-card.tsx`：原版 WebGL2 折射、边缘折光、32-tap 磨砂模糊与自适应对比度引擎。
   - `LiquidSurface.tsx`：面向 DesktopHub-Lite 浅色桌面调优的统一玻璃容器（支持 `shell` / `card` / `pill` 三档光学参数）。
   - `DesktopGlassBackdrop.tsx`：直接复用 `src-tauri/src/crystal_backdrop.rs` 已内置的 Windows Magnification API 穿透抓帧命令（`set_crystal_backdrop_capture` / `capture_crystal_backdrop`），在灵动岛主窗（`BarWindow.tsx`）背后实时采样真实桌面像素供 WebGL2 折射，**无需改动 Rust 后端**。
   - `LiquidAmbientBackdrop.tsx`：为设置工作台、弹出面板、便签、预览等独立窗口提供轻盈的柔和环境光底板，让每一张 `LiquidSurface` 玻璃卡边缘都有真实折光层次。
2. **双层玻璃架构（兼顾全界面统一质感与 WebView2 性能）**：
   - **Tier 1（WebGL2 真实折射，33 个核心组件/窗口文件）**：覆盖全部 10 个窗口主壳体（`BarWindow`、`PopWindow`、`SettingsWindowRoot`、`NoticeWindow`、`StickyNoteWindow`、`TranslationWindow`、`QuickLookWindow`、`ImagePreviewWindow`、`PinImageWindow`、`CaptureOverlay`）、灵动岛主胶囊/工具条/快捷卡、系统舱（`NoticeBubble`、`TrayDrawer`）以及各业务面板主卡片。
   - **Tier 2（同源光学 CSS 玻璃材质，39 个组件文件）**：升级 `src/styles/tokens.css` 与 `src/styles/base.css`（`.lg-glass-panel` / `.lg-glass-card` / `.lg-glass-chip`），使长列表项、表单输入框、标签芯片和次级按钮保持完全一致的磨砂高光质感，同时避免超出 WebView2 的 WebGL2 上下文数量上限。

## 2. 沙箱自检结果（全部通过）

在联网沙箱内完成依赖安装并执行全套前端构建与校验（不涉及 Rust 编译）：

1. **TypeScript 类型检查**：`npx tsc --noEmit` — **0 错误通过**
2. **Vite 生产构建**：`HUB_LITE_OUT_DIR=./dist npx vite build` — **238 个模块打包成功，0 报错**
3. **主题与令牌校验**：`npm run test:themes` — **9/9 项全部通过**
4. **状态、协议与交互单测**：`npm run test:unit` — **全部通过**（状态 8/8、Tauri 命令协议 4/4、灵动岛交互 4/4、设置工作台 3/3、系统舱 3/3、构建产物校验通过）

## 3. 本地 Windows 启动与打包

```powershell
pnpm install
pnpm typecheck
pnpm test:themes
pnpm test:unit
pnpm build
pnpm tauri dev
# 便携版 exe 打包
powershell -ExecutionPolicy Bypass -File scripts/package.ps1
```

> **提示**：原始源码压缩包未包含 `src-tauri/build.rs`，合入本地完整仓库时请保留原有 `src-tauri/build.rs`。
