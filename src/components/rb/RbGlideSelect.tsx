import { ThemedSelect, type ThemedSelectProps } from '@/components/ThemedSelect'

export { useGlideHighlight } from './useGlideHighlight'

export type RbGlideSelectProps = ThemedSelectProps

/**
 * 磁吸滑行高亮下拉选择器（基于 HRGN 安全 Portal 版 ThemedSelect）。
 */
export function RbGlideSelect(props: RbGlideSelectProps) {
  return <ThemedSelect {...props} />
}

export default RbGlideSelect
