/**
 * 「设置 → 打包与联调」分区。
 *
 * 信息层级：
 * 1. 核心配置（项目目录、包名、输出目录、自动装机、默认转发端口）默认直出；
 * 2. 低频工具路径与证书参数收纳进「高级路径与设备」折叠区，按需展开。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import MotionSaveButton from '@/components/MotionSaveButton'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect from '@/components/ThemedSelect'
import SettingsDisclosure from './SettingsDisclosure'
import { useGsapPulse } from '@/lib/gsapMotion'
import { invokeHost, listenHost, pickApplicationTarget } from '@/lib/desktop/desktop'
import { DEFAULT_PACK_SETTINGS, DEFAULT_REVERSE_PORT, type PackSettings as PackSettingsData } from '@/features/pack/types'
import { pushToast, useHubStore } from '@/store'

const PACK_TYPE_OPTIONS = [
  { value: '3', label: '3 · 云端证书' },
  { value: '0', label: '0 · 自有证书' },
  { value: '1', label: '1 · 公共测试（旧版）' }
] as const

function cleanIgnorePath(raw: string, projectDir: string): string {
  const cleaned = raw.trim().replace(/^['"]+|['"]+$/g, '').trim().replace(/\\/g, '/')
  if (!cleaned) return ''
  const proj = projectDir
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
  if (proj && cleaned.toLowerCase().startsWith(`${proj.toLowerCase()}/`)) {
    return cleaned.slice(proj.length + 1)
  }
  return cleaned.replace(/^(\.\/|\/)+/, '')
}

function parseIgnoreFiles(text: string, projectDir: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const item = cleanIgnorePath(line, projectDir)
    if (!item) continue
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function signatureOf(value: PackSettingsData): string {
  return JSON.stringify({
    cli: value.cli.trim(),
    hbuilderRoot: value.hbuilderRoot.trim(),
    project: value.project.trim(),
    packagename: value.packagename.trim(),
    packType: value.packType.trim() || '3',
    outputDir: value.outputDir.trim(),
    adb: value.adb.trim(),
    device: value.device.trim(),
    reversePort: Number(value.reversePort) || 0,
    autoInstall: !!value.autoInstall,
    remoteIgnoreFiles: parseIgnoreFiles((value.remoteIgnoreFiles ?? []).join('\n'), value.project)
  })
}

function PulseBar({ delay, reduced }: { delay: number; reduced: boolean }) {
  const barRef = useRef<HTMLElement | null>(null)
  useGsapPulse(
    barRef,
    reduced ? null : { opacity: [0.22, 0.95], scaleY: [0.6, 1], duration: 0.9, delay }
  )
  return <i ref={barRef} />
}

export function PackSettings() {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)

  const [draft, setDraft] = useState<PackSettingsData>(() => ({ ...DEFAULT_PACK_SETTINGS }))
  const [reversePortText, setReversePortText] = useState(String(DEFAULT_REVERSE_PORT))
  const [ignoreFilesText, setIgnoreFilesText] = useState('')
  const [savedSignature, setSavedSignature] = useState(() => JSON.stringify(DEFAULT_PACK_SETTINGS))
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [isError, setIsError] = useState(false)

  const savedResetTimerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  savingRef.current = saving

  const dirty = useMemo(() => signatureOf(draft) !== savedSignature, [draft, savedSignature])
  dirtyRef.current = dirty

  const hasCustomAdvanced = useMemo(
    () =>
      Boolean(
        draft.hbuilderRoot.trim() ||
          draft.cli.trim() ||
          draft.adb.trim() ||
          draft.device.trim() ||
          (draft.packType && draft.packType !== '3')
      ),
    [draft]
  )

  const applyLoaded = useCallback((next: PackSettingsData) => {
    const ignoreList = Array.isArray(next.remoteIgnoreFiles) ? next.remoteIgnoreFiles : []
    const normalized: PackSettingsData = {
      ...DEFAULT_PACK_SETTINGS,
      ...next,
      packType: next.packType || '3',
      reversePort: next.reversePort > 0 ? next.reversePort : DEFAULT_REVERSE_PORT,
      remoteIgnoreFiles: ignoreList
    }
    setDraft(normalized)
    setReversePortText(String(normalized.reversePort))
    setIgnoreFilesText(ignoreList.join('\n'))
    setSavedSignature(signatureOf(normalized))
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const loaded = await invokeHost<PackSettingsData>('pack_settings')
      applyLoaded(loaded)
    } catch (error) {
      setIsError(true)
      setFeedback(`读取失败：${String(error)}`)
    } finally {
      setLoading(false)
    }
  }, [applyLoaded])

  function onIgnoreTextInput(value: string): void {
    setIgnoreFilesText(value)
    setDraft((prev) => ({
      ...prev,
      remoteIgnoreFiles: parseIgnoreFiles(value, prev.project)
    }))
  }

  async function pickFolder(field: 'project' | 'outputDir' | 'hbuilderRoot'): Promise<void> {
    try {
      const picked = await pickApplicationTarget('folder')
      if (picked) {
        setDraft((prev) => ({ ...prev, [field]: picked }))
      }
    } catch (error) {
      pushToast(`选择目录失败：${String(error)}`, 'error')
    }
  }

  async function pickFile(field: 'cli' | 'adb'): Promise<void> {
    try {
      const picked = await pickApplicationTarget('file')
      if (picked) {
        setDraft((prev) => ({ ...prev, [field]: picked }))
      }
    } catch (error) {
      pushToast(`选择文件失败：${String(error)}`, 'error')
    }
  }

  async function pickIgnoreFile(): Promise<void> {
    try {
      const picked = await pickApplicationTarget('file')
      if (!picked) return
      const cleaned = cleanIgnorePath(picked, draft.project)
      if (!cleaned) return
      const next = parseIgnoreFiles(
        ignoreFilesText ? `${ignoreFilesText}\n${cleaned}` : cleaned,
        draft.project
      )
      setIgnoreFilesText(next.join('\n'))
      setDraft((prev) => ({ ...prev, remoteIgnoreFiles: next }))
    } catch (error) {
      pushToast(`选择文件失败：${String(error)}`, 'error')
    }
  }

  async function save(): Promise<void> {
    if (saving) return
    const port = Math.trunc(Number(reversePortText.trim()))
    if (!reversePortText.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
      setIsError(true)
      setFeedback('ADB 转发端口需为 1～65535 之间的整数')
      return
    }
    setSaving(true)
    setIsError(false)
    setFeedback('')
    try {
      const remoteIgnoreFiles = parseIgnoreFiles(ignoreFilesText, draft.project)
      const payload: PackSettingsData = {
        ...draft,
        cli: draft.cli.trim(),
        hbuilderRoot: draft.hbuilderRoot.trim(),
        project: draft.project.trim(),
        packagename: draft.packagename.trim(),
        packType: draft.packType.trim() || '3',
        outputDir: draft.outputDir.trim(),
        adb: draft.adb.trim(),
        device: draft.device.trim(),
        reversePort: port,
        autoInstall: !!draft.autoInstall,
        remoteIgnoreFiles
      }
      const saved = await invokeHost<PackSettingsData>('save_pack_settings', { settings: payload })
      applyLoaded(saved)
      setFeedback('打包与联调设置已保存')
      setJustSaved(true)
      if (savedResetTimerRef.current !== null) window.clearTimeout(savedResetTimerRef.current)
      savedResetTimerRef.current = window.setTimeout(() => {
        setJustSaved(false)
        savedResetTimerRef.current = null
      }, 1200)
    } catch (error) {
      setIsError(true)
      setFeedback(String(error))
    } finally {
      setSaving(false)
    }
  }

  async function openOutputDir(): Promise<void> {
    try {
      await invokeHost('open_pack_dir', { apkPath: null })
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    void (async () => {
      await load()
      if (disposed) return
      unlisten = await listenHost<PackSettingsData>('pack-settings-changed', (next) => {
        if (!dirtyRef.current && !savingRef.current) {
          applyLoaded(next)
        }
      })
      if (disposed) {
        unlisten()
        unlisten = null
      }
    })()
    return () => {
      disposed = true
      unlisten?.()
      if (savedResetTimerRef.current !== null) window.clearTimeout(savedResetTimerRef.current)
    }
  }, [load, applyLoaded])

  return (
    <div className="panel pt-4 px-5 pb-6 flex flex-col gap-4">
      {loading ? (
        <p className="hint loading-inline my-1 text-sm text-ink-3 leading-[1.5] break-words inline-flex items-center gap-2" role="status">
          <span className="bars-loader inline-flex items-center gap-[2.5px] h-3" aria-hidden="true">
            <PulseBar delay={0} reduced={reducedMotion} />
            <PulseBar delay={0.2} reduced={reducedMotion} />
            <PulseBar delay={0.4} reduced={reducedMotion} />
          </span>
          正在读取当前配置…
        </p>
      ) : null}

      <div className="sec-group flex flex-col">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">云打包配置</div>
        <div className="list-box list-box-padded lg-glass-card rounded-card overflow-hidden p-3">
          <div className="field-grid grid grid-cols-2 gap-3">
            <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
              <span className="field-label text-sm font-medium text-ink-2 break-words">项目目录</span>
              <span className="path-row">
                <input
                  value={draft.project}
                  onChange={(e) => setDraft((prev) => ({ ...prev, project: e.target.value }))}
                  className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                  type="text"
                  spellCheck={false}
                  placeholder="例如：D:\work\my-uniapp-project"
                />
                <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => void pickFolder('project')}>
                  选择目录
                </button>
              </span>
            </label>

            <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
              <span className="field-label text-sm font-medium text-ink-2 break-words">Android 包名</span>
              <input
                value={draft.packagename}
                onChange={(e) => setDraft((prev) => ({ ...prev, packagename: e.target.value }))}
                className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                type="text"
                spellCheck={false}
                placeholder="例如：com.example.app"
              />
            </label>

            <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
              <span className="field-label text-sm font-medium text-ink-2 break-words">APK 输出目录</span>
              <span className="path-row">
                <input
                  value={draft.outputDir}
                  onChange={(e) => setDraft((prev) => ({ ...prev, outputDir: e.target.value }))}
                  className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                  type="text"
                  spellCheck={false}
                  placeholder="例如：D:\work\my-uniapp-project\dist\pack"
                />
                <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => void pickFolder('outputDir')}>
                  选择目录
                </button>
              </span>
            </label>

            <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
              <span className="field-label-row">
                <span className="field-label text-sm font-medium text-ink-2 break-words">远程打包忽略文件</span>
                <button className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip" type="button" onClick={() => void pickIgnoreFile()}>
                  添加文件
                </button>
              </span>
              <textarea
                value={ignoreFilesText}
                onChange={(e) => onIgnoreTextInput(e.target.value)}
                className="control control-textarea w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[72px] !p-2 font-mono !text-sm leading-[1.5] resize-y"
                rows={3}
                spellCheck={false}
                placeholder={'例如：\nsrc/api/gov-auth.js\nsrc/config/area/areaConfig.json'}
              />
              <span className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0">仅远程联调生效，每行一路径</span>
            </label>
          </div>
        </div>
      </div>

      <div className="list-box auto-install-card lg-glass-card rounded-card overflow-hidden">
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">打包完成后自动装机</span>
          <MotionSwitch
            checked={draft.autoInstall}
            disabled={saving}
            label="打包完成后自动装机"
            onToggle={() => setDraft((prev) => ({ ...prev, autoInstall: !prev.autoInstall }))}
          />
        </div>
      </div>

      <div className="sec-group flex flex-col">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">ADB 联调</div>
        <div className="list-box list-box-padded lg-glass-card rounded-card overflow-hidden p-3">
          <div className="field-grid grid grid-cols-2 gap-3">
            <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
              <span className="field-label text-sm font-medium text-ink-2 break-words">默认反向转发端口</span>
              <span className="port-row">
                <input
                  value={reversePortText}
                  onChange={(e) => {
                    const raw = e.target.value
                    setReversePortText(raw)
                    const num = raw.trim() === '' ? 0 : Number(raw)
                    setDraft((prev) => ({
                      ...prev,
                      reversePort: Number.isFinite(num) ? num : 0
                    }))
                  }}
                  className="control control-sm port-control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[28px] !text-sm"
                  type="number"
                  min={1}
                  max={65535}
                  placeholder="11034"
                />
                <span className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">默认 11034</span>
              </span>
            </label>
          </div>
        </div>
      </div>

      <SettingsDisclosure
        open={advancedOpen}
        onOpenChange={setAdvancedOpen}
        title="高级路径与设备"
        badge={hasCustomAdvanced ? '已自定义' : ''}
      >
        <div className="field-grid advanced-body grid grid-cols-2 gap-3 pt-2">
          <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
            <span className="field-label text-sm font-medium text-ink-2 break-words">HBuilderX 安装根目录（可选）</span>
            <span className="path-row">
              <input
                value={draft.hbuilderRoot}
                onChange={(e) => setDraft((prev) => ({ ...prev, hbuilderRoot: e.target.value }))}
                className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                type="text"
                spellCheck={false}
                placeholder="留空则直接使用下方 cli.exe；填写后自动匹配最高版本号"
              />
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => void pickFolder('hbuilderRoot')}>
                选择目录
              </button>
            </span>
          </label>

          <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
            <span className="field-label text-sm font-medium text-ink-2 break-words">HBuilderX cli.exe 路径（可选）</span>
            <span className="path-row">
              <input
                value={draft.cli}
                onChange={(e) => setDraft((prev) => ({ ...prev, cli: e.target.value }))}
                className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                type="text"
                spellCheck={false}
                placeholder="留空时按 HBuilderX 安装根目录查找"
              />
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => void pickFile('cli')}>
                选择文件
              </button>
            </span>
          </label>

          <div className="field flex flex-col gap-1 min-w-0">
            <span className="field-label text-sm font-medium text-ink-2 break-words">证书类型</span>
            <ThemedSelect
              value={draft.packType}
              options={PACK_TYPE_OPTIONS}
              ariaLabel="证书类型"
              onChange={(val) => setDraft((prev) => ({ ...prev, packType: String(val) }))}
            />
          </div>

          <label className="field flex flex-col gap-1 min-w-0">
            <span className="field-label text-sm font-medium text-ink-2 break-words">默认调试设备序列号（可选）</span>
            <input
              value={draft.device}
              onChange={(e) => setDraft((prev) => ({ ...prev, device: e.target.value }))}
              className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
              type="text"
              spellCheck={false}
              placeholder="留空自动使用唯一已授权设备"
            />
          </label>

          <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
            <span className="field-label text-sm font-medium text-ink-2 break-words">adb.exe 路径（可选）</span>
            <span className="path-row">
              <input
                value={draft.adb}
                onChange={(e) => setDraft((prev) => ({ ...prev, adb: e.target.value }))}
                className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                type="text"
                spellCheck={false}
                placeholder="留空时使用系统 PATH 中的 adb"
              />
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => void pickFile('adb')}>
                选择文件
              </button>
            </span>
          </label>
        </div>
      </SettingsDisclosure>

      <div className="save-row flex justify-between items-center flex-wrap gap-2 mt-2 pt-2 pb-1">
        <p role="status" className={isError ? 'error m-0 text-sm text-danger' : 'm-0 text-sm text-ink-3'}>
          {dirty ? '未保存' : feedback}
          {dirty && isError ? <span> · {feedback}</span> : null}
        </p>
        <div className="actions flex flex-wrap items-center gap-2">
          {draft.outputDir.trim() ? (
            <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => void openOutputDir()}>
              打开输出目录
            </button>
          ) : null}
          <MotionSaveButton
            label="保存打包设置"
            busy={saving}
            done={justSaved}
            disabled={saving}
            onClick={() => void save()}
          />
        </div>
      </div>
    </div>
  )
}

export default PackSettings
