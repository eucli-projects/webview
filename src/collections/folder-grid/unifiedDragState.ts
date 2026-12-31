import type { CollectionGridLayout, CollectionItem, DesktopGridEntry } from '../types'
import { desktopEntryKey, parseDesktopEntryKey, type DesktopGridLayoutPatch } from './desktopEntries'
import type { FolderGridMetrics } from './iconLayout'
import {
  diffFolderGridLayouts,
  folderGridLayoutEquals,
  getFolderGridLayoutFromPixel,
  getFolderGridPixelRect,
  resolveFolderGridDragLayout,
  type FolderGridLayoutMap,
  type FolderGridLayoutSource,
} from './layout'

export const DRAG_ACTIVATION_DISTANCE_PX = 6
export const CONTAINER_EXIT_HYSTERESIS_PX = 20
export const EDGE_SCROLL_ZONE_PX = 56
export const EDGE_SCROLL_MAX_STEP_PX = 18

export type DragSurface = 'desktop' | 'container'
export type DragPoint = { clientX: number; clientY: number }
export type DragRect = { left: number; right: number; top: number; bottom: number }
export type GrabAnchor = { ratioX: number; ratioY: number }

export type UnifiedDragSource =
  | {
      surface: 'desktop'
      entry: DesktopGridEntry
      entryKey: string
      originLayout: CollectionGridLayout
    }
  | {
      surface: 'container'
      containerId: string
      item: CollectionItem
      originLayout: CollectionGridLayout
    }

export type UnifiedDragIntent =
  | {
      kind: 'desktop-place'
      targetLayout: CollectionGridLayout
      displacedEntryKey?: string
    }
  | {
      kind: 'desktop-hover-container'
      containerId: string
      containerName: string
      targetLayout: CollectionGridLayout
    }
  | {
      kind: 'desktop-merge-item'
      targetItemId: string
      targetItemName: string
      targetLayout: CollectionGridLayout
    }
  | {
      kind: 'desktop-overlay-empty'
    }
  | {
      kind: 'container-place'
      containerId: string
      targetLayout: CollectionGridLayout
      displacedItemId?: string
    }

export type UnifiedDragState = {
  source: UnifiedDragSource
  grabAnchor: GrabAnchor
  activeSurface: DragSurface
  activeContainerId: string | null
  hoverOpenedContainerId: string | null
  hasEnteredHoverOpenedPanel: boolean
  hoverOpenedIconRect: DragRect | null
  extractedFromContainerId: string | null
  ctrlKey: boolean
  intent: UnifiedDragIntent
  desktopPreviewLayouts: FolderGridLayoutMap | null
  containerPreviewLayouts: FolderGridLayoutMap | null
}

export type DesktopSurfaceSnapshot = {
  gridRect: DragRect
  viewportRect: DragRect
  columnCount: number
  metrics: FolderGridMetrics
  items: FolderGridLayoutSource[]
  baseLayouts: FolderGridLayoutMap
  hoverEntries: ReadonlyMap<string, DesktopGridEntry>
}

export type ContainerSurfaceSnapshot = {
  containerId: string
  panelRect: DragRect
  gridRect: DragRect
  columnCount: number
  metrics: FolderGridMetrics
  items: FolderGridLayoutSource[]
  baseLayouts: FolderGridLayoutMap
}

export type UnifiedDragStepInput = {
  pointer: DragPoint
  ctrlKey: boolean
  desktopSurface: DesktopSurfaceSnapshot | null
  containerSurface: ContainerSurfaceSnapshot | null
}

export type UnifiedDragStepResult = {
  state: UnifiedDragState
  shouldCloseHoverContainer: boolean
  hoverOpenCandidateId: string | null
  hoverOpenIconRect: DragRect | null
}

