import { RbSquishSwitch, type RbSquishSwitchProps } from '@/components/rb/RbSquishSwitch'
import { playUiMicroSound } from '@/lib/cueSounds'
import { useHubStore } from '@/store'

export type MotionSwitchProps = RbSquishSwitchProps

/**
 * 全软件统一开关原语（内部已升级为 React Bits 果冻横向挤压 RbSquishSwitch，并接入克制的切换微音效）。
 */
export function MotionSwitch({ onToggle, checked, ...rest }: MotionSwitchProps) {
  const handleToggle = onToggle
    ? () => {
        const ui = useHubStore.getState().ui
        playUiMicroSound(
          checked ? 'toggle-off' : 'toggle-on',
          ui.soundPreferences,
          Boolean(ui.islandAppearance.hideFromCapture)
        )
        onToggle()
      }
    : undefined
  return <RbSquishSwitch {...rest} checked={checked} onToggle={handleToggle} />
}

export default MotionSwitch
