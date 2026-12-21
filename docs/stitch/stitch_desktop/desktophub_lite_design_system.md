---
name: "DesktopHub Lite — Cool Slate Acrylic (M4 26%)"
description: "Compact 528x396px Windows desktop Dynamic Island utility popover in Cool Slate Acrylic (26% translucency) with ice-rim specular borders and zero scrollbars."
---

# DesktopHub Lite — Design System (`DESIGN.md`)

## Overview

DesktopHub Lite is a lightweight Windows 11 desktop Dynamic Island (floating top-center HUD popover) built with Tauri + React + Tailwind. It embodies **Cool Slate Acrylic · M4 26% (`冷灰亚克力高透`)**: a `26%` translucent cool-slate glass shell (`blur(18px) saturate(165%)`) over a luminous architectural dark backdrop, framed by a crisp ice-rim specular border—high legibility, airy depth, zero neon clutter.

## 1. Product & Surface Context
- **Product**: DesktopHub Lite — a lightweight Windows desktop Dynamic Island (floating top-center HUD popover) built with Tauri + React + Tailwind.
- **Platform**: Windows 11 Desktop floating utility overlay (NOT a full-screen web app or SaaS dashboard).
- **Fixed Shell Geometry**:
  - Expanded Dynamic Island container: **`528px × 396px`**, centered over a blurred `#0e131b` architectural desktop wallpaper.
  - Panel corner radius: **`20px`**.
  - Inner content padding: `12px` horizontal, `10px` vertical.
- **Strict Zero-Scrollbar Rule**:
  - **NEVER** render vertical or horizontal scrollbars anywhere inside the `528 × 396px` shell.
  - Multi-item lists and grids use silent mouse-wheel pagination with a minimal bottom **`18px` pill-dot pagination strip** (`PagedStrip`).
  - Keep every screen self-contained and vertically balanced so zero cards clip at the bottom edge.

## 2. Visual Direction & Themes

### Primary Theme: Cool Slate Acrylic · M4 26% (`冷灰亚克力 26% 高透`)
High-translucency cool slate glass (`26%` average fill) paired with `18px` backdrop blur, `165%` saturation boost, and an ice-rim top specular edge so desktop depth shines through while keeping dense Chinese/English typography sharp.

| Role | Token / Value | Usage |
| :--- | :--- | :--- |
| Outer Shell (`.m4-acrylic-shell`) | `linear-gradient(145deg, rgba(42, 54, 74, 0.30) 0%, rgba(28, 36, 52, 0.22) 100%)` + `blur(18px) saturate(165%)` | Main `528×396` Dynamic Island body with `1px solid rgba(186, 206, 232, 0.38)` ice-rim border & `inset 0 1px 0 rgba(255, 255, 255, 0.28)` top specular highlight |
| Recessed Well | `rgba(2, 6, 23, 0.20)` (`bg-slate-950/20`) | Segmented troughs, search inputs, text areas |
| Card Surface | `rgba(255, 255, 255, 0.06)` (`bg-white/[0.06]`) | List rows, file cards, audio channels, clip strips |
| Interactive Chip | `rgba(226, 232, 240, 0.10)` (`bg-slate-200/[0.10]`) | Filter pills, icon buttons, action chips |
| Hover Chip / Card | `rgba(226, 232, 240, 0.14–0.18)` (`bg-slate-200/[0.14]`) | Subtle cool-slate frost lift on hover |
| Selected State | `rgba(125, 211, 252, 0.20)` (`bg-sky-300/[0.20]`) | Active tab pill, active segmented thumb, selected chip (`border-sky-200/[0.28]`) |
| Hairline Border | `rgba(203, 213, 225, 0.15)` (`border-slate-300/[0.15]`) | Default 1px card/well/chip border |
| Strong / Ice-Rim Border | `rgba(186, 206, 232, 0.38)` | Outer shell edge, active popovers |
| Primary Text | `#f1f5f9` / `#ffffff` | Titles, filenames, primary labels |
| Secondary Text | `#cbd5e1` | Subtitles, metadata, inactive tabs |
| Tertiary Text | `#94a3b8` | Timestamps, byte sizes, placeholders |
| Primary Accent | Sky `#38bdf8` (hover `#7dd3fc`, text `#082f49`) | Active pagination capsule, primary sliders, primary action accents |
| Semantic Accents | Sky `#38bdf8` / Emerald `#34d399` / Teal `#2dd4bf` / Coral `#fb7185` / Violet `#a78bfa` / Amber `#fbbf24` | Live status dots, sliders, tinted micro-badges (`14%` tinted fill + `32%` tinted border) |
| Semantic Status | Success `#34d399` / Warning `#fbbf24` / Danger `#f87171` | Running/active dots, alerts, delete actions |

```yaml
colors:
  shell: "#222c3c"
  on-shell: "#f1f5f9"
  well: "#111824"
  on-well: "#f1f5f9"
  surface: "#2a3548"
  on-surface: "#f1f5f9"
  chip: "#323f54"
  on-chip: "#f1f5f9"
  hover: "#3b4a62"
  on-hover: "#ffffff"
  selected: "#284c6b"
  on-selected: "#ffffff"
  primary: "#38bdf8"
  on-primary: "#082f49"
  primary-hover: "#7dd3fc"
  secondary: "#cbd5e1"
  tertiary: "#94a3b8"
  wallpaper: "#0e131b"
  accent: "#38bdf8"
  on-accent: "#082f49"
  emerald: "#34d399"
  on-emerald: "#052e16"
  teal: "#2dd4bf"
  on-teal: "#042f2e"
  coral: "#fb7185"
  on-coral: "#4c0519"
  violet: "#a78bfa"
  on-violet: "#2e1065"
  amber: "#fbbf24"
  on-amber: "#241904"
  cyan: "#22d3ee"
  on-cyan: "#083344"
  success: "#34d399"
  on-success: "#052e16"
  warning: "#fbbf24"
  on-warning: "#241904"
  danger: "#f87171"
  on-danger: "#280b0b"
```

