/**
 * 自定义主题 v1/v2/v3 JSON 导出、严格校验导入、兼容迁移与本地图片压缩工具。
 *
 * 依赖：./types、./presetsData、./registry、./runtimeState。
 */
import {
  MAX_THEME_JSON_CHARS,
  getCachedThemeAssetSync,
  isValidThemeAssetId,
  parseImageDataUrl,
  toThemeAssetExportEntry,
  type ThemeAssetExportEntry,
} from '@/lib/themeAssets'
import {
  DEFAULT_THEME_CUSTOM_V3,
  THEME_BUTTON_KINDS,
  THEME_BUTTON_STATES,
  THEME_ZONE_IDS,
  collectReferencedAssetIds,
  createDefaultButtonShadowSpec,
  createDefaultGradientSpec,
  createDefaultThemeCustomV3,
  normalizeThemeCustomV3,
  parseFlexibleColor,
  type ThemeCustomV3,
} from '@/lib/themeCustomV3'
import { DEFAULT_THEME_CUSTOM_VARS, THEME_BASE_TEMPLATES } from './presetsData'
import { COLOR_OPACITY_PAIRS, THEME_PARAM_GROUPS, THEME_PARAM_REGISTRY, normalizeThemeCustomVars } from './registry'
import { getLastActiveV3, loadThemeCustomV3 } from './runtimeState'
import type {
  CompressedBgImage,
  ExportThemeJsonOptions,
  ParsedThemeImportDocument,
  ThemeAiExportDocument,
  ThemeCustomVars,
  ThemeExportDocumentV3,
  ThemeExportGroup,
  ThemeExportItem,
  ThemeParamGroupId,
} from './types'

