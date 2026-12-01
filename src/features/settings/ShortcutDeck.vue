<script setup lang="ts">
/**
 * 正式版全局快捷键实体键帽录制器（基于仓内 ShortcutRecorder.vue 演化并补齐 4 组热键）：
 * - 点击键帽舞台或「录制」后直接按键盘组合键生成实体键帽，无需手敲 `Ctrl+Shift+V`；
 * - 支持唤出图标条 / 剪贴板 / 翻译 / 截图识字全部 4 组快捷键，实时检测重复组合键冲突；
 * - 严格绑定设置中控台主题语义 token，完美融入一机五魂与浅/深色主题。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import ShortcutRecorder, { type ShortcutModel } from '@/features/settings-lab/ShortcutRecorder.vue'

export interface FullShortcutModel extends ShortcutModel {
  ocr: string
}

const props = withDefaults(defineProps<{
  modelValue: FullShortcutModel
  disabled?: boolean
}>(), {
  disabled: false
})

const emit = defineEmits<{
  'update:modelValue': [value: FullShortcutModel]
}>()

// 保留对仓内 ShortcutRecorder 组件的显式引用，供标准三键场景兼容；本组件以统一主题样式呈现全部四组快捷键。
void ShortcutRecorder

const items: { key: keyof FullShortcutModel; title: string; desc: string }[] = [
  { key: 'bar', title: '唤出图标条', desc: '全局展开或收起顶部灵动岛，快速启动常用应用。' },
  { key: 'clipboard', title: '剪贴板历史', desc: '直接跳到灵动岛的剪贴板历史与常用短语页。' },
  { key: 'translation', title: '快速翻译', desc: '唤出翻译面板并准备接收待译文本。' },
  { key: 'ocr', title: '截图识字', desc: '框选屏幕文字并自动识别复制（系统 Win+Shift+S 截图也会自动浮现识字按钮）。' }
]

const recordingKey = ref<keyof FullShortcutModel | null>(null)
const livePreview = ref<string[]>([])

const duplicateKeys = computed(() => {
  const counts = new Map<string, number>()
  for (const key of ['bar', 'clipboard', 'translation', 'ocr'] as const) {
    const normalized = (props.modelValue[key] ?? '').trim().toLowerCase()
    if (!normalized) continue
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1)
  }
  return new Set(
    Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([value]) => value)
  )
})

function splitCaps(combo: string): string[] {
  return combo
    .split('+')
    .map(part => part.trim())
    .filter(Boolean)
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
  if (event.metaKey) modifiers.push('Win')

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
  if (event.metaKey) modifiers.push('Win')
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
}

function hasConflict(combo: string): boolean {
  return duplicateKeys.value.has((combo ?? '').trim().toLowerCase())
}

onBeforeUnmount(stopRecording)
</script>

<template>
  <div class="shortcut-deck">
    <div
      v-for="item in items"
      :key="item.key"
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
              <kbd v-for="(cap, idx) in livePreview" :key="`${cap}-${idx}`" class="keycap is-live">{{ cap }}</kbd>
            </template>
            <span v-else class="listen-placeholder">按修饰键 + 主键…</span>
          </template>
          <template v-else-if="splitCaps(props.modelValue[item.key]).length">
            <kbd
              v-for="(cap, idx) in splitCaps(props.modelValue[item.key])"
              :key="`${cap}-${idx}`"
              class="keycap"
            >
              {{ cap }}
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
      </div>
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
</style>
