import type * as React from 'react'
import { resolveContainerDropSurface } from './containerDropResolution'
import type { ContainerExtractDragState } from './containerExtractDragState'
import { resolveContainerExtractNextDragMode } from './containerExtractDragState'
import type { DesktopDragState } from './desktopDragState'
import { resolveDesktopDragMode, resolveDesktopDropIntent } from './desktopDragState'
import type { ContainerGridApi, ContainerGridPlacement } from './folder-grid/ContainerGridCanvas'
import type {
  DesktopGridApi,
  DesktopGridDragEvent,
  DesktopGridExternalItemDrag,
  DesktopGridLayoutPatch,
} from './folder-grid/FolderGridCanvas'
import type { DesktopGridDragModifiers } from './shared/desktop-grid/core/dragTypes'
import type { CollectionContainer, CollectionItem, WorkspaceView } from './types'

export type ContainerItemDragEventLike = {
  item: CollectionItem
  clientX: number
  clientY: number
  offsetX: number
  offsetY: number
  modifiers: DesktopGridDragModifiers
  boundary: DOMRect | null
}

type ContainerDropResolution =
  | { kind: 'icon' }
  | { kind: 'grid'; placements: ContainerGridPlacement[] }
  | { kind: 'invalid' }

type ToastSeverity = 'success' | 'info' | 'warning' | 'error'

export type CollectionsDragArgs = {
  doc: WorkspaceView
  containerView: CollectionContainer | null
  desktopDragRef: React.MutableRefObject<DesktopDragState>
  containerExtractDragRef: React.MutableRefObject<ContainerExtractDragState>
  containerDropViewRef: React.MutableRefObject<CollectionContainer | null>
  containerGridApiByIdRef: React.MutableRefObject<Map<string, Map<string, ContainerGridApi>>>
  desktopGridApiRef: React.MutableRefObject<DesktopGridApi | null>
  setDesktopDrag: React.Dispatch<React.SetStateAction<DesktopDragState>>
  setContainerExtractDrag: React.Dispatch<React.SetStateAction<ContainerExtractDragState>>
  setContainerView: React.Dispatch<React.SetStateAction<CollectionContainer | null>>
  setContainerDropViewState: (next: CollectionContainer | null) => void
  clearHoverOpenTimer: () => void
  scheduleHoverOpen: (containerId: string, onTrigger: () => void) => void
  createContainerFromItems: (sourceItemId: string, targetItemId: string, layout: NonNullable<CollectionItem['layout']>) => Promise<void>
  saveDesktopLayouts: (patches: DesktopGridLayoutPatch[]) => Promise<void>
  saveItemContainer: (ids: string[], containerId: string) => Promise<void>
  placeContainerItems: (containerId: string, movedId: string | null, placements: ContainerGridPlacement[]) => Promise<void>
  extractContainerItemToDesktop: (containerId: string, itemId: string, patches: DesktopGridLayoutPatch[]) => Promise<void>
  showToast: (message: string, severity?: ToastSeverity) => void
}

