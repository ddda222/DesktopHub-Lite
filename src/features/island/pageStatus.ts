import { reactive } from 'vue'

/**
 * 灵动岛各页左上角的实时状态文案（替代重复的分类名）。
 * 由各页面组件在自身状态变化时写入，工具栏只读；空字符串表示回退到分类名。
 */
export type IslandStatusPage = 'audio' | 'pack' | 'sticky' | 'clipboard'

export const islandPageStatus = reactive<Record<IslandStatusPage, string>>({
  audio: '',
  pack: '',
  sticky: '',
  clipboard: ''
})

export function setIslandPageStatus(page: IslandStatusPage, text: string): void {
  if (islandPageStatus[page] !== text) islandPageStatus[page] = text
}
