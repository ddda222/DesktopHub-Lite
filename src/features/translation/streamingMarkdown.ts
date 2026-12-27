/**
 * 流式 Markdown 轻量预处理（零 DOM 依赖，供 Node 单测直测）：
 * - 在流式输出途中提前闭合/隐藏孤立的 ```、**、*、` 以及未写完的 `[label](url`；
 * - 避免用户阅读途中闪出丑陋的未闭合源码符号。
 */

export function preprocessStreamingMarkdown(raw: string): string {
  let s = String(raw ?? '').replace(/\r\n?/g, '\n')
  if (!s) return ''

  // 1. 统计围栏代码块开关状态；围栏未闭合时直接隐去半截结尾标记或自动补齐闭合行
  const fenceMatches = s.match(/^```/gm) ?? []
  const insideCodeFence = fenceMatches.length % 2 === 1
  if (insideCodeFence) {
    return `${s}\n\`\`\``
  }

  // 2. 隐藏末尾尚未写完的 Markdown 链接片段（如 `[官网](https://ex`）
  s = s.replace(/\[([^\]\n]+)\]\([^)\n]*$/, '$1')
  // 末尾孤立开方括号标题标记（如 `[官`）在极短残片时保留正文避免闪符号
  s = s.replace(/\[([^\]\n]{1,24})$/, '$1')

  // 3. 逐行补齐或去掉未闭合的行内反引号与加粗/斜体标记（忽略已成对的代码段）
  const lines = s.split('\n')
  const processed = lines.map((line, idx) => {
    const isLast = idx === lines.length - 1
    if (!isLast) return line
    // 行内反引号个数为奇数：补齐末尾反引号使已输出代码平滑呈现，孤立末尾反引号直接隐去
    const backticks = (line.match(/`/g) ?? []).length
    let out = line
    if (backticks % 2 === 1) {
      if (out.endsWith('`')) {
        out = out.slice(0, -1)
      } else {
        out = `${out}\``
      }
    }

    // 暂时掩蔽已闭合的行内代码段，避免代码里的 * 被误当加粗/斜体
    const codeTokens: string[] = []
    out = out.replace(/`[^`]*`/g, (m) => {
      const id = codeTokens.push(m) - 1
      return `\u0000C${id}\u0000`
    })

    // 未闭合的加粗 `**`
    const boldCount = (out.match(/\*\*/g) ?? []).length
    if (boldCount % 2 === 1) {
      if (out.endsWith('**')) {
        out = out.slice(0, -2)
      } else {
        out = `${out}**`
      }
    }

    // 掩蔽已闭合 `**...**` 后检查单个未闭合 `*`（避开行首无序列表 `* `）
    const boldTokens: string[] = []
    out = out.replace(/\*\*[^*]*\*\*/g, (m) => {
      const id = boldTokens.push(m) - 1
      return `\u0000B${id}\u0000`
    })
    const bulletPrefix = /^\s*\*\s+/.exec(out)?.[0] ?? ''
    const rest = out.slice(bulletPrefix.length)
    const italicCount = (rest.match(/\*/g) ?? []).length
    let fixedRest = rest
    if (italicCount % 2 === 1) {
      if (fixedRest.endsWith('*')) {
        fixedRest = fixedRest.slice(0, -1)
      } else {
        fixedRest = `${fixedRest}*`
      }
    }
    out = bulletPrefix + fixedRest

    out = out.replace(/\u0000B(\d+)\u0000/g, (_m, i) => boldTokens[Number(i)] ?? '')
    out = out.replace(/\u0000C(\d+)\u0000/g, (_m, i) => codeTokens[Number(i)] ?? '')
    return out
  })

  return processed.join('\n')
}
