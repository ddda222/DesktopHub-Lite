/**
 * 零依赖、高性能中文拼音首字母与智能应用/文件匹配引擎。
 *
 * 设计要点：
 * 1. 基于 `Intl.Collator('zh-CN-u-co-pinyin')` 的 23 个拼音首字母临界锚点，
 *    覆盖 GB2312 一级字库及 Unicode 常用汉字，无需携带庞大的全字库拼音表；
 * 2. 附带高频软件词组修正、多音字候选首字母映射与常见软件全拼/英文别名词典；
 * 3. 对字符查询结果进行轻量缓存，避免输入筛选时重复执行区域排序比较。
 */

export interface MatchAppInput {
  name: string
  target?: string
}

export interface MatchAppResult {
  matched: boolean
  score: number
}

/** 23 个标准汉语拼音声母临界锚点（i / u / v 不作声母），经实测与 ICU zh-CN-u-co-pinyin 严格对齐。 */
const PINYIN_ANCHORS: ReadonlyArray<readonly [string, string]> = [
  ['a', '吖'],
  ['b', '八'],
  ['c', '嚓'],
  ['d', '哒'],
  ['e', '讹'],
  ['f', '发'],
  ['g', '旮'],
  ['h', '哈'],
  ['j', '讥'],
  ['k', '咔'],
  ['l', '垃'],
  ['m', '妈'],
  ['n', '拿'],
  ['o', '喔'],
  ['p', '趴'],
  ['q', '七'],
  ['r', '然'],
  ['s', '仨'],
  ['t', '他'],
  ['w', '挖'],
  ['x', '夕'],
  ['y', '丫'],
  ['z', '匝']
]

const pinyinCollator: Intl.Collator | null =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-CN-u-co-pinyin', { sensitivity: 'base' })
    : null

/** 验证运行环境是否确实支持汉语拼音排序规则（非拼音排序时将启用内置回退映射）。 */
const collatorSupportsPinyin: boolean = (() => {
  if (!pinyinCollator) return false
  try {
    return pinyinCollator.compare('吖', '八') < 0 && pinyinCollator.compare('八', '嚓') < 0
  } catch {
    return false
  }
})()

/** 词组级修正表：精准消解常见软件名与桌面文件高频词中的多音字歧义。 */
const PHRASE_INITIAL_OVERRIDES: ReadonlyArray<readonly [string, string]> = [
  ['小红书', 'xhs'],
  ['浏览器', 'llq'],
  ['计算器', 'jsq'],
  ['记事本', 'jsb'],
  ['音乐', 'yy'],
  ['乐谱', 'yp'],
  ['乐曲', 'yq'],
  ['乐队', 'yd'],
  ['弹窗', 'tc'],
  ['弹幕', 'dm'],
  ['调节', 'tj'],
  ['调整', 'tz'],
  ['调试', 'ts'],
  ['银行', 'yh'],
  ['命令行', 'mlh'],
  ['重启', 'cq'],
  ['重要', 'zy'],
  ['重复', 'cf'],
  ['重新', 'cx'],
  ['长度', 'cd'],
  ['长城', 'cc'],
  ['下载', 'xz'],
  ['查询', 'cx'],
  ['检查', 'jc'],
  ['微信', 'wx'],
  ['钉钉', 'dd'],
  ['飞书', 'fs'],
  ['剪映', 'jy'],
  ['网易', 'wy'],
  ['腾讯', 'tx'],
  ['百度', 'bd'],
  ['阿里', 'al'],
  ['金山', 'js'],
  ['迅雷', 'xl'],
  ['有道', 'yd'],
  ['夸克', 'kk'],
  ['搜狗', 'sg'],
  ['美团', 'mt'],
  ['抖音', 'dy'],
  ['哔哩', 'bl'],
  ['桌面', 'zm'],
  ['文档', 'wd'],
  ['截图', 'jt'],
  ['录屏', 'lp'],
  ['视频', 'sp'],
  ['终端', 'zd'],
  ['设置', 'sz']
]

