import { useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'

export type MailProvider = 'qq' | 'gmail'
export const providerName: Record<MailProvider, string> = { qq: 'QQ 邮箱', gmail: 'Gmail' }

export interface MailAccount {
  key?: string
  provider: MailProvider
  address: string
  state?: 'connected' | 'connecting' | 'error' | string
  status: string
  lastCheckedAtMs?: number | null
  lastSuccessAtMs?: number | null
  errorSummary?: string | null
  errorDetail?: string | null
  transport?: string | null
}

export interface MailNotice {
  id: string
  provider: MailProvider
  address: string
  accountAddress?: string
  webUrl?: string
  sender: string
  subject: string
  code: string | null
}

function readSafeWindowLabel(): string {
  try {
    return getCurrentWindow().label
  } catch {
    return ''
  }
}

export function useMailList<T>(
  label: 'bar' | 'settings',
  command: string,
  event: string,
  report: (message: string) => void
): T[] {
  const [rows, setRows] = useState<T[]>([])
  const reportRef = useRef(report)
  reportRef.current = report

  useEffect(() => {
    if (readSafeWindowLabel() !== label) return
    let sequence = 0
    let disposed = false
    let stop: (() => void) | undefined

    async function refresh() {
      const request = ++sequence
      try {
        const result = await invokeHost<T[]>(command)
        if (!disposed && request === sequence) setRows(result)
      } catch (error) {
        if (!disposed && request === sequence) reportRef.current(String(error))
      }
    }

    void (async () => {
      try {
        stop = await listenHost(event, () => {
          void refresh()
        })
        if (disposed) {
          stop()
          return
        }
        await refresh()
      } catch (error) {
        if (!disposed) reportRef.current(String(error))
      }
    })()

    return () => {
      disposed = true
      stop?.()
    }
  }, [label, command, event])

  return rows
}
