import { useCallback, useEffect, useRef, useState } from 'react'
import { providerName, type MailNotice } from '@/features/mail/mail'
import { listenHost, type OrcaPulseNotice } from '@/lib/desktop/desktop'
import { pushToast, useHubStore } from '@/store'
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
  expanded: boolean
  tucked: boolean
  hovering: boolean
  blockingApproval: { id: string } | null
  mailNotices: MailNotice[]
  newMail: MailNotice[]
  viewingMail: boolean
  setMailSelected: (value: boolean) => void
  seenMail: string[]
  setSeenMail: (value: string[]) => void
  mailSummary: string
  approvalItems: Array<{
    id: string
    kind: string
    source: string
    projectName?: string
    title: string
    context?: string
    tool?: string
  }>
  answerApproval: (id: string, decision: ApprovalAnswer) => Promise<boolean>
  setOrcaActivities: (updater: (prev: OrcaActivityRecord[]) => OrcaActivityRecord[]) => void
  setSelectedOrcaActivityId: (id: string | null) => void
}

/**
 * 灵动岛 6.18 秒黄金通知脉冲状态机。
 */
export function useNotificationPulse(options: UseNotificationPulseOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const wechatEnabled = useHubStore((s) => s.ui.wechatEnabled)
  const wechatAttention = useHubStore((s) => s.ui.wechatAttention)
  const wechatEvent = useHubStore((s) => s.ui.wechatEvent)

  const [notificationPulse, setNotificationPulse] = useState<NotificationPulseItem | null>(null)
  const pulseRef = useRef(notificationPulse)
  pulseRef.current = notificationPulse

  const tickTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const lastTickAtRef = useRef(0)
  const pulsedMailIdsRef = useRef<Set<string>>(new Set())
  const lastWechatEventSeenRef = useRef(wechatEvent)

  const stopPulseTicker = useCallback(() => {
    if (tickTimerRef.current !== undefined) {
      clearInterval(tickTimerRef.current)
      tickTimerRef.current = undefined
    }
  }, [])

  const ensurePulseTicker = useCallback(() => {
    if (tickTimerRef.current !== undefined) return
    lastTickAtRef.current = performance.now()
    tickTimerRef.current = setInterval(() => {
      const now = performance.now()
      const elapsed = Math.max(0, now - lastTickAtRef.current)
      lastTickAtRef.current = now
      const current = pulseRef.current
      if (!current || current.phase !== 'pulse') {
        stopPulseTicker()
        return
      }
      const next = advanceNotificationPulse(current, elapsed)
      pulseRef.current = next
      setNotificationPulse(next)
      if (!next || next.phase !== 'pulse') {
        stopPulseTicker()
      }
    }, 100)
  }, [stopPulseTicker])

  const pushNotificationPulse = useCallback(
    (input: NotificationPulseInput) => {
      if (optsRef.current.expanded) {
        pushToast(input.summary, input.tone === 'warning' ? 'info' : 'success')
        return
      }
      const { next } = triggerNotificationPulse(
        pulseRef.current,
        input,
        Date.now(),
        optsRef.current.hovering
      )
      pulseRef.current = next
      setNotificationPulse(next)
      ensurePulseTicker()
    },
    [ensurePulseTicker]
  )

  const pausePulseCountdown = useCallback((paused: boolean) => {
    const cur = pulseRef.current
    if (!cur || cur.phase !== 'pulse') return
    const next = setNotificationPulsePaused(cur, paused)
    pulseRef.current = next
    setNotificationPulse(next)
    lastTickAtRef.current = performance.now()
  }, [])

  const clearPulse = useCallback(
    (source?: PulseSource) => {
      const next = clearNotificationPulse(pulseRef.current, source)
      pulseRef.current = next
      setNotificationPulse(next)
      if (!next || next.phase !== 'pulse') {
        stopPulseTicker()
      }
    },
    [stopPulseTicker]
  )

  const activePulseBanner =
    !options.expanded && !options.blockingApproval && notificationPulse?.phase === 'pulse'
      ? notificationPulse
      : null

  const silentPulseBadge = shouldShowSilentPulseBadge(notificationPulse, options.expanded)
    ? notificationPulse
    : null

  const hasHairlinePulseDot =
    options.tucked && !options.expanded && (!!silentPulseBadge || (wechatEnabled && wechatAttention))

  useEffect(() => {
    const ids = options.mailNotices.map((item) => item.id)
    if (!options.mailNotices.length) options.setMailSelected(false)
    const nextSeen =
      options.viewingMail && options.expanded && !options.blockingApproval
        ? ids
        : options.seenMail.filter((id) => ids.includes(id))
    if (
      nextSeen.length !== options.seenMail.length ||
      nextSeen.some((id, idx) => id !== options.seenMail[idx])
    ) {
      options.setSeenMail(nextSeen)
    }
    if (options.viewingMail && options.expanded) clearPulse('mail')
    if (!options.mailNotices.length) {
      pulsedMailIdsRef.current.clear()
      clearPulse('mail')
    }
  }, [options.mailNotices, options.viewingMail, options.expanded, options.blockingApproval, clearPulse])

  useEffect(() => {
    if (!options.newMail.length) return
    const fresh = options.newMail.filter((item) => !pulsedMailIdsRef.current.has(item.id))
    if (!fresh.length) return
    for (const item of fresh) pulsedMailIdsRef.current.add(item.id)
    if (options.viewingMail || options.expanded) return
    const latest = fresh[0]!
    pushNotificationPulse({
      id: `mail-${latest.id}`,
      source: 'mail',
      summary: options.mailSummary || `${providerName[latest.provider]} · 新邮件`,
      tooltip: `${latest.sender || providerName[latest.provider]}：${latest.subject || '新邮件'}（点击直达邮件视图）`,
      tone: 'accent',
      action: 'open-mail'
    })
  }, [options.newMail, options.viewingMail, options.expanded, options.mailSummary, pushNotificationPulse])

  useEffect(() => {
    if (!wechatAttention) {
      clearPulse('wechat')
      return
    }
    if (wechatEvent && wechatEvent !== lastWechatEventSeenRef.current) {
      lastWechatEventSeenRef.current = wechatEvent
      pushNotificationPulse({
        id: `wechat-${wechatEvent}`,
        source: 'wechat',
        summary: '微信 · 收到新提醒',
        tooltip: '微信有待关注提醒，点击切回微信查看',
        tone: 'success',
        action: 'open-wechat'
      })
    }
  }, [wechatEvent, wechatAttention, clearPulse, pushNotificationPulse])

  useEffect(() => {
    const noticeCard = options.approvalItems.find((card) => card.kind === 'notice')
    if (!noticeCard) return
    const source: PulseSource = noticeCard.source === 'Orca' ? 'orca' : 'notice'
    pushNotificationPulse({
      id: `notice-${noticeCard.id}`,
      source,
      summary: noticeCard.projectName
        ? `${noticeCard.projectName} · ${noticeCard.title}`
        : noticeCard.title,
      tooltip: noticeCard.context ? `${noticeCard.title} · ${noticeCard.context}` : noticeCard.title,
      tone: noticeCard.tool === '等待处理' ? 'warning' : 'success',
      action: noticeCard.source === 'Orca' ? 'focus-orca' : 'open-panel'
    })
    void optsRef.current.answerApproval(noticeCard.id, 'delegate')
  }, [options.approvalItems, pushNotificationPulse])

  useEffect(() => {
    let disposed = false
    let stop: (() => void) | undefined
    void listenHost<OrcaPulseNotice>('island-orca-pulse', (notice) => {
      if (disposed || !notice) return
      let createdId = ''
      optsRef.current.setOrcaActivities((prev) => {
        const { items, record } = pushOrcaActivity(prev, notice)
        createdId = record.id
        return items
      })
      if (createdId) {
        optsRef.current.setSelectedOrcaActivityId(createdId)
      }
      const { projectName, statusLabel, oneLineSummary } = formatOrcaPulseSegments(notice)
      pushNotificationPulse({
        id: createdId || `orca-${Date.now()}`,
        source: 'orca',
        summary: `${projectName} · ${statusLabel} · ${oneLineSummary}`,
        projectName,
        statusLabel,
        oneLineSummary,
        activityId: createdId || undefined,
        tooltip: notice.tooltip || `${projectName} · ${statusLabel}\n${oneLineSummary}`,
        tone: notice.phase === 'blocked' ? 'warning' : notice.phase === 'waiting' ? 'accent' : 'success',
        action: 'open-orca-activity'
      })
    })
      .then((off) => {
        if (disposed) off()
        else stop = off
      })
      .catch(() => {})

    return () => {
      disposed = true
      stopPulseTicker()
      stop?.()
    }
  }, [pushNotificationPulse, stopPulseTicker])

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
