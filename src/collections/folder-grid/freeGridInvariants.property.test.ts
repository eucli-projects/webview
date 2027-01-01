import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  DESKTOP_ICON_GAP_MAX,
  DESKTOP_ICON_GAP_MIN,
  DESKTOP_ICON_SCALE_MAX,
  DESKTOP_ICON_SCALE_MIN,
  createFolderGridMetrics,
} from './iconLayout'
import {
  buildFolderGridLayoutMap,
  diffFolderGridLayouts,
  folderGridLayoutEquals,
  folderGridSlot,
  getFolderGridLayoutFromPixel,
  getFolderGridPixelRect,
  resolveFolderGridDragLayout,
  type FolderGridLayoutSource,
} from './layout'
import { computeGrabAnchor, computePortalCardPosition } from './unifiedDragState'

const DEFAULT_SEED = 20261210
const NUM_RUNS = 100

function resolvePropertySeed(): number {
  const raw = process.env.PROPERTY_SEED
  if (raw === undefined) return DEFAULT_SEED
  const value = raw.trim()
  if (!value || !/^-?\d+$/.test(value)) throw new Error(`PROPERTY_SEED 必须是安全整数，收到：${JSON.stringify(raw)}`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`PROPERTY_SEED 必须是安全整数，收到：${JSON.stringify(raw)}`)
  return parsed
}

const PROPERTY_SEED = resolvePropertySeed()

function assertProperty<Ts>(property: fc.IProperty<Ts>): void {
  fc.assert(property, { seed: PROPERTY_SEED, numRuns: NUM_RUNS })
}

const gridScenarioArb = fc.record({
  columnCount: fc.integer({ min: 1, max: 10 }),
  itemCount: fc.integer({ min: 1, max: 20 }),
  coords: fc.array(fc.record({ x: fc.integer({ min: 0, max: 12 }), y: fc.integer({ min: 0, max: 8 }) }), {
    minLength: 20,
    maxLength: 20,
  }),
  ops: fc.array(
    fc.record({
      kind: fc.constantFrom('move-existing' as const, 'drop-external' as const),
      itemIndex: fc.integer({ min: 0, max: 30 }),
      targetX: fc.integer({ min: 0, max: 12 }),
      targetY: fc.integer({ min: 0, max: 10 }),
    }),
    { minLength: 1, maxLength: 12 },
  ),
})