/** 格式化带本地时区偏移的 ISO 时间戳（如 2026-12-22T17:45:00+08:00） */
function formatLocalIsoTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const absMin = Math.abs(offsetMin)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`
  )
}

/** 生成默认主题导出文件名：desktophub-theme-YYYYMMDD-HHmmss.json */
export function buildThemeExportFileName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `desktophub-theme-${stamp}.json`
}

/** 构造导出文档的去重 assets 表，确保任意图片 base64 仅出现一次。 */
function buildExportAssetsMap(
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  extraAssets?: Record<string, ThemeAssetExportEntry>
): { assets: Record<string, ThemeAssetExportEntry>; mainAssetId: string } {
  const assets: Record<string, ThemeAssetExportEntry> = {}
  const registerEntry = (id: string, entry: ThemeAssetExportEntry) => {
    if (isValidThemeAssetId(id) && !(id in assets)) {
      assets[id] = entry
    }
  }
  if (extraAssets) {
    for (const [id, entry] of Object.entries(extraAssets)) {
      registerEntry(id, entry)
    }
  }

  let mainAssetId = isValidThemeAssetId(v3.backdropAssetId) ? v3.backdropAssetId : ''
  if (vars.bgImageDataUrl) {
    try {
      const parsed = parseImageDataUrl(vars.bgImageDataUrl)
      mainAssetId = parsed.id
      registerEntry(parsed.id, {
        mime: parsed.mime,
        width: 0,
        height: 0,
        bytes: parsed.bytes,
        sha256: parsed.sha256,
        data: parsed.base64,
      })
    } catch {
      // 忽略异常无效数据 URL
    }
  }

  for (const assetId of collectReferencedAssetIds(v3)) {
    if (assetId in assets) continue
    const cached = getCachedThemeAssetSync(assetId)
    if (cached) {
      registerEntry(cached.id, toThemeAssetExportEntry(cached))
    }
  }
  return { assets, mainAssetId }
}

/** 生成默认 AI 主题模板文件名：desktophub-ai-theme[-preset]-YYYYMMDD-HHmmss.json */
export function buildAiThemeExportFileName(presetName?: string, date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const safeName = (presetName ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .slice(0, 20)
  return safeName
    ? `desktophub-ai-theme-${safeName}-${stamp}.json`
    : `desktophub-ai-theme-${stamp}.json`
}

/** 构造面向 AI 的极简全量中文语义字典（单源取自 THEME_PARAM_REGISTRY + v3 全外观分组，零排版字段）。 */
function buildAiThemeDocs(): { params: Record<string, string>; v3: Record<string, string> } {
  const params: Record<string, string> = {}
  for (const key of Object.keys(THEME_PARAM_REGISTRY) as Array<keyof ThemeCustomVars>) {
    if (key === 'bgImageDataUrl') {
      params[key] = '背景图占位（无base64，留空串）'
      continue
    }
    const meta = THEME_PARAM_REGISTRY[key]
    const extra = meta.options
      ? `[${meta.options.join('|')}]`
      : meta.range
        ? `[${meta.range[0]}-${meta.range[1]}${meta.unit ?? ''}]`
        : ''
    params[key] = `${meta.label}${extra}`
  }

  const v3: Record<string, string> = {
    'baseTemplate': '底模板[graphite|acrylic]',
    'tone': '明暗基调[dark|light]',
    'backdropAssetId': '全局壁纸ID（留空）',
    'globalGradient': '高级渐变{enabled,type(linear/radial/conic/mesh),angle,cx,cy,shape,stops,meshPoints,flow,flowSeconds,flowZones,dither}；改stops自动开启',
    'globalImage': '全局背景图{fit,posX,posY,scale,tintColor,tintOpacity}',
    'textures': '质感叠层(2层){kind(none/grain/paper/brushed/wood/stone),intensity,scale,angle,blend,tint,zones}；非none自动给强度',
    'zones.<collapsed|expanded|settings|popover|windows>': '5分区背景{source(inherit/solid/gradient/image),color,opacity,gradient,fit,posX,posY,scale,imageOpacity,dim,imageBlur,tintColor,tintOpacity}；填值自动切source',
    'buttons.borderWidth/radius': '按钮描边(0-2px)与圆角(0-999px，999胶囊，默认不钳8px)',
    'buttons.activeBg/activeFg/activeBorder': '按钮激活态底色/字色/边框色',
    'buttons.specularColor/holdFillColor/holdFillFg': '镜面微光色、长按蓄力填充底色/字色',
    'buttons.kinds.<primary|secondary|ghost|danger|verb|icon>.<rest|hover|active|disabled>': '6类×4态按钮(verb动词轻钮/icon纯图标钮)：{bg,bgOpacity,fg,border,borderOpacity,shadow,textShadow}',
    'typography': '字体(fontSans/fontMono/fontWeightBase/Strong/letterSpacing/fontScale 90-115%)、标题/页签/徽章/输入字色与textShadow(改参数自动升custom并解sync)',
    'elevation': '外壳/卡片描边粗细线型(solid/dashed/dotted/double/none)、多层阴影数组(*ShadowLayers，改内容自动开Custom)、内发光与内衬片',
    'radius': 'lockConcentric默认false(填多大生效多大)；13项独立圆角(shell/bar/card/tile/button/input/select/menu/chip/badge/checkbox/segmented/scrollbar)',
    'borders': '6类独立边框(shell/card/input/select/menu/segmented)：{color,width,style}',
    'surfaces': '灵动岛顶栏/设置侧栏与顶栏/4副窗(clipboardPopupBg/altTabBg/stickyBg/previewBg)独立底色',
    'glass': 'allowSeeThrough/opacityFloor(10-100%，bgOpacity<96自动解锁)/innerBlur',
    'controls': '开关/滑块/分段器/输入框/占位符/光标/复选框(含弹簧勾选)/滚动条/焦点环/选区；select含触发框/菜单/选项交互全部25项',
    'semantic/icons/charts': '4语义微色、图标色与线宽与9分类强调色、图表色板(semantic/accent-ramp/custom)',
    'effects.edgeLight': '边缘流光(默认关闭，trigger默认hover)',
    'customCss': '可选补充CSS{css,snippets}；填非空css且未显式enabled:false会自动开启',
  }

  return { params, v3 }
}

/**
 * 导出专为外部 AI 设计的精简自解释单文件 JSON（彻底移除双写 groups 与巨量图片 base64）。
 * 文件体积精炼在 ~15–25 KB，外部 AI 可一次完整读取并准确修改每一项视觉外观。
 */
export function exportAiThemeDocument(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): ThemeAiExportDocument {
  const normalized = normalizeThemeCustomVars(vars)
  const rawV3 = options?.v3 ? normalizeThemeCustomV3(options.v3) : getLastActiveV3() ?? loadThemeCustomV3()
  const exportParams: ThemeCustomVars = {
    ...normalized,
    enabled: true,
    bgImageDataUrl: '',
  }
  const hasCssContent =
    rawV3.customCss.css.trim().length > 0 ||
    rawV3.customCss.snippets.some((s) => s.enabled && s.css.trim().length > 0)
  const exportCustomCss = hasCssContent
    ? rawV3.customCss
    : { css: '', snippets: [] }
  const compactKinds = {} as Record<string, Record<string, Record<string, unknown>>>
  const defaultShadow = createDefaultButtonShadowSpec()
  for (const kind of THEME_BUTTON_KINDS) {
    compactKinds[kind] = {}
    for (const state of THEME_BUTTON_STATES) {
      const st = rawV3.buttons.kinds[kind][state]
      const isDefaultShadow =
        st.shadow.preset === 'auto' &&
        !st.shadow.css &&
        st.shadow.x === defaultShadow.x &&
        st.shadow.y === defaultShadow.y &&
        st.shadow.blur === defaultShadow.blur &&
        st.shadow.spread === defaultShadow.spread &&
        st.shadow.color.toLowerCase() === defaultShadow.color &&
        st.shadow.opacity === defaultShadow.opacity &&
        Boolean(st.shadow.inset) === Boolean(defaultShadow.inset)
      compactKinds[kind][state] = {
        bg: st.bg,
        ...(st.bgOpacity !== 'auto' ? { bgOpacity: st.bgOpacity } : {}),
        fg: st.fg,
        border: st.border,
        ...(st.borderOpacity !== 'auto' ? { borderOpacity: st.borderOpacity } : {}),
        shadow: isDefaultShadow ? 'auto' : st.shadow,
        textShadow: st.textShadow,
      }
    }
  }
  const exportV3 = {
    ...rawV3,
    backdropAssetId: '',
    buttons: {
      ...rawV3.buttons,
      kinds: compactKinds,
    },
    customCss: exportCustomCss,
  } as unknown as ThemeAiExportDocument['v3']
  const cleanName = typeof options?.presetName === 'string' ? options.presetName.trim() : ''

  const doc: ThemeAiExportDocument = {
    _aiGuide: {
      purpose: 'DesktopHub-Lite 单文件语义化视觉主题模板（不含图片 base64，改完直接导入即全软件 10 类窗口生效）。',
      strictRules: [
        '只允许修改视觉外观（颜色/透明度/阴影/文字阴影/圆角/边框/材质/渐变/字体），严禁新增或修改任何排版尺寸字段（如 padding/gap/margin/grid/flex/width/height/位置）。',
        '保留合法 JSON 结构，可直接保留或删去所有以 _ 开头的说明键（导入器会自动忽略）。',
        '不要编造图片 base64 或修改收起态锁宽，保证正文与背景对比度清晰可读。',
        '透明副窗（clipboard-popup / alt-tab-switcher）的全局底色应留在外壳/分区配置内，不要通过 customCss 给 html/body/#app 涂实底。',
      ],
      colorFormats: '所有颜色字段均支持 #RGB、#RGBA、#RRGGBB、#RRGGBBAA、rgb()、rgba()、transparent（部分槽位支持 auto）。',
      autoActivateHint: '只需直接修改具体数值即可，导入器会自动激活透底/按钮阴影/文字阴影/多层阴影/高级渐变/分区覆盖/纹理/customCss 对应开关。',
      outputFormat: '请直接返回完整合法的 JSON 对象（可用 ```json 代码块包裹），不要省略未改动字段。',
    },
    _docs: buildAiThemeDocs(),
    schemaVersion: 3,
    app: 'DesktopHub-Lite',
    exportedAt: formatLocalIsoTimestamp(options?.now),
    baseTemplate: exportV3.baseTemplate,
    tone: exportV3.tone,
    ...(cleanName ? { presetName: cleanName } : {}),
    params: exportParams,
    v3: exportV3,
  }
  return doc
}

