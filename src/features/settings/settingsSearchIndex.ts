/**
 * 设置中控台 6+1 分组定义、旧分区向后兼容归一化与 Ctrl+K 静态搜索索引。
 *
 * 设计目的：
 * - 统一管理 3 分组 · 6+1 导航结构，避免各处硬编码分区名或漏改；
 * - 完整兼容历史调用传入的 `'general'` / `'mail'` / `'approvals'` / `'audio'`，平滑映射到新分区；
 * - 提供纯函数 `searchSettingsIndex`，支持零依赖离线搜索直达与单元测试。
 */
import type { SettingsSection } from '@/lib/desktop/desktop'

/** 新版 6+1 主控分区 ID */
export type WorkbenchSectionId =
  | 'appearance'
  | 'notifications'
  | 'apps'
  | 'clipboard'
  | 'translation'
  | 'system'
  | 'pack'

/** 外观与仪态实体拆解台的 4 个可点击解剖热区 */
export type InstrumentZoneId = 'surface' | 'wings' | 'rail' | 'orca'

/** 导航栏三大分组 ID */
export type NavGroupId = 'cockpit' | 'tools' | 'developer'

export interface SettingsNavItem {
  id: WorkbenchSectionId
  label: string
  group: NavGroupId
  shortDesc: string
}

export interface SettingsNavGroup {
  id: NavGroupId
  label: string
  secondary?: boolean
  items: SettingsNavItem[]
}

/** 3 分组 · 6+1 导航结构（砍掉空壳调音台 Tab，打包与联调降级置底） */
export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: 'cockpit',
    label: '核心驾驶舱',
    items: [
      { id: 'appearance', label: '外观与仪态', group: 'cockpit', shortDesc: '实时拆解台、主题、形态与避让' },
      { id: 'notifications', label: '通知与智能体', group: 'cockpit', shortDesc: '智能体接入、Orca 双账号、邮箱与微信' },
      { id: 'apps', label: '应用与快捷键', group: 'cockpit', shortDesc: '应用分组、隐藏项与实体键帽录制' }
    ]
  },
  {
    id: 'tools',
    label: '工具与数据',
    items: [
      { id: 'clipboard', label: '剪贴板与短语', group: 'tools', shortDesc: '历史上限、图片记录与分组管理' },
      { id: 'translation', label: '模型与翻译', group: 'tools', shortDesc: 'AI 服务商预设、接口与凭据密钥' },
      { id: 'system', label: '系统与数据', group: 'tools', shortDesc: '开机自启、版本更新、数据目录与备份' }
    ]
  },
  {
    id: 'developer',
    label: '开发者',
    secondary: true,
    items: [
      { id: 'pack', label: '打包与联调', group: 'developer', shortDesc: '项目打包脚本与开发者联调参数' }
    ]
  }
] as const

export const SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = SETTINGS_NAV_GROUPS.flatMap(g => g.items)

/** 将历史或外部传入的 SettingsSection 归一化到新版 6+1 分区 ID。 */
export function normalizeSettingsSection(section: SettingsSection | string | null | undefined): WorkbenchSectionId {
  switch (section) {
    case 'appearance':
    case 'general':
    case 'audio':
      return 'appearance'
    case 'notifications':
    case 'approvals':
    case 'mail':
      return 'notifications'
    case 'apps':
      return 'apps'
    case 'clipboard':
      return 'clipboard'
    case 'translation':
      return 'translation'
    case 'system':
      return 'system'
    case 'pack':
      return 'pack'
    default:
      return 'appearance'
  }
}

export interface SettingsSearchEntry {
  id: string
  title: string
  subtitle: string
  section: WorkbenchSectionId
  sectionLabel: string
  /** 若目标位于外观页，可指定联动聚焦的仪器拆解热区 */
  zone?: InstrumentZoneId
  /** 若目标在折叠手风琴内，可指定需要自动展开的折叠面板键 */
  disclosure?: string
  /** 若目标支持定位滚动，指定容器内元素的 data-setting-anchor 值 */
  anchor?: string
  /** 检索关键词（中英文同义词、主题别名与高频口语） */
  keywords: readonly string[]
}

