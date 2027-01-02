/**
 * 灵动岛「通知」中心主面板（固定 356px 内容高，零高度跳变），三段都按安静列表（src/components/quiet）呈现：
 * - 分段 1「系统通知」：Windows 11 双通道系统通知（WinRT 主通道 / wpndatabase.db 只读兜底）、勿扰设置直达、单条/全部清除与原应用唤起；
 *   有验证码语境的通知行尾主动作改为「复制」；分栏预览侧板展示全文、验证码与来源字段。
 * - 分段 2「智能体」：状态行 + Orca 双账号安静行（仅响应手动点击切号）+ 置顶待答提问/审批块 + 任务完成动态行与窗口唤出；预览用覆盖式侧板。
 * - 分段 3「微信与邮件」：微信提醒行（打开微信/清除）+ 邮件与验证码行（打开浏览器 / 复制验证码 / 移除 / 清空）。
 * 页头：页签靠左，本页「···」靠右（勿扰 / 已读 / 微信开关 / 清空）；行悬停只露一个主动作 + 行内「···」。
 * 键盘：↑↓ 选中、Enter 主动作、空格开合预览、Esc 先收预览再交还灵动岛。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import type { IconName } from '@/components/icon-data'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { formatScrollDateGroup, ScrollGroupBubble } from '@/components/ScrollGroupBubble'
import SlidingTabs from '@/components/SlidingTabs'
import { QuietCardStackArt, QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import {
  QuietRow,
  QuietRowButton,
  QuietRowGlyph,
  QuietRowMono,
  QuietRowSub,
  QuietRowSubEm,
  QuietRowTitle
} from '@/components/quiet/QuietRow'
import type { QuietMenuItem } from '@/components/quiet/types'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import { RbAgentCurveLoader, RbGradualBlur, type AgentLoaderState } from '@/components/rb'
import '@/components/quiet/quiet-calm.css'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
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
  type NotificationItem,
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
  type NoticeView,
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
import { NotificationPreview, type NotificationPreviewSubject } from './NotificationPreview'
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

/** 验证码分两段显示（6 位 → 3 + 3）；不足 6 位整段显示。字号与同行标题一致。 */
function splitCode(code: string): string[] {
  const clean = code.trim()
  if (clean.length < 6) return [clean]
  const half = Math.ceil(clean.length / 2)
  return [clean.slice(0, half), clean.slice(half)]
}

function OtpDigits({ code }: { code: string }) {
  return (
    <div className="notif-otp" aria-label={code}>
      {splitCode(code).map((part, i) => (
        <span key={i}>{part}</span>
      ))}
    </div>
  )
}

/** 应用首字母徽标底色：在主题分类微色里按名称稳定挑一个。 */
const MONO_TINTS = ['teal', 'amber', 'violet', 'sky', 'coral', 'emerald', 'cyan'] as const

function monoHue(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return `var(--tint-${MONO_TINTS[h % MONO_TINTS.length]})`
}

const SOURCE_HUE: Record<string, string> = {
  Orca: 'var(--tint-violet)',
  DSH: 'var(--tint-teal)',
  Codex: 'var(--tint-sky)'
}

function firstLetter(text: string): string {
  const ch = Array.from(text.trim())[0] ?? '?'
  return ch.toUpperCase()
}

const NOTIF_TAB_ORDER: readonly NotificationsTab[] = ['system', 'agent', 'messages']

type SysRow =
  | { kind: 'auth' }
  | { kind: 'sys'; item: NotificationItem; view: NoticeView; code: string | null; key: string }
type AgentRow = { kind: 'orca'; acc: OrcaAccountItem } | { kind: 'feed'; item: AgentFeedItem }
type MsgRow = { kind: 'wechat' } | { kind: 'mail'; item: MailNotice }

interface SysRowItemProps {
  row: Extract<SysRow, { kind: 'sys' }>
  index: number
  selected: boolean
  compact: boolean
  stackedTrail: boolean
  previewOpen: boolean
  copied: boolean
  deleting: boolean
  tickNow: number
  onActivateRow: (index: number, row: Extract<SysRow, { kind: 'sys' }>) => void
  onTogglePreview: (index: number) => void
  onPreviewFromMenu: (index: number) => void
  onOpenOrigin: (id: number) => void
  onDismiss: (key: string, id: number) => void
}

