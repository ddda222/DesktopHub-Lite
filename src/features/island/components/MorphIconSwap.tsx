import '../styles/island-subcomponents.css'

export type MorphIconKind =
  | 'bot'
  | 'copy-done'
  | 'task-done'
  | 'route'
  | 'route-alert'
  | 'speaker'
  | 'peripheral'

export interface MorphIconSwapProps {
  kind: MorphIconKind
  volume?: number
  muted?: boolean
  waiting?: boolean
  size?: number
  bare?: boolean
  reduced?: boolean
}

export function MorphIconSwap({
  kind,
  volume = 60,
  muted = false,
  waiting = false,
  size = 20,
  bare = false,
  reduced = false
}: MorphIconSwapProps) {
  const toneClass = bare
    ? 'is-bare'
    : kind === 'copy-done' || kind === 'task-done' || kind === 'peripheral'
      ? 'is-success'
      : kind === 'bot'
        ? waiting
          ? 'is-amber'
          : 'is-accent'
        : kind === 'route-alert'
          ? waiting
            ? 'is-warning'
            : 'is-danger'
        : kind === 'speaker'
          ? muted || volume <= 0
            ? 'is-muted'
            : 'is-accent'
          : 'is-accent'

  const iconPx = Math.max(12, Math.round(size * (bare ? 0.85 : 0.65)))
  const cls = [
    'morph-icon-slot relative inline-flex flex-none items-center justify-center overflow-hidden rounded-full',
    toneClass,
    reduced ? 'is-reduced' : '',
    waiting ? 'is-waiting' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span className={cls} style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true">
      {kind === 'bot' ? (
        <svg
          width={iconPx}
          height={iconPx}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <g className="bot-ant">
            <path d="M12 8V4.2" />
            <circle cx="12" cy="3.2" r="1.2" fill="currentColor" />
          </g>
          <rect x="3.5" y="8" width="17" height="11.5" rx="3.5" />
          <g className="bot-eye">
            <circle cx="9.2" cy="13.5" r="1.2" fill="currentColor" />
            <circle cx="14.8" cy="13.5" r="1.2" fill="currentColor" />
          </g>
        </svg>
      ) : kind === 'copy-done' ? (
        <>
          {!reduced && (
            <span className="morph-swap-out">
              <svg
                width={iconPx}
                height={iconPx}
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="9" y="9" width="12" height="12" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            </span>
          )}
          <span className="morph-swap-in">
            <svg
              width={iconPx}
              height={iconPx}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="5 12.6 10 17.4 19.2 7.6" />
            </svg>
          </span>
        </>
      ) : kind === 'task-done' ? (
        <>
          {!reduced && (
            <span className="morph-swap-out">
              <svg
                width={iconPx}
                height={iconPx}
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 8V4.2" />
                <rect x="3.5" y="8" width="17" height="11.5" rx="3.5" />
                <circle cx="9.2" cy="13.5" r="1.2" fill="var(--accent)" />
                <circle cx="14.8" cy="13.5" r="1.2" fill="var(--accent)" />
              </svg>
            </span>
          )}
          <span className="morph-swap-in">
            <svg
              width={iconPx}
              height={iconPx}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="5 12.6 10 17.4 19.2 7.6" />
            </svg>
          </span>
        </>
      ) : kind === 'route' ? (
        <svg
          width={iconPx}
          height={iconPx}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="6" cy="18.5" r="2.2" />
          <circle cx="18" cy="5.5" r="2.2" fill="var(--success)" stroke="var(--success)" />
          <path className="morph-stroke-draw" d="M8.2 18.5H13a5 5 0 0 0 5-5V8" />
        </svg>
      ) : kind === 'route-alert' ? (
        <svg
          width={iconPx}
          height={iconPx}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 4.2 21 19.6H3L12 4.2Z" />
          <line x1="12" y1="10" x2="12" y2="14.2" />
          <circle cx="12" cy="17" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      ) : kind === 'speaker' ? (
        muted || volume <= 0 ? (
          <svg
            className="morph-mute-nudge"
            width={iconPx}
            height={iconPx}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polygon points="10 6 5.5 9.5 2 9.5 2 14.5 5.5 14.5 10 18 10 6" />
            <line
              className="morph-stroke-draw"
              x1="21"
              y1="6"
              x2="13"
              y2="18"
              stroke="var(--danger)"
              strokeWidth="2.5"
            />
          </svg>
        ) : (
          <svg
            width={iconPx}
            height={iconPx}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polygon points="10 6 5.5 9.5 2 9.5 2 14.5 5.5 14.5 10 18 10 6" />
            {volume > 0 && <path d="M14.2 9.2a4 4 0 0 1 0 5.6" />}
            {volume >= 48 && <path d="M17.5 6.8a7.4 7.4 0 0 1 0 10.4" opacity="0.72" />}
          </svg>
        )
      ) : (
        <>
          {!reduced && (
            <span className="morph-swap-out">
              <svg
                width={iconPx}
                height={iconPx}
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="6" y="3" width="12" height="18" rx="6" />
                <line x1="12" y1="7" x2="12" y2="11" />
              </svg>
            </span>
          )}
          <span className="morph-swap-in">
            <svg
              width={iconPx}
              height={iconPx}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="5 12.6 10 17.4 19.2 7.6" />
            </svg>
          </span>
        </>
      )}
    </span>
  )
}

export default MorphIconSwap
