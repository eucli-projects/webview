import type { FolderGridLayout } from '../types'
import { FOLDER_GRID_MAX_COORD } from './constants'
import { DEFAULT_FOLDER_GRID_METRICS, type FolderGridMetrics } from './iconLayout'

export type FolderGridLayoutMap = Map<string, FolderGridLayout>
export type FolderGridLayoutPatch = { id: string; layout: FolderGridLayout }
export type FolderGridPixelRect = { left: number; top: number; width: number; height: number }
export type FolderGridLayoutSource = { id: string; layout?: FolderGridLayout }

export function getFolderGridColumnCount(containerWidth: number, metrics: FolderGridMetrics = DEFAULT_FOLDER_GRID_METRICS): number {
  const usableWidth = Math.max(metrics.itemWidth, Math.floor(containerWidth) - metrics.padding * 2)
  return Math.max(1, Math.floor((usableWidth + metrics.cellWidth - metrics.itemWidth) / metrics.cellWidth))
}

export function getFolderGridTrackWidth(columnCount: number, metrics: FolderGridMetrics = DEFAULT_FOLDER_GRID_METRICS): number {
  const columns = Math.max(1, Math.floor(columnCount))
  return metrics.padding * 2 + columns * metrics.itemWidth + Math.max(0, columns - 1) * metrics.columnGap
}

export function normalizeFolderGridLayout(layout: Partial<FolderGridLayout> | null | undefined, columnCount: number): FolderGridLayout {
  const columns = Math.max(1, Math.floor(columnCount))
  const rawX = Number(layout?.x ?? 0)
  const rawY = Number(layout?.y ?? 0)
  const x = Number.isFinite(rawX) ? Math.max(0, Math.min(columns - 1, Math.floor(rawX))) : 0
  const y = Number.isFinite(rawY) ? Math.max(0, Math.min(FOLDER_GRID_MAX_COORD, Math.floor(rawY))) : 0
  return { x, y }
}

export function folderGridLayoutEquals(a: FolderGridLayout | undefined, b: FolderGridLayout | undefined): boolean {
  return Boolean(a && b && a.x === b.x && a.y === b.y)
}

export function folderGridSlot(layout: FolderGridLayout, columnCount: number): number {
  return layout.y * Math.max(1, Math.floor(columnCount)) + layout.x
}

export function folderGridLayoutFromSlot(slot: number, columnCount: number): FolderGridLayout {
  const columns = Math.max(1, Math.floor(columnCount))
  const safeSlot = Math.max(0, Math.floor(slot))
  return { x: safeSlot % columns, y: Math.floor(safeSlot / columns) }
}

function firstFreeLayout(occupiedSlots: ReadonlySet<number>, startSlot: number, columnCount: number): FolderGridLayout {
  const columns = Math.max(1, Math.floor(columnCount))
  const maxSlot = (FOLDER_GRID_MAX_COORD + 1) * columns - 1
  let slot = Math.max(0, Math.min(maxSlot, Math.floor(startSlot)))
  while (occupiedSlots.has(slot) && slot < maxSlot) slot += 1
  if (!occupiedSlots.has(slot)) return folderGridLayoutFromSlot(slot, columns)
  for (let probe = 0; probe < slot; probe += 1) {
    if (!occupiedSlots.has(probe)) return folderGridLayoutFromSlot(probe, columns)
  }
  return folderGridLayoutFromSlot(slot, columns)
}

/**
 * Deterministic nearest-free cell search around `targetLayout`:
 * expands by Manhattan distance, preferring tighter 8-neighbor ring cells
 * (smaller Chebyshev distance) and then reading order (y asc, x asc).
 */
export function findNearestFreeLayout(
  occupiedSlots: ReadonlySet<number>,
  targetLayout: FolderGridLayout,
  columnCount: number,
): FolderGridLayout {
  const columns = Math.max(1, Math.floor(columnCount))
  const target = normalizeFolderGridLayout(targetLayout, columns)
  if (!occupiedSlots.has(folderGridSlot(target, columns))) return target

  const maxDistance = Math.min(FOLDER_GRID_MAX_COORD + columns, occupiedSlots.size + columns + 4)
  for (let distance = 1; distance <= maxDistance; distance += 1) {
    let best: { x: number; y: number; chebyshev: number } | null = null
    const minDx = Math.max(-distance, -target.x)
    const maxDx = Math.min(distance, columns - 1 - target.x)

    for (let dx = minDx; dx <= maxDx; dx += 1) {
      const absDy = distance - Math.abs(dx)
      const x = target.x + dx
      const chebyshev = Math.max(Math.abs(dx), absDy)
      const candidateYs = absDy === 0 ? [target.y] : [target.y - absDy, target.y + absDy]

      for (const y of candidateYs) {
        if (y < 0 || y > FOLDER_GRID_MAX_COORD) continue
        if (occupiedSlots.has(y * columns + x)) continue
        if (
          !best ||
          chebyshev < best.chebyshev ||
          (chebyshev === best.chebyshev && (y < best.y || (y === best.y && x < best.x)))
        ) {
          best = { x, y, chebyshev }
        }
      }
    }

    if (best) return { x: best.x, y: best.y }
  }

  return firstFreeLayout(occupiedSlots, 0, columns)
}

