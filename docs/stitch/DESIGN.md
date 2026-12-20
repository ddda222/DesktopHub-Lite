# DesktopHub Lite — Design System (`DESIGN.md`)

> Ready to paste or upload into Google Stitch (`stitch.google.com`) as the project design specification.

## 1. Product & Surface Context
- **Product**: DesktopHub Lite — a lightweight Windows desktop Dynamic Island (floating top-center HUD popover) built with Tauri + React + Tailwind.
- **Platform**: Windows 11 Desktop floating utility overlay (NOT a full-screen web app or SaaS dashboard).
- **Fixed Shell Geometry**:
  - Expanded Dynamic Island container: **`528px × 396px`**, centered over a blurred desktop wallpaper.
  - Panel corner radius: **`20px`**.
  - Inner content padding: `12px` horizontal, `10px` vertical.
- **Strict Zero-Scrollbar Rule**:
  - **NEVER** render vertical or horizontal scrollbars anywhere inside the `528 × 396px` shell.
  - Multi-item lists and grids use silent mouse-wheel pagination with a minimal bottom **`18px` pill-dot pagination strip** (`PagedStrip`).
  - Keep every screen self-contained and vertically balanced so zero cards clip at the bottom edge.

## 2. Visual Direction & Themes

### Primary Theme: Minimalist Graphite Dark (`极简石墨`)
Anodized neutral graphite surfaces with soft top-edge specular highlights and crisp hairline borders—zero neon glow, zero pure-white solid blocks.

| Role | Token / Value | Usage |
| :--- | :--- | :--- |
| Outer Shell | `#19191d` | Main `528×396` Dynamic Island body + subtle top radial sheen `rgba(255,255,255,0.055)` |
| Recessed Well | `#141418` | Segmented troughs, search inputs (`inset 0 1px 2.5px rgba(0,0,0,0.38)`) |
| Card Surface | `#212126` | List rows, file cards, audio channels, clip cards |
| Interactive Chip | `#27272d` | Pills, icon buttons, badges |
| Hover Chip / Card | `#2f2f36` | Hover fill (never flash bright white in dark mode) |
| Selected State | `#34343c` | Active tab pill, selected card, active segmented thumb |
| Hairline Border | `rgba(255, 255, 255, 0.065)` | Default 1px card/chip border |
| Strong Border | `rgba(255, 255, 255, 0.12)` | Selected borders, popovers |
| Primary Text | `#ededf0` | Titles, filenames, primary labels |
| Secondary Text | `#9d9da7` | Subtitles, metadata, inactive tabs |
| Tertiary Text | `#6e6e78` | Timestamps, byte sizes, placeholders |
| Primary Accent | `#d4d4d8` (hover `#e4e4e7`, text `#141417`) | Primary CTA buttons, slider fill, active indicators |
| Semantic Status | Success `#4ade80` / Warning `#fbbf24` / Danger `#f87171` | Running/active dots, alerts, delete actions (always paired with `14%` tinted weak backgrounds) |

### Secondary Theme: Liquid Glass Light (`液态玻璃`)
Translucent frosted daylight glass over wallpaper:
- Outer Shell: `rgba(255, 255, 255, 0.62)` with `backdrop-filter: blur(12px) saturate(190%)`, border `rgba(255, 255, 255, 0.65)`.
- Card Surface: `rgba(255, 255, 255, 0.44)` with top inset specular highlight `rgba(255, 255, 255, 0.58)`.
- Selected Pill: `rgba(255, 255, 255, 0.88)`.
- Text: Primary `rgba(20, 20, 22, 0.92)`, Secondary `rgba(20, 20, 22, 0.68)`, Accent `#1c1b19`.

## 3. Typography & Spacing
- **UI Sans**: `'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif`
- **Monospace**: `'Cascadia Mono', 'Consolas', ui-monospace, monospace` (use `tabular-nums` for ports, timestamps, percentages, file sizes)
- **Type Scale (Compact Desktop Density)**:
  - Section Title: `13px`, Semibold (`600`)
  - Primary Label / Filename: `12px–12.5px`, Medium (`500`)
  - Metadata / Sub-label / Pills: `11px`, Regular/Medium
  - Micro Badges (`PDF`, `ZIP`, `DIR`, `TCP`): `9px–10px`, Mono Semibold Uppercase
- **Corner Radii**:
  - Island Shell: `20px`
  - Cards: `12px` (dark) / `14px` (light)
  - Tiles / Buttons / Chips: `10px`
  - Segmented Controls & Status Pills: `999px` (full pill) or `10px` trough
- **Spacing Rhythm**: `4px` / `8px` / `12px` grid. Keep vertical gaps tight (`6px–8px`) so dense utility controls breathe cleanly without wasting vertical space.

## 4. Shared Shell Chrome & Component Patterns
- **Top Navigation Bar (34px height)**:
  - Compact 8-tab horizontal strip: `应用`, `剪贴板`, `翻译`, `中转`, `音频`, `控制台`, `分流`, `便签` + compact right-side `设置` gear icon.
  - Active tab uses a soft pill background (`#34343c`) with subtle top hairline highlight—no heavy underline or bright outer focus ring.
- **Segmented Controls**: Recessed `#141418` pill trough with `#34343c` active thumb. Never render bright white outer focus rings on click.
- **Compact Horizontal Cards**: Prefer sleek 2-row horizontal cards (`54px–74px` tall) over tall empty vertical boxes. Secondary action icons stay subtle (`60%` opacity) and brighten to `100%` on card hover.
- **Bottom Pagination Strip (`18px` height)**: Centered minimal dots (active dot widens into a `14px × 4px` capsule) + subtle `1 / 3` tabular-nums counter on the right when multi-page.

## 5. Do / Don't Constraints for Stitch
- **DO** design every screen strictly inside a `528 × 396px` floating popover frame.
- **DO** use realistic Chinese + English technical labels (e.g., `VS Code`, `系统声音`, `localhost:5173`, `垫江县项目方案.pdf`).
- **DON'T** add browser chrome, full-screen sidebars, marketing headers, or scrollbars.
- **DON'T** use harsh pure-white dividers (`#ffffff`), neon cyan/purple gradients, or bright light-grey hover states in dark mode.
