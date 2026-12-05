<script lang="ts">
export interface ShortcutModel {
  bar: string
  clipboard: string
  translation: string
}

export interface FullShortcutModel extends ShortcutModel {
  ocr: string
}

/** 与 Rust 宿主 `desktop_support.rs` 严格对齐的默认四组全局快捷键。 */
export const DEFAULT_SHORTCUTS: Readonly<FullShortcutModel> = {
  bar: 'Ctrl+Alt+Space',
  clipboard: 'Ctrl+Shift+V',
  translation: 'Ctrl+Shift+F',
  ocr: 'Ctrl+Shift+O'
}

/** 检测四组全局快捷键中是否存在大小写不敏感的重复非空组合键。 */
export function findDuplicateShortcuts(model: Partial<FullShortcutModel>): Set<string> {
  const counts = new Map<string, number>()
  for (const key of ['bar', 'clipboard', 'translation', 'ocr'] as const) {
    const normalized = (model[key] ?? '').trim().toLowerCase()
    if (!normalized) continue
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1)
  }
  return new Set(
    Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([value]) => value)
  )
}
</script>

<script setup lang="ts">
/**
 * 正式版全局快捷键实体键帽录制器：
 * - 点击键帽舞台或「录制」后直接按键盘组合键生成实体键帽，无需手敲 `Ctrl+Shift+V`；
 * - 支持唤出图标条 / 剪贴板 / 翻译 / 截图识字全部 4 组快捷键，提供单条「清空（禁用）」与底部「恢复默认」；
 * - 实时检测重复组合键冲突；切换分区、窗口隐藏或失焦时自动停录并释放捕获监听器；
 * - 严格绑定设置中控台主题语义 token，完美融入一机五魂与浅/深色主题。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { gsap } from '@/lib/gsapMotion'
import { state } from '@/store'

const props = withDefaults(defineProps<{
  modelValue: FullShortcutModel
  disabled?: boolean
  /** 当前所在分区/窗口是否处于活跃可见状态；变为 false 时自动停止录制并卸载捕获监听。 */
  active?: boolean
}>(), {
  disabled: false,
  active: true
})

const emit = defineEmits<{
  'update:modelValue': [value: FullShortcutModel]
}>()

const items: { key: keyof FullShortcutModel; title: string; desc: string }[] = [
  { key: 'bar', title: '唤出图标条', desc: '全局展开或收起顶部灵动岛，快速启动常用应用。' },
  { key: 'clipboard', title: '剪贴板历史', desc: '直接跳到灵动岛的剪贴板历史与常用短语页。' },
  { key: 'translation', title: '快速翻译', desc: '唤出翻译面板并准备接收待译文本。' },
  { key: 'ocr', title: '截图识字', desc: '框选屏幕文字并自动识别复制（系统 Win+Shift+S 截图也会自动浮现识字按钮）。' }
]

const recordingKey = ref<keyof FullShortcutModel | null>(null)
const livePreview = ref<string[]>([])

const duplicateKeys = computed(() => findDuplicateShortcuts(props.modelValue))

/** 2.3：组合键刚进入冲突态时在对应行播放轻微拒绝摆动（复用 hubWiggleReject），而非每次重算都触发。 */
const rowRefs: Partial<Record<keyof FullShortcutModel, HTMLElement | null>> = {}
function setRowRef(key: keyof FullShortcutModel, el: Element | null): void {
  rowRefs[key] = el as HTMLElement | null
}
watch(duplicateKeys, (next, prev) => {
  if (state.ui.islandReducedMotion) return
  for (const key of ['bar', 'clipboard', 'translation', 'ocr'] as const) {
    const combo = (props.modelValue[key] ?? '').trim().toLowerCase()
    if (!combo || !next.has(combo) || prev?.has(combo)) continue
    const el = rowRefs[key]
    if (el) gsap.fromTo(el, { x: 0 }, { x: 6, duration: 0.36, ease: 'hubWiggleReject', clearProps: 'transform' })
  }
})

const isDefaultShortcuts = computed(() =>
  (['bar', 'clipboard', 'translation', 'ocr'] as const).every(
    key => (props.modelValue[key] ?? '').trim() === DEFAULT_SHORTCUTS[key]
  )
)

