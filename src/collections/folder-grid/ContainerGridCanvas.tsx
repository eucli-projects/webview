import * as React from 'react'
import LogoutRoundedIcon from '@mui/icons-material/LogoutRounded'
import { Box } from '@mui/material'
import type { CollectionGridLayout, CollectionItem } from '../types'
import { findScrollableParent } from '../shared/desktop-grid/drag/dragScroll'
import { CollectionItemIconTile } from './CollectionItemIconTile'
import { DEFAULT_CONTAINER_ICON_LAYOUT, createFolderGridMetrics, type FolderGridMetrics } from './iconLayout'
import {
  buildFolderGridLayoutMap,
  getFolderGridCanvasHeight,
  getFolderGridPixelRect,
  getFolderGridTrackWidth,
  type FolderGridLayoutMap,
  type FolderGridLayoutSource,
} from './layout'
import type { ContainerSurfaceSnapshot, UnifiedDragSource, UnifiedDragState } from './unifiedDragState'
import { useGridColumnCount } from './useGridColumnCount'

export type ContainerGridPlacement = { id: string; layout: CollectionGridLayout }

export type ContainerGridSurfaceHandle = {
  containerId: string
  getMetrics(): FolderGridMetrics
  getScrollContainer(): HTMLElement | null
  readSnapshot(): ContainerSurfaceSnapshot | null
}

type Props = {
  activeDrag: UnifiedDragState | null
  assetUrl?(assetId: string): string
  containerId: string
  dropTargetActive?: boolean
  items: CollectionItem[]
  panelNodeRef: React.RefObject<HTMLDivElement | null>
  consumeSuppressedClick(key: string): boolean
  onBeginItemDrag(source: Extract<UnifiedDragSource, { surface: 'container' }>, event: React.PointerEvent<HTMLElement>): void
  onContextMenu(item: CollectionItem, x: number, y: number): void
  onOpenItem(item: CollectionItem): void
  onRemoveItem(item: CollectionItem): void
  onSurfaceReady(containerId: string, handle: ContainerGridSurfaceHandle | null): void
}

const TILE_TRANSITION = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease'

