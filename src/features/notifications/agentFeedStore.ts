/**
 * 智能体通知动态流前端 Zustand 状态仓库（权威数据驻留于 Rust `AgentNotificationFeed`）。
 */
import { create } from 'zustand'
import {
  clearAgentFeed,
  dismissAgentFeedItem,
  focusAgentWindow,
  getAgentFeed,
  markAgentFeedRead,
  markAllAgentFeedRead,
  onAgentFeedChanged,
  type AgentFeedItem
} from '@/lib/desktop/desktop'

export interface AgentFeedState {
  items: AgentFeedItem[]
  ready: boolean
}

export const useAgentFeedStore = create<AgentFeedState>()(() => ({
  items: [],
  ready: false
}))

let readyPromise: Promise<void> | null = null
let offChanged: (() => void) | null = null

export function ensureAgentFeedReady(): Promise<void> {
  if (readyPromise) return readyPromise
  readyPromise = (async () => {
    try {
      offChanged = await onAgentFeedChanged((items) => {
        useAgentFeedStore.setState({ items, ready: true })
      })
    } catch {
      /* 忽略事件注册异常，继续尝试读取快照 */
    }
    const items = await getAgentFeed()
    useAgentFeedStore.setState({ items, ready: true })
  })().catch(() => {})
  return readyPromise
}

export function disposeAgentFeed(): void {
  offChanged?.()
  offChanged = null
  readyPromise = null
}

export async function markFeedItemRead(id: string): Promise<void> {
  try {
    const items = await markAgentFeedRead(id)
    useAgentFeedStore.setState({ items })
  } catch {
    /* 静默保留本地快照 */
  }
}

export async function markAllFeedRead(): Promise<void> {
  try {
    const items = await markAllAgentFeedRead()
    useAgentFeedStore.setState({ items })
  } catch {
    /* 静默保留本地快照 */
  }
}

export async function dismissFeedItem(id: string): Promise<void> {
  useAgentFeedStore.setState((prev) => ({
    items: prev.items.filter((item) => item.id !== id)
  }))
  try {
    const items = await dismissAgentFeedItem(id)
    useAgentFeedStore.setState({ items })
  } catch {
    const items = await getAgentFeed()
    useAgentFeedStore.setState({ items })
  }
}

export async function clearAllFeed(): Promise<void> {
  useAgentFeedStore.setState({ items: [] })
  try {
    const items = await clearAgentFeed()
    useAgentFeedStore.setState({ items })
  } catch {
    const items = await getAgentFeed()
    useAgentFeedStore.setState({ items })
  }
}

export async function focusFeedItem(item: AgentFeedItem): Promise<void> {
  if (item.unread) {
    void markFeedItemRead(item.id)
  }
  await focusAgentWindow({
    source: item.source,
    worktreeSelector: item.worktreeSelector ?? null,
    projectName: item.projectName || null,
    pid: item.pid ?? null,
    appHint: item.appHint ?? null
  })
}
