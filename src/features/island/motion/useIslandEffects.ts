import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { createIslandPhysics } from './physics'

export type IslandCueKind = 'launch' | 'notice' | 'loading' | 'complete'
export type IslandCue = { kind: IslandCueKind; sequence: number }

export function useIslandEffects(
  panelRef: RefObject<HTMLElement | null>,
  tucked: boolean,
  reduced: boolean,
  material: boolean
) {
  const [inView, setInView] = useState(false)
  const [documentVisible, setDocumentVisible] = useState(!document.hidden)
  const [nativeVisible, setNativeVisible] = useState(false)
  const [plainMaterial, setPlainMaterial] = useState(() =>
    matchMedia('(forced-colors: active), (prefers-contrast: more), (prefers-reduced-transparency: reduce)').matches
  )
  const [cue, setCue] = useState<IslandCue | null>(null)

  const quality: 'low' | 'full' = useMemo(() => {
    const lowCores = navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4
    const lowMem = ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4
    return lowCores || lowMem ? 'low' : 'full'
  }, [])

  const active = documentVisible && nativeVisible && inView && !tucked && !reduced && !plainMaterial

  const seqRef = useRef(0)
  const activeRef = useRef(active)
  const materialRef = useRef(material)
  const physicsRef = useRef<ReturnType<typeof createIslandPhysics> | null>(null)

  activeRef.current = active
  materialRef.current = material

  const signal = useCallback((kind: IslandCueKind) => {
    if (activeRef.current && materialRef.current) {
      seqRef.current += 1
      setCue({ kind, sequence: seqRef.current })
    }
  }, [])

  useEffect(() => {
    physicsRef.current?.setEnabled(active && quality === 'full')
    if (!active) setCue(null)
  }, [active, quality])

  useEffect(() => {
    if (!material) setCue(null)
  }, [material])

  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return

    let disposed = false
    let unlisten: (() => void) | undefined
    const contrast = matchMedia(
      '(forced-colors: active), (prefers-contrast: more), (prefers-reduced-transparency: reduce)'
    )
    const updateVisibility = () => setDocumentVisible(!document.hidden)
    const updateContrast = () => setPlainMaterial(contrast.matches)

    const physics = createIslandPhysics(panel)
    physicsRef.current = physics
    physics.setEnabled(activeRef.current && quality === 'full')

    const observer = new IntersectionObserver((entries) => {
      setInView(entries.at(-1)?.isIntersecting ?? false)
    })
    observer.observe(panel)

    document.addEventListener('visibilitychange', updateVisibility)
    contrast.addEventListener('change', updateContrast)

    let generation = 0
    void (async () => {
      try {
        const bar = getCurrentWindow()
        const stop = await bar.listen<boolean>('island-visibility', ({ payload: shown }) => {
          generation += 1
          if (!disposed) setNativeVisible(shown)
        })
        if (disposed) {
          stop()
          return
        }
        unlisten = stop
        const current = generation
        const shown = await bar.isVisible()
        if (!disposed && current === generation) setNativeVisible(shown)
      } catch {
        if (!disposed && !generation) setNativeVisible(!document.hidden)
      }
    })()

    return () => {
      disposed = true
      observer.disconnect()
      unlisten?.()
      physics.dispose()
      physicsRef.current = null
      document.removeEventListener('visibilitychange', updateVisibility)
      contrast.removeEventListener('change', updateContrast)
    }
  }, [panelRef, quality])

  return { active, cue, signal, quality, plainMaterial }
}
