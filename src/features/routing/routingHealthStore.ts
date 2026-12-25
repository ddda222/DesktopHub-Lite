/**
 * 分流健康状态与请求报错全局轻量 Store（Zustand 5）。
 * 供顶栏「分流」图标告警点、收起态微回执与分流面板共享同一权威状态。
 */
import { create } from 'zustand'
import type { RoutingHealthSnapshot } from './types'

interface RoutingHealthState {
  health: RoutingHealthSnapshot | null
  lastSig: string
}

function computeSignature(snap: RoutingHealthSnapshot): string {
  const alertKey = snap.alerts
    .map((a) => `${a.id}:${a.severity}:${a.affectedRules}:${a.title}`)
    .join('|')
  const errHead = snap.recentErrors[0]?.id ?? 0
  return `${snap.connected ? 1 : 0}|${snap.overallSeverity}|${snap.hasSevereAlert ? 1 : 0}|${snap.recentErrorWindowCount}|${errHead}|${alertKey}`
}

export const useRoutingHealthStore = create<RoutingHealthState>()(() => ({
  health: null,
  lastSig: ''
}))

/** 写入最新分流健康快照（内容签名未变时不触发无意义重渲染）。 */
export function applyRoutingHealthSnapshot(snap: RoutingHealthSnapshot | null | undefined): void {
  if (!snap) return
  const nextSig = computeSignature(snap)
  useRoutingHealthStore.setState((prev) => {
    if (prev.lastSig === nextSig && prev.health?.checkedAtMs === snap.checkedAtMs) {
      return prev
    }
    if (
      prev.lastSig === nextSig &&
      prev.health &&
      prev.health.subscriptions.length === snap.subscriptions.length
    ) {
      return prev
    }
    return {
      health: snap,
      lastSig: nextSig
    }
  })
}
