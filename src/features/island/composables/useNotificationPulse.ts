import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import { providerName, type MailNotice } from '@/features/mail/mail'
import { listenHost, type OrcaPulseNotice } from '@/lib/desktop/desktop'
import { pushToast, state } from '@/store'
import {
  advanceNotificationPulse,
  clearNotificationPulse,
  setNotificationPulsePaused,
  shouldShowSilentPulseBadge,
  triggerNotificationPulse,
  type NotificationPulseInput,
  type NotificationPulseItem,
  type PulseSource
} from '../notificationPulse'
import {
  formatOrcaPulseSegments,
  pushOrcaActivity,
  type OrcaActivityRecord
} from '../orcaActivity'
import type { ApprovalAnswer } from '../useApprovals'

export interface UseNotificationPulseOptions {
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 灵动岛当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 获取当前是否处于细线收起态（通过 getter 解耦初始化顺序）。 */
  isTucked: () => boolean
  /** 当前鼠标是否悬停在灵动岛上。 */
  hovering: Ref<boolean>
  /** 当前正在展示的阻塞直答/审批项。 */
  blockingApproval: ComputedRef<{ id: string } | null>
  /** 邮件通知列表。 */
  mailNotices: ComputedRef<MailNotice[]>
  /** 未读新邮件列表。 */
  newMail: ComputedRef<MailNotice[]>
  /** 当前是否正在查看邮件详情页。 */
  viewingMail: ComputedRef<boolean>
  /** 邮件面板开关状态。 */
  mailSelected: Ref<boolean>
  /** 已读邮件 ID 列表。 */
  seenMail: Ref<string[]>
  /** 邮件摘要文案。 */
  mailSummary: ComputedRef<string>
  /** 审批/提问队列全部项（用于将普通通知 notice 转为脉冲）。 */
  approvalItems: Ref<Array<{
    id: string
    kind: string
    source: string
    projectName?: string
    title: string
    context?: string
    tool?: string
  }>>
  /** 审批回复回调，用于自动放行 notice 类卡片。 */
  answerApproval: (id: string, decision: ApprovalAnswer) => Promise<boolean>
  /** Orca 任务动态历史列表。 */
  orcaActivities: Ref<OrcaActivityRecord[]>
  /** 当前选中的 Orca 动态 ID。 */
  selectedOrcaActivityId: Ref<string | null>
  /** 组件是否已卸载。 */
  isDisposed: () => boolean
}

/**
 * 灵动岛 6.18 秒黄金通知脉冲状态机：
 * 统一汇聚邮件、微信、普通审批 notice 与 Orca 任务脉冲，悬停暂停倒计时、到期坍缩为静默角标。
 */
