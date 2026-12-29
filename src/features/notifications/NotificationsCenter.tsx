/**
 * 灵动岛「通知」中心主面板（固定 356px 内容高，零高度跳变）：
 * - 分段 1「系统通知」：Windows 11 双通道系统通知（WinRT 主通道 / wpndatabase.db 只读兜底）、勿扰设置直达、单条/全部清除与原应用唤起；
 * - 分段 2「智能体」：顶部可折叠 Orca 双账号看板（仅响应手动点击切号）+ 中部置顶待答提问/审批直答 + 统一任务完成动态列表与窗口唤出；
 * - 分段 3「微信与邮件」：微信消息待关注提醒卡片（打开微信/清除/开启监听）+ 邮件与验证码提醒列表（一键复制验证码/移除/清空）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { formatScrollDateGroup, ScrollGroupBubble } from '@/components/ScrollGroupBubble'
import SlidingTabs from '@/components/SlidingTabs'
import UiButton from '@/components/UiButton'
import {
  RbAgentCurveLoader,
  RbBellToggle,
  RbCodeSlots,
  RbGradualBlur,
  RbHoldButton,
  RbSpecularButton,
  type AgentLoaderState
} from '@/components/rb'
import { useElasticDelete } from '@/lib/useElasticDelete'
import ApprovalPrompt, { type ApprovalAnswerMeta } from '@/features/island/ApprovalPrompt'
import OrcaAccountCard from '@/features/island/components/OrcaAccountCard'
import type { ApprovalAnswer, ApprovalCard } from '@/features/island/useApprovals'
import { type MailNotice } from '@/features/mail/mail'
import { formatMailAccountBadge, resolveMailWebUrl } from '@/features/mail/mailFormat'
import { resolveDisplayedOrcaAccounts } from '@/features/settings/orcaAccountSelection'
import {
  copyIslandText,
  fetchOrcaAccountsSnapshot,
  focusAgentWindow,
  invokeHost,
  listenHost,
  refreshOrcaAccounts,
  selectOrcaAccount,
  type AgentFeedItem,
  type OrcaAccountItem,
  type OrcaAccountsSnapshot,
  type OrcaStatusSnapshot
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
  shouldShowAuthBanner,
  type NotificationsTab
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
  requestedTab?: NotificationsTab | null
  requestedTabSeq?: number
  pendingPrompts: ApprovalCard[]
  busyAnswering: boolean
  pillTransition: GsapTransitionSpec
  actionTapPose?: GsapPose
  mailNotices?: MailNotice[]
  orcaStatus?: OrcaStatusSnapshot
  onOpenWechat?: () => void | Promise<void>
  onMarkMailSeen?: (ids: string[]) => void
  onAnswerApproval: (id: string, decision: ApprovalAnswer, meta?: ApprovalAnswerMeta) => void
}

function formatOrcaCompactLine(acc: OrcaAccountItem): string {
  const g5 = formatQuotaBarPercent(acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent)
  const p5 = formatQuotaBarPercent(acc.quota.thirdPartyFiveHourPercent)
  return `G ${g5 !== null ? `${g5}%` : '--'} · 3p ${p5 !== null ? `${p5}%` : '--'}`
}

const SYS_CODE_CONTEXT_RE = /(验证码|校验码|动态码|安全码|口令|verification\s*code|one-time\s*code|\botp\b|passcode)/i
const SYS_CODE_DIGITS_RE = /(?<!\d)(\d{4,8})(?!\d)/

/** 仅在系统通知具备明确验证码语境词时提取 4–8 位数字验证码，避免误伤普通通知。 */
function extractSystemNoticeCode(title: string, body: string): string | null {
  const combined = `${title} ${body}`
  if (!SYS_CODE_CONTEXT_RE.test(combined)) return null
  const match = SYS_CODE_DIGITS_RE.exec(combined)
  return match ? match[1]! : null
}

