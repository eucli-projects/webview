import * as React from 'react'
import type { ContainerGridPlacement, ContainerGridSurfaceHandle } from './folder-grid/ContainerGridCanvas'
import type { PortalCardPosition } from './folder-grid/DragPortalCard'
import type { DesktopGridLayoutPatch, DesktopGridSurfaceHandle } from './folder-grid/FolderGridCanvas'
import { DEFAULT_CONTAINER_ICON_LAYOUT, createFolderGridMetrics, type FolderGridMetrics } from './folder-grid/iconLayout'
import { folderGridLayoutEquals } from './folder-grid/layout'
import {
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
  type DragPoint,
  type DragRect,
  type UnifiedDragIntent,
  type UnifiedDragSource,
  type UnifiedDragState,
} from './folder-grid/unifiedDragState'
import { scrollElementByWheel } from './shared/desktop-grid/drag/dragScroll'
import type { CollectionContainer, CollectionGridLayout, WorkspaceView } from './types'

const CLICK_SUPPRESSION_WINDOW_MS = 250

type PendingDragStart = {
  pointerId: number
  startPoint: DragPoint
  tileRect: DragRect
  source: UnifiedDragSource
}

export type CollectionsDragArgs = {
  doc: WorkspaceView
  containerView: CollectionContainer | null
  desktopMetrics: FolderGridMetrics
  setContainerView: React.Dispatch<React.SetStateAction<CollectionContainer | null>>
  clearHoverOpenTimer: () => void
  scheduleHoverOpen: (containerId: string, onTrigger: () => void) => void
  createContainerFromItems: (sourceItemId: string, targetItemId: string, layout: CollectionGridLayout) => Promise<void>
  saveDesktopLayouts: (patches: DesktopGridLayoutPatch[]) => Promise<void>
  saveItemContainer: (ids: string[], containerId: string) => Promise<void>
  placeContainerItems: (containerId: string, movedId: string | null, placements: ContainerGridPlacement[]) => Promise<void>
  extractContainerItemToDesktop: (containerId: string, itemId: string, patches: DesktopGridLayoutPatch[]) => Promise<void>
}

function intentsVisuallyEqual(a: UnifiedDragIntent, b: UnifiedDragIntent): boolean {
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case 'desktop-place':
      return (
        b.kind === 'desktop-place' &&
        folderGridLayoutEquals(a.targetLayout, b.targetLayout) &&
        a.displacedEntryKey === b.displacedEntryKey
      )
    case 'desktop-hover-container':
      return b.kind === 'desktop-hover-container' && a.containerId === b.containerId
    case 'desktop-merge-item':
      return b.kind === 'desktop-merge-item' && a.targetItemId === b.targetItemId
    case 'desktop-overlay-empty':
      return true
    case 'container-place':
      return (
        b.kind === 'container-place' &&
        a.containerId === b.containerId &&
        folderGridLayoutEquals(a.targetLayout, b.targetLayout) &&
        a.displacedItemId === b.displacedItemId
      )
  }
}

function hasVisualDragStateChanged(prev: UnifiedDragState, next: UnifiedDragState): boolean {
  return (
    prev.activeSurface !== next.activeSurface ||
    prev.activeContainerId !== next.activeContainerId ||
    prev.hoverOpenedContainerId !== next.hoverOpenedContainerId ||
    prev.extractedFromContainerId !== next.extractedFromContainerId ||
    prev.ctrlKey !== next.ctrlKey ||
    !intentsVisuallyEqual(prev.intent, next.intent)
  )
}

function clickKeyForSource(source: UnifiedDragSource): string {
  return source.surface === 'desktop' ? source.entryKey : `container:${source.item.id}`
}