export function useNotificationPulse(options: UseNotificationPulseOptions) {
  const {
    isDesktop,
    expanded,
    isTucked,
    hovering,
    blockingApproval,
    mailNotices,
    newMail,
    viewingMail,
    mailSelected,
    seenMail,
    mailSummary,
    approvalItems,
    answerApproval,
    orcaActivities,
    selectedOrcaActivityId,
    isDisposed
  } = options

  const notificationPulse = ref<NotificationPulseItem | null>(null)
  let pulseTickTimer: ReturnType<typeof setInterval> | undefined
  let pulseLastTickAt = 0
  let stopOrcaPulse: (() => void) | undefined
  const pulsedMailIds = new Set<string>()
  let lastWechatEventSeen = state.ui.wechatEvent

  function stopPulseTicker(): void {
    if (pulseTickTimer !== undefined) {
      clearInterval(pulseTickTimer)
      pulseTickTimer = undefined
    }
  }

  function ensurePulseTicker(): void {
    if (pulseTickTimer !== undefined) return
    pulseLastTickAt = performance.now()
    pulseTickTimer = setInterval(() => {
      const now = performance.now()
      const elapsed = Math.max(0, now - pulseLastTickAt)
      pulseLastTickAt = now
      const current = notificationPulse.value
      if (!current || current.phase !== 'pulse') {
        stopPulseTicker()
        return
      }
      const next = advanceNotificationPulse(current, elapsed)
      notificationPulse.value = next
      if (!next || next.phase !== 'pulse') {
        stopPulseTicker()
      }
    }, 100)
  }

  function pushNotificationPulse(input: NotificationPulseInput): void {
    if (expanded.value) {
      pushToast(input.summary, input.tone === 'warning' ? 'info' : 'success')
      return
    }
    // 若鼠标当前已悬停在胶囊内，新到达或跨源替换的脉冲直接继承暂停态，避免悬停阅读时仍继续倒计时。
    const { next } = triggerNotificationPulse(notificationPulse.value, input, Date.now(), hovering.value)
    notificationPulse.value = next
    ensurePulseTicker()
  }

  function pausePulseCountdown(paused: boolean): void {
    if (!notificationPulse.value || notificationPulse.value.phase !== 'pulse') return
    notificationPulse.value = setNotificationPulsePaused(notificationPulse.value, paused)
    pulseLastTickAt = performance.now()
  }

  function clearPulse(source?: PulseSource): void {
    notificationPulse.value = clearNotificationPulse(notificationPulse.value, source)
    if (!notificationPulse.value || notificationPulse.value.phase !== 'pulse') {
      stopPulseTicker()
    }
  }

  const activePulseBanner = computed(() =>
    !expanded.value && !blockingApproval.value && notificationPulse.value?.phase === 'pulse'
      ? notificationPulse.value
      : null
  )

  const silentPulseBadge = computed(() =>
    shouldShowSilentPulseBadge(notificationPulse.value, expanded.value) ? notificationPulse.value : null
  )

  const hasHairlinePulseDot = computed(() =>
    isTucked() && !expanded.value && (!!silentPulseBadge.value || (state.ui.wechatEnabled && state.ui.wechatAttention))
  )

  // 邮件查看/清空时同步已读集合并清理对应脉冲。
  watch([mailNotices, viewingMail, expanded, blockingApproval], ([items, selected, open, prompt]) => {
    if (!items.length) mailSelected.value = false
    const ids = items.map(item => item.id)
    seenMail.value = selected && open && !prompt ? ids : seenMail.value.filter(id => ids.includes(id))
    if (selected && open) clearPulse('mail')
    if (!items.length) {
      pulsedMailIds.clear()
      clearPulse('mail')
    }
  })

  // 收到新邮件（且未展开查看）时触发 6.18s 黄金通知脉冲，绝不强行展开大面板。
  watch(newMail, items => {
    if (!items.length) return
    const fresh = items.filter(item => !pulsedMailIds.has(item.id))
    if (!fresh.length) return
    for (const item of fresh) pulsedMailIds.add(item.id)
    if (viewingMail.value || expanded.value) return
    const latest = fresh[0]
    pushNotificationPulse({
      id: `mail-${latest.id}`,
      source: 'mail',
      summary: mailSummary.value || `${providerName[latest.provider]} · 新邮件`,
      tooltip: `${latest.sender || providerName[latest.provider]}：${latest.subject || '新邮件'}（点击直达邮件视图）`,
      tone: 'accent',
      action: 'open-mail'
    })
  })

  // 微信任务栏闪烁到达时触发 6.18s 黄金脉冲，切回微信或清除待关注后自动撤除角标。
  watch(() => [state.ui.wechatEvent, state.ui.wechatAttention] as const, ([eventSeq, attention]) => {
    if (!attention) {
      clearPulse('wechat')
      return
    }
    if (eventSeq && eventSeq !== lastWechatEventSeen) {
      lastWechatEventSeen = eventSeq
      pushNotificationPulse({
        id: `wechat-${eventSeq}`,
        source: 'wechat',
        summary: '微信 · 收到新提醒',
        tooltip: '微信有待关注提醒，点击切回微信查看',
        tone: 'success',
        action: 'open-wechat'
      })
    }
  })

  // 兜底：若上游审批队列收到普通通知类卡片（kind === 'notice'），直接转为 6.18s 脉冲并放行，绝不强行弹开大面板。
  watch(approvalItems, items => {
    const noticeCard = items.find(card => card.kind === 'notice')
    if (!noticeCard) return
    const source: PulseSource = noticeCard.source === 'Orca' ? 'orca' : 'notice'
    pushNotificationPulse({
      id: `notice-${noticeCard.id}`,
      source,
      summary: noticeCard.projectName ? `${noticeCard.projectName} · ${noticeCard.title}` : noticeCard.title,
      tooltip: noticeCard.context ? `${noticeCard.title} · ${noticeCard.context}` : noticeCard.title,
      tone: noticeCard.tool === '等待处理' ? 'warning' : 'success',
      action: noticeCard.source === 'Orca' ? 'focus-orca' : 'open-panel'
    })
    void answerApproval(noticeCard.id, 'delegate')
  })

  onMounted(() => {
    if (!isDesktop) return
    void listenHost<OrcaPulseNotice>('island-orca-pulse', notice => {
      if (isDisposed() || !notice) return
      const { items, record } = pushOrcaActivity(orcaActivities.value, notice)
      orcaActivities.value = items
      selectedOrcaActivityId.value = record.id
      const { projectName, statusLabel, oneLineSummary } = formatOrcaPulseSegments(notice)
      pushNotificationPulse({
        id: record.id,
        source: 'orca',
        summary: `${projectName} · ${statusLabel} · ${oneLineSummary}`,
        projectName,
        statusLabel,
        oneLineSummary,
        activityId: record.id,
        tooltip: notice.tooltip || `${projectName} · ${statusLabel}\n${oneLineSummary}`,
        tone: notice.phase === 'blocked' ? 'warning' : notice.phase === 'waiting' ? 'accent' : 'success',
        action: 'open-orca-activity'
      })
    }).then(off => {
      if (isDisposed()) off()
      else stopOrcaPulse = off
    }).catch(() => {})
  })

  onBeforeUnmount(() => {
    stopPulseTicker()
    stopOrcaPulse?.()
  })

  return {
    notificationPulse,
    activePulseBanner,
    silentPulseBadge,
    hasHairlinePulseDot,
    stopPulseTicker,
    pushNotificationPulse,
    pausePulseCountdown,
    clearPulse
  }
}
