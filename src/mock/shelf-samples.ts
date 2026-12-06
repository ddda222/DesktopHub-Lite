import type { FilePreview, ShelfPreviewSample } from '@/features/files/shelf'

/** 生成一份合法的最小 2 页 PDF 二进制并以 data URI 返回，供网页端内置 PDF Quick Look 演示开箱即看。 */
function makeMinimalDemoPdfDataUri(): string {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    '4 0 obj\n<< /Length 252 >>\nstream\nBT\n/F1 20 Tf\n56 760 Td\n(DesktopHub-Lite Quick Look PDF Preview) Tj\n0 -34 Td\n/F1 12 Tf\n(Page 1 / 2 - Built-in Sample Document) Tj\n0 -24 Td\n(Press Left / Right arrows to switch files, Esc to close.) Tj\n0 -24 Td\n(You can also drag any real local PDF onto the island!) Tj\nET\nendstream\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '6 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 7 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    '7 0 obj\n<< /Length 164 >>\nstream\nBT\n/F1 18 Tf\n56 760 Td\n(Page 2 / 2 - Multi-Format Support) Tj\n0 -30 Td\n/F1 12 Tf\n(Supported: PDF, Excel XLSX/XLS/CSV, Word DOCX, Markdown, JSON, Image, Audio/Video.) Tj\nET\nendstream\nendobj\n'
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objects) {
    offsets.push(pdf.length)
    pdf += obj
  }
  const xrefStart = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  return `data:application/pdf;base64,${btoa(pdf)}`
}

