/**
 * 安静空状态（全站可复用）：插画 + 标题 + 一句说明 + 一个文字按钮。
 * 视觉 1:1 复刻原型 C（c-card-shelf）空状态，样式见 quiet-empty.css。
 */
import type { CSSProperties, ReactNode } from 'react'
import Icon from '@/components/Icon'
import type { QuietEmptyStateProps } from './types'
import './quiet-empty.css'

/* 原型 common.js 的截图缩略（插画内容，非界面色） */
const SHOT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#151925"/><stop offset="1" stop-color="#0c0e14"/></linearGradient><linearGradient id="a1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b8cff" stop-opacity=".5"/><stop offset="1" stop-color="#5b8cff" stop-opacity="0"/></linearGradient><linearGradient id="a2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3ad6a8" stop-opacity=".32"/><stop offset="1" stop-color="#3ad6a8" stop-opacity="0"/></linearGradient><linearGradient id="hero" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2a3a78"/><stop offset="1" stop-color="#5a2e6e"/></linearGradient></defs><rect width="1280" height="720" fill="url(#bg)"/><rect width="232" height="720" fill="#141823"/><rect x="0" y="0" width="1280" height="36" fill="#10131b"/><circle cx="22" cy="18" r="6" fill="#ff5f57"/><circle cx="42" cy="18" r="6" fill="#febc2e"/><circle cx="62" cy="18" r="6" fill="#28c840"/><rect x="520" y="11" width="240" height="14" rx="7" fill="#1d2230"/><rect x="24" y="64" width="28" height="28" rx="8" fill="#5b8cff"/><rect x="64" y="71" width="108" height="14" rx="7" fill="#e8ebf3" opacity=".9"/><rect x="14" y="120" width="204" height="40" rx="10" fill="#222839"/><g fill="#8892a8"><rect x="30" y="132" width="16" height="16" rx="4" fill="#9db6ff"/><rect x="58" y="134" width="96" height="12" rx="6" fill="#dfe5f5"/><rect x="30" y="180" width="16" height="16" rx="4"/><rect x="58" y="182" width="80" height="12" rx="6" opacity=".7"/><rect x="30" y="224" width="16" height="16" rx="4"/><rect x="58" y="226" width="112" height="12" rx="6" opacity=".7"/><rect x="30" y="268" width="16" height="16" rx="4"/><rect x="58" y="270" width="70" height="12" rx="6" opacity=".7"/><rect x="30" y="312" width="16" height="16" rx="4"/><rect x="58" y="314" width="92" height="12" rx="6" opacity=".7"/></g><rect x="24" y="620" width="184" height="72" rx="14" fill="#1b2030"/><circle cx="52" cy="656" r="14" fill="#f29455"/><rect x="76" y="646" width="90" height="10" rx="5" fill="#dfe5f5" opacity=".85"/><rect x="76" y="662" width="60" height="9" rx="4.5" fill="#8892a8" opacity=".7"/><text x="272" y="92" font-family="Segoe UI, sans-serif" font-size="30" font-weight="600" fill="#f1f3f9">Performance</text><text x="272" y="120" font-family="Segoe UI, sans-serif" font-size="16" fill="#8a93a8">Animation frames · last 7 days</text><rect x="1000" y="70" width="112" height="38" rx="19" fill="#1f2433"/><rect x="1124" y="70" width="120" height="38" rx="19" fill="#5b8cff"/><rect x="1150" y="84" width="68" height="10" rx="5" fill="#fff" opacity=".95"/><rect x="1024" y="84" width="64" height="10" rx="5" fill="#c8cfdf" opacity=".8"/><g font-family="Segoe UI, sans-serif"><rect x="272" y="148" width="304" height="112" rx="18" fill="url(#hero)"/><text x="296" y="184" font-size="15" fill="#c9d3ff">Avg frame rate</text><text x="296" y="234" font-size="40" font-weight="600" fill="#fff">118.6</text><text x="420" y="234" font-size="18" fill="#c9d3ff">fps</text><rect x="592" y="148" width="304" height="112" rx="18" fill="#181d29"/><text x="616" y="184" font-size="15" fill="#8a93a8">Dropped frames</text><text x="616" y="234" font-size="40" font-weight="600" fill="#f1f3f9">0.42%</text><rect x="790" y="210" width="74" height="28" rx="14" fill="#173a2e"/><text x="806" y="230" font-size="15" fill="#4fe0a8">-1.8%</text><rect x="912" y="148" width="332" height="112" rx="18" fill="#181d29"/><text x="936" y="184" font-size="15" fill="#8a93a8">Long tasks</text><text x="936" y="234" font-size="40" font-weight="600" fill="#f1f3f9">17</text><rect x="1060" y="206" width="160" height="30" rx="8" fill="#232a3b"/><rect x="1060" y="206" width="104" height="30" rx="8" fill="#f29455" opacity=".85"/></g><rect x="272" y="280" width="624" height="408" rx="18" fill="#161a25"/><g stroke="#232a3a" stroke-width="2"><path d="M300 360H868M300 440H868M300 520H868M300 600H868"/></g><path d="M300 560 357 532 414 548 471 498 528 512 585 462 642 476 699 430 756 446 813 404 868 418V640H300Z" fill="url(#a1)"/><path d="M300 560 357 532 414 548 471 498 528 512 585 462 642 476 699 430 756 446 813 404 868 418" fill="none" stroke="#7aa2ff" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/><path d="M300 610 357 600 414 606 471 584 528 590 585 568 642 574 699 552 756 560 813 538 868 546V640H300Z" fill="url(#a2)"/><path d="M300 610 357 600 414 606 471 584 528 590 585 568 642 574 699 552 756 560 813 538 868 546" fill="none" stroke="#3ad6a8" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/><circle cx="699" cy="430" r="8" fill="#0c0e14" stroke="#fff" stroke-width="3"/><rect x="664" y="372" width="80" height="34" rx="9" fill="#f1f3f9"/><rect x="678" y="385" width="52" height="9" rx="4.5" fill="#151925"/><rect x="300" y="304" width="150" height="14" rx="7" fill="#dfe5f5" opacity=".85"/><rect x="300" y="326" width="96" height="10" rx="5" fill="#8892a8" opacity=".6"/><rect x="912" y="280" width="332" height="408" rx="18" fill="#161a25"/><rect x="936" y="304" width="120" height="14" rx="7" fill="#dfe5f5" opacity=".85"/><g><circle cx="948" cy="364" r="8" fill="#7aa2ff"/><rect x="966" y="358" width="150" height="12" rx="6" fill="#c8cfdf" opacity=".75"/><rect x="1180" y="358" width="40" height="12" rx="6" fill="#8892a8"/><circle cx="948" cy="418" r="8" fill="#3ad6a8"/><rect x="966" y="412" width="120" height="12" rx="6" fill="#c8cfdf" opacity=".75"/><rect x="1180" y="412" width="40" height="12" rx="6" fill="#8892a8"/><circle cx="948" cy="472" r="8" fill="#f29455"/><rect x="966" y="466" width="170" height="12" rx="6" fill="#c8cfdf" opacity=".75"/><rect x="1180" y="466" width="40" height="12" rx="6" fill="#8892a8"/><circle cx="948" cy="526" r="8" fill="#c58bff"/><rect x="966" y="520" width="100" height="12" rx="6" fill="#c8cfdf" opacity=".75"/><rect x="1180" y="520" width="40" height="12" rx="6" fill="#8892a8"/><circle cx="948" cy="580" r="8" fill="#ff6b81"/><rect x="966" y="574" width="140" height="12" rx="6" fill="#c8cfdf" opacity=".75"/><rect x="1180" y="574" width="40" height="12" rx="6" fill="#8892a8"/></g><rect x="936" y="624" width="284" height="40" rx="12" fill="#222839"/><rect x="1020" y="639" width="116" height="10" rx="5" fill="#9db6ff"/></svg>`

