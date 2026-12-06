<script setup lang="ts">
/**
 * 灵动草稿纸 / 周期汇报便利贴核心工作区（灵动岛内视图与独立钉屏便利贴窗共用）：
 * - 自定义类别切换/新建/重命名/删除（首次默认预置「会议汇报」）；
 * - 周期时间规则与会议节点展示 + 极简折叠配置 + 超期一键归档提示；
 * - 极顺手的 `1. 2. 3. 4. 5. 6.` 编号清单编辑（Enter 自动新增下一条编号、可勾选完成、上下挪序、附加备注、自动保存）；
 * - 一键「复制汇报」、归档本期（可选顺延未完成项）、历史记录倒序检索与独立窗口钉屏。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import {
  computeCycleStatus,
  CYCLE_MODE_OPTIONS,
  filterStickyArchives,
  formatArchiveTime,
  formatStickyReportText,
  WEEKDAY_OPTIONS,
  weekdayShort
} from './stickyCycle'
import type { CycleMode, StickyArchiveRecord, StickyCategory, StickyNoteItem } from './stickyTypes'
import { useStickyNotes } from './useStickyNotes'

const props = defineProps<{
  /** 独立钉屏便利贴窗口模式（隐藏「返回灵动岛」与「再钉一窗」冗余项）。 */
  standalone?: boolean
  /** 独立窗口初始锁定的类别 ID（支持窗口内仍可切换类别）。 */
  initialCategoryId?: string | null
  /** 独立窗口只读查看某条历史归档时传入的归档 ID。 */
  initialArchiveId?: string | null
  /** 内容阅读深/浅色覆盖（独立窗口可选切换，确保任意主题下清晰易读）。 */
  readerTheme?: 'auto' | 'light' | 'dark'
}>()

const emit = defineEmits<{
  close: []
  'heading-change': [title: string]
}>()

const {
  store,
  loading,
  saving,
  syncError,
  scheduleSave,
  persistNow,
  archiveCategory,
  deleteArchive,
  openPinnedWindow
} = useStickyNotes()

const selectedCategoryId = ref<string>(props.initialCategoryId || '')
const lockedArchiveId = ref<string | null>(props.initialArchiveId || null)
const viewTab = ref<'current' | 'history'>('current')
const showCycleEditor = ref(false)
const showArchiveBar = ref(false)
const archiveTitleDraft = ref('')
const keepUnfinished = ref(false)
const archiving = ref(false)
const historyQuery = ref('')
const expandedArchiveIds = ref<Set<string>>(new Set())
const confirmDeleteArchiveId = ref<string | null>(null)
const openNoteItemIds = ref<Set<string>>(new Set())

// 类别管理内联状态
const addingCategory = ref(false)
const newCategoryName = ref('')
const renamingCategoryId = ref<string | null>(null)
const renameDraft = ref('')
const confirmDeleteCategory = ref(false)

// 新节点草稿
const newMsWeekday = ref<number>(3)
const newMsTime = ref('15:00')
const newMsLabel = ref('')

// 轻反馈（绝不弹阻塞弹窗或外部 Toast）
const copiedNotice = ref(false)
const inlineBanner = ref('')
let copiedTimer: ReturnType<typeof setTimeout> | undefined
let bannerTimer: ReturnType<typeof setTimeout> | undefined

// 同步当前选中类别
watch(
  () => [store.value.categories, store.value.activeCategoryId] as const,
  ([cats, activeId]) => {
    if (!cats.length) return
    if (selectedCategoryId.value && cats.some(c => c.id === selectedCategoryId.value)) return
    selectedCategoryId.value =
      (props.initialCategoryId && cats.some(c => c.id === props.initialCategoryId)
        ? props.initialCategoryId
        : activeId) || cats[0].id
  },
  { immediate: true }
)

const activeCategory = computed<StickyCategory | null>(() => {
  const cats = store.value.categories
  return cats.find(c => c.id === selectedCategoryId.value) ?? cats[0] ?? null
})

const lockedArchive = computed<StickyArchiveRecord | null>(() => {
  if (!lockedArchiveId.value || !activeCategory.value) return null
  return activeCategory.value.archives.find(a => a.id === lockedArchiveId.value) ?? null
})

const cycleStatus = computed(() =>
  activeCategory.value ? computeCycleStatus(activeCategory.value) : null
)

const filteredArchives = computed(() =>
  activeCategory.value ? filterStickyArchives(activeCategory.value.archives, historyQuery.value) : []
)

const hasNonEmptyItems = computed(() =>
  Boolean(activeCategory.value?.items.some(item => item.text.trim().length > 0))
)

watch(
  () => [activeCategory.value?.name, lockedArchive.value?.title] as const,
  ([catName, arcTitle]) => {
    emit('heading-change', arcTitle || catName || '周期便签')
  },
  { immediate: true }
)