/** 单字主首字母修正或极简无 ICU 环境回退字典（含常用软件与桌面文件高频字）。 */
const CHAR_FALLBACK_MAP: Record<string, string> = {
  '〇': 'l',
  微: 'w', 信: 'x', 钉: 'd', 飞: 'f', 书: 's', 剪: 'j', 映: 'y',
  网: 'w', 易: 'y', 云: 'y', 音: 'y', 乐: 'l', 腾: 't', 讯: 'x',
  会: 'h', 议: 'y', 百: 'b', 度: 'd', 盘: 'p', 阿: 'a', 里: 'l',
  金: 'j', 山: 's', 文: 'w', 档: 'd', 迅: 'x', 雷: 'l', 有: 'y',
  道: 'd', 笔: 'b', 记: 'j', 夸: 'k', 克: 'k', 搜: 's', 狗: 'g',
  输: 's', 入: 'r', 法: 'f', 美: 'm', 团: 't', 抖: 'd', 哔: 'b',
  哩: 'l', 小: 'x', 红: 'h', 桌: 'z', 面: 'm', 截: 'j', 图: 't',
  录: 'l', 屏: 'p', 视: 's', 频: 'p', 终: 'z', 端: 'd', 浏: 'l',
  览: 'l', 器: 'q', 计: 'j', 算: 's', 事: 's', 本: 'b', 设: 's',
  置: 'z', 产: 'c', 品: 'p', 需: 'x', 求: 'q', 工: 'g', 作: 'z',
  报: 'b', 告: 'g', 复: 'f', 方: 'f', 案: 'a', 清: 'q', 单: 'd',
  待: 'd', 办: 'b', 配: 'p', 规: 'g', 划: 'h', 季: 'j', 周: 'z',
  件: 'j', 夹: 'j', 项: 'x', 目: 'm', 管: 'g', 理: 'l', 编: 'b',
  辑: 'j', 播: 'b', 放: 'f', 企: 'q', 业: 'y', 资: 'z', 源: 'y',
  电: 'd', 脑: 'n', 控: 'k', 制: 'z', 台: 't', 任: 'r', 务: 'w',
  画: 'h', 邮: 'y', 箱: 'x', 翻: 'f', 译: 'y', 便: 'b', 签: 'q',
  压: 'y', 缩: 's', 解: 'j', 命: 'm', 令: 'l', 行: 'x'
}

/** 高频多音字备选首字母表（供拼音候选序列匹配时同时兼容多读音）。 */
const POLYPHONIC_CANDIDATES: Record<string, string> = {
  乐: 'yl',
  调: 'td',
  重: 'cz',
  长: 'cz',
  行: 'xh',
  弹: 'td',
  校: 'xj',
  传: 'cz',
  藏: 'cz',
  单: 'ds',
  秘: 'mb',
  卡: 'kq',
  奇: 'qj',
  便: 'bp',
  解: 'jx',
  率: 'ls',
  系: 'xj',
  省: 'sx',
  泊: 'bp',
  区: 'qo',
  给: 'gj',
  查: 'cz',
  降: 'jx',
  朝: 'cz',
  参: 'cs',
  角: 'jq',
  屏: 'pb'
}

interface AliasGroup {
  /** 用于精准识别应用实体的关键词（英文短词按词边界匹配，避免误伤）。 */
  triggers: ReadonlyArray<string>
  /** 用户可输入的全拼、简写或英文/中文别名。 */
  aliases: ReadonlyArray<string>
}