export function exportAiThemeJson(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): string {
  // 采用紧凑 1 空格缩进并保持结构清晰，让单文件 AI JSON 稳定落在 ~15–25KB 黄金区间
  return JSON.stringify(exportAiThemeDocument(vars, options), null, 1)
}

/** 递归剥离所有以 `_` 开头的中文注释/说明键（保留真实参数结构不变）。 */
function stripUnderscoreKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripUnderscoreKeys(item))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.startsWith('_')) continue
      out[k] = stripUnderscoreKeys(v)
    }
    return out
  }
  return value
}

/** 从 JSON.parse 异常中提取人类可读的行号/位置信息。 */
function formatJsonParseError(err: unknown, rawText: string): string {
  const msg = err instanceof Error ? err.message : String(err)
  const lineCol = msg.match(/line\s+(\d+)\s+column\s+(\d+)/i)
  if (lineCol) {
    return `JSON 语法无效（第 ${lineCol[1]} 行第 ${lineCol[2]} 列）：${msg}`
  }
  const posMatch = msg.match(/position\s+(\d+)/i)
  if (posMatch) {
    const pos = Math.min(rawText.length, Math.max(0, Number(posMatch[1])))
    const before = rawText.slice(0, pos)
    const line = before.split('\n').length
    const col = pos - before.lastIndexOf('\n')
    return `JSON 语法无效（第 ${line} 行第 ${col} 列）：${msg}`
  }
  return `JSON 语法无效，请检查文件内容（${msg}）`
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v))
}

function hasTextShadowDiff(
  a: { x: number; y: number; blur: number; color: string; opacity: number },
  b: { x: number; y: number; blur: number; color: string; opacity: number }
): boolean {
  return (
    a.x !== b.x ||
    a.y !== b.y ||
    a.blur !== b.blur ||
    a.color.toLowerCase() !== b.color.toLowerCase() ||
    a.opacity !== b.opacity
  )
}

function hasShadowLayersDiff(
  current: ThemeCustomV3['elevation']['shellShadowLayers'],
  defaults: ThemeCustomV3['elevation']['shellShadowLayers']
): boolean {
  if (current.length !== defaults.length) return true
  for (let i = 0; i < current.length; i++) {
    const a = current[i]
    const b = defaults[i]
    if (
      a.enabled !== b.enabled ||
      a.x !== b.x ||
      a.y !== b.y ||
      a.blur !== b.blur ||
      a.spread !== b.spread ||
      a.color.toLowerCase() !== b.color.toLowerCase() ||
      a.opacity !== b.opacity ||
      Boolean(a.inset) !== Boolean(b.inset)
    ) {
      return true
    }
  }
  return false
}

