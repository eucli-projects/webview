import * as React from 'react'
import { createPortal } from 'react-dom'
import { Box } from '@mui/material'
import type { Workspace } from '../types'
import { CollectionItemIconTile } from './CollectionItemIconTile'
import { DesktopGridIcon } from './DesktopGridIcon'
import type { FolderGridMetrics } from './iconLayout'
import { draggedItemFromSource, type UnifiedDragState } from './unifiedDragState'

export type PortalCardPosition = { left: number; top: number }

type Props = {
  activeDrag: UnifiedDragState | null
  assetUrl?(assetId: string): string
  containerMetrics: FolderGridMetrics
  desktopMetrics: FolderGridMetrics
  portalElRef: React.MutableRefObject<HTMLDivElement | null>
  portalPosRef: React.MutableRefObject<PortalCardPosition>
  workspace: Workspace
}

const NOOP = () => {}

export function DragPortalCard(props: Props): React.ReactNode {
  const { activeDrag, assetUrl, containerMetrics, desktopMetrics, portalElRef, portalPosRef, workspace } = props
  if (!activeDrag || typeof document === 'undefined') return null

  const activeMetrics = activeDrag.activeSurface === 'container' ? containerMetrics : desktopMetrics
  const draggedItem = draggedItemFromSource(activeDrag.source)
  const isOverlayTarget = activeDrag.intent.kind === 'desktop-hover-container' || activeDrag.intent.kind === 'desktop-merge-item'
  const initialPos = portalPosRef.current

  const content = (
    <Box
      ref={portalElRef}
      data-drag-portal-card="true"
      data-drag-surface={activeDrag.activeSurface}
      aria-hidden="true"
      style={{
        transform: `translate3d(${Math.round(initialPos.left)}px, ${Math.round(initialPos.top)}px, 0)`,
      }}
      sx={{
        position: 'fixed',
        top: 0,
        left: 0,
        zIndex: theme => theme.zIndex.modal + 10,
        pointerEvents: 'none',
        willChange: 'transform',
      }}
    >
      <Box
        sx={{
          width: activeMetrics.itemWidth,
          height: activeMetrics.itemHeight,
          transformOrigin: 'center center',
          transform: isOverlayTarget ? 'scale(0.94)' : 'scale(1.04)',
          transition: 'width 150ms cubic-bezier(0.22, 1, 0.36, 1), height 150ms cubic-bezier(0.22, 1, 0.36, 1), transform 150ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {activeDrag.source.surface === 'desktop' && activeDrag.source.entry.kind === 'container' ? (
          <DesktopGridIcon
            assetUrl={assetUrl}
            dragging
            entry={activeDrag.source.entry}
            metrics={desktopMetrics}
            workspace={workspace}
            onContextMenu={NOOP}
            onOpen={NOOP}
          />
        ) : draggedItem ? (
          <CollectionItemIconTile
            assetUrl={assetUrl}
            dragging
            item={draggedItem}
            metrics={activeMetrics}
            variant={activeDrag.activeSurface}
            onContextMenu={NOOP}
            onOpen={NOOP}
          />
        ) : null}
      </Box>
    </Box>
  )

  return createPortal(content, document.body)
}
