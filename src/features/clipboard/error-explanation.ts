import { useCallback, useRef, useState } from 'react'
import { invokeHost } from '@/lib/desktop/desktop'

export interface ErrorExplanationState {
  id: string
  result: string
  draft: string
  question: string
  answer: string
  busy: boolean
  error: string
}

export function useErrorExplanation() {
  const [explanation, setExplanation] = useState<ErrorExplanationState | null>(null)
  const currentRef = useRef<ErrorExplanationState | null>(null)
  currentRef.current = explanation

  const submit = useCallback(async (override?: ErrorExplanationState) => {
    const current = override ?? currentRef.current
    if (!current || current.busy || current.answer) return
    const question = current.draft.trim()
    if (current.result && !question) return
    const activeId = current.id
    setExplanation((prev) => (prev && prev.id === activeId ? { ...prev, busy: true, error: '' } : prev))
    try {
      const reply = await invokeHost<string>('explain_clipboard_error', {
        id: current.id,
        followUp: current.result ? { explanation: current.result, question } : null
      })
      setExplanation((prev) => {
        if (!prev || prev.id !== activeId) return prev
        if (prev.result) {
          return { ...prev, question, answer: reply, busy: false }
        }
        return { ...prev, result: reply, busy: false }
      })
    } catch (error) {
      setExplanation((prev) =>
        prev && prev.id === activeId ? { ...prev, error: String(error), busy: false } : prev
      )
    }
  }, [])

  const start = useCallback(
    (id: string) => {
      if (currentRef.current?.id === id) return
      const next: ErrorExplanationState = {
        id,
        result: '',
        draft: '',
        question: '',
        answer: '',
        busy: false,
        error: ''
      }
      currentRef.current = next
      setExplanation(next)
      return submit(next)
    },
    [submit]
  )

  const setDraft = useCallback((draft: string) => {
    setExplanation((prev) => (prev ? { ...prev, draft } : prev))
  }, [])

  const close = useCallback(() => {
    currentRef.current = null
    setExplanation(null)
  }, [])

  return { explanation, start, submit, setDraft, close }
}