export type UnifiedDragCommitAction =
  | { kind: 'none'; closeHoverContainer: boolean; restoreOriginContainerId: string | null }
  | { kind: 'desktop-save-layouts'; patches: DesktopGridLayoutPatch[] }
  | { kind: 'desktop-extract-item'; sourceContainerId: string; itemId: string; patches: DesktopGridLayoutPatch[] }
  | { kind: 'container-quick-drop'; itemId: string; targetContainerId: string }
  | { kind: 'container-create-from-items'; sourceItemId: string; targetItemId: string; layout: CollectionGridLayout }
  | { kind: 'container-place-items'; containerId: string; movedItemId: string | null; placements: { id: string; layout: CollectionGridLayout }[] }

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5
  return Math.max(0, Math.min(1, value))
}

export function computeGrabAnchor(pointer: DragPoint, tileRect: DragRect): GrabAnchor {
  const width = tileRect.right - tileRect.left
  const height = tileRect.bottom - tileRect.top
  return {
    ratioX: width > 0 ? clampUnit((pointer.clientX - tileRect.left) / width) : 0.5,
    ratioY: height > 0 ? clampUnit((pointer.clientY - tileRect.top) / height) : 0.5,
  }
}

export function computePortalCardPosition(pointer: DragPoint, grabAnchor: GrabAnchor, metrics: FolderGridMetrics): { left: number; top: number } {
  return {
    left: pointer.clientX - grabAnchor.ratioX * metrics.itemWidth,
    top: pointer.clientY - grabAnchor.ratioY * metrics.itemHeight,
  }
}

export function hasExceededDragThreshold(start: DragPoint, current: DragPoint, thresholdPx = DRAG_ACTIVATION_DISTANCE_PX): boolean {
  return Math.hypot(current.clientX - start.clientX, current.clientY - start.clientY) >= thresholdPx
}

export function isPointInsideRect(point: DragPoint, rect: DragRect): boolean {
  return point.clientX >= rect.left && point.clientX <= rect.right && point.clientY >= rect.top && point.clientY <= rect.bottom
}

export function isPointOutsideRectWithMargin(point: DragPoint, rect: DragRect, marginPx = CONTAINER_EXIT_HYSTERESIS_PX): boolean {
  return (
    point.clientX < rect.left - marginPx ||
    point.clientX > rect.right + marginPx ||
    point.clientY < rect.top - marginPx ||
    point.clientY > rect.bottom + marginPx
  )
}

export function computeEdgeAutoScrollDelta(
  clientY: number,
  viewportRect: DragRect,
  scrollTop: number,
  maxScrollTop: number,
): number {
  if (maxScrollTop <= 0) return 0
  const topThreshold = viewportRect.top + EDGE_SCROLL_ZONE_PX
  if (clientY < topThreshold && scrollTop > 0) {
    const ratio = clampUnit((topThreshold - clientY) / EDGE_SCROLL_ZONE_PX)
    return -Math.max(1, Math.ceil(ratio * EDGE_SCROLL_MAX_STEP_PX))
  }
  const bottomThreshold = viewportRect.bottom - EDGE_SCROLL_ZONE_PX
  if (clientY > bottomThreshold && scrollTop < maxScrollTop) {
    const ratio = clampUnit((clientY - bottomThreshold) / EDGE_SCROLL_ZONE_PX)
    return Math.max(1, Math.ceil(ratio * EDGE_SCROLL_MAX_STEP_PX))
  }
  return 0
}

export function draggedItemFromSource(source: UnifiedDragSource): CollectionItem | null {
  if (source.surface === 'container') return source.item
  return source.entry.kind === 'item' ? source.entry.item ?? null : null
}

function desktopKeyForSource(source: UnifiedDragSource): string {
  return source.surface === 'desktop' ? source.entryKey : desktopEntryKey('item', source.item.id)
}

function findOccupiedKeyAtLayout(layouts: FolderGridLayoutMap, targetLayout: CollectionGridLayout, excludeId: string): string | undefined {
  for (const [id, layout] of layouts) {
    if (id !== excludeId && folderGridLayoutEquals(layout, targetLayout)) return id
  }
  return undefined
}

