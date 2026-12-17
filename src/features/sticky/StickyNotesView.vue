<script setup lang="ts">
import { setIslandPageStatus } from '../island/pageStatus'
/**
 * 灵动草稿纸 / 周期汇报便利贴核心工作区（灵动岛内视图与独立钉屏便利贴窗共用）：
 * - 自定义类别切换/新建/重命名/删除（首次默认预置「会议汇报」）；
 * - 周期时间规则与会议节点展示 + 极简折叠配置 + 超期一键归档提示；
 * - 极顺手的 `1. 2. 3. 4. 5. 6.` 编号清单编辑（Enter 自动新增下一条编号、可勾选完成、上下挪序、附加备注、自动保存）；
 * - 一键「复制汇报」、归档本期（可选顺延未完成项）、历史记录倒序检索与独立窗口钉屏。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import Icon from '@/components/Icon.vue'
import LiquidGlassLens from '@/components/liquid/LiquidGlassLens.vue'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import { activeThemeMode } from '@/lib/themeMotion'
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
  /** 作为灵动岛主导航第 7 页常驻展示时隐藏冗余关闭按钮。 */
  embedded?: boolean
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

const isCrystal = useCrystalThemeActive()
/** 独立便利贴窗保持 0 WebGL Context，仅在灵动岛内启用流晶类别透镜。 */
const useCrystalGlass = computed(() => isCrystal.value && !props.standalone)

const {
  store,
  loading,
  saving,
  hasDirty,
  syncError,
  scheduleSave,
  persistNow,
  archiveCategory,
  deleteArchive,
  openPinnedWindow
} = useStickyNotes()

defineExpose({
  persistNow,
  hasDirty
})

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
const expandedHistoryNoteIds = ref<Set<string>>(new Set())
const confirmDeleteArchiveId = ref<string | null>(null)
const openNoteItemIds = ref<Set<string>>(new Set())

// 根容器与列表 DOM 引用，用于浮层菜单边界自适应及拖拽排序命中检测
const workspaceRef = ref<HTMLElement | null>(null)
const numberedListRef = ref<HTMLOListElement | null>(null)
const rowMenuRef = ref<HTMLElement | null>(null)

// 类别管理内联状态
const addingCategory = ref(false)
const newCategoryName = ref('')
let cancelAddCategoryGuard = false
const renamingCategoryId = ref<string | null>(null)
const renameDraft = ref('')
const confirmDeleteCategory = ref(false)

// 新节点草稿
const newMsWeekday = ref<number>(3)
const newMsTime = ref('15:00')
const newMsLabel = ref('')

// 列表底部就地新增（回车即加）
const quickAddDraft = ref('')
const quickAddInputRef = ref<HTMLInputElement | null>(null)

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

watchEffect(() => {
  if (props.standalone) return
  const items = activeCategory.value?.items.filter(item => item.text.trim().length > 0) ?? []
  const done = items.filter(item => item.done).length
  setIslandPageStatus('sticky', items.length ? `${items.length} 条 · 已完成 ${done}` : '', `${done}/${items.length}`)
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

/** 精简头部周期元信息：去除冗余前缀并在星期与时刻间补齐留白（如「12/02–12/08 · 周一 20:00 小会」）。 */
const compactCycleLine = computed(() => {
  const status = cycleStatus.value
  if (!status) return ''
  const shortRange = status.rangeLabel.replace(/^(本周|双周|今日)\s*·\s*/, '')
  const milestone = status.nextMilestoneLabel.replace(/^(周[一二三四五六日])(\d{2}:\d{2})/, '$1 $2')
  return milestone ? `${shortRange} · ${milestone}` : shortRange
})

function countNonEmptyItems(cat: StickyCategory): number {
  let total = 0
  for (const item of cat.items) {
    if (item.text.trim()) total += 1
  }
  return total
}

watch(
  () => [activeCategory.value?.name, lockedArchive.value?.title] as const,
  ([catName, arcTitle]) => {
    emit('heading-change', arcTitle || catName || '周期便签')
  },
  { immediate: true }
)

// 独立钉屏窗内切换类别或退出历史归档视图时，同步更新后端 StickyWindowTargets 映射
watch(
  () => [selectedCategoryId.value, lockedArchiveId.value] as const,
  ([catId, arcId]) => {
    if (!props.standalone || !isDesktop || !catId) return
    void invokeHost('update_sticky_note_window_target', {
      categoryId: catId,
      archiveId: arcId || null
    }).catch(() => {})
  }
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
    scheduleSave({ immediate: true, activeChanged: true })
  }
}

function startAddCategory(): void {
  cancelAddCategoryGuard = false
  addingCategory.value = true
  newCategoryName.value = ''
  void nextTick(() => {
    document.querySelector<HTMLInputElement>('.sticky-cat-input')?.focus()
  })
}

function cancelAddCategory(): void {
  // 先清空草稿并置取消标志，阻断紧随 Esc 之后触发的 blur 事件误创建类别
  cancelAddCategoryGuard = true
  newCategoryName.value = ''
  addingCategory.value = false
}

function commitAddCategory(): void {
  if (cancelAddCategoryGuard || !addingCategory.value) {
    cancelAddCategoryGuard = false
    return
  }
  const name = newCategoryName.value.trim()
  addingCategory.value = false
  newCategoryName.value = ''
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
  scheduleSave({ immediate: true, categoryId: created.id, activeChanged: !props.standalone })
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
    scheduleSave({ immediate: true, categoryId: id })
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
  scheduleSave({ immediate: true, deletedCategoryId: cat.id, activeChanged: true })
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
  el.style.height = `${Math.max(22, el.scrollHeight)}px`
}

let resizeRafId = 0
let workspaceResizeObserver: ResizeObserver | null = null

/** 主题/字体/容器宽度变化后批量重算全部条目与备注 textarea 高度，避免宽字体下文本折行被截断。 */
function scheduleAutoSizeAll(): void {
  if (resizeRafId) cancelAnimationFrame(resizeRafId)
  void nextTick(() => {
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = 0
      for (const el of itemInputRefs.values()) autoSizeTextarea(el)
      for (const el of remarkInputRefs.values()) autoSizeTextarea(el)
    })
  })
}

watch(activeThemeMode, () => {
  scheduleAutoSizeAll()
})

watch(
  () => activeCategory.value?.id,
  () => {
    scheduleAutoSizeAll()
  }
)

onMounted(() => {
  scheduleAutoSizeAll()
  if (typeof ResizeObserver !== 'undefined' && workspaceRef.value) {
    workspaceResizeObserver = new ResizeObserver(() => {
      scheduleAutoSizeAll()
    })
    workspaceResizeObserver.observe(workspaceRef.value)
  }
})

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
  scheduleSave({ categoryId: cat.id })
  focusItem(created.id)
}

