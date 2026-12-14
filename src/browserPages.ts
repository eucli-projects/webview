export type BrowserPageIcon = {
  kind: string
  color?: string
  assetId?: string
}

export type BrowserPageInfo = {
  label: string
  name: string
  icon?: BrowserPageIcon | null
  rate?: number
}

export type BrowserPagesPayload = {
  pages?: BrowserPageInfo[]
  activeLabel?: string | null
}

export const BROWSER_PAGES_UPDATED_EVENT = 'browser:pages-updated'

/** 按拖拽起止标签重排页面列表；无变化或目标无效时返回 null。 */
export function reorderBrowserPages(
  pages: readonly BrowserPageInfo[],
  activeLabel: string,
  overLabel: string,
): BrowserPageInfo[] | null {
  if (pages.length < 2 || !activeLabel || !overLabel || activeLabel === overLabel) {
    return null
  }
  const fromIndex = pages.findIndex(page => page.label === activeLabel)
  const toIndex = pages.findIndex(page => page.label === overLabel)
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
    return null
  }
  const next = [...pages]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

/** 按当前顺序计算上一页/下一页循环目标标签。 */
export function adjacentBrowserPageLabel(
  pages: readonly BrowserPageInfo[],
  activeLabel: string | null,
  delta: number,
): string | null {
  if (pages.length < 2 || !activeLabel) return null
  const index = pages.findIndex(page => page.label === activeLabel)
  if (index < 0) return null
  const next = pages[(index + delta + pages.length) % pages.length]
  return next ? next.label : null
}