function findDesktopHoverTarget(
  pointer: DragPoint,
  excludeKey: string,
  desktopSurface: DesktopSurfaceSnapshot,
): { entry: DesktopGridEntry; layout: CollectionGridLayout; clientRect: DragRect } | null {
  const localX = pointer.clientX - desktopSurface.gridRect.left
  const localY = pointer.clientY - desktopSurface.gridRect.top
  for (const [key, entry] of desktopSurface.hoverEntries) {
    if (key === excludeKey) continue
    const layout = desktopSurface.baseLayouts.get(key)
    if (!layout) continue
    const rect = getFolderGridPixelRect(layout, desktopSurface.metrics)
    if (localX >= rect.left && localX <= rect.left + rect.width && localY >= rect.top && localY <= rect.top + rect.height) {
      return {
        entry,
        layout,
        clientRect: {
          left: desktopSurface.gridRect.left + rect.left,
          top: desktopSurface.gridRect.top + rect.top,
          right: desktopSurface.gridRect.left + rect.left + rect.width,
          bottom: desktopSurface.gridRect.top + rect.top + rect.height,
        },
      }
    }
  }
  return null
}

function evaluateDesktopSurface(
  baseState: UnifiedDragState,
  pointer: DragPoint,
  ctrlKey: boolean,
  desktopSurface: DesktopSurfaceSnapshot | null,
  shouldCloseHoverContainer: boolean,
): UnifiedDragStepResult {
  const activeKey = desktopKeyForSource(baseState.source)
  const canUseOverlay = draggedItemFromSource(baseState.source) !== null

  if (!desktopSurface) {
    return {
      state: {
        ...baseState,
        activeSurface: 'desktop',
        activeContainerId: null,
        ctrlKey,
        desktopPreviewLayouts: null,
        containerPreviewLayouts: null,
      },
      shouldCloseHoverContainer,
      hoverOpenCandidateId: null,
      hoverOpenIconRect: null,
    }
  }

  if (ctrlKey && canUseOverlay) {
    const hover = findDesktopHoverTarget(pointer, activeKey, desktopSurface)
    if (hover?.entry.kind === 'container') {
      return {
        state: {
          ...baseState,
          activeSurface: 'desktop',
          activeContainerId: null,
          ctrlKey,
          intent: {
            kind: 'desktop-hover-container',
            containerId: hover.entry.id,
            containerName: hover.entry.name,
            targetLayout: hover.layout,
          },
          desktopPreviewLayouts: null,
          containerPreviewLayouts: null,
        },
        shouldCloseHoverContainer,
        hoverOpenCandidateId: hover.entry.id,
        hoverOpenIconRect: hover.clientRect,
      }
    }
    if (hover?.entry.kind === 'item' && hover.entry.item) {
      return {
        state: {
          ...baseState,
          activeSurface: 'desktop',
          activeContainerId: null,
          ctrlKey,
          intent: {
            kind: 'desktop-merge-item',
            targetItemId: hover.entry.item.id,
            targetItemName: hover.entry.item.name,
            targetLayout: hover.layout,
          },
          desktopPreviewLayouts: null,
          containerPreviewLayouts: null,
        },
        shouldCloseHoverContainer,
        hoverOpenCandidateId: null,
        hoverOpenIconRect: null,
      }
    }
    return {
      state: {
        ...baseState,
        activeSurface: 'desktop',
        activeContainerId: null,
        ctrlKey,
        intent: { kind: 'desktop-overlay-empty' },
        desktopPreviewLayouts: null,
        containerPreviewLayouts: null,
      },
      shouldCloseHoverContainer,
      hoverOpenCandidateId: null,
      hoverOpenIconRect: null,
    }
  }

  const cardPos = computePortalCardPosition(pointer, baseState.grabAnchor, desktopSurface.metrics)
  const targetLayout = getFolderGridLayoutFromPixel(
    cardPos.left - desktopSurface.gridRect.left,
    cardPos.top - desktopSurface.gridRect.top,
    desktopSurface.columnCount,
    desktopSurface.metrics,
  )
  const displacedEntryKey = findOccupiedKeyAtLayout(desktopSurface.baseLayouts, targetLayout, activeKey)
  const nextItems = desktopSurface.items.some(item => item.id === activeKey)
    ? desktopSurface.items
    : [...desktopSurface.items, { id: activeKey }]
  const previewLayouts = resolveFolderGridDragLayout(
    nextItems,
    desktopSurface.baseLayouts,
    activeKey,
    targetLayout,
    desktopSurface.columnCount,
  )

  return {
    state: {
      ...baseState,
      activeSurface: 'desktop',
      activeContainerId: null,
      ctrlKey,
      intent: {
        kind: 'desktop-place',
        targetLayout,
        displacedEntryKey,
      },
      desktopPreviewLayouts: previewLayouts,
      containerPreviewLayouts: null,
    },
    shouldCloseHoverContainer,
    hoverOpenCandidateId: null,
    hoverOpenIconRect: null,
  }
}