function hasGradientDiff(
  current: ThemeCustomV3['globalGradient'],
  defaults: ReturnType<typeof createDefaultGradientSpec>
): boolean {
  if (current.type !== defaults.type || current.angle !== defaults.angle) return true
  if (current.cx !== defaults.cx || current.cy !== defaults.cy || current.shape !== defaults.shape) return true
  if (current.stops.length !== defaults.stops.length) return true
  for (let i = 0; i < current.stops.length; i++) {
    const a = current.stops[i]
    const b = defaults.stops[i]
    if (
      a.color.toLowerCase() !== b.color.toLowerCase() ||
      a.alpha !== b.alpha ||
      a.pos !== b.pos
    ) {
      return true
    }
  }
  if (current.meshPoints.length !== defaults.meshPoints.length) return true
  for (let i = 0; i < current.meshPoints.length; i++) {
    const a = current.meshPoints[i]
    const b = defaults.meshPoints[i]
    if (
      a.color.toLowerCase() !== b.color.toLowerCase() ||
      a.alpha !== b.alpha ||
      a.x !== b.x ||
      a.y !== b.y ||
      a.r !== b.r
    ) {
      return true
    }
  }
  return false
}

/**
 * 8 大隐形门控智能自动激活（Smart Auto-Activate）：
 * 只要外部 AI 或用户在 JSON 中填写了具体视觉数值，自动激活对应开关（尊重显式关闭意图）。
 */
