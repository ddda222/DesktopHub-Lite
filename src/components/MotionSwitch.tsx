import { RbSquishSwitch, type RbSquishSwitchProps } from '@/components/rb/RbSquishSwitch'

export type MotionSwitchProps = RbSquishSwitchProps

/**
 * 全软件统一开关原语（内部已升级为 React Bits 果冻横向挤压 RbSquishSwitch）。
 */
export function MotionSwitch(props: MotionSwitchProps) {
  return <RbSquishSwitch {...props} />
}

export default MotionSwitch
