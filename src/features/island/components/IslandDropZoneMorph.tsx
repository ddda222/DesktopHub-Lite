import type { IslandVariant } from '../motion/LiquidSkin'
import '../styles/island-subcomponents.css'

export interface IslandDropZoneMorphProps {
  /** 是否处于拖拽靠近张口投放态（收起态专用） */
  active: boolean
  /** 文件是否已真实悬停到投放舱命中区内 */
  receiving?: boolean
  /** 当前灵动岛材质变体 */
  variant?: IslandVariant
  /** 是否启用减弱动效 */
  motionReduced: boolean
}

export function IslandDropZoneMorph({
  active,
  receiving = false,
  variant = 'standard',
  motionReduced
}: IslandDropZoneMorphProps) {
  if (!active) return null

  const cls = [
    'drop-zone-morph absolute inset-0 z-[12] flex items-center justify-center rounded-[inherit] bg-[color-mix(in_srgb,var(--glass-chip-bg)_85%,transparent)] p-3 transition-opacity duration-150',
    `variant-${variant}`,
    receiving ? 'is-receiving' : '',
    motionReduced ? 'is-reduced' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={cls}
      role="status"
      aria-live="polite"
      aria-label="松手投进中转站，支持多文件与文件夹"
    >
      <div className="drop-zone-morph-frame flex h-full w-full flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed border-accent/55 bg-accent-weak/60 px-4 py-3 text-center transition-colors">
        <span className="drop-zone-icon inline-flex h-9 w-9 items-center justify-center rounded-full bg-[var(--glass-chip-bg)] border border-[var(--glass-chip-border)] text-ink" aria-hidden="true">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M14 3.5H7.5A2.5 2.5 0 0 0 5 6v12a2.5 2.5 0 0 0 2.5 2.5h9A2.5 2.5 0 0 0 19 18V8.5L14 3.5Z" />
            <path d="M14 3.5V8.5H19" />
            <path d="M12 11.5v5.5" />
            <path d="m9.6 14.8 2.4 2.4 2.4-2.4" />
          </svg>
        </span>
        <div className="drop-zone-copy flex flex-col items-center gap-0.5">
          <strong className="drop-zone-title text-sm font-semibold text-ink">松手投进中转站</strong>
          <span className="drop-zone-sub text-xs text-ink-2">支持多文件与文件夹</span>
        </div>
      </div>
    </div>
  )
}

export default IslandDropZoneMorph
