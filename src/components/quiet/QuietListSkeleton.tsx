/**
 * 列表类内容首次读取时的占位行：行高与素净列表一致，内容到位时不跳动。
 * 文案只给读屏，不再用一行「读取中」占满版面。
 */
import './quiet-empty.css'

export interface QuietListSkeletonProps {
  /** 读屏文案，例如「正在读取桌面文件」 */
  label: string
  rows?: number
  dataAttrs?: Record<string, string>
}

export function QuietListSkeleton({ label, rows = 5, dataAttrs }: QuietListSkeletonProps) {
  return (
    <div className="quiet-skeleton" role="status" {...dataAttrs}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, idx) => (
        <div key={idx} className="quiet-skeleton-row" aria-hidden="true">
          <span className="quiet-skeleton-lead" />
          <span className="quiet-skeleton-lines">
            <span style={{ width: `${56 - idx * 6}%` }} />
            <span style={{ width: `${36 - idx * 3}%` }} />
          </span>
        </div>
      ))}
    </div>
  )
}

export default QuietListSkeleton