export function ContainerGridCanvas(props: Props): React.ReactNode {
  const { activeDrag, containerId, items, onSurfaceReady, panelNodeRef } = props
  const [measureNode, setMeasureNode] = React.useState<HTMLDivElement | null>(null)
  const [gridNode, setGridNode] = React.useState<HTMLDivElement | null>(null)

  const layoutItems = React.useMemo<FolderGridLayoutSource[]>(
    () => items.map(item => ({ id: item.id, layout: item.containerLayout })),
    [items],
  )
  const itemById = React.useMemo(() => new Map(items.map(item => [item.id, item])), [items])
  const metrics = React.useMemo(() => createFolderGridMetrics(DEFAULT_CONTAINER_ICON_LAYOUT), [])
  const columnCount = useGridColumnCount(measureNode, metrics)
  const trackWidth = React.useMemo(() => getFolderGridTrackWidth(columnCount, metrics), [columnCount, metrics])
  const baseLayouts = React.useMemo(() => buildFolderGridLayoutMap(layoutItems, columnCount), [columnCount, layoutItems])

  const liveRef = React.useRef({
    containerId,
    gridNode,
    panelNodeRef,
    columnCount,
    metrics,
    layoutItems,
    baseLayouts,
  })
  liveRef.current = {
    containerId,
    gridNode,
    panelNodeRef,
    columnCount,
    metrics,
    layoutItems,
    baseLayouts,
  }

  React.useLayoutEffect(() => {
    if (!gridNode) {
      onSurfaceReady(containerId, null)
      return undefined
    }
    const handle: ContainerGridSurfaceHandle = {
      containerId,
      getMetrics: () => liveRef.current.metrics,
      getScrollContainer: () => findScrollableParent(liveRef.current.gridNode),
      readSnapshot: () => {
        const current = liveRef.current
        if (!current.gridNode) return null
        const gridRect = current.gridNode.getBoundingClientRect()
        const panelRect = current.panelNodeRef.current?.getBoundingClientRect() || gridRect
        return {
          containerId: current.containerId,
          panelRect,
          gridRect,
          columnCount: current.columnCount,
          metrics: current.metrics,
          items: current.layoutItems,
          baseLayouts: current.baseLayouts,
        }
      },
    }
    onSurfaceReady(containerId, handle)
    return () => onSurfaceReady(containerId, null)
  }, [containerId, gridNode, onSurfaceReady])

  const isActiveContainer = activeDrag?.activeSurface === 'container' && activeDrag.activeContainerId === containerId
  const displayLayouts: FolderGridLayoutMap = isActiveContainer && activeDrag.containerPreviewLayouts
    ? activeDrag.containerPreviewLayouts
    : baseLayouts
  const containerPlaceIntent = isActiveContainer && activeDrag.intent.kind === 'container-place' ? activeDrag.intent : null
  const draggingOriginItemId = activeDrag?.source.surface === 'container' && activeDrag.source.containerId === containerId
    ? activeDrag.source.item.id
    : null
  const isOriginSwappedAway = Boolean(
    draggingOriginItemId &&
    (activeDrag?.extractedFromContainerId === containerId || containerPlaceIntent?.displacedItemId),
  )
  const originGhostItem = draggingOriginItemId && !isOriginSwappedAway
    ? itemById.get(draggingOriginItemId) ?? null
    : null
  const originGhostLayout = draggingOriginItemId ? baseLayouts.get(draggingOriginItemId) ?? null : null
  const originGhostRect = originGhostItem && originGhostLayout
    ? getFolderGridPixelRect(originGhostLayout, metrics)
    : null

  const dropIndicatorRect = containerPlaceIntent
    ? getFolderGridPixelRect(containerPlaceIntent.targetLayout, metrics)
    : null
  const canvasHeight = getFolderGridCanvasHeight(displayLayouts.values(), metrics)

  return (
    <Box
      ref={setMeasureNode}
      sx={{
        width: '100%',
        minHeight: Math.max(canvasHeight, 230),
        outline: props.dropTargetActive ? '2px solid rgba(37, 99, 235, 0.32)' : '0 solid transparent',
        outlineOffset: 10,
        borderRadius: '28px',
        transition: 'outline-color .18s ease, outline-width .18s ease',
      }}
    >
      <Box
        ref={setGridNode}
        data-container-grid-canvas={containerId}
        sx={{
          position: 'relative',
          width: trackWidth,
          maxWidth: '100%',
          mx: 'auto',
          minHeight: Math.max(canvasHeight, 230),
        }}
      >
      {dropIndicatorRect ? (
        <Box
          aria-hidden="true"
          data-container-drop-indicator={containerPlaceIntent?.displacedItemId ? 'swap' : 'empty'}
          style={{
            transform: `translate3d(${dropIndicatorRect.left}px, ${dropIndicatorRect.top}px, 0)`,
          }}
          sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: dropIndicatorRect.width,
            height: dropIndicatorRect.height,
            borderRadius: '20px',
            pointerEvents: 'none',
            zIndex: 0,
            bgcolor: containerPlaceIntent?.displacedItemId
              ? 'rgba(37, 99, 235, 0.08)'
              : 'rgba(37, 99, 235, 0.09)',
            boxShadow: containerPlaceIntent?.displacedItemId
              ? 'inset 0 0 0 1.5px rgba(37, 99, 235, 0.34)'
              : 'inset 0 0 0 2px rgba(37, 99, 235, 0.34)',
            transition: 'transform 140ms cubic-bezier(0.22, 1, 0.36, 1), background-color 140ms ease, box-shadow 140ms ease',
          }}
        />
      ) : null}

      {originGhostItem && originGhostRect ? (
        <Box
          aria-hidden="true"
          data-drag-origin-ghost="true"
          style={{
            transform: `translate3d(${originGhostRect.left}px, ${originGhostRect.top}px, 0)`,
          }}
          sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: originGhostRect.width,
            height: originGhostRect.height,
            opacity: 0.22,
            filter: 'grayscale(0.2)',
            pointerEvents: 'none',
            zIndex: 0,
          }}
        >
          <CollectionItemIconTile
            assetUrl={props.assetUrl}
            dragging={false}
            item={originGhostItem}
            metrics={metrics}
            variant="container"
            onContextMenu={() => {}}
            onOpen={() => {}}
          />
        </Box>
      ) : null}

      {items.map(item => {
        const baseLayout = baseLayouts.get(item.id)
        const isDraggedOrigin = draggingOriginItemId === item.id
        const effectiveLayout = isDraggedOrigin
          ? (containerPlaceIntent?.targetLayout || baseLayout)
          : (displayLayouts.get(item.id) || baseLayout)
        if (!effectiveLayout || !baseLayout) return null
        const rect = getFolderGridPixelRect(effectiveLayout, metrics)
        const resolvedItem = itemById.get(item.id) || item

        return (
          <Box
            key={item.id}
            data-entry-key={item.id}
            data-container-grid-item="true"
            data-grid-x={effectiveLayout.x}
            data-grid-y={effectiveLayout.y}
            onPointerDown={event => {
              if (event.button !== 0) return
              if (event.target instanceof Element && event.target.closest('[data-folder-grid-no-drag="1"]')) return
              props.onBeginItemDrag(
                { surface: 'container', containerId, item: resolvedItem, originLayout: baseLayout },
                event,
              )
            }}
            style={{
              transform: `translate3d(${rect.left}px, ${rect.top}px, 0)`,
            }}
            sx={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: rect.width,
              height: rect.height,
              zIndex: 1,
              opacity: isDraggedOrigin ? 0 : 1,
              pointerEvents: isDraggedOrigin ? 'none' : 'auto',
              transition: isDraggedOrigin ? 'none' : TILE_TRANSITION,
              willChange: activeDrag ? 'transform' : 'auto',
            }}
          >
            <CollectionItemIconTile
              action={{
                ariaLabel: `移出收纳夹：${resolvedItem.name}`,
                icon: <LogoutRoundedIcon fontSize="small" />,
                title: '移出到桌面',
                onClick: () => props.onRemoveItem(resolvedItem),
              }}
              assetUrl={props.assetUrl}
              dragging={false}
              item={resolvedItem}
              metrics={metrics}
              variant="container"
              onContextMenu={(x, y) => props.onContextMenu(resolvedItem, x, y)}
              onOpen={() => {
                if (!props.consumeSuppressedClick(`container:${item.id}`)) props.onOpenItem(resolvedItem)
              }}
            />
          </Box>
        )
      })}
      </Box>
    </Box>
  )
}
