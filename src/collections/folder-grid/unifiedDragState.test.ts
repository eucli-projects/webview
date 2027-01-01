import { describe, expect, it } from 'vitest'
import type { CollectionContainer, CollectionGridLayout, CollectionItem, DesktopGridEntry } from '../types'
import { desktopEntryKey } from './desktopEntries'
import {
  DEFAULT_CONTAINER_ICON_LAYOUT,
  DEFAULT_DESKTOP_ICON_LAYOUT,
  createFolderGridMetrics,
} from './iconLayout'
import { buildFolderGridLayoutMap, getFolderGridPixelRect } from './layout'
import {
  CONTAINER_EXIT_HYSTERESIS_PX,
  DRAG_ACTIVATION_DISTANCE_PX,
  advanceUnifiedDragState,
  applyHoverOpenTransition,
  computeEdgeAutoScrollDelta,
  computeGrabAnchor,
  computePortalCardPosition,
  createInitialUnifiedDragState,
  hasExceededDragThreshold,
  resolveUnifiedDragCommit,
  type ContainerSurfaceSnapshot,
  type DesktopSurfaceSnapshot,
  type UnifiedDragSource,
} from './unifiedDragState'

const desktopMetrics = createFolderGridMetrics(DEFAULT_DESKTOP_ICON_LAYOUT)
const containerMetrics = createFolderGridMetrics(DEFAULT_CONTAINER_ICON_LAYOUT)

function makeItem(id: string, opts?: { containerId?: string; layout?: CollectionGridLayout; containerLayout?: CollectionGridLayout }): CollectionItem {
  return {
    id,
    name: `Item ${id}`,
    target: { kind: 'url', url: `https://${id}.example` },
    groupId: 'default',
    pageOrder: 0,
    containerId: opts?.containerId,
    layout: opts?.layout,
    containerLayout: opts?.containerLayout,
    createdAt: '',
    updatedAt: '',
    createdAtMs: 1,
    updatedAtMs: 1,
  }
}

function makeContainer(id: string, layout?: CollectionGridLayout): CollectionContainer {
  return {
    id,
    name: `Folder ${id}`,
    groupId: 'default',
    pageOrder: 0,
    layout,
    createdAt: '',
    updatedAt: '',
    createdAtMs: 1,
    updatedAtMs: 1,
  }
}

function makeDesktopSurface(entries: DesktopGridEntry[], columnCount = 5): DesktopSurfaceSnapshot {
  const items = entries.map(entry => ({ id: desktopEntryKey(entry.kind, entry.id), layout: entry.layout }))
  const baseLayouts = buildFolderGridLayoutMap(items, columnCount)
  const hoverEntries = new Map(entries.map(entry => [desktopEntryKey(entry.kind, entry.id), entry]))
  return {
    gridRect: { left: 0, top: 0, right: 1000, bottom: 800 },
    viewportRect: { left: 0, top: 0, right: 1000, bottom: 800 },
    columnCount,
    metrics: desktopMetrics,
    items,
    baseLayouts,
    hoverEntries,
  }
}

function makeContainerSurface(containerId: string, itemsList: CollectionItem[], columnCount = 4): ContainerSurfaceSnapshot {
  const items = itemsList.map(item => ({ id: item.id, layout: item.containerLayout }))
  const baseLayouts = buildFolderGridLayoutMap(items, columnCount)
  return {
    containerId,
    panelRect: { left: 120, top: 100, right: 880, bottom: 640 },
    gridRect: { left: 160, top: 140, right: 840, bottom: 600 },
    columnCount,
    metrics: containerMetrics,
    items,
    baseLayouts,
  }
}

function cellCenter(surface: { gridRect: { left: number; top: number }; metrics: typeof desktopMetrics }, layout: CollectionGridLayout) {
  const rect = getFolderGridPixelRect(layout, surface.metrics)
  return {
    clientX: surface.gridRect.left + rect.left + rect.width / 2,
    clientY: surface.gridRect.top + rect.top + rect.height / 2,
  }
}