function applySmartAutoActivate(
  rawObj: Record<string, unknown>,
  rawMergedParams: Record<string, unknown>,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3
): { vars: ThemeCustomVars; v3: ThemeCustomV3 } {
  const rawV3 = isPlainObject(rawObj.v3) ? rawObj.v3 : {}
  const rawGlass = isPlainObject(rawV3.glass) ? rawV3.glass : {}
  const nextVars: ThemeCustomVars = { ...vars }
  const defaultsV3 = createDefaultThemeCustomV3()
  const defaultGrad = createDefaultGradientSpec()
  const defaultBtnShadow = createDefaultButtonShadowSpec()

  // 门控 1：透底保护自动解锁（bgOpacity < 96、渐变模式 gradientOpacity < 96 或任一分区 opacity < 96）
  const rawBgColorParsed = parseFlexibleColor(rawMergedParams.bgColor)
  const bgOpacityExplicit =
    (rawMergedParams.bgOpacity !== undefined && rawMergedParams.bgOpacity !== null && rawMergedParams.bgOpacity !== '') ||
    Boolean(rawBgColorParsed?.hasAlpha || rawBgColorParsed?.isTransparent)
  let minSeeThroughOpacity: number | null = null
  if (bgOpacityExplicit && nextVars.bgOpacity < 96) {
    minSeeThroughOpacity = nextVars.bgOpacity
  }
  const gradOpacityExplicit =
    rawMergedParams.gradientOpacity !== undefined &&
    rawMergedParams.gradientOpacity !== null &&
    rawMergedParams.gradientOpacity !== ''
  if (nextVars.bgMode === 'gradient' && gradOpacityExplicit && nextVars.gradientOpacity < 96) {
    minSeeThroughOpacity =
      minSeeThroughOpacity === null
        ? nextVars.gradientOpacity
        : Math.min(minSeeThroughOpacity, nextVars.gradientOpacity)
  }
  for (const zId of THEME_ZONE_IDS) {
    const z = v3.zones[zId]
    if (z.opacity !== 'auto' && z.opacity < 96) {
      minSeeThroughOpacity =
        minSeeThroughOpacity === null ? z.opacity : Math.min(minSeeThroughOpacity, z.opacity)
    }
  }
  if (minSeeThroughOpacity !== null) {
    const untouchedDefaultOpaque =
      rawGlass.allowSeeThrough === false &&
      !rawBgColorParsed?.hasAlpha &&
      !rawBgColorParsed?.isTransparent &&
      minSeeThroughOpacity >= DEFAULT_THEME_CUSTOM_VARS.bgOpacity
    if (!untouchedDefaultOpaque) {
      v3.glass.allowSeeThrough = true
      v3.glass.opacityFloor = Math.min(v3.glass.opacityFloor, Math.max(10, minSeeThroughOpacity))
    }
  }

  // 门控 2：按钮阴影参数有非默认改动而 preset 仍是 auto → 自动升为 custom
  const rawButtons = isPlainObject(rawV3.buttons) ? rawV3.buttons : {}
  const rawBtnKinds = isPlainObject(rawButtons.kinds) ? rawButtons.kinds : {}
  for (const kind of THEME_BUTTON_KINDS) {
    const rawKind = isPlainObject(rawBtnKinds[kind]) ? rawBtnKinds[kind] : {}
    for (const state of THEME_BUTTON_STATES) {
      const rawState = isPlainObject(rawKind[state]) ? rawKind[state] : {}
      const rawSh = rawState.shadow
      const sh = v3.buttons.kinds[kind][state].shadow
      if (sh.preset === 'auto' && isPlainObject(rawSh)) {
        const modified =
          sh.x !== defaultBtnShadow.x ||
          sh.y !== defaultBtnShadow.y ||
          sh.blur !== defaultBtnShadow.blur ||
          sh.spread !== defaultBtnShadow.spread ||
          sh.color.toLowerCase() !== defaultBtnShadow.color ||
          sh.opacity !== defaultBtnShadow.opacity ||
          Boolean(sh.inset) !== Boolean(defaultBtnShadow.inset) ||
          Boolean(sh.css)
        if (modified) {
          sh.preset = 'custom'
        }
      }
    }
  }

  // 门控 3：文字阴影参数改动而 preset 仍是 none → 自动升为 custom，并自动解除被单独改动的 headingSync / metricSync
  const rawTypo = isPlainObject(rawV3.typography) ? rawV3.typography : {}
  const rawTs = isPlainObject(rawTypo.textShadow) ? rawTypo.textShadow : {}
  const ts = v3.typography.textShadow
  const bodyChanged = isPlainObject(rawTs.body) && hasTextShadowDiff(ts.body, defaultsV3.typography.textShadow.body)
  const headingChanged =
    isPlainObject(rawTs.heading) && hasTextShadowDiff(ts.heading, defaultsV3.typography.textShadow.heading)
  const metricChanged =
    isPlainObject(rawTs.metric) && hasTextShadowDiff(ts.metric, defaultsV3.typography.textShadow.metric)
  if (ts.preset === 'none' && (bodyChanged || headingChanged || metricChanged)) {
    ts.preset = 'custom'
  }
  if (headingChanged) {
    ts.headingSync = false
  }
  if (metricChanged) {
    ts.metricSync = false
  }

  // 门控 4：立体多层阴影数组有非空自定义改动而 *ShadowCustom 为 false → 自动开启
  const rawElev = isPlainObject(rawV3.elevation) ? rawV3.elevation : {}
  if (
    Array.isArray(rawElev.shellShadowLayers) &&
    rawElev.shellShadowLayers.length > 0 &&
    !v3.elevation.shellShadowCustom &&
    hasShadowLayersDiff(v3.elevation.shellShadowLayers, defaultsV3.elevation.shellShadowLayers)
  ) {
    v3.elevation.shellShadowCustom = true
  }
  if (
    Array.isArray(rawElev.cardShadowLayers) &&
    rawElev.cardShadowLayers.length > 0 &&
    !v3.elevation.cardShadowCustom &&
    hasShadowLayersDiff(v3.elevation.cardShadowLayers, defaultsV3.elevation.cardShadowLayers)
  ) {
    v3.elevation.cardShadowCustom = true
  }
  if (
    Array.isArray(rawElev.popShadowLayers) &&
    rawElev.popShadowLayers.length > 0 &&
    !v3.elevation.popShadowCustom &&
    hasShadowLayersDiff(v3.elevation.popShadowLayers, defaultsV3.elevation.popShadowLayers)
  ) {
    v3.elevation.popShadowCustom = true
  }

  // 门控 5：全局高级渐变色标/类型改动 → 自动开启 globalGradient.enabled，必要时切 bgMode='gradient'
  const rawGlobalGrad = isPlainObject(rawV3.globalGradient) ? rawV3.globalGradient : {}
  const globalGradModified =
    Object.keys(rawGlobalGrad).length > 0 &&
    hasGradientDiff(v3.globalGradient, defaultGrad) &&
    v3.globalGradient.stops.length >= 2
  if (globalGradModified) {
    v3.globalGradient.enabled = true
    if (nextVars.bgMode === 'solid' && rawMergedParams.bgMode === undefined) {
      nextVars.bgMode = 'gradient'
    }
  }

  // 门控 6：分区覆盖填写了色值/渐变/图片而 source 仍是 inherit → 自动推导对应 source
  const rawZones = isPlainObject(rawV3.zones) ? rawV3.zones : {}
  for (const zId of THEME_ZONE_IDS) {
    const z = v3.zones[zId]
    const rawZ = isPlainObject(rawZones[zId]) ? rawZones[zId] : {}
    if (z.source === 'inherit') {
      if (z.assetId) {
        z.source = 'image'
      } else if (
        z.gradient.enabled ||
        (isPlainObject(rawZ.gradient) && hasGradientDiff(z.gradient, defaultGrad))
      ) {
        z.source = 'gradient'
        z.gradient.enabled = true
      } else if (z.color !== 'auto' || z.opacity !== 'auto') {
        z.source = 'solid'
      }
    }
  }

  // 门控 7：纹理层选了非 none 种类而 intensity === 0 → 给合理默认可见强度 18
  for (const layer of v3.textures) {
    if (layer.kind !== 'none' && layer.intensity === 0) {
      layer.intensity = 18
      if (layer.zones.length === 0) {
        layer.zones = ['collapsed', 'expanded']
      }
    }
  }

  // 门控 8：customCss 有实际样式内容且未显式关闭 → 自动开启 enabled = true
  const rawCustomCss = isPlainObject(rawV3.customCss) ? rawV3.customCss : {}
  const hasCssText =
    v3.customCss.css.trim().length > 0 ||
    v3.customCss.snippets.some((s) => s.enabled && s.css.trim().length > 0)
  if (hasCssText && rawCustomCss.enabled !== false) {
    v3.customCss.enabled = true
  }

  return { vars: nextVars, v3 }
}
export function exportThemeCustomVarsDocument(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): ThemeExportDocumentV3 {
  const normalized = normalizeThemeCustomVars(vars)
  const rawV3 = options?.v3 ? normalizeThemeCustomV3(options.v3) : getLastActiveV3() ?? loadThemeCustomV3()
  const { assets, mainAssetId } = buildExportAssetsMap(normalized, rawV3, options?.assets)
  const exportV3: ThemeCustomV3 = {
    ...rawV3,
    backdropAssetId: mainAssetId || rawV3.backdropAssetId,
  }
  const exportParams: ThemeCustomVars = {
    ...normalized,
    bgImageDataUrl: '',
  }

  const baseTheme =
    options?.baseTheme === 'acrylic'
      ? 'acrylic'
      : options?.baseTheme === 'lumina'
        ? 'lumina'
        : options?.baseTheme === 'custom'
          ? 'custom'
          : 'dark'
  const groups = {} as Record<ThemeParamGroupId, ThemeExportGroup>

  for (const groupMeta of THEME_PARAM_GROUPS) {
    groups[groupMeta.id] = {
      label: groupMeta.label,
      items: {},
    }
  }

  for (const key of Object.keys(THEME_PARAM_REGISTRY) as Array<keyof ThemeCustomVars>) {
    const meta = THEME_PARAM_REGISTRY[key]
    const value = key === 'bgImageDataUrl' ? (mainAssetId ? `asset:${mainAssetId}` : '') : exportParams[key]
    const item: ThemeExportItem = {
      label: meta.label,
      value,
      cssVars: meta.cssVars,
      usedIn: meta.usedIn,
      format: meta.format,
    }
    if (meta.unit) item.unit = meta.unit
    if (meta.range) item.range = meta.range
    if (meta.options) item.options = meta.options
    if (key === 'bgImageDataUrl' && mainAssetId) {
      const entry = assets[mainAssetId]
      const kb = entry ? Math.max(1, Math.round(entry.bytes / 1024)) : 0
      item.note = `已去重存入顶层 assets['${mainAssetId}']（约 ${kb} KB），仅内嵌一份`
    }
    groups[meta.group].items[key] = item
  }

  const doc: ThemeExportDocumentV3 = {
    schemaVersion: 3,
    app: 'DesktopHub-Lite',
    exportedAt: formatLocalIsoTimestamp(options?.now),
    baseTheme,
    origin: baseTheme,
    baseTemplate: exportV3.baseTemplate,
    tone: exportV3.tone,
    groups,
    params: exportParams,
    v3: exportV3,
    assets,
  }
  const cleanName = typeof options?.presetName === 'string' ? options.presetName.trim() : ''
  if (cleanName) {
    doc.presetName = cleanName
  }
  return doc
}

