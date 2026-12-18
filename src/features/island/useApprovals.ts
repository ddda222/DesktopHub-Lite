import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'

export interface ApprovalCard {
  id: string
  source: 'Codex' | 'DSH' | 'Orca'
  tool: string
  title: string
  details: string
  context: string
  kind: 'approval' | 'questions' | 'notice'
  questions?: IslandQuestion[]
  projectName?: string
  roleLabel?: string
  replyMode?: 'direct' | 'jump-confirm' | string
  worktreeSelector?: string | null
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

export interface QuestionResponse {
  id: string
  selected: string[]
  custom?: string
}

export type ApprovalAnswer = 'allow' | 'deny' | 'delegate' | { answers: QuestionResponse[] }

interface Snapshot {
  revision: number
  count: number
  current: ApprovalCard | null
  items?: ApprovalCard[]
}

export function useApprovals(report: (message: string) => void) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ revision: -1, count: 0, current: null })
  const [busy, setBusy] = useState(false)
  const reportRef = useRef(report)
  reportRef.current = report
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const busyRef = useRef(busy)
  busyRef.current = busy

  const refresh = useCallback(async () => {
    const next = await invokeHost<Snapshot>('approval_snapshot')
    setSnapshot((prev) => (next.revision >= prev.revision ? next : prev))
  }, [])

  useEffect(() => {
    if (getCurrentWindow().label !== 'bar') return
    let disposed = false
    let stop: (() => void) | undefined

    void (async () => {
      try {
        stop = await listenHost('approvals-changed', () => {
          if (!disposed) {
            void refresh().catch(() => reportRef.current('无法同步待处理请求'))
          }
        })
        if (disposed) {
          stop()
          return
        }
        await refresh()
      } catch {
        if (!disposed) reportRef.current('灵动岛审批暂不可用，请在原应用处理')
      }
    })()

    return () => {
      disposed = true
      stop?.()
    }
  }, [refresh])

  const items = useMemo<ApprovalCard[]>(() => {
    if (Array.isArray(snapshot.items)) return snapshot.items
    return snapshot.current ? [snapshot.current] : []
  }, [snapshot])

  const answer = useCallback(
    async (id: string, decision: ApprovalAnswer): Promise<boolean> => {
      const snap = snapshotRef.current
      const list = Array.isArray(snap.items) ? snap.items : snap.current ? [snap.current] : []
      const exists = list.some((item) => item.id === id) || snap.current?.id === id
      if (busyRef.current || !exists) return false
      setBusy(true)
      let ok = false
      try {
        await invokeHost('answer_approval', { id, answer: decision })
        ok = true
      } catch (error) {
        reportRef.current(String(error))
        ok = false
      } finally {
        try {
          await refresh()
        } catch {
          reportRef.current('无法同步审批结果')
        }
        setBusy(false)
      }
      return ok
    },
    [refresh]
  )

  return {
    current: snapshot.current,
    items,
    count: snapshot.count,
    busy,
    answer
  }
}