/** 常见桌面软件全拼与中英文别名词典（触发与检索分离，兼顾双向搜索与防误触）。 */
const APP_ALIAS_GROUPS: ReadonlyArray<AliasGroup> = [
  { triggers: ['微信', 'wechat', 'weixin'], aliases: ['微信', 'weixin', 'wechat', 'wx'] },
  { triggers: ['企业微信', 'wecom', 'wxwork'], aliases: ['企业微信', 'wecom', 'wxwork', 'qiyeweixin', 'qywx'] },
  { triggers: ['qq', '腾讯qq'], aliases: ['qq', 'tencentqq', 'koukou'] },
  { triggers: ['tim', '腾讯tim'], aliases: ['tim', 'tencenttim'] },
  { triggers: ['飞书', 'feishu', 'lark'], aliases: ['飞书', 'feishu', 'lark', 'fs'] },
  { triggers: ['钉钉', 'dingtalk', 'dingding'], aliases: ['钉钉', 'dingtalk', 'dingding', 'dd'] },
  { triggers: ['wps', 'wps office', '金山文档', '金山办公'], aliases: ['wps', 'wpsoffice', 'jinshan', 'jinshanwendang'] },
  { triggers: ['visual studio code', 'vscode', 'vs code', 'code.exe', 'code'], aliases: ['visual studio code', 'vscode', 'vsc', 'code'] },
  { triggers: ['cursor'], aliases: ['cursor'] },
  { triggers: ['orca'], aliases: ['orca'] },
  { triggers: ['chrome', 'google chrome', '谷歌浏览器', '谷歌'], aliases: ['chrome', 'google', 'googlechrome', 'guge', 'gugeliulanqi', 'liulanqi'] },
  { triggers: ['edge', 'microsoft edge', 'msedge'], aliases: ['edge', 'microsoftedge', 'msedge', 'weiruanliulanqi', 'liulanqi'] },
  { triggers: ['firefox', '火狐', '火狐浏览器'], aliases: ['firefox', 'huohu', 'huohuliulanqi', 'ff'] },
  { triggers: ['telegram', '电报'], aliases: ['telegram', 'tg', 'dianbao'] },
  { triggers: ['discord'], aliases: ['discord', 'dc'] },
  { triggers: ['obsidian'], aliases: ['obsidian', 'ob'] },
  { triggers: ['notion'], aliases: ['notion'] },
  { triggers: ['steam', '蒸汽平台'], aliases: ['steam', 'zhengqi'] },
  { triggers: ['photoshop', 'adobe photoshop'], aliases: ['photoshop', 'ps', 'adobephotoshop'] },
  { triggers: ['premiere', 'premiere pro', 'adobe premiere'], aliases: ['premiere', 'pr', 'premierepro'] },
  { triggers: ['after effects', 'adobe after effects'], aliases: ['aftereffects', 'ae'] },
  { triggers: ['illustrator', 'adobe illustrator'], aliases: ['illustrator', 'ai', 'adobeillustrator'] },
  { triggers: ['obs', 'obs studio'], aliases: ['obs', 'obsstudio', 'luping'] },
  { triggers: ['剪映', 'jianying', 'capcut'], aliases: ['剪映', 'jianying', 'capcut', 'jy'] },
  { triggers: ['网易云音乐', '网易云', 'cloudmusic', 'netease'], aliases: ['网易云音乐', '网易云', 'wangyiyun', 'wangyiyunyinyue', 'cloudmusic', 'netease', 'wyy', 'yinyue'] },
  { triggers: ['qq音乐', 'qqmusic'], aliases: ['qq音乐', 'qqmusic', 'qqyinyue', 'yinyue'] },
  { triggers: ['腾讯会议', 'voov', 'wemeet'], aliases: ['腾讯会议', 'tengxunhuiyi', 'txhy', 'voov', 'wemeet'] },
  { triggers: ['百度网盘', 'baidunetdisk'], aliases: ['百度网盘', 'baiduwangpan', 'baidunetdisk', 'bdwp', 'wangpan'] },
  { triggers: ['阿里云盘', 'aliyundrive', 'alipan'], aliases: ['阿里云盘', 'aliyunpan', 'aliyundrive', 'alipan'] },
  { triggers: ['迅雷', 'thunder', 'xunlei'], aliases: ['迅雷', 'xunlei', 'thunder', 'xl'] },
  { triggers: ['有道', 'youdao'], aliases: ['有道', 'youdao', 'youdaoyunbiji', 'youdaocidian', 'yd'] },
  { triggers: ['夸克', 'quark'], aliases: ['夸克', 'kuake', 'quark', 'kk'] },
  { triggers: ['搜狗', 'sogou'], aliases: ['搜狗', 'sogou', 'sougou', 'sg'] },
  { triggers: ['哔哩哔哩', 'bilibili', 'b站'], aliases: ['哔哩哔哩', 'bilibili', 'bzhan', 'blbl'] },
  { triggers: ['抖音', 'douyin', 'tiktok'], aliases: ['抖音', 'douyin', 'tiktok', 'dy'] },
  { triggers: ['小红书', 'xiaohongshu', 'rednote'], aliases: ['小红书', 'xiaohongshu', 'rednote', 'xhs'] },
  { triggers: ['美团', 'meituan'], aliases: ['美团', 'meituan', 'mt'] },
  { triggers: ['windows terminal', 'terminal', '终端', 'wt.exe', 'wt'], aliases: ['windows terminal', 'windowsterminal', 'terminal', 'wt', 'zhongduan', 'zd'] },
  { triggers: ['powershell', 'pwsh'], aliases: ['powershell', 'pwsh'] },
  { triggers: ['cmd', 'cmd.exe', 'command prompt', '命令提示符'], aliases: ['cmd', 'commandprompt', 'minglingtishifu'] },
  { triggers: ['记事本', 'notepad'], aliases: ['记事本', 'notepad', 'jishiben', 'jsb'] },
  { triggers: ['计算器', 'calculator', 'calc'], aliases: ['计算器', 'calculator', 'calc', 'jisuanqi', 'jsq'] },
  { triggers: ['设置', 'settings', 'ms-settings'], aliases: ['设置', 'settings', 'shezhi', 'sz'] },
  { triggers: ['截图', 'snipping', 'snipaste', 'pixpin'], aliases: ['截图', 'jietu', 'snipping', 'snipaste', 'pixpin', 'jt'] },
  { triggers: ['资源管理器', '文件资源管理器', 'explorer', 'explorer.exe'], aliases: ['资源管理器', 'explorer', 'ziyuanguanliqi', 'wenjianguanliqi'] },
  { triggers: ['画图', 'mspaint', 'paint'], aliases: ['画图', 'huatu', 'mspaint', 'paint'] },
  { triggers: ['任务管理器', 'taskmgr', 'task manager'], aliases: ['任务管理器', 'taskmgr', 'taskmanager', 'renwuguanliqi'] },
  { triggers: ['控制面板', 'control panel'], aliases: ['控制面板', 'controlpanel', 'kongzhimianban'] },
  { triggers: ['typora'], aliases: ['typora', 'markdown'] },
  { triggers: ['postman'], aliases: ['postman'] },
  { triggers: ['apifox'], aliases: ['apifox'] },
  { triggers: ['docker', 'docker desktop'], aliases: ['docker', 'dockerdesktop'] },
  { triggers: ['7-zip', '7z', 'winrar', 'bandizip'], aliases: ['7zip', '7z', 'winrar', 'bandizip', 'yasuo'] }
]

