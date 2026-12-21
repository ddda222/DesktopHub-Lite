import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import type { ButtonHTMLAttributes, KeyboardEvent as ReactKeyboardEvent } from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { GlassLens } from '@/components/liquid-glass'
import { GlassLayer, type GlassOptics } from '@/components/liquid-glass/glass-layer'
import type { IconName } from '@/components/icon-data'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'

const MORE_MENU_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.4,
  refraction: 1.15,
  dispersion: 0.24,
  zoom: 1.02,
  rimShine: 0.65,
  tintColor: 'rgb(255,255,255)',
  borderColor: 'rgb(255,255,255)',
  borderAlpha: 0.56,
  outlineColor: 'rgb(15,23,42)',
  outlineAlpha: 0.08,
  shadow: 0.55,
  shadowSoftness: 1.05,
  shadowOffset: 0.85,
  cursorLight: true,
  dark: {
    tint: 0.54,
    tintColor: 'rgb(36,36,40)',
    borderColor: 'rgb(255,255,255)',
    borderAlpha: 0.36,
    outlineColor: 'rgb(0,0,0)',
    outlineAlpha: 0.22
  }
}
import type { TaskState } from '@/features/pack/useTaskRunner'
import { useGsapPress } from '@/lib/gsapMotion'
import type { IslandNavLayout } from '@/lib/islandNavLayouts'
import type { GsapPose } from '@/lib/motionPresets'
import { useReducedMotion } from '@/store'
import { useIslandPageStatusStore, type IslandStatusPage } from '../pageStatus'

export type IslandSectionValue =
  | 'applications'
  | 'notifications'
  | 'clipboard'
  | 'translation'
  | 'files'
  | 'audio'
  | 'pack'
  | 'routing'
  | 'sticky'

export interface ToolbarSectionItem {
  readonly value: IslandSectionValue
  readonly label: string
  readonly shortLabel: string
  readonly icon: IconName
}

export interface IslandToolbarProps {
  blockingApproval: boolean
  expanded: boolean
  navLayout: IslandNavLayout
  compactToolbarSignals: boolean
  compactModeNavLabels: boolean
  isTightPack: boolean
  sections: ReadonlyArray<ToolbarSectionItem>
  page: IslandSectionValue
  hoveredSection?: IslandSectionValue | null
  notificationsHasDot?: boolean
  viewingMail: boolean
  viewingOrcaActivity: boolean
  ocrPanelOpen: boolean
  hasToolbarSignals: boolean
  runTaskStage: TaskState['stage']
  runTaskName: string
  packHighlightTone: 'success' | 'error' | null
  packPhaseLabel: string
  packLiveSummary: string
  runElapsedText: string
  pendingPromptCount: number
  orcaActivityCount: number
  unreadOrcaActivityCount: number
  mailNoticeCount: number
  mailSummary: string
  hasOcrCache: boolean
  ocrShortcut: string
  togglingKeepCapsule: boolean
  keepCapsuleVisible: boolean
  pinned: boolean
  actionTapPose?: GsapPose
  bindChromeEl: (el: HTMLElement | null) => void
  bindModeNavEl: (el: HTMLElement | null, slot?: 'dock' | 'dual' | 'segment') => void
  onSplitPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
  onSplitClick?: (event: MouseEvent) => void
  onTabHoverEnter?: (page: IslandSectionValue) => void
  onTabHoverCancel?: () => void
  onNavHoverChange?: (page: IslandSectionValue | null) => void
  onTabClick?: (page: IslandSectionValue) => void
  onOpenPackConsole?: () => void
  onOpenQuestionCard?: () => void
  onToggleOrcaActivity?: () => void
  onToggleMail?: () => void
  onOcrClick?: () => void
  onOcrContextMenu?: () => void
  onToggleKeepCapsule?: () => void
  onTogglePinned?: () => void
  onOpenSettings?: () => void
  onCollapse?: () => void
}

export interface IslandToolbarHandle {
  closeMoreMenu: (restoreFocus?: boolean) => void
}

interface PressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

