/**
 * 跨配置两级出口选择器（直连 / 跟随默认 / 拒绝 + 配置列表 → 自动选优或具体节点）。
 *
 * 交互与主题约束：
 * - 弹层挂载在 `.routing-panel` 内部受限区域，避免触发灵动岛窗口失焦或误收起；
 * - 接入全局 `useEscapeLayer`，支持按 `Esc` 优先关闭选择器；
 * - 100% 复用全局主题 CSS 变量（适配全部 4 套互斥主题），直连保留语义绿、拒绝保留语义红；
 * - 无长篇说明文案、无多余 hover tooltip，列表保持单一内部滚动区。
 */
import { useEffect, useMemo, useState } from 'react'
import Icon from '@/components/Icon'
import { UiButton } from '@/components/UiButton'
import { useEscapeLayer } from '@/lib/escapeLayers'
import {
  filterProfileNodes,
  formatOutletShortLabel,
  formatProfileRemaining,
  formatProtocolTag,
  isSameOutlet,
  outletToneKind,
  resolveOutletStatus
} from './routingHealth'
import type { FlClashProfileCatalogItem, RouteOutletSpec } from './types'

export interface OutletTriggerButtonProps {
  outlet: RouteOutletSpec | null | undefined
  fallbackTarget?: string | null
  profiles: readonly FlClashProfileCatalogItem[]
  disabled?: boolean
  compact?: boolean
  maxWidthClass?: string
  ariaLabel: string
  onClick: () => void
}