const SHOT_STYLE: CSSProperties = {
  backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(SHOT_SVG)}")`
}

export interface QuietCardStackArtProps {
  /**
   * 三张卡片的内容，顺序为 [左, 中, 右]；中卡在最上层。
   * 某一项为 undefined 时沿用默认插画（左：绿色色卡；中：「Aa」；右：截图缩略），
   * 传入内容时该卡改为 --quiet-card 底并居中显示内容。
   */
  cards?: readonly [ReactNode?, ReactNode?, ReactNode?]
  className?: string
}

export function QuietCardStackArt({ cards, className }: QuietCardStackArtProps) {
  const [left, center, right] = cards ?? []
  return (
    <div className={className ? `quiet-stack ${className}` : 'quiet-stack'} aria-hidden="true">
      <span className="quiet-stack-card is-left" data-custom={left === undefined ? undefined : ''}>
        {left}
      </span>
      <span className="quiet-stack-card is-center" data-custom={center === undefined ? undefined : ''}>
        {center === undefined ? 'Aa' : center}
      </span>
      <span
        className="quiet-stack-card is-right"
        data-custom={right === undefined ? undefined : ''}
        style={right === undefined ? SHOT_STYLE : undefined}
      >
        {right}
      </span>
    </div>
  )
}

/**
 * 说明文字按中文句读（，。；：！？及半角逗号、分号、叹号、问号）切成不可拆的短句：
 * 换行只落在标点之后，避免「截图 / 后」这类词被拆到两行；单句超宽时仍在句内正常换行。
 */
function splitEmptyDescription(text: string): string[] {
  return text.match(/[^，。；：！？,;!?]+[，。；：！？,;!?]*\s*|[，。；：！？,;!?]+\s*/g) ?? [text]
}

/** art 不传 = 默认三卡插画；传 null = 无插画（如搜索无匹配） */
export function QuietEmptyState({ art, title, description, action, compact = false, dataAttrs }: QuietEmptyStateProps) {
  const artNode = art === undefined ? <QuietCardStackArt /> : art
  return (
    <div {...dataAttrs} className={compact ? 'quiet-empty is-compact' : 'quiet-empty'} role="status">
      {artNode}
      <h3 className="quiet-empty-title">{title}</h3>
      {description && (
        <p className="quiet-empty-desc">
          {splitEmptyDescription(description).map((seg, i) => (
            <span key={i} className="quiet-empty-seg">
              {seg}
            </span>
          ))}
        </p>
      )}
      {action && (
        <button type="button" className="quiet-empty-action" title={action.title} onClick={action.onClick} {...action.dataAttrs}>
          {action.icon && <Icon name={action.icon} size={14} />}
          <span className="quiet-empty-action-label">{action.label}</span>
        </button>
      )}
    </div>
  )
}

export default QuietEmptyState