## 3. Typography & Spacing
- **UI Sans**: `'Inter', 'Noto Sans SC', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif` (`Inter` and `Noto Sans SC` loaded via Google Fonts as web-renderable equivalents for `Segoe UI Variable Text` / `PingFang SC`).
- **Monospace**: `'JetBrains Mono', 'Cascadia Mono', 'Consolas', ui-monospace, monospace` (`JetBrains Mono` loaded via Google Fonts as equivalent for `Cascadia Mono`; use `tabular-nums` for ports, timestamps, percentages, file sizes).
- **Type Scale (Compact Desktop Density)**:
  - Section Title: `13px`, Semibold (`600`)
  - Primary Label / Filename: `12px–12.5px`, Medium (`500`)
  - Metadata / Sub-label / Pills: `11px`, Regular/Medium
  - Micro Badges (`PDF`, `ZIP`, `DIR`, `TCP`): `9px–10px`, Mono Semibold Uppercase

```yaml
typography:
  title-sm:
    fontFamily: "Inter"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: -0.1px
  label-md:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 15px
    letterSpacing: 0px
  label-sm:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0px
  mono-xs:
    fontFamily: "JetBrains Mono"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 14px
    letterSpacing: 0.2px
  mono-sm:
    fontFamily: "JetBrains Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 15px
    letterSpacing: 0px
```

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 6px
  gutter-md: 8px
  gutter-lg: 12px
  shell-x: 12px
  shell-y: 10px
```

## 4. Elevation & Shapes
- **Elevation**: Translucent cool-slate acrylic layering (`rgba(2, 6, 23, 0.20)` recessed wells → `26%` cool-slate outer shell with `backdrop-filter: blur(18px) saturate(165%)` → `rgba(255, 255, 255, 0.06)` cards → `rgba(226, 232, 240, 0.10)` chips → `rgba(125, 211, 252, 0.20)` selected pills) combined with subtle `1px` inner hairline borders (`rgba(203, 213, 225, 0.15)`), `1px solid rgba(186, 206, 232, 0.38)` ice-rim outer border, and `inset 0 1px 0 rgba(255, 255, 255, 0.28)` top specular sheen.
- **Corner Radii**:
  - Island Shell: `20px`
  - Cards: `12px`
  - Tiles / Buttons / Chips: `10px`
  - Micro Badges: `6px`
  - Segmented Controls & Status Pills: `9999px` (full pill)

```yaml
rounded:
  xs: 6px
  sm: 8px
  DEFAULT: 10px
  md: 12px
  lg: 16px
  shell: 20px
  full: 9999px
```

## 5. Motion & Micro-interaction
Interactive feedback is immediate (`120ms` ease-out on hover, active pill transitions, and slider/checkbox states) with zero layout-shifting animations and zero decorative loops.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 180ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## 6. Shared Shell Chrome & Component Patterns
- **Top Navigation Bar (`32px` / `h-8` height)**:
  - Compact 8-tab horizontal strip: `应用`, `剪贴板`, `翻译`, `中转`, `音频`, `控制台`, `分流`, `便签` + compact right-side `push_pin` and `settings` icon buttons.
  - Active tab uses a translucent sky-tinted pill (`bg-sky-300/[0.20]`, `border-sky-200/[0.28]`, `#ffffff` text) with no heavy underline or bright outer focus ring.
- **Segmented Controls**: Recessed `bg-slate-950/20` (`border-slate-300/[0.15]`) pill trough with `bg-sky-300/[0.20]` active thumb. Never render bright white outer focus rings on click.
- **Compact Horizontal Cards**: Prefer sleek 2-row horizontal cards (`54px–74px` tall) or `36px` full-width single-row strips over tall empty vertical boxes. Secondary action icons stay subtle (`60%` opacity) and brighten to `100%` on card hover.
- **Bottom Pagination Strip (`18px` height)**: Centered minimal dots (active dot widens into a `14px × 4px` `#38bdf8` capsule) + subtle `1 / 3` tabular-nums counter on the right when multi-page.

## 7. Voice & Content Strategy
- **Tone**: Concise, technical, utility-first. Realistic Chinese + English technical labels (`VS Code`, `系统声音`, `耳机 (2- Bloody M595)`, `项目提升计划方案.pdf`).
- **Labels**: Short verb-first or noun-pair labels (`保存配置`, `管理显示项 (7)`, `清空`, `刷新`).
- **Numbers**: Always use `tabular-nums` for percentages (`77%`), file sizes (`2.4 MB`), and counts (`1 / 2`).

## 8. Do / Don't Constraints for Stitch
- **DO** design every screen strictly inside a `528 × 396px` floating popover frame.
- **DO** use realistic Chinese + English technical labels (e.g., `VS Code`, `系统声音`, `localhost:5173`, `垫江县项目方案.pdf`).
- **DON'T** add browser chrome, full-screen sidebars, marketing headers, or scrollbars.
- **DON'T** use harsh pure-white dividers (`#ffffff`), neon cyan/purple gradients, or bright light-grey hover states in dark mode.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Chip** → `@components/chip.html` — `chip-action`, `chip-input`, `chip-with-icon`
- **Slider** → `@components/slider.html` — `slider-continuous`, `slider-discrete`, `slider-range`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
