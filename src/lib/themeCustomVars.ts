/**
 * 主题外观全量自定义参数（兼容聚合入口）。
 *
 * 全部实现已按单向依赖有向无环图（DAG）拆分为 src/lib/theme-custom/* 子模块；
 * 本文件保持 100% 向后兼容对外导出，确保全仓库既有调用方无需任何修改。
 */
export * from '@/lib/themeCustomV3'
export type { ThemeAssetExportEntry } from '@/lib/themeAssets'

export type {
  ThemeBgMode,
  ThemeBgImageFit,
  ThemeParamGroupId,
  ThemeParamFormat,
  ThemeCustomVars,
  ThemeParamGroupMeta,
  ThemeParamMeta,
  ThemeExportItem,
  ThemeExportGroup,
  ThemeAiExportDocument,
  ThemeExportDocumentV3,
  ThemeExportDocumentV2,
  ThemeCustomPresetSource,
  ThemeCustomPreset,
  ThemeCustomPresetStore,
  ThemeGradientPreset,
  SaveThemeCustomResult,
  SaveThemeCustomOptions,
  ExportThemeJsonOptions,
  ParsedThemeImportDocument,
  CompressedBgImage,
} from './theme-custom/types'

export {
  THEME_CUSTOM_VARS_STORAGE_KEY,
  THEME_CUSTOM_V3_STORAGE_KEY,
  THEME_CUSTOM_BG_IMAGE_STORAGE_KEY,
  THEME_CUSTOM_PRESETS_STORAGE_KEY,
  THEME_CUSTOM_PRESET_BG_PREFIX,
  THEME_CUSTOM_MIGRATED_STORAGE_KEY,
  THEME_CUSTOM_SYNC_DEBOUNCE_MS,
} from './theme-custom/types'

export {
  DEFAULT_THEME_CUSTOM_VARS,
  THEME_BASE_TEMPLATES,
  THEME_BG_PRESETS,
  THEME_GRADIENT_PRESETS,
  THEME_ACCENT_PRESETS,
  THEME_TEXT_PRESETS,
  THEME_BORDER_PRESETS,
} from './theme-custom/presetsData'

export {
  THEME_PARAM_GROUPS,
  THEME_PARAM_REGISTRY,
  normalizeHex,
  normalizeThemeCustomVars,
} from './theme-custom/registry'

export {
  CUSTOM_CSS_KEYS,
  loadThemeCustomV3,
  loadThemeCustomVars,
  subscribeThemeCustomState,
} from './theme-custom/runtimeState'

export {
  CUSTOM_THEME_VARS_STYLE_ID,
  buildGradientCss,
  applyThemeCustomVars,
  resolveEffectiveThemeState,
} from './theme-custom/applyVars'

export {
  BUILTIN_THEME_PRESETS,
  isBuiltinThemePresetId,
} from './theme-custom/builtinPresets'

export {
  buildThemeExportFileName,
  buildAiThemeExportFileName,
  exportAiThemeDocument,
  exportAiThemeJson,
  exportThemeCustomVarsDocument,
  exportThemeCustomVarsJson,
  parseImportedThemeDocument,
  parseImportedThemeCustomVarsJson,
  compressBackgroundImageFile,
  estimateDataUrlBytes,
} from './theme-custom/importExport'

export {
  flushPendingThemeCustomVars,
  saveAndBroadcastThemeCustomVars,
  saveThemeCustomVarsWithStatus,
  saveThemeCustomState,
  resetThemeCustomVars,
  extractImportedPresetName,
  loadThemeCustomPresets,
  saveThemeCustomPresets,
  setActiveThemeCustomPresetId,
  saveCurrentAsThemePreset,
  updateThemeCustomPreset,
  selectThemeCustomPreset,
  deleteThemeCustomPreset,
  migrateLegacyCustomThemeIfNeeded,
  syncThemeCustomVarsForTheme,
  applyIncomingThemeSyncPayload,
  initThemeCustomVarsSync,
} from './theme-custom/presetStore'

export {
  upsertImportedThemePreset,
  upsertImportedThemePresetAsync,
} from './theme-custom/presetImport'

export {
  countOverriddenZones,
  syncZonesForGlobalImageReplace,
  syncZonesForGlobalImageClear,
  syncZonesForGlobalModeSwitch,
  syncImageZonesWithGlobalParam,
  resetAllZonesToInherit,
} from './theme-custom/zoneSync'
export type { ZoneGlobalParamPatch, ZoneSyncResult } from './theme-custom/zoneSync'

export {
  CUSTOM_CSS_STYLE_ID,
  CUSTOM_CSS_SAFEGUARD_ID,
  CUSTOM_CSS_SAFEGUARD_CSS,
  sanitizeCustomCss,
  validateCustomCss,
  compileCustomCss,
  syncCustomCssInjection,
} from './theme-custom/customCssInjector'
export type {
  CustomCssIssue,
  CustomCssValidationResult,
  SanitizedCssResult,
  CompiledCustomCssResult,
} from './theme-custom/customCssInjector'

export {
  DHL_WINDOW_CATALOG,
  DHL_PART_CATALOG,
  DHL_PART_CATEGORY_LABELS,
  DHL_CSS_VAR_GROUPS,
  resolveDhlWindowId,
  getWindowMeta,
  getPartMeta,
  getPartsByCategory,
} from './theme-custom/semanticCatalog'
export type {
  DhlWindowId,
  DhlWindowMeta,
  DhlPartCategory,
  DhlPartMeta,
  DhlCssVarMeta,
  DhlCssVarGroupMeta,
} from './theme-custom/semanticCatalog'

export {
  collectComputedThemeVars,
  buildAiCssTemplate,
  buildAiPromptMarkdown,
  buildAiCssTemplateFileName,
  buildAiKitMarkdownFileName,
  saveThemeTextFile,
  copyThemeTextToClipboard,
} from './theme-custom/aiThemeKit'
export type { AiThemeKitConfig } from './theme-custom/aiThemeKit'

export {
  DHL_CSS_PICKER_STATE_EVENT,
  DHL_CSS_PICKER_RESULT_EVENT,
  buildPickerCssSnippet,
  initElementPicker,
  isElementPickerActive,
  setElementPickerActive,
  subscribeElementPickerState,
  subscribeElementPickerResult,
} from './theme-custom/elementPicker'
export type {
  ElementPickerStatePayload,
  ElementPickerResult,
  ElementPickerStyleSnapshot,
} from './theme-custom/elementPicker'
