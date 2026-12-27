import { useState } from 'react'
import { motion } from 'motion/react'
import Icon from '@/components/Icon'
import { useRbReducedMotion } from './reducedMotion'

export interface RbAgentGateActionProps {
  mode: 'approval' | 'notice'
  sourceLabel: string
  disabled: boolean
  busy: boolean
  onAllow?: () => void
  onDeny?: () => void
  onDelegate: () => void
  onFocusSource?: () => void
}

/**
 * 智能体审批与确认弹性操作行（汲取 AgentGate 放行/拒绝弹性按压与确认反馈手感）：
 * - 完整保留全部既有 Orca 审批业务回调与文案；
 * - 固定按钮占位盒，瞬态确认反馈 0px 布局抖动。
 */
export function RbAgentGateAction({
  mode,
  sourceLabel,
  disabled,
  busy,
  onAllow,
  onDeny,
  onDelegate,
  onFocusSource
}: RbAgentGateActionProps) {
  const reduced = useRbReducedMotion()
  const [picked, setPicked] = useState<'allow' | 'deny' | 'delegate' | null>(null)
  const tapSpring = reduced
    ? undefined
    : { scale: 0.96, transition: { type: 'spring' as const, duration: 0.16, bounce: 0.12 } }

  const handleAction = (kind: 'allow' | 'deny' | 'delegate', fn?: () => void) => {
    if (disabled || busy) return
    setPicked(kind)
    fn?.()
  }

  if (mode === 'notice') {
    return (
      <footer className="rb-agent-gate-actions">
        <span className="context mr-auto text-xs text-ink-2">
          {sourceLabel === 'Orca'
            ? '可在 Orca 窗口中继续处理'
            : `可在 ${sourceLabel} 对话中回答`}
        </span>
        <motion.button
          type="button"
          whileTap={disabled ? undefined : tapSpring}
          className="dhl-btn dhl-btn-secondary dhl-btn-md"
          disabled={disabled}
          onClick={() => handleAction('delegate', onDelegate)}
        >
          知道了
        </motion.button>
        <motion.button
          type="button"
          whileTap={disabled ? undefined : tapSpring}
          className="allow rb-specular-btn dhl-btn dhl-btn-primary dhl-btn-md"
          disabled={disabled}
          onClick={() => handleAction('allow', onFocusSource)}
        >
          <Icon name="external" size={13} />
          <span>唤出 {sourceLabel}</span>
        </motion.button>
      </footer>
    )
  }

  return (
    <footer className="rb-agent-gate-actions">
      <motion.button
        type="button"
        whileTap={disabled ? undefined : tapSpring}
        className="delegate dhl-btn dhl-btn-secondary dhl-btn-md"
        disabled={disabled}
        onClick={() => handleAction('delegate', onDelegate)}
      >
        回原应用审批
      </motion.button>
      <motion.button
        type="button"
        whileTap={disabled ? undefined : tapSpring}
        data-picked={picked === 'deny' ? 'true' : undefined}
        className="deny dhl-btn dhl-btn-danger dhl-btn-md"
        disabled={disabled}
        onClick={() => handleAction('deny', onDeny)}
      >
        <Icon name="close" size={14} />
        <span>拒绝本次</span>
      </motion.button>
      <motion.button
        type="button"
        whileTap={disabled ? undefined : tapSpring}
        data-picked={picked === 'allow' ? 'true' : undefined}
        className="allow dhl-btn dhl-btn-primary dhl-btn-md"
        disabled={disabled}
        onClick={() => handleAction('allow', onAllow)}
      >
        <Icon name="check" size={14} />
        <span>允许本次</span>
      </motion.button>
    </footer>
  )
}

export default RbAgentGateAction
