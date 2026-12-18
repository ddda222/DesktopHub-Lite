import { create } from 'zustand'

/**
 * 灵动岛各页左上角的实时状态文案（替代重复的分类名）。
 */
export type IslandStatusPage = 'audio' | 'pack' | 'routing' | 'sticky' | 'clipboard'

interface IslandPageStatusState {
  full: Record<IslandStatusPage, string>
  short: Record<IslandStatusPage, string>
}

export const useIslandPageStatusStore = create<IslandPageStatusState>()(() => ({
  full: {
    audio: '',
    pack: '',
    routing: '',
    sticky: '',
    clipboard: ''
  },
  short: {
    audio: '',
    pack: '',
    routing: '',
    sticky: '',
    clipboard: ''
  }
}))

export function setIslandPageStatus(page: IslandStatusPage, text: string, short: string = text): void {
  const nextShort = text ? short || text : ''
  useIslandPageStatusStore.setState((prev) => {
    if (prev.full[page] === text && prev.short[page] === nextShort) return prev
    return {
      full: { ...prev.full, [page]: text },
      short: { ...prev.short, [page]: nextShort }
    }
  })
}