export function exportThemeCustomVarsJson(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): string {
  return JSON.stringify(exportThemeCustomVarsDocument(vars, options), null, 2)
}

/**
 * 解析并严格校验导入的主题 JSON（支持 v3 / v2 / v1）：
 * - 校验 JSON 文本体积上限（4.5 MB），防止恶意超大文件卡死；
 * - 校验所有 assets 条目与内嵌 bgImageDataUrl 的魔数、体积上限（1.5 MB）与 SHA-256 完整性，拒绝静默丢图；
 * - v2 / v1 带图 JSON 自动去重升格至 v3.backdropAssetId + assets 表；
 * - v3 文档优先按 baseTemplate 叠加基础模板再应用参数覆盖。
 */
export function parseImportedThemeDocument(
  rawText: string,
  externalAssets?: Record<string, ThemeAssetExportEntry>
): ParsedThemeImportDocument {
  if (rawText.length > MAX_THEME_JSON_CHARS) {
    throw new Error('主题文件体积超过上限（最大 4.5 MB）')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    throw new Error(formatJsonParseError(err, rawText))
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('无效的 JSON 配置格式')
  }

  // 递归剥离所有以 _ 开头的说明/注释键（_aiGuide / _docs / _note / _comment）
  const obj = stripUnderscoreKeys(parsed) as Record<string, unknown>
  const versionRaw = obj.schemaVersion
  const schemaVersion: 1 | 2 | 3 = versionRaw === 3 ? 3 : versionRaw === 2 ? 2 : 1
  const knownKeys = new Set<string>(Object.keys(THEME_PARAM_REGISTRY))
  const merged: Record<string, unknown> = {}
  const explicitParamKeys = new Set<string>()
  const groupParamKeys = new Set<string>()
  let matchedCount = 0

  // v3 支持基于 baseTemplate（graphite / acrylic）铺设底座
  const baseTplKey =
    obj.baseTemplate === 'acrylic'
      ? 'acrylic'
      : obj.baseTemplate === 'graphite'
        ? 'graphite'
        : null
  if (schemaVersion === 3 && baseTplKey) {
    Object.assign(merged, THEME_BASE_TEMPLATES[baseTplKey].patch)
  }

  const applyRecord = (source: Record<string, unknown>, markExplicit = false) => {
    for (const [key, val] of Object.entries(source)) {
      if (knownKeys.has(key) && val !== undefined) {
        merged[key] = val
        if (markExplicit) explicitParamKeys.add(key)
        matchedCount++
      }
    }
  }

  // ③ 旧版 v1：优先兼容 { theme: { ... } }，否则兼容顶层扁平对象
  if (obj.theme && typeof obj.theme === 'object' && !Array.isArray(obj.theme)) {
    applyRecord(obj.theme as Record<string, unknown>, true)
  } else {
    applyRecord(obj, true)
  }

  // ② 旧版 v2/v3 groups.*.items.*.value（仅作为缺键回退，绝不覆盖 params 里的改动！）
  let assetRefFromGroup = ''
  if (obj.groups && typeof obj.groups === 'object' && !Array.isArray(obj.groups)) {
    for (const groupVal of Object.values(obj.groups as Record<string, unknown>)) {
      if (!groupVal || typeof groupVal !== 'object' || Array.isArray(groupVal)) continue
      const items = (groupVal as Record<string, unknown>).items
      if (!items || typeof items !== 'object' || Array.isArray(items)) continue
      for (const [key, entry] of Object.entries(items as Record<string, unknown>)) {
        if (!knownKeys.has(key)) continue
        if (entry && typeof entry === 'object' && !Array.isArray(entry) && 'value' in entry) {
          const val = (entry as Record<string, unknown>).value
          if (val !== undefined) {
            if (key === 'bgImageDataUrl' && typeof val === 'string' && val.startsWith('asset:')) {
              const id = val.slice(6).trim()
              if (isValidThemeAssetId(id)) assetRefFromGroup = id
              matchedCount++
            } else {
              merged[key] = val
              groupParamKeys.add(key)
              matchedCount++
            }
          }
        }
      }
    }
  }

  // ① 最高优先级：顶层 params（彻底终结 AI 改了 params 却被旧 groups 静默反杀的致命 Bug）
  if (obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)) {
    applyRecord(obj.params as Record<string, unknown>, true)
  }

  if (matchedCount === 0 && !obj.v3) {
    throw new Error('未在 JSON 中找到有效的主题外观参数')
  }

  // 解析并校验顶层 assets 表（若有）；.dhtheme 包通过 externalAssets 合并包内文件条目
  const assets: Record<string, ThemeAssetExportEntry> = {}
  if (externalAssets) {
    for (const [assetId, entry] of Object.entries(externalAssets)) {
      if (isValidThemeAssetId(assetId)) {
        assets[assetId] = entry
      }
    }
  }
  if (obj.assets && typeof obj.assets === 'object' && !Array.isArray(obj.assets)) {
    for (const [assetId, rawEntry] of Object.entries(obj.assets as Record<string, unknown>)) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new Error(`图片资产条目 ${assetId} 格式无效`)
      }
      const entry = rawEntry as Record<string, unknown>
      if (typeof entry.data !== 'string' || typeof entry.mime !== 'string') {
        // .dhtheme 包模式允许条目携带 file 路径并由 externalAssets / 缓存提供数据
        if (typeof entry.file === 'string' && entry.file.startsWith('assets/')) {
          const hitExternal =
            (isValidThemeAssetId(assetId) && assets[assetId]) ||
            (isValidThemeAssetId(assetId)
              ? (() => {
                  const cached = getCachedThemeAssetSync(assetId)
                  return cached ? toThemeAssetExportEntry(cached) : undefined
                })()
              : undefined)
          if (hitExternal) {
            assets[hitExternal.sha256.slice(0, 16)] = hitExternal
            continue
          }
        }
        throw new Error(`图片资产 ${assetId} 缺少 data 或 mime`)
      }
      const expectedSha = typeof entry.sha256 === 'string' ? entry.sha256 : undefined
      const dataUrl = `data:${entry.mime};base64,${entry.data}`
      const verified = parseImageDataUrl(dataUrl)
      if (expectedSha && expectedSha.trim().toLowerCase() !== verified.sha256) {
        throw new Error(`图片资产 ${assetId} 完整性校验失败（SHA-256 不一致）`)
      }
      if (isValidThemeAssetId(assetId) && assetId !== verified.id && assetId !== verified.sha256) {
        throw new Error(`图片资产 ${assetId} 与内容哈希不匹配`)
      }
      assets[verified.id] = {
        mime: verified.mime,
        width: typeof entry.width === 'number' && Number.isFinite(entry.width) ? Math.max(0, Math.round(entry.width)) : 0,
        height: typeof entry.height === 'number' && Number.isFinite(entry.height) ? Math.max(0, Math.round(entry.height)) : 0,
        bytes: verified.bytes,
        sha256: verified.sha256,
        data: verified.base64,
      }
    }
  }

  const normalizedV3 = normalizeThemeCustomV3(obj.v3)
  if (baseTplKey) normalizedV3.baseTemplate = baseTplKey
  if (obj.tone === 'light' || obj.tone === 'dark') normalizedV3.tone = obj.tone

  // 若旧 v1/v2 内嵌了 bgImageDataUrl，严格校验魔数并自动去重升格至 assets
  let inlineDataUrl = ''
  if (typeof merged.bgImageDataUrl === 'string' && merged.bgImageDataUrl.trim()) {
    const rawBg = merged.bgImageDataUrl.trim()
    if (rawBg.startsWith('asset:')) {
      const id = rawBg.slice(6).trim()
      if (isValidThemeAssetId(id)) normalizedV3.backdropAssetId = id
      merged.bgImageDataUrl = ''
    } else {
      const verified = parseImageDataUrl(rawBg)
      inlineDataUrl = verified.dataUrl
      normalizedV3.backdropAssetId = verified.id
      if (!(verified.id in assets)) {
        assets[verified.id] = {
          mime: verified.mime,
          width: 0,
          height: 0,
          bytes: verified.bytes,
          sha256: verified.sha256,
          data: verified.base64,
        }
      }
      merged.bgImageDataUrl = inlineDataUrl
    }
  }

  if (!normalizedV3.backdropAssetId && assetRefFromGroup) {
    normalizedV3.backdropAssetId = assetRefFromGroup
  }

  // 若导入方显式改写了带透明度的颜色值，而对应 opacity 仅来自模板铺底或仍停留模板默认值，则清空让归一化自动拆分 alpha
  const basePatch = schemaVersion === 3 && baseTplKey ? THEME_BASE_TEMPLATES[baseTplKey].patch : null
  for (const [colorKey, opacityKey] of COLOR_OPACITY_PAIRS) {
    if (!explicitParamKeys.has(colorKey) && !groupParamKeys.has(colorKey)) continue
    const parsedColor = parseFlexibleColor(merged[colorKey])
    if (!parsedColor || (!parsedColor.hasAlpha && !parsedColor.isTransparent)) continue
    const baseOpacity =
      basePatch && opacityKey in basePatch
        ? basePatch[opacityKey]
        : DEFAULT_THEME_CUSTOM_VARS[opacityKey]
    const opacityFromImport = explicitParamKeys.has(opacityKey) || groupParamKeys.has(opacityKey)
    if (!opacityFromImport || merged[opacityKey] === baseOpacity) {
      delete merged[opacityKey]
    }
  }

  const rawNormalizedVars = normalizeThemeCustomVars({ ...merged, enabled: true })
  // 仅向智能门控传递真正来自导入文件的字段（避免 baseTemplate 默认 opacity 误触发透底解锁）
  const gateInputParams: Record<string, unknown> = {}
  for (const key of explicitParamKeys) gateInputParams[key] = merged[key]
  if (obj.groups && isPlainObject(obj.groups)) {
    for (const [k, v] of Object.entries(merged)) {
      if (!(k in gateInputParams) && !(schemaVersion === 3 && baseTplKey && k in THEME_BASE_TEMPLATES[baseTplKey].patch)) {
        gateInputParams[k] = v
      }
    }
  }
  const activated = applySmartAutoActivate(obj, gateInputParams, rawNormalizedVars, normalizedV3)
  const finalVars = activated.vars
  const finalV3 = activated.v3

  if (!finalVars.bgImageDataUrl && finalV3.backdropAssetId) {
    const hit = assets[finalV3.backdropAssetId]
    if (hit) {
      finalVars.bgImageDataUrl = `data:${hit.mime};base64,${hit.data}`
    }
  }

  return {
    schemaVersion,
    vars: finalVars,
    v3: finalV3,
    assets,
  }
}

