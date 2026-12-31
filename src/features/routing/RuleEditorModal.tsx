/**
 * 分流自定义规则（域名规则 / 应用规则）编辑侧板：
 * - 面板内 overlay 侧板（QuietPreviewSheet），覆盖列表区，页头保持可见；
 * - 根节点标注 `data-island-floating-menu="true"` 防止灵动岛失焦误收起；
 * - 出口级联选择器（z-40）压在侧板之上；选择器打开时侧板暂停 Esc 捕获，Esc 先关选择器；
 * - 字段行单列排布：预设 / 活跃进程胶囊一键套用，其后主域名、名称、匹配、出口、关联域名；
 * - 底栏「保存」经 requestSubmit 走原表单提交，校验与保存结果显示在底栏状态位。
 */
import { useEffect, useRef, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from 'react'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { QuietPill, QuietPillRow, QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { OutletTriggerButton } from './OutletCascadePicker'
import { RoutingSheetHeading } from './RoutingQuietParts'
import { outletToTargetMirror, resolveRuleOutlet } from './routingHealth'
import {
  MATCH_TYPE_OPTIONS,
  type AppDraft,
  type CascadePickerState,
  type DomainDraft
} from './routingPanelTypes'
import type { FlClashActiveApp, FlClashProfileCatalogItem, SitePreset } from './types'

export interface RuleEditorModalProps {
  open: boolean
  mode: 'domain' | 'app'
  /** 当出口级联选择器在顶层打开时，侧板暂停 Esc 捕获 */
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
  /** 面板反馈（校验失败 / 保存结果），侧板打开时显示在底栏 */
  statusText?: string | null
  onClose: () => void
  onOpenOutletPicker: (state: CascadePickerState) => void
  onApplyPresetToDraft: (preset: SitePreset) => void
  onSubmitDomainForm: (event: FormEvent) => void | Promise<void>
  onSubmitAppForm: (event: FormEvent) => void | Promise<void>
}

function EditorField({
  label,
  htmlFor,
  required,
  children
}: {
  label: string
  htmlFor?: string
  required?: boolean
  children: ReactNode
}) {
  return (
    <div className="routing-form-fld">
      {htmlFor ? (
        <label className="routing-form-fl" htmlFor={htmlFor}>
          {label}
          {required ? <span className="routing-form-req" aria-hidden="true">*</span> : null}
        </label>
      ) : (
        <span className="routing-form-fl">{label}</span>
      )}
      <div className="routing-form-fv">{children}</div>
    </div>
  )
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
  statusText,
  onClose,
  onOpenOutletPicker,
  onApplyPresetToDraft,
  onSubmitDomainForm,
  onSubmitAppForm
}: RuleEditorModalProps) {
  const formRef = useRef<HTMLFormElement | null>(null)

  // 打开时把焦点放进第一个输入框（Esc / Enter 保存都从这里开始）
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => {
      formRef.current?.querySelector<HTMLInputElement>('input:not([type="hidden"])')?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [open, mode])

  useEscapeLayer(open && !suspended, () => {
    onClose()
  })

  if (!open) return null

  const isDomain = mode === 'domain'
  const isEditing = isDomain ? Boolean(domainDraft.id) : Boolean(appDraft.id)
  const enabled = isDomain ? domainDraft.enabled : appDraft.enabled
  const title = isDomain ? '域名规则' : '应用规则'
  const footMeta = isEditing ? `编辑 · ${enabled ? '已启用' : '已停用'}` : '新建'

  const submit = () => {
    if (submitting) return
    formRef.current?.requestSubmit()
  }

  return (
    <div data-fx-ignore="true" data-island-floating-menu="true" className="routing-sheet-host">
      <QuietPreviewSheet
        mode="overlay"
        title={`${isEditing ? '编辑' : '新建'}${title}`}
        contentKey={`${mode}:${(isDomain ? domainDraft.id : appDraft.id) || 'new'}`}
        footMeta={footMeta}
        status={submitting ? '保存中…' : statusText}
        primary={{
          label: submitting ? '保存中…' : '保存',
          icon: 'check',
          disabled: submitting,
          loading: submitting,
          onClick: submit
        }}
        onClose={onClose}
        dataAttrs={{ 'data-dhl-part': 'routing-rule-editor', 'data-island-keep-open': 'true' }}
      >
        <RoutingSheetHeading>{`${isEditing ? '编辑' : '新建'}${title}`}</RoutingSheetHeading>
        {isDomain ? (
          <form ref={formRef} className="routing-form" onSubmit={(e) => void onSubmitDomainForm(e)}>
            {presets.length > 0 ? (
              <QuietPillRow>
                {presets.map((preset) => (
                  <QuietPill key={preset.id} onClick={() => onApplyPresetToDraft(preset)}>
                    {preset.label}
                  </QuietPill>
                ))}
              </QuietPillRow>
            ) : null}
            <div className="routing-form-fields">
              <EditorField label="主域名" htmlFor="routing-rule-pattern" required>
                <input
                  id="routing-rule-pattern"
                  value={domainDraft.pattern}
                  onChange={(e) => setDomainDraft((prev) => ({ ...prev, pattern: e.target.value }))}
                  type="text"
                  className="routing-form-input font-mono"
                  placeholder="example.com"
                  aria-label="主域名"
                  spellCheck={false}
                  autoComplete="off"
                  required
                />
              </EditorField>
              <EditorField label="名称" htmlFor="routing-rule-label">
                <input
                  id="routing-rule-label"
                  value={domainDraft.label}
                  onChange={(e) => setDomainDraft((prev) => ({ ...prev, label: e.target.value }))}
                  type="text"
                  className="routing-form-input"
                  placeholder="可选"
                  aria-label="站点名称"
                  autoComplete="off"
                />
              </EditorField>
              <EditorField label="匹配">
                <ThemedSelect
                  value={domainDraft.matchType}
                  options={MATCH_TYPE_OPTIONS}
                  size="sm"
                  variant="ghost"
                  ariaLabel="匹配类型"
                  onChange={(val) =>
                    setDomainDraft((prev) => ({
                      ...prev,
                      matchType: String(val) === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX'
                    }))
                  }
                />
              </EditorField>
              <EditorField label="出口">
                {profiles.length > 0 ? (
                  <OutletTriggerButton
                    outlet={domainDraft.outlet}
                    fallbackTarget={domainDraft.target}
                    profiles={profiles}
                    maxWidthClass="max-w-full"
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
                    variant="ghost"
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
              </EditorField>
              <EditorField label="关联" htmlFor="routing-rule-extra">
                <input
                  id="routing-rule-extra"
                  value={domainDraft.extraText}
                  onChange={(e) => setDomainDraft((prev) => ({ ...prev, extraText: e.target.value }))}
                  type="text"
                  className="routing-form-input font-mono"
                  placeholder="逗号分隔，可选"
                  aria-label="关联域名列表"
                  spellCheck={false}
                  autoComplete="off"
                />
              </EditorField>
            </div>
            <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true" />
          </form>
        ) : (
          <form ref={formRef} className="routing-form" onSubmit={(e) => void onSubmitAppForm(e)}>
            {selectableActiveProcesses.length > 0 ? (
              <QuietPillRow>
                {selectableActiveProcesses.map((proc) => (
                  <QuietPill
                    key={proc.processName}
                    onClick={() => setAppDraft((prev) => ({ ...prev, processName: proc.processName }))}
                  >
                    {proc.processName}
                  </QuietPill>
                ))}
              </QuietPillRow>
            ) : null}
            <div className="routing-form-fields">
              <EditorField label="进程" htmlFor="routing-rule-process" required>
                <input
                  id="routing-rule-process"
                  value={appDraft.processName}
                  onChange={(e) => setAppDraft((prev) => ({ ...prev, processName: e.target.value }))}
                  type="text"
                  className="routing-form-input font-mono"
                  placeholder="app.exe"
                  aria-label="进程名"
                  spellCheck={false}
                  autoComplete="off"
                  required
                />
              </EditorField>
              <EditorField label="出口">
                {profiles.length > 0 ? (
                  <OutletTriggerButton
                    outlet={appDraft.outlet}
                    fallbackTarget={appDraft.target}
                    profiles={profiles}
                    maxWidthClass="max-w-full"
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
                    variant="ghost"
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
              </EditorField>
              <EditorField label="备注" htmlFor="routing-rule-note">
                <input
                  id="routing-rule-note"
                  value={appDraft.label}
                  onChange={(e) => setAppDraft((prev) => ({ ...prev, label: e.target.value }))}
                  type="text"
                  className="routing-form-input"
                  placeholder="可选"
                  aria-label="应用备注"
                  autoComplete="off"
                />
              </EditorField>
            </div>
            <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true" />
          </form>
        )}
      </QuietPreviewSheet>
    </div>
  )
}

export default RuleEditorModal
