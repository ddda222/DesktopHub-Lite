/**
 * 灵动岛根渲染容错边界：防止未捕获的渲染异常导致透明窗口永久空白/卡死。
 * 正常态零额外 DOM 包裹，零性能与 CLS 开销。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'

interface IslandErrorBoundaryProps {
  children: ReactNode
}

interface IslandErrorBoundaryState {
  hasError: boolean
  retryCount: number
}

export class IslandErrorBoundary extends Component<
  IslandErrorBoundaryProps,
  IslandErrorBoundaryState
> {
  state: IslandErrorBoundaryState = {
    hasError: false,
    retryCount: 0,
  }

  static getDerivedStateFromError(): Partial<IslandErrorBoundaryState> {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[IslandErrorBoundary]', error, info.componentStack)
  }

  private handleRecover = (): void => {
    if (this.state.retryCount >= 1) {
      window.location.reload()
      return
    }
    this.setState((prev) => ({
      hasError: false,
      retryCount: prev.retryCount + 1,
    }))
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }
    return (
      <div
        role="alert"
        className="flex items-center gap-2 px-3 py-2 text-xs select-none"
        style={{
          marginTop: 4,
          backgroundColor: 'var(--surface)',
          color: 'var(--text-1, var(--text))',
          border: '1px solid var(--border, var(--line))',
          borderRadius: 'var(--r-shell)',
        }}
      >
        <span>灵动岛界面发生异常</span>
        <button
          type="button"
          onClick={this.handleRecover}
          aria-label="重新加载灵动岛"
          className="px-2 py-1 text-xs font-medium cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-hover, var(--surface))',
            color: 'var(--text-1, var(--text))',
            border: '1px solid var(--border, var(--line))',
            borderRadius: 'var(--r-control)',
            transition: 'opacity 150ms cubic-bezier(0.23, 1, 0.32, 1), transform 120ms cubic-bezier(0.23, 1, 0.32, 1)',
          }}
        >
          {this.state.retryCount >= 1 ? '重载窗口' : '重试'}
        </button>
      </div>
    )
  }
}

export default IslandErrorBoundary