/** 紧凑单行出口触发胶囊（用于快捷切换行、规则行、表单与默认出口栏）。 */
export function OutletTriggerButton({
  outlet,
  fallbackTarget,
  profiles,
  disabled = false,
  compact = false,
  maxWidthClass = 'max-w-[148px]',
  ariaLabel,
  onClick
}: OutletTriggerButtonProps) {
  const effective: RouteOutletSpec = outlet ?? { kind: 'default' }
  const status = resolveOutletStatus(outlet, profiles)
  const tone = outletToneKind(effective)
  const label = formatOutletShortLabel(outlet, profiles, fallbackTarget)

  const toneClass =
    status.kind === 'profile_missing' || status.kind === 'profile_error'
      ? 'border-danger/40 bg-danger-weak text-danger'
      : status.kind === 'node_missing'
        ? 'border-warning/40 bg-warning-weak text-warning'
        : tone === 'direct'
          ? 'border-success/35 bg-success-weak text-success'
          : tone === 'reject'
            ? 'border-danger/35 bg-danger-weak text-danger'
            : 'lg-glass-chip text-ink hover:text-ink'

  const dotClass =
    status.kind === 'profile_missing' || status.kind === 'profile_error'
      ? 'bg-danger'
      : status.kind === 'node_missing'
        ? 'bg-warning'
        : tone === 'direct'
          ? 'bg-success'
          : tone === 'reject'
            ? 'bg-danger'
            : 'bg-accent'

  return (
    <button
      type="button"
      className={`outlet-trigger inline-flex flex-none items-center gap-1.5 rounded-full border font-medium whitespace-nowrap transition-opacity hover:opacity-90 disabled:opacity-45 disabled:pointer-events-none cursor-pointer ${
        compact ? 'h-6 px-2 text-ctrl' : 'h-6 px-2.5 text-ctrl'
      } ${maxWidthClass} ${toneClass}`}
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotClass}`} aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
      <Icon name="chevron-down" size={10} className="flex-none opacity-65" />
    </button>
  )
}

export interface OutletCascadeSheetProps {
  open: boolean
  title: string
  current: RouteOutletSpec | null | undefined
  profiles: readonly FlClashProfileCatalogItem[]
  allowDefault?: boolean
  allowDirect?: boolean
  allowReject?: boolean
  onSelect: (outlet: RouteOutletSpec) => void
  onClose: () => void
}

/** 面板内两级级联选择器浮层：顶排快捷出口 + 左栏配置列表 + 右栏自动选优与节点列表。 */
export function OutletCascadeSheet({
  open,
  title,
  current,
  profiles,
  allowDefault = true,
  allowDirect = true,
  allowReject = true,
  onSelect,
  onClose
}: OutletCascadeSheetProps) {
  const [selectedProfileId, setSelectedProfileId] = useState<string>('')
  const [nodeQuery, setNodeQuery] = useState('')

  useEscapeLayer(open, onClose)

  useEffect(() => {
    if (!open) return
    setNodeQuery('')
    if (
      current &&
      (current.kind === 'profile_auto' || current.kind === 'profile_node') &&
      profiles.some((p) => p.profileId === current.profileId)
    ) {
      setSelectedProfileId(current.profileId)
      return
    }
    const active = profiles.find((p) => p.isActive)
    setSelectedProfileId(active?.profileId ?? profiles[0]?.profileId ?? '')
  }, [open, current, profiles])

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.profileId === selectedProfileId) ?? profiles[0] ?? null,
    [profiles, selectedProfileId]
  )

  const filteredNodes = useMemo(
    () => (selectedProfile ? filterProfileNodes(selectedProfile.nodes, nodeQuery) : []),
    [selectedProfile, nodeQuery]
  )

  if (!open) return null

  const quickBtnBase =
    'inline-flex h-6 items-center justify-center gap-1 rounded-control border px-2.5 text-ctrl font-medium whitespace-nowrap transition-colors cursor-pointer'

  return (
    <div
      data-fx-ignore="true"
      className="routing-outlet-sheet absolute inset-0 z-40 flex flex-col gap-2 rounded-card p-3 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="flex flex-none items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-semibold text-ink">{title}</span>
        <UiButton
          variant="ghost"
          size="sm"
          iconOnly
          aria-label="关闭出口选择器"
          onClick={onClose}
        >
          <Icon name="close" size={12} />
        </UiButton>
      </div>

      {allowDirect || allowDefault || allowReject ? (
        <div className="flex flex-none items-center gap-1.5 flex-wrap">
          {allowDirect ? (
            <button
              type="button"
              className={`${quickBtnBase} ${
                current?.kind === 'direct'
                  ? 'border-success/40 bg-success-weak text-success font-semibold'
                  : 'lg-glass-chip text-ink-2 hover:text-success'
              }`}
              onClick={() => {
                onSelect({ kind: 'direct' })
                onClose()
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              直连
            </button>
          ) : null}
          {allowDefault ? (
            <button
              type="button"
              className={`${quickBtnBase} ${
                current?.kind === 'default'
                  ? 'lg-chip-active font-semibold'
                  : 'lg-glass-chip text-ink-2 hover:text-ink'
              }`}
              onClick={() => {
                onSelect({ kind: 'default' })
                onClose()
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
              跟随默认
            </button>
          ) : null}
          {allowReject ? (
            <button
              type="button"
              className={`${quickBtnBase} ${
                current?.kind === 'reject'
                  ? 'border-danger/40 bg-danger-weak text-danger font-semibold'
                  : 'lg-glass-chip text-ink-2 hover:text-danger'
              }`}
              onClick={() => {
                onSelect({ kind: 'reject' })
                onClose()
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-danger" aria-hidden="true" />
              拒绝
            </button>
          ) : null}
        </div>
      ) : null}

      {profiles.length > 0 ? (
        <div className="grid flex-1 min-h-0 grid-cols-[minmax(138px,36%)_1fr] gap-2 overflow-hidden">
          <div className="flex flex-col gap-1 min-h-0 overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] pr-0.5 border-r border-line/70">
            {profiles.map((prof) => {
              const isSelected = selectedProfile?.profileId === prof.profileId
              const isCurProfile =
                (current?.kind === 'profile_auto' || current?.kind === 'profile_node') &&
                current.profileId === prof.profileId
              const dotCls =
                prof.severity === 'error'
                  ? 'bg-danger'
                  : prof.severity === 'warning'
                    ? 'bg-warning'
                    : 'bg-success'
              return (
                <button
                  key={prof.profileId}
                  type="button"
                  className={`flex flex-col gap-0.5 rounded-control border px-3 py-1.5 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'lg-glass-selected text-ink'
                      : 'border-transparent bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                  }`}
                  onClick={() => {
                    setSelectedProfileId(prof.profileId)
                    setNodeQuery('')
                  }}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotCls}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-ctrl font-medium">
                      {prof.label || prof.prefix}
                    </span>
                    {prof.isActive ? (
                      <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-meta text-ink-2">
                        当前
                      </span>
                    ) : null}
                    {isCurProfile ? (
                      <Icon name="check" size={11} className="flex-none text-accent" />
                    ) : null}
                  </div>
                  <div className="flex items-center justify-between gap-1 text-meta text-ink-3 font-mono tabular-nums pl-3">
                    <span>{prof.totalNodes} 节点</span>
                    <span className="truncate">{formatProfileRemaining(prof)}</span>
                  </div>
                </button>
              )
            })}
          </div>

          <div className="flex flex-col gap-1.5 min-h-0 overflow-hidden">
            {selectedProfile ? (
              <>
                <button
                  type="button"
                  className={`flex flex-none items-center justify-between gap-2 rounded-control border px-3 py-1.5 text-left transition-colors cursor-pointer ${
                    isSameOutlet(current, {
                      kind: 'profile_auto',
                      profileId: selectedProfile.profileId,
                      profileLabel: selectedProfile.label
                    })
                      ? 'lg-chip-active font-semibold'
                      : 'lg-glass-card text-ink hover:bg-[var(--hover)]'
                  }`}
                  onClick={() => {
                    onSelect({
                      kind: 'profile_auto',
                      profileId: selectedProfile.profileId,
                      profileLabel: selectedProfile.label
                    })
                    onClose()
                  }}
                >
                  <span className="min-w-0 truncate text-ctrl font-medium">自动选优</span>
                  <span className="flex-none max-w-[140px] truncate text-meta text-ink-3">
                    {selectedProfile.selectedNode || `${selectedProfile.aliveNodes} 可用`}
                  </span>
                </button>

                {selectedProfile.nodes.length > 8 ? (
                  <div className="lg-glass-input flex h-7 flex-none items-center gap-1.5 rounded-control px-2 text-ink-2">
                    <Icon name="search" size={11} />
                    <input
                      type="search"
                      value={nodeQuery}
                      onChange={(e) => setNodeQuery(e.target.value)}
                      className="w-full min-w-0 border-0 bg-transparent text-ctrl text-ink placeholder:text-ink-3 focus:outline-none"
                      placeholder="搜索节点或协议…"
                      aria-label="搜索节点或协议"
                    />
                  </div>
                ) : null}

                <div className="flex flex-1 min-h-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] pr-0.5">
                  {filteredNodes.length > 0 ? (
                    filteredNodes.map((node) => {
                      const spec: RouteOutletSpec = {
                        kind: 'profile_node',
                        profileId: selectedProfile.profileId,
                        profileLabel: selectedProfile.label,
                        nodeName: node.name
                      }
                      const activeNode = isSameOutlet(current, spec)
                      const protoTag = formatProtocolTag(node.protocol)
                      const aliveCls =
                        node.alive === true
                          ? 'bg-success'
                          : node.alive === false
                            ? 'bg-danger'
                            : 'bg-ink-3/60'
                      return (
                        <button
                          key={node.kernelName}
                          type="button"
                          className={`flex items-center justify-between gap-2 rounded-inner border px-2.5 py-1 text-left transition-colors cursor-pointer ${
                            activeNode
                              ? 'lg-glass-selected text-ink font-semibold'
                              : 'border-transparent bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                          }`}
                          onClick={() => {
                            onSelect(spec)
                            onClose()
                          }}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 flex-none rounded-full ${aliveCls}`}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate text-ctrl">
                              {node.name}
                            </span>
                          </div>
                          <div className="flex flex-none items-center gap-1.5 font-mono text-meta tabular-nums text-ink-3">
                            {protoTag ? (
                              <span className="rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-meta text-ink-2">
                                {protoTag}
                              </span>
                            ) : null}
                            {node.delayMs && node.delayMs > 0 ? (
                              <span
                                className={
                                  node.delayMs < 200
                                    ? 'text-success'
                                    : node.delayMs < 500
                                      ? 'text-warning'
                                      : 'text-danger'
                                }
                              >
                                {node.delayMs}ms
                              </span>
                            ) : null}
                            {activeNode ? <Icon name="check" size={11} className="text-accent" /> : null}
                          </div>
                        </button>
                      )
                    })
                  ) : (
                    <p className="m-0 py-4 text-center text-ctrl text-ink-3">无匹配节点</p>
                  )}
                </div>
              </>
            ) : (
              <p className="m-0 py-6 text-center text-xs text-ink-3">暂无可选节点</p>
            )}
          </div>
        </div>
      ) : (
        <p className="m-0 py-6 text-center text-xs text-ink-2">未发现已导入配置</p>
      )}
    </div>
  )
}