/** 解析并规范化导入的 JSON 配置（返回兼容的 ThemeCustomVars）。 */
export function parseImportedThemeCustomVarsJson(rawText: string): ThemeCustomVars {
  return parseImportedThemeDocument(rawText).vars
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('无法解码图片文件'))
    }
    img.src = objectUrl
  })
}

function renderToDataUrl(
  img: HTMLImageElement,
  maxEdge: number,
  quality: number
): { dataUrl: string; width: number; height: number } {
  const srcW = img.naturalWidth || img.width
  const srcH = img.naturalHeight || img.height
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH, 1))
  const width = Math.max(1, Math.round(srcW * scale))
  const height = Math.max(1, Math.round(srcH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 压缩')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)

  let dataUrl = canvas.toDataURL('image/webp', quality)
  if (!dataUrl.startsWith('data:image/webp')) {
    dataUrl = canvas.toDataURL('image/jpeg', quality)
  }
  return { dataUrl, width, height }
}

/**
 * 使用离屏 Canvas 将本地图片压缩至适配 WebView2 localStorage 配额的尺寸与体积。
 * 默认限制长边 <= 1280px，WebP/JPEG 质量 0.84；若结果仍偏大则自动二阶压缩。
 */
export async function compressBackgroundImageFile(file: File): Promise<CompressedBgImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（PNG / JPG / WebP）')
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error('图片体积超过 25 MB，请先裁剪或压缩后再导入')
  }

  const img = await loadImageElement(file)
  let result = renderToDataUrl(img, 1280, 0.84)
  if (result.dataUrl.length > 900_000) {
    result = renderToDataUrl(img, 960, 0.74)
  }
  if (result.dataUrl.length > 1_400_000) {
    result = renderToDataUrl(img, 768, 0.68)
  }

  const base64Part = result.dataUrl.split(',')[1] ?? ''
  const bytes = Math.round((base64Part.length * 3) / 4)
  return { ...result, bytes }
}

export function estimateDataUrlBytes(dataUrl: string): number {
  if (!dataUrl) return 0
  const base64Part = dataUrl.split(',')[1] ?? ''
  return Math.round((base64Part.length * 3) / 4)
}