function evaluateContainerSurface(
  baseState: UnifiedDragState,
  pointer: DragPoint,
  ctrlKey: boolean,
  containerSurface: ContainerSurfaceSnapshot,
  hasEnteredHoverOpenedPanel: boolean,
): UnifiedDragStepResult {
  const draggedItem = draggedItemFromSource(baseState.source)
  if (!draggedItem) {
    throw new Error('container surface drag requires an item source')
  }

  const cardPos = computePortalCardPosition(pointer, baseState.grabAnchor, containerSurface.metrics)
  const targetLayout = getFolderGridLayoutFromPixel(
    cardPos.left - containerSurface.gridRect.left,
    cardPos.top - containerSurface.gridRect.top,
    containerSurface.columnCount,
    containerSurface.metrics,
  )
  const displacedItemId = findOccupiedKeyAtLayout(containerSurface.baseLayouts, targetLayout, draggedItem.id)
  const nextItems = containerSurface.items.some(item => item.id === draggedItem.id)
    ? containerSurface.items
    : [...containerSurface.items, { id: draggedItem.id }]
  const previewLayouts = resolveFolderGridDragLayout(
    nextItems,
    containerSurface.baseLayouts,
    draggedItem.id,
    targetLayout,
    containerSurface.columnCount,
  )

  return {
    state: {
      ...baseState,
      activeSurface: 'container',
      activeContainerId: containerSurface.containerId,
      hasEnteredHoverOpenedPanel,
      ctrlKey,
      intent: {
        kind: 'container-place',
        containerId: containerSurface.containerId,
        targetLayout,
        displacedItemId,
      },
      desktopPreviewLayouts: null,
      containerPreviewLayouts: previewLayouts,
    },
    shouldCloseHoverContainer: false,
    hoverOpenCandidateId: null,
    hoverOpenIconRect: null,
  }
}

export function createInitialUnifiedDragState(
  source: UnifiedDragSource,
  grabAnchor: GrabAnchor,
  pointer: DragPoint,
  ctrlKey: boolean,
  desktopSurface: DesktopSurfaceSnapshot | null,
  containerSurface: ContainerSurfaceSnapshot | null,
): UnifiedDragState {
  const seed: UnifiedDragState = {
    source,
    grabAnchor,
    activeSurface: source.surface,
    activeContainerId: source.surface === 'container' ? source.containerId : null,
    hoverOpenedContainerId: null,
    hasEnteredHoverOpenedPanel: false,
    hoverOpenedIconRect: null,
    extractedFromContainerId: null,
    ctrlKey,
    intent: source.surface === 'container'
      ? { kind: 'container-place', containerId: source.containerId, targetLayout: source.originLayout }
      : { kind: 'desktop-place', targetLayout: source.originLayout },
    desktopPreviewLayouts: null,
    containerPreviewLayouts: null,
  }

  return advanceUnifiedDragState(seed, { pointer, ctrlKey, desktopSurface, containerSurface }).state
}