/** 列表底部就地新增：回车即以输入内容建条，复用新增条目与自动保存逻辑。 */
function onQuickAddKeydown(event: KeyboardEvent): void {
  // 输入法组字期间绝不截断回车
  if (event.isComposing || event.keyCode === 229) return
  if (event.key !== 'Enter') return
  event.preventDefault()
  commitQuickAdd()
}

function commitQuickAdd(): void {
  const cat = activeCategory.value
  const text = quickAddDraft.value.trim()
  if (!cat || !text) return
  cat.items.push(makeItem(text))
  quickAddDraft.value = ''
  scheduleSave({ categoryId: cat.id })
  void nextTick(() => quickAddInputRef.value?.focus())
}

function onItemInput(item: StickyNoteItem, event: Event): void {
  const el = event.target as HTMLTextAreaElement
  item.text = el.value
  item.updatedAt = Date.now()
  autoSizeTextarea(el)
  scheduleSave({ categoryId: activeCategory.value?.id })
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
  scheduleSave({ immediate: true, categoryId: activeCategory.value?.id })
}

function moveItem(idx: number, delta: -1 | 1): void {
  const cat = activeCategory.value
  if (!cat) return
  const target = idx + delta
  if (target < 0 || target >= cat.items.length) return
  const [moved] = cat.items.splice(idx, 1)
  cat.items.splice(target, 0, moved)
  scheduleSave({ immediate: true, categoryId: cat.id })
}

function removeItem(idx: number): void {
  const cat = activeCategory.value
  if (!cat) return
  const prevId = cat.items[Math.max(0, idx - 1)]?.id
  cat.items.splice(idx, 1)
  scheduleSave({ immediate: true, categoryId: cat.id })
  if (prevId) focusItem(prevId)
}