function splitCaps(combo: string): string[] {
  return combo
    .split('+')
    .map(part => part.trim())
    .filter(Boolean)
}

/** 界面键帽可读标签：将底层标准修饰符 `Super` 展示为更符合 Windows 习惯的 `Win`。 */
function formatCapLabel(cap: string): string {
  return cap.toLowerCase() === 'super' ? 'Win' : cap
}

function normalizeMainKey(event: KeyboardEvent): string | null {
  const { key, code } = event
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null
  if (code === 'Space' || key === ' ') return 'Space'
  if (key.length === 1) return key.toUpperCase()
  if (/^F\d{1,2}$/i.test(key)) return key.toUpperCase()
  const aliases: Record<string, string> = {
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete'
  }
  return aliases[key] ?? key
}

function stopRecording(): void {
  recordingKey.value = null
  livePreview.value = []
  window.removeEventListener('keydown', onRecordKeydown, true)
  window.removeEventListener('keyup', onRecordKeyup, true)
  window.removeEventListener('blur', stopRecording)
}

function onRecordKeydown(event: KeyboardEvent): void {
  if (!recordingKey.value) return
  event.preventDefault()
  event.stopPropagation()

  if (event.key === 'Escape') {
    stopRecording()
    return
  }

  const modifiers: string[] = []
  if (event.ctrlKey) modifiers.push('Ctrl')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  // tauri_plugin_global_shortcut / global-hotkey 识别标准修饰符 Super（界面键帽友好展示为 Win）
  if (event.metaKey) modifiers.push('Super')

  const mainKey = normalizeMainKey(event)
  livePreview.value = mainKey ? [...modifiers, mainKey] : modifiers

  // 要求至少包含一个修饰键，或功能键 F1-F12，避免误占普通打字键
  if (mainKey && (modifiers.length > 0 || /^F\d{1,2}$/.test(mainKey))) {
    const combo = [...modifiers, mainKey].join('+')
    emit('update:modelValue', { ...props.modelValue, [recordingKey.value]: combo })
    stopRecording()
  }
}

function onRecordKeyup(event: KeyboardEvent): void {
  if (!recordingKey.value) return
  const modifiers: string[] = []
  if (event.ctrlKey) modifiers.push('Ctrl')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (event.metaKey) modifiers.push('Super')
  livePreview.value = modifiers
}

function startRecording(key: keyof FullShortcutModel): void {
  if (props.disabled) return
  if (recordingKey.value === key) {
    stopRecording()
    return
  }
  stopRecording()
  recordingKey.value = key
  livePreview.value = []
  window.addEventListener('keydown', onRecordKeydown, true)
  window.addEventListener('keyup', onRecordKeyup, true)
  window.addEventListener('blur', stopRecording)
}

/** 清空并禁用单条全局快捷键（Rust 侧自动跳过空串注册）。 */
function clearShortcut(key: keyof FullShortcutModel): void {
  if (props.disabled) return
  if (recordingKey.value === key) stopRecording()
  if (!props.modelValue[key]) return
  emit('update:modelValue', { ...props.modelValue, [key]: '' })
}

/** 恢复全部四组默认全局快捷键。 */
function restoreDefaults(): void {
  if (props.disabled) return
  stopRecording()
  emit('update:modelValue', { ...DEFAULT_SHORTCUTS })
}

function hasConflict(combo: string): boolean {
  return duplicateKeys.value.has((combo ?? '').trim().toLowerCase())
}

watch(
  () => props.active && !props.disabled,
  canRecord => {
    if (!canRecord && recordingKey.value !== null) {
      stopRecording()
    }
  }
)

onBeforeUnmount(stopRecording)

defineExpose({
  stopRecording
})
</script>