const SysNotifRow = memo(function SysNotifRow({
  row,
  index,
  selected,
  compact,
  stackedTrail,
  previewOpen,
  copied,
  deleting,
  tickNow,
  onActivateRow,
  onTogglePreview,
  onPreviewFromMenu,
  onOpenOrigin,
  onDismiss
}: SysRowItemProps) {
  const { item, view, code, key } = row
  const timeLabel = formatRelativeTime(item.createdAt, tickNow)
  const title = formatNotificationTitle(view.title)
  const primary = code ? '复制' : '打开'

  const menuItems = useMemo<QuietMenuItem[]>(() => {
    const list: QuietMenuItem[] = [
      {
        type: 'action',
        id: 'preview',
        label: previewOpen ? '收起预览' : '预览',
        icon: 'eye',
        onSelect: () => onPreviewFromMenu(index)
      }
    ]
    if (code) {
      list.push({
        type: 'action',
        id: 'open',
        label: '打开原应用',
        icon: 'external',
        onSelect: () => onOpenOrigin(item.id)
      })
    }
    list.push(
      { type: 'separator', id: 'sep-danger' },
      {
        type: 'action',
        id: 'dismiss',
        label: '清除',
        icon: 'trash',
        danger: true,
        onSelect: () => onDismiss(key, item.id)
      }
    )
    return list
  }, [previewOpen, code, item.id, key, index, onPreviewFromMenu, onOpenOrigin, onDismiss])

  const handleActivate = useCallback(() => {
    onActivateRow(index, row)
  }, [onActivateRow, index, row])

  const handleTogglePreview = useCallback(() => {
    onTogglePreview(index)
  }, [onTogglePreview, index])

  return (
    <QuietRow
      index={index}
      selected={selected}
      compact={compact}
      stackedTrail={stackedTrail}
      previewInMenu
      size="regular"
      lead={code ? <QuietRowGlyph icon="shield" /> : <QuietRowMono letter={firstLetter(view.appName)} hue={monoHue(view.appName)} />}
      main={
        code ? (
          <>
            <OtpDigits code={code} />
            <QuietRowSub>{`${view.appName} · ${title}`}</QuietRowSub>
          </>
        ) : (
          <>
            <QuietRowTitle>{title}</QuietRowTitle>
            <QuietRowSub>
              <QuietRowSubEm>{view.appName}</QuietRowSubEm>
              {view.body ? ` · ${view.body}` : ''}
            </QuietRowSub>
          </>
        )
      }
      meta={timeLabel || undefined}
      primaryLabel={primary}
      justDone={copied}
      doneLabel="已复制"
      onActivate={handleActivate}
      onTogglePreview={handleTogglePreview}
      previewOpen={previewOpen}
      actions={
        <QuietRowButton
          className="calm-primary"
          done={copied}
          aria-label={code ? `复制验证码 ${code}` : `打开通知：${title}`}
          onClick={(e) => {
            e.stopPropagation()
            onActivateRow(index, row)
          }}
        >
          {copied ? '已复制' : primary}
        </QuietRowButton>
      }
      menuSlot={<QuietMoreMenu variant="row" ariaLabel={`${title} 更多操作`} items={menuItems} />}
      ariaLabel={`${view.appName}：${title}${code ? `，验证码 ${code}` : ''}`}
      className={deleting ? 'notif-row dhl-row-deleting' : 'notif-row'}
      dataAttrs={{
        'data-dhl-part': 'notification-card',
        'data-delete-id': key,
        'data-scroll-group': formatScrollDateGroup(item.createdAt, tickNow),
        'data-fx-row': 'item',
        'data-notif-kind': code ? 'code' : 'system'
      }}
    />
  )
})

interface AgentFeedRowProps {
  item: AgentFeedItem
  index: number
  selected: boolean
  previewOpen: boolean
  deleting: boolean
  tickNow: number
  onActivateFeed: (index: number, item: AgentFeedItem) => void
  onTogglePreview: (index: number) => void
  onPreviewFromMenu: (index: number) => void
  onDismissFeed: (id: string) => void
}

const AgentFeedRow = memo(function AgentFeedRow({
  item,
  index,
  selected,
  previewOpen,
  deleting,
  tickNow,
  onActivateFeed,
  onTogglePreview,
  onPreviewFromMenu,
  onDismissFeed
}: AgentFeedRowProps) {
  const badge = formatAgentSourceBadge(item.source)
  const timeLabel = formatRelativeTime(item.timestampMs, tickNow)
  const name = item.projectName || item.workspaceName || badge

  const menuItems = useMemo<QuietMenuItem[]>(
    () => [
      {
        type: 'action',
        id: 'preview',
        label: previewOpen ? '收起预览' : '预览',
        icon: 'eye',
        onSelect: () => onPreviewFromMenu(index)
      },
      { type: 'separator', id: 'sep-danger' },
      {
        type: 'action',
        id: 'dismiss',
        label: '移除',
        icon: 'trash',
        danger: true,
        onSelect: () => onDismissFeed(item.id)
      }
    ],
    [previewOpen, index, item.id, onPreviewFromMenu, onDismissFeed]
  )

  const handleActivate = useCallback(() => {
    onActivateFeed(index, item)
  }, [onActivateFeed, index, item])

  const handleTogglePreview = useCallback(() => {
    onTogglePreview(index)
  }, [onTogglePreview, index])

  return (
    <QuietRow
      index={index}
      selected={selected}
      stackedTrail
      previewInMenu
      lead={<QuietRowMono letter={badge.slice(0, 1)} hue={SOURCE_HUE[badge]} />}
      main={
        <>
          <QuietRowTitle
            trailing={item.unread ? <span className="notif-dot" role="img" aria-label="未读" /> : undefined}
          >
            {name}
          </QuietRowTitle>
          <QuietRowSub>
            <QuietRowSubEm>{badge}</QuietRowSubEm>
            {` · ${item.summary || item.title}`}
          </QuietRowSub>
        </>
      }
      meta={timeLabel || undefined}
      primaryLabel="唤出"
      onActivate={handleActivate}
      onTogglePreview={handleTogglePreview}
      previewOpen={previewOpen}
      actions={
        <QuietRowButton
          className="calm-primary"
          aria-label={`唤出 ${name}`}
          onClick={(e) => {
            e.stopPropagation()
            onActivateFeed(index, item)
          }}
        >
          唤出
        </QuietRowButton>
      }
      menuSlot={<QuietMoreMenu variant="row" ariaLabel={`${name} 更多操作`} items={menuItems} />}
      ariaLabel={`${badge} ${name}：${item.summary || item.title}${item.unread ? '（未读）' : ''}`}
      className={['notif-row', item.unread ? 'is-unread' : '', deleting ? 'dhl-row-deleting' : '']
        .filter(Boolean)
        .join(' ')}
      dataAttrs={{
        'data-dhl-part': 'notification-card',
        'data-delete-id': item.id,
        'data-scroll-group': formatScrollDateGroup(item.timestampMs, tickNow),
        'data-fx-row': 'item',
        'data-notif-kind': 'feed',
        'data-unread': item.unread ? 'true' : undefined
      }}
    />
  )
})