interface CompiledAliasTrigger {
  raw: string
  hasNonAscii: boolean
  hasPunct: boolean
  isShort: boolean
}

interface CompiledAliasEntry {
  raw: string
  compact: string
}

interface CompiledAliasGroup {
  triggers: ReadonlyArray<CompiledAliasTrigger>
  aliases: ReadonlyArray<CompiledAliasEntry>
}

// 启动时预编译触发词分类与紧缩别名，避免每次击键对全量应用重复跑正则与 replace
const COMPILED_ALIAS_GROUPS: ReadonlyArray<CompiledAliasGroup> = APP_ALIAS_GROUPS.map((group) => ({
  triggers: group.triggers.map((raw) => ({
    raw,
    hasNonAscii: /[^\x00-\x7f]/.test(raw),
    hasPunct: raw.includes(' ') || raw.includes('.') || raw.includes('-'),
    isShort: raw.length <= 3
  })),
  aliases: group.aliases.map((raw) => ({
    raw,
    compact: raw.replace(/[\s\-_.]+/g, '')
  }))
}))

const singleCharCache = new Map<string, string>()
const pinyinInitialsCache = new Map<string, string>()
const initialTokensCache = new Map<string, InitialTokens>()

interface AppSearchIndexEntry {
  nameLower: string
  targetLower: string
  baseNameLower: string
  baseInitials: string
  tokens: InitialTokens
  aliases: ReadonlyArray<CompiledAliasEntry>
}

