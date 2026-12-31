/**
 * 剪贴板空状态：基于全站 QuietEmptyState（原型 C 三卡插画 + 标题 + 说明 + 文字按钮）。
 * 灵动岛剪贴板页与 Win+V 副窗共用。搜索无匹配按原型不显示插画。
 */
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import type { ClipEmptyStateProps } from './types'
import './clip-empty.css'

type EmptyVariant = ClipEmptyStateProps['variant']

const COPY: Record<EmptyVariant, { title: string; desc: string }> = {
  history: {
    title: '还没有剪贴板记录',
    desc: '复制文字、链接或截图后，会按时间出现在这里'
  },
  paused: {
    title: '已暂停记录',
    desc: '恢复记录后，新复制的内容会出现在这里'
  },
  search: {
    title: '没有匹配的内容',
    desc: '换个关键词，或按 Esc 清除搜索'
  },
  snippets: {
    title: '还没有短语',
    desc: '把常用的回复、地址或账号存成短语，一键粘贴'
  }
}

interface EmptyAction {
  id: 'go-snippets' | 'clear-search' | 'create-snippet'
  label: string
  run: () => void
}

function resolveAction(props: ClipEmptyStateProps): EmptyAction | null {
  const { variant, onGoSnippets, onClearSearch, onCreateSnippet } = props
  if ((variant === 'history' || variant === 'paused') && onGoSnippets) {
    return { id: 'go-snippets', label: '去看短语', run: onGoSnippets }
  }
  if (variant === 'search' && onClearSearch) {
    return { id: 'clear-search', label: '清除搜索', run: onClearSearch }
  }
  if (variant === 'snippets' && onCreateSnippet) {
    return { id: 'create-snippet', label: '新建短语', run: onCreateSnippet }
  }
  return null
}

export function ClipEmptyState(props: ClipEmptyStateProps) {
  const { variant, compact = false } = props
  const copy = COPY[variant]
  const action = resolveAction(props)

  return (
    <QuietEmptyState
      art={variant === 'search' ? null : undefined}
      title={copy.title}
      description={copy.desc}
      compact={compact}
      dataAttrs={{ 'data-dhl-part': 'clip-empty', 'data-variant': variant }}
      action={
        action
          ? { label: action.label, onClick: action.run, dataAttrs: { 'data-clip-action': action.id } }
          : undefined
      }
    />
  )
}

export default ClipEmptyState
