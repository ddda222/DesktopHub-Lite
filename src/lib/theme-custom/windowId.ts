/**
 * `data-dhl-window` 标识解析（入口同步使用的轻量模块）。
 *
 * 从 semanticCatalog 拆出，避免 main.tsx 为了这一个映射函数把整份语义目录打进每个窗口的入口包；
 * semanticCatalog 仍原样转出本函数，既有调用方与单测不受影响。
 */
import type { DhlWindowId } from './semanticCatalog'

/** 将 `src/main.tsx` 中的内部 shell 路由名映射为对外稳定的 `data-dhl-window` 标识。 */
export function resolveDhlWindowId(shell: string): DhlWindowId {
  switch (shell) {
    case 'settings':
      return 'settings'
    case 'clipboard-popup':
      return 'clipboard-popup'
    case 'alt-tab-switcher':
      return 'alt-tab-switcher'
    case 'sticky-note':
      return 'sticky'
    case 'quick-look':
    case 'image-preview':
      return 'preview'
    case 'translation':
      return 'translation'
    case 'pop':
      return 'pop'
    case 'pin-image':
      return 'pin-image'
    case 'capture':
      return 'capture'
    case 'bar':
    default:
      return 'bar'
  }
}
