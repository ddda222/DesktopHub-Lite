import type { HubApp } from '../../lib/desktop/types'
import { matchAppQuery } from '../../lib/pinyinMatch'

/** 跨分类检索时所需的最小分类项结构。 */
export interface AppSearchCategory {
  id: string
  name?: string
}

/** 跨分类应用检索命中条目及相关性排序信息。 */
export interface AppSearchHit {
  app: HubApp
  score: number
  index: number
}

/**
 * 跨全部未隐藏应用执行拼音、缩写、别名与路径相关性检索，绝不受当前分类过滤限制。
 * 得分相同时依次优先当前分类、名称更短（精确匹配体验更佳）及配置原序。
 */
export function searchAppsAcrossCategories(
  apps: ReadonlyArray<HubApp>,
  query: string,
  activeCategoryId: string
): AppSearchHit[] {
  const trimmed = query.trim()
  if (!trimmed) return []

  const hits: AppSearchHit[] = []
  let index = 0
  for (const app of apps) {
    if (app.hidden) {
      index++
      continue
    }
    const match = matchAppQuery(app, trimmed)
    if (match.matched) {
      hits.push({ app, score: match.score, index })
    }
    index++
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const aInActive = a.app.categoryId === activeCategoryId ? 1 : 0
    const bInActive = b.app.categoryId === activeCategoryId ? 1 : 0
    if (bInActive !== aInActive) return bInActive - aInActive
    const aLen = (a.app.name ?? '').length
    const bLen = (b.app.name ?? '').length
    if (aLen !== bLen) return aLen - bLen
    return a.index - b.index
  })

  return hits
}

/**
 * 根据跨分类检索结果解析分类条应当高亮或自动切换到的目标分类 ID。
 * 优先取最佳命中项所属有效具体分类；若首项为 all 或缺失分类，则回落至首个有效具名分类。
 */
export function resolveMatchedCategoryId(
  query: string,
  matches: ReadonlyArray<AppSearchHit>,
  categories: ReadonlyArray<AppSearchCategory>
): string | null {
  if (!query.trim() || !matches.length) return null
  const validIds = new Set(categories.map(cat => cat.id))
  for (const hit of matches) {
    const catId = hit.app.categoryId
    if (catId && catId !== 'all' && validIds.has(catId)) {
      return catId
    }
  }
  return null
}