function toggleItemNote(id: string): void {
  const next = new Set(openNoteItemIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openNoteItemIds.value = next
}

function toggleHistoryNoteExpand(key: string): void {
  const next = new Set(expandedHistoryNoteIds.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedHistoryNoteIds.value = next
}

/** 格式化历史便签条目的紧凑时间戳（MM/DD HH:MM）。 */
function formatItemTimestamp(item: StickyNoteItem): string {
  const ts = item.updatedAt || item.createdAt
  if (!ts || ts <= 0) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${m}/${day} ${hh}:${mm}`
}

/* ---------- 条目行菜单（⋯ 按钮 + 右键菜单，自适应边界） ---------- */

interface StickyRowMenuState {
  itemId: string
  index: number
  left: number
  top: number
  fromButton: boolean
}

const rowMenu = ref<StickyRowMenuState | null>(null)

const activeRowMenuIndex = computed<number>(() => {
  if (!rowMenu.value || !activeCategory.value) return -1
  return activeCategory.value.items.findIndex(it => it.id === rowMenu.value?.itemId)
})

const activeRowMenuItem = computed<StickyNoteItem | null>(() => {
  if (activeRowMenuIndex.value < 0 || !activeCategory.value) return null
  return activeCategory.value.items[activeRowMenuIndex.value] ?? null
})

function closeRowMenu(): void {
  rowMenu.value = null
}

function openRowMenuAt(
  idx: number,
  item: StickyNoteItem,
  clientX: number,
  clientY: number,
  anchorBtn: HTMLElement | null
): void {
  const wsEl = workspaceRef.value
  if (!wsEl) return
  const wsRect = wsEl.getBoundingClientRect()
  const btnRect = anchorBtn?.getBoundingClientRect() ?? null
  const estWidth = 136
  const estHeight = 148
  const rawLeft = btnRect ? btnRect.right - wsRect.left - estWidth : clientX - wsRect.left + 2
  const rawTop = btnRect ? btnRect.bottom - wsRect.top + 4 : clientY - wsRect.top + 2

  rowMenu.value = {
    itemId: item.id,
    index: idx,
    left: Math.max(6, Math.min(rawLeft, Math.max(6, wsRect.width - estWidth - 6))),
    top: Math.max(6, Math.min(rawTop, Math.max(6, wsRect.height - estHeight - 6))),
    fromButton: Boolean(anchorBtn)
  }

  void nextTick(() => {
    const menuEl = rowMenuRef.value
    const curWs = workspaceRef.value
    if (!menuEl || !curWs || !rowMenu.value) return
    const curWsRect = curWs.getBoundingClientRect()
    const menuRect = menuEl.getBoundingClientRect()
    const paneRect = curWs.closest('.feature-pane')?.getBoundingClientRect() ?? null
    const menuW = menuRect.width || estWidth
    const menuH = menuRect.height || estHeight

    // 水平边界夹紧（右边缘对齐按钮或跟随光标，不超出工作区左右边界）
    const preferredLeft = btnRect
      ? btnRect.right - curWsRect.left - menuW
      : clientX - curWsRect.left + 2
    const clampedLeft = Math.max(6, Math.min(preferredLeft, Math.max(6, curWsRect.width - menuW - 6)))

    // 垂直边界夹紧：同时受工作区、外层滚动面板与窗口视口底边约束，确保绝不超出面板底部
    const visibleTop = Math.max(6, (paneRect ? paneRect.top : 0) - curWsRect.top + 6)
    const visibleBottom =
      Math.min(
        curWsRect.bottom,
        paneRect ? paneRect.bottom : window.innerHeight,
        window.innerHeight
      ) -
      curWsRect.top -
      6

    const belowTop = btnRect ? btnRect.bottom - curWsRect.top + 4 : clientY - curWsRect.top + 2
    let nextTop = belowTop
    if (belowTop + menuH > visibleBottom) {
      const aboveTop = btnRect
        ? btnRect.top - curWsRect.top - menuH - 4
        : clientY - curWsRect.top - menuH - 2
      nextTop = aboveTop >= visibleTop ? aboveTop : Math.max(visibleTop, visibleBottom - menuH)
    }
    const clampedTop = Math.max(visibleTop, Math.min(nextTop, Math.max(visibleTop, visibleBottom - menuH)))

    rowMenu.value = {
      ...rowMenu.value,
      left: clampedLeft,
      top: clampedTop
    }
  })
}

function toggleRowMoreMenu(event: MouseEvent, idx: number, item: StickyNoteItem): void {
  if (rowMenu.value?.itemId === item.id && rowMenu.value.fromButton) {
    closeRowMenu()
    return
  }
  openRowMenuAt(idx, item, event.clientX, event.clientY, event.currentTarget as HTMLElement)
}

function openRowContextMenu(event: MouseEvent, idx: number, item: StickyNoteItem): void {
  openRowMenuAt(idx, item, event.clientX, event.clientY, null)
}

function getMenuRemarkActionLabel(item: StickyNoteItem): string {
  if (openNoteItemIds.value.has(item.id) && !item.note.trim()) return '收起备注'
  if (item.note.trim()) return '编辑备注'
  return '添加备注'
}

function handleMenuToggleRemark(): void {
  const item = activeRowMenuItem.value
  if (!item) return
  if (openNoteItemIds.value.has(item.id) && !item.note.trim()) {
    toggleItemNote(item.id)
    closeRowMenu()
    return
  }
  if (!openNoteItemIds.value.has(item.id)) {
    const next = new Set(openNoteItemIds.value)
    next.add(item.id)
    openNoteItemIds.value = next
  }
  const targetId = item.id
  closeRowMenu()
  void nextTick(() => {
    const remarkEl = remarkInputRefs.get(targetId)
    if (remarkEl) {
      remarkEl.focus()
      remarkEl.setSelectionRange(remarkEl.value.length, remarkEl.value.length)
      autoSizeTextarea(remarkEl)
    }
  })
}

function handleMenuMove(delta: -1 | 1): void {
  const idx = activeRowMenuIndex.value
  if (idx < 0) return
  moveItem(idx, delta)
  closeRowMenu()
}

function handleMenuRemove(): void {
  const idx = activeRowMenuIndex.value
  if (idx < 0) return
  removeItem(idx)
  closeRowMenu()
}

function onGlobalPointerDown(event: PointerEvent): void {
  if (!rowMenu.value) return
  const target = event.target as HTMLElement | null
  if (target && (rowMenuRef.value?.contains(target) || target.closest('.row-more-btn'))) return
  closeRowMenu()
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && rowMenu.value) {
    event.preventDefault()
    event.stopPropagation()
    closeRowMenu()
  }
}

watch([selectedCategoryId, viewTab, lockedArchiveId], () => {
  closeRowMenu()
})

watch(
  () => Boolean(rowMenu.value),
  open => {
    if (open) {
      document.addEventListener('pointerdown', onGlobalPointerDown, true)
      document.addEventListener('keydown', onGlobalKeydown, true)
    } else {
      document.removeEventListener('pointerdown', onGlobalPointerDown, true)
      document.removeEventListener('keydown', onGlobalKeydown, true)
    }
  }
)

/* ---------- 左侧手柄 Pointer 拖拽排序（不干扰勾选与正文点击） ---------- */

const draggingItemIdx = ref<number | null>(null)
const dragOverIdx = ref<number | null>(null)
const dragInsertPos = ref<'before' | 'after' | null>(null)

function cleanupDragListeners(): void {
  window.removeEventListener('pointermove', onDragPointerMove)
  window.removeEventListener('pointerup', onDragPointerUp)
  window.removeEventListener('pointercancel', onDragPointerCancel)
}

function resetDragState(): void {
  draggingItemIdx.value = null
  dragOverIdx.value = null
  dragInsertPos.value = null
  cleanupDragListeners()
}

function onDragHandlePointerDown(event: PointerEvent, idx: number): void {
  if (event.button !== 0 || !activeCategory.value || activeCategory.value.items.length <= 1) return
  event.preventDefault()
  event.stopPropagation()
  closeRowMenu()
  draggingItemIdx.value = idx
  dragOverIdx.value = idx
  dragInsertPos.value = null
  try {
    ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
  } catch {
    // 忽略部分环境下指针捕获异常
  }
  window.addEventListener('pointermove', onDragPointerMove)
  window.addEventListener('pointerup', onDragPointerUp)
  window.addEventListener('pointercancel', onDragPointerCancel)
}

function onDragPointerMove(event: PointerEvent): void {
  const fromIdx = draggingItemIdx.value
  const listEl = numberedListRef.value
  if (fromIdx === null || !listEl) return
  const rows = Array.from(listEl.querySelectorAll<HTMLElement>(':scope > .note-row'))
  if (!rows.length) return

  let targetIdx = rows.length - 1
  let pos: 'before' | 'after' = 'after'
  for (let i = 0; i < rows.length; i += 1) {
    const rect = rows[i].getBoundingClientRect()
    const midY = rect.top + rect.height / 2
    if (event.clientY < midY) {
      targetIdx = i
      pos = 'before'
      break
    }
  }

  // 计算实际落点是否与原位等价，等价时不显示落点指示线
  const rawInsertSlot = pos === 'before' ? targetIdx : targetIdx + 1
  if (rawInsertSlot === fromIdx || rawInsertSlot === fromIdx + 1) {
    dragOverIdx.value = fromIdx
    dragInsertPos.value = null
  } else {
    dragOverIdx.value = targetIdx
    dragInsertPos.value = pos
  }
}

function onDragPointerUp(): void {
  const fromIdx = draggingItemIdx.value
  const overIdx = dragOverIdx.value
  const pos = dragInsertPos.value
  const cat = activeCategory.value
  resetDragState()

  if (fromIdx === null || overIdx === null || !pos || !cat) return
  const rawInsertSlot = pos === 'before' ? overIdx : overIdx + 1
  const toIdx = rawInsertSlot > fromIdx ? rawInsertSlot - 1 : rawInsertSlot
  if (toIdx < 0 || toIdx >= cat.items.length || toIdx === fromIdx) return

  const [moved] = cat.items.splice(fromIdx, 1)
  cat.items.splice(toIdx, 0, moved)
  scheduleSave({ immediate: true, categoryId: cat.id })
}

function onDragPointerCancel(): void {
  resetDragState()
}

const remarkInputRefs = new Map<string, HTMLTextAreaElement>()

function bindRemarkRef(id: string, el: HTMLTextAreaElement | null): void {
  if (el) {
    remarkInputRefs.set(id, el)
    autoSizeTextarea(el)
  } else {
    remarkInputRefs.delete(id)
  }
}

function onItemNoteInput(item: StickyNoteItem, event: Event): void {
  const el = event.target as HTMLTextAreaElement
  item.note = el.value
  item.updatedAt = Date.now()
  autoSizeTextarea(el)
  scheduleSave({ categoryId: activeCategory.value?.id })
}

/* ---------- 周期配置 ---------- */

function onCycleModeChange(mode: CycleMode): void {
  if (!activeCategory.value) return
  activeCategory.value.cycle.mode = mode
  scheduleSave({ immediate: true, categoryId: activeCategory.value.id })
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
  scheduleSave({ immediate: true, categoryId: cat.id })
}

function removeMilestone(id: string): void {
  const cat = activeCategory.value
  if (!cat) return
  cat.cycle.milestones = cat.cycle.milestones.filter(m => m.id !== id)
  scheduleSave({ immediate: true, categoryId: cat.id })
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
  if (resizeRafId) cancelAnimationFrame(resizeRafId)
  workspaceResizeObserver?.disconnect()
  workspaceResizeObserver = null
  clearTimeout(copiedTimer)
  clearTimeout(bannerTimer)
  document.removeEventListener('pointerdown', onGlobalPointerDown, true)
  document.removeEventListener('keydown', onGlobalKeydown, true)
  cleanupDragListeners()
})
</script>

<template>
  <section
    ref="workspaceRef"
    class="sticky-workspace"
    :class="[
      { 'is-standalone': standalone, 'is-embedded': embedded },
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
        <li v-for="(item, idx) in lockedArchive.items" :key="item.id" class="history-item-card is-readonly">
          <div class="history-item-head">
            <span class="history-item-num tnum">{{ idx + 1 }}.</span>
            <strong class="history-item-title" :class="{ 'is-done': item.done }">
              {{ item.text || '（空条目）' }}
            </strong>
            <span v-if="item.done || formatItemTimestamp(item)" class="history-item-meta tnum">
              <span v-if="item.done" class="history-status-pill">已完成</span>
              <span v-if="formatItemTimestamp(item)" class="history-time-text">{{ formatItemTimestamp(item) }}</span>
            </span>
          </div>
          <p
            v-if="item.note && item.note.trim()"
            class="history-item-note"
            :class="{ 'is-expanded': expandedHistoryNoteIds.has(`ro:${lockedArchive.id}:${item.id}`) }"
            role="button"
            tabindex="0"
            :aria-expanded="expandedHistoryNoteIds.has(`ro:${lockedArchive.id}:${item.id}`)"
            @click="toggleHistoryNoteExpand(`ro:${lockedArchive.id}:${item.id}`)"
            @keydown.enter.prevent="toggleHistoryNoteExpand(`ro:${lockedArchive.id}:${item.id}`)"
            @keydown.space.prevent="toggleHistoryNoteExpand(`ro:${lockedArchive.id}:${item.id}`)"
          >
            {{ item.note }}
          </p>
        </li>
      </ol>
    </template>

    <template v-else>
      <div class="wb">
      <!-- 灵动岛内嵌视图（Obsidian Desk v6）：左栏控制台（类别 / 当前·历史 / 周期与动作） -->
      <aside v-if="embedded" class="wb-rail" aria-label="便签控制栏">
        <div class="rail-sec">
          <div class="rail-label">类别</div>
          <div class="cat-tabs vchips" role="tablist" aria-label="便签类别">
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
              <span class="cat-name">{{ cat.name }}</span>
              <span v-if="countNonEmptyItems(cat)" class="cat-badge tnum">
                {{ countNonEmptyItems(cat) }}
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
                @keydown.esc.prevent.stop="cancelAddCategory"
              />
            </form>
            <button
              v-else
              type="button"
              class="ghost-icon-btn cat-add-btn"
              title="新建自定义便签类别"
              aria-label="新建便签类别"
              @click="startAddCategory"
            >
              <Icon name="plus" :size="12" />
              <span class="cat-add-text">新建类别</span>
            </button>
          </div>
        </div>

        <div v-if="activeCategory" class="view-seg vseg" role="tablist" aria-label="便签视图">
          <button
            type="button"
            role="tab"
            class="seg-tab"
            :class="{ 'is-active': viewTab === 'current' }"
            :aria-selected="viewTab === 'current'"
            @click="viewTab = 'current'"
          >
            当前
          </button>
          <button
            type="button"
            role="tab"
            class="seg-tab"
            :class="{ 'is-active': viewTab === 'history' }"
            :aria-selected="viewTab === 'history'"
            @click="viewTab = 'history'"
          >
            历史
            <span v-if="activeCategory.archives.length" class="seg-count tnum">
              {{ activeCategory.archives.length }}
            </span>
          </button>
        </div>

        <div v-if="activeCategory && cycleStatus" class="rail-card">
          <div class="meta-info">
            <span class="meta-text tnum">{{ compactCycleLine }}</span>
            <span
              v-if="cycleStatus.isOverdue"
              class="meta-overdue-dot"
              :title="`本期已过截止时间（${cycleStatus.deadlineLabel}）`"
            />
            <span v-if="saving" class="save-dot">保存中…</span>
          </div>
          <div class="meta-actions rail-inline">
            <template v-if="viewTab === 'current'">
              <button
                type="button"
                class="ghost-icon-btn"
                :class="{ 'is-ok': copiedNotice }"
                :disabled="!hasNonEmptyItems"
                title="整理为 1. 2. 3. 格式复制到剪贴板"
                aria-label="复制汇报要点"
                @click="copyItemsAsReport(activeCategory.items)"
              >
                <Icon :name="copiedNotice ? 'check' : 'copy'" :size="14" />
              </button>
              <button
                type="button"
                class="ghost-icon-btn"
                :disabled="!hasNonEmptyItems"
                title="将本期要点存入历史记录并开启下一周期"
                aria-label="归档本期"
                @click="openArchivePrompt"
              >
                <Icon name="bookmark" :size="14" />
              </button>
            </template>
            <button
              type="button"
              class="ghost-icon-btn"
              :class="{ 'is-active': showCycleEditor }"
              title="周期与类别设置"
              aria-label="周期与类别设置"
              @click="showCycleEditor = !showCycleEditor"
            >
              <Icon name="settings" :size="14" />
            </button>
            <template v-if="!standalone">
              <button
                type="button"
                class="ghost-icon-btn pin-action-btn"
                title="将当前类别以独立无边框窗口钉在屏幕上（支持会议/录屏隐身）"
                aria-label="钉到屏幕"
                @click="handlePinCurrent"
              >
                <Icon name="pin" :size="14" />
              </button>
            </template>
          </div>
        </div>
      </aside>

      <!-- 精简两行低噪头部：顶行（类别 chips + 视图分段 + 钉屏/关闭）+ 次行（日期 + 图标动作） -->
      <header v-if="!embedded" class="sticky-header">
        <div class="head-primary">
          <div class="cat-tabs" role="tablist" aria-label="便签类别">
            <LiquidGlassLens
              v-if="useCrystalGlass && !addingCategory"
              :value="activeCategory?.id ?? null"
              orientation="horizontal"
              compact
              item-selector=".cat-tab"
              highlight-selector=".cat-tab.is-active"
            />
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
              <span class="cat-name">{{ cat.name }}</span>
              <span v-if="countNonEmptyItems(cat)" class="cat-badge tnum">
                {{ countNonEmptyItems(cat) }}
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
                @keydown.esc.prevent.stop="cancelAddCategory"
              />
            </form>
            <button
              v-else
              type="button"
              class="ghost-icon-btn cat-add-btn"
              title="新建自定义便签类别"
              aria-label="新建便签类别"
              @click="startAddCategory"
            >
              <Icon name="plus" :size="13" />
            </button>
          </div>

          <div class="head-controls">
            <div v-if="activeCategory" class="view-seg" role="tablist" aria-label="便签视图">
              <LiquidGlassLens
                v-if="useCrystalGlass"
                :value="viewTab"
                orientation="horizontal"
                compact
                tint
                item-selector=".seg-tab"
                highlight-selector=".seg-tab.is-active"
              />
              <button
                type="button"
                role="tab"
                class="seg-tab"
                :class="{ 'is-active': viewTab === 'current' }"
                :aria-selected="viewTab === 'current'"
                @click="viewTab = 'current'"
              >
                当前
              </button>
              <button
                type="button"
                role="tab"
                class="seg-tab"
                :class="{ 'is-active': viewTab === 'history' }"
                :aria-selected="viewTab === 'history'"
                @click="viewTab = 'history'"
              >
                历史
                <span v-if="activeCategory.archives.length" class="seg-count tnum">
                  {{ activeCategory.archives.length }}
                </span>
              </button>
            </div>

            <template v-if="!standalone">
              <button
                type="button"
                class="pin-action-btn"
                title="将当前类别以独立无边框窗口钉在屏幕上（支持会议/录屏隐身）"
                aria-label="钉到屏幕"
                @click="handlePinCurrent"
              >
                <Icon name="pin" :size="14" />
              </button>
              <button
                v-if="!embedded"
                type="button"
                class="ghost-icon-btn"
                title="返回功能面板"
                aria-label="关闭便签视图"
                @click="emit('close')"
              >
                <Icon name="close" :size="13" />
              </button>
            </template>
          </div>
        </div>

        <div v-if="activeCategory && cycleStatus" class="head-meta">
          <div class="meta-info">
            <span class="meta-text tnum">{{ compactCycleLine }}</span>
            <span
              v-if="cycleStatus.isOverdue"
              class="meta-overdue-dot"
              :title="`本期已过截止时间（${cycleStatus.deadlineLabel}）`"
            />
            <span v-if="saving" class="save-dot">保存中…</span>
          </div>

          <div class="meta-actions">
            <template v-if="viewTab === 'current'">
              <button
                type="button"
                class="ghost-icon-btn"
                :class="{ 'is-ok': copiedNotice }"
                :disabled="!hasNonEmptyItems"
                title="整理为 1. 2. 3. 格式复制到剪贴板"
                aria-label="复制汇报要点"
                @click="copyItemsAsReport(activeCategory.items)"
              >
                <Icon :name="copiedNotice ? 'check' : 'copy'" :size="14" />
              </button>
              <button
                type="button"
                class="ghost-icon-btn"
                :disabled="!hasNonEmptyItems"
                title="将本期要点存入历史记录并开启下一周期"
                aria-label="归档本期"
                @click="openArchivePrompt"
              >
                <Icon name="bookmark" :size="14" />
              </button>
            </template>
            <button
              type="button"
              class="ghost-icon-btn"
              :class="{ 'is-active': showCycleEditor }"
              title="周期与类别设置"
              aria-label="周期与类别设置"
              @click="showCycleEditor = !showCycleEditor"
            >
              <Icon name="settings" :size="14" />
            </button>
          </div>
        </div>
      </header>

      <div class="wb-main">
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

      <!-- 超期归档轻提示（仅超期时柔和显现） -->
      <div v-if="cycleStatus?.isOverdue" class="overdue-bar" role="status">
        <span>本期已过截止（{{ cycleStatus.deadlineLabel }}）</span>
        <button type="button" class="ghost-text-btn is-accent" @click="openArchivePrompt">
          一键归档并开启下期
        </button>
      </div>

      <!-- 折叠式周期规则 & 类别管理区 -->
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
              @change="scheduleSave({ immediate: true, categoryId: activeCategory.id })"
            >
              <option v-for="w in WEEKDAY_OPTIONS" :key="w.value" :value="w.value">每{{ w.short }}</option>
            </select>
            <input
              v-model="activeCategory.cycle.archiveTime"
              class="mini-time tnum"
              type="time"
              aria-label="归档截止时间"
              @change="scheduleSave({ immediate: true, categoryId: activeCategory.id })"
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

      <!-- 主体：统一纸面 + 1px 发丝分隔流 -->
      <p v-if="!activeCategory && loading" class="empty-msg">读取中…</p>

      <div v-else-if="activeCategory && viewTab === 'current'" class="items-stage scroll-y" @scroll.passive="closeRowMenu">
        <div class="items-card">
          <p v-if="loading && !activeCategory.items.length" class="empty-msg">读取中…</p>

          <ol v-else ref="numberedListRef" class="numbered-list">
            <li
              v-for="(item, idx) in activeCategory.items"
              :key="item.id"
              class="note-row"
              :class="{
                'is-done': item.done,
                'is-dragging': draggingItemIdx === idx,
                'is-drop-before': dragOverIdx === idx && dragInsertPos === 'before',
                'is-drop-after': dragOverIdx === idx && dragInsertPos === 'after',
                'is-menu-open': rowMenu?.itemId === item.id
              }"
              @contextmenu.prevent="openRowContextMenu($event, idx, item)"
            >
              <div class="note-line">
                <button
                  type="button"
                  class="drag-handle"
                  :disabled="activeCategory.items.length <= 1"
                  aria-label="拖拽排序"
                  @pointerdown="onDragHandlePointerDown($event, idx)"
                  @click.stop.prevent
                >
                  <Icon name="grip" :size="12" />
                </button>
                <span class="item-index tnum">{{ idx + 1 }}</span>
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
                  placeholder="记一条进展…"
                  @input="onItemInput(item, $event)"
                  @keydown="onItemKeydown($event, idx, item)"
                  @blur="persistNow()"
                />
                <button
                  type="button"
                  class="row-more-btn"
                  :class="{ 'is-open': rowMenu?.itemId === item.id }"
                  aria-label="更多操作"
                  aria-haspopup="menu"
                  :aria-expanded="rowMenu?.itemId === item.id"
                  @click.stop="toggleRowMoreMenu($event, idx, item)"
                >
                  <Icon name="more" :size="13" />
                </button>
              </div>

              <div v-if="openNoteItemIds.has(item.id) || item.note" class="note-remark-row">
                <textarea
                  :ref="el => bindRemarkRef(item.id, el as HTMLTextAreaElement | null)"
                  :value="item.note"
                  rows="1"
                  class="remark-input"
                  placeholder="添加备注…"
                  @input="onItemNoteInput(item, $event)"
                  @blur="persistNow()"
                />
              </div>
            </li>
          </ol>
        </div>

        <form class="addrow" @submit.prevent="commitQuickAdd">
          <Icon name="plus" :size="13" />
          <input
            ref="quickAddInputRef"
            v-model="quickAddDraft"
            class="addin"
            type="text"
            placeholder="新建条目，回车添加"
            aria-label="新建条目"
            @keydown="onQuickAddKeydown"
          />
        </form>
      </div>

      <!-- 主体：历史归档浏览器 -->
      <div v-else-if="activeCategory && viewTab === 'history'" class="history-stage">
        <label v-if="activeCategory.archives.length" class="history-search">
          <Icon name="search" :size="12" />
          <input v-model="historyQuery" type="search" placeholder="搜索往期记录…" />
        </label>

        <p v-if="!activeCategory.archives.length" class="empty-msg">
          暂无历史归档
        </p>
        <p v-else-if="!filteredArchives.length" class="empty-msg">没有匹配的记录</p>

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
                  title="复制该期要点"
                  @click="copyItemsAsReport(arc.items, `已复制「${arc.title}」`)"
                >
                  <Icon name="copy" :size="11" />
                </button>
                <button
                  v-if="isDesktop"
                  type="button"
                  class="tiny-icon-btn"
                  title="在独立便利贴窗口中打开"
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
              <li v-for="(item, i) in arc.items" :key="item.id" class="history-item-card">
                <div class="history-item-head">
                  <span class="history-item-num tnum">{{ i + 1 }}.</span>
                  <strong class="history-item-title" :class="{ 'is-done': item.done }">
                    {{ item.text || '（空条目）' }}
                  </strong>
                  <span v-if="item.done || formatItemTimestamp(item)" class="history-item-meta tnum">
                    <span v-if="item.done" class="history-status-pill">已完成</span>
                    <span v-if="formatItemTimestamp(item)" class="history-time-text">{{ formatItemTimestamp(item) }}</span>
                  </span>
                </div>
                <p
                  v-if="item.note && item.note.trim()"
                  class="history-item-note"
                  :class="{ 'is-expanded': expandedHistoryNoteIds.has(`arc:${arc.id}:${item.id}`) }"
                  role="button"
                  tabindex="0"
                  :aria-expanded="expandedHistoryNoteIds.has(`arc:${arc.id}:${item.id}`)"
                  @click="toggleHistoryNoteExpand(`arc:${arc.id}:${item.id}`)"
                  @keydown.enter.prevent="toggleHistoryNoteExpand(`arc:${arc.id}:${item.id}`)"
                  @keydown.space.prevent="toggleHistoryNoteExpand(`arc:${arc.id}:${item.id}`)"
                >
                  {{ item.note }}
                </p>
              </li>
            </ol>
          </li>
        </ul>
      </div>

      <!-- 轻量行浮层菜单（⋯ 按钮或右键触发，自适应面板底部防裁切） -->
      <div
        v-if="rowMenu && activeRowMenuItem && activeCategory"
        ref="rowMenuRef"
        class="row-ctx-menu"
        role="menu"
        aria-label="便签条目操作菜单"
        :style="{ left: `${rowMenu.left}px`, top: `${rowMenu.top}px` }"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <button type="button" role="menuitem" class="row-ctx-item" @click="handleMenuToggleRemark">
          <Icon name="edit" :size="12" />
          <span>{{ getMenuRemarkActionLabel(activeRowMenuItem) }}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="row-ctx-item"
          :disabled="activeRowMenuIndex <= 0"
          @click="handleMenuMove(-1)"
        >
          <span class="row-ctx-arrow" aria-hidden="true">↑</span>
          <span>上移</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="row-ctx-item"
          :disabled="activeRowMenuIndex < 0 || activeRowMenuIndex >= activeCategory.items.length - 1"
          @click="handleMenuMove(1)"
        >
          <span class="row-ctx-arrow" aria-hidden="true">↓</span>
          <span>下移</span>
        </button>
        <div class="row-ctx-sep" aria-hidden="true" />
        <button type="button" role="menuitem" class="row-ctx-item is-danger" @click="handleMenuRemove">
          <Icon name="trash" :size="12" />
          <span>删除</span>
        </button>
      </div>
      </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.wb,
.wb-main {
  display: contents;
}

.sticky-workspace {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
  color: var(--text);
}

.sticky-workspace.is-standalone {
  flex: 1 1 auto;
  height: 100%;
  padding: 8px 12px 12px;
  background: var(--pane-surface, var(--surface));
}

.sticky-workspace.reader-light {
  --surface: #fbfbfc;
  --pane-surface: #fbfbfc;
  --surface-2: #f1f5f9;
  --hover: rgba(15, 23, 42, 0.05);
  --text: #0f172a;
  --text-2: #475569;
  --text-3: #94a3b8;
  --line: rgba(15, 23, 42, 0.09);
  --line-strong: rgba(15, 23, 42, 0.18);
  --accent-weak: rgba(37, 99, 235, 0.1);
  background: var(--surface);
  color: var(--text);
}

.sticky-workspace.reader-dark {
  --surface: #141820;
  --pane-surface: #141820;
  --surface-2: #1c222d;
  --hover: rgba(255, 255, 255, 0.06);
  --text: #f1f5f9;
  --text-2: #94a3b8;
  --text-3: #64748b;
  --line: rgba(255, 255, 255, 0.08);
  --line-strong: rgba(255, 255, 255, 0.16);
  --accent-weak: rgba(96, 165, 250, 0.15);
  background: var(--surface);
  color: var(--text);
}

/* ---------- 精简两行低噪头部 ---------- */
.sticky-header {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 4px;
  border-bottom: 0;
}

.head-primary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
}

.cat-tabs {
  position: relative;
  isolation: isolate;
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
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.cat-tab:hover {
  background: var(--fill-1);
  color: var(--text);
}

.cat-tab.is-active { background: var(--accent-weak); color: var(--accent-ink, var(--accent)); font-weight: 600; border-color: transparent; box-shadow: none; }

.cat-badge {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  transition: color var(--dur-fast) var(--ease);
}

.cat-tab.is-active .cat-badge {
  color: inherit;
  opacity: 0.75;
}

.cat-add-form {
  flex: none;
}

.sticky-cat-input,
.sticky-rename-input {
  height: 24px;
  width: 108px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--accent);
  background: transparent;
  color: var(--text);
  font-size: 12px;
  outline: none;
  box-shadow: none;
}

.sticky-cat-input:focus,
.sticky-cat-input:focus-visible,
.sticky-rename-input:focus,
.sticky-rename-input:focus-visible {
  outline: none;
  box-shadow: none;
}

.sticky-rename-input {
  flex: 1;
  width: auto;
}

.head-controls {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.view-seg {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: var(--fill-1);
}

.seg-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 22px;
  padding: 0 10px;
  border-radius: 7px;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.seg-tab:hover {
  color: var(--text);
}

.seg-tab.is-active { background: var(--accent-weak); color: var(--accent-ink, var(--accent)); font-weight: 600; border-color: transparent; box-shadow: none; }

/* 流晶透镜就绪/滑行期：静态淡强调底交给 LiquidGlassLens（tint）接管，避免双层叠色 */
.view-seg[data-glass-ready] .seg-tab.is-active,
.view-seg[data-glass-moving] .seg-tab.is-active {
  background: transparent;
}

.seg-count {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.seg-tab.is-active .seg-count {
  color: inherit;
  opacity: 0.75;
}

.pin-action-btn {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.pin-action-btn:hover {
  background: var(--fill-2);
  color: var(--text);
}

.ghost-icon-btn {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.ghost-icon-btn:hover:not(:disabled) {
  background: var(--fill-2);
  color: var(--text);
}

.ghost-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.ghost-icon-btn.is-active { color: var(--accent-ink, var(--accent)); background: var(--accent-weak); }

.ghost-icon-btn.is-ok { color: var(--success, #16a34a); }

/* 次行：无外框发丝元信息 + 零边框轻量动作，与顶行和下方条目卡片左右严格对齐 */
.head-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
  padding: 0;
}

.meta-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
}

.meta-text {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-3);
  letter-spacing: 0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta-overdue-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning, #f59e0b);
}

.save-dot {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
  opacity: 0.75;
}

.meta-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ghost-text-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.ghost-text-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.ghost-text-btn:disabled {
  opacity: 0.56;
  cursor: default;
}

.ghost-text-btn.is-ok {
  color: var(--success, #16a34a);
}

.ghost-text-btn.is-accent {
  color: var(--accent);
  font-weight: 500;
}

.ghost-text-btn.is-accent:hover:not(:disabled) {
  background: var(--accent-weak);
  color: var(--accent);
}

/* ---------- 折叠辅助条（超期提示 / 周期设置 / 归档确认 / 内联重命名） ---------- */
.overdue-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: var(--r-chip, 6px);
  background: color-mix(in srgb, var(--warning, #f59e0b) 10%, transparent);
  font-size: 12px;
  color: var(--text-2);
}

.cycle-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 8px;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface-2) 68%, transparent);
  font-size: 12px;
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
  color: var(--text-3);
  font-weight: 500;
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
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.mode-pill:hover {
  background: var(--hover);
  color: var(--text);
}

.mode-pill.is-active { background: var(--accent-weak); color: var(--accent-ink, var(--accent)); font-weight: 600; border-color: transparent; box-shadow: none; }

.mini-select,
.mini-time,
.mini-input {
  height: 24px;
  padding: 0 4px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--pane-surface, var(--surface));
  color: var(--text);
  font-size: 11px;
  outline: none;
  box-shadow: none;
}

.mini-select:focus,
.mini-select:focus-visible,
.mini-time:focus,
.mini-time:focus-visible,
.mini-input:focus,
.mini-input:focus-visible {
  border-color: var(--accent);
  outline: none;
  box-shadow: none;
}

.mini-input {
  flex: 1;
  min-width: 72px;
}

.cycle-milestones {
  display: flex;
  flex-direction: column;
  gap: 4px;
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
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--fill-2);
  color: var(--text-2);
  font-size: 11px;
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

.sm-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid transparent;
  background: var(--fill-2);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.sm-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.sm-btn:disabled {
  opacity: 0.56;
  cursor: default;
}

.sm-btn.is-primary,
.sm-btn.is-accent {
  border-color: transparent;
  background: var(--accent-weak);
  color: var(--accent);
  font-weight: 600;
}

.sm-btn.is-primary:hover:not(:disabled),
.sm-btn.is-accent:hover:not(:disabled) {
  background: var(--accent);
  color: var(--accent-text, #fff);
}

.sm-btn.is-danger {
  border-color: transparent;
  color: var(--danger);
}

.sm-btn.is-danger:hover:not(:disabled) {
  background: var(--danger-weak, rgba(225, 29, 72, 0.12));
}

.tiny-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 11px;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.tiny-icon-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.tiny-icon-btn.is-active { color: var(--accent-ink, var(--accent)); background: var(--accent-weak); }

.tiny-icon-btn.is-danger:hover:not(:disabled) {
  color: var(--danger);
  background: var(--danger-weak, rgba(225, 29, 72, 0.12));
}

.tiny-icon-btn:disabled {
  opacity: 0.48;
  cursor: default;
}

.inline-bar,
.archive-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 8px;
  border-radius: var(--r-tile, 8px);
  border: 1px solid transparent;
  background: color-mix(in srgb, var(--surface-2) 68%, transparent);
}

.inline-bar {
  flex-direction: row;
  align-items: center;
}

.archive-title-input {
  width: 100%;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--pane-surface, var(--surface));
  color: var(--text);
  font-size: 12px;
  outline: none;
  box-shadow: none;
}

.archive-title-input:focus,
.archive-title-input:focus-visible {
  border-color: var(--accent);
  outline: none;
  box-shadow: none;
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
  gap: 4px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}

.archive-bar-btns {
  display: inline-flex;
  gap: 4px;
}

.banner-strip {
  padding: 4px 8px;
  border-radius: var(--r-chip, 6px);
  background: color-mix(in srgb, var(--surface-2) 70%, transparent);
  font-size: 11px;
  color: var(--text-2);
}

.banner-strip.is-error {
  background: var(--danger-weak, rgba(225, 29, 72, 0.12));
  color: var(--danger);
}

/* ---------- fill-1 底卡 + 无框条目流 ---------- */
.items-stage {
  flex: 1 1 auto;
  min-height: 176px;
  max-height: 310px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
  padding-right: 0;
}

.items-card {
  border-radius: 12px;
  background: var(--fill-1);
  padding: 4px;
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
}

.note-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  transition: background-color var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease);
}

.sticky-workspace.is-standalone .note-row {
  padding: 7px 6px;
}

.note-row:hover,
.note-row:focus-within,
.note-row.is-menu-open {
  background: var(--fill-1);
  border-radius: 8px;
}

.note-row.is-dragging {
  opacity: 0.48;
  background: var(--fill-2);
}

.note-row.is-drop-before {
  box-shadow: inset 0 2px 0 var(--accent);
}

.note-row.is-drop-after {
  box-shadow: inset 0 -2px 0 var(--accent);
}

.note-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

/* 左侧固定拖拽手柄位：窄宽度常驻占位，绝不挤压正文与勾选框 */
.drag-handle {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 14px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  opacity: 0.72;
  cursor: grab;
  touch-action: none;
  transition: opacity var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease);
}

.note-row:hover .drag-handle:not(:disabled),
.drag-handle:focus-visible:not(:disabled),
.drag-handle:hover:not(:disabled) {
  opacity: 0.85;
  color: var(--text-2);
}

.drag-handle:active:not(:disabled) {
  cursor: grabbing;
}

.drag-handle:disabled {
  opacity: 0.14;
  cursor: default;
}

.item-index {
  flex: none;
  width: 16px;
  min-width: 16px;
  padding-top: 3px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  color: var(--text-2);
  text-align: center;
  user-select: none;
}

.note-row.is-done .item-index {
  color: var(--text-3);
}

.note-line .item-check {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  margin: 2px 0 0;
  border: 1.5px solid var(--text-3);
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}
.note-line .item-check:hover { border-color: var(--text-2); }
.note-line .item-check:checked { background: var(--accent); border-color: var(--accent); }
.note-line .item-check:checked::after {
  content: '';
  width: 6px;
  height: 3px;
  margin-top: -2px;
  border-left: 1.5px solid var(--accent-text);
  border-bottom: 1.5px solid var(--accent-text);
  transform: rotate(-45deg);
}
.note-line .item-check:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.item-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  outline: none;
  box-shadow: none;
  padding: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: none;
  overflow-y: hidden;
}

.sticky-workspace.is-standalone .item-input {
  font-size: 13px;
}

.item-input:focus,
.item-input:focus-visible {
  border: none;
  outline: none;
  box-shadow: none;
}

.item-input::placeholder {
  color: var(--text-3);
  opacity: 0.92;
}

.note-row.is-done .item-input {
  text-decoration: line-through;
  color: var(--text-3);
}

/* 右侧固定克制 ⋯ 按钮：独立占宽不挤压正文，悬停或菜单展开时高亮 */
.row-more-btn {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  opacity: 0.78;
  cursor: pointer;
  transition: opacity var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.note-row:hover .row-more-btn,
.note-row:focus-within .row-more-btn,
.row-more-btn:hover,
.row-more-btn:focus-visible,
.row-more-btn.is-open {
  opacity: 1;
}

.row-more-btn:hover,
.row-more-btn.is-open {
  background: var(--hover);
  color: var(--text);
}

/* 轻量条目标记浮层菜单（8 主题高对比自适应） */
.row-ctx-menu {
  position: absolute;
  z-index: 40;
  min-width: 128px;
  width: max-content;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-radius: 10px;
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 10px 26px rgb(0 0 0 / 0.24), inset 0 1px 0 var(--island-top-sheen, transparent);
}

:root[data-theme='crystal'] .row-ctx-menu {
  background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(18px) saturate(165%);
  -webkit-backdrop-filter: blur(18px) saturate(165%);
}

:root[data-theme='crystal'] [data-crystal-backdrop-tone='dark'] .row-ctx-menu {
  background: rgba(24, 30, 42, 0.9);
}

.row-ctx-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.row-ctx-item:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.row-ctx-item:disabled {
  opacity: 0.42;
  cursor: default;
}

.row-ctx-item.is-danger:hover:not(:disabled) {
  background: var(--danger-weak, rgba(225, 29, 72, 0.12));
  color: var(--danger);
}

.row-ctx-arrow {
  display: inline-grid;
  place-items: center;
  width: 12px;
  font-size: 12px;
  line-height: 1;
}

.row-ctx-sep {
  height: 1px;
  margin: 2px 4px;
  background: var(--line);
}

.note-remark-row {
  padding-left: 64px;
  padding-right: 28px;
}

.remark-input {
  display: block;
  width: 100%;
  min-height: 20px;
  padding: 0;
  border: none;
  border-radius: 0;
  outline: none;
  box-shadow: none;
  background: transparent;
  color: var(--text-3);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  resize: none;
  overflow-y: hidden;
}

.remark-input:focus,
.remark-input:focus-visible {
  border: none;
  outline: none;
  box-shadow: none;
}

.remark-input::placeholder {
  color: var(--text-3);
  opacity: 0.92;
}

.addrow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 8px;
  color: var(--text-3);
}

.addrow svg {
  width: 13px;
  height: 13px;
}

.addin {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: none;
  box-shadow: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}

.addin:focus,
.addin:focus-visible {
  border: 0;
  outline: none;
  box-shadow: none;
}

.addin::placeholder {
  color: var(--text-3);
}

/* ---------- 历史归档浏览器 ---------- */
.history-stage {
  flex: 1 1 auto;
  min-height: 176px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
}

.history-search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-3);
  transition: border-color var(--dur-fast) var(--ease);
}

.history-search:focus-within {
  border-color: var(--accent);
}
/* light / dark / midnight：聚焦不出强调色实线，仅加 2px accent-weak 外环 */
:root[data-theme='light'] .history-search:focus-within,
:root[data-theme='dark'] .history-search:focus-within,
:root[data-theme='midnight'] .history-search:focus-within {
  border-color: var(--line);
  box-shadow: 0 0 0 2px var(--accent-weak);
}

.history-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  box-shadow: none;
  background: transparent;
  color: var(--text);
  font-size: 12px;
}

.history-search input:focus,
.history-search input:focus-visible {
  border: none;
  outline: none;
  box-shadow: none;
}

.archive-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  max-height: 268px;
}

.archive-card {
  border-bottom: 1px solid color-mix(in srgb, var(--line) 72%, transparent);
}

.archive-card:last-child {
  border-bottom: 0;
}

.archive-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 4px;
  border-radius: var(--r-chip, 6px);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease);
}

.archive-head:hover {
  background: var(--hover);
}

.archive-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.archive-meta strong {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.archive-meta span {
  font-size: 11px;
  color: var(--text-3);
}

.archive-ops {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  opacity: 0.72;
  transition: opacity var(--dur-fast) var(--ease);
}

.archive-head:hover .archive-ops {
  opacity: 1;
}

.archive-items {
  list-style: none;
  margin: 0 0 8px;
  padding: 4px 8px 4px 10px;
  border-left: 2px solid var(--line);
  margin-left: 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
}

/* 历史归档 & 只读归档统一两层纵向条目布局：第一行要点+状态/时间，第二行独立备注（最多 2 行，点击展开） */
.history-item-card {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 6px;
  border-radius: 6px;
  transition: background-color var(--dur-fast) var(--ease);
}

.history-item-card:hover {
  background: var(--fill-1);
}

.history-item-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.history-item-num {
  flex: none;
  min-width: 18px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  color: var(--text-3);
}

.history-item-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.history-item-card.is-readonly .history-item-title {
  font-size: 13px;
}

.history-item-title.is-done {
  text-decoration: line-through;
  color: var(--text-3);
  font-weight: 500;
}

.history-item-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.2;
}

.history-status-pill {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--fill-2);
  color: var(--text-2);
  font-size: 10px;
  font-weight: 500;
}

.history-time-text {
  color: var(--text-3);
  font-size: 11px;
}

.history-item-note {
  margin: 0;
  padding-left: 24px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-2);
  opacity: 0.86;
  overflow-wrap: anywhere;
  word-break: break-word;
  cursor: pointer;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}

.history-item-note:hover {
  opacity: 1;
}

.history-item-note:focus-visible {
  outline: 1.5px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}

.history-item-note.is-expanded {
  display: block;
  -webkit-line-clamp: unset;
  overflow: visible;
  white-space: pre-wrap;
}

.locked-archive-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line);
}

.locked-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.locked-meta strong {
  font-size: 13px;
  font-weight: 600;
}

.locked-meta span {
  font-size: 11px;
  color: var(--text-3);
}

.locked-ops {
  flex: none;
  display: inline-flex;
  gap: 4px;
}

.archive-readonly-list {
  flex: 1 1 auto;
  min-height: 0;
  list-style: none;
  margin: 0;
  padding: 4px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
}

.empty-msg {
  margin: 0;
  padding: 28px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
}

.tnum {
  font-variant-numeric: tabular-nums;
}
</style>