const appSearchIndexCache = new Map<string, AppSearchIndexEntry>()
const SEARCH_CACHE_MAX = 512

function isCjkChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)
}

function isAsciiAlnum(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  )
}

/** 二分查询单字汉语拼音首字母（a-z），失败则返回单字回退表或空串。 */
function getSingleCharInitial(ch: string): string {
  const cached = singleCharCache.get(ch)
  if (cached !== undefined) return cached

  let initial = ''
  if (ch === '〇') {
    initial = 'l'
  } else if (isCjkChar(ch)) {
    if (collatorSupportsPinyin && pinyinCollator) {
      if (pinyinCollator.compare(ch, PINYIN_ANCHORS[0][1]) >= 0) {
        let low = 0
        let high = PINYIN_ANCHORS.length - 1
        let hit = 0
        while (low <= high) {
          const mid = (low + high) >> 1
          if (pinyinCollator.compare(ch, PINYIN_ANCHORS[mid][1]) >= 0) {
            hit = mid
            low = mid + 1
          } else {
            high = mid - 1
          }
        }
        initial = PINYIN_ANCHORS[hit][0]
      }
    }
    if (!initial && CHAR_FALLBACK_MAP[ch]) {
      initial = CHAR_FALLBACK_MAP[ch]
    }
  } else if (isAsciiAlnum(ch)) {
    initial = ch.toLowerCase()
  }

  if (singleCharCache.size >= 4096) {
    singleCharCache.clear()
  }
  singleCharCache.set(ch, initial)
  return initial
}

/**
 * 提取文本的拼音首字母串（保留英文与数字小写，跳过空白和标点）。
 * 例如：「微信」→ "wx"、「网易云音乐」→ "wyyyy"、「QQ音乐」→ "qqyy"。
 */
export function getPinyinInitials(text: string): string {
  if (!text) return ''
  const cached = pinyinInitialsCache.get(text)
  if (cached !== undefined) return cached
  let out = ''
  let i = 0
  while (i < text.length) {
    let matchedPhrase = false
    for (const [phrase, initials] of PHRASE_INITIAL_OVERRIDES) {
      if (text.startsWith(phrase, i)) {
        out += initials
        i += phrase.length
        matchedPhrase = true
        break
      }
    }
    if (matchedPhrase) continue

    const ch = text[i]
    const init = getSingleCharInitial(ch)
    if (init) out += init
    i += ch.length
  }
  if (pinyinInitialsCache.size >= SEARCH_CACHE_MAX) {
    pinyinInitialsCache.clear()
  }
  pinyinInitialsCache.set(text, out)
  return out
}

interface InitialTokens {
  /** 主拼音首字母串（ASCII 小写保留）。 */
  primary: string
  /** 逐位候选字母集合（含多音字与英文词首字母）。 */
  candidates: string[]
  /** 英文词首字母 + 汉字首字母精简缩写（如 "Visual Studio Code" -> "vsc"）。 */
  acronymCandidates: string[]
}

