import type { DesktopGridLayoutPatch } from './folder-grid/desktopEntries'
import type { CollectionItem, Workspace, WorkspaceView } from './types'

export function applyContainerItemDesktopExtraction(
  workspace: Workspace,
  containerId: string,
  itemId: string,
  patches: DesktopGridLayoutPatch[],
): Workspace {
  const desktopPatchByKey = buildDesktopPatchMap(patches)
  const movedPatch = desktopPatchByKey.get(`item:${itemId}`)
  if (!movedPatch) throw new Error(`desktop extraction layout missing for item: ${itemId}`)
  const appliedPatchKeys = new Set<string>()
  let movedFound = false

  const nextWorkspace = {
    ...workspace,
    items: workspace.items.map(item => {
      const key = `item:${item.id}`
      const patch = desktopPatchByKey.get(key)
      if (item.id === itemId) {
        if (item.containerId !== containerId) throw new Error(`item is not in container ${containerId}: ${item.id}`)
        movedFound = true
        appliedPatchKeys.add(key)
        return moveItemToDesktop(item, movedPatch.layout)
      }
      if (patch && item.containerId) throw new Error(`item is not on desktop: ${item.id}`)
      if (patch) appliedPatchKeys.add(key)
      return patch ? { ...item, layout: patch.layout } : item
    }),
    containers: workspace.containers.map(container => {
      const key = `container:${container.id}`
      const patch = desktopPatchByKey.get(key)
      if (patch) appliedPatchKeys.add(key)
      return patch ? { ...container, layout: patch.layout } : container
    }),
  }
  if (!movedFound) throw new Error(`item not found: ${itemId}`)
  for (const key of desktopPatchByKey.keys()) {
    if (!appliedPatchKeys.has(key)) throw new Error(`desktop entry not found: ${key}`)
  }
  return nextWorkspace
}

export function applyContainerItemDesktopExtractionView(
  workspace: WorkspaceView,
  containerId: string,
  itemId: string,
  patches: DesktopGridLayoutPatch[],
): WorkspaceView {
  return {
    ...workspace,
    ...applyContainerItemDesktopExtraction(workspace, containerId, itemId, patches),
  }
}

function buildDesktopPatchMap(patches: DesktopGridLayoutPatch[]): Map<string, DesktopGridLayoutPatch> {
  const patchByKey = new Map<string, DesktopGridLayoutPatch>()
  for (const patch of patches) {
    const key = `${patch.kind}:${patch.id}`
    if (patchByKey.has(key)) throw new Error(`duplicate desktop layout patch: ${key}`)
    patchByKey.set(key, patch)
  }
  return patchByKey
}

function moveItemToDesktop(item: CollectionItem, layout: CollectionItem['layout']): CollectionItem {
  const nextItem = { ...item, layout }
  delete nextItem.containerId
  delete nextItem.containerLayout
  return nextItem
}
