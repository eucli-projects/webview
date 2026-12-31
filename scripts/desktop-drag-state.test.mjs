import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'

import { applyContainerItemDesktopExtraction } from '../src/collections/containerExtractDragState.ts'
import { desktopEntryKey } from '../src/collections/folder-grid/desktopEntries.ts'
import { DEFAULT_CONTAINER_ICON_LAYOUT, DEFAULT_DESKTOP_ICON_LAYOUT, createFolderGridMetrics } from '../src/collections/folder-grid/iconLayout.ts'
import { buildFolderGridLayoutMap, getFolderGridPixelRect } from '../src/collections/folder-grid/layout.ts'
import {
  CONTAINER_EXIT_HYSTERESIS_PX,
  advanceUnifiedDragState,
  applyHoverOpenTransition,
  createInitialUnifiedDragState,
  resolveUnifiedDragCommit,
} from '../src/collections/folder-grid/unifiedDragState.ts'

const desktopMetrics = createFolderGridMetrics(DEFAULT_DESKTOP_ICON_LAYOUT)
const containerMetrics = createFolderGridMetrics(DEFAULT_CONTAINER_ICON_LAYOUT)

function container(id, layout) {
  return {
    id,
    name: id,
    groupId: 'default',
    pageOrder: 0,
    layout,
    createdAt: '',
    updatedAt: '',
    createdAtMs: 1,
    updatedAtMs: 1,
  }
}

function collectionItem(id, extra = {}) {
  return {
    id,
    name: id,
    target: { kind: 'url', url: `https://${id}.example` },
    groupId: 'default',
    pageOrder: 0,
    createdAt: '',
    updatedAt: '',
    createdAtMs: 1,
    updatedAtMs: 1,
    ...extra,
  }
}

function collectionsDoc() {
  return {
    schemaVersion: 1,
    dataVersion: 1,
    groups: [{ id: 'default', name: '默认' }],
    items: [
      collectionItem('inside', { containerId: 'container-a', containerLayout: { x: 0, y: 0 } }),
      collectionItem('desktop', { layout: { x: 1, y: 0 } }),
    ],
    containers: [container('container-a', { x: 0, y: 0 })],
    desktop: { iconLayout: { rowGap: 0, columnGap: 0, iconScale: 0.75 } },
    updatedAt: '',
  }
}

function makeDesktopSurface(entries, columnCount = 4) {
  const items = entries.map(entry => ({ id: desktopEntryKey(entry.kind, entry.id), layout: entry.layout }))
  const baseLayouts = buildFolderGridLayoutMap(items, columnCount)
  const hoverEntries = new Map(entries.map(entry => [desktopEntryKey(entry.kind, entry.id), entry]))
  return {
    gridRect: { left: 0, top: 0, right: 800, bottom: 600 },
    viewportRect: { left: 0, top: 0, right: 800, bottom: 600 },
    columnCount,
    metrics: desktopMetrics,
    items,
    baseLayouts,
    hoverEntries,
  }
}

function makeContainerSurface(containerId, itemsList, columnCount = 4) {
  const items = itemsList.map(item => ({ id: item.id, layout: item.containerLayout }))
  const baseLayouts = buildFolderGridLayoutMap(items, columnCount)
  return {
    containerId,
    panelRect: { left: 100, top: 80, right: 700, bottom: 520 },
    gridRect: { left: 140, top: 120, right: 660, bottom: 480 },
    columnCount,
    metrics: containerMetrics,
    items,
    baseLayouts,
  }
}

function cellCenter(surface, layout) {
  const rect = getFolderGridPixelRect(layout, surface.metrics)
  return {
    clientX: surface.gridRect.left + rect.left + rect.width / 2,
    clientY: surface.gridRect.top + rect.top + rect.height / 2,
  }
}

