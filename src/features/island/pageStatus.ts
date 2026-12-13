import { reactive } from 'vue'

/**
 * 灵动岛各页左上角的实时状态文案（替代重复的分类名）。
 * 由各页面组件在自身状态变化时写入，工具栏只读；空字符串表示回退到分类名。
 */
export type IslandStatusPage = 'audio' | 'pack' | 'routing' | 'sticky' | 'clipboard'

export const islandPageStatus = reactive<Record<IslandStatusPage, string>>({
  audio: '',
  pack: '',
  routing: '',
  sticky: '',
  clipboard: ''
})

/**
 * 最短状态（2～4 字，如「未连接」「已暂停」「3/5」）：供 dock 图标坞旁 52px 定宽槽使用，
 * 完整句子由工具栏放进原生 title 悬停提示；未提供时回退为完整句子。
 */
export const islandPageStatusShort = reactive<Record<IslandStatusPage, string>>({
  audio: '',
  pack: '',
  routing: '',
  sticky: '',
  clipboard: ''
})

/** text 为完整句子（dual / rail 顶标题与悬停提示），short 为最短状态（dock）；text 为空时两者一并清空。 */
export function setIslandPageStatus(page: IslandStatusPage, text: string, short: string = text): void {
  if (islandPageStatus[page] !== text) islandPageStatus[page] = text
  const nextShort = text ? short || text : ''
  if (islandPageStatusShort[page] !== nextShort) islandPageStatusShort[page] = nextShort
}
