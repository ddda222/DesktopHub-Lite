import { Icon } from '@/components/Icon'
import type { HubApp } from '@/lib/desktop/types'
import type { IslandContextMenuState } from '../composables/useIslandContextMenu'

export interface ContextMenuCategoryItem {
  id: string
  name: string
}

export interface IslandContextMenuProps {
  expanded: boolean
  tucked?: boolean
  contextMenu: IslandContextMenuState
  contextMenuApp: HubApp | null
  contextMenuCategories: ReadonlyArray<ContextMenuCategoryItem>
  keepCapsuleVisible: boolean
  normalizedAppCategoryId: (app: HubApp) => string
  bindContextMenuEl: (el: HTMLElement | null) => void
  onSetCategory: (categoryId: string) => void
  onHideApp: () => void
  onToggleKeepCapsule: () => void
  onRefresh: () => void
}

export function IslandContextMenu({
  tucked = false,
  contextMenu,
  contextMenuApp,
  contextMenuCategories,
  keepCapsuleVisible,
  normalizedAppCategoryId,
  bindContextMenuEl,
  onSetCategory,
  onHideApp,
  onToggleKeepCapsule,
  onRefresh
}: IslandContextMenuProps) {
  if (tucked || !contextMenu.open) return null

  const isAppMenu = contextMenu.mode === 'app' && !!contextMenuApp
  const isCompactTop = contextMenu.host === 'top'

  const maxHeightStyle = isCompactTop
    ? undefined
    : contextMenu.mode === 'app'
      ? `${Math.max(120, contextMenu.maxHeight)}px`
      : contextMenu.maxHeight >= 76
        ? `${contextMenu.maxHeight}px`
        : undefined

  return (
    <div
      ref={bindContextMenuEl}
      className={[
        'island-ctx-menu fixed z-[60] flex flex-col gap-0.5 rounded-pop border border-line-strong bg-surface p-1.5 text-ink shadow-pop select-none',
        isAppMenu ? 'is-app-menu overflow-hidden' : '',
        isCompactTop ? 'is-compact-top' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      role="menu"
      aria-label={isAppMenu && contextMenuApp ? `${contextMenuApp.name} 操作菜单` : '灵动岛快捷菜单'}
      style={{
        left: `${contextMenu.left}px`,
        top: `${contextMenu.top}px`,
        maxWidth: `${contextMenu.maxWidth}px`,
        maxHeight: maxHeightStyle
      }}
      onPointerDown={e => e.stopPropagation()}
      onContextMenu={e => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      {isAppMenu && contextMenuApp ? (
        <>
          <div className="island-ctx-head truncate px-2 py-1 text-xs font-semibold text-ink" title={contextMenuApp.name}>
            {contextMenuApp.name}
          </div>
          <div className="island-ctx-section-label px-2 pb-0.5 pt-1 text-2xs font-medium text-ink-3">切换分类</div>
          <div className="island-ctx-cats scroll-y flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" role="group" aria-label="切换应用分类">
            {contextMenuCategories.map(cat => {
              const isCurrent = normalizedAppCategoryId(contextMenuApp) === cat.id
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="menuitemradio"
                  className={`island-ctx-cat-btn flex w-full items-center justify-between gap-2 rounded-chip border border-transparent px-2 py-1 text-left text-xs transition-colors hover:bg-surface-3 hover:text-ink ${isCurrent ? 'is-current bg-accent-weak font-medium text-accent' : 'text-ink-2'}`}
                  aria-checked={isCurrent}
                  onClick={() => onSetCategory(cat.id)}
                >
                  <span className="island-ctx-cat-name truncate">{cat.name}</span>
                  {isCurrent && <Icon name="check" size={12} />}
                </button>
              )
            })}
          </div>
          <div className="island-ctx-sep my-1 h-px bg-line" aria-hidden="true" />
          <button type="button" role="menuitem" className="island-ctx-item flex w-full items-center gap-2 rounded-chip border border-transparent px-2 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-3" onClick={onHideApp}>
            <Icon name="eye-off" size={13} />
            <span>隐藏应用</span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            className={`island-ctx-item flex w-full items-center gap-2 rounded-chip border border-transparent px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-3 ${keepCapsuleVisible ? 'is-active bg-accent-weak font-medium text-accent' : 'text-ink'}`}
            aria-checked={keepCapsuleVisible}
            title={keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'}
            onClick={onToggleKeepCapsule}
          >
            <Icon name={keepCapsuleVisible ? 'check' : 'eye'} size={13} />
            <span>{keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊'}</span>
          </button>
          <button type="button" role="menuitem" className="island-ctx-item flex w-full items-center gap-2 rounded-chip border border-transparent px-2 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-3" onClick={onRefresh}>
            <Icon name="refresh" size={13} />
            <span>刷新</span>
          </button>
        </>
      ) : isCompactTop ? (
        <div className="island-ctx-top-group flex items-center gap-1" role="group" aria-label="灵动岛快捷操作">
          <button
            type="button"
            role="menuitemcheckbox"
            className={`island-ctx-item flex w-full items-center gap-1.5 whitespace-nowrap rounded-chip border border-transparent px-2 py-1 text-left text-xs transition-colors hover:bg-surface-3 ${keepCapsuleVisible ? 'is-active bg-accent-weak font-medium text-accent' : 'text-ink'}`}
            aria-checked={keepCapsuleVisible}
            title={keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'}
            onClick={onToggleKeepCapsule}
          >
            <Icon name={keepCapsuleVisible ? 'check' : 'eye'} size={13} />
            <span>{keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊'}</span>
          </button>
          <button type="button" role="menuitem" className="island-ctx-item flex w-full items-center gap-1.5 whitespace-nowrap rounded-chip border border-transparent px-2 py-1 text-left text-xs text-ink transition-colors hover:bg-surface-3" onClick={onRefresh}>
            <Icon name="refresh" size={13} />
            <span>刷新</span>
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            role="menuitemcheckbox"
            className={`island-ctx-item flex w-full items-center gap-2 rounded-chip border border-transparent px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-3 ${keepCapsuleVisible ? 'is-active bg-accent-weak font-medium text-accent' : 'text-ink'}`}
            aria-checked={keepCapsuleVisible}
            title={keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'}
            onClick={onToggleKeepCapsule}
          >
            <Icon name={keepCapsuleVisible ? 'check' : 'eye'} size={13} />
            <span>{keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊'}</span>
          </button>
          <button type="button" role="menuitem" className="island-ctx-item flex w-full items-center gap-2 rounded-chip border border-transparent px-2 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-3" onClick={onRefresh}>
            <Icon name="refresh" size={13} />
            <span>刷新</span>
          </button>
        </>
      )}
    </div>
  )
}

export default IslandContextMenu