<template>
  <div class="shortcut-deck">
    <div
      v-for="item in items"
      :key="item.key"
      :ref="el => setRowRef(item.key, el as Element | null)"
      class="deck-row"
      :class="{
        'is-recording': recordingKey === item.key,
        'is-conflict': hasConflict(props.modelValue[item.key])
      }"
    >
      <div class="deck-info">
        <div class="deck-title-row">
          <span class="deck-title">{{ item.title }}</span>
          <span v-if="recordingKey === item.key" class="deck-tag is-live">按下组合键… Esc 取消</span>
          <span v-else-if="hasConflict(props.modelValue[item.key])" class="deck-tag is-conflict">组合键冲突</span>
        </div>
        <p class="deck-desc">{{ item.desc }}</p>
      </div>

      <div class="deck-controls">
        <button
          type="button"
          class="keycap-stage"
          :disabled="props.disabled"
          :aria-pressed="recordingKey === item.key"
          :aria-label="`${item.title} 快捷键：${props.modelValue[item.key] || '未设置'}，点击录制`"
          :title="recordingKey === item.key ? '直接按下组合键，Esc 取消' : '点击后直接按键盘组合键录制'"
          @click="startRecording(item.key)"
        >
          <template v-if="recordingKey === item.key">
            <template v-if="livePreview.length">
              <kbd v-for="(cap, idx) in livePreview" :key="`${cap}-${idx}`" class="keycap is-live">{{ formatCapLabel(cap) }}</kbd>
            </template>
            <span v-else class="listen-placeholder">按修饰键 + 主键…</span>
          </template>
          <template v-else-if="splitCaps(props.modelValue[item.key]).length">
            <kbd
              v-for="(cap, idx) in splitCaps(props.modelValue[item.key])"
              :key="`${cap}-${idx}`"
              class="keycap"
            >
              {{ formatCapLabel(cap) }}
            </kbd>
          </template>
          <span v-else class="listen-placeholder is-empty">未设置</span>
        </button>

        <button
          type="button"
          class="btn btn-sm"
          :class="{ 'btn-accent': recordingKey === item.key }"
          :disabled="props.disabled"
          @click="startRecording(item.key)"
        >
          {{ recordingKey === item.key ? '取消' : '录制' }}
        </button>

        <button
          type="button"
          class="btn btn-sm"
          :disabled="props.disabled || !props.modelValue[item.key]?.trim()"
          :aria-label="`清空并禁用${item.title}快捷键`"
          title="清空以禁用此快捷键"
          @click="clearShortcut(item.key)"
        >
          清空
        </button>
      </div>
    </div>

    <div class="deck-footer">
      <span class="deck-footer-hint">支持清空单条热键以禁用注册；组合键冲突时请先修改或清空冲突项。</span>
      <button
        type="button"
        class="btn btn-sm"
        :disabled="props.disabled || isDefaultShortcuts"
        @click="restoreDefaults"
      >
        恢复默认
      </button>
    </div>
  </div>
</template>

<style scoped>
.shortcut-deck {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.deck-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: var(--ctrl-radius, 10px);
  border: 1px solid var(--line);
  background: var(--well-bg, var(--surface-2));
  transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
}

.deck-row.is-recording {
  border-color: var(--accent, var(--text));
  background: var(--surface);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, var(--text)) 18%, transparent);
}

.deck-row.is-conflict {
  border-color: var(--danger);
}

.deck-info {
  flex: 1;
  min-width: 180px;
}

.deck-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.deck-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.deck-desc {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--text-2);
  line-height: 1.45;
}

.deck-tag {
  font-size: 10.5px;
  font-weight: 650;
  padding: 1px 6px;
  border-radius: 999px;
}

.deck-tag.is-live {
  color: var(--accent, var(--text));
  background: color-mix(in srgb, var(--accent, var(--text)) 14%, transparent);
}

.deck-tag.is-conflict {
  color: var(--danger);
  background: var(--danger-weak);
}

.deck-controls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.keycap-stage {
  min-width: 152px;
  min-height: 34px;
  padding: 4px 10px;
  border-radius: var(--ctrl-radius, 8px);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}

.keycap-stage:hover:not(:disabled) {
  border-color: var(--accent, var(--text-3));
}

.keycap {
  min-width: 24px;
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--line-strong);
  background: var(--tile-surface, var(--surface-2));
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  box-shadow: 0 2px 0 var(--line-strong);
}

.keycap.is-live {
  border-color: var(--accent, var(--text));
  color: var(--accent, var(--text));
}

.listen-placeholder {
  font-size: 11px;
  color: var(--accent, var(--text));
  font-weight: 600;
}

.listen-placeholder.is-empty {
  color: var(--text-3);
  font-weight: 400;
}

.deck-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 4px;
}

.deck-footer-hint {
  font-size: 11.5px;
  color: var(--text-3);
}
</style>