export function applyHoverOpenTransition(
  state: UnifiedDragState,
  containerId: string,
  pointer: DragPoint,
  hoverIconRect: DragRect | null,
  containerSurface: ContainerSurfaceSnapshot | null,
): UnifiedDragState {
  const hasEntered = containerSurface && containerSurface.containerId === containerId
    ? isPointInsideRect(pointer, containerSurface.panelRect)
    : false

  const opened: UnifiedDragState = {
    ...state,
    activeSurface: 'container',
    activeContainerId: containerId,
    hoverOpenedContainerId: containerId,
    hasEnteredHoverOpenedPanel: hasEntered,
    hoverOpenedIconRect: hoverIconRect,
    extractedFromContainerId:
      state.source.surface === 'container' && state.source.containerId === containerId
        ? null
        : state.extractedFromContainerId,
    desktopPreviewLayouts: null,
    containerPreviewLayouts: null,
    intent: {
      kind: 'container-place',
      containerId,
      targetLayout: { x: 0, y: 0 },
    },
  }

  if (containerSurface && containerSurface.containerId === containerId) {
    return evaluateContainerSurface(opened, pointer, state.ctrlKey, containerSurface, hasEntered).state
  }
  return opened
}

export function advanceUnifiedDragState(state: UnifiedDragState, input: UnifiedDragStepInput): UnifiedDragStepResult {
  const { pointer, ctrlKey, desktopSurface, containerSurface } = input

  if (state.activeSurface === 'container') {
    const activeContainerId = state.activeContainerId
    const matchingContainer = containerSurface && containerSurface.containerId === activeContainerId ? containerSurface : null

    // Wait gracefully while a newly hover-opened ContainerOverlay finishes mounting.
    if (!matchingContainer) {
      if (state.hoverOpenedContainerId && state.hoverOpenedContainerId === activeContainerId) {
        return {
          state: { ...state, ctrlKey },
          shouldCloseHoverContainer: false,
          hoverOpenCandidateId: null,
          hoverOpenIconRect: null,
        }
      }
      return evaluateDesktopSurface(state, pointer, ctrlKey, desktopSurface, false)
    }

    const isHoverOpened = state.hoverOpenedContainerId === matchingContainer.containerId
    if (isHoverOpened) {
      const enteredPanel = state.hasEnteredHoverOpenedPanel || isPointInsideRect(pointer, matchingContainer.panelRect)
      const outsidePanel = isPointOutsideRectWithMargin(pointer, matchingContainer.panelRect, CONTAINER_EXIT_HYSTERESIS_PX)
      const outsideHoverIcon = !state.hoverOpenedIconRect || isPointOutsideRectWithMargin(pointer, state.hoverOpenedIconRect, CONTAINER_EXIT_HYSTERESIS_PX)
      if ((enteredPanel && outsidePanel) || (!enteredPanel && outsidePanel && outsideHoverIcon)) {
        const returnedState: UnifiedDragState = {
          ...state,
          activeSurface: 'desktop',
          activeContainerId: null,
          hoverOpenedContainerId: null,
          hasEnteredHoverOpenedPanel: false,
          hoverOpenedIconRect: null,
        }
        return evaluateDesktopSurface(returnedState, pointer, ctrlKey, desktopSurface, true)
      }
      return evaluateContainerSurface(state, pointer, ctrlKey, matchingContainer, enteredPanel)
    }

    // Drag originated inside this container: extract to desktop once pointer moves >20px outside panel.
    if (isPointOutsideRectWithMargin(pointer, matchingContainer.panelRect, CONTAINER_EXIT_HYSTERESIS_PX)) {
      const extractedState: UnifiedDragState = {
        ...state,
        activeSurface: 'desktop',
        activeContainerId: null,
        extractedFromContainerId: state.source.surface === 'container' ? state.source.containerId : state.extractedFromContainerId,
      }
      return evaluateDesktopSurface(extractedState, pointer, ctrlKey, desktopSurface, false)
    }

    return evaluateContainerSurface(state, pointer, ctrlKey, matchingContainer, true)
  }

  return evaluateDesktopSurface(state, pointer, ctrlKey, desktopSurface, false)
}