const PressButton = forwardRef<HTMLButtonElement, PressButtonProps>(function PressButton(
  { pressPose, ...rest },
  forwardedRef
) {
  const pressRef = useGsapPress<HTMLButtonElement>(pressPose)
  const mergedRef = useCallback(
    (node: HTMLButtonElement | null) => {
      ;(pressRef as { current: HTMLButtonElement | null }).current = node
      if (typeof forwardedRef === 'function') forwardedRef(node)
      else if (forwardedRef) forwardedRef.current = node
    },
    [pressRef, forwardedRef]
  )
  return <button ref={mergedRef} {...rest} />
})

/**
 * 灵动岛顶栏组件（仅保留单排图标坞 dock 布局与更多操作浮层）。
 */
const IslandToolbar = forwardRef<IslandToolbarHandle, IslandToolbarProps>(function IslandToolbar(
  {
    blockingApproval,
    expanded,
    navLayout,
    compactToolbarSignals,
    compactModeNavLabels,
    isTightPack,
    sections,
    page,
    hoveredSection,
    notificationsHasDot = false,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    hasToolbarSignals,
    runTaskStage,
    runTaskName,
    packHighlightTone,
    packPhaseLabel,
    packLiveSummary,
    runElapsedText,
    pendingPromptCount,
    orcaActivityCount,
    unreadOrcaActivityCount,
    mailNoticeCount,
    mailSummary,
    hasOcrCache,
    ocrShortcut,
    togglingKeepCapsule,
    keepCapsuleVisible,
    pinned,
    actionTapPose,
    bindChromeEl,
    bindModeNavEl,
    onSplitPointerDown,
    onSplitClick,
    onTabHoverEnter,
    onTabHoverCancel,
    onNavHoverChange,
    onTabClick,
    onOpenPackConsole,
    onOpenQuestionCard,
    onToggleOrcaActivity,
    onToggleMail,
    onOcrClick,
    onOcrContextMenu,
    onToggleKeepCapsule,
    onTogglePinned,
    onOpenSettings,
    onCollapse
  },
  ref
) {
  const pageStatusFull = useIslandPageStatusStore((s) => s.full)

  const auxiliaryActive = viewingMail || viewingOrcaActivity || ocrPanelOpen
  const activeSectionIndex = useMemo(
    () => (auxiliaryActive ? -1 : sections.findIndex((sec) => sec.value === page)),
    [auxiliaryActive, sections, page]
  )

  const liveStatusFull = auxiliaryActive
    ? ''
    : (pageStatusFull as Partial<Record<IslandStatusPage, string>>)[page as IslandStatusPage] || ''

  const currentViewTitle = useMemo(() => {
    if (ocrPanelOpen) return '截图识字'
    if (viewingOrcaActivity) return 'Orca 动态'
    if (viewingMail) return '最近邮件'
    if (liveStatusFull) return liveStatusFull
    return sections.find((sec) => sec.value === page)?.label ?? '应用'
  }, [ocrPanelOpen, viewingOrcaActivity, viewingMail, liveStatusFull, sections, page])

  const hoveredSectionItem = useMemo(() => {
    if (!hoveredSection) return null
    return sections.find((sec) => sec.value === hoveredSection) ?? null
  }, [hoveredSection, sections])

  const isNavHoverPreview = Boolean(
    hoveredSectionItem && (auxiliaryActive || hoveredSectionItem.value !== page)
  )
  void isNavHoverPreview
  void currentViewTitle
  void compactToolbarSignals
  void compactModeNavLabels
  void isTightPack
  void hasToolbarSignals
  void runTaskStage
  void runTaskName
  void packHighlightTone
  void packPhaseLabel
  void packLiveSummary
  void runElapsedText
  void pendingPromptCount
  void orcaActivityCount
  void unreadOrcaActivityCount
  void mailNoticeCount
  void mailSummary
  void hasOcrCache
  void onOpenPackConsole
  void onOpenQuestionCard
  void onToggleOrcaActivity
  void onToggleMail
  void onTabHoverEnter
  void onTabHoverCancel

  const dockNavElRef = useRef<HTMLElement | null>(null)

  const setChromeRef = useCallback(
    (el: HTMLDivElement | null) => bindChromeEl(el),
    [bindChromeEl]
  )
  const setDockModeNavRef = useCallback(
    (el: HTMLElement | null) => {
      dockNavElRef.current = el
      bindModeNavEl(el, 'dock')
    },
    [bindModeNavEl]
  )

  const motionReduced = useReducedMotion()
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [moreMenuRendered, setMoreMenuRendered] = useState(false)
  const moreMenuOpenRef = useRef(moreMenuOpen)
  moreMenuOpenRef.current = moreMenuOpen
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const moreMenuRef = useRef<HTMLDivElement | null>(null)
  const dockTabStopIndex = activeSectionIndex >= 0 ? activeSectionIndex : 0

  const closeMoreMenu = useCallback((restoreFocus = false) => {
    if (!moreMenuOpenRef.current) return
    setMoreMenuOpen(false)
    if (restoreFocus) {
      requestAnimationFrame(() => moreBtnRef.current?.focus({ preventScroll: true }))
    }
  }, [])

  useImperativeHandle(ref, () => ({ closeMoreMenu }), [closeMoreMenu])

  const openMoreMenu = useCallback(() => {
    setMoreMenuRendered(true)
    setMoreMenuOpen(true)
    requestAnimationFrame(() => {
      const first = moreMenuRef.current?.querySelector<HTMLElement>('.more-item')
      first?.focus({ preventScroll: true })
    })
  }, [])

  function toggleMoreMenu(): void {
    if (moreMenuOpen) closeMoreMenu(false)
    else openMoreMenu()
  }

  function onDockTabClick(value: IslandSectionValue): void {
    closeMoreMenu(false)
    onTabClick?.(value)
  }

  function onDockKeydown(event: ReactKeyboardEvent<HTMLElement>): void {
    const nav = event.currentTarget
    if (
      event.repeat &&
      (event.key === 'Enter' || event.key === ' ') &&
      event.target === moreBtnRef.current
    ) {
      event.preventDefault()
      return
    }
    const items = Array.from(nav.querySelectorAll<HTMLElement>('button'))
    const at = items.indexOf(document.activeElement as HTMLElement)
    let next = -1
    if (event.key === 'ArrowRight') next = at < 0 ? 0 : (at + 1) % items.length
    else if (event.key === 'ArrowLeft') next = at < 0 ? 0 : (at - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else if (
      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
      document.activeElement === moreBtnRef.current
    ) {
      event.preventDefault()
      openMoreMenu()
      return
    }
    if (next >= 0) {
      event.preventDefault()
      items[next]?.focus({ preventScroll: true })
    }
  }

  function onModeNavKeydown(event: ReactKeyboardEvent<HTMLElement>): void {
    const nav = event.currentTarget
    const items = Array.from(nav.querySelectorAll<HTMLElement>('button:not([disabled])'))
    const at = items.indexOf(document.activeElement as HTMLElement)
    let next = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % items.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = at < 0 ? 0 : (at - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    if (next >= 0) {
      event.preventDefault()
      items[next]?.focus({ preventScroll: true })
      items[next]?.click()
    }
  }

  function onMenuKeydown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const menu = event.currentTarget
    const items = Array.from(menu.querySelectorAll<HTMLElement>('.more-item:not([disabled])'))
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(at + 1) % items.length]?.focus({ preventScroll: true })
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      items[(at - 1 + items.length) % items.length]?.focus({ preventScroll: true })
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus({ preventScroll: true })
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus({ preventScroll: true })
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      closeMoreMenu(true)
    }
  }

  function chooseOcr(): void {
    if (!moreMenuOpenRef.current) return
    closeMoreMenu(true)
    onOcrClick?.()
  }

  function chooseOcrContext(): void {
    if (!moreMenuOpenRef.current) return
    closeMoreMenu(false)
    onOcrContextMenu?.()
  }

  function chooseKeepCapsule(): void {
    if (!moreMenuOpenRef.current || togglingKeepCapsule) return
    closeMoreMenu(true)
    onToggleKeepCapsule?.()
  }

  function choosePinned(): void {
    if (!moreMenuOpenRef.current) return
    closeMoreMenu(true)
    onTogglePinned?.()
  }

  function chooseSettings(): void {
    if (!moreMenuOpenRef.current) return
    closeMoreMenu(true)
    onOpenSettings?.()
  }

  useEffect(() => {
    if (!expanded) closeMoreMenu(false)
  }, [expanded, closeMoreMenu])

  useEffect(() => {
    closeMoreMenu(false)
  }, [
    page,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    blockingApproval,
    navLayout,
    closeMoreMenu
  ])

  useEffect(() => {
    const onDocPointerDown = (event: PointerEvent) => {
      if (!moreMenuOpenRef.current) return
      const target = event.target as Node | null
      if (!target) return
      if (moreMenuRef.current?.contains(target) || moreBtnRef.current?.contains(target)) return
      closeMoreMenu(false)
    }
    const onDocKeydown = (event: KeyboardEvent) => {
      if (!moreMenuOpenRef.current || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeMoreMenu(true)
    }
    document.addEventListener('pointerdown', onDocPointerDown, true)
    document.addEventListener('keydown', onDocKeydown, true)
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true)
      document.removeEventListener('keydown', onDocKeydown, true)
    }
  }, [closeMoreMenu])

  const headerClasses = [
    'toolbar choreo-tier-1',
    'layout-dock',
    compactToolbarSignals ? 'is-dense-signals' : '',
    compactModeNavLabels ? 'is-compact-nav' : '',
    isTightPack ? 'is-tight-pack' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={setChromeRef}
      style={{ display: blockingApproval ? 'none' : undefined }}
      className="island-chrome nav-layout-dock relative z-[5] select-none"
      inert={!expanded || undefined}
      onPointerDown={(e) => onSplitPointerDown?.(e)}
      onClick={(e) => onSplitClick?.(e.nativeEvent)}
    >
      <header
        className={`${headerClasses} relative rounded-card bg-transparent`}
      >
        <div className={`topbar relative flex h-[34px] w-full items-center border-b border-line${moreMenuOpen || moreMenuRendered ? ' is-more-open z-[30]' : ''}`}>
          <nav
            ref={setDockModeNavRef}
            className="drow relative flex h-full w-full items-center gap-0.5 py-[3px]"
            aria-label="灵动岛功能"
            onKeyDown={onDockKeydown}
            onMouseLeave={() => {
              onNavHoverChange?.(null)
            }}
          >
            <GlassLens
              containerRef={dockNavElRef}
              activeKey={expanded && !auxiliaryActive ? page : null}
              activeSelector=".d-item.selected"
              radius="999px"
              disabled={motionReduced}
            />
            {sections.map((section, index) => {
              const selected = !auxiliaryActive && page === section.value
              // 减少动画禁用透镜时回退显示静态选中底色，正常动效态交由唯一 GlassLens 承担避免双高亮连片
              const selectedClass = selected
                ? motionReduced
                  ? 'selected lg-glass-selected font-semibold text-ink'
                  : 'selected font-semibold text-ink'
                : 'text-ink-2 hover:bg-[var(--glass-hover-bg)]'
              return (
                <PressButton
                  key={section.value}
                  data-page={section.value}
                  pressPose={actionTapPose}
                  type="button"
                  className={`d-item relative z-[1] inline-flex h-[26px] min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-1.5 text-xs font-medium transition-colors hover:text-ink ${selectedClass}`}
                  tabIndex={index === dockTabStopIndex ? 0 : -1}
                  aria-label={section.label}
                  aria-pressed={selected}
                  onMouseEnter={() => {
                    onNavHoverChange?.(section.value)
                  }}
                  onClick={() => onDockTabClick(section.value)}
                >
                  <span className="relative inline-flex items-center justify-center">
                    <Icon name={section.icon} size={14} stroke={1.75} />
                    {section.value === 'notifications' && notificationsHasDot && (
                      <span
                        className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full bg-danger"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </PressButton>
              )
            })}
            <PressButton
              id="island-more-trigger"
              ref={moreBtnRef}
              pressPose={actionTapPose}
              type="button"
              className={`d-item more-slot relative z-[1] inline-flex h-[26px] w-[30px] flex-none items-center justify-center rounded-full transition-colors ${moreMenuOpen ? 'is-open lg-glass-selected text-ink' : 'text-ink-2 hover:bg-[var(--glass-hover-bg)] hover:text-ink'}`}
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-controls="island-more-menu"
              aria-expanded={moreMenuOpen}
              onClick={(e) => {
                e.stopPropagation()
                toggleMoreMenu()
              }}
            >
              <Icon name="more" size={14} stroke={1.75} />
            </PressButton>
          </nav>

          <GsapPresence
            show={moreMenuOpen}
            className="absolute right-0 top-[calc(100%+6px)] z-[50]"
            style={{ transformOrigin: 'top right' }}
            initial={motionReduced ? false : { opacity: 0, scale: 0.96, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={motionReduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 }}
            transition={motionReduced ? INSTANT_TRANSITION : { duration: 0.15, ease: 'power3.out' }}
            onAfterLeave={() => setMoreMenuRendered(false)}
          >
            <div
              id="island-more-menu"
              ref={(el) => {
                moreMenuRef.current = el
              }}
              data-glass-host=""
              className="more-menu relative flex min-w-[188px] flex-col gap-0.5 rounded-[14px] border border-[var(--glass-chip-border)] bg-[var(--glass-chip-bg)] p-1.5 text-ink shadow-[0_14px_34px_rgba(0,0,0,0.42)]"
              role="menu"
              aria-labelledby="island-more-trigger"
              onKeyDown={onMenuKeydown}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}
            >
              <GlassLayer
                material="clear"
                live={false}
                swell={false}
                pull={false}
                blur={4.5}
                tint={0.44}
                optics={MORE_MENU_OPTICS}
              />
              <button
                type="button"
                className="more-item relative z-[1] flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-[var(--hover)]"
                role="menuitem"
                onClick={chooseOcr}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  chooseOcrContext()
                }}
              >
                <span className="mi">
                  <Icon name="scan-text" size={15} stroke={1.75} />
                </span>
                <span>截图识字</span>
                <span className="sc ml-auto font-mono text-2xs text-ink-2">{ocrShortcut || 'Ctrl+Shift+O'}</span>
              </button>
              <button
                type="button"
                className={`more-item relative z-[1] flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--hover)] ${keepCapsuleVisible ? 'on lg-glass-selected font-semibold text-ink' : 'text-ink'}`}
                role="menuitemcheckbox"
                aria-checked={keepCapsuleVisible}
                disabled={togglingKeepCapsule}
                onClick={chooseKeepCapsule}
              >
                <span className="mi">
                  <Icon name="eye" size={15} stroke={1.75} />
                </span>
                <span>胶囊常驻</span>
                <span className={`tick ml-auto${keepCapsuleVisible ? '' : ' invisible'}`}>
                  <Icon name="check" size={15} stroke={1.75} />
                </span>
              </button>
              <button
                type="button"
                className={`more-item relative z-[1] flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--hover)] ${pinned ? 'on lg-glass-selected font-semibold text-ink' : 'text-ink'}`}
                role="menuitemcheckbox"
                aria-checked={pinned}
                onClick={choosePinned}
              >
                <span className="mi">
                  <Icon name="pin" size={15} stroke={1.75} />
                </span>
                <span>钉住展开</span>
                <span className={`tick ml-auto${pinned ? '' : ' invisible'}`}>
                  <Icon name="check" size={15} stroke={1.75} />
                </span>
              </button>
              <div className="more-sep relative z-[1] my-1 h-px bg-line" role="separator" />
              <button
                type="button"
                className="more-item relative z-[1] flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-[var(--hover)]"
                role="menuitem"
                onClick={chooseSettings}
              >
                <span className="mi">
                  <Icon name="settings" size={15} stroke={1.75} />
                </span>
                <span>设置…</span>
              </button>
            </div>
          </GsapPresence>
        </div>
      </header>
    </div>
  )
})

export default IslandToolbar
