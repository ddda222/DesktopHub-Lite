import { useEffect, useRef } from 'react'

/**
 * 灵动岛内局部浮层（抽屉、覆盖层等）的 Escape 分层注册表。
 * 全局 Escape 处理在收起灵动岛之前先询问最顶层局部浮层；
 * 局部浮层消费后仅关闭自身，不折叠灵动岛。
 */
type EscapeLayerHandler = () => void

interface EscapeLayerEntry {
  handler: EscapeLayerHandler
}

const escapeLayers: EscapeLayerEntry[] = []

export function pushEscapeLayer(handler: EscapeLayerHandler): () => void {
  const entry: EscapeLayerEntry = { handler }
  escapeLayers.push(entry)
  return () => {
    const index = escapeLayers.indexOf(entry)
    if (index >= 0) escapeLayers.splice(index, 1)
  }
}

export function runTopEscapeLayer(): boolean {
  const top = escapeLayers[escapeLayers.length - 1]
  if (!top) return false
  top.handler()
  return true
}

export function useEscapeLayer(active: boolean, handler: EscapeLayerHandler): void {
  const handlerRef = useRef(handler)
  handlerRef.current = handler
  useEffect(() => {
    if (!active) return
    return pushEscapeLayer(() => handlerRef.current())
  }, [active])
}
