/**
 * 分流自定义规则（域名规则 / 应用规则）居中模态编辑弹窗：
 * - 通过 Portal 挂载到 document.body，根节点标注 `data-island-floating-menu="true"` 防止灵动岛失焦误收起；
 * - 遮罩严格对齐 `[data-dhl-part="island-shell"]` 几何与圆角裁剪，绝不溢出到透明 Win32 窗口切出灰方底；
 * - 内层点击「目标出口」唤出 `OutletCascadeSheet` 时临时隐身让位，避免层级遮挡或 Esc 冲突。
 */
import { useLayoutEffect, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/Icon'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { RbSpecularButton } from '@/components/rb'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { OutletTriggerButton } from './OutletCascadePicker'
import { outletToTargetMirror, resolveRuleOutlet } from './routingHealth'
import {
  MATCH_TYPE_OPTIONS,
  ROUTING_INPUT_CLS,
  type AppDraft,
  type CascadePickerState,
  type DomainDraft
} from './routingPanelTypes'
import type {
  FlClashActiveApp,
  FlClashProfileCatalogItem,
  SitePreset
} from './types'

interface ShellRect {
  left: number
  top: number
  width: number
  height: number
}

export interface RuleEditorModalProps {
  open: boolean
  mode: 'domain' | 'app'
  /** 当出口级联选择器在顶层打开时，弹窗暂时隐身让位并暂停 Esc 捕获 */
  suspended?: boolean
  profiles: FlClashProfileCatalogItem[]
  presets: SitePreset[]
  targetSelectOptions: SelectOption[]
  selectableActiveProcesses: FlClashActiveApp[]
  domainDraft: DomainDraft
  setDomainDraft: Dispatch<SetStateAction<DomainDraft>>
  appDraft: AppDraft
  setAppDraft: Dispatch<SetStateAction<AppDraft>>
  submitting: boolean
  onClose: () => void
  onOpenOutletPicker: (state: CascadePickerState) => void
  onApplyPresetToDraft: (preset: SitePreset) => void
  onSubmitDomainForm: (event: FormEvent) => void | Promise<void>
  onSubmitAppForm: (event: FormEvent) => void | Promise<void>
}

export function RuleEditorModal({
  open,
  mode,
  suspended = false,
  profiles,
  presets,
  targetSelectOptions,
  selectableActiveProcesses,
  domainDraft,
  setDomainDraft,
  appDraft,
  setAppDraft,
  submitting,
  onClose,
  onOpenOutletPicker,
  onApplyPresetToDraft,
  onSubmitDomainForm,
  onSubmitAppForm
}: RuleEditorModalProps) {
  const [shellRect, setShellRect] = useState<ShellRect | null>(null)

  useEscapeLayer(open && !suspended, () => {
    onClose()
  })

  useLayoutEffect(() => {
    if (!open) return
    const measure = () => {
      const host =
        document.querySelector<HTMLElement>('[data-dhl-part="island-shell"]') ??
        document.querySelector<HTMLElement>('.routing-panel')
      if (!host) {
        setShellRect(null)
        return
      }
      const r = host.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        setShellRect({ left: r.left, top: r.top, width: r.width, height: r.height })
      }
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [open])

  if (!open || typeof document === 'undefined') return null

  const isDomain = mode === 'domain'
  const isEditing = isDomain ? Boolean(domainDraft.id) : Boolean(appDraft.id)
  const title = isDomain
    ? isEditing
      ? '编辑域名规则'
      : '新建域名规则'
    : isEditing
      ? '编辑应用规则'
      : '新建应用规则'

  const overlayStyle = shellRect
    ? {
        left: `${shellRect.left}px`,
        top: `${shellRect.top}px`,
        width: `${shellRect.width}px`,
        height: `${shellRect.height}px`,
        borderRadius: 'var(--r-shell, 18px)'
      }
    : undefined

  return createPortal(
    <div
      data-fx-ignore="true"
      data-island-floating-menu="true"
      className={`fixed z-[80] flex items-center justify-center overflow-hidden transition-opacity duration-150${
        shellRect ? '' : ' inset-0'
      }${suspended ? ' pointer-events-none opacity-0' : ' opacity-100'}`}
      style={{
        ...overlayStyle,
        backgroundColor: 'color-mix(in srgb, var(--page-bg, #0f1014) 52%, transparent)'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !suspended) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-[calc(100%-24px)] max-w-[420px] max-h-[calc(100%-24px)] overflow-y-auto scroll-y flex flex-col gap-2.5 p-3"
        style={{
          background: 'var(--select-menu-bg, var(--pop-bg))',
          border: '1px solid var(--select-menu-bd, var(--line-strong))',
          borderRadius: 'var(--r-card, 12px)',
          boxShadow: 'var(--pop-shadow)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-line">
          <strong className="text-sm font-semibold text-ink">{title}</strong>
          <UiButton
            variant="ghost"
            size="sm"
            iconOnly
            aria-label="关闭弹窗"
            onClick={onClose}
          >
            <Icon name="close" size={13} />
          </UiButton>
        </div>

        {isDomain ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => void onSubmitDomainForm(e)}
          >
            {presets.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                {presets.map((preset) => (
                  <UiButton
                    key={preset.id}
                    variant="secondary"
                    size="sm"
                    pill
                    onClick={() => onApplyPresetToDraft(preset)}
                  >
                    {preset.label}
                  </UiButton>
                ))}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-1 text-meta text-ink-2">
                <span>主域名</span>
                <input
                  value={domainDraft.pattern}
                  onChange={(e) =>
                    setDomainDraft((prev) => ({ ...prev, pattern: e.target.value }))
                  }
                  type="text"
                  className={`${ROUTING_INPUT_CLS} min-h-[28px] font-mono`}
                  placeholder="example.com"
                  aria-label="主域名"
                  required
                />
              </label>
              <label className="flex flex-col gap-1 text-meta text-ink-2">
                <span>站点名称</span>
                <input
                  value={domainDraft.label}
                  onChange={(e) =>
                    setDomainDraft((prev) => ({ ...prev, label: e.target.value }))
                  }
                  type="text"
                  className={`${ROUTING_INPUT_CLS} min-h-[28px]`}
                  placeholder="可选备注"
                  aria-label="站点名称"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="flex flex-col gap-1 text-meta text-ink-2">
                <span>匹配类型</span>
                <ThemedSelect
                  value={domainDraft.matchType}
                  options={MATCH_TYPE_OPTIONS}
                  size="sm"
                  ariaLabel="匹配类型"
                  onChange={(val) =>
                    setDomainDraft((prev) => ({
                      ...prev,
                      matchType: String(val) === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX'
                    }))
                  }
                />
              </div>
              <div className="flex flex-col gap-1 text-meta text-ink-2">
                <span>目标出口</span>
                {profiles.length > 0 ? (
                  <OutletTriggerButton
                    outlet={domainDraft.outlet}
                    fallbackTarget={domainDraft.target}
                    profiles={profiles}
                    maxWidthClass="w-full"
                    ariaLabel="目标出口"
                    onClick={() =>
                      onOpenOutletPicker({
                        title: '选择域名规则出口',
                        current: domainDraft.outlet,
                        allowDefault: true,
                        allowDirect: true,
                        allowReject: true,
                        onSelect: (chosen) =>
                          setDomainDraft((prev) => ({
                            ...prev,
                            outlet: chosen,
                            target: outletToTargetMirror(chosen)
                          }))
                      })
                    }
                  />
                ) : (
                  <ThemedSelect
                    value={domainDraft.target}
                    options={targetSelectOptions}
                    size="sm"
                    ariaLabel="目标出口"
                    onChange={(val) =>
                      setDomainDraft((prev) => ({
                        ...prev,
                        target: String(val),
                        outlet: resolveRuleOutlet({ target: String(val) })
                      }))
                    }
                  />
                )}
              </div>
            </div>

            <label className="flex flex-col gap-1 text-meta text-ink-2">
              <span>关联域名</span>
              <input
                value={domainDraft.extraText}
                onChange={(e) =>
                  setDomainDraft((prev) => ({ ...prev, extraText: e.target.value }))
                }
                type="text"
                className={`${ROUTING_INPUT_CLS} min-h-[28px] font-mono`}
                placeholder="逗号分隔（可选）"
                aria-label="关联域名列表"
              />
            </label>

            <div className="flex items-center justify-end gap-1.5 pt-1.5 border-t border-line">
              <UiButton variant="secondary" size="sm" onClick={onClose}>
                取消
              </UiButton>
              <RbSpecularButton
                type="submit"
                variant="primary"
                size="sm"
                className="routing-cta-btn"
                disabled={submitting}
              >
                {submitting ? '保存中…' : '保存'}
              </RbSpecularButton>
            </div>
          </form>
        ) : (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => void onSubmitAppForm(e)}
          >
            {selectableActiveProcesses.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                {selectableActiveProcesses.map((proc) => (
                  <UiButton
                    key={proc.processName}
                    variant="secondary"
                    size="sm"
                    pill
                    onClick={() =>
                      setAppDraft((prev) => ({ ...prev, processName: proc.processName }))
                    }
                  >
                    {proc.processName}
                  </UiButton>
                ))}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-1 text-meta text-ink-2">
                <span>进程名</span>
                <input
                  value={appDraft.processName}
                  onChange={(e) =>
                    setAppDraft((prev) => ({ ...prev, processName: e.target.value }))
                  }
                  type="text"
                  className={`${ROUTING_INPUT_CLS} min-h-[28px] font-mono`}
                  placeholder="app.exe"
                  aria-label="进程名"
                  required
                />
              </label>
              <div className="flex flex-col gap-1 text-meta text-ink-2">
                <span>目标出口</span>
                {profiles.length > 0 ? (
                  <OutletTriggerButton
                    outlet={appDraft.outlet}
                    fallbackTarget={appDraft.target}
                    profiles={profiles}
                    maxWidthClass="w-full"
                    ariaLabel="目标出口"
                    onClick={() =>
                      onOpenOutletPicker({
                        title: '选择应用规则出口',
                        current: appDraft.outlet,
                        allowDefault: true,
                        allowDirect: true,
                        allowReject: true,
                        onSelect: (chosen) =>
                          setAppDraft((prev) => ({
                            ...prev,
                            outlet: chosen,
                            target: outletToTargetMirror(chosen)
                          }))
                      })
                    }
                  />
                ) : (
                  <ThemedSelect
                    value={appDraft.target}
                    options={targetSelectOptions}
                    size="sm"
                    ariaLabel="目标出口"
                    onChange={(val) =>
                      setAppDraft((prev) => ({
                        ...prev,
                        target: String(val),
                        outlet: resolveRuleOutlet({ target: String(val) })
                      }))
                    }
                  />
                )}
              </div>
            </div>

            <label className="flex flex-col gap-1 text-meta text-ink-2">
              <span>备注名称</span>
              <input
                value={appDraft.label}
                onChange={(e) => setAppDraft((prev) => ({ ...prev, label: e.target.value }))}
                type="text"
                className={`${ROUTING_INPUT_CLS} min-h-[28px]`}
                placeholder="可选备注"
                aria-label="应用备注"
              />
            </label>

            <div className="flex items-center justify-end gap-1.5 pt-1.5 border-t border-line">
              <UiButton variant="secondary" size="sm" onClick={onClose}>
                取消
              </UiButton>
              <RbSpecularButton
                type="submit"
                variant="primary"
                size="sm"
                className="routing-cta-btn"
                disabled={submitting}
              >
                {submitting ? '保存中…' : '保存'}
              </RbSpecularButton>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  )
}

export default RuleEditorModal