/** 提取主拼音首字母、多音字候选集合与英文驼峰/分词首字母序列（带上限缓存）。 */
function buildInitialTokens(text: string): InitialTokens {
  const cached = initialTokensCache.get(text)
  if (cached) return cached
  const candidates: string[] = []
  const acronymCandidates: string[] = []
  let primary = ''
  let prevWasAsciiLetter = false
  let prevCharWasLower = false
  let i = 0

  while (i < text.length) {
    let matchedPhrase = false
    for (const [phrase, initials] of PHRASE_INITIAL_OVERRIDES) {
      if (text.startsWith(phrase, i)) {
        primary += initials
        for (let k = 0; k < phrase.length; k += 1) {
          const pch = phrase[k]
          const pInit = initials[k] ?? ''
          const poly = POLYPHONIC_CANDIDATES[pch]
          const merged = poly ? mergeChars(pInit, poly) : pInit
          if (merged) {
            candidates.push(merged)
            acronymCandidates.push(merged)
          }
        }
        i += phrase.length
        prevWasAsciiLetter = false
        prevCharWasLower = false
        matchedPhrase = true
        break
      }
    }
    if (matchedPhrase) continue

    const ch = text[i]
    if (isCjkChar(ch) || ch === '〇') {
      const init = getSingleCharInitial(ch)
      if (init) {
        primary += init
        const poly = POLYPHONIC_CANDIDATES[ch]
        const merged = poly ? mergeChars(init, poly) : init
        candidates.push(merged)
        acronymCandidates.push(merged)
      }
      prevWasAsciiLetter = false
      prevCharWasLower = false
    } else if (isAsciiAlnum(ch)) {
      const lower = ch.toLowerCase()
      primary += lower
      candidates.push(lower)
      const isUpper = ch >= 'A' && ch <= 'Z'
      const isWordStart = !prevWasAsciiLetter || (isUpper && prevCharWasLower)
      if (isWordStart) {
        acronymCandidates.push(lower)
      }
      prevWasAsciiLetter = !(ch >= '0' && ch <= '9')
      prevCharWasLower = ch >= 'a' && ch <= 'z'
    } else {
      prevWasAsciiLetter = false
      prevCharWasLower = false
    }
    i += ch.length
  }

  const res: InitialTokens = { primary, candidates, acronymCandidates }
  if (initialTokensCache.size >= SEARCH_CACHE_MAX) {
    initialTokensCache.clear()
  }
  initialTokensCache.set(text, res)
  return res
}

function mergeChars(first: string, extra: string): string {
  let res = first
  for (const ch of extra) {
    if (!res.includes(ch)) res += ch
  }
  return res
}

/** 连续匹配（支持多音字候选集），返回首次命中的起始下标，未命中返回 -1。 */
function findContiguousCandidateIndex(candidates: ReadonlyArray<string>, needle: string): number {
  if (!needle || needle.length > candidates.length) return -1
  outer: for (let start = 0; start <= candidates.length - needle.length; start += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (!candidates[start + offset].includes(needle[offset])) {
        continue outer
      }
    }
    return start
  }
  return -1
}

/** 有序子序列匹配（如 "cpwd" 命中 "cpxqwd"），返回跨度惩罚值，未命中返回 -1。 */
function findSubsequenceGap(candidates: ReadonlyArray<string>, needle: string): number {
  if (!needle || needle.length > candidates.length) return -1
  let qi = 0
  let firstIdx = -1
  let lastIdx = -1
  for (let i = 0; i < candidates.length && qi < needle.length; i += 1) {
    if (candidates[i].includes(needle[qi])) {
      if (firstIdx < 0) firstIdx = i
      lastIdx = i
      qi += 1
    }
  }
  if (qi < needle.length) return -1
  return lastIdx - firstIdx + 1 - needle.length
}

/** 提取标准化英文/数字分词与路径末段文件名，供别名精准触发。 */
function tokenizeWords(text: string): Set<string> {
  const tokens = new Set<string>()
  const matches = text.toLowerCase().match(/[a-z0-9]+/g)
  if (matches) {
    for (const token of matches) {
      tokens.add(token)
    }
  }
  return tokens
}