export function buildFolderGridLayoutMap(items: FolderGridLayoutSource[], columnCount: number): FolderGridLayoutMap {
  const occupiedSlots = new Set<number>()
  const layoutMap: FolderGridLayoutMap = new Map()

  const persistedItems = items
    .map((item, index) => ({ item, index, layout: item.layout ? normalizeFolderGridLayout(item.layout, columnCount) : null }))
    .filter((entry): entry is { item: FolderGridLayoutSource; index: number; layout: FolderGridLayout } => Boolean(entry.layout))
    .sort((a, b) => folderGridSlot(a.layout, columnCount) - folderGridSlot(b.layout, columnCount) || a.index - b.index)

  for (const { item, layout: desired } of persistedItems) {
    const layout = firstFreeLayout(occupiedSlots, folderGridSlot(desired, columnCount), columnCount)
    layoutMap.set(item.id, layout)
    occupiedSlots.add(folderGridSlot(layout, columnCount))
  }

  items.forEach((item, index) => {
    if (layoutMap.has(item.id)) return
    const desired = folderGridLayoutFromSlot(index, columnCount)
    const layout = firstFreeLayout(occupiedSlots, folderGridSlot(desired, columnCount), columnCount)
    layoutMap.set(item.id, layout)
    occupiedSlots.add(folderGridSlot(layout, columnCount))
  })

  return layoutMap
}

/**
 * Free-grid single-slot placement & swap:
 * - Empty target cell: only `activeId` moves; zero other items move.
 * - Existing `activeId` -> occupied cell: exact 1-to-1 swap with occupant; zero neighbors shift.
 * - External `activeId` (no origin in `baseLayouts`) -> occupied cell: `activeId` takes the cell
 *   and only the single displaced occupant steps to `findNearestFreeLayout`.
 */
export function resolveFolderGridDragLayout(
  items: FolderGridLayoutSource[],
  baseLayouts: FolderGridLayoutMap,
  activeId: string,
  targetLayout: FolderGridLayout,
  columnCount: number,
): FolderGridLayoutMap {
  const columns = Math.max(1, Math.floor(columnCount))
  const activeTarget = normalizeFolderGridLayout(targetLayout, columns)
  const originRaw = baseLayouts.get(activeId)
  const originLayout = originRaw ? normalizeFolderGridLayout(originRaw, columns) : undefined

  const otherLayouts: FolderGridLayoutMap = new Map()
  const occupiedSlots = new Set<number>()
  const unplacedOthers: Array<{ id: string; desiredSlot: number }> = []

  items.forEach((item, index) => {
    if (item.id === activeId) return
    const base = baseLayouts.get(item.id)
    if (!base) {
      unplacedOthers.push({ id: item.id, desiredSlot: index })
      return
    }
    const normalized = normalizeFolderGridLayout(base, columns)
    const slot = folderGridSlot(normalized, columns)
    if (occupiedSlots.has(slot)) {
      unplacedOthers.push({ id: item.id, desiredSlot: slot })
      return
    }
    otherLayouts.set(item.id, normalized)
    occupiedSlots.add(slot)
  })

  for (const { id, desiredSlot } of unplacedOthers) {
    const layout = firstFreeLayout(occupiedSlots, desiredSlot, columns)
    otherLayouts.set(id, layout)
    occupiedSlots.add(folderGridSlot(layout, columns))
  }

  let occupantId: string | undefined
  for (const [id, layout] of otherLayouts) {
    if (folderGridLayoutEquals(layout, activeTarget)) {
      occupantId = id
      break
    }
  }

  const nextLayouts: FolderGridLayoutMap = new Map([[activeId, activeTarget]])
  for (const [id, layout] of otherLayouts) {
    nextLayouts.set(id, layout)
  }

  const activeTargetSlot = folderGridSlot(activeTarget, columns)
  occupiedSlots.add(activeTargetSlot)

  if (occupantId) {
    if (originLayout && !occupiedSlots.has(folderGridSlot(originLayout, columns))) {
      nextLayouts.set(occupantId, originLayout)
      occupiedSlots.add(folderGridSlot(originLayout, columns))
    } else {
      const displacedLayout = findNearestFreeLayout(occupiedSlots, activeTarget, columns)
      nextLayouts.set(occupantId, displacedLayout)
      occupiedSlots.add(folderGridSlot(displacedLayout, columns))
    }
  }

  return nextLayouts
}

export function getFolderGridPixelRect(layout: FolderGridLayout, metrics: FolderGridMetrics = DEFAULT_FOLDER_GRID_METRICS): FolderGridPixelRect {
  return {
    left: metrics.padding + layout.x * metrics.cellWidth,
    top: metrics.padding + layout.y * metrics.cellHeight,
    width: metrics.itemWidth,
    height: metrics.itemHeight,
  }
}

export function getFolderGridLayoutFromPixel(left: number, top: number, columnCount: number, metrics: FolderGridMetrics = DEFAULT_FOLDER_GRID_METRICS): FolderGridLayout {
  return normalizeFolderGridLayout({
    x: Math.round((left - metrics.padding) / metrics.cellWidth),
    y: Math.round((top - metrics.padding) / metrics.cellHeight),
  }, columnCount)
}

export function getFolderGridCanvasHeight(layouts: Iterable<FolderGridLayout>, metrics: FolderGridMetrics = DEFAULT_FOLDER_GRID_METRICS): number {
  let maxBottom = metrics.minHeight
  for (const layout of layouts) {
    const rect = getFolderGridPixelRect(layout, metrics)
    maxBottom = Math.max(maxBottom, rect.top + rect.height + metrics.padding)
  }
  return maxBottom
}

export function diffFolderGridLayouts(baseLayouts: FolderGridLayoutMap, nextLayouts: FolderGridLayoutMap): FolderGridLayoutPatch[] {
  const patches: FolderGridLayoutPatch[] = []
  for (const [id, nextLayout] of nextLayouts) {
    if (!folderGridLayoutEquals(baseLayouts.get(id), nextLayout)) patches.push({ id, layout: nextLayout })
  }
  return patches
}
