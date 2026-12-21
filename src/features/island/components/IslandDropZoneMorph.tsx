import type { IslandVariant } from '../motion/LiquidSkin'
import '../styles/island-subcomponents.css'

export interface IslandDropZoneMorphProps {
  /** 是否处于拖拽靠近张口投放态（收起态专用） */
  active: boolean
  /** 文件是否已真实悬停到投放舱命中区内 */
  receiving?: boolean
  /** 外层均匀内边距（px，默认 9） */
  insetPx?: number
  /** 与外框同心递减的虚线框圆角半径（px，默认 11） */
  frameRadiusPx?: number
  /** 当前灵动岛材质变体 */
  variant?: IslandVariant
  /** 是否启用减弱动效 */
  motionReduced: boolean
}

export function IslandDropZoneMorph({
  active,
  receiving = false,
  insetPx = 9,
  frameRadiusPx = 11,
  variant = 'standard',
  motionReduced
}: IslandDropZoneMorphProps) {
  if (!active) return null

  const cls = [
    'drop-zone-morph absolute inset-0 z-[12] flex h-full items-center justify-center bg-transparent select-none',
    `variant-${variant}`,
    receiving ? 'is-receiving' : '',
    motionReduced ? 'is-reduced' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const frameCls = [
    'drop-zone-morph-frame box-border flex h-full min-h-[48px] w-full items-center justify-center gap-3 border border-dashed px-4 py-2 text-left transition-[border-color,background-color,box-shadow] duration-200',
    receiving
      ? 'border-[var(--accent)] bg-[var(--capsule-drop-bg-active)] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
      : 'border-[var(--capsule-drop-border)] bg-[var(--capsule-drop-bg)]'
  ].join(' ')

  return (
    <div
      className={cls}
      style={{ padding: `${insetPx}px` }}
      role="status"
      aria-live="polite"
      aria-label="松手投进中转站，支持多文件与文件夹"
    >
      <div className={frameCls} style={{ borderRadius: `${frameRadiusPx}px` }}>
        <span
          className={`drop-zone-icon inline-flex h-[32px] w-[32px] flex-none items-center justify-center rounded-full bg-[var(--capsule-chip-bg)] text-ink shadow-[var(--capsule-chip-shadow)] transition-transform duration-200${
            receiving ? ' scale-105 text-accent' : ''
          }`}
          aria-hidden="true"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M14 3.5H7.5A2.5 2.5 0 0 0 5 6v12a2.5 2.5 0 0 0 2.5 2.5h9A2.5 2.5 0 0 0 19 18V8.5L14 3.5Z" />
            <path d="M14 3.5V8.5H19" />
            <g className="drop-zone-arrow">
              <path d="M12 11.2v5.4" />
              <path d="m9.6 14.4 2.4 2.4 2.4-2.4" />
            </g>
          </svg>
        </span>
        <div className="drop-zone-copy flex min-w-0 flex-col justify-center gap-[3px]">
          <strong className="drop-zone-title truncate text-[13px] font-medium leading-[1.25] tracking-[0.01em] text-ink">
            {receiving ? '松手即可投进中转站' : '松手投进中转站'}
          </strong>
          <span className="drop-zone-sub truncate text-[11px] leading-[1.25] text-ink-3">
            支持多文件与文件夹
          </span>
        </div>
      </div>
    </div>
  )
}

export default IslandDropZoneMorph
