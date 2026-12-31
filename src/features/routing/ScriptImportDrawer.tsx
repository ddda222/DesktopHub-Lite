/**
 * FlClash 分流面板「脚本导入与接管」侧板（面板内 overlay，QuietPreviewSheet + 字段行）。
 */
import { useEffect, useRef } from 'react'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietField, QuietFields, QuietIconButton, QuietPillRow, QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import { RoutingPill, RoutingSheetHeading } from './RoutingQuietParts'
import type { ScriptImportPreview } from './types'

export interface ScriptImportDrawerProps {
  open: boolean
  scriptBusy: boolean
  scriptError: string
  scriptPreview: ScriptImportPreview | null
  copyScriptBusy: boolean
  statusText?: string | null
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
  statusText,
  onClose,
  onRetryPreview,
  onInstallUniversalScript,
  onCopyUniversalScript,
  onApplyScriptHook,
  onRestoreScriptBackup
}: ScriptImportDrawerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const loadingPreview = scriptBusy && !scriptPreview
  const status = loadingPreview ? '解析中…' : scriptBusy ? '处理中…' : statusText

  useEffect(() => {
    if (!open) return
    const raf = requestAnimationFrame(() => {
      const host = hostRef.current
      if (!host) return
      const ae = document.activeElement
      if (ae && host.contains(ae)) return
      host.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(raf)
  }, [open])

  if (!open) return null

  return (
    <div
      ref={hostRef}
      tabIndex={-1}
      data-fx-ignore="true"
      data-island-keep-open="true"
      className="routing-sheet-host routing-script-sheet"
    >
      <QuietPreviewSheet
        mode="overlay"
        title="脚本导入与接管"
        contentKey={scriptError ? 'error' : scriptPreview ? 'preview' : loadingPreview ? 'loading' : 'empty'}
        footMeta={scriptPreview?.alreadyHooked ? '已接管' : undefined}
        status={status}
        primary={
          scriptPreview
            ? {
                label: scriptBusy ? '处理中…' : '升级通用脚本',
                icon: 'download',
                disabled: scriptBusy,
                loading: scriptBusy,
                onClick: () => {
                  if (!scriptBusy) void onInstallUniversalScript()
                }
              }
            : undefined
        }
        onClose={onClose}
        dataAttrs={{ 'data-dhl-part': 'routing-script-sheet' }}
      >
        <RoutingSheetHeading>脚本导入与接管</RoutingSheetHeading>
        {loadingPreview ? (
          <QuietFields>
            <QuietField label="规则" value="解析中…" variant="dim" />
          </QuietFields>
        ) : scriptError ? (
          <>
            <QuietFields>
              <QuietField
                label="错误"
                valueTitle={scriptError}
                value={<span className="routing-text-danger">{scriptError}</span>}
              />
            </QuietFields>
            <QuietPillRow>
              <RoutingPill icon="refresh" onClick={() => void onRetryPreview()}>
                重试
              </RoutingPill>
            </QuietPillRow>
          </>
        ) : scriptPreview ? (
          <>
            <QuietFields>
              <QuietField
                label="规则"
                variant="num"
                value={`${scriptPreview.domainRules.length} 域名 · ${scriptPreview.appRules.length} 应用`}
              />
              {scriptPreview.backupExists ? (
                <QuietField
                  label="备份"
                  variant="dim"
                  value=".dhl.bak"
                  actions={
                    <QuietIconButton
                      icon="restore"
                      label="还原备份"
                      disabled={scriptBusy}
                      onClick={() => void onRestoreScriptBackup()}
                    />
                  }
                />
              ) : null}
              {scriptPreview.corrections.map((item) => (
                <QuietField
                  key={item.original}
                  label="纠偏"
                  variant="num"
                  valueTitle={`${item.original} → ${item.corrected}`}
                  value={
                    <span className="text-ink-2">
                      {item.original} → {item.corrected}
                    </span>
                  }
                />
              ))}
            </QuietFields>
            <QuietPillRow>
              <RoutingPill icon="copy" disabled={copyScriptBusy} onClick={() => void onCopyUniversalScript()}>
                复制通用脚本
              </RoutingPill>
              <RoutingPill icon="swap" disabled={scriptBusy} onClick={() => void onApplyScriptHook()}>
                {scriptPreview.alreadyHooked ? '重新同步规则' : '导入并写入'}
              </RoutingPill>
              {scriptPreview.backupExists ? (
                <RoutingPill icon="restore" disabled={scriptBusy} onClick={() => void onRestoreScriptBackup()}>
                  还原备份
                </RoutingPill>
              ) : null}
            </QuietPillRow>
          </>
        ) : (
          <QuietEmptyState
            compact
            art={null}
            title="未检测到当前配置绑定脚本"
            action={{ label: '复制通用脚本', icon: 'copy', onClick: () => void onCopyUniversalScript() }}
            dataAttrs={{ 'data-dhl-part': 'routing-empty-script' }}
          />
        )}
      </QuietPreviewSheet>
    </div>
  )
}