describe('unified cross-surface drag semantics', () => {
  it('resolves Ctrl overlay container quick-drop, item merge, and empty-desktop cancel', () => {
    const folderA = container('container-a', { x: 0, y: 0 })
    const itemA = collectionItem('item-a', { layout: { x: 1, y: 0 } })
    const itemB = collectionItem('item-b', { layout: { x: 2, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'container-a', name: 'container-a', layout: { x: 0, y: 0 }, container: folderA },
      { kind: 'item', id: 'item-a', name: 'item-a', layout: { x: 1, y: 0 }, item: itemA },
      { kind: 'item', id: 'item-b', name: 'item-b', layout: { x: 2, y: 0 }, item: itemB },
    ])
    const source = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:item-a'),
      entryKey: 'item:item-a',
      originLayout: { x: 1, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(desktop, { x: 1, y: 0 }), true, desktop, null)

    const hoverFolder = advanceUnifiedDragState(start, {
      pointer: cellCenter(desktop, { x: 0, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    assert.deepEqual(resolveUnifiedDragCommit(hoverFolder.state, desktop, null), {
      kind: 'container-quick-drop',
      itemId: 'item-a',
      targetContainerId: 'container-a',
    })

    const hoverItem = advanceUnifiedDragState(start, {
      pointer: cellCenter(desktop, { x: 2, y: 0 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    assert.deepEqual(resolveUnifiedDragCommit(hoverItem.state, desktop, null), {
      kind: 'container-create-from-items',
      sourceItemId: 'item-a',
      targetItemId: 'item-b',
      layout: { x: 2, y: 0 },
    })

    const hoverEmpty = advanceUnifiedDragState(start, {
      pointer: cellCenter(desktop, { x: 3, y: 1 }),
      ctrlKey: true,
      desktopSurface: desktop,
      containerSurface: null,
    })
    assert.deepEqual(resolveUnifiedDragCommit(hoverEmpty.state, desktop, null), {
      kind: 'none',
      closeHoverContainer: false,
      restoreOriginContainerId: null,
    })
  })

  it('commits inside a hover-opened container even if Ctrl is released, and closes on >20px exit', () => {
    const folderA = container('container-a', { x: 1, y: 0 })
    const itemA = collectionItem('item-a', { layout: { x: 0, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'item', id: 'item-a', name: 'item-a', layout: { x: 0, y: 0 }, item: itemA },
      { kind: 'container', id: 'container-a', name: 'container-a', layout: { x: 1, y: 0 }, container: folderA },
    ])
    const containerSurface = makeContainerSurface('container-a', [])
    const source = {
      surface: 'desktop',
      entry: desktop.hoverEntries.get('item:item-a'),
      entryKey: 'item:item-a',
      originLayout: { x: 0, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(containerSurface, { x: 0, y: 0 }), true, desktop, null)
    const opened = applyHoverOpenTransition(start, 'container-a', cellCenter(containerSurface, { x: 0, y: 0 }), null, containerSurface)

    const insideNoCtrl = advanceUnifiedDragState(opened, {
      pointer: cellCenter(containerSurface, { x: 2, y: 0 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    assert.equal(insideNoCtrl.shouldCloseHoverContainer, false)
    assert.deepEqual(resolveUnifiedDragCommit(insideNoCtrl.state, desktop, containerSurface), {
      kind: 'container-place-items',
      containerId: 'container-a',
      movedItemId: 'item-a',
      placements: [{ id: 'item-a', layout: { x: 2, y: 0 } }],
    })

    const backOutside = advanceUnifiedDragState(insideNoCtrl.state, {
      pointer: { clientX: containerSurface.panelRect.left - (CONTAINER_EXIT_HYSTERESIS_PX + 2), clientY: 200 },
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    assert.equal(backOutside.shouldCloseHoverContainer, true)
    assert.equal(backOutside.state.activeSurface, 'desktop')
  })

  it('extracts an item from a container after >20px hysteresis with nearest-free displacement on desktop', () => {
    const folderA = container('container-a', { x: 0, y: 0 })
    const desktopItem = collectionItem('desktop-a', { layout: { x: 1, y: 0 } })
    const inside = collectionItem('inside', { containerId: 'container-a', containerLayout: { x: 0, y: 0 } })
    const desktop = makeDesktopSurface([
      { kind: 'container', id: 'container-a', name: 'container-a', layout: { x: 0, y: 0 }, container: folderA },
      { kind: 'item', id: 'desktop-a', name: 'desktop-a', layout: { x: 1, y: 0 }, item: desktopItem },
    ])
    const containerSurface = makeContainerSurface('container-a', [inside])
    const source = {
      surface: 'container',
      containerId: 'container-a',
      item: inside,
      originLayout: { x: 0, y: 0 },
    }
    const start = createInitialUnifiedDragState(source, { ratioX: 0.5, ratioY: 0.5 }, cellCenter(containerSurface, { x: 0, y: 0 }), false, desktop, containerSurface)

    const crossed = advanceUnifiedDragState(start, {
      pointer: { clientX: containerSurface.panelRect.left - (CONTAINER_EXIT_HYSTERESIS_PX + 5), clientY: 200 },
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface,
    })
    assert.equal(crossed.state.activeSurface, 'desktop')

    const extracted = advanceUnifiedDragState(crossed.state, {
      pointer: cellCenter(desktop, { x: 1, y: 0 }),
      ctrlKey: false,
      desktopSurface: desktop,
      containerSurface: null,
    })
    assert.equal(extracted.state.activeSurface, 'desktop')
    assert.deepEqual(resolveUnifiedDragCommit(extracted.state, desktop, null), {
      kind: 'desktop-extract-item',
      sourceContainerId: 'container-a',
      itemId: 'inside',
      patches: [
        { kind: 'item', id: 'inside', layout: { x: 1, y: 0 } },
        { kind: 'item', id: 'desktop-a', layout: { x: 2, y: 0 } },
      ],
    })
  })
})

describe('container extract workspace mutation', () => {
  it('applies desktop extraction without mutating unrelated container items', () => {
    const nextDoc = applyContainerItemDesktopExtraction(collectionsDoc(), 'container-a', 'inside', [
      { kind: 'item', id: 'inside', layout: { x: 2, y: 0 } },
      { kind: 'item', id: 'desktop', layout: { x: 3, y: 0 } },
      { kind: 'container', id: 'container-a', layout: { x: 0, y: 1 } },
    ])

    const moved = nextDoc.items.find(item => item.id === 'inside')
    const desktop = nextDoc.items.find(item => item.id === 'desktop')
    assert.equal(moved.containerId, undefined)
    assert.equal(moved.containerLayout, undefined)
    assert.deepEqual(moved.layout, { x: 2, y: 0 })
    assert.deepEqual(desktop.layout, { x: 3, y: 0 })
    assert.deepEqual(nextDoc.containers[0].layout, { x: 0, y: 1 })
  })

  it('rejects extraction patches for items that are still in a container', () => {
    assert.throws(() => applyContainerItemDesktopExtraction(collectionsDoc(), 'container-a', 'inside', [
      { kind: 'item', id: 'inside', layout: { x: 2, y: 0 } },
      { kind: 'item', id: 'missing', layout: { x: 3, y: 0 } },
    ]), /desktop entry not found/)
    assert.throws(() => applyContainerItemDesktopExtraction(collectionsDoc(), 'container-a', 'desktop', [
      { kind: 'item', id: 'desktop', layout: { x: 2, y: 0 } },
    ]), /item is not in container/)
  })
})