interface MailMsgRowProps {
  row: Extract<MsgRow, { kind: 'mail' }>
  index: number
  selected: boolean
  compact: boolean
  stackedTrail: boolean
  previewOpen: boolean
  copied: boolean
  mailBusy: boolean
  deleting: boolean
  onActivateMail: (index: number, row: Extract<MsgRow, { kind: 'mail' }>) => void
  onTogglePreview: (index: number) => void
  onPreviewFromMenu: (index: number) => void
  onOpenBrowser: (item: MailNotice) => void
  onDismissMail: (id: string) => void
}

const MailMsgRow = memo(function MailMsgRow({
  row,
  index,
  selected,
  compact,
  stackedTrail,
  previewOpen,
  copied,
  mailBusy,
  deleting,
  onActivateMail,
  onTogglePreview,
  onPreviewFromMenu,
  onOpenBrowser,
  onDismissMail
}: MailMsgRowProps) {
  const { item } = row
  const badge = formatMailAccountBadge(item)
  const subject = item.subject || '无主题邮件'
  const hasCode = Boolean(item.code)
  const primary = hasCode ? '复制' : '打开'

  const menuItems = useMemo<QuietMenuItem[]>(() => {
    const list: QuietMenuItem[] = [
      {
        type: 'action',
        id: 'preview',
        label: previewOpen ? '收起预览' : '预览',
        icon: 'eye',
        onSelect: () => onPreviewFromMenu(index)
      }
    ]
    if (hasCode) {
      list.push({
        type: 'action',
        id: 'open',
        label: '在浏览器打开',
        icon: 'external',
        onSelect: () => onOpenBrowser(item)
      })
    }
    list.push(
      { type: 'separator', id: 'sep-danger' },
      {
        type: 'action',
        id: 'dismiss',
        label: '移除',
        icon: 'trash',
        danger: true,
        disabled: mailBusy,
        onSelect: () => onDismissMail(item.id)
      }
    )
    return list
  }, [previewOpen, hasCode, mailBusy, item, index, onPreviewFromMenu, onOpenBrowser, onDismissMail])

  const handleActivate = useCallback(() => {
    onActivateMail(index, row)
  }, [onActivateMail, index, row])

  const handleTogglePreview = useCallback(() => {
    onTogglePreview(index)
  }, [onTogglePreview, index])

  return (
    <QuietRow
      index={index}
      selected={selected}
      compact={compact}
      stackedTrail={stackedTrail}
      previewInMenu
      size="regular"
      lead={<QuietRowGlyph icon={hasCode ? 'shield' : 'mail'} />}
      main={
        <>
          {hasCode ? <OtpDigits code={item.code!} /> : <QuietRowTitle>{subject}</QuietRowTitle>}
          <QuietRowSub>{`${badge.accountLabel} · ${hasCode ? subject : item.sender || '未知发件人'}`}</QuietRowSub>
        </>
      }
      primaryLabel={primary}
      primaryDisabled={hasCode && mailBusy}
      justDone={copied}
      doneLabel="已复制"
      onActivate={handleActivate}
      onTogglePreview={handleTogglePreview}
      previewOpen={previewOpen}
      actions={
        <QuietRowButton
          className="calm-primary"
          done={copied}
          disabled={hasCode && mailBusy}
          aria-label={hasCode ? `复制验证码 ${item.code}` : `打开邮件：${subject}`}
          onClick={(e) => {
            e.stopPropagation()
            onActivateMail(index, row)
          }}
        >
          {copied ? '已复制' : primary}
        </QuietRowButton>
      }
      menuSlot={<QuietMoreMenu variant="row" ariaLabel={`${subject} 更多操作`} items={menuItems} />}
      ariaLabel={`${subject}，来源 ${badge.accountLabel}${hasCode ? '，回车复制验证码' : '，回车用默认浏览器查看'}`}
      className={deleting ? 'notif-row dhl-row-deleting' : 'notif-row'}
      dataAttrs={{
        'data-dhl-part': 'notification-card',
        'data-delete-id': item.id,
        'data-fx-row': 'item',
        'data-notif-kind': hasCode ? 'mail-code' : 'mail'
      }}
    />
  )
})

