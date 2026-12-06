import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'

export interface ApprovalCard {
  id: string
  source: 'Codex' | 'DSH' | 'Orca'
  tool: string
  title: string
  details: string
  context: string
  kind: 'approval' | 'questions' | 'notice'
  questions?: IslandQuestion[]
  /** 所属项目名称（可选） */
  projectName?: string
  /** 来源角色标签（如：主会话 / 子代理 / 决策门 / 权限审批） */
  roleLabel?: string
  /** 回复通道模式：direct 直点即回 | jump-confirm 跳转确认 */
  replyMode?: 'direct' | 'jump-confirm' | string
  /** 关联工作树选择器 */
  worktreeSelector?: string | null
  /** 外部会话或提问关联键 */
  externalKey?: string | null
}

export interface IslandQuestion {
  id: string
  header: string
  question: string
  detail: string
  options: { label: string; description: string; recommended?: boolean }[]
  multiSelect: boolean
  fixed: boolean
}

export interface QuestionResponse { id: string; selected: string[]; custom?: string }
export type ApprovalAnswer = 'allow' | 'deny' | 'delegate' | { answers: QuestionResponse[] }

interface Snapshot {
  revision: number
  count: number
  current: ApprovalCard | null
  /** 完整待处理队列（新版宿主提供，旧版缺失时回退为 current 单元素数组） */
  items?: ApprovalCard[]
}

/** 仅用于浏览器实机预览注入模拟 Orca 提问/审批队列，桌面端完全不启用。 */
const browserMockItems = ref<ApprovalCard[]>([])
const browserMockRevision = ref(0)
export const browserLastAnsweredLog = ref<{ id: string; summary: string; at: number } | null>(null)

export function setBrowserMockApprovals(cards: ApprovalCard[]): void {
  if (isDesktop) return
  browserMockItems.value = cards.map(card => ({ ...card }))
  browserMockRevision.value += 1
}

export function clearBrowserMockApprovals(): void {
  if (isDesktop) return
  browserMockItems.value = []
  browserMockRevision.value += 1
}

export function useApprovals(report: (message: string) => void) {
  const snapshot = ref<Snapshot>({ revision: -1, count: 0, current: null })
  const busy = ref(false)
  let disposed = false
  let stop: (() => void) | undefined

  async function refresh() {
    const next = await invokeHost<Snapshot>('approval_snapshot')
    if (!disposed && next.revision >= snapshot.value.revision) snapshot.value = next
  }

  onMounted(async () => {
    if (!isDesktop || getCurrentWindow().label !== 'bar') return
    try {
      stop = await listenHost('approvals-changed', () => {
        void refresh().catch(() => report('无法同步待处理请求'))
      })
      if (disposed) { stop(); return }
      await refresh()
    } catch { report('灵动岛审批暂不可用，请在原应用处理') }
  })
  onBeforeUnmount(() => { disposed = true; stop?.() })

  const items = computed<ApprovalCard[]>(() => {
    if (!isDesktop) {
      void browserMockRevision.value
      return browserMockItems.value
    }
    if (Array.isArray(snapshot.value.items)) return snapshot.value.items
    return snapshot.value.current ? [snapshot.value.current] : []
  })

  async function answer(id: string, decision: ApprovalAnswer): Promise<boolean> {
    if (!isDesktop) {
      const target = browserMockItems.value.find(item => item.id === id)
      if (busy.value || !target) return false
      busy.value = true
      try {
        const summary = typeof decision === 'string'
          ? decision
          : decision.answers
              .map(a => [...a.selected, a.custom?.trim() ?? ''].filter(Boolean).join(', '))
              .filter(Boolean)
              .join(' / ')
        browserLastAnsweredLog.value = { id, summary: summary || '已提交', at: Date.now() }
        browserMockItems.value = browserMockItems.value.filter(item => item.id !== id)
        browserMockRevision.value += 1
        return true
      } finally {
        busy.value = false
      }
    }
    const exists = items.value.some(item => item.id === id) || snapshot.value.current?.id === id
    if (busy.value || !exists) return false
    busy.value = true
    let ok = false
    try {
      await invokeHost('answer_approval', { id, answer: decision })
      ok = true
    } catch (error) {
      report(String(error))
      ok = false
    } finally {
      try { await refresh() } catch { report('无法同步审批结果') }
      busy.value = false
    }
    return ok
  }

  return {
    current: computed(() => (!isDesktop ? (browserMockItems.value[0] ?? null) : snapshot.value.current)),
    items,
    count: computed(() => (!isDesktop ? browserMockItems.value.length : snapshot.value.count)),
    busy,
    answer
  }
}
