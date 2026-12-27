/**
 * FlClash 分流面板通用脚本管理与导入抽屉浮层。
 */
import { UiButton } from '@/components/UiButton'
import type { ScriptImportPreview } from './types'

export interface ScriptImportDrawerProps {
  open: boolean
  scriptBusy: boolean
  scriptError: string
  scriptPreview: ScriptImportPreview | null
  copyScriptBusy: boolean
  onClose: () => void
  onRetryPreview: () => void | Promise<void>
  onInstallUniversalScript: () => void | Promise<void>
  onCopyUniversalScript: () => void | Promise<void>
  onApplyScriptHook: () => void | Promise<void>
  onRestoreScriptBackup: () => void | Promise<void>
}

export function ScriptImportDrawer({
  open,
  scriptBusy,
  scriptError,
  scriptPreview,
  copyScriptBusy,
  onClose,
  onRetryPreview,
  onInstallUniversalScript,
  onCopyUniversalScript,
  onApplyScriptHook,
  onRestoreScriptBackup
}: ScriptImportDrawerProps) {
  if (!open) return null

  return (
    <div
      data-island-keep-open="true"
      data-fx-ignore="true"
      className="routing-script-drawer absolute inset-x-0 top-[34px] bottom-0 z-30 flex flex-col gap-2 overflow-y-auto scroll-y rounded-card p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink">脚本导入与接管</span>
        <UiButton variant="secondary" size="sm" onClick={onClose}>
          关闭
        </UiButton>
      </div>
      {scriptBusy && !scriptPreview ? (
        <p className="m-0 text-xs text-ink-2">解析中…</p>
      ) : scriptError ? (
        <div className="flex items-center justify-between gap-2 rounded-control border border-danger/25 bg-danger-weak px-3 py-1.5 text-xs text-danger">
          <span className="min-w-0 break-words">{scriptError}</span>
          <UiButton variant="secondary" size="sm" onClick={() => void onRetryPreview()}>
            重试
          </UiButton>
        </div>
      ) : scriptPreview ? (
        <>
          <div className="flex items-center justify-between text-xs text-ink-2 tabular-nums">
            <span>
              {scriptPreview.domainRules.length} 域名 · {scriptPreview.appRules.length} 应用
            </span>
            {scriptPreview.backupExists ? (
              <span className="rounded-badge bg-[var(--glass-chip-bg)] px-1.5 py-0.5 font-mono text-meta">
                .dhl.bak
              </span>
            ) : null}
          </div>
          {scriptPreview.corrections.length ? (
            <div className="flex max-h-24 flex-col gap-1 overflow-y-auto scroll-y rounded-inner bg-[var(--glass-chip-bg)] p-2 text-meta">
              {scriptPreview.corrections.map((item) => (
                <div key={item.original} className="flex items-start gap-1.5">
                  <span className="flex-none rounded-badge bg-warning-weak px-1 py-px text-meta font-semibold text-warning">
                    纠偏
                  </span>
                  <span className="min-w-0 break-all font-mono text-ink-2">
                    {item.original} → {item.corrected}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <UiButton
              variant="primary"
              size="sm"
              className="routing-cta-btn"
              disabled={scriptBusy}
              onClick={() => void onInstallUniversalScript()}
            >
              升级通用脚本
            </UiButton>
            <UiButton
              variant="secondary"
              size="sm"
              disabled={copyScriptBusy}
              onClick={() => void onCopyUniversalScript()}
            >
              复制通用脚本
            </UiButton>
            <UiButton
              variant="secondary"
              size="sm"
              disabled={scriptBusy}
              onClick={() => void onApplyScriptHook()}
            >
              {scriptPreview.alreadyHooked ? '重新同步规则' : '导入并写入'}
            </UiButton>
            {scriptPreview.backupExists ? (
              <UiButton
                variant="secondary"
                size="sm"
                disabled={scriptBusy}
                onClick={() => void onRestoreScriptBackup()}
              >
                还原备份
              </UiButton>
            ) : null}
          </div>
        </>
      ) : (
        <p className="m-0 text-xs text-ink-2">未检测到当前配置绑定脚本</p>
      )}
    </div>
  )
}