function iconStack(center: IconName, left: IconName, right: IconName) {
  return (
    <QuietCardStackArt
      cards={[
        <Icon key="l" name={left} size={22} />,
        <Icon key="c" name={center} size={22} />,
        <Icon key="r" name={right} size={22} />
      ]}
    />
  )
}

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
  // 待答块很容易占满首屏：有待答时 Orca 看板默认折叠
  const [boardCollapsed, setBoardCollapsed] = useState(() => pendingPrompts.length > 0)
  const [orcaSnapshot, setOrcaSnapshot] = useState<OrcaAccountsSnapshot | null>(null)
  const [orcaRefreshing, setOrcaRefreshing] = useState(false)
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(null)
  const [orcaError, setOrcaError] = useState('')
  const [orcaNotice, setOrcaNotice] = useState<string | null>(null)
  const [tickNow, setTickNow] = useState(() => Date.now())
  const tickNowRef = useRef(tickNow)
  tickNowRef.current = tickNow
  const [mailBusy, setMailBusy] = useState(false)
  const [copiedMailId, setCopiedMailId] = useState<string | null>(null)
  const [copiedSysId, setCopiedSysId] = useState<number | null>(null)
  const [sysRailDragging, setSysRailDragging] = useState(false)
  const [agentRailDragging, setAgentRailDragging] = useState(false)
  const [selection, setSelection] = useState<Record<NotificationsTab, number>>({ system: 0, agent: 0, messages: 0 })
  const [previewOpen, setPreviewOpen] = useState(false)
  const copiedMailTimerRef = useRef<number | null>(null)
  const copiedSysTimerRef = useRef<number | null>(null)
  const orcaNoticeTimerRef = useRef<number | null>(null)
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
      for (const ref of [copiedMailTimerRef, copiedSysTimerRef, orcaNoticeTimerRef]) {
        if (ref.current !== null) {
          window.clearTimeout(ref.current)
          ref.current = null
        }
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
    // 刚挂载时 tickNow 已经是当前时间，避免激活首帧额外触发整表重渲染
    const now = Date.now()
    if (now - tickNowRef.current >= 15_000) {
      setTickNow(now)
    }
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

  // 切页签或收起灵动岛时收起预览：渲染期同步复位，避免新页签首帧以旧的 open 态挂载侧板
  const previewScope = `${tab}:${active ? 1 : 0}`
  const [previewScopeSeen, setPreviewScopeSeen] = useState(previewScope)
  if (previewScopeSeen !== previewScope) {
    setPreviewScopeSeen(previewScope)
    setPreviewOpen(false)
  }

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

  const showOrcaNotice = useCallback((message: string) => {
    setOrcaNotice(message)
    if (orcaNoticeTimerRef.current !== null) window.clearTimeout(orcaNoticeTimerRef.current)
    orcaNoticeTimerRef.current = window.setTimeout(() => {
      setOrcaNotice(null)
      orcaNoticeTimerRef.current = null
    }, 2200)
  }, [])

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

  // 严格仅在用户主动点击账号行时触发手动切号；结果就近显示在「Orca 账号」分组标题右侧。
  const handleManualSwitchAccount = useCallback(
    async (acc: OrcaAccountItem) => {
      if (acc.active || switchingAccountId) return
      setSwitchingAccountId(acc.id)
      setOrcaError('')
      try {
        const snap = await selectOrcaAccount(acc.id)
        if (snap) setOrcaSnapshot(snap)
        showOrcaNotice(`已切换至 ${acc.shortLabel}`)
      } catch (err) {
        setOrcaError(String(err))
      } finally {
        setSwitchingAccountId(null)
      }
    },
    [switchingAccountId, showOrcaNotice]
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
    // 具体原因与「重试」在下方账号区给出，这里只说状态，不把同一句话写两遍
    if (orcaError) return 'Orca 未连接'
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

  /* ---------------- 各段可导航行（键盘 ↑↓ / Enter / 空格的索引来源） ---------------- */

  const sysRows = useMemo<SysRow[]>(() => {
    if (!enableSystemNotifications) return []
    const rows: SysRow[] = showAuthBar ? [{ kind: 'auth' }] : []
    for (const item of notifications.items) {
      const view = resolveNoticeView(item)
      rows.push({
        kind: 'sys',
        item,
        view,
        code: extractSystemNoticeCode(view.title, view.body),
        key: `sys-${item.id}-${item.createdAt}`
      })
    }
    return rows
  }, [enableSystemNotifications, showAuthBar, notifications.items])

  const orcaRowsVisible = showOrcaAccounts && !boardCollapsed && displayedAccounts.length > 0
  const agentRows = useMemo<AgentRow[]>(() => {
    const rows: AgentRow[] = orcaRowsVisible ? displayedAccounts.map((acc) => ({ kind: 'orca' as const, acc })) : []
    for (const item of feedItems) rows.push({ kind: 'feed', item })
    return rows
  }, [orcaRowsVisible, displayedAccounts, feedItems])
  const feedIndexBase = orcaRowsVisible ? displayedAccounts.length : 0

  const msgRows = useMemo<MsgRow[]>(() => {
    const rows: MsgRow[] = wechatAttention ? [{ kind: 'wechat' }] : []
    for (const item of mailNotices) rows.push({ kind: 'mail', item })
    return rows
  }, [wechatAttention, mailNotices])

  const rowCount = tab === 'system' ? sysRows.length : tab === 'agent' ? agentRows.length : msgRows.length
  const currentIndex = rowCount > 0 ? Math.min(Math.max(0, selection[tab]), rowCount - 1) : -1
  const setCurrentIndex = useCallback(
    (next: number) => setSelection((prev) => (prev[tab] === next ? prev : { ...prev, [tab]: next })),
    [tab]
  )

  const previewSubject = useMemo<NotificationPreviewSubject | null>(() => {
    if (currentIndex < 0) return null
    if (tab === 'system') {
      const row = sysRows[currentIndex]
      return row?.kind === 'sys' ? { type: 'system', id: row.key, item: row.item, code: row.code } : null
    }
    if (tab === 'agent') {
      const row = agentRows[currentIndex]
      return row?.kind === 'feed' ? { type: 'feed', id: `feed-${row.item.id}`, item: row.item } : null
    }
    const row = msgRows[currentIndex]
    return row?.kind === 'mail' ? { type: 'mail', id: `mail-${row.item.id}`, item: row.item } : null
  }, [tab, currentIndex, sysRows, agentRows, msgRows])
  // 选中项变成不可预览的行（Orca 账号 / 微信提醒 / 授权行）或列表清空：预览请求一并复位，不会稍后自己再弹出
  if (previewOpen && previewSubject === null) setPreviewOpen(false)
  const previewShown = previewOpen && previewSubject !== null
  const previewMode = 'overlay' as const
  const compactRows = false
  const stackedTrail = !compactRows

  const currentScrollRef = tab === 'system' ? sysScrollRef : tab === 'agent' ? agentScrollRef : msgScrollRef
  const currentScrollRefRef = useRef(currentScrollRef)
  currentScrollRefRef.current = currentScrollRef
  const sectionRef = useRef<HTMLElement | null>(null)

  // 三段长列表统一接入分批挂载：首屏 24 行完全覆盖常规夹具，高压 100+ 通知时压低首帧 DOM 与样式重算
  const sysRowLimit = useProgressiveRows(sysScrollRef, {
    count: tab === 'system' ? sysRows.length : 0,
    activeIndex: tab === 'system' ? Math.max(0, currentIndex) : 0,
    resetKey: `sys:${tab}`
  })
  const visibleSysRows = useMemo(
    () => (tab === 'system' ? sysRows.slice(0, sysRowLimit) : []),
    [tab, sysRows, sysRowLimit]
  )
  const agentFeedLimit = useProgressiveRows(agentScrollRef, {
    count: tab === 'agent' ? feedItems.length : 0,
    activeIndex: tab === 'agent' ? Math.max(0, currentIndex - feedIndexBase) : 0,
    resetKey: `agent:${tab}`
  })
  const visibleFeedItems = useMemo(
    () => (tab === 'agent' ? feedItems.slice(0, agentFeedLimit) : []),
    [tab, feedItems, agentFeedLimit]
  )
  const msgRowLimit = useProgressiveRows(msgScrollRef, {
    count: tab === 'messages' ? msgRows.length : 0,
    activeIndex: tab === 'messages' ? Math.max(0, currentIndex) : 0,
    resetKey: `msg:${tab}`
  })
  const visibleMsgRows = useMemo(
    () => (tab === 'messages' ? msgRows.slice(0, msgRowLimit) : []),
    [tab, msgRows, msgRowLimit]
  )

  /** 焦点交还给当前段的列表容器（预览关闭后侧板 inert + 卸载，焦点否则会掉到 body，键盘导航与 Esc 失灵） */
  const focusActiveList = useCallback(() => {
    const restore = () => {
      const list = currentScrollRefRef.current.current
      if (!list) return
      const activeEl = document.activeElement
      const lost = !activeEl || activeEl === document.body || !activeEl.isConnected
      const inside = Boolean(activeEl && sectionRef.current?.contains(activeEl))
      if (lost || inside) list.focus({ preventScroll: true })
    }
    restore()
    requestAnimationFrame(restore)
  }, [])

  const closePreview = useCallback(() => {
    setPreviewOpen(false)
    focusActiveList()
  }, [focusActiveList])
  useEscapeLayer(previewShown, closePreview)

  const togglePreviewAt = useCallback(
    (index: number) => {
      if (index === currentIndex && previewShown) {
        setPreviewOpen(false)
        return
      }
      setCurrentIndex(index)
      setPreviewOpen(true)
    },
    [currentIndex, previewShown, setCurrentIndex]
  )

  /* ---------------- 主动作（单击行 / ↵ / Enter / 侧板底栏共用） ---------------- */

  const activateSysRow = useCallback(
    (row: SysRow | undefined) => {
      if (!row) return
      if (row.kind === 'auth') {
        openNotifySettings()
        return
      }
      if (row.code) void handleCopySysCode(row.item.id, row.code)
      else void openNotifyItem(row.item.id)
    },
    [handleCopySysCode]
  )

  const activateAgentRow = useCallback(
    (row: AgentRow | undefined) => {
      if (!row) return
      if (row.kind === 'orca') void handleManualSwitchAccount(row.acc)
      else void handleFocusFeed(row.item)
    },
    [handleManualSwitchAccount, handleFocusFeed]
  )

  const activateMsgRow = useCallback(
    (row: MsgRow | undefined) => {
      if (!row) return
      if (row.kind === 'wechat') {
        void onOpenWechat?.()
        return
      }
      if (row.item.code) void handleMailAction(row.item.id, 'copy-code')
      else void handleOpenMailInBrowser(row.item)
    },
    [onOpenWechat, handleMailAction, handleOpenMailInBrowser]
  )

  const activateIndex = useCallback(
    (index: number) => {
      if (tab === 'system') activateSysRow(sysRows[index])
      else if (tab === 'agent') activateAgentRow(agentRows[index])
      else activateMsgRow(msgRows[index])
    },
    [tab, sysRows, agentRows, msgRows, activateSysRow, activateAgentRow, activateMsgRow]
  )

  const canActivateIndex = useCallback(
    (index: number) => {
      if (tab === 'agent') {
        const row = agentRows[index]
        if (row?.kind === 'orca') return !row.acc.active && !switchingAccountId
      }
      if (tab === 'messages') {
        const row = msgRows[index]
        if (row?.kind === 'mail' && row.item.code) return !mailBusy
      }
      return true
    },
    [tab, agentRows, msgRows, switchingAccountId, mailBusy]
  )

  const listNav = useQuietListNav({
    count: rowCount,
    index: Math.max(0, currentIndex),
    setIndex: setCurrentIndex,
    onActivate: (index) => activateIndex(index),
    previewOpen: previewShown,
    setPreviewOpen: (open) => {
      if (open && !previewSubject) return
      if (open) setPreviewOpen(true)
      else closePreview()
    },
    listRef: currentScrollRef,
    onIndexChangeByKey: (next) => {
      requestAnimationFrame(() => {
        currentScrollRef.current
          ?.querySelector<HTMLElement>(`[data-quiet-row][data-index="${next}"]`)
          ?.scrollIntoView({ block: 'nearest' })
      })
    },
    canActivate: canActivateIndex
  })

  const pageMenuItems = useMemo<QuietMenuItem[]>(() => {
    if (tab === 'system') {
      return [
        {
          type: 'action',
          id: 'dnd',
          label: notifications.dnd ? '系统勿扰已开启' : '打开系统勿扰设置',
          icon: notifications.dnd ? 'bell-dnd' : 'bell',
          onSelect: () => openSysDndSettings()
        },
        { type: 'separator', id: 'sep-clear' },
        {
          type: 'action',
          id: 'clear',
          label: '清空系统通知',
          icon: 'trash',
          danger: true,
          disabled: !enableSystemNotifications || notifications.items.length === 0,
          confirmLabel: '再点一次确认清空',
          onSelect: () => void clearAllNotifyItems()
        }
      ]
    }
    if (tab === 'agent') {
      return [
        {
          type: 'action',
          id: 'read-all',
          label: '全部已读',
          icon: 'check',
          disabled: unreadFeedCount === 0,
          onSelect: () => void markAllFeedRead()
        },
        { type: 'separator', id: 'sep-clear' },
        {
          type: 'action',
          id: 'clear',
          label: '清空智能体通知',
          icon: 'trash',
          danger: true,
          disabled: feedItems.length === 0,
          confirmLabel: '再点一次确认清空',
          onSelect: () => void clearAllFeed()
        }
      ]
    }
    const items: QuietMenuItem[] = [
      {
        type: 'toggle',
        id: 'wechat',
        label: '微信提醒',
        icon: 'wechat',
        checked: wechatEnabled,
        onToggle: () => void handleToggleWechat()
      }
    ]
    if (wechatAttention) {
      items.push({
        type: 'action',
        id: 'clear-wechat',
        label: '清除微信提醒',
        icon: 'close',
        onSelect: () => {
          void invokeHost('clear_wechat_attention')
          focusActiveList()
        }
      })
    }
    items.push(
      { type: 'separator', id: 'sep-clear' },
      {
        type: 'action',
        id: 'clear',
        label: '清空微信与邮件',
        icon: 'trash',
        danger: true,
        disabled: mailBusy || (!wechatAttention && mailNotices.length === 0),
        confirmLabel: '再点一次确认清空',
        onSelect: () => void handleClearMessages()
      }
    )
    return items
  }, [
    tab,
    notifications.dnd,
    notifications.items.length,
    enableSystemNotifications,
    unreadFeedCount,
    feedItems.length,
    wechatEnabled,
    wechatAttention,
    mailBusy,
    mailNotices.length,
    handleToggleWechat,
    handleClearMessages,
    focusActiveList
  ])

  const previewNode = previewShown && previewSubject ? (
    <NotificationPreview
      subject={previewSubject}
      mode={previewMode}
      now={tickNow}
      copied={
        previewSubject.type === 'system'
          ? copiedSysId === previewSubject.item.id
          : previewSubject.type === 'mail'
            ? copiedMailId === previewSubject.item.id
            : false
      }
      copyBusy={mailBusy}
      onClose={closePreview}
      onPrimary={() => {
        if (previewSubject.type === 'system') void openNotifyItem(previewSubject.item.id)
        else if (previewSubject.type === 'feed') void handleFocusFeed(previewSubject.item)
        else void handleOpenMailInBrowser(previewSubject.item)
      }}
      onCopyCode={() => {
        if (previewSubject.type === 'system' && previewSubject.code) {
          void handleCopySysCode(previewSubject.item.id, previewSubject.code)
        } else if (previewSubject.type === 'mail') {
          void handleMailAction(previewSubject.item.id, 'copy-code')
        }
      }}
    />
  ) : null

  const handlePreviewFromMenu = useCallback(
    (index: number) => {
      togglePreviewAt(index)
      focusActiveList()
    },
    [togglePreviewAt, focusActiveList]
  )

  const handleActivateSysRowItem = useCallback(
    (index: number, row: Extract<SysRow, { kind: 'sys' }>) => {
      setCurrentIndex(index)
      activateSysRow(row)
    },
    [setCurrentIndex, activateSysRow]
  )

  const handleOpenSysOrigin = useCallback((id: number) => {
    void openNotifyItem(id)
  }, [])

  const handleDismissSysRow = useCallback(
    (key: string, id: number) => {
      void sysElasticDelete.runElasticDelete(key, () => dismissNotifyItem(id))
    },
    [sysElasticDelete]
  )

  const handleActivateFeedRow = useCallback(
    (index: number, item: AgentFeedItem) => {
      setCurrentIndex(index)
      void handleFocusFeed(item)
    },
    [setCurrentIndex, handleFocusFeed]
  )

  const handleDismissFeedRow = useCallback(
    (id: string) => {
      void agentElasticDelete.runElasticDelete(id, () => dismissFeedItem(id))
    },
    [agentElasticDelete]
  )

  const handleActivateMailRow = useCallback(
    (index: number, row: Extract<MsgRow, { kind: 'mail' }>) => {
      setCurrentIndex(index)
      activateMsgRow(row)
    },
    [setCurrentIndex, activateMsgRow]
  )

  const handleOpenMailBrowserRow = useCallback(
    (item: MailNotice) => {
      void handleOpenMailInBrowser(item)
    },
    [handleOpenMailInBrowser]
  )

  const handleDismissMailRow = useCallback(
    (id: string) => {
      void mailElasticDelete.runElasticDelete(id, () => handleMailAction(id, 'dismiss'))
    },
    [mailElasticDelete, handleMailAction]
  )

  /* ---------------- 三段列表 ---------------- */

  const renderSystemList = () => (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={sysScrollRef}
        className="scroll-y dhl-overlay-scroll-hide flex min-h-0 flex-1 flex-col gap-0 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]"
        tabIndex={0}
        data-quiet-focus-root=""
        aria-label="Windows 系统通知"
      >
        <div className="notif-list quiet-list" role="listbox" aria-label="Windows 系统通知列表">
          {visibleSysRows.map((row, index) => {
            const selected = index === currentIndex
            if (row.kind === 'auth') {
              const label = notifications.source === 'wpndb' ? '系统通知同步未授权（只读）' : '系统通知同步未授权'
              return (
                <QuietRow
                  key="auth"
                  index={index}
                  selected={selected}
                  compact={compactRows}
                  stackedTrail={stackedTrail}
                  lead={<QuietRowGlyph icon="lock" />}
                  main={<QuietRowTitle>{label}</QuietRowTitle>}
                  meta="去开启"
                  primaryLabel="去开启"
                  onActivate={() => {
                    setCurrentIndex(index)
                    openNotifySettings()
                  }}
                  actions={
                    <QuietRowButton
                      className="calm-primary"
                      aria-label={`${label}，去开启`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setCurrentIndex(index)
                        openNotifySettings()
                      }}
                    >
                      去开启
                    </QuietRowButton>
                  }
                  ariaLabel={`${label}，去开启`}
                  className="notif-auth-row"
                  dataAttrs={{ 'data-fx-row': 'item', 'data-notif-kind': 'auth' }}
                />
              )
            }
            return (
              <SysNotifRow
                key={row.key}
                row={row}
                index={index}
                selected={selected}
                compact={compactRows}
                stackedTrail={stackedTrail}
                previewOpen={previewShown && selected}
                copied={copiedSysId === row.item.id}
                deleting={sysElasticDelete.isDeleting(row.key)}
                tickNow={tickNow}
                onActivateRow={handleActivateSysRowItem}
                onTogglePreview={togglePreviewAt}
                onPreviewFromMenu={handlePreviewFromMenu}
                onOpenOrigin={handleOpenSysOrigin}
                onDismiss={handleDismissSysRow}
              />
            )
          })}
        </div>
        {notifications.items.length === 0 ? (
          <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
            <QuietEmptyState compact art={null} title="没有新通知" dataAttrs={{ 'data-notif-empty': 'system' }} />
          </div>
        ) : null}
      </div>
      <OverlayScrollbarRail scrollRef={sysScrollRef} onDragStateChange={setSysRailDragging} />
      {notifications.items.length > 3 && (
        <ScrollGroupBubble
          scrollRef={sysScrollRef}
          dragging={sysRailDragging}
          hideDelayMs={550}
          reducedMotion={reducedMotion}
        />
      )}
    </div>
  )

  const renderAgentList = () => (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={agentScrollRef}
        className="scroll-y dhl-overlay-scroll-hide flex min-h-0 flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]"
        tabIndex={0}
        data-quiet-focus-root=""
        aria-label="智能体"
      >
        {/* Orca 智能体单色数学曲线实时状态行（空闲/完成后零 rAF） */}
        <div data-fx-row="item" className="notif-agent-status" role="status" aria-live="polite">
          <div className="notif-agent-status-main">
            {orcaError ? (
              // 曲线加载器的出错图形是叉号，容易被当成关闭按钮，连接失败统一用警告三角
              <QuietRowGlyph icon="alert" tone="danger" />
            ) : (
              <RbAgentCurveLoader
                state={agentCurveState}
                size={18}
                tone={agentCurveState === 'working' ? 'accent' : 'ink'}
                label={agentCurveLabel}
              />
            )}
            <span className="notif-agent-status-text">{agentCurveLabel}</span>
          </div>
          {orcaStatus?.enabled && orcaStatus.running && orcaStatus.workingCount > 0 ? (
            <span className="notif-agent-status-meta">{orcaStatus.workingCount} 项并行</span>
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
              rowIndexBase={0}
              selectedIndex={currentIndex}
              notice={orcaNotice}
              onToggleCollapse={() => setBoardCollapsed((prev) => !prev)}
              onRefresh={() => void handleRefreshOrca()}
              onSwitchAccount={(acc) => void handleManualSwitchAccount(acc)}
            />
          </div>
        )}

        {pendingPrompts.length > 0 && (
          <div data-fx-row="item" data-dhl-part="notification-card" data-quiet-interactive="" className="flex-none">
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
          <div className="notif-list quiet-list" role="listbox" aria-label="智能体任务完成与提醒列表">
            {visibleFeedItems.map((item, i) => {
              const index = feedIndexBase + i
              const selected = index === currentIndex
              return (
                <AgentFeedRow
                  key={item.id}
                  item={item}
                  index={index}
                  selected={selected}
                  previewOpen={previewShown && selected}
                  deleting={agentElasticDelete.isDeleting(item.id)}
                  tickNow={tickNow}
                  onActivateFeed={handleActivateFeedRow}
                  onTogglePreview={togglePreviewAt}
                  onPreviewFromMenu={handlePreviewFromMenu}
                  onDismissFeed={handleDismissFeedRow}
                />
              )
            })}
          </div>
        ) : pendingPrompts.length === 0 ? (
          <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
            <QuietEmptyState
              compact={showOrcaAccounts}
              art={showOrcaAccounts ? null : iconStack('bot', 'sparkles', 'terminal')}
              title="暂无智能体通知"
              dataAttrs={{ 'data-notif-empty': 'agent' }}
            />
          </div>
        ) : null}
      </div>
      <OverlayScrollbarRail scrollRef={agentScrollRef} onDragStateChange={setAgentRailDragging} />
      {feedItems.length > 3 && (
        <ScrollGroupBubble
          scrollRef={agentScrollRef}
          dragging={agentRailDragging}
          hideDelayMs={550}
          reducedMotion={reducedMotion}
        />
      )}
    </div>
  )

  const renderMessagesList = () => (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={msgScrollRef}
        className="scroll-y dhl-overlay-scroll-hide flex min-h-0 flex-1 flex-col gap-0 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]"
        tabIndex={0}
        data-quiet-focus-root=""
        aria-label="微信与邮件"
      >
        {msgRows.length > 0 ? (
          <div className="notif-list quiet-list" role="listbox" aria-label="微信提醒与邮件验证码列表">
            {visibleMsgRows.map((row, index) => {
              const selected = index === currentIndex
              if (row.kind === 'wechat') {
                const menuItems: QuietMenuItem[] = [
                  {
                    type: 'action',
                    id: 'dismiss',
                    label: '清除微信提醒',
                    icon: 'trash',
                    danger: true,
                    onSelect: () => {
                      void invokeHost('clear_wechat_attention')
                      focusActiveList()
                    }
                  }
                ]
                return (
                  <QuietRow
                    key="wechat"
                    index={index}
                    selected={selected}
                    compact={compactRows}
                    stackedTrail={stackedTrail}
                    lead={<QuietRowGlyph icon="wechat" />}
                    main={
                      <QuietRowTitle trailing={<span className="notif-dot" data-tone="warning" aria-hidden="true" />}>
                        微信有新提醒
                      </QuietRowTitle>
                    }
                    primaryLabel="打开"
                    onActivate={() => {
                      setCurrentIndex(index)
                      void onOpenWechat?.()
                    }}
                    actions={
                      <QuietRowButton
                        className="calm-primary"
                        aria-label="打开微信"
                        onClick={(e) => {
                          e.stopPropagation()
                          setCurrentIndex(index)
                          void onOpenWechat?.()
                        }}
                      >
                        打开
                      </QuietRowButton>
                    }
                    menuSlot={<QuietMoreMenu variant="row" ariaLabel="微信提醒更多操作" items={menuItems} />}
                    ariaLabel="微信有新提醒"
                    className="notif-row is-unread"
                    dataAttrs={{
                      'data-dhl-part': 'notification-card',
                      'data-fx-row': 'item',
                      'data-notif-kind': 'wechat'
                    }}
                  />
                )
              }
              return (
                <MailMsgRow
                  key={row.item.id}
                  row={row}
                  index={index}
                  selected={selected}
                  compact={compactRows}
                  stackedTrail={stackedTrail}
                  previewOpen={previewShown && selected}
                  copied={copiedMailId === row.item.id}
                  mailBusy={mailBusy}
                  deleting={mailElasticDelete.isDeleting(row.item.id)}
                  onActivateMail={handleActivateMailRow}
                  onTogglePreview={togglePreviewAt}
                  onPreviewFromMenu={handlePreviewFromMenu}
                  onOpenBrowser={handleOpenMailBrowserRow}
                  onDismissMail={handleDismissMailRow}
                />
              )
            })}
          </div>
        ) : null}
        {mailNotices.length === 0 ? (
          <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
            <QuietEmptyState
              compact={wechatAttention}
              art={wechatAttention ? null : iconStack('mail', 'wechat', 'shield')}
              title="暂无邮件提醒"
              dataAttrs={{ 'data-notif-empty': 'mail' }}
            />
          </div>
        ) : null}
      </div>
      <OverlayScrollbarRail scrollRef={msgScrollRef} />
    </div>
  )

  const renderSystemBody = () => {
    if (!enableSystemNotifications) {
      return (
        <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
          <QuietEmptyState
            art={iconStack('bell', 'bell-dnd', 'info')}
            title="系统通知已关闭"
            action={{ label: '开启', onClick: () => void setEnableSystemNotifications(true) }}
            dataAttrs={{ 'data-notif-empty': 'system-off' }}
          />
        </div>
      )
    }
    // 未授权且暂无通知：授权行 + 紧凑空状态同屏（renderSystemList 内处理）
    if (notifications.items.length === 0 && !showAuthBar) {
      return (
        <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
          <QuietEmptyState
            art={iconStack('bell', 'message', 'check')}
            title="没有新通知"
            dataAttrs={{ 'data-notif-empty': 'system' }}
          />
        </div>
      )
    }
    return renderSystemList()
  }

  const listNode =
    tab === 'system' ? renderSystemBody() : tab === 'agent' ? renderAgentList() : renderMessagesList()

  return (
    <section
      data-dhl-part="notifications-panel"
      className="notifications-center quiet-calm flex flex-1 h-full min-h-0 flex-col gap-2 overflow-hidden text-ink"
      ref={sectionRef}
      aria-label="通知中心"
      onKeyDown={(event) => {
        const target = event.target instanceof Element ? event.target : null
        // 待答审批 / 提问块与预览侧板内的控件自己消费按键（选项、翻页、正文滚动），列表导航只接 Esc
        if (event.key !== 'Escape' && target?.closest('[data-quiet-interactive], .quiet-pv-pane')) return
        const list = currentScrollRef.current
        // 统一 Q5 原则：焦点在列表外的页签与顶栏按钮上时，方向键 / Enter / Space 交还给按钮自身，不拦截也不强移焦点进列表
        if (event.key !== 'Escape' && target && (!list || !list.contains(target))) return
        listNav.handleKeyDown(event)
      }}
    >
      {/* 页头：页签靠左，本页「···」靠右 */}
      <header data-fx-fixed="true" className="dhl-page-toolbar calm-head">
        <SlidingTabs
          activeKey={tab}
          ariaLabel="通知来源切换"
          className="notif-tabs quiet-tabs"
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
                data-tab-count=""
                className={
                  pendingPrompts.length > 0
                    ? 'inline-flex min-w-[18px] items-center justify-center rounded-pill bg-[var(--danger-solid)] px-1 text-meta font-medium text-[var(--danger-solid-text)] tabular-nums'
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
                data-tab-count=""
                className={
                  wechatAttention
                    ? 'inline-flex min-w-[18px] items-center justify-center rounded-pill bg-warning-weak px-1 text-meta font-medium text-ink tabular-nums'
                    : 'dhl-tab-count'
                }
              >
                {messagesBadgeCount > 99 ? '99+' : messagesBadgeCount}
              </span>
            )}
          </button>
        </SlidingTabs>

        <div className="calm-head-end">
          <QuietMoreMenu
            variant="toolbar"
            className="quiet-head-btn"
            ariaLabel={tab === 'system' ? '系统通知更多操作' : tab === 'agent' ? '智能体更多操作' : '微信与邮件更多操作'}
            items={pageMenuItems}
            active={tab === 'system' ? notifications.dnd : tab === 'messages' ? wechatEnabled : false}
          />
        </div>
      </header>

      {/* 主体内容区（翻页视角逐行 85ms 错峰滑入）；分栏 / 覆盖预览由 QuietPreviewLayout 承接 */}
      <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <QuietPreviewLayout
          key={tab}
          mode={previewMode}
          open={previewShown}
          reducedMotion={reducedMotion}
          list={listNode}
          preview={previewNode}
          className="notif-pv-layout"
          dataAttrs={{ 'data-notif-tab': tab }}
        />
        <RbGradualBlur scrollRef={currentScrollRef} />
      </div>
    </section>
  )
}