function extractTargetBase(target: string): string {
  const normalized = target.trim().replace(/^"+|"+$/g, '')
  if (!normalized) return ''
  const parts = normalized.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

function extractFileStem(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot > 0 ? filename.slice(0, dot) : filename
}

/** 收集与指定应用匹配的常见软件别名列表（复用预编译触发规则）。 */
function resolveAppAliases(
  nameLower: string,
  targetLower: string,
  baseNameLower: string
): CompiledAliasEntry[] {
  const stem = extractFileStem(baseNameLower)
  const wordTokens = tokenizeWords(`${nameLower} ${stem}`)
  const out: CompiledAliasEntry[] = []

  for (const group of COMPILED_ALIAS_GROUPS) {
    let hit = false
    for (const trigger of group.triggers) {
      if (trigger.hasNonAscii) {
        if (nameLower.includes(trigger.raw) || baseNameLower.includes(trigger.raw)) {
          hit = true
          break
        }
      } else if (trigger.hasPunct) {
        if (
          nameLower.includes(trigger.raw) ||
          baseNameLower.includes(trigger.raw) ||
          targetLower.includes(trigger.raw)
        ) {
          hit = true
          break
        }
      } else if (trigger.isShort) {
        if (wordTokens.has(trigger.raw)) {
          hit = true
          break
        }
      } else if (
        wordTokens.has(trigger.raw) ||
        nameLower.includes(trigger.raw) ||
        stem.includes(trigger.raw)
      ) {
        hit = true
        break
      }
    }
    if (hit) {
      for (const alias of group.aliases) {
        out.push(alias)
      }
    }
  }
  return out
}

/** 按 name + target 缓存应用的检索索引，消除连续击键时重复构造拼音、词表与别名数组。 */
function getAppSearchIndex(name: string, target: string): AppSearchIndexEntry {
  const cacheKey = `${name}\0${target}`
  const cached = appSearchIndexCache.get(cacheKey)
  if (cached) return cached

  const nameLower = name.toLowerCase()
  const targetLower = target.toLowerCase()
  const baseNameLower = targetLower ? extractTargetBase(targetLower) : ''
  const entry: AppSearchIndexEntry = {
    nameLower,
    targetLower,
    baseNameLower,
    baseInitials: baseNameLower ? getPinyinInitials(baseNameLower) : '',
    tokens: buildInitialTokens(name),
    aliases: resolveAppAliases(nameLower, targetLower, baseNameLower)
  }
  if (appSearchIndexCache.size >= SEARCH_CACHE_MAX) {
    appSearchIndexCache.clear()
  }
  appSearchIndexCache.set(cacheKey, entry)
  return entry
}

/**
 * 归一化用户输入搜索串：将全角 ASCII 与全角空格转为半角小写，避免中文输入法全角状态导致匹配失败。
 */
function normalizeSearchQuery(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code === 0x3000) {
      out += ' '
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0)
    } else {
      out += raw[i]
    }
  }
  return out.trim().toLowerCase()
}

