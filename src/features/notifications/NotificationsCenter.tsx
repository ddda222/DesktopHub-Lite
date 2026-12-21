/**
 * 灵动岛「通知」中心主面板（固定 356px 内容高，零高度跳变）：
 * - 分段 1「系统通知」：Windows 11 双通道系统通知（WinRT 主通道 / wpndatabase.db 只读兜底）、勿扰设置直达、单条/全部清除与原应用唤起；
 * - 分段 2「智能体」：顶部可折叠 Orca 双账号看板（仅响应手动点击切号）+ 中部置顶待答提问/审批直答 + 统一任务完成动态列表与窗口唤出。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '@/components/Icon'
import { GlassLens } from '@/components/liquid-glass'
import ApprovalPrompt, { type ApprovalAnswerMeta } from '@/features/island/ApprovalPrompt'
import OrcaAccountCard from '@/features/island/components/OrcaAccountCard'
import type { ApprovalAnswer, ApprovalCard } from '@/features/island/useApprovals'
import { resolveDisplayedOrcaAccounts } from '@/features/settings/orcaAccountSelection'
import {
  fetchOrcaAccountsSnapshot,
  focusAgentWindow,
  listenHost,
  refreshOrcaAccounts,
  selectOrcaAccount,
  type AgentFeedItem,
  type OrcaAccountItem,
  type OrcaAccountsSnapshot
} from '@/lib/desktop/desktop'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import {
  pushToast,
  setEnableSystemNotifications,
  useHubStore,
  useReducedMotion
} from '@/store'
import {
  countUnreadAgentFeed,
  formatAgentSourceBadge,
  formatQuotaBarPercent
} from './agentFeedFormat'
import {
  clearAllFeed,
  dismissFeedItem,
  focusFeedItem,
  markAllFeedRead,
  useAgentFeedStore
} from './agentFeedStore'
import {
  formatNotificationTitle,
  formatRelativeTime,
  resolveInitialNotificationsTab,
  resolveNoticeView,
  shouldShowAuthBanner
} from './notificationFormat'
import {
  clearAllNotifyItems,
  clearNotificationUnread,
  dismissNotifyItem,
  openNotifyItem,
  openNotifySettings,
  openSysDndSettings,
  refreshDnd,
  refreshNotificationList,
  useNotificationsStore
} from './notificationsStore'
import './notifications.css'

export interface NotificationsCenterProps {
  active: boolean
  requestedTab?: 'system' | 'agent' | null
  requestedTabSeq?: number
  pendingPrompts: ApprovalCard[]
  busyAnswering: boolean
  pillTransition: GsapTransitionSpec
  actionTapPose?: GsapPose
  onAnswerApproval: (id: string, decision: ApprovalAnswer, meta?: ApprovalAnswerMeta) => void
}

function formatOrcaCompactLine(acc: OrcaAccountItem): string {
  const g5 = formatQuotaBarPercent(acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent)
  const p5 = formatQuotaBarPercent(acc.quota.thirdPartyFiveHourPercent)
  return `G ${g5 !== null ? `${g5}%` : '--'} · 3p ${p5 !== null ? `${p5}%` : '--'}`
}

export default function NotificationsCenter({
  active,
  requestedTab,
  requestedTabSeq = 0,
  pendingPrompts,
  busyAnswering,
  pillTransition,
  actionTapPose,
  onAnswerApproval
}: NotificationsCenterProps) {
  const reducedMotion = useReducedMotion()
  const tabSegRef = useRef<HTMLDivElement | null>(null)
  const enableSystemNotifications = useHubStore((s) => s.ui.enableSystemNotifications !== false)
  const showOrcaAccounts = useHubStore((s) => s.ui.islandAppearance.showOrcaAccounts !== false)
  const trackedAccountIds = useHubStore((s) => s.ui.islandAppearance.orcaTrackedAccountIds)

  const notifications = useNotificationsStore((s) => s.notifications)
  const feedItems = useAgentFeedStore((s) => s.items)

  const [tab, setTab] = useState<'system' | 'agent'>(() =>
    resolveInitialNotificationsTab(pendingPrompts.length, requestedTab)
  )
  const [boardCollapsed, setBoardCollapsed] = useState(false)
  const [orcaSnapshot, setOrcaSnapshot] = useState<OrcaAccountsSnapshot | null>(null)
  const [orcaRefreshing, setOrcaRefreshing] = useState(false)
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(null)
  const [orcaError, setOrcaError] = useState('')
  const [tickNow, setTickNow] = useState(() => Date.now())

  // 每次展开进入或收到明确子页签跳转信号时，自动决定停留在系统通知或智能体页签。
  useEffect(() => {
    if (!active) return
    clearNotificationUnread()
    void refreshDnd()
    if (enableSystemNotifications) {
      void refreshNotificationList()
    }
    setTickNow(Date.now())
  }, [active, enableSystemNotifications])

  useEffect(() => {
    if (!active) return
    if (requestedTabSeq > 0 && requestedTab) {
      setTab(requestedTab)
      return
    }
    if (pendingPrompts.length > 0) {
      setTab('agent')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, requestedTabSeq, requestedTab])

  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setTickNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [active])

  // 仅当通知面板处于激活且在智能体子页签、且设置允许双账号看板时才拉取/订阅 Orca 账号。
  useEffect(() => {
    if (!active || tab !== 'agent' || !showOrcaAccounts) return
    let disposed = false
    let stop: (() => void) | undefined
    void (async () => {
      try {
        stop = await listenHost<OrcaAccountsSnapshot>('island-orca-accounts', (snap) => {
          if (disposed || !snap) return
          setOrcaSnapshot(snap)
          if (!snap.error) setOrcaError('')
        })
        if (disposed) {
          stop()
          return
        }
        const snap = await fetchOrcaAccountsSnapshot()
        if (!disposed && snap) {
          setOrcaSnapshot(snap)
          if (snap.error) setOrcaError(snap.error)
        }
      } catch (err) {
        if (!disposed) setOrcaError(String(err))
      }
    })()
    return () => {
      disposed = true
      stop?.()
    }
  }, [active, tab, showOrcaAccounts])

  const displayedAccounts = useMemo(
    () => resolveDisplayedOrcaAccounts(orcaSnapshot?.accounts ?? [], trackedAccountIds ?? []),
    [orcaSnapshot, trackedAccountIds]
  )

  const handleRefreshOrca = useCallback(async () => {
    if (orcaRefreshing || switchingAccountId) return
    setOrcaRefreshing(true)
    setOrcaError('')
    try {
      const snap = await refreshOrcaAccounts()
      if (snap) {
        setOrcaSnapshot(snap)
        if (snap.error) setOrcaError(snap.error)
      }
    } catch (err) {
      setOrcaError(String(err))
    } finally {
      setOrcaRefreshing(false)
    }
  }, [orcaRefreshing, switchingAccountId])

  // 严格仅在用户主动点击账号卡片时触发手动切号。
  const handleManualSwitchAccount = useCallback(
    async (acc: OrcaAccountItem) => {
      if (acc.active || switchingAccountId) return
      setSwitchingAccountId(acc.id)
      setOrcaError('')
      try {
        const snap = await selectOrcaAccount(acc.id)
        if (snap) setOrcaSnapshot(snap)
        pushToast(`已切换至 ${acc.shortLabel}`, 'success')
      } catch (err) {
        const msg = String(err)
        setOrcaError(msg)
        pushToast(msg, 'error')
      } finally {
        setSwitchingAccountId(null)
      }
    },
    [switchingAccountId]
  )

  const handleFocusFeed = useCallback(async (item: AgentFeedItem) => {
    try {
      await focusFeedItem(item)
    } catch (err) {
      pushToast(String(err), 'error')
    }
  }, [])

  const handleFocusPromptCard = useCallback((card: ApprovalCard) => {
    void focusAgentWindow({
      source: card.source,
      worktreeSelector: card.worktreeSelector ?? null,
      projectName: card.projectName || null
    }).catch((err) => pushToast(String(err), 'error'))
  }, [])

  const unreadFeedCount = useMemo(() => countUnreadAgentFeed(feedItems), [feedItems])
  const agentBadgeCount = pendingPrompts.length + unreadFeedCount
  const sysBadgeCount = enableSystemNotifications ? notifications.items.length : 0
  const showAuthBar = enableSystemNotifications && shouldShowAuthBanner(notifications)

  return (
    <section
      className="notifications-center flex h-[356px] max-h-[356px] min-h-0 flex-col gap-2 overflow-hidden text-ink"
      aria-label="通知中心"
    >
      {/* 顶部栏：左侧双分段切换 + 右侧快捷动作 */}
      <header className="flex flex-none items-center justify-between gap-2">
        <div
          ref={tabSegRef}
          className="notif-seg lg-glass-trough relative inline-flex items-center gap-0.5 rounded-tile p-0.5"
          role="tablist"
          aria-label="通知来源切换"
        >
          {!reducedMotion && (
            <GlassLens
              containerRef={tabSegRef}
              activeKey={tab}
              activeSelector=".notif-seg-btn.is-active"
              radius="var(--r-chip, 10px)"
            />
          )}
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'system'}
            className={`notif-seg-btn relative z-[1] inline-flex h-[26px] items-center gap-1 rounded-chip border border-transparent px-2.5 text-xs font-medium text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:text-ink active:scale-[0.97]${tab === 'system' ? (reducedMotion ? ' is-active lg-glass-selected font-semibold text-ink' : ' is-active font-semibold text-ink') : ''}`}
            onClick={() => setTab('system')}
          >
            <span>系统通知</span>
            {sysBadgeCount > 0 && (
              <span className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-[var(--glass-chip-bg)] px-1 font-mono text-[10px] font-medium text-ink tabular-nums">
                {sysBadgeCount > 99 ? '99+' : sysBadgeCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'agent'}
            className={`notif-seg-btn relative z-[1] inline-flex h-[26px] items-center gap-1 rounded-chip border border-transparent px-2.5 text-xs font-medium text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:text-ink active:scale-[0.97]${tab === 'agent' ? (reducedMotion ? ' is-active lg-glass-selected font-semibold text-ink' : ' is-active font-semibold text-ink') : ''}`}
            onClick={() => setTab('agent')}
          >
            <span>智能体</span>
            {agentBadgeCount > 0 && (
              <span
                className={`inline-flex min-w-[16px] items-center justify-center rounded-full px-1 font-mono text-[10px] font-medium tabular-nums${pendingPrompts.length > 0 ? ' bg-[var(--danger-solid)] text-[var(--danger-solid-text)]' : ' bg-[var(--glass-chip-bg)] text-ink'}`}
              >
                {agentBadgeCount > 99 ? '99+' : agentBadgeCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-none items-center gap-1">
          {tab === 'system' ? (
            <>
              <button
                type="button"
                className={`notif-dnd-btn inline-flex h-[26px] w-[26px] items-center justify-center rounded-chip border border-line bg-surface-2 text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97]${notifications.dnd ? ' is-active' : ''}`}
                aria-label={notifications.dnd ? '系统勿扰已开启，打开勿扰设置' : '打开系统勿扰设置'}
                aria-pressed={notifications.dnd}
                onClick={() => openSysDndSettings()}
              >
                <Icon name="bell-dnd" size={14} stroke={1.75} />
              </button>
              <button
                type="button"
                className="inline-flex h-[26px] items-center rounded-chip border border-line bg-surface-2 px-2 text-2xs font-medium text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
                disabled={!enableSystemNotifications || notifications.items.length === 0}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => void clearAllNotifyItems()}
              >
                清空
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="inline-flex h-[26px] items-center rounded-chip border border-line bg-surface-2 px-2 text-2xs font-medium text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
                disabled={unreadFeedCount === 0}
                onClick={() => void markAllFeedRead()}
              >
                全部已读
              </button>
              <button
                type="button"
                className="inline-flex h-[26px] items-center rounded-chip border border-line bg-surface-2 px-2 text-2xs font-medium text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
                disabled={feedItems.length === 0}
                onClick={() => void clearAllFeed()}
              >
                清空
              </button>
            </>
          )}
        </div>
      </header>

      {/* 主体内容区 */}
      {tab === 'system' ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
          {!enableSystemNotifications ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-ink-3" role="status">
              <span className="text-sm font-medium text-ink-2">系统通知已关闭</span>
              <button
                type="button"
                className="inline-flex h-7 items-center rounded-chip border border-line-strong bg-surface-2 px-3 text-xs font-medium text-ink transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] active:enabled:scale-[0.97]"
                onClick={() => void setEnableSystemNotifications(true)}
              >
                开启
              </button>
            </div>
          ) : (
            <>
              {showAuthBar && (
                <button
                  type="button"
                  className="flex flex-none items-center justify-between gap-2 rounded-tile border border-line bg-surface-2/85 px-2.5 py-1.5 text-left text-2xs text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
                  onClick={() => openNotifySettings()}
                >
                  <span className="truncate">
                    {notifications.source === 'wpndb'
                      ? '系统通知同步未授权（只读）'
                      : '系统通知同步未授权'}
                  </span>
                  <span className="flex-none font-medium text-ink">去开启</span>
                </button>
              )}

              {notifications.items.length === 0 ? (
                <div className="flex flex-1 items-center justify-center" role="status">
                  <span className="text-sm font-medium text-ink-2">没有新通知</span>
                </div>
              ) : (
                <div
                  className="scroll-y flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5"
                  role="list"
                  aria-label="Windows 系统通知列表"
                >
                  {notifications.items.map((item) => {
                    const view = resolveNoticeView(item)
                    const timeLabel = formatRelativeTime(item.createdAt, tickNow)
                    return (
                      <div
                        key={`${item.id}-${item.createdAt}`}
                        role="listitem"
                        className="notif-card group relative flex cursor-pointer flex-col gap-0.5 rounded-tile px-2.5 py-2 pr-7"
                        onClick={() => void openNotifyItem(item.id)}
                      >
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <span className="truncate text-[11px] font-medium text-ink-3">
                            {view.appName}
                          </span>
                          {timeLabel && (
                            <span className="flex-none font-mono text-[10px] text-ink-3 tabular-nums">
                              {timeLabel}
                            </span>
                          )}
                        </div>
                        <div className="truncate text-xs font-semibold text-ink">
                          {formatNotificationTitle(view.title)}
                        </div>
                        {view.body && (
                          <div className="notif-line-clamp-2 text-[11px] leading-snug text-ink-2">
                            {view.body}
                          </div>
                        )}
                        <button
                          type="button"
                          className="notif-card-close absolute right-1.5 top-1.5 z-10 inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-3 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97] before:content-[''] before:absolute before:-inset-1"
                          aria-label={`清除通知：${view.title}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            void dismissNotifyItem(item.id)
                          }}
                        >
                          <Icon name="close" size={11} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="scroll-y flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
          {showOrcaAccounts && (
            <OrcaAccountCard
              open
              embedded
              collapsed={boardCollapsed}
              motionReduced={reducedMotion}
              pillTransition={pillTransition}
              actionTapPose={actionTapPose}
              accounts={displayedAccounts}
              refreshing={orcaRefreshing}
              switchingAccountId={switchingAccountId}
              error={orcaError}
              formatQuotaLine={formatOrcaCompactLine}
              onToggleCollapse={() => setBoardCollapsed((prev) => !prev)}
              onRefresh={() => void handleRefreshOrca()}
              onSwitchAccount={(acc) => void handleManualSwitchAccount(acc)}
            />
          )}

          {pendingPrompts.length > 0 && (
            <ApprovalPrompt
              embedded
              items={pendingPrompts}
              card={pendingPrompts[0]}
              count={pendingPrompts.length}
              busy={busyAnswering}
              onAnswer={onAnswerApproval}
              onFocusAgent={handleFocusPromptCard}
            />
          )}

          {feedItems.length > 0 ? (
            <div className="flex flex-col gap-1.5" role="list" aria-label="智能体任务完成与提醒列表">
              {feedItems.map((item) => {
                const badge = formatAgentSourceBadge(item.source)
                const timeLabel = formatRelativeTime(item.timestampMs, tickNow)
                return (
                  <div
                    key={item.id}
                    role="listitem"
                    className={`notif-card group relative flex cursor-pointer flex-col gap-1 rounded-tile px-2.5 py-2${item.unread ? ' is-unread' : ''}`}
                    onClick={() => void handleFocusFeed(item)}
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="flex-none rounded-chip border border-line bg-surface-3 px-1.5 py-[1px] text-[10px] font-medium text-ink-2">
                          {badge}
                        </span>
                        <span className="truncate text-xs font-semibold text-ink">
                          {item.projectName || item.workspaceName || badge}
                        </span>
                        {item.unread && (
                          <span className="h-1.5 w-1.5 flex-none rounded-full bg-danger" aria-hidden="true" />
                        )}
                      </div>
                      <div className="flex flex-none items-center gap-1">
                        {timeLabel && (
                          <span className="font-mono text-[10px] text-ink-3 tabular-nums">
                            {timeLabel}
                          </span>
                        )}
                        <button
                          type="button"
                          className="inline-flex h-5 items-center rounded-chip border border-line bg-surface-2 px-1.5 text-[10px] font-medium text-ink transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] active:enabled:scale-[0.97]"
                          aria-label={`唤出 ${badge}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleFocusFeed(item)
                          }}
                        >
                          唤出
                        </button>
                        <button
                          type="button"
                          className="notif-card-close relative inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-3 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97] before:content-[''] before:absolute before:-inset-y-1 before:-left-0.5 before:-right-2"
                          aria-label={`移除记录：${item.projectName}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void dismissFeedItem(item.id)
                          }}
                        >
                          <Icon name="close" size={11} />
                        </button>
                      </div>
                    </div>
                    <div className="notif-line-clamp-2 text-[11px] leading-snug text-ink-2">
                      {item.summary || item.title}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : pendingPrompts.length === 0 ? (
            <div className="flex min-h-[120px] flex-1 items-center justify-center" role="status">
              <span className="text-sm font-medium text-ink-2">暂无智能体通知</span>
            </div>
          ) : null}
        </div>
      )}
    </section>
  )
}
