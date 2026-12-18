import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import Icon from '@/components/Icon'
import { GlassLayer } from '@/components/liquid-glass'
import type { FilePreview, ShelfItem } from './shelf'
import './files.css'

export interface FileShelfPreviewProps {
  item: ShelfItem
  preview: FilePreview | null
  loading: boolean
  error: string
  onClose?: () => void
  onReveal?: () => void
  onPin?: () => void
  onRetry?: () => void
}

export function FileShelfPreview({
  item,
  preview,
  loading,
  error,
  onClose,
  onReveal,
  onPin,
  onRetry
}: FileShelfPreviewProps) {
  const backRef = useRef<HTMLButtonElement | null>(null)
  const [imageFailed, setImageFailed] = useState(false)
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 })
  const [imageMode, setImageMode] = useState<'fit' | 'actual'>('fit')
  const [showInfo, setShowInfo] = useState(false)

  const isImage = preview?.kind === 'image'
  const imageType = useMemo(() => item.name.split('.').pop()?.toUpperCase() || '图片', [item.name])

  useEffect(() => {
    setImageFailed(false)
    setImageSize({ width: 0, height: 0 })
    setImageMode('fit')
  }, [preview?.dataUri])

  useEffect(() => {
    backRef.current?.focus({ preventScroll: true })
  }, [])

  function handleImageLoaded(event: SyntheticEvent<HTMLImageElement>): void {
    const image = event.currentTarget
    setImageSize({ width: image.naturalWidth, height: image.naturalHeight })
  }

  function handleRetry(): void {
    setImageFailed(false)
    onRetry?.()
    requestAnimationFrame(() => backRef.current?.focus({ preventScroll: true }))
  }

  const size = useMemo(() => {
    const value = preview?.size
    if (value == null) return item.isDir ? '文件夹' : '文件'
    if (value < 1024) return `${value} B`
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
    return `${(value / 1024 / 1024).toFixed(1)} MiB`
  }, [preview?.size, item.isDir])

  const modified = useMemo(
    () =>
      preview?.modifiedMs == null
        ? ''
        : new Date(preview.modifiedMs).toLocaleString('zh-CN', { hour12: false }),
    [preview?.modifiedMs]
  )

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onClose?.()
  }

  return (
    <section
      data-glass-host=""
      className={`file-preview lg-glass-panel relative overflow-hidden flex flex-col gap-2.5 min-w-0 p-3 rounded-card text-ink${
        isImage ? ' image-preview' : ''
      }`}
      aria-label="文件预览"
      aria-busy={loading}
      onKeyDown={handleKeyDown}
    >
      <GlassLayer material="clear" tint={0.78} blur={5} swell={false} />
      <header
        className={`flex items-center justify-between gap-2 pb-2 border-b border-line${
          isImage ? ' image-header' : ''
        }`}
      >
        <button
          ref={backRef}
          type="button"
          className="back lg-glass-chip inline-flex items-center gap-1 h-7 px-2 rounded-chip text-ink-2 text-sm font-medium transition-colors hover:bg-white/80 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label="返回文件列表"
          title="返回文件列表（Esc）"
          onClick={() => onClose?.()}
        >
          <Icon name="back" size={isImage ? 18 : 15} />
          {!isImage && '返回列表'}
        </button>
        {isImage ? (
          <div className="image-heading flex-1 min-w-0 flex flex-col gap-0.5">
            <h2 className="m-0 text-base font-semibold text-ink truncate" title={item.name}>
              {item.name}
            </h2>
            <p className="m-0 flex items-center gap-2 text-xs text-ink-3 tabular-nums">
              <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-2 font-mono text-2xs font-semibold">
                {imageType}
              </span>
              {imageSize.width > 0 && (
                <span>
                  {imageSize.width} × {imageSize.height}
                </span>
              )}
              <span>{size}</span>
            </p>
          </div>
        ) : (
          <span className="text-xs font-medium text-ink-3">只读预览</span>
        )}
        <kbd
          className="px-1.5 py-0.5 rounded border border-line bg-surface-2 text-ink-3 font-mono text-2xs"
          aria-label="按 Escape 返回"
        >
          Esc
        </kbd>
      </header>

      {!isImage && (
        <div className="file-heading flex items-center gap-2.5 min-w-0">
          <span className="file-icon flex-none inline-flex items-center justify-center w-10 h-10 rounded-tile bg-well text-ink-2 border border-line">
            <Icon
              name={item.isDir ? 'folder' : preview?.kind === 'image' ? 'image' : 'text'}
              size={23}
            />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-md font-semibold text-ink truncate">{item.name}</h2>
            <p className="m-0 mt-0.5 text-xs text-ink-3 tabular-nums">
              {size}
              {modified ? ` · ${modified}` : ''}
            </p>
          </div>
        </div>
      )}

      {loading ? (
        <div
          className="preview-placeholder lg-glass-card flex flex-col items-center justify-center gap-2 min-h-[140px] p-4 rounded-tile text-sm text-ink-3"
          role="status"
        >
          正在读取文件…
        </div>
      ) : error ? (
        <div className="preview-placeholder flex flex-col items-center justify-center gap-2.5 min-h-[140px] p-4 rounded-tile bg-surface-2 border border-line text-center">
          <p className="preview-error m-0 text-sm text-danger" role="alert">
            {error}
          </p>
          <button
            type="button"
            className="inline-flex items-center h-7 px-3 rounded-chip bg-surface border border-line-strong text-ink text-sm font-medium hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            onClick={handleRetry}
          >
            重新读取
          </button>
        </div>
      ) : preview ? (
        <>
          {preview.kind === 'image' ? (
            <div className="image-viewer flex flex-col gap-2">
              {imageFailed ? (
                <div
                  className="image-error flex flex-col items-center justify-center gap-1.5 min-h-[150px] p-4 rounded-tile bg-surface-2 border border-line text-center text-ink-2"
                  role="alert"
                >
                  <Icon name="image" size={28} />
                  <strong className="text-base text-ink">暂时无法显示这张图片</strong>
                  <span className="text-xs text-ink-3">可以重新读取，或打开所在位置查看。</span>
                  <button
                    type="button"
                    className="mt-1 inline-flex items-center h-7 px-3 rounded-chip bg-surface border border-line-strong text-ink text-sm font-medium hover:bg-[var(--hover)]"
                    onClick={handleRetry}
                  >
                    重新读取
                  </button>
                </div>
              ) : (
                <div
                  className={`image-canvas ql-checkerboard scroll-y relative rounded-tile border border-line max-h-[260px] ${
                    imageMode === 'actual'
                      ? 'actual-size overflow-auto p-3'
                      : 'overflow-hidden flex items-center justify-center p-2'
                  }`}
                  tabIndex={imageMode === 'actual' ? 0 : undefined}
                  aria-label="图片画布，可在原尺寸模式滚动查看"
                >
                  <div className="image-frame inline-flex items-center justify-center">
                    <img
                      src={preview.dataUri ?? undefined}
                      alt={item.name}
                      draggable={false}
                      className={
                        imageMode === 'actual'
                          ? 'block max-w-none max-h-none rounded-chip'
                          : 'block max-w-full max-h-[240px] object-contain rounded-chip'
                      }
                      onLoad={handleImageLoaded}
                      onError={() => setImageFailed(true)}
                    />
                  </div>
                </div>
              )}
              {!imageFailed && (
                <div className="image-toolbar flex items-center justify-between gap-2 text-xs text-ink-3">
                  <span>图片预览</span>
                  <div
                    className="view-modes inline-flex items-center gap-0.5 p-0.5 rounded-chip bg-well"
                    role="group"
                    aria-label="图片显示比例"
                  >
                    <button
                      type="button"
                      aria-pressed={imageMode === 'fit'}
                      className={`h-6 px-2 rounded text-xs transition-colors ${
                        imageMode === 'fit'
                          ? 'bg-surface-2 text-ink font-semibold shadow-soft'
                          : 'text-ink-2 hover:text-ink'
                      }`}
                      onClick={() => setImageMode('fit')}
                    >
                      适应窗口
                    </button>
                    <button
                      type="button"
                      aria-pressed={imageMode === 'actual'}
                      className={`h-6 px-2 rounded text-xs transition-colors ${
                        imageMode === 'actual'
                          ? 'bg-surface-2 text-ink font-semibold shadow-soft'
                          : 'text-ink-2 hover:text-ink'
                      }`}
                      onClick={() => setImageMode('actual')}
                    >
                      原尺寸
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : preview.kind === 'text' ? (
            <pre
              className="text-content lg-glass-card scroll-y m-0 p-3 max-h-[240px] overflow-auto rounded-tile font-mono text-sm leading-relaxed text-ink whitespace-pre-wrap break-words select-text"
              tabIndex={0}
              aria-label="文件文本内容"
            >
              {preview.text || '（空文件）'}
            </pre>
          ) : (
            <div className="preview-placeholder flex flex-col items-center justify-center gap-2 min-h-[120px] p-4 rounded-tile bg-surface-2 border border-line text-ink-2 text-center">
              <Icon name={item.isDir ? 'folder' : 'info'} size={30} />
              <p className="m-0 text-sm text-ink-2">{preview.notice}</p>
            </div>
          )}
          {preview.notice && (preview.kind === 'image' || preview.kind === 'text') && (
            <p className="notice m-0 px-2.5 py-1.5 rounded-chip bg-warning-weak text-warning text-xs">
              {preview.notice}
            </p>
          )}
        </>
      ) : null}

      {isImage && (
        <>
          <footer className="image-actions flex items-center justify-between gap-2 pt-2 border-t border-line">
            <button
              type="button"
              className="info-toggle inline-flex items-center gap-1 h-7 px-2.5 rounded-chip bg-surface-2 border border-line text-ink-2 text-xs font-medium hover:bg-[var(--hover)] hover:text-ink"
              aria-expanded={showInfo}
              aria-controls={`preview-info-${item.id}`}
              onClick={() => setShowInfo((v) => !v)}
            >
              <Icon name="info" size={15} />
              文件信息
            </button>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                className="location-action inline-flex items-center gap-1 h-7 px-2.5 rounded-chip bg-surface-2 border border-line text-ink-2 text-xs font-medium hover:bg-[var(--hover)] hover:text-ink"
                title="打开文件所在位置"
                onClick={() => onReveal?.()}
              >
                <Icon name="folder" size={16} />
                所在位置
              </button>
              {!imageFailed && !loading && !error && (
                <button
                  type="button"
                  className="pin-action inline-flex items-center gap-1 h-7 px-2.5 rounded-chip bg-accent text-accent-text text-xs font-semibold hover:bg-accent-hover"
                  title="打开独立图片窗口，可缩放与钉图"
                  onClick={() => onPin?.()}
                >
                  <Icon name="external" size={15} />
                  独立预览
                </button>
              )}
            </div>
          </footer>
          <div
            id={`preview-info-${item.id}`}
            className="image-details flex flex-col gap-1.5 p-2.5 rounded-tile bg-surface-2 border border-line text-xs"
            style={{ display: showInfo ? undefined : 'none' }}
          >
            <dl className="m-0 flex flex-col gap-1">
              <div className="flex gap-2">
                <dt className="flex-none w-14 text-ink-3">位置</dt>
                <dd className="m-0 flex-1 min-w-0 font-mono text-ink-2 break-all">{item.path}</dd>
              </div>
              {modified && (
                <div className="flex gap-2">
                  <dt className="flex-none w-14 text-ink-3">修改时间</dt>
                  <dd className="m-0 flex-1 min-w-0 text-ink-2 tabular-nums">{modified}</dd>
                </div>
              )}
            </dl>
            <p className="m-0 text-2xs text-ink-3">仅预览，不会修改原文件</p>
          </div>
        </>
      )}

      {!isImage && (
        <>
          <div className="file-location flex flex-col gap-1 px-2.5 py-2 rounded-tile bg-surface-2 border border-line">
            <span className="text-2xs font-medium text-ink-3">文件位置</span>
            <p className="file-path scroll-y m-0 max-h-[44px] overflow-y-auto font-mono text-xs text-ink-2 break-all select-text">
              {item.path}
            </p>
          </div>
          <footer className="flex items-center justify-between gap-2 pt-1.5 border-t border-line text-xs text-ink-3">
            <span>原文件保持不变</span>
            <div>
              <button
                type="button"
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-chip bg-surface-2 border border-line text-ink text-xs font-medium hover:bg-[var(--hover)]"
                onClick={() => onReveal?.()}
              >
                打开所在位置
                <Icon name="external" size={13} />
              </button>
            </div>
          </footer>
        </>
      )}
    </section>
  )
}

export default FileShelfPreview