const COMPACT_STRIP_RE = /[\s\-_.'’‘·]+/g
const ASCII_ALNUM_RE = /^[a-z0-9]+$/

/**
 * 评估单条应用是否匹配搜索词并返回相关性得分（分数越高越靠前）。
 */
export function matchAppQuery(app: MatchAppInput, query: string): MatchAppResult {
  const rawQuery = normalizeSearchQuery(query)
  if (!rawQuery) {
    return { matched: true, score: 0 }
  }

  const name = app.name ?? ''
  const target = app.target ?? ''
  const index = getAppSearchIndex(name, target)
  const { nameLower, targetLower, baseNameLower, baseInitials, tokens, aliases } = index
  // 同步剔除 Windows 拼音输入法组字期常见音节分隔符（如 w'x / wei'xin）
  const qCompact = rawQuery.replace(COMPACT_STRIP_RE, '')
  const isAlnumCompact = qCompact.length > 0 && ASCII_ALNUM_RE.test(qCompact)

  let bestScore = -1
  const bump = (score: number) => {
    if (score > bestScore) bestScore = score
  }

  // 1. 名称直接精确/前缀/子串匹配（最高优先级）
  if (nameLower === rawQuery) {
    bump(1000)
  } else if (nameLower.startsWith(rawQuery)) {
    bump(860 - Math.min(nameLower.length, 60))
  } else {
    const idx = nameLower.indexOf(rawQuery)
    if (idx >= 0) {
      bump(720 - Math.min(idx * 4, 80))
    }
  }

  // 2. 名称拼音首字母与英文首字母缩写匹配
  if (isAlnumCompact) {
    if (tokens.primary) {
      if (tokens.primary === qCompact) {
        bump(680)
      } else if (tokens.primary.startsWith(qCompact)) {
        bump(620 - Math.min(tokens.primary.length, 40))
      } else {
        const subIdx = tokens.primary.indexOf(qCompact)
        if (subIdx >= 0) {
          bump(550 - Math.min(subIdx * 4, 60))
        }
      }
    }

    // 多音字候选序列匹配
    const candIdx = findContiguousCandidateIndex(tokens.candidates, qCompact)
    if (candIdx === 0) {
      bump(tokens.candidates.length === qCompact.length ? 665 : 605 - Math.min(tokens.candidates.length, 40))
    } else if (candIdx > 0) {
      bump(535 - Math.min(candIdx * 4, 60))
    }

    // 英文单词/驼峰缩写与汉字混排首字母序列（如 Visual Studio Code -> vsc）
    const acroIdx = findContiguousCandidateIndex(tokens.acronymCandidates, qCompact)
    if (acroIdx === 0) {
      bump(tokens.acronymCandidates.length === qCompact.length ? 595 : 545)
    } else if (acroIdx > 0) {
      bump(495 - Math.min(acroIdx * 4, 50))
    }

    // 首字母有序子序列匹配（至少 2 个字符，避免单字母噪点过宽）
    if (qCompact.length >= 2) {
      const gap = findSubsequenceGap(tokens.acronymCandidates, qCompact)
      if (gap >= 0) {
        bump(430 - Math.min(gap * 12, 90))
      }
    }
  }

  // 3. 常见软件全拼与中英文别名词典匹配
  for (const alias of aliases) {
    if (alias.raw === rawQuery || (qCompact && alias.compact === qCompact)) {
      bump(580)
    } else if (
      rawQuery.length >= 2 &&
      (alias.raw.startsWith(rawQuery) || (qCompact && alias.compact.startsWith(qCompact)))
    ) {
      bump(515 - Math.min(alias.compact.length, 35))
    } else if (
      rawQuery.length >= 3 &&
      (alias.raw.includes(rawQuery) || (qCompact && alias.compact.includes(qCompact)))
    ) {
      bump(450)
    }
  }

  // 4. 目标可执行文件名与完整路径匹配
  if (targetLower) {
    if (baseNameLower) {
      if (baseNameLower.startsWith(rawQuery)) {
        bump(470)
      } else if (baseNameLower.includes(rawQuery)) {
        bump(410)
      } else if (qCompact.length >= 2 && isAlnumCompact) {
        if (baseInitials.startsWith(qCompact)) {
          bump(380)
        } else if (baseInitials.includes(qCompact)) {
          bump(340)
        }
      }
    }
    if (targetLower.includes(rawQuery)) {
      bump(300)
    }
  }

  // 5. 多词空格分词兜底（如 "wx 2" 或 "visual code"）
  if (bestScore < 0 && rawQuery.includes(' ')) {
    const parts = rawQuery.split(/\s+/).filter(Boolean)
    if (parts.length > 1 && parts.every(part => matchAppQuery(app, part).matched)) {
      bump(360)
    }
  }

  return bestScore >= 0 ? { matched: true, score: bestScore } : { matched: false, score: 0 }
}

/** 轻量单分词文本匹配：支持中英文子串与拼音首字母（含多音字及首字母子序列）。 */
function matchSingleTextToken(text: string, token: string): boolean {
  const lowerText = text.toLowerCase()
  if (lowerText.includes(token)) return true

  const compact = token.replace(/[\s\-_.'’‘·]+/g, '')
  if (!compact || !/^[a-z0-9]+$/.test(compact)) return false

  const primary = getPinyinInitials(text)
  if (primary.includes(compact)) return true

  const tokens = buildInitialTokens(text)
  if (findContiguousCandidateIndex(tokens.candidates, compact) >= 0) return true
  if (findContiguousCandidateIndex(tokens.acronymCandidates, compact) >= 0) return true
  if (compact.length >= 2 && findSubsequenceGap(tokens.acronymCandidates, compact) >= 0) return true

  return false
}

/**
 * 轻量文本匹配（供桌面文件搜索及通用列表过滤复用，支持中英文子串、空格分词与拼音首字母）。
 */
export function matchTextQuery(text: string, query: string): boolean {
  const trimmed = normalizeSearchQuery(query)
  if (!trimmed) return true
  if (text.toLowerCase().includes(trimmed)) return true

  const parts = trimmed.split(/\s+/).filter(Boolean)
  if (parts.length <= 1) {
    return matchSingleTextToken(text, trimmed)
  }
  return parts.every(part => matchSingleTextToken(text, part))
}
