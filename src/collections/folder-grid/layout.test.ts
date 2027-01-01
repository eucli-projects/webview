import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONTAINER_ICON_LAYOUT,
  DEFAULT_DESKTOP_ICON_LAYOUT,
  createFolderGridMetrics,
} from './iconLayout'
import {
  buildFolderGridLayoutMap,
  diffFolderGridLayouts,
  findNearestFreeLayout,
  folderGridSlot,
  getFolderGridColumnCount,
  getFolderGridLayoutFromPixel,
  getFolderGridPixelRect,
  getFolderGridTrackWidth,
  resolveFolderGridDragLayout,
  type FolderGridLayoutSource,
} from './layout'

function source(id: string, x?: number, y?: number): FolderGridLayoutSource {
  return x == null || y == null ? { id } : { id, layout: { x, y } }
}

describe('free-grid layout engine', () => {
  it('moves only the dragged item when dropping onto an empty cell', () => {
    const items = [source('a', 0, 0), source('b', 1, 0), source('c', 2, 0), source('d', 0, 1)]
    const base = buildFolderGridLayoutMap(items, 5)

    const next = resolveFolderGridDragLayout(items, base, 'a', { x: 4, y: 2 }, 5)

    expect(next.get('a')).toEqual({ x: 4, y: 2 })
    expect(next.get('b')).toEqual({ x: 1, y: 0 })
    expect(next.get('c')).toEqual({ x: 2, y: 0 })
    expect(next.get('d')).toEqual({ x: 0, y: 1 })
    expect(diffFolderGridLayouts(base, next)).toEqual([{ id: 'a', layout: { x: 4, y: 2 } }])
  })

  it('performs an exact 1-to-1 swap with zero neighbor movement when dropping an existing item onto an occupied cell', () => {
    const items = [source('a', 0, 0), source('b', 1, 0), source('c', 2, 0), source('d', 3, 0)]
    const base = buildFolderGridLayoutMap(items, 5)

    const next = resolveFolderGridDragLayout(items, base, 'a', { x: 1, y: 0 }, 5)

    expect(next.get('a')).toEqual({ x: 1, y: 0 })
    expect(next.get('b')).toEqual({ x: 0, y: 0 })
    expect(next.get('c')).toEqual({ x: 2, y: 0 })
    expect(next.get('d')).toEqual({ x: 3, y: 0 })
    expect(diffFolderGridLayouts(base, next)).toEqual([
      { id: 'a', layout: { x: 1, y: 0 } },
      { id: 'b', layout: { x: 0, y: 0 } },
    ])
  })

  it('returns zero patches when dropping an item back onto its own cell', () => {
    const items = [source('a', 2, 1), source('b', 0, 0)]
    const base = buildFolderGridLayoutMap(items, 4)

    const next = resolveFolderGridDragLayout(items, base, 'a', { x: 2, y: 1 }, 4)

    expect(diffFolderGridLayouts(base, next)).toEqual([])
  })

  it('places an external item onto an empty cell without moving any existing items', () => {
    const baseItems = [source('a', 0, 0), source('b', 1, 0)]
    const base = buildFolderGridLayoutMap(baseItems, 4)
    const nextItems = [...baseItems, source('ext')]

    const next = resolveFolderGridDragLayout(nextItems, base, 'ext', { x: 3, y: 1 }, 4)

    expect(next.get('ext')).toEqual({ x: 3, y: 1 })
    expect(next.get('a')).toEqual({ x: 0, y: 0 })
    expect(next.get('b')).toEqual({ x: 1, y: 0 })
    expect(diffFolderGridLayouts(base, next)).toEqual([{ id: 'ext', layout: { x: 3, y: 1 } }])
  })

  it('displaces only the single occupant to the nearest free cell when dropping an external item onto an occupied cell', () => {
    const baseItems = [source('a', 0, 0), source('b', 1, 0), source('c', 2, 0), source('d', 3, 0)]
    const base = buildFolderGridLayoutMap(baseItems, 4)
    const nextItems = [...baseItems, source('ext')]

    const next = resolveFolderGridDragLayout(nextItems, base, 'ext', { x: 1, y: 0 }, 4)

    expect(next.get('ext')).toEqual({ x: 1, y: 0 })
    expect(next.get('b')).toEqual({ x: 1, y: 1 })
    // Neighbors a, c, d never shift!
    expect(next.get('a')).toEqual({ x: 0, y: 0 })
    expect(next.get('c')).toEqual({ x: 2, y: 0 })
    expect(next.get('d')).toEqual({ x: 3, y: 0 })
    expect(diffFolderGridLayouts(base, next)).toEqual([
      { id: 'ext', layout: { x: 1, y: 0 } },
      { id: 'b', layout: { x: 1, y: 1 } },
    ])
  })

  it('findNearestFreeLayout expands deterministically by Manhattan distance then ring/reading order', () => {
    const cols = 4
    // Target (1, 1) surrounded orthogonally: (0,1), (2,1), (1,0), (1,2) occupied -> nearest diagonal (0,0) wins over (3,1)
    const occupied = new Set<number>([
      folderGridSlot({ x: 1, y: 1 }, cols),
      folderGridSlot({ x: 0, y: 1 }, cols),
      folderGridSlot({ x: 2, y: 1 }, cols),
      folderGridSlot({ x: 1, y: 0 }, cols),
      folderGridSlot({ x: 1, y: 2 }, cols),
    ])
    expect(findNearestFreeLayout(occupied, { x: 1, y: 1 }, cols)).toEqual({ x: 0, y: 0 })

    // If (0,0), (2,0), (0,2), (2,2) are also occupied, next Manhattan-2 cell (3,1) is chosen
    occupied.add(folderGridSlot({ x: 0, y: 0 }, cols))
    occupied.add(folderGridSlot({ x: 2, y: 0 }, cols))
    occupied.add(folderGridSlot({ x: 0, y: 2 }, cols))
    occupied.add(folderGridSlot({ x: 2, y: 2 }, cols))
    expect(findNearestFreeLayout(occupied, { x: 1, y: 1 }, cols)).toEqual({ x: 3, y: 1 })
  })

  it('preserves exact pixel <-> grid cell mapping across container (1.0x) and desktop (0.75x) metrics', () => {
    const desktopMetrics = createFolderGridMetrics(DEFAULT_DESKTOP_ICON_LAYOUT)
    const containerMetrics = createFolderGridMetrics(DEFAULT_CONTAINER_ICON_LAYOUT)
    expect(containerMetrics.iconScale).toBe(1)
    expect(desktopMetrics.iconScale).toBe(0.75)
    expect(containerMetrics.cellWidth).toBeGreaterThan(desktopMetrics.cellWidth)

    const columns = getFolderGridColumnCount(1200, containerMetrics)
    const target = { x: 3, y: 2 }
    const containerRect = getFolderGridPixelRect(target, containerMetrics)

    // With container metrics -> exact match (3, 2)
    expect(getFolderGridLayoutFromPixel(containerRect.left, containerRect.top, columns, containerMetrics)).toEqual(target)
    // Regression guard: omitting metrics (using 0.75x default) would give a wrong cell!
    expect(getFolderGridLayoutFromPixel(containerRect.left, containerRect.top, columns, desktopMetrics)).not.toEqual(target)
  })

  it('computes exact grid track width so horizontal centering leaves less than half a cell per side', () => {
    const containerMetrics = createFolderGridMetrics(DEFAULT_CONTAINER_ICON_LAYOUT)
    for (const width of [640, 960, 1253, 1318, 1406, 1478]) {
      const columns = getFolderGridColumnCount(width, containerMetrics)
      const trackWidth = getFolderGridTrackWidth(columns, containerMetrics)
      expect(trackWidth).toBeLessThanOrEqual(width)
      expect(width - trackWidth).toBeLessThan(containerMetrics.cellWidth)
      expect((width - trackWidth) / 2).toBeLessThan(containerMetrics.cellWidth / 2)
    }
  })
})