describe('unified drag state machine', () => {
  it('enforces drag activation threshold and proportional grab-anchor re-anchoring across scale morphs', () => {
    expect(hasExceededDragThreshold({ clientX: 100, clientY: 100 }, { clientX: 103, clientY: 104 })).toBe(false)
    expect(hasExceededDragThreshold({ clientX: 100, clientY: 100 }, { clientX: 100 + DRAG_ACTIVATION_DISTANCE_PX, clientY: 100 })).toBe(true)

    const anchor = computeGrabAnchor(
      { clientX: 100 + desktopMetrics.itemWidth * 0.3, clientY: 50 + desktopMetrics.itemHeight * 0.7 },
      { left: 100, top: 50, right: 100 + desktopMetrics.itemWidth, bottom: 50 + desktopMetrics.itemHeight },
    )
    expect(anchor.ratioX).toBeCloseTo(0.3, 5)
    expect(anchor.ratioY).toBeCloseTo(0.7, 5)

    // When morphing from 0.75x desktop card to 1.0x container card at pointer (400, 300),
    // the cursor stays at the exact same 30% / 70% relative offset inside the card!
    const pointer = { clientX: 400, clientY: 300 }
    const containerPos = computePortalCardPosition(pointer, anchor, containerMetrics)
    expect((pointer.clientX - containerPos.left) / containerMetrics.itemWidth).toBeCloseTo(0.3, 5)
    expect((pointer.clientY - containerPos.top) / containerMetrics.itemHeight).toBeCloseTo(0.7, 5)
  })

  it('desktop empty move & 1-to-1 swap commit exact minimal patches without disturbing neighbors', () => {
    const itemA = makeItem('a', { layout: { x: 0, y: 0 } })
    const itemB = makeItem('b', { layout: { x: 1, y: 0 } })
    const itemC = makeItem('c', { layout: { x: 2, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'item', id: 'a', name: itemA.name, layout: itemA.layout, item: itemA },
      { kind: 'item', id: 'b', name: itemB.name, layout: itemB.layout, item: itemB },
      { kind: 'item', id: 'c', name: itemC.name, layout: itemC.layout, item: itemC },
    ])
    const source: UnifiedDragSource = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:a')!,
      entryKey: 'item:a',
      originLayout: { x: 0, y: 0 },
    }
    const anchor = { ratioX: 0.5, ratioY: 0.5 }
    const initial = createInitialUnifiedDragState(source, anchor, cellCenter(desktop, { x: 0, y: 0 }), false, desktop, null)

    // Swap onto item B at (1, 0)
    const swapped = advanceUnifiedDragState(initial, {
      pointer: cellCenter(desktop, { x: 1, y: 0 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(swapped.state.intent).toEqual({
      kind: 'desktop-place',
      targetLayout: { x: 1, y: 0 },
      displacedEntryKey: 'item:b',
    })
    expect(swapped.state.desktopPreviewLayouts?.get('item:c')).toEqual({ x: 2, y: 0 })

    const swapCommit = resolveUnifiedDragCommit(swapped.state, desktop, null)
    expect(swapCommit).toEqual({
      kind: 'desktop-save-layouts',
      patches: [
        { kind: 'item', id: 'a', layout: { x: 1, y: 0 } },
        { kind: 'item', id: 'b', layout: { x: 0, y: 0 } },
      ],
    })

    // Empty cell (3, 1)
    const moved = advanceUnifiedDragState(swapped.state, {
      pointer: cellCenter(desktop, { x: 3, y: 1 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(moved.state.intent).toEqual({ kind: 'desktop-place', targetLayout: { x: 3, y: 1 } })
    expect(resolveUnifiedDragCommit(moved.state, desktop, null)).toEqual({
      kind: 'desktop-save-layouts',
      patches: [{ kind: 'item', id: 'a', layout: { x: 3, y: 1 } }],
    })
  })

  it('dragging a desktop folder icon stays in move/swap mode even when Ctrl is held', () => {
    const folder = makeContainer('f1', { x: 0, y: 0 })
    const itemB = makeItem('b', { layout: { x: 1, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'f1', name: folder.name, layout: folder.layout, container: folder },
      { kind: 'item', id: 'b', name: itemB.name, layout: itemB.layout, item: itemB },
    ])
    const source: UnifiedDragSource = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('container:f1')!,
      entryKey: 'container:f1',
      originLayout: { x: 0, y: 0 },
    }
    const state = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(desktop, { x: 0, y: 0 }), true, desktop, null)
    const step = advanceUnifiedDragState(state, {
      pointer: cellCenter(desktop, { x: 1, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(step.state.intent.kind).toBe('desktop-place')
    expect(step.hoverOpenCandidateId).toBeNull()
  })

  it('Ctrl overlay supports merge two items, quick-drop on folder icon, and cancel on empty desktop', () => {
    const folder = makeContainer('f1', { x: 0, y: 0 })
    const itemA = makeItem('a', { layout: { x: 1, y: 0 } })
    const itemB = makeItem('b', { layout: { x: 2, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'f1', name: folder.name, layout: folder.layout, container: folder },
      { kind: 'item', id: 'a', name: itemA.name, layout: itemA.layout, item: itemA },
      { kind: 'item', id: 'b', name: itemB.name, layout: itemB.layout, item: itemB },
    ])
    const source: UnifiedDragSource = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:a')!,
      entryKey: 'item:a',
      originLayout: { x: 1, y: 0 },
    }
    const initial = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(desktop, { x: 1, y: 0 }), true, desktop, null)

    // 1. Ctrl hover desktop item B -> merge
    const mergeStep = advanceUnifiedDragState(initial, {
      pointer: cellCenter(desktop, { x: 2, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(mergeStep.state.intent).toEqual({
      kind: 'desktop-merge-item',
      targetItemId: 'b',
      targetItemName: itemB.name,
      targetLayout: { x: 2, y: 0 },
    })
    expect(mergeStep.state.desktopPreviewLayouts).toBeNull()
    expect(resolveUnifiedDragCommit(mergeStep.state, desktop, null)).toEqual({
      kind: 'container-create-from-items',
      sourceItemId: 'a',
      targetItemId: 'b',
      layout: { x: 2, y: 0 },
    })

    // 2. Ctrl hover folder f1 -> quick drop + hoverOpenCandidateId
    const folderStep = advanceUnifiedDragState(initial, {
      pointer: cellCenter(desktop, { x: 0, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(folderStep.hoverOpenCandidateId).toBe('f1')
    expect(folderStep.state.intent.kind).toBe('desktop-hover-container')
    expect(resolveUnifiedDragCommit(folderStep.state, desktop, null)).toEqual({
      kind: 'container-quick-drop',
      itemId: 'a',
      targetContainerId: 'f1',
    })

    // 3. Ctrl over empty desktop -> cancels cleanly
    const emptyStep = advanceUnifiedDragState(initial, {
      pointer: cellCenter(desktop, { x: 4, y: 2 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(emptyStep.state.intent).toEqual({ kind: 'desktop-overlay-empty' })
    expect(resolveUnifiedDragCommit(emptyStep.state, desktop, null)).toEqual({
      kind: 'none',
      closeHoverContainer: false,
      restoreOriginContainerId: null,
    })
  })

  it('Ctrl dwell-open transitions to live container slot placement and commits cleanly even after releasing Ctrl inside panel', () => {
    const folder = makeContainer('f1', { x: 2, y: 1 })
    const itemA = makeItem('a', { layout: { x: 0, y: 0 } })
    const inside1 = makeItem('in1', { containerId: 'f1', containerLayout: { x: 0, y: 0 } })
    const inside2 = makeItem('in2', { containerId: 'f1', containerLayout: { x: 1, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'f1', name: folder.name, layout: folder.layout, container: folder },
      { kind: 'item', id: 'a', name: itemA.name, layout: itemA.layout, item: itemA },
    ])
    const containerSurface = makeContainerSurface('f1', [inside1, inside2])
    const source: UnifiedDragSource = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:a')!,
      entryKey: 'item:a',
      originLayout: { x: 0, y: 0 },
    }
    const anchor = { ratioX: 0.5, ratioY: 0.5 }
    const start = createInitialUnifiedDragState(source, anchor, cellCenter(desktop, { x: 2, y: 1 }), true, desktop, null)

    // Dwell completes -> folder opens
    const opened = applyHoverOpenTransition(start, 'f1', cellCenter(desktop, { x: 2, y: 1 }), null, containerSurface)
    expect(opened.activeSurface).toBe('container')
    expect(opened.hoverOpenedContainerId).toBe('f1')

    // User moves to slot (2, 1) inside folder AND RELEASES Ctrl!
    const targetPoint = cellCenter(containerSurface, { x: 2, y: 1 })
    const placed = advanceUnifiedDragState(opened, {
      pointer: targetPoint,
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    expect(placed.shouldCloseHoverContainer).toBe(false)
    expect(placed.state.activeSurface).toBe('container')
    expect(placed.state.intent).toEqual({
      kind: 'container-place',
      containerId: 'f1',
      targetLayout: { x: 2, y: 1 },
      displacedItemId: undefined,
    })

    const commit = resolveUnifiedDragCommit(placed.state, desktop, containerSurface)
    expect(commit.kind).toBe('container-place-items')
    if (commit.kind === 'container-place-items') {
      expect(commit.containerId).toBe('f1')
      expect(commit.movedItemId).toBe('a')
      expect(commit.placements).toContainEqual({ id: 'a', layout: { x: 2, y: 1 } })
      expect(commit.placements).toContainEqual({ id: 'in1', layout: { x: 0, y: 0 } })
      expect(commit.placements).toContainEqual({ id: 'in2', layout: { x: 1, y: 0 } })
    }
  })

  it('dragging back outside a hover-opened folder closes it only after exceeding 20px hysteresis', () => {
    const folder = makeContainer('f1', { x: 2, y: 1 })
    const itemA = makeItem('a', { layout: { x: 0, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'f1', name: folder.name, layout: folder.layout, container: folder },
      { kind: 'item', id: 'a', name: itemA.name, layout: itemA.layout, item: itemA },
    ])
    const containerSurface = makeContainerSurface('f1', [])
    const source: UnifiedDragSource = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:a')!,
      entryKey: 'item:a',
      originLayout: { x: 0, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(containerSurface, { x: 0, y: 0 }), true, desktop, null)
    const opened = applyHoverOpenTransition(start, 'f1', cellCenter(containerSurface, { x: 0, y: 0 }), null, containerSurface)

    // 10px outside left edge (<= 20px hysteresis) -> stays open!
    const nearEdge = advanceUnifiedDragState(opened, {
      pointer: { clientX: containerSurface.panelRect.left - 10, clientY: 300 },
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    expect(nearEdge.shouldCloseHoverContainer).toBe(false)
    expect(nearEdge.state.activeSurface).toBe('container')

    // 21px outside left edge (> 20px hysteresis) -> closes hover folder and returns to desktop!
    const beyondEdge = advanceUnifiedDragState(nearEdge.state, {
      pointer: { clientX: containerSurface.panelRect.left - (CONTAINER_EXIT_HYSTERESIS_PX + 1), clientY: 300 },
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    expect(beyondEdge.shouldCloseHoverContainer).toBe(true)
    expect(beyondEdge.state.activeSurface).toBe('desktop')
    expect(beyondEdge.state.hoverOpenedContainerId).toBeNull()
    expect(beyondEdge.state.intent.kind).toBe('desktop-place')
  })

  it('extracting from a folder respects 20px hysteresis and supports desktop placement, Ctrl folder drop, and Ctrl merge', () => {
    const folderA = makeContainer('fa', { x: 0, y: 0 })
    const folderB = makeContainer('fb', { x: 1, y: 0 })
    const desktopItem = makeItem('d1', { layout: { x: 2, y: 0 } })
    const inside1 = makeItem('in1', { containerId: 'fa', containerLayout: { x: 0, y: 0 } })
    const inside2 = makeItem('in2', { containerId: 'fa', containerLayout: { x: 1, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'fa', name: folderA.name, layout: folderA.layout, container: folderA },
      { kind: 'container', id: 'fb', name: folderB.name, layout: folderB.layout, container: folderB },
      { kind: 'item', id: 'd1', name: desktopItem.name, layout: desktopItem.layout, item: desktopItem },
    ])
    const containerA = makeContainerSurface('fa', [inside1, inside2])
    const source: UnifiedDragSource = {
      surface: 'container',
      containerId: 'fa',
      item: inside1,
      originLayout: { x: 0, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(containerA, { x: 0, y: 0 }), false, desktop, containerA)

    // Within 15px outside panel -> still inside folder!
    const stillInside = advanceUnifiedDragState(start, {
      pointer: { clientX: containerA.panelRect.left - 15, clientY: 250 },
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: containerA,
    })
    expect(stillInside.state.activeSurface).toBe('container')
    expect(stillInside.state.extractedFromContainerId).toBeNull()

    // >20px outside panel -> extracts onto desktop!
    const crossedBoundary = advanceUnifiedDragState(stillInside.state, {
      pointer: { clientX: containerA.panelRect.left - (CONTAINER_EXIT_HYSTERESIS_PX + 5), clientY: 250 },
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: containerA,
    })
    expect(crossedBoundary.state.activeSurface).toBe('desktop')
    expect(crossedBoundary.state.extractedFromContainerId).toBe('fa')

    // Now move onto desktop cell (2, 0) occupied by desktopItem (even though it's near where panel was!)
    const extracted = advanceUnifiedDragState(crossedBoundary.state, {
      pointer: cellCenter(desktop, { x: 2, y: 0 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(extracted.state.activeSurface).toBe('desktop')
    expect(extracted.state.extractedFromContainerId).toBe('fa')
    expect(extracted.state.intent).toEqual({
      kind: 'desktop-place',
      targetLayout: { x: 2, y: 0 },
      displacedEntryKey: 'item:d1',
    })
    const extractCommit = resolveUnifiedDragCommit(extracted.state, desktop, null)
    expect(extractCommit).toEqual({
      kind: 'desktop-extract-item',
      sourceContainerId: 'fa',
      itemId: 'in1',
      patches: [
        { kind: 'item', id: 'in1', layout: { x: 2, y: 0 } },
        { kind: 'item', id: 'd1', layout: { x: 3, y: 0 } },
      ],
    })

    // Extract + Ctrl hover folder B -> quick-drop into folder B
    const ctrlFolder = advanceUnifiedDragState(extracted.state, {
      pointer: cellCenter(desktop, { x: 1, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(resolveUnifiedDragCommit(ctrlFolder.state, desktop, null)).toEqual({
      kind: 'container-quick-drop',
      itemId: 'in1',
      targetContainerId: 'fb',
    })

    // Extract + Ctrl hover desktopItem -> merge into new folder
    const ctrlMerge = advanceUnifiedDragState(extracted.state, {
      pointer: cellCenter(desktop, { x: 2, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(resolveUnifiedDragCommit(ctrlMerge.state, desktop, null)).toEqual({
      kind: 'container-create-from-items',
      sourceItemId: 'in1',
      targetItemId: 'd1',
      layout: { x: 2, y: 0 },
    })

    // Extract + Ctrl empty desktop -> cancels and restores origin folder
    const ctrlEmpty = advanceUnifiedDragState(extracted.state, {
      pointer: cellCenter(desktop, { x: 4, y: 2 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(resolveUnifiedDragCommit(ctrlEmpty.state, desktop, null)).toEqual({
      kind: 'none',
      closeHoverContainer: false,
      restoreOriginContainerId: 'fa',
    })
  })

  it('computes gentle edge auto-scroll deltas only within top/bottom zones and respects scroll bounds', () => {
    const viewport = { left: 0, top: 100, right: 1000, bottom: 700 }
    expect(computeEdgeAutoScrollDelta(400, viewport, 200, 1000)).toBe(0)
    expect(computeEdgeAutoScrollDelta(110, viewport, 200, 1000)).toBeLessThan(0)
    expect(computeEdgeAutoScrollDelta(110, viewport, 0, 1000)).toBe(0)
    expect(computeEdgeAutoScrollDelta(690, viewport, 200, 1000)).toBeGreaterThan(0)
    expect(computeEdgeAutoScrollDelta(690, viewport, 1000, 1000)).toBe(0)
  })

  it('handles edge-of-screen hover-open gracefully until user enters panel or pulls away from both icon and panel', () => {
    const folder = makeContainer('f-edge', { x: 0, y: 0 })
    const itemA = makeItem('a', { layout: { x: 1, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'f-edge', name: folder.name, layout: folder.layout, container: folder },
      { kind: 'item', id: 'a', name: itemA.name, layout: itemA.layout, item: itemA },
    ])
    const containerSurface = makeContainerSurface('f-edge', [])
    const iconRect = { left: 20, top: 20, right: 110, bottom: 110 }
    const startPoint = { clientX: 60, clientY: 60 } // outside panelRect (left=120, top=100)
    const source: UnifiedDragSource = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:a')!,
      entryKey: 'item:a',
      originLayout: { x: 1, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, startPoint, true, desktop, null)
    const opened = applyHoverOpenTransition(start, 'f-edge', startPoint, iconRect, containerSurface)
    expect(opened.hasEnteredHoverOpenedPanel).toBe(false)

    // Still inside hover icon rect -> does NOT prematurely close!
    const stillOnIcon = advanceUnifiedDragState(opened, {
      pointer: { clientX: 70, clientY: 70 },
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface,
    })
    expect(stillOnIcon.shouldCloseHoverContainer).toBe(false)
    expect(stillOnIcon.state.activeSurface).toBe('container')

    // Enters panel -> flips hasEnteredHoverOpenedPanel = true
    const entered = advanceUnifiedDragState(stillOnIcon.state, {
      pointer: cellCenter(containerSurface, { x: 0, y: 0 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    expect(entered.state.hasEnteredHoverOpenedPanel).toBe(true)

    // Now moving back to the old edge icon (outside panel by >20px) closes it cleanly!
    const exited = advanceUnifiedDragState(entered.state, {
      pointer: startPoint,
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    expect(exited.shouldCloseHoverContainer).toBe(true)
    expect(exited.state.activeSurface).toBe('desktop')
  })

  it('commits cleanly via quick-drop if released right after hover-open before container grid mounts', () => {
    const folder = makeContainer('f1', { x: 0, y: 0 })
    const itemA = makeItem('a', { layout: { x: 1, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'f1', name: folder.name, layout: folder.layout, container: folder },
      { kind: 'item', id: 'a', name: itemA.name, layout: itemA.layout, item: itemA },
    ])
    const source: UnifiedDragSource = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:a')!,
      entryKey: 'item:a',
      originLayout: { x: 1, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(desktop, { x: 0, y: 0 }), true, desktop, null)
    const openedUnmounted = applyHoverOpenTransition(start, 'f1', cellCenter(desktop, { x: 0, y: 0 }), null, null)
    expect(resolveUnifiedDragCommit(openedUnmounted, desktop, null)).toEqual({
      kind: 'container-quick-drop',
      itemId: 'a',
      targetContainerId: 'f1',
    })
  })

  it('performs internal container 1-to-1 swap with movedItemId=null and zero neighbor shift', () => {
    const inside1 = makeItem('in1', { containerId: 'fa', containerLayout: { x: 0, y: 0 } })
    const inside2 = makeItem('in2', { containerId: 'fa', containerLayout: { x: 1, y: 0 } })
    const inside3 = makeItem('in3', { containerId: 'fa', containerLayout: { x: 2, y: 0 } })
    const containerA = makeContainerSurface('fa', [inside1, inside2, inside3])
    const source: UnifiedDragSource = {
      surface: 'container',
      containerId: 'fa',
      item: inside1,
      originLayout: { x: 0, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(containerA, { x: 0, y: 0 }), false, null, containerA)
    const swapped = advanceUnifiedDragState(start, {
      pointer: cellCenter(containerA, { x: 1, y: 0 }),
      ctrlKey: false,
      desktopSurface: null,
      containerSurface: containerA,
    })
    expect(swapped.state.containerPreviewLayouts?.get('in3')).toEqual({ x: 2, y: 0 })
    expect(resolveUnifiedDragCommit(swapped.state, null, containerA)).toEqual({
      kind: 'container-place-items',
      containerId: 'fa',
      movedItemId: null,
      placements: [
        { id: 'in1', layout: { x: 1, y: 0 } },
        { id: 'in2', layout: { x: 0, y: 0 } },
      ],
    })
  })

  it('supports extract -> Ctrl dwell-open another folder -> exact slot drop inside target folder', () => {
    const folderA = makeContainer('fa', { x: 0, y: 0 })
    const folderB = makeContainer('fb', { x: 1, y: 0 })
    const insideA = makeItem('inA', { containerId: 'fa', containerLayout: { x: 0, y: 0 } })
    const insideB = makeItem('inB', { containerId: 'fb', containerLayout: { x: 0, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'fa', name: folderA.name, layout: folderA.layout, container: folderA },
      { kind: 'container', id: 'fb', name: folderB.name, layout: folderB.layout, container: folderB },
    ])
    const containerA = makeContainerSurface('fa', [insideA])
    const containerB = makeContainerSurface('fb', [insideB])
    const source: UnifiedDragSource = {
      surface: 'container',
      containerId: 'fa',
      item: insideA,
      originLayout: { x: 0, y: 0 },
    }

    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(containerA, { x: 0, y: 0 }), false, desktop, containerA)
    const extracted = advanceUnifiedDragState(start, {
      pointer: { clientX: containerA.panelRect.left - (CONTAINER_EXIT_HYSTERESIS_PX + 10), clientY: 200 },
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: containerA,
    })
    const openedB = applyHoverOpenTransition(extracted.state, 'fb', cellCenter(containerB, { x: 2, y: 0 }), null, containerB)
    const placedB = advanceUnifiedDragState(openedB, {
      pointer: cellCenter(containerB, { x: 2, y: 0 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: containerB,
    })
    const commit = resolveUnifiedDragCommit(placedB.state, desktop, containerB)
    expect(commit.kind).toBe('container-place-items')
    if (commit.kind === 'container-place-items') {
      expect(commit.containerId).toBe('fb')
      expect(commit.movedItemId).toBe('inA')
      expect(commit.placements).toContainEqual({ id: 'inA', layout: { x: 2, y: 0 } })
      expect(commit.placements).toContainEqual({ id: 'inB', layout: { x: 0, y: 0 } })
    }
  })

  it('restores origin container cleanly when Ctrl-dropping or hover-reentering the source container after extract', () => {
    const folderA = makeContainer('fa', { x: 0, y: 0 })
    const insideA = makeItem('inA', { containerId: 'fa', containerLayout: { x: 0, y: 0 } })
    const insideA2 = makeItem('inA2', { containerId: 'fa', containerLayout: { x: 1, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'fa', name: folderA.name, layout: folderA.layout, container: folderA },
    ])
    const containerA = makeContainerSurface('fa', [insideA, insideA2])
    const source: UnifiedDragSource = {
      surface: 'container',
      containerId: 'fa',
      item: insideA,
      originLayout: { x: 0, y: 0 },
    }

    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(containerA, { x: 0, y: 0 }), false, desktop, containerA)
    const extracted = advanceUnifiedDragState(start, {
      pointer: { clientX: containerA.panelRect.left - (CONTAINER_EXIT_HYSTERESIS_PX + 10), clientY: 200 },
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: containerA,
    })

    // Ctrl-hover directly over origin folder icon -> releasing restores origin folder cleanly
    const hoverOrigin = advanceUnifiedDragState(extracted.state, {
      pointer: cellCenter(desktop, { x: 0, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    expect(resolveUnifiedDragCommit(hoverOrigin.state, desktop, null)).toEqual({
      kind: 'none',
      closeHoverContainer: false,
      restoreOriginContainerId: 'fa',
    })

    // Dwell re-opening origin folder clears extractedFromContainerId and commits as internal move
    const reopenedOrigin = applyHoverOpenTransition(hoverOrigin.state, 'fa', cellCenter(containerA, { x: 2, y: 0 }), null, containerA)
    expect(reopenedOrigin.extractedFromContainerId).toBeNull()
    const placedBack = advanceUnifiedDragState(reopenedOrigin, {
      pointer: cellCenter(containerA, { x: 2, y: 0 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: containerA,
    })
    expect(resolveUnifiedDragCommit(placedBack.state, desktop, containerA)).toEqual({
      kind: 'container-place-items',
      containerId: 'fa',
      movedItemId: null,
      placements: [{ id: 'inA', layout: { x: 2, y: 0 } }],
    })
  })
})
