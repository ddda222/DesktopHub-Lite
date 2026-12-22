/**
 * 高速下载应用实时快照与分流面板子标签跳转共享 Store（Zustand 5）。
 */
import { create } from 'zustand'
import type {
  FlClashActiveDownloadApp,
  FlClashActiveDownloadsSnapshot,
  FlClashTrafficSnapshot
} from './types'

export type RoutingSubTabKey = 'quick' | 'domains' | 'apps' | 'traffic'

interface ActiveDownloadsState {
  apps: FlClashActiveDownloadApp[]
  totalDownloadBps: number
  totalUploadBps: number
  updatedAtMs: number
  requestedSubTab: RoutingSubTabKey | null
  requestedSubTabSeq: number
}

export const useActiveDownloadsStore = create<ActiveDownloadsState>()(() => ({
  apps: [],
  totalDownloadBps: 0,
  totalUploadBps: 0,
  updatedAtMs: 0,
  requestedSubTab: null,
  requestedSubTabSeq: 0
}))

function sameApps(
  prev: readonly FlClashActiveDownloadApp[],
  next: readonly FlClashActiveDownloadApp[]
): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]
    const b = next[i]
    if (
      a.processName !== b.processName ||
      a.downloadBytesPerSec !== b.downloadBytesPerSec ||
      a.exitTarget !== b.exitTarget
    ) {
      return false
    }
  }
  return true
}

/** 接收后端 `flclash-active-downloads` 推送快照（按时间戳幂等防乱序）。 */
export function applyActiveDownloadsSnapshot(snap: FlClashActiveDownloadsSnapshot): void {
  const nextApps = Array.isArray(snap.apps) ? snap.apps : []
  const nextDown = Number.isFinite(snap.totalDownloadBps) ? snap.totalDownloadBps : 0
  const nextUp = Number.isFinite(snap.totalUploadBps) ? snap.totalUploadBps : 0
  const nextTs = Number.isFinite(snap.updatedAtMs) ? snap.updatedAtMs : 0

  useActiveDownloadsStore.setState((prev) => {
    if (nextTs > 0 && prev.updatedAtMs > 0 && nextTs < prev.updatedAtMs) {
      return prev
    }
    if (
      prev.totalDownloadBps === nextDown &&
      prev.totalUploadBps === nextUp &&
      sameApps(prev.apps, nextApps)
    ) {
      return prev.updatedAtMs === nextTs ? prev : { updatedAtMs: nextTs }
    }
    return {
      apps: nextApps,
      totalDownloadBps: nextDown,
      totalUploadBps: nextUp,
      updatedAtMs: nextTs
    }
  })
}

/** 同步展开态流量统计轮询返回的高速下载列表。 */
export function syncActiveDownloadsFromTraffic(traffic: FlClashTrafficSnapshot): void {
  if (!Array.isArray(traffic.activeDownloads)) return
  applyActiveDownloadsSnapshot({
    thresholdBps: 2 * 1024 * 1024,
    totalDownloadBps: traffic.currentDownloadBps ?? 0,
    totalUploadBps: traffic.currentUploadBps ?? 0,
    updatedAtMs: traffic.lastSampleAtMs ?? Date.now(),
    apps: traffic.activeDownloads
  })
}

/** 请求分流面板切换到指定子标签页。 */
export function requestRoutingSubTab(tab: RoutingSubTabKey): void {
  useActiveDownloadsStore.setState((prev) => ({
    requestedSubTab: tab,
    requestedSubTabSeq: prev.requestedSubTabSeq + 1
  }))
}

let openRoutingTrafficHandler: (() => void) | null = null

/** 由 `useIslandLivingMotion` 注册「展开并切至分流 → 流量统计」桥接回调。 */
export function registerOpenRoutingTrafficHandler(handler: (() => void) | null): void {
  openRoutingTrafficHandler = handler
}

/** 一键打开【分流 → 流量统计】面板（供收起态高速下载微芯片调用）。 */
export function openRoutingTrafficPanel(): void {
  requestRoutingSubTab('traffic')
  openRoutingTrafficHandler?.()
}
