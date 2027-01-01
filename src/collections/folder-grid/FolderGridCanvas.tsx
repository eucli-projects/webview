import * as React from 'react'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import { Box, Button, Paper, Stack, Typography, alpha } from '@mui/material'
import type { CategoryDefinition } from '../categoryRegistry'
import type { ContextMenuState, DesktopGridEntry, DesktopIconLayout, Phase, Workspace } from '../types'
import { ScrollArea } from '../shared/scroll-area'
import { findScrollableParent } from '../shared/desktop-grid/drag/dragScroll'
import { isInteractiveTarget } from '../utils'
import { DesktopGridIcon } from './DesktopGridIcon'
import { desktopEntryKey, type DesktopGridLayoutPatch } from './desktopEntries'
import { createFolderGridMetrics, type FolderGridMetrics } from './iconLayout'
import {
  buildFolderGridLayoutMap,
  getFolderGridCanvasHeight,
  getFolderGridPixelRect,
  getFolderGridTrackWidth,
  type FolderGridLayoutMap,
  type FolderGridLayoutSource,
} from './layout'
import type { DesktopSurfaceSnapshot, UnifiedDragSource, UnifiedDragState } from './unifiedDragState'
import { useGridColumnCount } from './useGridColumnCount'

export type { DesktopGridLayoutPatch }

export type DesktopGridSurfaceHandle = {
  getMetrics(): FolderGridMetrics
  getScrollContainer(): HTMLElement | null
  readSnapshot(): DesktopSurfaceSnapshot | null
}

type Props = {
  activeDrag: UnifiedDragState | null
  category: CategoryDefinition
  workspace: Workspace
  entries: DesktopGridEntry[]
  allEntries: DesktopGridEntry[]
  iconLayout: DesktopIconLayout
  phase: Phase
  search: string
  assetUrl?(assetId: string): string
  consumeSuppressedClick(key: string): boolean
  onAdd(): void
  onBeginEntryDrag(source: Extract<UnifiedDragSource, { surface: 'desktop' }>, event: React.PointerEvent<HTMLElement>): void
  onOpen(entry: DesktopGridEntry): void
  onContextMenu(menu: NonNullable<ContextMenuState>): void
  onSurfaceReady(handle: DesktopGridSurfaceHandle | null): void
}

const TILE_TRANSITION = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease'