describe('属性·自由网格单格交换与防重叠不变量', () => {
  it('任意连续同网格移动与外部落点操作后，所有条目始终满足双射且零重叠', () => {
    assertProperty(fc.property(gridScenarioArb, ({ columnCount, itemCount, coords, ops }) => {
      let items: FolderGridLayoutSource[] = Array.from({ length: itemCount }, (_, i) => ({
        id: `item-${i}`,
        layout: coords[i],
      }))
      let layouts = buildFolderGridLayoutMap(items, columnCount)
      let externalSeq = 0

      for (const op of ops) {
        if (op.kind === 'move-existing') {
          const active = items[op.itemIndex % items.length]
          const next = resolveFolderGridDragLayout(items, layouts, active.id, { x: op.targetX, y: op.targetY }, columnCount)

          expect(next.size).toBe(items.length)
          const usedSlots = new Set<number>()
          for (const item of items) {
            const cell = next.get(item.id)
            expect(cell).toBeDefined()
            expect(cell!.x).toBeGreaterThanOrEqual(0)
            expect(cell!.x).toBeLessThan(columnCount)
            expect(cell!.y).toBeGreaterThanOrEqual(0)
            const slot = folderGridSlot(cell!, columnCount)
            expect(usedSlots.has(slot)).toBe(false)
            usedSlots.add(slot)
          }
          layouts = next
        } else {
          const extId = `ext-${externalSeq++}`
          const nextItems = [...items, { id: extId }]
          const next = resolveFolderGridDragLayout(nextItems, layouts, extId, { x: op.targetX, y: op.targetY }, columnCount)

          expect(next.size).toBe(nextItems.length)
          const usedSlots = new Set<number>()
          for (const item of nextItems) {
            const cell = next.get(item.id)
            expect(cell).toBeDefined()
            expect(cell!.x).toBeGreaterThanOrEqual(0)
            expect(cell!.x).toBeLessThan(columnCount)
            expect(cell!.y).toBeGreaterThanOrEqual(0)
            const slot = folderGridSlot(cell!, columnCount)
            expect(usedSlots.has(slot)).toBe(false)
            usedSlots.add(slot)
          }
          items = nextItems
          layouts = next
        }
      }
      return true
    }))
  })

  it('同网格落空位仅移动自身、落占格仅 1 对 1 互换，绝不扰动任何无关邻居', () => {
    assertProperty(fc.property(
      fc.integer({ min: 1, max: 10 }),
      fc.integer({ min: 2, max: 20 }),
      fc.nat(),
      fc.integer({ min: 0, max: 12 }),
      fc.integer({ min: 0, max: 8 }),
      (columnCount, itemCount, activeSeed, rawTargetX, rawTargetY) => {
        const items: FolderGridLayoutSource[] = Array.from({ length: itemCount }, (_, i) => ({ id: `item-${i}` }))
        const base = buildFolderGridLayoutMap(items, columnCount)
        const activeId = items[activeSeed % items.length].id
        const target = { x: rawTargetX % columnCount, y: rawTargetY }
        const occupant = items.find(item => item.id !== activeId && folderGridLayoutEquals(base.get(item.id), target))

        const next = resolveFolderGridDragLayout(items, base, activeId, target, columnCount)
        const patches = diffFolderGridLayouts(base, next)

        expect(next.get(activeId)).toEqual(target)
        if (occupant) {
          expect(next.get(occupant.id)).toEqual(base.get(activeId))
          expect(patches.map(p => p.id).sort()).toEqual([activeId, occupant.id].sort())
        } else {
          for (const item of items) {
            if (item.id === activeId) continue
            expect(next.get(item.id)).toEqual(base.get(item.id))
          }
        }
        return true
      },
    ))
  })

  it('外部条目落入任意格最多只移动 1 个被占位条目，其余所有已有条目纹丝不动', () => {
    assertProperty(fc.property(
      fc.integer({ min: 1, max: 10 }),
      fc.integer({ min: 1, max: 20 }),
      fc.integer({ min: 0, max: 12 }),
      fc.integer({ min: 0, max: 8 }),
      (columnCount, itemCount, rawTargetX, rawTargetY) => {
        const items: FolderGridLayoutSource[] = Array.from({ length: itemCount }, (_, i) => ({ id: `item-${i}` }))
        const base = buildFolderGridLayoutMap(items, columnCount)
        const target = { x: rawTargetX % columnCount, y: rawTargetY }
        const occupant = items.find(item => folderGridLayoutEquals(base.get(item.id), target))
        const nextItems = [...items, { id: 'external' }]

        const next = resolveFolderGridDragLayout(nextItems, base, 'external', target, columnCount)
        expect(next.get('external')).toEqual(target)

        let movedExistingCount = 0
        for (const item of items) {
          if (!folderGridLayoutEquals(base.get(item.id), next.get(item.id))) {
            movedExistingCount += 1
            expect(item.id).toBe(occupant?.id)
          }
        }
        expect(movedExistingCount).toBe(occupant ? 1 : 0)
        return true
      },
    ))
  })

  it('任意合法缩放与间距配置下，网格坐标与像素矩形严格往返一致', () => {
    assertProperty(fc.property(
      fc.integer({ min: DESKTOP_ICON_GAP_MIN, max: DESKTOP_ICON_GAP_MAX }),
      fc.integer({ min: DESKTOP_ICON_GAP_MIN, max: DESKTOP_ICON_GAP_MAX }),
      fc.double({ min: DESKTOP_ICON_SCALE_MIN, max: DESKTOP_ICON_SCALE_MAX, noNaN: true }),
      fc.integer({ min: 1, max: 12 }),
      fc.integer({ min: 0, max: 30 }),
      fc.integer({ min: 0, max: 30 }),
      (rowGap, columnGap, iconScale, columnCount, rawX, rawY) => {
        const metrics = createFolderGridMetrics({ rowGap, columnGap, iconScale })
        const cell = { x: rawX % columnCount, y: rawY }
        const rect = getFolderGridPixelRect(cell, metrics)
        const roundTripped = getFolderGridLayoutFromPixel(rect.left, rect.top, columnCount, metrics)
        expect(roundTripped).toEqual(cell)
        return true
      },
    ))
  })

  it('跨表面尺寸变形时，按比例抓取锚点严格保持光标在图标上的相对落点不变', () => {
    assertProperty(fc.property(
      fc.double({ min: DESKTOP_ICON_SCALE_MIN, max: DESKTOP_ICON_SCALE_MAX, noNaN: true }),
      fc.double({ min: DESKTOP_ICON_SCALE_MIN, max: DESKTOP_ICON_SCALE_MAX, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.integer({ min: 0, max: 2000 }),
      fc.integer({ min: 0, max: 1200 }),
      (fromScale, toScale, rx, ry, clientX, clientY) => {
        const fromMetrics = createFolderGridMetrics({ rowGap: 0, columnGap: 0, iconScale: fromScale })
        const toMetrics = createFolderGridMetrics({ rowGap: 0, columnGap: 0, iconScale: toScale })
        const anchor = computeGrabAnchor(
          { clientX: 50 + fromMetrics.itemWidth * rx, clientY: 50 + fromMetrics.itemHeight * ry },
          { left: 50, top: 50, right: 50 + fromMetrics.itemWidth, bottom: 50 + fromMetrics.itemHeight },
        )
        const pos = computePortalCardPosition({ clientX, clientY }, anchor, toMetrics)
        expect((clientX - pos.left) / toMetrics.itemWidth).toBeCloseTo(rx, 6)
        expect((clientY - pos.top) / toMetrics.itemHeight).toBeCloseTo(ry, 6)
        return true
      },
    ))
  })
})
