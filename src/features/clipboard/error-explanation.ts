import { useCallback, useEffect, useRef, useState } from 'react'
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
  const reqSeqRef = useRef(0)
  currentRef.current = explanation

  useEffect(() => {
    return () => {
      reqSeqRef.current += 1
    }
  }, [])

  const submit = useCallback(async (override?: ErrorExplanationState) => {
    const current = override ?? currentRef.current
    if (!current || current.busy || current.answer) return
    const question = current.draft.trim()
    if (current.result && !question) return
    const activeId = current.id
    const seq = ++reqSeqRef.current
    setExplanation((prev) => (prev && prev.id === activeId ? { ...prev, busy: true, error: '' } : prev))
    try {
      const reply = await invokeHost<string>('explain_clipboard_error', {
        id: current.id,
        followUp: current.result ? { explanation: current.result, question } : null
      })
      if (seq !== reqSeqRef.current) return
      setExplanation((prev) => {
        if (!prev || prev.id !== activeId) return prev
        if (prev.result) {
          return { ...prev, question, answer: reply, busy: false }
        }
        return { ...prev, result: reply, busy: false }
      })
    } catch (error) {
      if (seq !== reqSeqRef.current) return
      setExplanation((prev) =>
        prev && prev.id === activeId ? { ...prev, error: String(error), busy: false } : prev
      )
    }
  }, [])

  const start = useCallback(
    (id: string) => {
      if (currentRef.current?.id === id) return
      reqSeqRef.current += 1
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
    reqSeqRef.current += 1
    currentRef.current = null
    setExplanation(null)
  }, [])

  return { explanation, start, submit, setDraft, close }
}
