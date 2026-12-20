/**
 * 正式版全局快捷键实体键帽录制器：
 * - 点击键帽舞台或「录制」后直接按键盘组合键生成实体键帽，无需手敲 `Ctrl+Shift+V`；
 * - 支持唤出图标条 / 剪贴板 / 翻译 / 截图识字全部 4 组快捷键，提供单条「清空（禁用）」与底部「恢复默认」；
 * - 实时检测重复组合键冲突；切换分区、窗口隐藏或失焦时自动停录并释放捕获监听器。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { gsap } from '@/lib/gsapMotion'
import { useHubStore } from '@/store'

export interface ShortcutModel {
  bar: string
  clipboard: string
  translation: string
}

export interface FullShortcutModel extends ShortcutModel {
  ocr: string
}

/** 与 Rust 宿主 `desktop_support.rs` 严格对齐的默认四组全局快捷键。 */
export const DEFAULT_SHORTCUTS: Readonly<FullShortcutModel> = {
  bar: 'Ctrl+Alt+Space',
  clipboard: 'Ctrl+Shift+V',
  translation: 'Ctrl+Shift+F',
  ocr: 'Ctrl+Shift+O'
}

/** 检测四组全局快捷键中是否存在大小写不敏感的重复非空组合键。 */
export function findDuplicateShortcuts(model: Partial<FullShortcutModel>): Set<string> {
  const counts = new Map<string, number>()
  for (const key of ['bar', 'clipboard', 'translation', 'ocr'] as const) {
    const normalized = (model[key] ?? '').trim().toLowerCase()
    if (!normalized) continue
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1)
  }
  return new Set(
    Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([value]) => value)
  )
}

export interface ShortcutDeckProps {
  value: FullShortcutModel
  onChange: (value: FullShortcutModel) => void
  disabled?: boolean
  /** 当前所在分区/窗口是否处于活跃可见状态；变为 false 时自动停止录制并卸载捕获监听。 */
  active?: boolean
}

export interface ShortcutDeckHandle {
  stopRecording: () => void
}

const ITEMS: { key: keyof FullShortcutModel; title: string }[] = [
  { key: 'bar', title: '唤出图标条' },
  { key: 'clipboard', title: '剪贴板历史' },
  { key: 'translation', title: '快速翻译' },
  { key: 'ocr', title: '截图识字' }
]

const SHORTCUT_KEYS = ['bar', 'clipboard', 'translation', 'ocr'] as const

function splitCaps(combo: string): string[] {
  return combo
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
}

function formatCapLabel(cap: string): string {
  return cap.toLowerCase() === 'super' ? 'Win' : cap
}

const IGNORED_MAIN_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'PrintScreen',
  'Pause',
  'ContextMenu',
  'Process',
  'Dead',
  'Unidentified'
])

function normalizeMainKey(event: KeyboardEvent): string | null {
  const { key, code } = event
  if (IGNORED_MAIN_KEYS.has(key)) return null
  if (code === 'Space' || key === ' ') return 'Space'
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (key.length === 1) return key.toUpperCase()
  if (/^F\d{1,2}$/i.test(key)) return key.toUpperCase()
  const aliases: Record<string, string> = {
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete'
  }
  return aliases[key] ?? key
}