export function useCollectionsDrag(args: CollectionsDragArgs) {
  const containerMetrics = React.useMemo(() => createFolderGridMetrics(DEFAULT_CONTAINER_ICON_LAYOUT), [])
  const [activeDrag, setActiveDrag] = React.useState<UnifiedDragState | null>(null)

  const activeDragRef = React.useRef<UnifiedDragState | null>(null)
  const pendingStartRef = React.useRef<PendingDragStart | null>(null)
  const lastPointerRef = React.useRef<DragPoint>({ clientX: 0, clientY: 0 })
  const lastCtrlKeyRef = React.useRef(false)
  const originContainerRef = React.useRef<CollectionContainer | null>(null)
  const desktopSurfaceRef = React.useRef<DesktopGridSurfaceHandle | null>(null)
  const containerSurfaceRef = React.useRef<ContainerGridSurfaceHandle | null>(null)
  const portalElRef = React.useRef<HTMLDivElement | null>(null)
  const portalPosRef = React.useRef<PortalCardPosition>({ left: 0, top: 0 })
  const suppressClickRef = React.useRef<{ key: string; untilMs: number } | null>(null)
  const listenersAttachedRef = React.useRef(false)

  const liveRef = React.useRef({ ...args, containerMetrics })
  liveRef.current = { ...args, containerMetrics }

  function metricsForSurface(surface: 'desktop' | 'container'): FolderGridMetrics {
    if (surface === 'container') {
      return containerSurfaceRef.current?.getMetrics() || liveRef.current.containerMetrics
    }
    return desktopSurfaceRef.current?.getMetrics() || liveRef.current.desktopMetrics
  }

  function syncPortalTransform(pointer: DragPoint, state: UnifiedDragState) {
    const pos = computePortalCardPosition(pointer, state.grabAnchor, metricsForSurface(state.activeSurface))
    portalPosRef.current = pos
    if (portalElRef.current) {
      portalElRef.current.style.transform = `translate3d(${Math.round(pos.left)}px, ${Math.round(pos.top)}px, 0)`
    }
  }

  function readDesktopSnapshot(): DesktopSurfaceSnapshot | null {
    return desktopSurfaceRef.current?.readSnapshot() || null
  }

  function readContainerSnapshot(): ContainerSurfaceSnapshot | null {
    return containerSurfaceRef.current?.readSnapshot() || null
  }

  function activeScrollContainer(surface: 'desktop' | 'container'): HTMLElement | null {
    return surface === 'container'
      ? containerSurfaceRef.current?.getScrollContainer() || null
      : desktopSurfaceRef.current?.getScrollContainer() || null
  }

  function applyEdgeAutoScroll(pointer: DragPoint, surface: 'desktop' | 'container') {
    const scrollEl = activeScrollContainer(surface)
    if (!scrollEl) return
    const maxScrollTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight)
    if (maxScrollTop <= 0) return
    const delta = computeEdgeAutoScrollDelta(
      pointer.clientY,
      scrollEl.getBoundingClientRect(),
      scrollEl.scrollTop,
      maxScrollTop,
    )
    if (delta !== 0) {
      scrollEl.scrollTop = Math.max(0, Math.min(maxScrollTop, scrollEl.scrollTop + delta))
    }
  }

  function handleHoverOpenTrigger(targetContainer: CollectionContainer, hoverIconRect: DragRect | null) {
    const current = activeDragRef.current
    if (!current || current.activeSurface !== 'desktop') return
    if (current.intent.kind !== 'desktop-hover-container' || current.intent.containerId !== targetContainer.id) return

    liveRef.current.setContainerView(targetContainer)
    const next = applyHoverOpenTransition(
      current,
      targetContainer.id,
      lastPointerRef.current,
      hoverIconRect,
      readContainerSnapshot(),
    )
    activeDragRef.current = next
    syncPortalTransform(lastPointerRef.current, next)
    setActiveDrag(next)
  }

  function recomputeDrag(pointer: DragPoint, ctrlKey: boolean) {
    const current = activeDragRef.current
    if (!current) return

    const step = advanceUnifiedDragState(current, {
      pointer,
      ctrlKey,
      desktopSurface: readDesktopSnapshot(),
      containerSurface: readContainerSnapshot(),
    })

    if (step.shouldCloseHoverContainer) {
      liveRef.current.setContainerView(null)
    }

    if (step.hoverOpenCandidateId) {
      const targetContainer = liveRef.current.doc.containers.find(c => c.id === step.hoverOpenCandidateId)
      if (targetContainer) {
        const iconRect = step.hoverOpenIconRect
        liveRef.current.scheduleHoverOpen(targetContainer.id, () => handleHoverOpenTrigger(targetContainer, iconRect))
      } else {
        liveRef.current.clearHoverOpenTimer()
      }
    } else {
      liveRef.current.clearHoverOpenTimer()
    }

    activeDragRef.current = step.state
    syncPortalTransform(pointer, step.state)
    if (hasVisualDragStateChanged(current, step.state)) {
      setActiveDrag(step.state)
    }
  }

  function detachWindowListeners() {
    if (!listenersAttachedRef.current) return
    listenersAttachedRef.current = false
    window.removeEventListener('pointermove', onWindowPointerMove)
    window.removeEventListener('pointerup', onWindowPointerUp, true)
    window.removeEventListener('pointercancel', onWindowPointerCancel, true)
    window.removeEventListener('keydown', onWindowKeyDown, true)
    window.removeEventListener('keyup', onWindowKeyUp, true)
    window.removeEventListener('wheel', onWindowWheel, true)
    window.removeEventListener('blur', onWindowBlur)
  }

  function attachWindowListeners() {
    if (listenersAttachedRef.current) return
    listenersAttachedRef.current = true
    window.addEventListener('pointermove', onWindowPointerMove, { passive: true })
    window.addEventListener('pointerup', onWindowPointerUp, true)
    window.addEventListener('pointercancel', onWindowPointerCancel, true)
    window.addEventListener('keydown', onWindowKeyDown, true)
    window.addEventListener('keyup', onWindowKeyUp, true)
    window.addEventListener('wheel', onWindowWheel, { capture: true, passive: false })
    window.addEventListener('blur', onWindowBlur)
  }

  function cancelDrag(isUnmounting = false) {
    liveRef.current.clearHoverOpenTimer()
    detachWindowListeners()
    pendingStartRef.current = null
    const current = activeDragRef.current
    const originContainer = originContainerRef.current
    originContainerRef.current = null
    activeDragRef.current = null
    if (!isUnmounting) {
      setActiveDrag(null)
      if (current) {
        if (originContainer) liveRef.current.setContainerView(originContainer)
        else if (current.hoverOpenedContainerId) liveRef.current.setContainerView(null)
      }
    }
  }

  function onWindowPointerMove(event: PointerEvent) {
    const pointer: DragPoint = { clientX: event.clientX, clientY: event.clientY }
    lastPointerRef.current = pointer
    lastCtrlKeyRef.current = event.ctrlKey

    const pending = pendingStartRef.current
    if (pending) {
      if (event.pointerId !== pending.pointerId) return
      if (!hasExceededDragThreshold(pending.startPoint, pointer)) return

      pendingStartRef.current = null
      window.getSelection()?.removeAllRanges()
      const grabAnchor = computeGrabAnchor(pending.startPoint, pending.tileRect)
      originContainerRef.current = pending.source.surface === 'container' ? liveRef.current.containerView : null
      const initial = createInitialUnifiedDragState(
        pending.source,
        grabAnchor,
        pointer,
        event.ctrlKey,
        readDesktopSnapshot(),
        readContainerSnapshot(),
      )
      activeDragRef.current = initial
      syncPortalTransform(pointer, initial)
      setActiveDrag(initial)
      return
    }

    const current = activeDragRef.current
    if (!current) return
    syncPortalTransform(pointer, current)
    applyEdgeAutoScroll(pointer, current.activeSurface)
    recomputeDrag(pointer, event.ctrlKey)
  }

  function onWindowPointerUp(event: PointerEvent) {
    const pending = pendingStartRef.current
    if (pending) {
      if (event.pointerId !== pending.pointerId) return
      pendingStartRef.current = null
      detachWindowListeners()
      return
    }

    const current = activeDragRef.current
    if (!current) {
      detachWindowListeners()
      return
    }

    const pointer: DragPoint = { clientX: event.clientX, clientY: event.clientY }
    lastPointerRef.current = pointer
    lastCtrlKeyRef.current = event.ctrlKey
    recomputeDrag(pointer, event.ctrlKey)

    const finalState = activeDragRef.current
    const originContainer = originContainerRef.current
    liveRef.current.clearHoverOpenTimer()
    detachWindowListeners()
    originContainerRef.current = null
    activeDragRef.current = null
    setActiveDrag(null)

    if (!finalState) return
    suppressClickRef.current = {
      key: clickKeyForSource(finalState.source),
      untilMs: performance.now() + CLICK_SUPPRESSION_WINDOW_MS,
    }

    const commit = resolveUnifiedDragCommit(finalState, readDesktopSnapshot(), readContainerSnapshot())
    switch (commit.kind) {
      case 'desktop-save-layouts':
        void liveRef.current.saveDesktopLayouts(commit.patches)
        break
      case 'desktop-extract-item':
        void liveRef.current.extractContainerItemToDesktop(commit.sourceContainerId, commit.itemId, commit.patches)
        break
      case 'container-quick-drop':
        if (finalState.source.surface === 'container') liveRef.current.setContainerView(null)
        void liveRef.current.saveItemContainer([commit.itemId], commit.targetContainerId)
        break
      case 'container-create-from-items':
        if (finalState.source.surface === 'container') liveRef.current.setContainerView(null)
        void liveRef.current.createContainerFromItems(commit.sourceItemId, commit.targetItemId, commit.layout)
        break
      case 'container-place-items':
        void liveRef.current.placeContainerItems(commit.containerId, commit.movedItemId, commit.placements)
        break
      case 'none':
        if (commit.restoreOriginContainerId && originContainer) {
          liveRef.current.setContainerView(originContainer)
        } else if (commit.closeHoverContainer) {
          liveRef.current.setContainerView(null)
        }
        break
    }
  }

  function onWindowPointerCancel() {
    cancelDrag(false)
  }

  function onWindowBlur() {
    cancelDrag(false)
  }

  function onWindowKeyDown(event: KeyboardEvent) {
    if (!activeDragRef.current) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelDrag(false)
      return
    }
    if (event.key === 'Control' || event.ctrlKey !== lastCtrlKeyRef.current) {
      lastCtrlKeyRef.current = event.ctrlKey
      recomputeDrag(lastPointerRef.current, event.ctrlKey)
    }
  }

  function onWindowKeyUp(event: KeyboardEvent) {
    if (!activeDragRef.current) return
    if (event.key === 'Control' || event.ctrlKey !== lastCtrlKeyRef.current) {
      lastCtrlKeyRef.current = event.ctrlKey
      recomputeDrag(lastPointerRef.current, event.ctrlKey)
    }
  }

  function onWindowWheel(event: WheelEvent) {
    const current = activeDragRef.current
    if (!current) return

    // Strictly block Ctrl+Wheel during drag so group-switching shortcut never fires accidentally.
    if (event.ctrlKey) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }

    const scrollEl = activeScrollContainer(current.activeSurface)
    if (scrollElementByWheel(scrollEl, event)) {
      event.preventDefault()
      recomputeDrag(lastPointerRef.current, lastCtrlKeyRef.current)
    }
  }

  const beginDrag = React.useCallback((source: UnifiedDragSource, event: React.PointerEvent<HTMLElement>) => {
    cancelDrag(false)
    const rect = event.currentTarget.getBoundingClientRect()
    const startPoint: DragPoint = { clientX: event.clientX, clientY: event.clientY }
    lastPointerRef.current = startPoint
    lastCtrlKeyRef.current = event.ctrlKey
    pendingStartRef.current = {
      pointerId: event.pointerId,
      startPoint,
      tileRect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
      source,
    }
    attachWindowListeners()
  }, [])

  const handleDesktopSurfaceReady = React.useCallback((handle: DesktopGridSurfaceHandle | null) => {
    desktopSurfaceRef.current = handle
  }, [])

  const handleContainerSurfaceReady = React.useCallback((containerId: string, handle: ContainerGridSurfaceHandle | null) => {
    if (handle) {
      containerSurfaceRef.current = handle
      const current = activeDragRef.current
      if (current?.activeSurface === 'container' && current.activeContainerId === containerId) {
        recomputeDrag(lastPointerRef.current, lastCtrlKeyRef.current)
      }
      return
    }
    if (containerSurfaceRef.current?.containerId === containerId) {
      containerSurfaceRef.current = null
    }
  }, [])

  const consumeSuppressedClick = React.useCallback((key: string): boolean => {
    const record = suppressClickRef.current
    if (!record) return false
    const now = performance.now()
    if (now > record.untilMs) {
      suppressClickRef.current = null
      return false
    }
    if (record.key !== key) return false
    suppressClickRef.current = null
    return true
  }, [])

  const isClickSuppressed = React.useCallback((): boolean => {
    const record = suppressClickRef.current
    if (!record) return false
    if (performance.now() > record.untilMs) {
      suppressClickRef.current = null
      return false
    }
    return true
  }, [])

  // Unmount cleanup via callback ref: zero useEffect, zero timers!
  const setSurfaceRootNode = React.useCallback((node: HTMLElement | null) => {
    if (node === null) cancelDrag(true)
  }, [])

  return {
    activeDrag,
    containerMetrics,
    portalElRef,
    portalPosRef,
    beginDesktopEntryDrag: beginDrag as (source: Extract<UnifiedDragSource, { surface: 'desktop' }>, event: React.PointerEvent<HTMLElement>) => void,
    beginContainerItemDrag: beginDrag as (source: Extract<UnifiedDragSource, { surface: 'container' }>, event: React.PointerEvent<HTMLElement>) => void,
    handleDesktopSurfaceReady,
    handleContainerSurfaceReady,
    consumeSuppressedClick,
    isClickSuppressed,
    setSurfaceRootNode,
  }
}