/** 仅由网页演示按钮调用；全部多格式示例均在浏览器内存中生成，不读取本机文件。 */
export function makeShelfSamples(): ShelfPreviewSample[] {
  const canvas = document.createElement('canvas')
  canvas.width = 760; canvas.height = 420
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createLinearGradient(0, 0, 760, 420)
  gradient.addColorStop(0, '#5a97d6'); gradient.addColorStop(1, '#263869')
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 760, 420)
  ctx.fillStyle = '#ffffff1e'; ctx.beginPath(); ctx.arc(620, 78, 165, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = '#f8fafc'; ctx.font = '600 36px sans-serif'; ctx.fillText('随手暂存，Quick Look 秒看。', 48, 224)
  ctx.fillStyle = '#cbd5e1'; ctx.font = '19px sans-serif'; ctx.fillText('DesktopHub Lite · 多格式文件快速预览示例', 48, 268)

  const now = Date.now()
  const base: FilePreview = {
    kind: 'info',
    size: null,
    modifiedMs: now,
    extension: null,
    mime: null,
    text: null,
    dataUri: null,
    html: null,
    sheets: null,
    truncated: false,
    notice: null
  }
  const sample = (
    id: string,
    name: string,
    preview: Partial<FilePreview>,
    isDir = false,
    available = true
  ): ShelfPreviewSample => ({
    item: { id: `preview-${id}`, name, path: `D:/演示文件/${name}`, isDir, available },
    preview: { ...base, ...preview }
  })

  return [
    sample('pdf', 'DesktopHub-产品说明.pdf', {
      kind: 'pdf',
      extension: 'PDF',
      mime: 'application/pdf',
      size: 14820,
      dataUri: makeMinimalDemoPdfDataUri()
    }),
    sample('excel', 'Q4运营数据看板.xlsx', {
      kind: 'spreadsheet',
      extension: 'XLSX',
      size: 46280,
      sheets: [
        {
          name: '营收明细',
          totalRows: 7,
          totalCols: 5,
          truncated: false,
          rows: [
            ['月份', '产品线', '活跃用户', '转化率', '净营收 (CNY)'],
            ['2026-10', 'DesktopHub Lite', '18,420', '14.2%', '248,600'],
            ['2026-10', 'Orca Studio', '9,310', '18.6%', '312,400'],
            ['2026-11', 'DesktopHub Lite', '22,190', '15.8%', '296,800'],
            ['2026-11', 'Orca Studio', '11,040', '19.4%', '368,200'],
            ['2026-12', 'DesktopHub Lite', '26,750', '16.9%', '354,900'],
            ['2026-12', 'Orca Studio', '13,280', '20.1%', '429,500']
          ]
        },
        {
          name: '渠道汇总',
          totalRows: 5,
          totalCols: 4,
          truncated: false,
          rows: [
            ['渠道', '新增安装', '7日留存', '负责人'],
            ['官网直达', '14,820', '68.4%', '林屿'],
            ['GitHub Release', '9,640', '74.1%', '陈序'],
            ['社区口碑推荐', '6,210', '71.9%', '周漫'],
            ['内部团队协作', '3,190', '82.6%', '沈川']
          ]
        }
      ]
    }),
    sample('docx', '版本发布评审纪要.docx', {
      kind: 'docx',
      extension: 'DOCX',
      size: 32640,
      html: [
        '<h1>DesktopHub Lite v0.1.4 发布评审纪要</h1>',
        '<p><strong>评审结论：</strong>全部 8 项体验优化已在浏览器预演与桌面端单元测试中通过验收，具备打包上线条件。</p>',
        '<h2>一、核心交付清单</h2>',
        '<ul>',
        '<li><strong>文件中转站 Quick Look：</strong>支持 PDF、Excel 多工作表搜索、Word 语义阅读、图片缩放与音视频播放。</li>',
        '<li><strong>灵动岛三态秩序：</strong>收起态、瞬态通知（如「已截屏」）与展开态保持连续宽度阶梯与统一字号体系。</li>',
        '<li><strong>Orca 智能体联动：</strong>工作中替换为克制呼吸图标，问答直答卡覆盖单选、多选与自由输入闭环。</li>',
        '</ul>',
        '<h2>二、兼容性核验表</h2>',
        '<table><thead><tr><th>检查项</th><th>覆盖范围</th><th>状态</th></tr></thead><tbody>',
        '<tr><td>全主题适配</td><td>8 套主题（跟随系统 / 浅色 / 深色 / 星舰 / 琥珀 / 像素 / 蓝晒 / 霓虹）</td><td>通过</td></tr>',
        '<tr><td>右键菜单边界</td><td>收起态与展开态，floating / notch / split 三形态零裁切</td><td>通过</td></tr>',
        '<tr><td>离线可复现构建</td><td>Cargo --offline --locked 与前端单测 100% 绿灯</td><td>通过</td></tr>',
        '</tbody></table>',
        '<blockquote>提示：在网页预览模式下，你也可以直接把本机真实的 .docx / .xlsx / .pdf 文件拖进灵动岛进行实测。</blockquote>'
      ].join('')
    }),
    sample('text', '本周交付说明.md', {
      kind: 'text',
      extension: 'MD',
      size: 1368,
      text: [
        '# 本周交付说明',
        '',
        '> Quick Look 支持 Markdown「阅读排版 / 源码行号」一键切换，并支持一键复制全文。',
        '',
        '## 核验要点',
        '- [x] 展开态顶部抓手区零状态文案泄露',
        '- [x] 收起态「已截屏」瞬态宽度与排版统一',
        '- [x] 右键菜单收起态与展开态完整展示无极矮滚动条',
        '- [x] Orca 工作中改用精致呼吸图标，详情收进悬停提示',
        '- [x] 中转站支持拖入真实本地文件并居中 Quick Look 预览',
        '',
        '```ts',
        'export function quickLookShortcut(key: string) {',
        '  return key === "Space" ? "open" : key === "Escape" ? "close" : "noop"',
        '}',
        '```'
      ].join('\n')
    }),
    sample('json', 'orca-config.json', {
      kind: 'text',
      extension: 'JSON',
      size: 628,
      text: JSON.stringify(
        {
          enabled: true,
          pollIntervalSec: 3,
          quickLook: {
            maxSheetRows: 500,
            maxSheetCols: 50,
            formats: ['pdf', 'xlsx', 'xls', 'csv', 'docx', 'md', 'json', 'image', 'audio', 'video']
          }
        },
        null,
        2
      )
    }),
    sample('image', '界面效果.png', {
      kind: 'image',
      extension: 'PNG',
      mime: 'image/png',
      size: 28416,
      dataUri: canvas.toDataURL('image/png')
    }),
    sample('legacy', '历史方案归档.doc', {
      kind: 'legacy-office',
      extension: 'DOC',
      size: 194560,
      notice: '旧版二进制 .doc 文档暂不支持内嵌渲染，点击下方按钮即可用系统默认程序打开。'
    }),
    sample('missing', '已移动的文件.txt', {}, false, false)
  ]
}