export const ShortcutDeck = forwardRef<ShortcutDeckHandle, ShortcutDeckProps>(function ShortcutDeck(
  { value, onChange, disabled = false, active = true },
  ref
) {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const [recordingKey, setRecordingKey] = useState<keyof FullShortcutModel | null>(null)
  const [livePreview, setLivePreview] = useState<string[]>([])

  const recordingKeyRef = useRef<keyof FullShortcutModel | null>(null)
  recordingKeyRef.current = recordingKey
  const valueRef = useRef(value)
  valueRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const rowRefs = useRef<Partial<Record<keyof FullShortcutModel, HTMLDivElement | null>>>({})
  const prevDuplicatesRef = useRef<Set<string>>(new Set())

  const duplicateKeys = useMemo(() => findDuplicateShortcuts(value), [value])

  useEffect(() => {
    const prev = prevDuplicatesRef.current
    prevDuplicatesRef.current = duplicateKeys
    if (reducedMotion) return
    for (const key of SHORTCUT_KEYS) {
      const combo = (value[key] ?? '').trim().toLowerCase()
      if (!combo || !duplicateKeys.has(combo) || prev.has(combo)) continue
      const el = rowRefs.current[key]
      if (el) {
        gsap.fromTo(
          el,
          { x: 0 },
          { x: 6, duration: 0.36, ease: 'hubWiggleReject', clearProps: 'transform' }
        )
      }
    }
  }, [duplicateKeys, reducedMotion, value])

  const isDefaultShortcuts = useMemo(
    () => SHORTCUT_KEYS.every((key) => (value[key] ?? '').trim() === DEFAULT_SHORTCUTS[key]),
    [value]
  )

  const listenersRef = useRef<{
    keydown: ((e: KeyboardEvent) => void) | null
    keyup: ((e: KeyboardEvent) => void) | null
    blur: (() => void) | null
  }>({ keydown: null, keyup: null, blur: null })

  const stopRecording = useCallback(() => {
    setRecordingKey(null)
    recordingKeyRef.current = null
    setLivePreview([])
    if (listenersRef.current.keydown) {
      window.removeEventListener('keydown', listenersRef.current.keydown, true)
      listenersRef.current.keydown = null
    }
    if (listenersRef.current.keyup) {
      window.removeEventListener('keyup', listenersRef.current.keyup, true)
      listenersRef.current.keyup = null
    }
    if (listenersRef.current.blur) {
      window.removeEventListener('blur', listenersRef.current.blur)
      listenersRef.current.blur = null
    }
  }, [])

  function startRecording(key: keyof FullShortcutModel): void {
    if (disabled) return
    if (recordingKeyRef.current === key) {
      stopRecording()
      return
    }
    stopRecording()
    setRecordingKey(key)
    recordingKeyRef.current = key
    setLivePreview([])

    const onKeydown = (event: KeyboardEvent) => {
      const activeKey = recordingKeyRef.current
      if (!activeKey) return
      event.preventDefault()
      event.stopPropagation()

      if (event.key === 'Escape') {
        stopRecording()
        return
      }

      const modifiers: string[] = []
      if (event.ctrlKey) modifiers.push('Ctrl')
      if (event.altKey) modifiers.push('Alt')
      if (event.shiftKey) modifiers.push('Shift')
      if (event.metaKey) modifiers.push('Super')

      const mainKey = normalizeMainKey(event)
      setLivePreview(mainKey ? [...modifiers, mainKey] : modifiers)

      if (mainKey && (modifiers.length > 0 || /^F\d{1,2}$/.test(mainKey))) {
        const combo = [...modifiers, mainKey].join('+')
        onChangeRef.current({ ...valueRef.current, [activeKey]: combo })
        stopRecording()
      }
    }

    const onKeyup = (event: KeyboardEvent) => {
      if (!recordingKeyRef.current) return
      const modifiers: string[] = []
      if (event.ctrlKey) modifiers.push('Ctrl')
      if (event.altKey) modifiers.push('Alt')
      if (event.shiftKey) modifiers.push('Shift')
      if (event.metaKey) modifiers.push('Super')
      setLivePreview(modifiers)
    }

    const onBlur = () => {
      stopRecording()
    }

    listenersRef.current = { keydown: onKeydown, keyup: onKeyup, blur: onBlur }
    window.addEventListener('keydown', onKeydown, true)
    window.addEventListener('keyup', onKeyup, true)
    window.addEventListener('blur', onBlur)
  }

  function clearShortcut(key: keyof FullShortcutModel): void {
    if (disabled) return
    if (recordingKeyRef.current === key) stopRecording()
    if (!value[key]) return
    onChange({ ...value, [key]: '' })
  }

  function restoreDefaults(): void {
    if (disabled) return
    stopRecording()
    onChange({ ...DEFAULT_SHORTCUTS })
  }

  function hasConflict(combo: string): boolean {
    return duplicateKeys.has((combo ?? '').trim().toLowerCase())
  }

  useEffect(() => {
    if ((!active || disabled) && recordingKeyRef.current !== null) {
      stopRecording()
    }
  }, [active, disabled, stopRecording])

  useEffect(() => stopRecording, [stopRecording])

  useImperativeHandle(ref, () => ({ stopRecording }), [stopRecording])

  return (
    <div className="shortcut-deck">
      <div className="list-box lg-glass-card rounded-card overflow-hidden">
        {ITEMS.map((item) => {
          const combo = value[item.key]
          const isRecording = recordingKey === item.key
          const conflict = hasConflict(combo)
          const caps = splitCaps(combo)
          return (
            <div
              key={item.key}
              ref={(el) => {
                rowRefs.current[item.key] = el
              }}
              className={`set-row deck-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3${isRecording ? ' is-recording' : ''}${conflict ? ' is-conflict' : ''}`}
            >
              <div className="deck-info">
                <div className="deck-title-row">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">{item.title}</span>
                  {isRecording ? (
                    <span className="deck-tag is-live">按下组合键… Esc 取消</span>
                  ) : conflict ? (
                    <span className="deck-tag is-conflict">组合键冲突</span>
                  ) : null}
                </div>
              </div>

              <div className="deck-controls">
                <button
                  type="button"
                  className="keycap-stage"
                  disabled={disabled}
                  aria-pressed={isRecording}
                  aria-label={`${item.title} 快捷键：${combo || '未设置'}，点击录制`}
                  title={isRecording ? '直接按下组合键，Esc 取消' : '点击后直接按键盘组合键录制'}
                  onClick={() => startRecording(item.key)}
                >
                  {isRecording ? (
                    livePreview.length ? (
                      livePreview.map((cap, idx) => (
                        <kbd key={`${cap}-${idx}`} className="keycap is-live">
                          {formatCapLabel(cap)}
                        </kbd>
                      ))
                    ) : (
                      <span className="listen-placeholder">按修饰键 + 主键…</span>
                    )
                  ) : caps.length ? (
                    caps.map((cap, idx) => (
                      <kbd key={`${cap}-${idx}`} className="keycap">
                        {formatCapLabel(cap)}
                      </kbd>
                    ))
                  ) : (
                    <span className="listen-placeholder is-empty">未设置</span>
                  )}
                </button>

                <button
                  type="button"
                  className={`btn btn-sm min-h-[26px] py-1 px-2 inline-flex items-center justify-center gap-1 shrink-0 text-sm border rounded-chip cursor-pointer transition-[background,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease)] ${isRecording ? 'btn-accent bg-accent text-accent-text border-transparent font-semibold hover:enabled:bg-accent-hover' : 'font-medium text-ink border-line-strong bg-surface-2 hover:enabled:bg-[var(--hover)]'}`}
                  disabled={disabled}
                  onClick={() => startRecording(item.key)}
                >
                  {isRecording ? '取消' : '录制'}
                </button>

                <button
                  type="button"
                  className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                  disabled={disabled || !combo?.trim()}
                  aria-label={`清空并禁用${item.title}快捷键`}
                  title="清空以禁用此快捷键"
                  onClick={() => clearShortcut(item.key)}
                >
                  清空
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="deck-footer">
        <button
          type="button"
          className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
          disabled={disabled || isDefaultShortcuts}
          onClick={restoreDefaults}
        >
          恢复默认
        </button>
      </div>
    </div>
  )
})

export default ShortcutDeck