export function FolderGridCanvas(props: Props): React.ReactNode {
  const { activeDrag, allEntries, entries, iconLayout, onSurfaceReady } = props
  const [measureNode, setMeasureNode] = React.useState<HTMLDivElement | null>(null)
  const [gridNode, setGridNode] = React.useState<HTMLDivElement | null>(null)

  const layoutItems = React.useMemo<FolderGridLayoutSource[]>(
    () => allEntries.map(entry => ({ id: desktopEntryKey(entry.kind, entry.id), layout: entry.layout })),
    [allEntries],
  )
  const visibleEntryByKey = React.useMemo(
    () => new Map(entries.map(entry => [desktopEntryKey(entry.kind, entry.id), entry])),
    [entries],
  )
  const metrics = React.useMemo(() => createFolderGridMetrics(iconLayout), [iconLayout])
  const columnCount = useGridColumnCount(measureNode, metrics)
  const trackWidth = React.useMemo(() => getFolderGridTrackWidth(columnCount, metrics), [columnCount, metrics])
  const baseLayouts = React.useMemo(() => buildFolderGridLayoutMap(layoutItems, columnCount), [columnCount, layoutItems])

  const liveRef = React.useRef({
    gridNode,
    columnCount,
    metrics,
    layoutItems,
    baseLayouts,
    visibleEntryByKey,
  })
  liveRef.current = {
    gridNode,
    columnCount,
    metrics,
    layoutItems,
    baseLayouts,
    visibleEntryByKey,
  }

  React.useLayoutEffect(() => {
    if (!gridNode) {
      onSurfaceReady(null)
      return undefined
    }
    const handle: DesktopGridSurfaceHandle = {
      getMetrics: () => liveRef.current.metrics,
      getScrollContainer: () => findScrollableParent(liveRef.current.gridNode),
      readSnapshot: () => {
        const current = liveRef.current
        if (!current.gridNode) return null
        const gridRect = current.gridNode.getBoundingClientRect()
        const scrollEl = findScrollableParent(current.gridNode)
        const viewportRect = scrollEl ? scrollEl.getBoundingClientRect() : gridRect
        return {
          gridRect,
          viewportRect,
          columnCount: current.columnCount,
          metrics: current.metrics,
          items: current.layoutItems,
          baseLayouts: current.baseLayouts,
          hoverEntries: current.visibleEntryByKey,
        }
      },
    }
    onSurfaceReady(handle)
    return () => onSurfaceReady(null)
  }, [gridNode, onSurfaceReady])

  const openDesktopContextMenu: React.MouseEventHandler<HTMLDivElement> = event => {
    if (event.defaultPrevented || isInteractiveTarget(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    props.onContextMenu({ kind: 'desktop', x: event.clientX, y: event.clientY })
  }

  const showGrid = entries.length > 0 || activeDrag?.activeSurface === 'desktop'
  if (!showGrid) {
    return (
      <ScrollArea sx={{ flex: 1, minHeight: 0 }} viewportSx={{ p: { xs: 1.5, sm: 2 }, pt: 1 }} onContextMenu={openDesktopContextMenu}>
        <EmptyState category={props.category} phase={props.phase} search={props.search} onAdd={props.onAdd} />
      </ScrollArea>
    )
  }

  const isDesktopSurfaceActive = activeDrag?.activeSurface === 'desktop'
  const displayLayouts: FolderGridLayoutMap = isDesktopSurfaceActive && activeDrag.desktopPreviewLayouts
    ? activeDrag.desktopPreviewLayouts
    : baseLayouts
  const draggingDesktopKey = activeDrag?.source.surface === 'desktop' ? activeDrag.source.entryKey : null
  const desktopPlaceIntent = isDesktopSurfaceActive && activeDrag.intent.kind === 'desktop-place' ? activeDrag.intent : null
  const hoveredContainerId = isDesktopSurfaceActive && activeDrag.intent.kind === 'desktop-hover-container' ? activeDrag.intent.containerId : null
  const mergeTargetItemId = isDesktopSurfaceActive && activeDrag.intent.kind === 'desktop-merge-item' ? activeDrag.intent.targetItemId : null
  const isOriginSwappedAway = Boolean(
    draggingDesktopKey &&
    desktopPlaceIntent &&
    desktopPlaceIntent.displacedEntryKey,
  )
  const originGhostEntry = draggingDesktopKey && !isOriginSwappedAway
    ? visibleEntryByKey.get(draggingDesktopKey) ?? null
    : null
  const originGhostLayout = draggingDesktopKey ? baseLayouts.get(draggingDesktopKey) ?? null : null
  const originGhostRect = originGhostEntry && originGhostLayout
    ? getFolderGridPixelRect(originGhostLayout, metrics)
    : null

  const dropIndicatorRect = desktopPlaceIntent
    ? getFolderGridPixelRect(desktopPlaceIntent.targetLayout, metrics)
    : null
  const canvasHeight = getFolderGridCanvasHeight(displayLayouts.values(), metrics)

  return (
    <ScrollArea
      component="section"
      ariaLabel={`${props.category.label}收藏图标布局`}
      sx={{ flex: 1, minHeight: 0 }}
      viewportSx={{ px: { xs: 1, sm: 1.5 }, pb: { xs: 1.5, sm: 2 }, pt: 1 }}
      onContextMenu={openDesktopContextMenu}
    >
      <Box ref={setMeasureNode} sx={{ width: '100%' }}>
        <Box
          ref={setGridNode}
          data-desktop-grid-canvas="true"
          sx={{
            position: 'relative',
            width: trackWidth,
            maxWidth: '100%',
            mx: 'auto',
            minHeight: canvasHeight,
          }}
        >
        {dropIndicatorRect ? (
          <Box
            aria-hidden="true"
            data-drop-indicator={desktopPlaceIntent?.displacedEntryKey ? 'swap' : 'empty'}
            style={{
              transform: `translate3d(${dropIndicatorRect.left}px, ${dropIndicatorRect.top}px, 0)`,
            }}
            sx={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: dropIndicatorRect.width,
              height: dropIndicatorRect.height,
              borderRadius: '16px',
              pointerEvents: 'none',
              zIndex: 0,
              bgcolor: desktopPlaceIntent?.displacedEntryKey
                ? 'rgba(255, 255, 255, 0.16)'
                : 'rgba(59, 130, 246, 0.14)',
              boxShadow: desktopPlaceIntent?.displacedEntryKey
                ? 'inset 0 0 0 1.5px rgba(255, 255, 255, 0.42), 0 8px 20px rgba(15, 23, 42, 0.16)'
                : 'inset 0 0 0 2px rgba(147, 197, 253, 0.62)',
              backdropFilter: 'blur(6px)',
              transition: 'transform 140ms cubic-bezier(0.22, 1, 0.36, 1), background-color 140ms ease, box-shadow 140ms ease',
            }}
          />
        ) : null}

        {originGhostEntry && originGhostRect ? (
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
            <DesktopGridIcon
              assetUrl={props.assetUrl}
              dragging={false}
              entry={originGhostEntry}
              metrics={metrics}
              workspace={props.workspace}
              onOpen={() => {}}
              onContextMenu={() => {}}
            />
          </Box>
        ) : null}

        {entries.map(entry => {
          const key = desktopEntryKey(entry.kind, entry.id)
          const baseLayout = baseLayouts.get(key)
          const isDraggedOrigin = draggingDesktopKey === key
          const effectiveLayout = isDraggedOrigin
            ? (desktopPlaceIntent?.targetLayout || baseLayout)
            : (displayLayouts.get(key) || baseLayout)
          if (!effectiveLayout || !baseLayout) return null
          const rect = getFolderGridPixelRect(effectiveLayout, metrics)
          const isFolderAcceptTarget = entry.kind === 'container' && hoveredContainerId === entry.id
          const isMergeTarget = entry.kind === 'item' && mergeTargetItemId === entry.id
          const isHighlightedTarget = isFolderAcceptTarget || isMergeTarget

          return (
            <Box
              key={key}
              data-entry-key={key}
              data-grid-x={effectiveLayout.x}
              data-grid-y={effectiveLayout.y}
              data-drop-highlight={isFolderAcceptTarget ? 'folder' : isMergeTarget ? 'merge' : undefined}
              onPointerDown={event => {
                if (event.button !== 0) return
                if (event.target instanceof Element && event.target.closest('[data-folder-grid-no-drag="1"]')) return
                props.onBeginEntryDrag(
                  { surface: 'desktop', entry, entryKey: key, originLayout: baseLayout },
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
                display: 'block',
                width: rect.width,
                height: rect.height,
                minWidth: 0,
                minHeight: 0,
                boxSizing: 'border-box',
                zIndex: isHighlightedTarget ? 2 : 1,
                opacity: isDraggedOrigin ? 0 : 1,
                pointerEvents: isDraggedOrigin ? 'none' : 'auto',
                transition: isDraggedOrigin ? 'none' : TILE_TRANSITION,
                willChange: activeDrag ? 'transform' : 'auto',
              }}
            >
              <Box
                sx={{
                  width: '100%',
                  height: '100%',
                  borderRadius: '16px',
                  transform: isHighlightedTarget ? 'scale(1.04)' : 'scale(1)',
                  boxShadow: isFolderAcceptTarget
                    ? 'inset 0 0 0 2px rgba(96, 165, 250, 0.92), 0 16px 34px rgba(37, 99, 235, 0.26)'
                    : isMergeTarget
                      ? 'inset 0 0 0 2px rgba(147, 197, 253, 0.92), 0 14px 30px rgba(37, 99, 235, 0.24)'
                      : 'none',
                  bgcolor: isFolderAcceptTarget
                    ? 'rgba(59, 130, 246, 0.20)'
                    : isMergeTarget
                      ? 'rgba(59, 130, 246, 0.22)'
                      : 'transparent',
                  backdropFilter: isHighlightedTarget ? 'blur(8px)' : undefined,
                  transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 160ms ease, background-color 160ms ease',
                }}
              >
                <DesktopGridIcon
                  assetUrl={props.assetUrl}
                  dragging={false}
                  entry={entry}
                  metrics={metrics}
                  workspace={props.workspace}
                  onOpen={() => {
                    if (!props.consumeSuppressedClick(key)) props.onOpen(entry)
                  }}
                  onContextMenu={(x, y) => props.onContextMenu({ kind: 'entry', entry: visibleEntryByKey.get(key) || entry, x, y })}
                />
              </Box>
            </Box>
          )
        })}
        </Box>
      </Box>
    </ScrollArea>
  )
}

function EmptyState(props: { category: CategoryDefinition; phase: Phase; search: string; onAdd(): void }) {
  const EmptyIcon = props.category.icon
  return (
    <Paper elevation={0} sx={{ minHeight: '100%', p: { xs: 3, sm: 5 }, borderRadius: 4, display: 'grid', placeItems: 'center', textAlign: 'center', bgcolor: 'transparent', boxShadow: 'none' }}>
      <Stack spacing={1.5} alignItems="center" sx={{ maxWidth: 420 }}>
        <Box sx={{ width: 72, height: 72, borderRadius: 4, display: 'grid', placeItems: 'center', color: 'primary.main', bgcolor: theme => alpha(theme.palette.primary.main, 0.1) }}>
          <EmptyIcon fontSize="large" />
        </Box>
        <Typography variant="h2">{props.search ? `未找到匹配的${props.category.label}` : props.category.emptyTitle}</Typography>
        <Typography color="text.secondary">{props.search ? '换个关键词试试，或者添加新的收藏项目。' : props.category.emptyDescription}</Typography>
        <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={props.onAdd} disabled={props.phase !== 'ready'}>添加{props.category.singularLabel}</Button>
      </Stack>
    </Paper>
  )
}