export function resolveUnifiedDragCommit(
  state: UnifiedDragState,
  desktopSurface: DesktopSurfaceSnapshot | null,
  containerSurface: ContainerSurfaceSnapshot | null,
): UnifiedDragCommitAction {
  const { intent, source } = state

  if (intent.kind === 'desktop-place') {
    if (!desktopSurface || !state.desktopPreviewLayouts) {
      return { kind: 'none', closeHoverContainer: Boolean(state.hoverOpenedContainerId), restoreOriginContainerId: state.extractedFromContainerId }
    }
    const patches = diffFolderGridLayouts(desktopSurface.baseLayouts, state.desktopPreviewLayouts)
      .map(patch => {
        const parsed = parseDesktopEntryKey(patch.id)
        return parsed ? { ...parsed, layout: patch.layout } : null
      })
      .filter((patch): patch is DesktopGridLayoutPatch => Boolean(patch))

    if (source.surface === 'container') {
      if (!patches.some(patch => patch.kind === 'item' && patch.id === source.item.id)) {
        return { kind: 'none', closeHoverContainer: false, restoreOriginContainerId: source.containerId }
      }
      return {
        kind: 'desktop-extract-item',
        sourceContainerId: source.containerId,
        itemId: source.item.id,
        patches,
      }
    }

    if (patches.length === 0) {
      return { kind: 'none', closeHoverContainer: false, restoreOriginContainerId: null }
    }
    return { kind: 'desktop-save-layouts', patches }
  }

  if (intent.kind === 'desktop-hover-container') {
    const item = draggedItemFromSource(source)
    if (!item) {
      return { kind: 'none', closeHoverContainer: false, restoreOriginContainerId: null }
    }
    if (source.surface === 'container' && source.containerId === intent.containerId) {
      return { kind: 'none', closeHoverContainer: false, restoreOriginContainerId: source.containerId }
    }
    return {
      kind: 'container-quick-drop',
      itemId: item.id,
      targetContainerId: intent.containerId,
    }
  }

  if (intent.kind === 'desktop-merge-item') {
    const item = draggedItemFromSource(source)
    if (!item) {
      return { kind: 'none', closeHoverContainer: false, restoreOriginContainerId: null }
    }
    return {
      kind: 'container-create-from-items',
      sourceItemId: item.id,
      targetItemId: intent.targetItemId,
      layout: intent.targetLayout,
    }
  }

  if (intent.kind === 'desktop-overlay-empty') {
    return {
      kind: 'none',
      closeHoverContainer: Boolean(state.hoverOpenedContainerId),
      restoreOriginContainerId: state.extractedFromContainerId,
    }
  }

  // intent.kind === 'container-place'
  const item = draggedItemFromSource(source)
  if (!item) {
    return { kind: 'none', closeHoverContainer: Boolean(state.hoverOpenedContainerId), restoreOriginContainerId: null }
  }

  const matchingContainer = containerSurface && containerSurface.containerId === intent.containerId ? containerSurface : null
  if (!matchingContainer || !state.containerPreviewLayouts) {
    if (state.hoverOpenedContainerId === intent.containerId) {
      return { kind: 'container-quick-drop', itemId: item.id, targetContainerId: intent.containerId }
    }
    return { kind: 'none', closeHoverContainer: Boolean(state.hoverOpenedContainerId), restoreOriginContainerId: state.extractedFromContainerId }
  }

  const isInternalMove = source.surface === 'container' && source.containerId === intent.containerId && !state.extractedFromContainerId
  if (isInternalMove) {
    const patches = diffFolderGridLayouts(matchingContainer.baseLayouts, state.containerPreviewLayouts)
    if (patches.length === 0) {
      return { kind: 'none', closeHoverContainer: false, restoreOriginContainerId: null }
    }
    return {
      kind: 'container-place-items',
      containerId: intent.containerId,
      movedItemId: null,
      placements: patches,
    }
  }

  const placements = Array.from(state.containerPreviewLayouts, ([id, layout]) => ({ id, layout }))
  if (!placements.some(placement => placement.id === item.id)) {
    return { kind: 'container-quick-drop', itemId: item.id, targetContainerId: intent.containerId }
  }
  return {
    kind: 'container-place-items',
    containerId: intent.containerId,
    movedItemId: item.id,
    placements,
  }
}