/** 静态设置全量索引：覆盖高频设置、5 套特色主题、避让/隐私/自启/快捷键/Orca 等 */
export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  {
    id: 'theme-liquid-glass',
    title: '液态玻璃光学材质',
    subtitle: '独立通透折射玻璃主题 · 边缘透镜与阻尼水波',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'surface',
    anchor: 'theme-selector',
    keywords: ['玻璃', '液态玻璃', 'liquid-glass', 'glass', '折射', '材质', '透明', '主题']
  },
  {
    id: 'theme-styles',
    title: '主题模式与一机五魂风格',
    subtitle: '浅色 / 深色 / 星舰仪表 / 琥珀重工 / 像素掌机 / 蓝晒图纸 / 霓虹夜行',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'surface',
    anchor: 'theme-selector',
    keywords: ['主题', '星舰', 'midnight', '琥珀', '重工', '机甲', 'mecha', '像素', '掌机', 'pixel', '蓝晒', '图纸', 'blueprint', '霓虹', 'neon', '深色', '浅色', '跟随系统']
  },
  {
    id: 'motion-style',
    title: '动态节奏与动画风格',
    subtitle: '独立于显示主题的 7 档动效（自然 / 丝滑 / 弹跳 / 极速 / 柔和等）',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'surface',
    anchor: 'motion-selector',
    keywords: ['动效', '动态', '节奏', '动画', '弹跳', '弹簧', '丝滑', '极速', '流畅', 'motion', 'bounce', 'spring']
  },
  {
    id: 'audio-mixer-guide',
    title: '调音台设备与应用显隐管理（已下沉）',
    subtitle: '已移至灵动岛「声音」面板右上角「管理显示项」抽屉，点击即可实时开关输出设备与应用',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'surface',
    anchor: 'mixer-guide-hint',
    keywords: ['调音台', '声音', '音量', '音频', '扬声器', '耳机', '输出设备', '隐藏设备', '管理显示项', 'mixer', 'audio', 'volume']
  },
  {
    id: 'island-shape',
    title: '灵动岛三形态外壳',
    subtitle: '悬浮胶囊 / 贴顶刘海 / 贴顶分层（8px 独立悬浮卡）',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'surface',
    anchor: 'shape-selector',
    keywords: ['形态', '刘海', '悬浮', '分层', 'notch', 'floating', 'split', '外观', '外壳']
  },
  {
    id: 'privacy-capture',
    title: '会议 / 录屏隐身（防共享屏幕与截图）',
    subtitle: '全窗口在共享屏幕、录屏与截图中同时隐身，本机仍可见',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'surface',
    anchor: 'privacy-capture',
    keywords: ['隐私', '隐身', '会议', '录屏', '截屏', '截图', '共享屏幕', '防截屏', 'capture', 'privacy']
  },
  {
    id: 'telemetry-wings',
    title: '硬件微读数与左右翼舱遥测',
    subtitle: '实时网速、CPU、GPU、内存占用与 4 种仪表风格',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'wings',
    anchor: 'telemetry-panel',
    keywords: ['遥测', '微读数', '网速', 'cpu', 'gpu', '显卡', '处理器', '内存', '翼舱', '监控', '硬件']
  },
  {
    id: 'peripheral-battery',
    title: '无线键鼠电量与低电预警',
    subtitle: '罗技 HID++ 2.0、VGN 2.4G 与蓝牙键鼠电量检测',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'wings',
    anchor: 'peripheral-battery',
    keywords: ['键鼠', '电量', '电池', '鼠标', '键盘', '无线', '蓝牙', '低电', '外设']
  },
  {
    id: 'anchor-dodge',
    title: '停靠位置、胶囊常驻与全屏避让',
    subtitle: '左上 / 居中 / 右上磁吸停靠、最大化细线避让与方案 A 横向避让',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    zone: 'rail',
    anchor: 'anchor-rail',
    keywords: ['避让', '全屏', '细线', '横向避让', '滑开', '方案a', '停靠', '位置', '磁轨', '常驻', '锚点', 'anchor']
  },
  {
    id: 'visual-tuning',
    title: '缩放比例、悬停延时、光轨与减弱动画',
    subtitle: '75%~125% 缩放、展开/收起毫秒数、边缘光轨与减少动画',
    section: 'appearance',
    sectionLabel: '外观与仪态',
    disclosure: 'appearance-tuning',
    anchor: 'appearance-tuning',
    keywords: ['缩放', '大小', '延时', '毫秒', '悬停', '离开', '光轨', 'webgl', '减弱动画', '减少动画', '应用名称', '微调']
  },
  {
    id: 'orca-ring',
    title: 'Orca 双账号状态环与托管切号',
    subtitle: '胶囊同屏双账号配额环、置顶对比与本地无头通道刷新',
    section: 'notifications',
    sectionLabel: '通知与智能体',
    anchor: 'orca-accounts',
    keywords: ['orca', '账号', '双账号', '配额', '环', '切号', '无头', '子代理', '脉冲']
  },
  {
    id: 'approval-agents',
    title: '智能体连接与审批直答',
    subtitle: '检测本机 Codex / DSH / Orca 连接并接收审批与提问卡片',
    section: 'notifications',
    sectionLabel: '通知与智能体',
    anchor: 'approval-agents',
    keywords: ['智能体', '审批', 'codex', 'dsh', 'agent', '连接', '插件', '提问']
  },
  {
    id: 'mail-notices',
    title: '邮箱通知与 IMAP 收件监听',
    subtitle: '配置工作/个人邮箱，新邮件实时在灵动岛提醒',
    section: 'notifications',
    sectionLabel: '通知与智能体',
    anchor: 'mail-notices',
    keywords: ['邮箱', '邮件', 'mail', 'imap', '通知', '收件']
  },
  {
    id: 'wechat-reminder',
    title: '微信普通提醒',
    subtitle: '仅监听任务栏关注提醒，不读取聊天内容',
    section: 'notifications',
    sectionLabel: '通知与智能体',
    anchor: 'wechat-reminder',
    keywords: ['微信', 'wechat', '提醒', '任务栏', '红点']
  },
  {
    id: 'apps-manage',
    title: '应用清单、分类与隐藏应用恢复',
    subtitle: '管理快捷启动应用、新安装增量发现与失效项一键清理',
    section: 'apps',
    sectionLabel: '应用与快捷键',
    anchor: 'apps-manager',
    keywords: ['应用', '程序', '快捷方式', '隐藏', '恢复', '分类', '失效', '图标', 'apps']
  },
  {
    id: 'shortcuts-recorder',
    title: '全局快捷键实体键帽录制',
    subtitle: '直接按键盘录制唤出图标条、剪贴板、翻译与截图识字热键',
    section: 'apps',
    sectionLabel: '应用与快捷键',
    anchor: 'shortcuts-recorder',
    keywords: ['快捷键', '热键', '录制', '键帽', 'shortcut', 'ocr', '识字', '截图']
  },
  {
    id: 'clipboard-settings',
    title: '剪贴板捕获、图片记录与上限',
    subtitle: '暂停记录、新图片捕获、普通记录数量上限与安全清空',
    section: 'clipboard',
    sectionLabel: '剪贴板与短语',
    anchor: 'clipboard-core',
    keywords: ['剪贴板', '复制', '历史', '上限', '图片', '清空', '暂停', 'clipboard']
  },
  {
    id: 'clipboard-groups',
    title: '历史记录分组与常用短语分组',
    subtitle: '新增或清理剪贴板分组、常用短语与账密类别',
    section: 'clipboard',
    sectionLabel: '剪贴板与短语',
    disclosure: 'clipboard-groups',
    anchor: 'clipboard-groups',
    keywords: ['短语', '分组', '常用短语', '片段', '账密', 'snippet']
  },
  {
    id: 'translation-model',
    title: 'AI 模型预设、接口与 API 密钥',
    subtitle: 'DeepSeek / 火山方舟 / 通义千问 / Kimi / 硅基流动与系统凭据管理',
    section: 'translation',
    sectionLabel: '模型与翻译',
    anchor: 'translation-core',
    keywords: ['翻译', '模型', 'ai', '密钥', 'apikey', 'key', 'deepseek', 'kimi', '通义', '千问', '火山', '硅基', 'baseurl', '接口']
  },
  {
    id: 'system-startup',
    title: 'Windows 开机自启与路径接管',
    subtitle: '同步注册表与任务管理器启动项，冲突时一键改为当前程序自启',
    section: 'system',
    sectionLabel: '系统与数据',
    anchor: 'system-startup',
    keywords: ['自启', '开机', '启动', '接管', '注册表', 'startup', 'windows']
  },
  {
    id: 'system-updates',
    title: '版本信息与手动检查更新',
    subtitle: '查看当前版本、拉取 GitHub 发布说明与启动时检查更新开关',
    section: 'system',
    sectionLabel: '系统与数据',
    anchor: 'system-updates',
    keywords: ['更新', '版本', '升级', 'release', 'github', 'version']
  },
  {
    id: 'system-storage',
    title: '跨版本共享数据目录与旧数据迁移',
    subtitle: '查看当前数据目录与占用、切换共享目录、导入旧版数据与备份清理',
    section: 'system',
    sectionLabel: '系统与数据',
    disclosure: 'system-storage',
    anchor: 'system-storage',
    keywords: ['数据', '目录', '迁移', '旧版', '存储', '便携', '占用', 'storage']
  },
  {
    id: 'system-backup',
    title: '配置导出与预览恢复备份',
    subtitle: '导出或安全预览恢复应用清单、分类和显示偏好',
    section: 'system',
    sectionLabel: '系统与数据',
    disclosure: 'system-backup',
    anchor: 'system-backup',
    keywords: ['备份', '导出', '导入', '恢复', '配置', 'json', 'backup']
  },
  {
    id: 'developer-pack',
    title: '打包与联调（开发者）',
    subtitle: '配置项目打包命令、发布模板与开发者联调参数',
    section: 'pack',
    sectionLabel: '打包与联调',
    anchor: 'pack-console',
    keywords: ['打包', '联调', '开发者', '脚本', '发布', 'pack']
  }
] as const