export function useCollectionsDrag(args: CollectionsDragArgs) {
  const {
    doc,
    containerView,
    desktopDragRef,
    containerExtractDragRef,
    containerDropViewRef,
    containerGridApiByIdRef,
    desktopGridApiRef,
    setDesktopDrag,
    setContainerExtractDrag,
    setContainerView,
    setContainerDropViewState,
    clearHoverOpenTimer,
    scheduleHoverOpen,
    createContainerFromItems,
    saveDesktopLayouts,
    saveItemContainer,
    placeContainerItems,
    extractContainerItemToDesktop,
    showToast,
  } = args

  function setDesktopDragState(next: DesktopDragState | ((current: DesktopDragState) => DesktopDragState)) {
    const resolved = typeof next === 'function' ? next(desktopDragRef.current) : next
    desktopDragRef.current = resolved
    setDesktopDrag(resolved)
  }

  function setContainerExtractDragState(next: ContainerExtractDragState | ((current: ContainerExtractDragState) => ContainerExtractDragState)) {
    const resolved = typeof next === 'function' ? next(containerExtractDragRef.current) : next
    containerExtractDragRef.current = resolved
    setContainerExtractDrag(resolved)
  }

  function activeDropContainer(): CollectionContainer | null {
    return containerExtractDragRef.current?.mode === 'desktop' ? containerDropViewRef.current : containerView
  }

  function openDropContainer(container: CollectionContainer) {
    if (containerExtractDragRef.current?.mode === 'desktop') setContainerDropViewState(container)
    else setContainerView(container)
  }

  function latestContainerGridApi(containerId: string): ContainerGridApi | null {
    const apis = containerGridApiByIdRef.current.get(containerId)
    if (!apis?.size) return null
    const orderedApis = Array.from(apis.values())
    return orderedApis[orderedApis.length - 1] || null
  }

  function resolveContainerDrop(
    containerId: string,
    event: DesktopGridDragEvent,
    movedItemId: string,
    openContainer: CollectionContainer | null,
  ): ContainerDropResolution {
    const containerGrid = latestContainerGridApi(containerId)
    const surface = resolveContainerDropSurface(containerId, openContainer, Boolean(containerGrid))
    if (surface === 'icon') return { kind: 'icon' }
    if (!containerGrid) {
      showToast('收纳夹投放区域尚未就绪，请重新拖入', 'error')
      return { kind: 'invalid' }
    }
    const dropLayout = containerGrid.layoutFromClientPoint(event.clientX, event.clientY, event.offsetX, event.offsetY)
    if (!dropLayout) return { kind: 'invalid' }
    const placements = containerGrid.placementsForDrop(movedItemId, dropLayout)
    if (!placements.some(placement => placement.id === movedItemId)) {
      showToast('收纳夹投放布局缺少当前拖拽图标', 'error')
      return { kind: 'invalid' }
    }
    return { kind: 'grid', placements }
  }

  function commitItemContainerDrop(
    containerId: string,
    event: DesktopGridDragEvent,
    movedItemId: string,
    openContainer: CollectionContainer | null,
  ): boolean {
    const resolution = resolveContainerDrop(containerId, event, movedItemId, openContainer)
    if (resolution.kind === 'invalid') return false
    if (resolution.kind === 'icon') {
      void saveItemContainer([movedItemId], containerId)
      return true
    }
    void placeContainerItems(containerId, movedItemId, resolution.placements)
    return true
  }

  function updateDesktopDragFromEvent(
    event: DesktopGridDragEvent,
    resolvedDropIntent = resolveDesktopDropIntent(event, desktopDragRef.current, activeDropContainer()),
  ) {
    const hoverContainer = event.hoverContainer?.container
    const hoverTarget = event.hoverTarget
    const nextMode = resolveDesktopDragMode(event, resolvedDropIntent)
    setDesktopDragState(current => {
      if (current && current.item.id === event.entry.id) {
        return {
          ...current,
          mode: nextMode,
          hoverTargetId: hoverTarget?.entry.id,
          hoverTargetKind: hoverTarget?.entry.kind,
          dropIntent: resolvedDropIntent,
        }
      }
      return event.entry.kind === 'item' && event.entry.item ? {
        item: event.entry.item,
        mode: nextMode,
        hoverTargetId: hoverTarget?.entry.id,
        hoverTargetKind: hoverTarget?.entry.kind,
        dropIntent: resolvedDropIntent,
      } : current
    })
    if (event.dragMode !== 'overlay' || !hoverContainer) {
      clearHoverOpenTimer()
      return
    }
    if (activeDropContainer()?.id === hoverContainer.id) {
      clearHoverOpenTimer()
      setDesktopDragState(current => current && current.item.id === event.entry.id ? { ...current, dropIntent: { kind: 'container', containerId: hoverContainer.id } } : current)
      return
    }
    scheduleHoverOpen(hoverContainer.id, () => {
      openDropContainer(hoverContainer)
      setDesktopDragState(current => current && current.item.id === event.entry.id ? { ...current, dropIntent: { kind: 'container', containerId: hoverContainer.id } } : current)
    })
  }

  function handleDesktopDragStart(event: DesktopGridDragEvent) {
    clearHoverOpenTimer()
    if (event.entry.kind !== 'item' || !event.entry.item) return
    setDesktopDragState({ item: event.entry.item, mode: event.dragMode })
  }

  function handleDesktopDragMove(event: DesktopGridDragEvent) {
    if (event.entry.kind !== 'item' || !event.entry.item) return
    updateDesktopDragFromEvent(event)
  }

  function handleDesktopDragEnd(event: DesktopGridDragEvent, patches: DesktopGridLayoutPatch[]) {
    clearHoverOpenTimer()
    const drag = desktopDragRef.current
    const dropIntent = resolveDesktopDropIntent(event, drag, activeDropContainer())
    if (dropIntent?.kind === 'container' && drag && event.entry.kind === 'item') {
      commitItemContainerDrop(dropIntent.containerId, event, drag.item.id, activeDropContainer())
      setDesktopDragState(null)
      return { handled: true, clearReleaseLayouts: true }
    }
    if (dropIntent?.kind === 'new-container' && drag && event.entry.kind === 'item') {
      void createContainerFromItems(drag.item.id, dropIntent.targetItemId, dropIntent.layout)
      setDesktopDragState(null)
      return { handled: true, clearReleaseLayouts: true }
    }
    if (event.dragMode === 'overlay') {
      setDesktopDragState(null)
      return { handled: true, clearReleaseLayouts: true }
    }
    setDesktopDragState(null)
    if (patches.length) void saveDesktopLayouts(patches)
    return true
  }

  function handleContainerGridReady(containerId: string, instanceId: string, api: ContainerGridApi | null) {
    const apis = containerGridApiByIdRef.current.get(containerId) || new Map<string, ContainerGridApi>()
    if (api) {
      apis.set(instanceId, api)
      containerGridApiByIdRef.current.set(containerId, apis)
      return
    }
    apis.delete(instanceId)
    if (apis.size) containerGridApiByIdRef.current.set(containerId, apis)
    else containerGridApiByIdRef.current.delete(containerId)
  }

  function handleDesktopGridReady(api: DesktopGridApi | null) {
    desktopGridApiRef.current = api
  }

  function handleDesktopDragCancel() {
    clearHoverOpenTimer()
    setDesktopDragState(null)
  }

  function toDesktopExternalDrag(event: ContainerItemDragEventLike): DesktopGridExternalItemDrag {
    return {
      item: event.item,
      clientX: event.clientX,
      clientY: event.clientY,
      offsetX: event.offsetX,
      offsetY: event.offsetY,
      modifiers: event.modifiers,
    }
  }

  function resetExtractDragState() {
    setContainerExtractDragState(null)
    setContainerDropViewState(null)
    setDesktopDragState(null)
  }

  function handleContainerItemDragStart(event: ContainerItemDragEventLike) {
    if (!containerView) return
    if (event.item.containerId !== containerView.id) {
      showToast(`收藏项不在当前收纳夹中：${event.item.name}`, 'error')
      return
    }
    setContainerDropViewState(null)
    setDesktopDragState(null)
    setContainerExtractDragState({ containerId: containerView.id, item: event.item, mode: 'container' })
  }

  function handleContainerItemDragMove(event: ContainerItemDragEventLike) {
    if (!containerView) return
    const previousDrag = containerExtractDragRef.current
    const mode = resolveContainerExtractNextDragMode(previousDrag?.mode, event, event.boundary)
    const nextDesktopDrag = mode === 'desktop' ? toDesktopExternalDrag(event) : undefined
    const projection = nextDesktopDrag
      ? desktopGridApiRef.current?.projectExternalItemDrag(nextDesktopDrag, desktopDragRef.current, activeDropContainer())
      : null
    setContainerExtractDragState(current => current && current.item.id === event.item.id ? {
      ...current,
      desktopDrag: nextDesktopDrag,
      mode,
    } : current)
    if (mode === 'desktop' && projection) {
      updateDesktopDragFromEvent(projection.event, projection.dropIntent)
    } else if (mode === 'desktop' || mode === 'container') {
      clearHoverOpenTimer()
      setContainerDropViewState(null)
      setDesktopDragState(null)
    }
  }

  function handleContainerItemDragEnd(event: ContainerItemDragEventLike) {
    const drag = containerExtractDragRef.current
    if (!drag || !containerView || drag.item.id !== event.item.id) {
      setContainerExtractDragState(null)
      return undefined
    }
    const mode = resolveContainerExtractNextDragMode(drag.mode, event, event.boundary)
    if (mode !== 'desktop') {
      resetExtractDragState()
      return undefined
    }
    const projection = desktopGridApiRef.current?.projectExternalItemDrag(
      toDesktopExternalDrag(event),
      desktopDragRef.current,
      activeDropContainer(),
    )
    if (!projection) {
      showToast('桌面投放位置不可用，请重新拖出', 'error')
      resetExtractDragState()
      return { handled: true, clearReleaseLayouts: true }
    }
    if (projection.dropIntent?.kind === 'container') {
      const targetContainerId = projection.dropIntent.containerId
      if (!commitItemContainerDrop(targetContainerId, projection.event, drag.item.id, activeDropContainer())) {
        resetExtractDragState()
        return { handled: true, clearReleaseLayouts: true }
      }
      const targetContainer = doc.containers.find(container => container.id === targetContainerId) || null
      setContainerView(targetContainer)
      resetExtractDragState()
      return { handled: true, clearReleaseLayouts: true }
    }
    if (projection.dropIntent?.kind === 'new-container') {
      void createContainerFromItems(drag.item.id, projection.dropIntent.targetItemId, projection.dropIntent.layout)
      setContainerView(null)
      resetExtractDragState()
      return { handled: true, clearReleaseLayouts: true }
    }
    if (projection.event.dragMode === 'overlay') {
      resetExtractDragState()
      return { handled: true, clearReleaseLayouts: true }
    }
    if (!projection.patches.length) {
      showToast('桌面投放布局缺少拖出图标，请重新拖出', 'error')
      resetExtractDragState()
      return { handled: true, clearReleaseLayouts: true }
    }
    void extractContainerItemToDesktop(drag.containerId, drag.item.id, projection.patches)
    resetExtractDragState()
    return { handled: true, clearReleaseLayouts: true }
  }

  function handleContainerItemDragCancel() {
    clearHoverOpenTimer()
    resetExtractDragState()
  }

  return {
    activeDropContainer,
    handleDesktopDragStart,
    handleDesktopDragMove,
    handleDesktopDragEnd,
    handleDesktopDragCancel,
    handleDesktopGridReady,
    handleContainerGridReady,
    handleContainerItemDragStart,
    handleContainerItemDragMove,
    handleContainerItemDragEnd,
    handleContainerItemDragCancel,
  }
}
