import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import ThemedSelect from '@/components/ThemedSelect'
import SystemAppPicker from './SystemAppPicker'
import { captureFlipSnapshot, playFlipSnapshot } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import type { HubApp } from '@/lib/desktop/types'
import {
  acceptDiscoveredApp,
  addAppByTarget,
  addAppFromPicker,
  auditApplications,
  deleteApp,
  dismissAllDiscoveredApps,
  dismissDiscoveredApp,
  ensureAppIconsHydrated,
  iconFor,
  importShortcuts,
  refreshDiscoveredApps,
  removeBrokenApplications,
  reorderVisibleApps,
  restoreDismissedApp,
  saveAppCategory,
  scanDiscoveredApps,
  setAppCategory,
  toggleAppHidden,
  updateApp,
  useActiveMotionPreset,
  useHubStore,
} from '@/store'

export interface AppManagementProps {
  onDirtyChange?: (value: boolean) => void
}

const INITIAL_RENDER_BATCH = 8
const RENDER_BATCH_STEP = 24

function isRealCategoryFilter(id: string | null): id is string {
  return id !== null && id !== '__hidden__' && id !== '__broken__'
}

function formatDiscoveredTime(ms: number): string {
  if (!ms) return '刚刚发现'
  const date = new Date(ms)
  const now = new Date()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  if (date.toDateString() === now.toDateString()) return `今天 ${hh}:${mm}`
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`
}

export default function AppManagement({ onDirtyChange }: AppManagementProps) {
  const apps = useHubStore((s) => s.apps)
  const rawCategories = useHubStore((s) => s.categories)
  const discovery = useHubStore((s) => s.discovery)
  const islandReducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const activeMotionPreset = useActiveMotionPreset()

  // 打开设置「应用与快捷键」时按需水合应用图标
  useEffect(() => {
    if (apps.length > 0) {
      void ensureAppIconsHydrated()
    }
  }, [apps.length])

  // null 代表「全部」，'__hidden__' 代表「仅看已隐藏应用」，'__broken__' 代表「仅看失效应用」，'all' 沿用未分类标记。
  const [filter, setFilter] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [hiddenPanelOpen, setHiddenPanelOpen] = useState(false)
  const [renderLimit, setRenderLimit] = useState(INITIAL_RENDER_BATCH)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)

  /* ---------- 新安装应用待分类引导（LG-01）与失效项一键清理（LG-04） ---------- */
  const [discoveryExpanded, setDiscoveryExpanded] = useState(true)
  const [showDismissed, setShowDismissed] = useState(false)
  const [discoveryChoices, setDiscoveryChoices] = useState<Record<string, string>>({})
  const [discoveryBusyTarget, setDiscoveryBusyTarget] = useState('')
  const [confirmCleanBroken, setConfirmCleanBroken] = useState(false)
  const [cleaningBroken, setCleaningBroken] = useState(false)

  const [selected, setSelected] = useState<string | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [failed, setFailed] = useState(false)
  const [adding, setAdding] = useState(false)
  const [showSystemApps, setShowSystemApps] = useState(false)
  const [managing, setManaging] = useState(false)
  const [linkName, setLinkName] = useState('')
  const [linkTarget, setLinkTarget] = useState('')
  const [newCategory, setNewCategory] = useState('')
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, string>>({})
  const [confirmCategory, setConfirmCategory] = useState<string | null>(null)
  const [confirmApp, setConfirmApp] = useState<string | null>(null)
  const [editId, setEditId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editTarget, setEditTarget] = useState('')

  const rootRef = useRef<HTMLDivElement | null>(null)
  const systemAppsTriggerRef = useRef<HTMLButtonElement | null>(null)
  const prevCategoriesRef = useRef(rawCategories)
  const pendingFlipRef = useRef<ReturnType<typeof captureFlipSnapshot>>(null)

  const categories = useMemo(
    () => rawCategories.filter((item) => item.id !== 'all'),
    [rawCategories],
  )

  const categoryKey = useCallback(
    (app: HubApp) => (categories.some((item) => item.id === app.categoryId) ? app.categoryId : 'all'),
    [categories],
  )

  const categoryName = useCallback(
    (id: string) => {
      if (id === '__hidden__') return '已隐藏应用'
      if (id === '__broken__') return '失效应用'
      return categories.find((item) => item.id === id)?.name ?? '未分类'
    },
    [categories],
  )

  const hiddenApps = useMemo(() => apps.filter((app) => Boolean(app.hidden)), [apps])
  const brokenApps = useMemo(() => apps.filter((app) => Boolean(app.broken)), [apps])

  const filters = useMemo(() => {
    // 单次遍历聚合各分类计数，避免 200+ 应用时对每个分类重复全量 filter
    const counts = new Map<string, number>()
    for (const app of apps) {
      const key = categoryKey(app)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [
      { id: null as string | null, name: '全部', count: apps.length },
      { id: 'all', name: '未分类', count: counts.get('all') ?? 0 },
      ...categories.map((cat) => ({
        ...cat,
        count: counts.get(cat.id) ?? 0,
      })),
      ...(hiddenApps.length ? [{ id: '__hidden__', name: '已隐藏应用', count: hiddenApps.length }] : []),
      ...(brokenApps.length ? [{ id: '__broken__', name: '失效应用', count: brokenApps.length }] : []),
    ]
  }, [apps, categories, categoryKey, hiddenApps.length, brokenApps.length])

  const filterName = filter === null ? '全部应用' : categoryName(filter)

  const activeCategoryId =
    filter === null || filter === '__hidden__' || filter === '__broken__' ? 'all' : filter

  const categorySelectOptions = useMemo(
    () => [
      { value: 'all', label: '未分类' },
      ...categories.map((cat) => ({ value: cat.id, label: cat.name })),
    ],
    [categories],
  )

  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return apps.filter((app) => {
      const matchFilter =
        filter === null
          ? true
          : filter === '__hidden__'
            ? Boolean(app.hidden)
            : filter === '__broken__'
              ? Boolean(app.broken)
              : categoryKey(app) === filter
      return (
        matchFilter &&
        (!term ||
          `${app.name}\n${app.target}\n${categoryName(categoryKey(app))}`
            .toLocaleLowerCase()
            .includes(term))
      )
    })
  }, [apps, filter, query, categoryKey, categoryName])

  const groups = useMemo(() => {
    // 单次遍历按分类桶聚合，避免 O(C×N) 重复 filter
    const buckets = new Map<string, HubApp[]>()
    for (const app of visible) {
      const key = categoryKey(app)
      const list = buckets.get(key)
      if (list) list.push(app)
      else buckets.set(key, [app])
    }
    return [...categories, { id: 'all', name: '未分类' }]
      .map((cat) => ({ ...cat, apps: buckets.get(cat.id) ?? [] }))
      .filter((group) => group.apps.length > 0)
  }, [categories, visible, categoryKey])

  // 切换筛选或搜索时重置渲染批次上限，避免一次性挂载 200+ 条 DOM 造成切页长帧
  useEffect(() => {
    setRenderLimit(INITIAL_RENDER_BATCH)
  }, [filter, query])

  const { renderedGroups, renderedCount } = useMemo(() => {
    let budget = renderLimit
    let count = 0
    const next: Array<{ id: string; name: string; apps: HubApp[]; total: number }> = []
    for (const group of groups) {
      if (budget <= 0) break
      const slice = group.apps.length <= budget ? group.apps : group.apps.slice(0, budget)
      next.push({ id: group.id, name: group.name, apps: slice, total: group.apps.length })
      budget -= slice.length
      count += slice.length
    }
    return { renderedGroups: next, renderedCount: count }
  }, [groups, renderLimit])

  const remainingCount = Math.max(0, visible.length - renderedCount)

  useEffect(() => {
    if (remainingCount <= 0) return
    const target = loadMoreRef.current
    if (!target || typeof IntersectionObserver === 'undefined') return
    // 以最近的可滚动容器（设置窗 .content.scroll-y）为观察根，避免以整窗视口为根时哨兵在首帧即命中
    // rootMargin 而一次补渲染 24 行，造成切入分区时出现 33ms+ 长帧。
    const scrollRoot = target.closest('.scroll-y')
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRenderLimit((prev) => prev + RENDER_BATCH_STEP)
        }
      },
      { root: scrollRoot, rootMargin: '120px' },
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [remainingCount, renderedCount])

  const groupIds = useCallback(
    (app: HubApp) => visible.filter((item) => categoryKey(item) === categoryKey(app)).map((item) => item.id),
    [visible, categoryKey],
  )

  const neighbor = useCallback(
    (app: HubApp, delta: number) => {
      const ids = groupIds(app)
      return ids[ids.indexOf(app.id) + delta]
    },
    [groupIds],
  )

  // 延迟发起发现/审计 IPC，避免切入「应用与快捷键」首帧立刻触发二次重渲染导致长帧
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshDiscoveredApps()
      void auditApplications()
    }, 150)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (hiddenApps.length === 0) {
      setHiddenPanelOpen(false)
      if (filter === '__hidden__') setFilter(null)
    }
  }, [hiddenApps.length, filter])

  useEffect(() => {
    if (brokenApps.length === 0 && filter === '__broken__') {
      setFilter(null)
    }
  }, [brokenApps.length, filter])

  useEffect(() => {
    setDiscoveryChoices((prev) => {
      const next = { ...prev }
      let changed = false
      for (const item of discovery.pending) {
        if (!next[item.target]) {
          const valid =
            item.suggestedCategoryId === 'all' ||
            categories.some((c) => c.id === item.suggestedCategoryId)
          next[item.target] = valid ? item.suggestedCategoryId : (categories[0]?.id ?? 'all')
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [discovery.pending, categories])

  useEffect(() => {
    if (!adding) setShowSystemApps(false)
  }, [adding])

  useEffect(() => {
    if (filter && isRealCategoryFilter(filter) && filter !== 'all' && !categories.some((cat) => cat.id === filter)) {
      setFilter(null)
    }
    const previous = prevCategoriesRef.current
    prevCategoriesRef.current = rawCategories
    setCategoryDrafts((prev) => {
      const next = { ...prev }
      for (const cat of categories) {
        const oldName = previous.find((old) => old.id === cat.id)?.name
        if (!(cat.id in next) || next[cat.id] === oldName) {
          next[cat.id] = cat.name
        }
      }
      return next
    })
  }, [categories, rawCategories, filter])

  useEffect(() => {
    if (selected && !visible.some((app) => app.id === selected)) {
      setSelected(null)
      setEditId(null)
    }
  }, [visible, selected])

  const draftPending = useMemo(
    () =>
      busy ||
      editId !== null ||
      Boolean(linkName || linkTarget || newCategory) ||
      categories.some((cat) => cat.id in categoryDrafts && categoryDrafts[cat.id] !== cat.name),
    [busy, editId, linkName, linkTarget, newCategory, categories, categoryDrafts],
  )

  useEffect(() => {
    onDirtyChange?.(draftPending)
  }, [draftPending, onDirtyChange])

  const appCategoryOrderSig = useMemo(
    () => apps.map((a) => `${a.id}:${a.categoryId}`).join('|'),
    [apps],
  )

  useEffect(() => {
    const snap = pendingFlipRef.current
    if (!snap) return
    pendingFlipRef.current = null
    playFlipSnapshot(snap, rootRef.current, '.managed-app', activeMotionPreset.pill, {
      stagger: 0.01,
      maxItems: 48,
    })
  }, [filter, query, appCategoryOrderSig, activeMotionPreset.pill])

  const notify = useCallback((ok: boolean, message: string) => {
    setFailed(!ok)
    setFeedback(ok ? message : '操作未保存，请查看错误提示后重试。')
  }, [])

  const action = useCallback(
    async (run: () => Promise<boolean>, message: string): Promise<boolean> => {
      if (busy) return false
      setBusy(true)
      setFeedback('正在保存…')
      setFailed(false)
      try {
        const ok = await run()
        notify(ok, message)
        return ok
      } catch (error) {
        setFailed(true)
        setFeedback(`操作失败：${String(error)}`)
        return false
      } finally {
        setBusy(false)
      }
    },
    [busy, notify],
  )

  function selectFilter(id: string | null): void {
    pendingFlipRef.current = captureFlipSnapshot(rootRef.current, '.managed-app', islandReducedMotion, 48)
    setFilter(id)
    setSelected(null)
    setEditId(null)
  }

  function closeSystemApps(): void {
    setShowSystemApps(false)
    requestAnimationFrame(() => systemAppsTriggerRef.current?.focus({ preventScroll: true }))
  }

  function systemAppsSaved(added: number, skipped: number): void {
    closeSystemApps()
    notify(true, `已导入 ${added} 个系统应用${skipped ? `，跳过 ${skipped} 个已添加项` : ''}`)
  }

  async function handleAcceptDiscovered(target: string, name: string): Promise<void> {
    if (discoveryBusyTarget) return
    setDiscoveryBusyTarget(target)
    try {
      const catId = discoveryChoices[target] || categories[0]?.id || 'all'
      await acceptDiscoveredApp(target, name, catId)
    } finally {
      setDiscoveryBusyTarget('')
    }
  }

  async function handleDismissDiscovered(target: string): Promise<void> {
    if (discoveryBusyTarget) return
    setDiscoveryBusyTarget(target)
    try {
      await dismissDiscoveredApp(target)
    } finally {
      setDiscoveryBusyTarget('')
    }
  }

  async function handleCleanBroken(): Promise<void> {
    if (cleaningBroken) return
    if (!confirmCleanBroken) {
      setConfirmCleanBroken(true)
      return
    }
    setConfirmCleanBroken(false)
    setCleaningBroken(true)
    try {
      const removed = await removeBrokenApplications()
      if (removed > 0) notify(true, `已清理 ${removed} 个失效应用`)
    } finally {
      setCleaningBroken(false)
    }
  }

  async function changeCategory(id: string, value: string): Promise<void> {
    pendingFlipRef.current = captureFlipSnapshot(rootRef.current, '.managed-app', islandReducedMotion, 48)
    const ok = await action(() => setAppCategory(id, value), `已移到「${categoryName(value)}」`)
    if (ok && selected === null) {
      requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('#app-search')?.focus())
    }
  }

  async function reorder(app: HubApp, target: string | undefined): Promise<void> {
    if (!target) return
    pendingFlipRef.current = captureFlipSnapshot(rootRef.current, '.managed-app', islandReducedMotion, 48)
    const ok = await action(() => reorderVisibleApps(groupIds(app), app.id, target), '组内顺序已更新')
    if (ok) {
      requestAnimationFrame(() =>
        rootRef.current?.querySelector<HTMLButtonElement>('.managed-app.selected .app-summary')?.focus({ preventScroll: true }),
      )
    }
  }

  function beginDrag(event: DragEvent<HTMLButtonElement>, app: HubApp): void {
    if (busy) {
      event.preventDefault()
      return
    }
    setDragged(app.id)
    event.dataTransfer?.setData('text/plain', app.id)
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  }

  function endDrag(): void {
    setDragged(null)
    setDropTarget(null)
  }

  function dropOnApp(app: HubApp): void {
    const from = apps.find((item) => item.id === dragged)
    if (from && categoryKey(from) === categoryKey(app)) {
      void reorder(from, app.id)
    } else if (from) {
      setFailed(false)
      setFeedback('跨分类移动请拖到上方分类按钮，或修改应用归属。')
    }
    endDrag()
  }

  function dropOnCategory(id: string | null): void {
    if (isRealCategoryFilter(id) && dragged) {
      void changeCategory(dragged, id)
    }
    endDrag()
  }

  async function pickApp(kind: 'file' | 'folder'): Promise<void> {
    if (busy) return
    const destination = activeCategoryId
    setBusy(true)
    try {
      const result = await addAppFromPicker(kind, destination)
      if (result.ok) {
        setAdding(false)
        notify(true, '应用已添加')
      }
    } finally {
      setBusy(false)
    }
  }

  async function importApps(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await importShortcuts(activeCategoryId)
    } finally {
      setBusy(false)
    }
  }

  async function addLink(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!/^https?:\/\//i.test(linkTarget.trim())) {
      setFailed(true)
      setFeedback('网址需以 https:// 或 http:// 开头。')
      return
    }
    const ok = await action(
      async () => (await addAppByTarget(linkTarget, activeCategoryId, linkName || undefined)).ok,
      '网址已添加',
    )
    if (ok) {
      setLinkName('')
      setLinkTarget('')
      setAdding(false)
    }
  }

  async function addCategory(event: FormEvent): Promise<void> {
    event.preventDefault()
    const name = newCategory.trim()
    if (!name) return
    if (await action(() => saveAppCategory(`c-${Date.now().toString(36)}`, name), '分类已添加')) {
      setNewCategory('')
    }
  }

  async function removeCategory(id: string): Promise<void> {
    if (confirmCategory !== id) {
      setConfirmCategory(id)
      return
    }
    if (await action(() => saveAppCategory(id, null), '分类已删除，应用已保留在「未分类」')) {
      setConfirmCategory(null)
    }
  }

  function selectApp(app: HubApp): void {
    const next = selected === app.id ? null : app.id
    setSelected(next)
    setEditId(null)
    setConfirmApp(null)
    if (next) {
      requestAnimationFrame(() =>
        rootRef.current?.querySelector('.app-inspector')?.scrollIntoView({ block: 'nearest' }),
      )
    }
  }

  function startEdit(app: HubApp): void {
    setEditId(app.id)
    setEditName(app.name)
    setEditTarget(app.target)
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('#app-edit-name')?.focus())
  }

  function finishEdit(): void {
    setEditId(null)
    requestAnimationFrame(() =>
      (
        rootRef.current?.querySelector<HTMLButtonElement>('.managed-app.selected .app-summary') ??
        rootRef.current?.querySelector<HTMLInputElement>('#app-search')
      )?.focus({ preventScroll: true }),
    )
  }

  async function submitEdit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!editId) return
    const id = editId
    const ok = await action(() => updateApp(id, { name: editName, target: editTarget }), '应用信息已保存')
    if (ok) finishEdit()
  }

  async function removeApp(id: string): Promise<void> {
    if (confirmApp !== id) {
      setConfirmApp(id)
      return
    }
    if (await action(() => deleteApp(id), '应用已移除，目标文件保留')) {
      setConfirmApp(null)
      setSelected(null)
      requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('#app-search')?.focus())
    }
  }

  const presenceTransition = islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition

  return (
    <div ref={rootRef} className="panel app-management pt-4 px-5 pb-6 flex flex-col gap-4">
      <header className="page-heading flex justify-between items-center gap-3">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">应用管理</div>
        <div className="heading-actions flex items-center gap-2 flex-wrap">
          <button
            className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
            type="button"
            disabled={busy || discovery.scanning}
            onClick={() => void scanDiscoveredApps(true)}
          >
            {discovery.scanning ? '检查中…' : '检查新装应用'}
          </button>
          <button
            className="btn btn-sm btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
            type="button"
            disabled={busy}
            aria-expanded={adding}
            aria-controls="add-app-options"
            onClick={() => setAdding((v) => !v)}
          >
            {adding ? '收起添加' : '＋ 添加应用'}
          </button>
        </div>
      </header>

      {/* 新安装应用待分类高亮引导卡片（仅增量新装，绝不倾倒系统预装） */}
      {(discovery.pending.length > 0 || discovery.dismissed.length > 0) && (
        <section
          className={`discovery-card lg-glass-card mt-4 mb-1 p-3 rounded-tile flex flex-col gap-2 ${discovery.pending.length > 0 ? 'has-pending border-[color-mix(in_srgb,var(--accent)_45%,var(--line-strong))] bg-[color-mix(in_srgb,var(--accent-weak)_45%,var(--surface-2))] shadow-[inset_3px_0_0_var(--accent)]' : 'border-line bg-surface-2'}`}
          aria-label="新安装应用待分类引导"
        >
          <div className="discovery-head flex items-center justify-between gap-2 flex-wrap">
            <div className="discovery-title inline-flex items-center gap-2 text-base">
              <span className="discovery-dot w-[7px] h-[7px] rounded-full shrink-0" aria-hidden="true" />
              {discovery.pending.length > 0 ? (
                <strong>发现 {discovery.pending.length} 个新安装的应用，选择分类一键加入</strong>
              ) : (
                <strong>暂无待分类的新安装应用</strong>
              )}
            </div>
            <div className="discovery-head-actions inline-flex items-center gap-1">
              {discovery.pending.length > 0 && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    disabled={discovery.scanning}
                    onClick={() => void dismissAllDiscoveredApps()}
                  >
                    全部忽略
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    onClick={() => setDiscoveryExpanded((v) => !v)}
                  >
                    {discoveryExpanded ? '折叠' : '展开'}
                  </button>
                </>
              )}
            </div>
          </div>

          {discovery.pending.length > 0 && discoveryExpanded && (
            <ul className="discovery-list list-none m-0 p-0 flex flex-col gap-1">
              {discovery.pending.map((item) => {
                const iconSrc = iconFor(item.target)
                return (
                  <li key={item.target} className="discovery-row flex items-center gap-2 p-2 rounded-tile border border-line bg-[var(--glass-chip-bg)] flex-wrap">
                    {iconSrc ? (
                      <img src={iconSrc} alt="" className="discovery-icon w-[26px] h-[26px] shrink-0 object-contain text-sm" />
                    ) : (
                      <span className="app-initials discovery-icon shrink-0 w-8 h-8 grid place-items-center bg-[var(--glass-chip-bg)] text-ink border border-line rounded-tile text-base w-[26px] h-[26px] object-contain text-sm" aria-hidden="true">
                        {item.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <div className="discovery-info flex-[1_1_130px] min-w-0 flex flex-col gap-px">
                      <span className="discovery-name text-base font-semibold truncate" title={item.name}>
                        {item.name}
                      </span>
                      <small className="discovery-meta text-xs text-ink-3" title={item.target}>
                        {formatDiscoveredTime(item.discoveredAtMs)}
                      </small>
                    </div>
                    <div className="discovery-select w-[118px] shrink-0">
                      <ThemedSelect
                        value={discoveryChoices[item.target] ?? 'all'}
                        options={categorySelectOptions}
                        size="sm"
                        disabled={discoveryBusyTarget === item.target}
                        ariaLabel={`为 ${item.name} 选择分类`}
                        onChange={(val) =>
                          setDiscoveryChoices((prev) => ({ ...prev, [item.target]: String(val) }))
                        }
                      />
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                      disabled={discoveryBusyTarget === item.target}
                      onClick={() => void handleAcceptDiscovered(item.target, item.name)}
                    >
                      加入分类
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                      disabled={discoveryBusyTarget === item.target}
                      onClick={() => void handleDismissDiscovered(item.target)}
                    >
                      忽略
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          {discovery.dismissed.length > 0 && (
            <div className="discovery-dismissed-wrap border-t border-dashed border-line pt-2 flex flex-col gap-1">
              <button
                type="button"
                className="dismissed-toggle self-start text-sm text-ink-2 p-1 rounded-chip border-0 bg-transparent cursor-pointer hover:text-ink hover:bg-[var(--hover)]"
                onClick={() => setShowDismissed((v) => !v)}
              >
                {showDismissed ? '收起' : '查看'}已忽略的新应用（{discovery.dismissed.length}）
              </button>
              {showDismissed && (
                <ul className="dismissed-list list-none m-0 p-0 flex flex-col gap-1">
                  {discovery.dismissed.map((item) => (
                    <li key={item.target} className="dismissed-row flex items-center justify-between gap-2 text-sm text-ink-2 py-1 px-1.5 rounded-chip bg-surface-2">
                      <span title={item.target}>{item.name}</span>
                      <button
                        type="button"
                        className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                        onClick={() => void restoreDismissedApp(item.target)}
                      >
                        恢复到待分类
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {hiddenApps.length > 0 && (filter === '__hidden__' || hiddenPanelOpen) && (
        <section className="hidden-apps-card lg-glass-card mt-3 mb-1 p-3 rounded-tile flex flex-col gap-2" aria-label="已隐藏应用管理">
          <div className="hidden-apps-head flex items-center justify-between gap-2 flex-wrap">
            <div className="hidden-apps-title flex flex-col gap-1 min-w-0">
              <strong>已隐藏 {hiddenApps.length} 个应用</strong>
            </div>
            <div className="hidden-apps-actions inline-flex items-center gap-1 flex-wrap">
              <button
                type="button"
                className={`btn btn-sm min-h-[26px] py-1 px-2 inline-flex items-center justify-center gap-1 shrink-0 text-sm border rounded-chip cursor-pointer transition-[background,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease)] ${filter === '__hidden__' ? 'is-active bg-accent-weak text-accent-ink font-semibold border-transparent' : 'font-medium text-ink border-line-strong bg-surface-2 hover:enabled:bg-[var(--hover)]'}`}
                aria-pressed={filter === '__hidden__'}
                onClick={() => selectFilter('__hidden__')}
              >
                仅看已隐藏
              </button>
              <button
                type="button"
                className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                aria-expanded={hiddenPanelOpen}
                aria-controls="hidden-apps-list"
                onClick={() => setHiddenPanelOpen((v) => !v)}
              >
                {hiddenPanelOpen ? '收起' : '展开查看'}
              </button>
            </div>
          </div>

          {hiddenPanelOpen && (
            <ul id="hidden-apps-list" className="hidden-apps-list list-none m-0 p-0 flex flex-col gap-1">
              {hiddenApps.map((app) => {
                const iconSrc = iconFor(app.target)
                return (
                  <li key={app.id} className="hidden-apps-row flex items-center gap-2 p-2 rounded-tile border border-line bg-[var(--glass-chip-bg)] flex-wrap">
                    {iconSrc ? (
                      <img src={iconSrc} alt="" className="hidden-apps-icon w-[26px] h-[26px] shrink-0 object-contain text-sm" draggable={false} />
                    ) : (
                      <span className="app-initials hidden-apps-icon shrink-0 w-8 h-8 grid place-items-center bg-[var(--glass-chip-bg)] text-ink border border-line rounded-tile text-base w-[26px] h-[26px] object-contain text-sm" aria-hidden="true">
                        {app.initials}
                      </span>
                    )}
                    <div className="hidden-apps-info flex-[1_1_140px] min-w-0 flex flex-col gap-px">
                      <span className="hidden-apps-name text-base font-semibold text-ink truncate" title={app.name}>
                        {app.name}
                      </span>
                      <small className="hidden-apps-meta text-xs text-ink-2 truncate">{categoryName(categoryKey(app))}</small>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                      disabled={busy}
                      onClick={() => void action(() => toggleAppHidden(app.id), `已恢复显示「${app.name}」`)}
                    >
                      恢复显示
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      <div className="app-tools flex items-end gap-3 mt-5 mb-4">
        <label className="field search-field flex flex-col gap-1 min-w-0 flex-1" htmlFor="app-search">
          <span className="field-label text-sm font-medium text-ink-2 break-words">搜索应用</span>
          <span className="search-control relative block">
            <Icon name="search" size={16} />
            <input
              id="app-search"
              value={query}
              onChange={(e) => {
                pendingFlipRef.current = captureFlipSnapshot(rootRef.current, '.managed-app', islandReducedMotion, 48)
                setQuery(e.target.value)
              }}
              className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
              type="search"
              placeholder="名称、目标或分类"
            />
            {query && (
              <button
                className="search-clear absolute right-[7px] top-1/2 -translate-y-1/2 grid place-items-center w-[22px] h-[22px] rounded-full border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-[var(--hover)] hover:text-ink"
                type="button"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </span>
        </label>
        <button
          className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
          type="button"
          aria-expanded={managing}
          aria-controls="category-manager"
          onClick={() => setManaging((v) => !v)}
        >
          管理分类
        </button>
      </div>

      <GsapPresence
        presentKey={adding ? 'add-app-options' : null}
        initial={islandReducedMotion ? false : { opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
        transition={presenceTransition}
      >
        {adding && (
          <section id="add-app-options" className="disclosure-body lg-glass-card p-3 my-2 rounded-card" aria-label="添加应用">
            <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">添加到「{categoryName(activeCategoryId)}」</p>
            <div className="actions flex flex-wrap items-center gap-2">
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" disabled={busy} onClick={() => void pickApp('file')}>
                选择文件
              </button>
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" disabled={busy} onClick={() => void pickApp('folder')}>
                选择文件夹
              </button>
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" disabled={busy} onClick={() => void importApps()}>
                导入桌面快捷方式
              </button>
              <button
                ref={systemAppsTriggerRef}
                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                type="button"
                aria-expanded={showSystemApps}
                aria-controls={showSystemApps ? 'system-app-picker' : undefined}
                disabled={busy}
                onClick={() => setShowSystemApps((v) => !v)}
              >
                导入系统应用
              </button>
            </div>
            <GsapPresence
              presentKey={showSystemApps ? 'system-apps' : null}
              initial={islandReducedMotion ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={presenceTransition}
            >
              {showSystemApps && (
                <div>
                  <SystemAppPicker
                    categoryId={activeCategoryId}
                    onSavingChange={setBusy}
                    onSaved={systemAppsSaved}
                    onClose={closeSystemApps}
                  />
                </div>
              )}
            </GsapPresence>
            <form className="link-form grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-end mt-4" onSubmit={(e) => void addLink(e)}>
              <label className="field flex flex-col gap-1 min-w-0">
                <span className="field-label text-sm font-medium text-ink-2 break-words">网址</span>
                <input
                  value={linkTarget}
                  onChange={(e) => setLinkTarget(e.target.value)}
                  className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                  type="url"
                  required
                  placeholder="https://example.com"
                />
              </label>
              <label className="field flex flex-col gap-1 min-w-0">
                <span className="field-label text-sm font-medium text-ink-2 break-words">显示名称（可选）</span>
                <input
                  value={linkName}
                  onChange={(e) => setLinkName(e.target.value)}
                  className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                />
              </label>
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="submit" disabled={busy || !linkTarget.trim()}>
                添加网址
              </button>
            </form>
          </section>
        )}
      </GsapPresence>

      <GsapPresence
        presentKey={managing ? 'category-manager' : null}
        initial={islandReducedMotion ? false : { opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
        transition={presenceTransition}
      >
        {managing && (
          <section id="category-manager" className="disclosure-body lg-glass-card p-3 my-2 rounded-card" aria-label="分类管理">
            <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">删除后应用移至「未分类」</p>
            {categories.map((cat) => (
              <div key={cat.id} className="category-editor flex items-end gap-2 mt-3 flex-wrap">
                <label className="field flex-1 flex flex-col gap-1 min-w-0">
                  <span className="field-label text-sm font-medium text-ink-2 break-words">分类名称 · {cat.name}</span>
                  <input
                    value={categoryDrafts[cat.id] ?? ''}
                    onChange={(e) =>
                      setCategoryDrafts((prev) => ({ ...prev, [cat.id]: e.target.value }))
                    }
                    className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                    maxLength={40}
                    aria-label={`${cat.name} 分类名称`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        const nextName = categoryDrafts[cat.id] ?? ''
                        if (busy || !nextName.trim() || nextName === cat.name) return
                        void action(() => saveAppCategory(cat.id, nextName), '分类名称已保存')
                      }
                    }}
                  />
                </label>
                <button
                  className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                  type="button"
                  disabled={busy || !categoryDrafts[cat.id]?.trim() || categoryDrafts[cat.id] === cat.name}
                  onClick={() =>
                    void action(() => saveAppCategory(cat.id, categoryDrafts[cat.id]), '分类名称已保存')
                  }
                >
                  保存
                </button>
                <button
                  className={`btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-sm font-medium border border-line-strong rounded-tile bg-surface-2 cursor-pointer transition-[background,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease)] ${confirmCategory === cat.id ? 'btn-danger text-danger hover:enabled:bg-danger-weak hover:enabled:border-transparent' : 'text-ink hover:enabled:bg-[var(--hover)]'}`}
                  type="button"
                  disabled={busy}
                  aria-label={`${confirmCategory === cat.id ? '确认删除' : '删除'}分类 ${cat.name}`}
                  onClick={() => void removeCategory(cat.id)}
                >
                  {confirmCategory === cat.id ? '确认删除' : '删除'}
                </button>
                {confirmCategory === cat.id && (
                  <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => setConfirmCategory(null)}>
                    取消
                  </button>
                )}
              </div>
            ))}
            <form className="category-editor flex items-end gap-2 mt-3 flex-wrap" onSubmit={(e) => void addCategory(e)}>
              <label className="field flex-1 flex flex-col gap-1 min-w-0">
                <span className="field-label text-sm font-medium text-ink-2 break-words">新分类名称</span>
                <input
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                  maxLength={40}
                />
              </label>
              <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="submit" disabled={busy || !newCategory.trim()}>
                添加分类
              </button>
            </form>
          </section>
        )}
      </GsapPresence>

      <div className="category-filters flex flex-wrap gap-2" role="group" aria-label="应用分类筛选">
        {filters.map((cat) => (
          <button
            key={cat.id ?? '__everything'}
            type="button"
            className={`category-filter flex items-center gap-1 max-w-full min-h-[28px] py-1 px-2.5 border rounded-full text-sm cursor-pointer transition-[background,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease)] ${filter === cat.id ? 'selected lg-chip-active' : 'border-line bg-[var(--glass-chip-bg)] text-ink-2 hover:bg-[var(--hover)] hover:text-ink'}${
              isRealCategoryFilter(cat.id) && dropTarget === `category:${cat.id}` ? ' drop-target outline-2 outline-dashed outline-accent' : ''
            }`}
            aria-pressed={filter === cat.id}
            title={cat.name}
            onClick={() => selectFilter(cat.id)}
            onDragOver={(e) => {
              e.preventDefault()
              if (isRealCategoryFilter(cat.id) && dragged) {
                setDropTarget(`category:${cat.id}`)
              }
            }}
            onDragLeave={() => setDropTarget(null)}
            onDrop={(e) => {
              e.preventDefault()
              dropOnCategory(cat.id)
            }}
          >
            <span>{cat.name}</span>
            <span className="count shrink-0 min-w-[20px] px-1 font-mono text-sm text-ink-3 tabular-nums">{cat.count}</span>
          </button>
        ))}
      </div>

      <div className="result-summary flex justify-between items-baseline flex-wrap gap-2 mt-5 mb-2">
        <p role="status">
          {filterName}
          <span>
            {' '}
            · {visible.length} 个{query.trim() ? '结果' : '应用'}
          </span>
        </p>
        <div className="summary-right inline-flex items-center gap-2 flex-wrap">
          {brokenApps.length > 0 && (
            <>
              <button
                type="button"
                className={`btn btn-sm btn-danger min-h-[26px] py-1 px-2 inline-flex items-center justify-center gap-1 shrink-0 text-sm font-medium border rounded-chip cursor-pointer text-danger transition-[background,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease)] ${confirmCleanBroken ? 'is-confirming bg-danger-weak border-transparent' : 'border-line-strong bg-surface-2 hover:enabled:bg-danger-weak hover:enabled:border-transparent'}`}
                disabled={cleaningBroken}
                onClick={() => void handleCleanBroken()}
              >
                {confirmCleanBroken
                  ? `确认清理 ${brokenApps.length} 个失效项`
                  : `一键清理失效项 (${brokenApps.length})`}
              </button>
              {confirmCleanBroken && (
                <button
                  type="button"
                  className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                  onClick={() => setConfirmCleanBroken(false)}
                >
                  取消
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {feedback && (
        <p className={`inline-feedback my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm break-words ${failed ? 'error text-danger' : 'text-ink-2'}`} role="status">
          {feedback}
        </p>
      )}

      {visible.length === 0 && (
        <div className="empty-state py-7 px-3 text-center border-t border-line" role="status">
          <strong>{query.trim() ? '没有匹配的应用' : '这个分类还没有应用'}</strong>
          <p>{query.trim() ? '试试其他名称、目标或分类。' : '添加应用，或将已有应用移到这里。'}</p>
          {query.trim() ? (
            <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => setQuery('')}>
              清空搜索
            </button>
          ) : (
            <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => setAdding(true)}>
              添加应用
            </button>
          )}
        </div>
      )}

      {renderedGroups.map((group) => (
        <section key={group.id} className="app-group mt-4 mb-6" aria-label={group.name}>
          <h4 className="app-group-heading m-0 mb-2 flex items-baseline gap-2 text-base text-ink-2 break-words">
            <span>{group.name}</span>
            <span className="count shrink-0 min-w-[20px] px-1 text-sm text-ink-3 tabular-nums">{group.total}</span>
          </h4>
          <ul className="managed-apps list-none p-0 m-0">
            {group.apps.map((app) => {
              const iconSrc = iconFor(app.target)
              const isSelected = selected === app.id
              return (
                <li key={app.id} className={`managed-app border-b border-line [content-visibility:auto] [contain-intrinsic-size:auto_60px]${isSelected ? ' selected bg-accent-weak rounded-tile' : ''}`}>
                  <button
                    type="button"
                    className={`app-summary flex items-center gap-3 py-3 px-2 min-h-[60px] w-full text-left border-0 bg-transparent rounded-tile cursor-pointer transition-[background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--hover)]${dropTarget === app.id ? ' drop-target outline-2 outline-dashed outline-ink -outline-offset-2' : ''}`}
                    draggable={!busy}
                    aria-expanded={isSelected}
                    aria-controls={`details-${app.id}`}
                    title={`${app.name} · ${categoryName(categoryKey(app))}`}
                    onClick={() => selectApp(app)}
                    onDragStart={(e) => beginDrag(e, app)}
                    onDragEnd={endDrag}
                    onDragOver={(e) => {
                      e.preventDefault()
                      if (dragged) setDropTarget(app.id)
                    }}
                    onDragLeave={() => setDropTarget(null)}
                    onDrop={(e) => {
                      e.preventDefault()
                      dropOnApp(app)
                    }}
                  >
                    {iconSrc ? (
                      <img src={iconSrc} alt="" draggable={false} loading="lazy" decoding="async" className="w-8 h-8 object-contain shrink-0 rounded-chip" />
                    ) : (
                      <span className="app-initials shrink-0 w-8 h-8 grid place-items-center bg-[var(--glass-chip-bg)] text-ink border border-line rounded-tile text-base" aria-hidden="true">
                        {app.initials}
                      </span>
                    )}
                    <span className="app-summary-text flex-1 min-w-0 grid gap-1">
                      <span className="app-row-top flex items-center justify-between gap-2 min-w-0">
                        <span className="managed-name text-base font-semibold text-ink truncate">{app.name}</span>
                        <span
                          className={`app-status shrink-0 font-mono text-xs tabular-nums py-px px-1 rounded-chip whitespace-nowrap ${app.broken ? 'is-broken text-danger bg-danger-weak' : app.hidden ? 'is-hidden text-ink-3 opacity-85 bg-[var(--glass-chip-bg)]' : 'text-ink-3 bg-[var(--glass-chip-bg)]'}`}
                        >
                          {app.broken ? '目标失效' : app.hidden ? '已隐藏' : '显示中'}
                        </span>
                      </span>
                      <span className="app-membership text-sm leading-[1.45] text-ink-2 truncate">
                        {categoryName(categoryKey(app))} · {app.target}
                      </span>
                    </span>
                    <Icon
                      name="chevron-down"
                      size={14}
                      className={`app-chevron shrink-0 text-ink-3 transition-transform duration-[var(--dur-fast)] ease-[var(--ease)]${isSelected ? ' flipped rotate-180' : ''}`}
                    />
                  </button>

                  {isSelected && (
                  <GsapPresence
                    presentKey={`details-${app.id}`}
                    initial={islandReducedMotion ? false : { opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={presenceTransition}
                  >
                    <div id={`details-${app.id}`} className="app-inspector px-3 pb-4">
                        {editId !== app.id ? (
                          <>
                            <p className="full-app-name m-0 mb-1 font-semibold break-words">{app.name}</p>
                            <p className="app-path m-0 mb-4 break-words text-ink-2 text-sm select-text">{app.target}</p>
                            <div className="field flex flex-col gap-1 min-w-0">
                              <span className="field-label text-sm font-medium text-ink-2 break-words">所属分类</span>
                              <ThemedSelect
                                value={categoryKey(app)}
                                options={categorySelectOptions}
                                disabled={busy}
                                ariaLabel="所属分类"
                                onChange={(val) => void changeCategory(app.id, String(val))}
                              />
                            </div>
                            <div className="actions app-actions flex flex-wrap items-center gap-2 my-3">
                              <button
                                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void action(
                                    () => toggleAppHidden(app.id),
                                    app.hidden ? '已恢复显示' : '应用已隐藏',
                                  )
                                }
                              >
                                {app.hidden ? '恢复显示' : '隐藏应用'}
                              </button>
                              <button
                                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                                type="button"
                                disabled={busy}
                                onClick={() => startEdit(app)}
                              >
                                编辑
                              </button>
                              <button
                                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                                type="button"
                                disabled={busy || !neighbor(app, -1)}
                                aria-label={`上移 ${app.name}`}
                                onClick={() => void reorder(app, neighbor(app, -1))}
                              >
                                上移
                              </button>
                              <button
                                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                                type="button"
                                disabled={busy || !neighbor(app, 1)}
                                aria-label={`下移 ${app.name}`}
                                onClick={() => void reorder(app, neighbor(app, 1))}
                              >
                                下移
                              </button>
                              <button
                                className="btn btn-danger min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-danger hover:enabled:!bg-danger-weak hover:enabled:!border-transparent hover:enabled:!text-danger"
                                type="button"
                                disabled={busy}
                                onClick={() => void removeApp(app.id)}
                              >
                                {confirmApp === app.id ? '确认移除应用' : '移除'}
                              </button>
                              {confirmApp === app.id && (
                                <button
                                  className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                                  type="button"
                                  onClick={() => setConfirmApp(null)}
                                >
                                  取消
                                </button>
                              )}
                            </div>
                            <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">移除不删原文件</p>
                          </>
                        ) : (
                          <form
                            className="app-edit-form grid gap-3"
                            onSubmit={(e) => void submitEdit(e)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.stopPropagation()
                                e.preventDefault()
                                finishEdit()
                              }
                            }}
                          >
                            <label className="field flex flex-col gap-1 min-w-0" htmlFor="app-edit-name">
                              <span className="field-label text-sm font-medium text-ink-2 break-words">显示名称</span>
                              <input
                                id="app-edit-name"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                                required
                              />
                            </label>
                            <label className="field flex flex-col gap-1 min-w-0">
                              <span className="field-label text-sm font-medium text-ink-2 break-words">目标 · 文件、文件夹或网址</span>
                              <input
                                value={editTarget}
                                onChange={(e) => setEditTarget(e.target.value)}
                                className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                                required
                              />
                            </label>
                            <div className="actions flex flex-wrap items-center gap-2">
                              <button
                                className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                                type="submit"
                                disabled={busy || !editName.trim() || !editTarget.trim()}
                              >
                                {busy ? '保存中…' : '保存修改'}
                              </button>
                              <button
                                type="button"
                                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                                disabled={busy}
                                onClick={finishEdit}
                              >
                                取消
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                  </GsapPresence>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      {remainingCount > 0 && (
        <div ref={loadMoreRef} className="flex justify-center py-3">
          <button
            type="button"
            className="btn min-h-[30px] py-1 px-4 inline-flex items-center justify-center gap-1 text-ink-2 text-sm font-medium border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] cursor-pointer transition-[background,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--hover)] hover:text-ink"
            onClick={() => setRenderLimit((prev) => prev + RENDER_BATCH_STEP)}
          >
            加载更多（剩余 {remainingCount} 个）
          </button>
        </div>
      )}
    </div>
  )
}