/**
 * 在静态索引中匹配设置项。
 * - 空查询返回高频精选前 6 项，方便刚按下 Ctrl+K 即可一键直达；
 * - 支持多词空格拆分（AND 语义），按标题命中 > 关键词精准前缀 > 副标题包含排序。
 */
export function searchSettingsIndex(rawQuery: string, limit = 8): SettingsSearchEntry[] {
  const cleaned = rawQuery.trim().toLocaleLowerCase()
  if (!cleaned) {
    return SETTINGS_SEARCH_INDEX.slice(0, Math.min(limit, 6))
  }
  const tokens = cleaned.split(/\s+/).filter(Boolean)
  const scored: { entry: SettingsSearchEntry; score: number }[] = []

  for (const entry of SETTINGS_SEARCH_INDEX) {
    const title = entry.title.toLocaleLowerCase()
    const subtitle = entry.subtitle.toLocaleLowerCase()
    const sectionLabel = entry.sectionLabel.toLocaleLowerCase()
    const keywords = entry.keywords.map(k => k.toLocaleLowerCase())
    const haystack = `${title} ${subtitle} ${sectionLabel} ${keywords.join(' ')}`

    if (!tokens.every(token => haystack.includes(token))) continue

    let score = 0
    for (const token of tokens) {
      if (title === token) score += 100
      else if (title.startsWith(token)) score += 60
      else if (title.includes(token)) score += 40
      if (keywords.some(k => k === token)) score += 50
      else if (keywords.some(k => k.startsWith(token))) score += 30
      else if (keywords.some(k => k.includes(token))) score += 18
      if (subtitle.includes(token)) score += 10
      if (sectionLabel.includes(token)) score += 8
    }
    scored.push({ entry, score })
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map(item => item.entry)
}