function flashBanner(msg: string): void {
  inlineBanner.value = msg
  clearTimeout(bannerTimer)
  bannerTimer = setTimeout(() => {
    inlineBanner.value = ''
  }, 2600)
}

function makeItem(text = ''): StickyNoteItem {
  const now = Date.now()
  return {
    id: `it-${now}-${Math.random().toString(36).slice(2, 7)}`,
    text,
    done: false,
    note: '',
    createdAt: now,
    updatedAt: now
  }
}

function selectCategory(id: string): void {
  selectedCategoryId.value = id
  lockedArchiveId.value = null
  showArchiveBar.value = false
  showCycleEditor.value = false
  confirmDeleteCategory.value = false
  if (!props.standalone && store.value.activeCategoryId !== id) {
    store.value.activeCategoryId = id
    scheduleSave(true)
  }
}

function startAddCategory(): void {
  addingCategory.value = true
  newCategoryName.value = ''
  void nextTick(() => {
    document.querySelector<HTMLInputElement>('.sticky-cat-input')?.focus()
  })
}

function commitAddCategory(): void {
  const name = newCategoryName.value.trim()
  addingCategory.value = false
  if (!name) return
  const now = Date.now()
  const created: StickyCategory = {
    id: `cat-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.slice(0, 30),
    cycle: {
      mode: 'none',
      archiveWeekday: 2,
      archiveTime: '22:00',
      milestones: []
    },
    periodStartedAt: now,
    items: [],
    archives: []
  }
  store.value.categories.push(created)
  selectedCategoryId.value = created.id
  if (!props.standalone) store.value.activeCategoryId = created.id
  scheduleSave(true)
}

function startRenameCategory(): void {
  if (!activeCategory.value) return
  renamingCategoryId.value = activeCategory.value.id
  renameDraft.value = activeCategory.value.name
  void nextTick(() => {
    document.querySelector<HTMLInputElement>('.sticky-rename-input')?.focus()
  })
}

function commitRenameCategory(): void {
  const id = renamingCategoryId.value
  renamingCategoryId.value = null
  if (!id) return
  const name = renameDraft.value.trim()
  if (!name) return
  const cat = store.value.categories.find(c => c.id === id)
  if (cat && cat.name !== name) {
    cat.name = name.slice(0, 30)
    scheduleSave(true)
  }
}

function removeActiveCategory(): void {
  const cat = activeCategory.value
  if (!cat || store.value.categories.length <= 1) return
  confirmDeleteCategory.value = false
  store.value.categories = store.value.categories.filter(c => c.id !== cat.id)
  const fallback = store.value.categories[0]
  selectedCategoryId.value = fallback.id
  store.value.activeCategoryId = fallback.id
  scheduleSave(true)
  flashBanner(`已删除类别「${cat.name}」`)
}

/* ---------- 1. 2. 3. 编号条目编辑 ---------- */

const itemInputRefs = new Map<string, HTMLTextAreaElement>()

function bindItemRef(id: string, el: HTMLTextAreaElement | null): void {
  if (el) {
    itemInputRefs.set(id, el)
    autoSizeTextarea(el)
  } else {
    itemInputRefs.delete(id)
  }
}

function autoSizeTextarea(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = `${Math.max(24, Math.min(140, el.scrollHeight))}px`
}

function focusItem(id: string): void {
  void nextTick(() => {
    const el = itemInputRefs.get(id)
    if (el) {
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
      autoSizeTextarea(el)
    }
  })
}

function addNewItem(afterIndex?: number): void {
  const cat = activeCategory.value
  if (!cat) return
  const created = makeItem('')
  if (afterIndex === undefined || afterIndex >= cat.items.length - 1) {
    cat.items.push(created)
  } else {
    cat.items.splice(afterIndex + 1, 0, created)
  }
  scheduleSave()
  focusItem(created.id)
}

function onItemInput(item: StickyNoteItem, event: Event): void {
  const el = event.target as HTMLTextAreaElement
  item.text = el.value
  item.updatedAt = Date.now()
  autoSizeTextarea(el)
  scheduleSave()
}

function onItemKeydown(event: KeyboardEvent, idx: number, item: StickyNoteItem): void {
  // 输入法组字期间绝不截断回车
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    addNewItem(idx)
    return
  }
  if (event.key === 'Backspace' && !item.text && !item.note && (activeCategory.value?.items.length ?? 0) > 1) {
    event.preventDefault()
    removeItem(idx)
  }
}

function toggleItemDone(item: StickyNoteItem): void {
  item.done = !item.done
  item.updatedAt = Date.now()
  scheduleSave(true)
}

function moveItem(idx: number, delta: -1 | 1): void {
  const cat = activeCategory.value
  if (!cat) return
  const target = idx + delta
  if (target < 0 || target >= cat.items.length) return
  const [moved] = cat.items.splice(idx, 1)
  cat.items.splice(target, 0, moved)
  scheduleSave(true)
}

function removeItem(idx: number): void {
  const cat = activeCategory.value
  if (!cat) return
  const prevId = cat.items[Math.max(0, idx - 1)]?.id
  cat.items.splice(idx, 1)
  scheduleSave(true)
  if (prevId) focusItem(prevId)
}

function toggleItemNote(id: string): void {
  const next = new Set(openNoteItemIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openNoteItemIds.value = next
}

function onItemNoteInput(item: StickyNoteItem, event: Event): void {
  item.note = (event.target as HTMLInputElement).value
  item.updatedAt = Date.now()
  scheduleSave()
}

/* ---------- 周期配置 ---------- */

function onCycleModeChange(mode: CycleMode): void {
  if (!activeCategory.value) return
  activeCategory.value.cycle.mode = mode
  scheduleSave(true)
}

function addMilestone(): void {
  const cat = activeCategory.value
  if (!cat) return
  const label = newMsLabel.value.trim() || '会议'
  const time = /^\d{2}:\d{2}$/.test(newMsTime.value.trim()) ? newMsTime.value.trim() : '20:00'
  cat.cycle.milestones.push({
    id: `ms-${Date.now()}`,
    weekday: newMsWeekday.value,
    time,
    label: label.slice(0, 12)
  })
  newMsLabel.value = ''
  scheduleSave(true)
}

function removeMilestone(id: string): void {
  const cat = activeCategory.value
  if (!cat) return
  cat.cycle.milestones = cat.cycle.milestones.filter(m => m.id !== id)
  scheduleSave(true)
}

/* ---------- 复制汇报 / 归档 / 历史 / 钉屏 ---------- */

async function copyItemsAsReport(items: ReadonlyArray<StickyNoteItem>, label = '已复制汇报要点'): Promise<void> {
  const text = formatStickyReportText(items)
  if (!text) {
    flashBanner('当前暂无可复制的记录内容')
    return
  }
  try {
    if (isDesktop) {
      await invokeHost('copy_island_text', { text })
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    }
    copiedNotice.value = true
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedNotice.value = false
    }, 1500)
    flashBanner(label)
  } catch (error) {
    flashBanner(`复制失败：${String(error)}`)
  }
}

function openArchivePrompt(): void {
  if (!activeCategory.value || !hasNonEmptyItems.value) {
    flashBanner('当前期还没有可归档的条目')
    return
  }
  archiveTitleDraft.value = `${activeCategory.value.name} · ${cycleStatus.value?.rangeLabel || '本期'}`
  keepUnfinished.value = activeCategory.value.items.some(i => !i.done && i.text.trim())
  showArchiveBar.value = true
}

async function confirmArchiveNow(): Promise<void> {
  if (!activeCategory.value || archiving.value) return
  archiving.value = true
  try {
    const ok = await archiveCategory({
      categoryId: activeCategory.value.id,
      title: archiveTitleDraft.value,
      rangeLabel: cycleStatus.value?.rangeLabel,
      keepUnfinished: keepUnfinished.value
    })
    if (ok) {
      showArchiveBar.value = false
      flashBanner('已归档到历史记录，并开启新周期')
    }
  } finally {
    archiving.value = false
  }
}

function toggleArchiveExpand(id: string): void {
  const next = new Set(expandedArchiveIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedArchiveIds.value = next
}

async function handleDeleteArchive(archiveId: string): Promise<void> {
  if (!activeCategory.value) return
  confirmDeleteArchiveId.value = null
  await deleteArchive(activeCategory.value.id, archiveId)
  flashBanner('已删除该条历史归档')
}

async function handlePinCurrent(): Promise<void> {
  if (!activeCategory.value) return
  if (!isDesktop) {
    flashBanner('请在桌面版弹出独立钉屏便利贴窗口')
    return
  }
  await openPinnedWindow(activeCategory.value.id, null)
}

async function handlePinArchive(archiveId: string): Promise<void> {
  if (!activeCategory.value || !isDesktop) return
  await openPinnedWindow(activeCategory.value.id, archiveId)
}

onBeforeUnmount(() => {
  clearTimeout(copiedTimer)
  clearTimeout(bannerTimer)
})
</script>

<template>
  <section
    class="sticky-workspace"
    :class="[
      { 'is-standalone': standalone },
      readerTheme && readerTheme !== 'auto' ? `reader-${readerTheme}` : ''
    ]"
    aria-label="周期汇报便利贴"
  >
    <!-- 若独立窗口锁定展示某条历史归档：清晰只读视图 + 一键切回当前期 -->
    <template v-if="lockedArchive">
      <div class="locked-archive-bar">
        <div class="locked-meta">
          <strong>{{ lockedArchive.title }}</strong>
          <span class="tnum">{{ lockedArchive.rangeLabel }} · 归档于 {{ formatArchiveTime(lockedArchive.archivedAt) }}</span>
        </div>
        <div class="locked-ops">
          <button
            type="button"
            class="sm-btn is-primary"
            @click="copyItemsAsReport(lockedArchive.items, '已复制历史归档要点')"
          >
            <Icon name="copy" :size="11" />复制
          </button>
          <button type="button" class="sm-btn" @click="lockedArchiveId = null">切回当前期</button>
        </div>
      </div>
      <ol class="archive-readonly-list scroll-y">
        <li v-for="(item, idx) in lockedArchive.items" :key="item.id" class="readonly-item">
          <span class="num-col tnum">{{ idx + 1 }}.</span>
          <div class="readonly-body">
            <span :class="{ 'is-done': item.done }">{{ item.text }}</span>
            <p v-if="item.note" class="readonly-note">备注：{{ item.note }}</p>
          </div>
        </li>
      </ol>
    </template>

    <template v-else>
      <!-- 顶部类别标签条 -->
      <div class="cat-bar">
        <div class="cat-tabs" role="tablist" aria-label="便签类别">
          <button
            v-for="cat in store.categories"
            :key="cat.id"
            type="button"
            role="tab"
            class="cat-tab"
            :class="{ 'is-active': activeCategory?.id === cat.id }"
            :aria-selected="activeCategory?.id === cat.id"
            @click="selectCategory(cat.id)"
            @dblclick="startRenameCategory"
          >
            <span>{{ cat.name }}</span>
            <span v-if="cat.items.filter(i => i.text.trim()).length" class="cat-badge tnum">
              {{ cat.items.filter(i => i.text.trim()).length }}
            </span>
          </button>

          <form v-if="addingCategory" class="cat-add-form" @submit.prevent="commitAddCategory">
            <input
              v-model="newCategoryName"
              class="sticky-cat-input"
              type="text"
              maxlength="30"
              placeholder="类别名…"
              @blur="commitAddCategory"
              @keydown.esc="addingCategory = false"
            />
          </form>
          <button
            v-else
            type="button"
            class="cat-add-btn"
            title="新建自定义便签类别"
            aria-label="新建便签类别"
            @click="startAddCategory"
          >
            <Icon name="plus" :size="12" />
          </button>
        </div>

        <div class="cat-actions">
          <button
            v-if="!standalone"
            type="button"
            class="sm-btn is-accent"
            title="将当前类别以独立无边框窗口钉在屏幕上（支持会议/录屏隐身）"
            @click="handlePinCurrent"
          >
            <Icon name="pin" :size="11" />钉到屏幕
          </button>
          <button
            v-if="!standalone"
            type="button"
            class="icon-btn"
            title="返回功能面板"
            aria-label="关闭便签视图"
            @click="emit('close')"
          >
            <Icon name="close" :size="13" />
          </button>
        </div>
      </div>

      <!-- 类别重命名内联输入 -->
      <div v-if="renamingCategoryId && activeCategory" class="inline-bar">
        <input
          v-model="renameDraft"
          class="sticky-rename-input"
          type="text"
          maxlength="30"
          placeholder="输入新类别名称"
          @keydown.enter.prevent="commitRenameCategory"
          @keydown.esc="renamingCategoryId = null"
        />
        <button type="button" class="sm-btn is-primary" @click="commitRenameCategory">确定</button>
        <button type="button" class="sm-btn" @click="renamingCategoryId = null">取消</button>
      </div>

      <!-- 周期范围摘要 + 节点徽标 + 周期规则按钮 -->
      <div v-if="activeCategory && cycleStatus" class="cycle-strip">
        <div class="cycle-info">
          <span class="cycle-range tnum">{{ cycleStatus.rangeLabel }}</span>
          <span v-if="cycleStatus.nextMilestoneLabel" class="milestone-pill tnum" title="下一个会议节点">
            {{ cycleStatus.nextMilestoneLabel }}
          </span>
          <span v-if="saving" class="save-dot">保存中…</span>
        </div>

        <div class="cycle-tools">
          <button
            type="button"
            class="tiny-icon-btn"
            :class="{ 'is-active': showCycleEditor }"
            title="周期与类别设置"
            aria-label="周期与类别设置"
            @click="showCycleEditor = !showCycleEditor"
          >
            <Icon name="settings" :size="12" />
          </button>
        </div>
      </div>

      <!-- 超期归档轻提示 -->
      <div v-if="cycleStatus?.isOverdue" class="overdue-bar" role="status">
        <span>本期会议已过（截止 {{ cycleStatus.deadlineLabel }}）</span>
        <button type="button" class="sm-btn is-accent" @click="openArchivePrompt">
          一键归档并开启下期
        </button>
      </div>

      <!-- 折叠式周期规则 & 类别管理区（极简克制，不堆长文） -->
      <div v-if="showCycleEditor && activeCategory" class="cycle-editor">
        <div class="cycle-row">
          <span class="field-label">类别</span>
          <div class="cat-manage-ops">
            <button type="button" class="sm-btn" @click="startRenameCategory">
              <Icon name="edit" :size="11" />重命名
            </button>
            <template v-if="store.categories.length > 1">
              <button
                v-if="!confirmDeleteCategory"
                type="button"
                class="sm-btn is-danger"
                @click="confirmDeleteCategory = true"
              >
                <Icon name="trash" :size="11" />删除类别
              </button>
              <template v-else>
                <button type="button" class="sm-btn is-danger" @click="removeActiveCategory">确认删除</button>
                <button type="button" class="sm-btn" @click="confirmDeleteCategory = false">取消</button>
              </template>
            </template>
          </div>
        </div>

        <div class="cycle-row">
          <span class="field-label">周期</span>
          <div class="mode-pills">
            <button
              v-for="opt in CYCLE_MODE_OPTIONS"
              :key="opt.value"
              type="button"
              class="mode-pill"
              :class="{ 'is-active': activeCategory.cycle.mode === opt.value }"
              @click="onCycleModeChange(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div v-if="activeCategory.cycle.mode !== 'none'" class="cycle-row">
          <span class="field-label">归档截止</span>
          <div class="deadline-inputs">
            <select
              v-if="activeCategory.cycle.mode !== 'daily'"
              v-model.number="activeCategory.cycle.archiveWeekday"
              class="mini-select"
              aria-label="归档截止星期"
              @change="scheduleSave(true)"
            >
              <option v-for="w in WEEKDAY_OPTIONS" :key="w.value" :value="w.value">每{{ w.short }}</option>
            </select>
            <input
              v-model="activeCategory.cycle.archiveTime"
              class="mini-time tnum"
              type="time"
              aria-label="归档截止时间"
              @change="scheduleSave(true)"
            />
          </div>
        </div>

        <div v-if="activeCategory.cycle.mode !== 'none'" class="cycle-milestones">
          <span class="field-label">会议节点</span>
          <div class="ms-list">
            <span v-for="ms in activeCategory.cycle.milestones" :key="ms.id" class="ms-chip tnum">
              {{ weekdayShort(ms.weekday) }} {{ ms.time }} {{ ms.label }}
              <button type="button" class="ms-del" aria-label="删除节点" @click="removeMilestone(ms.id)">×</button>
            </span>
          </div>
          <form class="ms-add-row" @submit.prevent="addMilestone">
            <select v-model.number="newMsWeekday" class="mini-select" aria-label="节点星期">
              <option v-for="w in WEEKDAY_OPTIONS" :key="w.value" :value="w.value">{{ w.short }}</option>
            </select>
            <input v-model="newMsTime" class="mini-time tnum" type="time" aria-label="节点时间" />
            <input
              v-model="newMsLabel"
              class="mini-input"
              type="text"
              maxlength="12"
              placeholder="如：小会 / 大会"
            />
            <button type="submit" class="sm-btn">添加</button>
          </form>
        </div>
      </div>

      <!-- 当前 | 历史记录 分段栏 + 复制汇报 / 归档本期 -->
      <div v-if="activeCategory" class="sub-toolbar">
        <div class="view-tabs" role="tablist" aria-label="便签视图">
          <button
            type="button"
            role="tab"
            class="view-tab"
            :class="{ 'is-active': viewTab === 'current' }"
            :aria-selected="viewTab === 'current'"
            @click="viewTab = 'current'"
          >
            当前
          </button>
          <button
            type="button"
            role="tab"
            class="view-tab"
            :class="{ 'is-active': viewTab === 'history' }"
            :aria-selected="viewTab === 'history'"
            @click="viewTab = 'history'"
          >
            历史记录
            <span v-if="activeCategory.archives.length" class="tab-count tnum">
              {{ activeCategory.archives.length }}
            </span>
          </button>
        </div>

        <div v-if="viewTab === 'current'" class="action-cluster">
          <button
            type="button"
            class="sm-btn"
            :class="{ 'is-ok': copiedNotice }"
            :disabled="!hasNonEmptyItems"
            title="整理为 1. 2. 3. 格式复制到剪贴板"
            @click="copyItemsAsReport(activeCategory.items)"
          >
            <Icon :name="copiedNotice ? 'check' : 'copy'" :size="11" />
            {{ copiedNotice ? '已复制' : '复制汇报' }}
          </button>
          <button
            type="button"
            class="sm-btn"
            :disabled="!hasNonEmptyItems"
            title="将本期要点存入历史记录并开启下一周期"
            @click="openArchivePrompt"
          >
            <Icon name="bookmark" :size="11" />归档本期
          </button>
        </div>
      </div>

      <!-- 内联归档确认条 -->
      <div v-if="showArchiveBar" class="archive-bar">
        <input
          v-model="archiveTitleDraft"
          class="archive-title-input"
          type="text"
          maxlength="60"
          placeholder="归档标题（如：第 49 周汇报）"
          @keydown.enter.prevent="confirmArchiveNow"
        />
        <div class="archive-bar-bottom">
          <label class="keep-check">
            <input v-model="keepUnfinished" type="checkbox" />
            <span>保留未完成项到下期</span>
          </label>
          <div class="archive-bar-btns">
            <button type="button" class="sm-btn is-primary" :disabled="archiving" @click="confirmArchiveNow">
              {{ archiving ? '归档中…' : '确认归档' }}
            </button>
            <button type="button" class="sm-btn" @click="showArchiveBar = false">取消</button>
          </div>
        </div>
      </div>

      <!-- 内联状态 / 错误提示条 -->
      <div v-if="syncError || inlineBanner" class="banner-strip" :class="{ 'is-error': !!syncError }" role="status">
        <span>{{ syncError || inlineBanner }}</span>
      </div>

      <!-- 主体：当前编号清单 -->
      <div v-if="activeCategory && viewTab === 'current'" class="items-stage scroll-y">
        <p v-if="loading && !activeCategory.items.length" class="empty-msg">读取中…</p>

        <ol v-else class="numbered-list">
          <li
            v-for="(item, idx) in activeCategory.items"
            :key="item.id"
            class="note-row"
            :class="{ 'is-done': item.done }"
          >
            <div class="note-line">
              <span class="item-index tnum">{{ idx + 1 }}.</span>
              <input
                type="checkbox"
                class="item-check"
                :checked="item.done"
                :aria-label="`标记第 ${idx + 1} 条完成`"
                @change="toggleItemDone(item)"
              />
              <textarea
                :ref="el => bindItemRef(item.id, el as HTMLTextAreaElement | null)"
                :value="item.text"
                rows="1"
                class="item-input"
                :placeholder="`输入第 ${idx + 1} 点内容（Enter 新增下一条，Shift+Enter 换行）`"
                @input="onItemInput(item, $event)"
                @keydown="onItemKeydown($event, idx, item)"
                @blur="persistNow()"
              />
              <div class="row-tools">
                <button
                  type="button"
                  class="tiny-icon-btn"
                  :class="{ 'is-active': openNoteItemIds.has(item.id) || !!item.note }"
                  title="附加备注"
                  aria-label="附加备注"
                  @click="toggleItemNote(item.id)"
                >
                  <Icon name="edit" :size="11" />
                </button>
                <button
                  type="button"
                  class="tiny-icon-btn"
                  :disabled="idx === 0"
                  title="上移"
                  aria-label="上移一条"
                  @click="moveItem(idx, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="tiny-icon-btn"
                  :disabled="idx === activeCategory.items.length - 1"
                  title="下移"
                  aria-label="下移一条"
                  @click="moveItem(idx, 1)"
                >
                  ↓
                </button>
                <button
                  type="button"
                  class="tiny-icon-btn is-danger"
                  title="删除该条"
                  aria-label="删除该条"
                  @click="removeItem(idx)"
                >
                  <Icon name="close" :size="11" />
                </button>
              </div>
            </div>

            <div v-if="openNoteItemIds.has(item.id) || item.note" class="note-remark-row">
              <input
                :value="item.note"
                type="text"
                class="remark-input"
                placeholder="补充备注（可选）…"
                @input="onItemNoteInput(item, $event)"
                @blur="persistNow()"
              />
            </div>
          </li>
        </ol>

        <button type="button" class="add-item-btn" @click="addNewItem()">
          <Icon name="plus" :size="12" />
          <span class="tnum">添加第 {{ activeCategory.items.length + 1 }} 条</span>
        </button>
      </div>

      <!-- 主体：历史归档浏览器 -->
      <div v-else-if="activeCategory && viewTab === 'history'" class="history-stage">
        <label v-if="activeCategory.archives.length" class="history-search">
          <Icon name="search" :size="12" />
          <input v-model="historyQuery" type="search" placeholder="搜索往期标题或要点关键词…" />
        </label>

        <p v-if="!activeCategory.archives.length" class="empty-msg">
          暂无历史归档。开完会后点「归档本期」即可留档复查。
        </p>
        <p v-else-if="!filteredArchives.length" class="empty-msg">没有匹配的往期归档</p>

        <ul v-else class="archive-list scroll-y">
          <li v-for="arc in filteredArchives" :key="arc.id" class="archive-card">
            <div class="archive-head" @click="toggleArchiveExpand(arc.id)">
              <div class="archive-meta">
                <strong>{{ arc.title }}</strong>
                <span class="tnum">{{ arc.items.length }} 条 · {{ formatArchiveTime(arc.archivedAt) }}</span>
              </div>
              <div class="archive-ops" @click.stop>
                <button
                  type="button"
                  class="tiny-icon-btn"
                  title="复制该期 1. 2. 3. 汇报文本"
                  @click="copyItemsAsReport(arc.items, `已复制「${arc.title}」`)"
                >
                  <Icon name="copy" :size="11" />
                </button>
                <button
                  v-if="isDesktop"
                  type="button"
                  class="tiny-icon-btn"
                  title="在独立便利贴窗口中打开该期历史"
                  @click="handlePinArchive(arc.id)"
                >
                  <Icon name="pin" :size="11" />
                </button>
                <template v-if="confirmDeleteArchiveId === arc.id">
                  <button type="button" class="sm-btn is-danger" @click="handleDeleteArchive(arc.id)">删除</button>
                  <button type="button" class="sm-btn" @click="confirmDeleteArchiveId = null">取消</button>
                </template>
                <button
                  v-else
                  type="button"
                  class="tiny-icon-btn is-danger"
                  title="删除该条归档"
                  @click="confirmDeleteArchiveId = arc.id"
                >
                  <Icon name="trash" :size="11" />
                </button>
              </div>
            </div>

            <ol v-if="expandedArchiveIds.has(arc.id)" class="archive-items">
              <li v-for="(item, i) in arc.items" :key="item.id">
                <span class="tnum">{{ i + 1 }}.</span>
                <span :class="{ 'is-done': item.done }">{{ item.text }}</span>
                <span v-if="item.note" class="arc-note">（{{ item.note }}）</span>
              </li>
            </ol>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style scoped>
.sticky-workspace {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-height: 0;
  color: var(--text);
}

.sticky-workspace.is-standalone {
  flex: 1 1 auto;
  height: 100%;
  padding: 10px 12px 12px;
  background: var(--surface);
}

.sticky-workspace.reader-light {
  --surface: #fbfbfc;
  --surface-2: #f1f5f9;
  --hover: #e2e8f0;
  --text: #0f172a;
  --text-2: #334155;
  --text-3: #64748b;
  --line: rgba(15, 23, 42, 0.12);
  --line-strong: rgba(15, 23, 42, 0.22);
  background: var(--surface);
  color: var(--text);
}

.sticky-workspace.reader-dark {
  --surface: #141820;
  --surface-2: #1c222d;
  --hover: #262e3d;
  --text: #f1f5f9;
  --text-2: #cbd5e1;
  --text-3: #94a3b8;
  --line: rgba(255, 255, 255, 0.1);
  --line-strong: rgba(255, 255, 255, 0.2);
  background: var(--surface);
  color: var(--text);
}

.cat-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.cat-tabs {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}

.cat-tabs::-webkit-scrollbar {
  display: none;
}

.cat-tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 550;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.cat-tab:hover {
  color: var(--text);
  border-color: var(--line-strong);
}

.cat-tab.is-active {
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  color: var(--accent);
  font-weight: 650;
}

.cat-badge {
  font-size: 10px;
  opacity: 0.8;
}

.cat-add-btn {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  border: 1px dashed var(--line-strong);
  color: var(--text-2);
}

.cat-add-btn:hover {
  color: var(--text);
  border-color: var(--accent);
}

.cat-add-form {
  flex: none;
}

.sticky-cat-input,
.sticky-rename-input {
  height: 24px;
  width: 112px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--accent);
  background: var(--surface);
  color: var(--text);
  font-size: 11.5px;
}

.sticky-rename-input {
  flex: 1;
  width: auto;
}

.cat-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.cycle-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}

.cycle-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.cycle-range {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text);
}

.milestone-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-weak);
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 600;
}

.save-dot {
  font-size: 10px;
  color: var(--text-3);
}

.overdue-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--warning, #f59e0b) 48%, var(--line));
  background: color-mix(in srgb, var(--warning, #f59e0b) 12%, var(--surface));
  font-size: 11px;
  color: var(--text);
}

.cycle-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 11px;
}

.cycle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.field-label {
  flex: none;
  color: var(--text-2);
  font-weight: 600;
}

.cat-manage-ops,
.mode-pills,
.deadline-inputs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.mode-pill {
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
}

.mode-pill.is-active {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
  font-weight: 600;
}

.mini-select,
.mini-time,
.mini-input {
  height: 23px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font-size: 11px;
}

.mini-input {
  flex: 1;
  min-width: 72px;
}

.cycle-milestones {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ms-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.ms-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 10.5px;
}

.ms-del {
  font-size: 12px;
  line-height: 1;
  color: var(--text-3);
}

.ms-del:hover {
  color: var(--danger);
}

.ms-add-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sub-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.view-tabs {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  gap: 2px;
}

.view-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 550;
  color: var(--text-2);
}

.view-tab.is-active {
  background: var(--surface);
  color: var(--text);
  font-weight: 650;
}

.tab-count {
  font-size: 10px;
  color: var(--accent);
}

.action-cluster {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.sm-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 550;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.sm-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.sm-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

.sm-btn.is-primary,
.sm-btn.is-accent {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
  font-weight: 600;
}

.sm-btn.is-primary:hover:not(:disabled),
.sm-btn.is-accent:hover:not(:disabled) {
  background: var(--accent);
  color: var(--accent-text, #fff);
}

.sm-btn.is-ok {
  border-color: var(--success, #16a34a);
  color: var(--success, #16a34a);
}

.sm-btn.is-danger {
  border-color: color-mix(in srgb, var(--danger) 42%, var(--line));
  color: var(--danger);
}

.icon-btn,
.tiny-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--text-2);
  font-size: 11px;
}

.tiny-icon-btn {
  width: 20px;
  height: 20px;
}

.icon-btn:hover:not(:disabled),
.tiny-icon-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.tiny-icon-btn.is-active {
  color: var(--accent);
  background: var(--accent-weak);
}

.tiny-icon-btn.is-danger:hover:not(:disabled) {
  color: var(--danger);
}

.tiny-icon-btn:disabled {
  opacity: 0.3;
  cursor: default;
}

.inline-bar,
.archive-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
  background: var(--surface-2);
}

.inline-bar {
  flex-direction: row;
  align-items: center;
}

.archive-title-input {
  width: 100%;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font-size: 11.5px;
}

.archive-bar-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.keep-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-2);
  cursor: pointer;
}

.archive-bar-btns {
  display: inline-flex;
  gap: 4px;
}

.banner-strip {
  padding: 4px 8px;
  border-radius: 7px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 11px;
  color: var(--text-2);
}

.banner-strip.is-error {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--line));
  color: var(--danger);
}

.items-stage {
  flex: 1 1 auto;
  min-height: 160px;
  max-height: 270px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
}

.sticky-workspace.is-standalone .items-stage,
.sticky-workspace.is-standalone .archive-list,
.sticky-workspace.is-standalone .archive-readonly-list {
  max-height: none;
  flex: 1 1 auto;
}

.numbered-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.note-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 6px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  transition: border-color 120ms ease;
}

.note-row:focus-within {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--line));
}

.note-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.item-index {
  flex: none;
  min-width: 18px;
  padding-top: 3px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 700;
  color: var(--accent);
  text-align: right;
}

.item-check {
  margin-top: 4px;
}

.item-input {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  padding: 2px 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  line-height: 1.45;
  resize: none;
  overflow-y: hidden;
}

.note-row.is-done .item-input {
  text-decoration: line-through;
  color: var(--text-3);
}

.row-tools {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  opacity: 0.45;
  transition: opacity 120ms ease;
}

.note-row:hover .row-tools,
.note-row:focus-within .row-tools {
  opacity: 1;
}

.note-remark-row {
  padding-left: 42px;
}

.remark-input {
  width: 100%;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px dashed var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
}

.add-item-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  border-radius: 8px;
  border: 1px dashed var(--line-strong);
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 550;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.add-item-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-weak);
}

.history-stage {
  flex: 1 1 auto;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.history-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-3);
}

.history-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 11.5px;
}

.archive-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 240px;
}

.archive-card {
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  overflow: hidden;
}

.archive-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px;
  cursor: pointer;
}

.archive-head:hover {
  background: var(--hover);
}

.archive-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.archive-meta strong {
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.archive-meta span {
  font-size: 10.5px;
  color: var(--text-3);
}

.archive-ops {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.archive-items {
  list-style: none;
  margin: 0;
  padding: 6px 10px 8px;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  background: var(--surface);
}

.archive-items li {
  display: flex;
  gap: 6px;
  line-height: 1.45;
}

.archive-items .is-done,
.readonly-body .is-done {
  text-decoration: line-through;
  color: var(--text-3);
}

.arc-note {
  color: var(--text-3);
  font-size: 11px;
}

.locked-archive-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line);
}

.locked-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.locked-meta strong {
  font-size: 12.5px;
}

.locked-meta span {
  font-size: 10.5px;
  color: var(--text-3);
}

.locked-ops {
  flex: none;
  display: inline-flex;
  gap: 4px;
}

.archive-readonly-list {
  list-style: none;
  margin: 0;
  padding: 4px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.readonly-item {
  display: flex;
  gap: 6px;
  font-size: 12.5px;
  line-height: 1.5;
}

.num-col {
  flex: none;
  color: var(--accent);
  font-weight: 700;
}

.readonly-note {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-3);
}

.empty-msg {
  margin: 0;
  padding: 18px 8px;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-3);
}

.tnum {
  font-variant-numeric: tabular-nums;
}
</style>
