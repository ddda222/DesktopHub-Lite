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
import Icon from '@/components/Icon'
import { GlassLens } from '@/components/liquid-glass'
import { GlassLayer, followGlass, type GlassOptics } from '@/components/liquid-glass/glass-layer'
import type { IconName } from '@/components/icon-data'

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
import { useIslandPageStatusStore, type IslandStatusPage } from '../pageStatus'

export type IslandSectionValue =
  | 'applications'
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
  isSplit: boolean
  expanded: boolean
  navLayout: IslandNavLayout
  compactToolbarSignals: boolean
  compactModeNavLabels: boolean
  isTightPack: boolean
  sections: ReadonlyArray<ToolbarSectionItem>
  page: IslandSectionValue
  hoveredSection?: IslandSectionValue | null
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
  onOpenTrayDrawer?: () => void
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
 * 灵动岛顶栏组件（统一承载 dock / dual / rail / segment 四种导航形态）。
 */
const IslandToolbar = forwardRef<IslandToolbarHandle, IslandToolbarProps>(function IslandToolbar(
  {
    blockingApproval,
    isSplit,
    expanded,
    navLayout,
    compactToolbarSignals,
    compactModeNavLabels,
    isTightPack,
    sections,
    page,
    hoveredSection,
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
    onOpenTrayDrawer,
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
    if (!hoveredSection || (navLayout !== 'dock' && navLayout !== 'rail')) return null
    return sections.find((sec) => sec.value === hoveredSection) ?? null
  }, [hoveredSection, navLayout, sections])

  const isNavHoverPreview = Boolean(
    hoveredSectionItem && (auxiliaryActive || hoveredSectionItem.value !== page)
  )

  const displayViewTitle =
    navLayout === 'rail' && hoveredSectionItem ? hoveredSectionItem.label : currentViewTitle

  const statusTooltip = liveStatusFull || undefined

  const dockNavElRef = useRef<HTMLElement | null>(null)
  const dualNavElRef = useRef<HTMLElement | null>(null)
  const segmentNavElRef = useRef<HTMLElement | null>(null)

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
  const setDualModeNavRef = useCallback(
    (el: HTMLElement | null) => {
      dualNavElRef.current = el
      bindModeNavEl(el, 'dual')
    },
    [bindModeNavEl]
  )
  const setSegmentModeNavRef = useCallback(
    (el: HTMLElement | null) => {
      segmentNavElRef.current = el
      bindModeNavEl(el, 'segment')
    },
    [bindModeNavEl]
  )

  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuOpenRef = useRef(moreMenuOpen)
  moreMenuOpenRef.current = moreMenuOpen
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const moreMenuRef = useRef<HTMLDivElement | null>(null)
  const dockTabStopIndex = activeSectionIndex >= 0 ? activeSectionIndex : 0
  const navTabStopIndex = dockTabStopIndex

  const closeMoreMenu = useCallback((restoreFocus = false) => {
    if (!moreMenuOpenRef.current) return
    setMoreMenuOpen(false)
    if (restoreFocus) {
      requestAnimationFrame(() => moreBtnRef.current?.focus({ preventScroll: true }))
    }
  }, [])

  useImperativeHandle(ref, () => ({ closeMoreMenu }), [closeMoreMenu])

  const openMoreMenu = useCallback(() => {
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

  function chooseTrayDrawer(): void {
    if (!moreMenuOpenRef.current) return
    closeMoreMenu(false)
    onOpenTrayDrawer?.()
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
    isSplit,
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
    `layout-${navLayout}`,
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
      className={`island-chrome nav-layout-${navLayout}${isSplit ? ' is-split-chrome' : ' relative'} z-[5] select-none`}
      inert={!expanded || undefined}
      onPointerDown={(e) => onSplitPointerDown?.(e)}
      onClick={(e) => onSplitClick?.(e.nativeEvent)}
    >
      <header
        className={`${headerClasses} relative rounded-card bg-transparent`}
      >
        {navLayout === 'dock' ? (
          <div className={`topbar relative flex h-[34px] w-full items-center border-b border-line${moreMenuOpen ? ' is-more-open z-[30]' : ''}`}>
            <nav
              ref={setDockModeNavRef}
              className="drow relative flex h-full w-full items-center gap-0.5 py-[3px]"
              aria-label="灵动岛功能"
              onKeyDown={onDockKeydown}
              onMouseLeave={() => {
                onTabHoverCancel?.()
                onNavHoverChange?.(null)
              }}
            >
              <GlassLens
                containerRef={dockNavElRef}
                activeKey={expanded && !auxiliaryActive ? page : null}
                activeSelector=".d-item.selected"
                radius="999px"
              />
              {sections.map((section, index) => {
                const selected = !auxiliaryActive && page === section.value
                return (
                  <PressButton
                    key={section.value}
                    pressPose={actionTapPose}
                    type="button"
                    className={`d-item relative z-[1] inline-flex h-[26px] min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-1.5 text-xs font-medium transition-colors hover:text-ink ${selected ? 'selected lg-glass-selected font-semibold text-ink' : 'text-ink-2 hover:bg-[var(--glass-hover-bg)]'}`}
                    tabIndex={index === dockTabStopIndex ? 0 : -1}
                    aria-label={section.label}
                    aria-pressed={selected}
                    onMouseEnter={() => {
                      onTabHoverEnter?.(section.value)
                      onNavHoverChange?.(section.value)
                    }}
                    onMouseLeave={() => onTabHoverCancel?.()}
                    onClick={() => onDockTabClick(section.value)}
                  >
                    <Icon name={section.icon} size={14} stroke={1.75} />
                  </PressButton>
                )
              })}
              <PressButton
                id="island-more-trigger"
                ref={moreBtnRef}
                pressPose={actionTapPose}
                type="button"
                className="d-item more-slot relative z-[1] inline-flex h-[26px] w-[30px] flex-none items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-[var(--glass-hover-bg)] hover:text-ink"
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

            {moreMenuOpen && (
              <div
                id="island-more-menu"
                ref={(el) => {
                  moreMenuRef.current = el
                  if (el) {
                    requestAnimationFrame(() => {
                      el.dispatchEvent(new Event('glass-measure'))
                      followGlass(el)
                    })
                  }
                }}
                data-glass-host=""
                className="more-menu absolute right-0 top-[calc(100%+6px)] z-[50] flex min-w-[188px] flex-col gap-0.5 rounded-pop border border-[var(--glass-chip-border)] bg-[var(--glass-chip-bg)] p-1.5 text-ink shadow-[0_14px_34px_rgba(15,23,42,0.16)] backdrop-blur-[20px] backdrop-saturate-[180%]"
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
                  className="more-item relative z-[1] flex w-full items-center gap-2 rounded-chip px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-[var(--hover)]"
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
                  <span className="sc ml-auto font-mono text-2xs text-ink-3">{ocrShortcut || 'Ctrl+Shift+O'}</span>
                </button>
                <button
                  type="button"
                  className={`more-item relative z-[1] flex w-full items-center gap-2 rounded-chip px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--hover)] ${keepCapsuleVisible ? 'on lg-glass-selected font-semibold text-ink' : 'text-ink'}`}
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
                  className={`more-item relative z-[1] flex w-full items-center gap-2 rounded-chip px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--hover)] ${pinned ? 'on lg-glass-selected font-semibold text-ink' : 'text-ink'}`}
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
                  className="more-item relative z-[1] flex w-full items-center gap-2 rounded-chip px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-[var(--hover)]"
                  role="menuitem"
                  onClick={chooseTrayDrawer}
                >
                  <span className="mi">
                    <Icon name="tray" size={15} stroke={1.75} />
                  </span>
                  <span>系统托盘</span>
                </button>
                <button
                  type="button"
                  className="more-item relative z-[1] flex w-full items-center gap-2 rounded-chip px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-[var(--hover)]"
                  role="menuitem"
                  onClick={chooseSettings}
                >
                  <span className="mi">
                    <Icon name="settings" size={15} stroke={1.75} />
                  </span>
                  <span>设置…</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className={`dual-top-row flex w-full items-center justify-between gap-2${navLayout === 'rail' ? ' is-rail-topbar' : ''}`}>
              <div
                className={`view-title-pill inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold text-ink${navLayout === 'rail' && isNavHoverPreview ? ' is-preview text-accent' : ''}`}
                title={navLayout === 'rail' && hoveredSectionItem ? undefined : statusTooltip}
              >
                <span className="view-title-dot h-1.5 w-1.5 flex-none rounded-full bg-accent" aria-hidden="true" />
                <span className="view-title-text truncate">{displayViewTitle}</span>
              </div>

              <div className="tools flex flex-none items-center gap-1">
                {hasToolbarSignals && (
                  <>
                    <div
                      className={`tool-group is-signals${compactToolbarSignals ? ' is-compact' : ''}`}
                      role="group"
                      aria-label="状态信号"
                    >
                      {(runTaskStage === 'running' || packHighlightTone !== null) &&
                        (viewingMail || ocrPanelOpen || page !== 'pack') && (
                          <PressButton
                            pressPose={actionTapPose}
                            className={`toolbar-pack-pill ${
                              runTaskStage === 'error'
                                ? 'is-err'
                                : runTaskStage === 'done'
                                  ? 'is-done'
                                  : 'is-run'
                            }`}
                            type="button"
                            title={`${runTaskName || '控制台'}：${packLiveSummary}（点击切回控制台）`}
                            onClick={() => onOpenPackConsole?.()}
                          >
                            <span className="pill-dot" aria-hidden="true" />
                            <span className="pill-text">{packPhaseLabel || '任务'}</span>
                            {runTaskStage === 'running' && (
                              <span className="pill-time">{runElapsedText}</span>
                            )}
                          </PressButton>
                        )}
                      {pendingPromptCount > 0 && (
                        <PressButton
                          pressPose={actionTapPose}
                          className="signal-pill is-prompt"
                          type="button"
                          title={`有 ${pendingPromptCount} 条待回答提问，点击展开直答卡`}
                          aria-label={`有 ${pendingPromptCount} 条待回答提问`}
                          onClick={() => onOpenQuestionCard?.()}
                        >
                          <span className="signal-dot is-warn" aria-hidden="true" />
                          <Icon name="info" size={13} />
                          <span className="signal-count">
                            {pendingPromptCount > 9 ? '9+' : pendingPromptCount}
                          </span>
                        </PressButton>
                      )}
                      {orcaActivityCount > 0 && (
                        <PressButton
                          pressPose={actionTapPose}
                          className={`signal-pill is-orca${unreadOrcaActivityCount > 0 ? ' has-unread' : ''}`}
                          type="button"
                          title={
                            viewingOrcaActivity
                              ? '返回当前功能'
                              : `查看 Orca 任务动态（${orcaActivityCount} 条）`
                          }
                          aria-label="Orca 任务动态"
                          aria-pressed={viewingOrcaActivity}
                          onClick={() => onToggleOrcaActivity?.()}
                        >
                          {unreadOrcaActivityCount > 0 && (
                            <span className="signal-dot is-accent" aria-hidden="true" />
                          )}
                          <Icon name="bot" size={14} />
                          {unreadOrcaActivityCount > 0 && (
                            <span className="signal-count">
                              {unreadOrcaActivityCount > 9 ? '9+' : unreadOrcaActivityCount}
                            </span>
                          )}
                        </PressButton>
                      )}
                      {mailNoticeCount > 0 && (
                        <PressButton
                          pressPose={actionTapPose}
                          className="signal-pill is-mail"
                          type="button"
                          title={viewingMail ? '返回当前功能' : mailSummary || '查看最近邮件'}
                          aria-label="最近邮件"
                          aria-pressed={viewingMail}
                          onClick={() => onToggleMail?.()}
                        >
                          <span className="signal-dot is-success" aria-hidden="true" />
                          <Icon name="mail" size={14} />
                          <span className="signal-count">
                            {mailNoticeCount > 9 ? '9+' : mailNoticeCount}
                          </span>
                        </PressButton>
                      )}
                    </div>
                    <span className="tool-divider mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
                  </>
                )}

                <div className="tool-group is-actions flex items-center gap-1" role="group" aria-label="快捷动作">
                  <PressButton
                    pressPose={actionTapPose}
                    className={`round-action${hasOcrCache ? ' has-ocr-cache' : ''}`}
                    type="button"
                    title={
                      hasOcrCache
                        ? `点击回看上次识字结果，右键或按 ${ocrShortcut || 'Ctrl+Shift+O'} 重新截图识字`
                        : `截图识字（${ocrShortcut || 'Ctrl+Shift+O'}）`
                    }
                    aria-label={hasOcrCache ? '回看上次识字结果或重新截图识字' : '截图识字'}
                    aria-pressed={ocrPanelOpen}
                    onClick={() => onOcrClick?.()}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      onOcrContextMenu?.()
                    }}
                  >
                    <Icon name="scan-text" size={14} stroke={1.75} />
                    {hasOcrCache && <i className="ocr-cache-dot" aria-hidden="true" />}
                  </PressButton>
                </div>
                <span className="tool-divider mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />

                <div className="tool-group is-controls flex items-center gap-1" role="group" aria-label="窗口控制">
                  <PressButton
                    pressPose={actionTapPose}
                    className="round-action keep-capsule-action"
                    type="button"
                    disabled={togglingKeepCapsule}
                    title={
                      keepCapsuleVisible
                        ? '胶囊常驻：开（点击恢复闲置自动缩成细线）'
                        : '胶囊常驻：关（点击让收起胶囊常驻顶部）'
                    }
                    aria-label="收起态胶囊常驻显示"
                    aria-pressed={keepCapsuleVisible}
                    onClick={() => onToggleKeepCapsule?.()}
                  >
                    <Icon name="eye" size={14} stroke={1.75} />
                  </PressButton>
                  <PressButton
                    pressPose={actionTapPose}
                    className="round-action pin-action"
                    type="button"
                    title={
                      pinned
                        ? '已钉住展开（点击或按 Esc 取消）'
                        : '钉住展开，移开鼠标不自动收起（Alt+P）'
                    }
                    aria-label="钉住灵动岛"
                    aria-pressed={pinned}
                    onClick={() => onTogglePinned?.()}
                  >
                    <Icon name="pin" size={14} stroke={1.75} />
                  </PressButton>
                  <PressButton
                    pressPose={actionTapPose}
                    className="round-action"
                    type="button"
                    title="设置"
                    aria-label="设置"
                    onClick={() => onOpenSettings?.()}
                  >
                    <Icon name="settings" size={14} stroke={1.75} />
                  </PressButton>
                  <PressButton
                    pressPose={actionTapPose}
                    className="round-action collapse-action"
                    type="button"
                    title="收起（Esc）"
                    aria-label="收起灵动岛"
                    onClick={() => onCollapse?.()}
                  >
                    <Icon name="chevron-down" size={14} stroke={1.75} />
                  </PressButton>
                </div>
              </div>
            </div>

            {navLayout === 'dual' && (
              <nav
                ref={setDualModeNavRef}
                className="mode-nav is-dual lg-glass-chip relative grid w-full grid-cols-8 items-center rounded-tile p-0.5"
                aria-label="灵动岛功能"
                onKeyDown={onModeNavKeydown}
                onMouseLeave={() => onTabHoverCancel?.()}
              >
                <GlassLens
                  containerRef={dualNavElRef}
                  activeKey={expanded && !auxiliaryActive ? page : null}
                  activeSelector="button.selected"
                  radius="var(--r-chip, 10px)"
                />
                {sections.map((section, idx) => {
                  const selected = !auxiliaryActive && page === section.value
                  return (
                    <PressButton
                      key={section.value}
                      pressPose={actionTapPose}
                      type="button"
                      aria-label={section.label}
                      aria-pressed={selected}
                      tabIndex={idx === navTabStopIndex ? 0 : -1}
                      className={selected ? 'selected' : undefined}
                      onMouseEnter={() => onTabHoverEnter?.(section.value)}
                      onMouseLeave={() => onTabHoverCancel?.()}
                      onClick={() => onTabClick?.(section.value)}
                    >
                      <Icon name={section.icon} size={13} stroke={1.75} />
                      <span className="dual-short-label">{section.shortLabel}</span>
                    </PressButton>
                  )
                })}
              </nav>
            )}

            {navLayout === 'segment' && (
              <nav
                ref={setSegmentModeNavRef}
                className="mode-nav is-segment lg-glass-chip relative grid h-[32px] w-full grid-cols-8 items-center rounded-tile p-0.5"
                aria-label="灵动岛功能"
                onKeyDown={onModeNavKeydown}
                onMouseLeave={() => onTabHoverCancel?.()}
              >
                <GlassLens
                  containerRef={segmentNavElRef}
                  activeKey={expanded && !auxiliaryActive ? page : null}
                  activeSelector="button.selected"
                  radius="var(--r-chip, 10px)"
                />
                {sections.map((section, idx) => {
                  const selected = !auxiliaryActive && page === section.value
                  return (
                    <PressButton
                      key={section.value}
                      pressPose={actionTapPose}
                      type="button"
                      aria-label={section.label}
                      aria-pressed={selected}
                      tabIndex={idx === navTabStopIndex ? 0 : -1}
                      className={selected ? 'selected' : undefined}
                      onMouseEnter={() => onTabHoverEnter?.(section.value)}
                      onMouseLeave={() => onTabHoverCancel?.()}
                      onClick={() => onTabClick?.(section.value)}
                    >
                      <span className="segment-label">{section.shortLabel}</span>
                    </PressButton>
                  )
                })}
              </nav>
            )}
          </>
        )}
      </header>
    </div>
  )
})

export default IslandToolbar