const NOTIF_TAB_ORDER: readonly NotificationsTab[] = ['system', 'agent', 'messages']

export default function NotificationsCenter({
  active,
  requestedTab,
  requestedTabSeq = 0,
  pendingPrompts,
  busyAnswering,
  pillTransition,
  actionTapPose,
  mailNotices = [],
  orcaStatus,
  onOpenWechat,
  onMarkMailSeen,
  onAnswerApproval
}: NotificationsCenterProps) {
  const reducedMotion = useReducedMotion()
  const enableSystemNotifications = useHubStore((s) => s.ui.enableSystemNotifications !== false)
  const wechatEnabled = useHubStore((s) => Boolean(s.ui.wechatEnabled))
  const wechatAttention = useHubStore((s) => Boolean(s.ui.wechatAttention))
  const showOrcaAccounts = useHubStore((s) => s.ui.islandAppearance.showOrcaAccounts !== false)
  const trackedAccountIds = useHubStore((s) => s.ui.islandAppearance.orcaTrackedAccountIds)

  const notifications = useNotificationsStore((s) => s.notifications)
  const feedItems = useAgentFeedStore((s) => s.items)

  const [tab, setTab] = useState<NotificationsTab>(() =>
    resolveInitialNotificationsTab(pendingPrompts.length, requestedTab)
  )
  const [boardCollapsed, setBoardCollapsed] = useState(false)
  const [orcaSnapshot, setOrcaSnapshot] = useState<OrcaAccountsSnapshot | null>(null)
  const [orcaRefreshing, setOrcaRefreshing] = useState(false)
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(null)
  const [orcaError, setOrcaError] = useState('')
  const [tickNow, setTickNow] = useState(() => Date.now())
  const [mailBusy, setMailBusy] = useState(false)
  const [copiedMailId, setCopiedMailId] = useState<string | null>(null)
  const [copiedSysId, setCopiedSysId] = useState<number | null>(null)
  const [sysRailDragging, setSysRailDragging] = useState(false)
  const [agentRailDragging, setAgentRailDragging] = useState(false)
  const copiedMailTimerRef = useRef<number | null>(null)
  const copiedSysTimerRef = useRef<number | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const sysScrollRef = useRef<HTMLDivElement | null>(null)
  const agentScrollRef = useRef<HTMLDivElement | null>(null)
  const msgScrollRef = useRef<HTMLDivElement | null>(null)
  const onMarkMailSeenRef = useRef(onMarkMailSeen)
  onMarkMailSeenRef.current = onMarkMailSeen
  const tabDir = useDirectionalTabDir(tab, NOTIF_TAB_ORDER)

  useDirectionalStagger(bodyRef, {
    activeKey: tab,
    dir: tabDir,
    reducedMotion,
    animateOnMount: true,
    replayWhenReady: true
  })

  useEffect(() => {
    return () => {
      if (copiedMailTimerRef.current !== null) {
        window.clearTimeout(copiedMailTimerRef.current)
        copiedMailTimerRef.current = null
      }
      if (copiedSysTimerRef.current !== null) {
        window.clearTimeout(copiedSysTimerRef.current)
        copiedSysTimerRef.current = null
      }
    }
  }, [])

  // 打开微信与邮件子页签时，将当前邮件标为已阅并清除邮件脉冲
  useEffect(() => {
    if (!active || tab !== 'messages') return
    if (mailNotices.length > 0) {
      onMarkMailSeenRef.current?.(mailNotices.map((item) => item.id))
    }
  }, [active, tab, mailNotices])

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

  const handleMailAction = useCallback(async (id: string, action: 'copy-code' | 'dismiss') => {
    if (mailBusy) return
    setMailBusy(true)
    try {
      await invokeHost('mail_action', { id, action })
      if (action === 'copy-code') {
        setCopiedMailId(id)
        if (copiedMailTimerRef.current !== null) {
          window.clearTimeout(copiedMailTimerRef.current)
        }
        copiedMailTimerRef.current = window.setTimeout(() => {
          setCopiedMailId(null)
          copiedMailTimerRef.current = null
        }, 2200)
      }
    } catch (err) {
      pushToast(String(err), 'error')
    } finally {
      setMailBusy(false)
    }
  }, [mailBusy])

  const handleClearMessages = useCallback(async () => {
    if (mailBusy) return
    setMailBusy(true)
    try {
      const tasks: Promise<unknown>[] = []
      if (wechatAttention) {
        tasks.push(invokeHost('clear_wechat_attention'))
      }
      for (const item of mailNotices) {
        tasks.push(invokeHost('mail_action', { id: item.id, action: 'dismiss' }))
      }
      if (mailNotices.length > 0) {
        onMarkMailSeenRef.current?.(mailNotices.map((item) => item.id))
      }
      await Promise.allSettled(tasks)
    } catch (err) {
      pushToast(String(err), 'error')
    } finally {
      setMailBusy(false)
    }
  }, [mailBusy, wechatAttention, mailNotices])

  const handleToggleWechat = useCallback(async () => {
    try {
      await invokeHost('set_wechat_enabled', { enabled: !wechatEnabled })
    } catch (err) {
      pushToast(String(err), 'error')
    }
  }, [wechatEnabled])

  const handleCopySysCode = useCallback(async (id: number, code: string) => {
    try {
      await copyIslandText(code)
      setCopiedSysId(id)
      if (copiedSysTimerRef.current !== null) window.clearTimeout(copiedSysTimerRef.current)
      copiedSysTimerRef.current = window.setTimeout(() => {
        setCopiedSysId(null)
        copiedSysTimerRef.current = null
      }, 2200)
    } catch (err) {
      pushToast(String(err), 'error')
    }
  }, [])

  const handleOpenMailInBrowser = useCallback(async (item: MailNotice) => {
    const url = resolveMailWebUrl(item)
    try {
      await invokeHost('open_external_url', { url })
    } catch (err) {
      pushToast(String(err), 'error')
    }
  }, [])

  const sysElasticDelete = useElasticDelete(
    sysScrollRef,
    '[data-delete-id]',
    reducedMotion,
    `sys:${notifications.items.length}`
  )
  const agentElasticDelete = useElasticDelete(
    agentScrollRef,
    '[data-delete-id]',
    reducedMotion,
    `agent:${feedItems.length}`
  )
  const mailElasticDelete = useElasticDelete(
    msgScrollRef,
    '[data-delete-id]',
    reducedMotion,
    `mail:${mailNotices.length}`
  )

  const agentCurveState: AgentLoaderState = useMemo(() => {
    if (orcaError) return 'error'
    if (busyAnswering || pendingPrompts.length > 0) return 'waiting'
    if (orcaRefreshing) return 'thinking'
    if (orcaStatus?.enabled && orcaStatus.running) {
      if (orcaStatus.phase === 'blocked') return 'error'
      if (orcaStatus.phase === 'waiting') return 'waiting'
      if (orcaStatus.phase === 'working') return 'working'
    }
    if (feedItems.some((it) => it.unread && it.phase === 'done')) return 'done'
    return 'idle'
  }, [orcaError, busyAnswering, pendingPrompts.length, orcaRefreshing, orcaStatus, feedItems])

  const agentCurveLabel = useMemo(() => {
    if (orcaError) return `Orca 连接异常：${orcaError}`
    if (pendingPrompts.length > 0) return `等待确认（${pendingPrompts.length} 项）`
    if (busyAnswering) return '正在提交答复…'
    if (orcaRefreshing) return '正在同步 Orca 状态…'
    if (orcaStatus?.enabled && orcaStatus.running && orcaStatus.label) return orcaStatus.label
    if (agentCurveState === 'done') return '最近任务已完成'
    return '智能体空闲'
  }, [orcaError, pendingPrompts.length, busyAnswering, orcaRefreshing, orcaStatus, agentCurveState])

  const unreadFeedCount = useMemo(() => countUnreadAgentFeed(feedItems), [feedItems])
  const agentBadgeCount = pendingPrompts.length + unreadFeedCount
  const sysBadgeCount = enableSystemNotifications ? notifications.items.length : 0
  const messagesBadgeCount = (wechatAttention ? 1 : 0) + mailNotices.length
  const showAuthBar = enableSystemNotifications && shouldShowAuthBanner(notifications)

  return (
    <section
      data-dhl-part="notifications-panel"
      className="notifications-center flex flex-1 h-full min-h-0 flex-col gap-2 overflow-hidden text-ink"
      aria-label="通知中心"
    >
      {/* 顶部栏：左侧无框纯字页签 + 右侧静默动词动作（统一 28px 高） */}
      <header data-fx-fixed="true" className="dhl-page-toolbar flex-none justify-between gap-2 min-w-0">
        <SlidingTabs
          activeKey={tab}
          ariaLabel="通知来源切换"
          className="notif-tabs gap-2.5"
          measureKey={`${sysBadgeCount}:${agentBadgeCount}:${messagesBadgeCount}`}
        >
          <button
            type="button"
            role="tab"
            data-dhl-part="tab-item"
            data-active={tab === 'system' ? 'true' : 'false'}
            aria-selected={tab === 'system'}
            className={`notif-seg-btn dhl-tab-text${tab === 'system' ? ' is-active is-on' : ''}`}
            onClick={() => setTab('system')}
          >
            <span>系统通知</span>
            {sysBadgeCount > 0 && (
              <span className="dhl-tab-count">
                {sysBadgeCount > 99 ? '99+' : sysBadgeCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            data-dhl-part="tab-item"
            data-active={tab === 'agent' ? 'true' : 'false'}
            aria-selected={tab === 'agent'}
            className={`notif-seg-btn dhl-tab-text${tab === 'agent' ? ' is-active is-on' : ''}`}
            onClick={() => setTab('agent')}
          >
            <span>智能体</span>
            {agentBadgeCount > 0 && (
              <span
                className={
                  pendingPrompts.length > 0
                    ? 'inline-flex min-w-[18px] items-center justify-center rounded-pill bg-[var(--danger-solid)] px-1 font-mono text-meta font-medium text-[var(--danger-solid-text)] tabular-nums'
                    : 'dhl-tab-count'
                }
              >
                {agentBadgeCount > 99 ? '99+' : agentBadgeCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            data-dhl-part="tab-item"
            data-active={tab === 'messages' ? 'true' : 'false'}
            aria-selected={tab === 'messages'}
            className={`notif-seg-btn dhl-tab-text${tab === 'messages' ? ' is-active is-on' : ''}`}
            onClick={() => setTab('messages')}
          >
            <span>微信与邮件</span>
            {messagesBadgeCount > 0 && (
              <span
                className={
                  wechatAttention
                    ? 'inline-flex min-w-[18px] items-center justify-center rounded-pill bg-warning-weak px-1 font-mono text-meta font-medium text-ink tabular-nums'
                    : 'dhl-tab-count'
                }
              >
                {messagesBadgeCount > 99 ? '99+' : messagesBadgeCount}
              </span>
            )}
          </button>
        </SlidingTabs>

        <div className="flex flex-none items-center gap-0.5">
          {tab === 'system' ? (
            <>
              <RbBellToggle
                compact
                pressed={notifications.dnd}
                className="notif-dnd-btn dhl-btn-verb-md w-7 px-0"
                title={notifications.dnd ? '系统勿扰已开启，打开勿扰设置' : '打开系统勿扰设置'}
                ariaLabel={notifications.dnd ? '系统勿扰已开启，打开勿扰设置' : '打开系统勿扰设置'}
                onChange={() => openSysDndSettings()}
              />
              <RbHoldButton
                holdDurationMs={700}
                variant="verb-danger"
                size="md"
                stopPropagation
                disabled={!enableSystemNotifications || notifications.items.length === 0}
                ariaLabel="长按清空系统通知"
                onHold={() => void clearAllNotifyItems()}
              >
                清空
              </RbHoldButton>
            </>
          ) : tab === 'agent' ? (
            <>
              <button
                type="button"
                className="dhl-btn-verb dhl-btn-verb-md px-1.5"
                disabled={unreadFeedCount === 0}
                onClick={() => void markAllFeedRead()}
              >
                全部已读
              </button>
              <RbHoldButton
                holdDurationMs={700}
                variant="verb-danger"
                size="md"
                stopPropagation
                disabled={feedItems.length === 0}
                ariaLabel="长按清空智能体通知"
                onHold={() => void clearAllFeed()}
              >
                清空
              </RbHoldButton>
            </>
          ) : (
            <div className="flex items-center gap-0.5">
              <RbBellToggle
                compact={false}
                pressed={wechatEnabled}
                offLabel="微信已关"
                onLabel="微信已开"
                className={`notif-wechat-btn dhl-btn-verb-md px-1.5${
                  wechatEnabled ? ' is-on text-ink' : ' text-ink-2'
                }`}
                ariaLabel={wechatEnabled ? '微信提醒已开启，点击关闭' : '微信提醒已关闭，点击开启'}
                onChange={() => void handleToggleWechat()}
              />
              <RbHoldButton
                holdDurationMs={700}
                variant="verb-danger"
                size="md"
                stopPropagation
                disabled={mailBusy || (!wechatAttention && mailNotices.length === 0)}
                ariaLabel="长按清空微信与邮件提醒"
                onHold={() => void handleClearMessages()}
              >
                清空
              </RbHoldButton>
            </div>
          )}
        </div>
      </header>

      {/* 主体内容区（翻页视角逐行 85ms 错峰滑入） */}
      <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {tab === 'system' ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
          {!enableSystemNotifications ? (
            <div data-fx-row="item" className="flex flex-1 flex-col items-center justify-center gap-2 text-ink-3" role="status">
              <span className="text-body font-medium text-ink-2">系统通知已关闭</span>
              <RbSpecularButton
                variant="primary"
                size="md"
                onClick={() => void setEnableSystemNotifications(true)}
              >
                开启
              </RbSpecularButton>
            </div>
          ) : (
            <>
              {showAuthBar && (
                <button
                  type="button"
                  data-fx-row="item"
                  className="dhl-live-strip w-full cursor-pointer border-x-0 border-t-0 bg-transparent px-1 text-left text-ctrl text-ink-2 transition-colors hover:text-ink"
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
                <div data-fx-row="item" className="flex flex-1 items-center justify-center" role="status">
                  <span className="text-body font-medium text-ink-2">没有新通知</span>
                </div>
              ) : (
                <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                <div
                  ref={sysScrollRef}
                  className="scroll-y dhl-overlay-scroll-hide flex min-h-0 flex-1 flex-col gap-0 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] pr-3.5"
                  role="list"
                  aria-label="Windows 系统通知列表"
                >
                  {notifications.items.map((item) => {
                    const view = resolveNoticeView(item)
                    const timeLabel = formatRelativeTime(item.createdAt, tickNow)
                    const sysCode = extractSystemNoticeCode(view.title, view.body)
                    const sysKey = `sys-${item.id}-${item.createdAt}`
                    return (
                      <div
                        key={`${item.id}-${item.createdAt}`}
                        data-fx-row="item"
                        data-delete-id={sysKey}
                        data-scroll-group={formatScrollDateGroup(item.createdAt, tickNow)}
                        data-dhl-part="notification-card"
                        role="listitem"
                        className={`notif-row dhl-row-flat group relative flex cursor-pointer flex-col gap-0.5 px-2 py-2 pr-8${
                          sysElasticDelete.isDeleting(sysKey) ? ' dhl-row-deleting' : ''
                        }`}
                        onClick={() => void openNotifyItem(item.id)}
                      >
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <span className="truncate text-meta font-medium text-ink-2">
                            {view.appName}
                          </span>
                          {timeLabel && (
                            <span className="flex-none font-mono text-meta text-ink-3 tabular-nums">
                              {timeLabel}
                            </span>
                          )}
                        </div>
                        <div className="truncate text-body font-medium text-ink">
                          {formatNotificationTitle(view.title)}
                        </div>
                        {view.body && (
                          <div className="notif-line-clamp-2 text-ctrl leading-snug text-ink-2">
                            {view.body}
                          </div>
                        )}
                        {sysCode && (
                          <div className="mt-1">
                            <RbCodeSlots
                              code={sysCode}
                              copied={copiedSysId === item.id}
                              onCopy={() => void handleCopySysCode(item.id, sysCode)}
                            />
                          </div>
                        )}
                        <div className="dhl-row-hover-actions absolute right-1 top-1.5 z-10">
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={`清除通知：${view.title}`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              const sysKey = `sys-${item.id}-${item.createdAt}`
                              void sysElasticDelete.runElasticDelete(sysKey, () => dismissNotifyItem(item.id))
                            }}
                          >
                            <Icon name="close" size={12} />
                          </UiButton>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <OverlayScrollbarRail
                  scrollRef={sysScrollRef}
                  onDragStateChange={setSysRailDragging}
                />
                {notifications.items.length > 3 && (
                  <ScrollGroupBubble
                    scrollRef={sysScrollRef}
                    dragging={sysRailDragging}
                    hideDelayMs={550}
                    reducedMotion={reducedMotion}
                  />
                )}
                </div>
              )}
            </>
          )}
        </div>
      ) : tab === 'agent' ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div ref={agentScrollRef} className="scroll-y dhl-overlay-scroll-hide flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] pr-3.5">
          {/* Orca 智能体单色数学曲线实时状态行（空闲/完成后零 rAF） */}
          <div
            data-fx-row="item"
            className="flex flex-none items-center justify-between gap-2 rounded-control border border-line bg-[var(--well-bg)] px-2.5 py-1.5"
            role="status"
            aria-live="polite"
          >
            <div className="flex min-w-0 items-center gap-2">
              <RbAgentCurveLoader
                state={agentCurveState}
                size={18}
                tone={agentCurveState === 'working' ? 'accent' : 'ink'}
                label={agentCurveLabel}
              />
              <span className="truncate text-ctrl font-medium text-ink">
                {agentCurveLabel}
              </span>
            </div>
            {orcaStatus?.enabled && orcaStatus.running && orcaStatus.workingCount > 0 ? (
              <span className="flex-none font-mono text-meta text-ink-3 tabular-nums">
                {orcaStatus.workingCount} 项并行
              </span>
            ) : null}
          </div>

          {showOrcaAccounts && (
            <div data-fx-row="item" className="flex-none">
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
            </div>
          )}

          {pendingPrompts.length > 0 && (
            <div data-fx-row="item" className="flex-none">
            <ApprovalPrompt
              embedded
              items={pendingPrompts}
              card={pendingPrompts[0]}
              count={pendingPrompts.length}
              busy={busyAnswering}
              onAnswer={onAnswerApproval}
              onFocusAgent={handleFocusPromptCard}
            />
            </div>
          )}

          {feedItems.length > 0 ? (
            <div className="flex flex-col gap-0" role="list" aria-label="智能体任务完成与提醒列表">
              {feedItems.map((item) => {
                const badge = formatAgentSourceBadge(item.source)
                const timeLabel = formatRelativeTime(item.timestampMs, tickNow)
                return (
                  <div
                    key={item.id}
                    data-fx-row="item"
                    data-delete-id={item.id}
                    data-scroll-group={formatScrollDateGroup(item.timestampMs, tickNow)}
                    role="listitem"
                    className={`notif-row dhl-row-flat dhl-row-swap-on-hover group relative flex cursor-pointer flex-col gap-1 px-2 py-2${item.unread ? ' is-unread' : ''}${agentElasticDelete.isDeleting(item.id) ? ' dhl-row-deleting' : ''}`}
                    data-dhl-part="notification-card"
                    onClick={() => void handleFocusFeed(item)}
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="flex-none rounded-badge border border-line bg-surface-3 px-1.5 py-[1px] text-meta font-medium text-ink-2">
                          {badge}
                        </span>
                        <span className="truncate text-body font-medium text-ink">
                          {item.projectName || item.workspaceName || badge}
                        </span>
                        {item.unread && (
                          <span className="h-1.5 w-1.5 flex-none rounded-full bg-danger" aria-hidden="true" />
                        )}
                      </div>
                      <div className="relative flex flex-none items-center justify-end gap-1 min-w-[68px]">
                        {timeLabel && (
                          <span className="dhl-row-rest-meta font-mono text-meta text-ink-3 tabular-nums transition-opacity duration-[var(--dur-fast)]">
                            {timeLabel}
                          </span>
                        )}
                        <div className="dhl-row-hover-actions absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                          <button
                            type="button"
                            className="dhl-btn-verb px-1.5"
                            aria-label={`唤出 ${badge}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleFocusFeed(item)
                            }}
                          >
                            唤出
                          </button>
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={`移除记录：${item.projectName}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              void agentElasticDelete.runElasticDelete(item.id, () => dismissFeedItem(item.id))
                            }}
                          >
                            <Icon name="close" size={12} />
                          </UiButton>
                        </div>
                      </div>
                    </div>
                    <div className="notif-line-clamp-2 text-ctrl leading-snug text-ink-2">
                      {item.summary || item.title}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : pendingPrompts.length === 0 ? (
            <div data-fx-row="item" className="flex min-h-[120px] flex-1 items-center justify-center" role="status">
              <span className="text-sm font-medium text-ink-2">暂无智能体通知</span>
            </div>
          ) : null}
        </div>
        <OverlayScrollbarRail
          scrollRef={agentScrollRef}
          onDragStateChange={setAgentRailDragging}
        />
        {feedItems.length > 3 && (
          <ScrollGroupBubble
            scrollRef={agentScrollRef}
            dragging={agentRailDragging}
            hideDelayMs={550}
            reducedMotion={reducedMotion}
          />
        )}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div ref={msgScrollRef} className="scroll-y dhl-overlay-scroll-hide flex min-h-0 flex-1 flex-col gap-1.5 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] pr-3.5">
          {/* 仅在微信有新提醒时展示极简来信卡片；平时开关状态由顶栏亮标 icon 表达 */}
          {wechatAttention ? (
            <div
              data-fx-row="item"
              data-dhl-part="notification-card"
              className="notif-card is-unread flex flex-none items-center justify-between gap-2 rounded-card px-3 py-2"
              role="status"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-inner border border-success/35 bg-success-weak text-success"
                  aria-hidden="true"
                >
                  <Icon name="wechat" size={14} stroke={1.75} />
                </span>
                <span className="truncate text-body font-medium text-ink">
                  微信有新提醒
                </span>
                <span className="h-1.5 w-1.5 flex-none rounded-full bg-warning" aria-hidden="true" />
              </div>
              <div className="flex flex-none items-center gap-1">
                <UiButton
                  variant="secondary"
                  size="sm"
                  onClick={() => void onOpenWechat?.()}
                >
                  打开微信
                </UiButton>
                <UiButton
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void invokeHost('clear_wechat_attention')
                  }}
                >
                  清除
                </UiButton>
              </div>
            </div>
          ) : null}

          {/* 邮件与验证码提醒列表：点击卡片在默认浏览器直达对应账号邮箱 */}
          {mailNotices.length === 0 ? (
            <div data-fx-row="item" className="flex min-h-[140px] flex-1 flex-col items-center justify-center gap-1.5 text-ink-3" role="status">
              <Icon name="mail" size={18} className="opacity-65" />
              <span className="text-body font-medium text-ink-2">暂无邮件提醒</span>
            </div>
          ) : (
            <div className="flex flex-col gap-1" role="list" aria-label="邮件与验证码提醒列表">
              {mailNotices.map((item) => {
                const codeCopied = copiedMailId === item.id
                const badge = formatMailAccountBadge(item)
                const hasCode = Boolean(item.code)
                return (
                  <article
                    key={item.id}
                    data-fx-row="item"
                    data-delete-id={item.id}
                    role="listitem"
                    tabIndex={0}
                    aria-label={`${item.subject || '无主题邮件'}，来源 ${badge.accountLabel}，点击用默认浏览器查看`}
                    className={[
                      hasCode
                        ? 'notif-card group relative flex min-w-0 cursor-pointer flex-col gap-1 rounded-card px-3 py-2 pr-8 [overflow-wrap:anywhere]'
                        : 'notif-row dhl-row-flat group relative flex min-w-0 cursor-pointer flex-col gap-1 px-2 py-2 pr-8 [overflow-wrap:anywhere]',
                      mailElasticDelete.isDeleting(item.id) ? 'dhl-row-deleting' : ''
                    ].filter(Boolean).join(' ')}
                    onClick={() => void handleOpenMailInBrowser(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        void handleOpenMailInBrowser(item)
                      }
                    }}
                  >
                    <div className="flex min-w-0 items-center justify-between gap-1.5">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <Icon name="mail" size={13} className="flex-none text-ink-2" />
                        <span className="truncate text-body font-medium text-ink">
                          {item.subject || '无主题邮件'}
                        </span>
                        <Icon
                          name="external"
                          size={10}
                          className="flex-none text-ink-3 opacity-60 transition-opacity group-hover:opacity-100"
                        />
                      </div>
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-meta leading-snug text-ink-2">
                      <span
                        className={`mail-account-badge inline-flex max-w-full items-center gap-1 rounded-pill border px-1.5 py-[1px] font-mono text-meta font-medium ${
                          badge.isGmail ? 'is-gmail' : 'is-qq'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 flex-none rounded-full ${
                            badge.isGmail ? 'bg-accent' : 'bg-ink-3'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{badge.accountLabel}</span>
                      </span>
                      <span className="min-w-0 truncate text-ink-2">
                        {item.sender || '未知发件人'}
                      </span>
                    </div>
                    {item.code && (
                      <div className="mt-0.5 self-start">
                        <RbCodeSlots
                          code={item.code}
                          copied={codeCopied}
                          disabled={mailBusy}
                          onCopy={() => void handleMailAction(item.id, 'copy-code')}
                        />
                      </div>
                    )}
                    <div className={hasCode ? 'absolute right-1.5 top-1.5 z-10' : 'dhl-row-hover-actions absolute right-1 top-1.5 z-10'}>
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        disabled={mailBusy}
                        className={hasCode ? 'notif-card-close' : undefined}
                        aria-label={`移除提醒：${item.subject || '无主题邮件'}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void mailElasticDelete.runElasticDelete(item.id, () =>
                            handleMailAction(item.id, 'dismiss')
                          )
                        }}
                      >
                        <Icon name="close" size={12} />
                      </UiButton>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
        <OverlayScrollbarRail scrollRef={msgScrollRef} />
        </div>
      )}
      <RbGradualBlur
        scrollRef={
          tab === 'system'
            ? sysScrollRef
            : tab === 'agent'
              ? agentScrollRef
              : msgScrollRef
        }
      />
      </div>
    </section>
  )
}
