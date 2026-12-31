import type * as React from 'react'
import type { BrowserDownloadSettings } from '../browserDownloads'
import type { WebviewSettings } from '../webviewSettings'
import { CollectionContextMenu } from './CollectionContextMenu'
import { ConfirmDialog } from './ConfirmDialog'
import { ContainerOverlay } from './ContainerOverlay'
import { ContainerDialog } from './DesktopDialogs'
import { GroupDialog } from './GroupDialog'
import { identityDisplayName, type IdentityEditor } from './identities'
import { IdentityCreateDialog } from './IdentityCreateDialog'
import { IdentityDetailDialog } from './IdentityDetailDialog'
import { ItemDialog } from './ItemDialog'
import { SettingsDialog } from './SettingsDialog'
import type { ContainerGridSurfaceHandle } from './folder-grid/ContainerGridCanvas'
import { normalizeDesktopIconLayout } from './folder-grid/iconLayout'
import type { UnifiedDragSource, UnifiedDragState } from './folder-grid/unifiedDragState'
import type {
  BlankContextMenuState,
  CollectionContainer,
  CollectionGroup,
  CollectionItem,
  CollectionItemFormState,
  ConfirmState,
  ContainerFormState,
  ContextMenuState,
  DataDirStatus,
  DesktopGridEntry,
  DesktopIcon,
  DesktopIconLayout,
  DesktopWallpaperView,
  GroupFormState,
  IconAppearanceCandidate,
  IdentityInfo,
  Phase,
  WebIconDiscoveryProgress,
  WorkspaceView,
} from './types'
import { EMPTY_GROUP_FORM } from './utils'

export type CollectionsOverlaysProps = {
  activeDrag: UnifiedDragState | null
  assetUrl?(assetId: string): string
  busy: boolean
  confirm: ConfirmState
  containerEditorOpen: boolean
  containerForm: ContainerFormState
  containerHiddenItemId?: string
  containerSoftClosed: boolean
  containerView: CollectionContainer | null
  contextMenu: ContextMenuState
  doc: WorkspaceView
  downloadSettings: BrowserDownloadSettings | null
  editing: CollectionItem | null
  editingContainer: CollectionContainer | null
  form: CollectionItemFormState
  groupEditorOpen: boolean
  groupForm: GroupFormState
  identities: IdentityInfo[]
  identityDialog: { source: CollectionItem } | null
  identityName: string
  itemSpace: string
  phase: Phase
  selectedGroup?: CollectionGroup
  settingsOpen: boolean
  spaceEditor: IdentityEditor | null
  status: DataDirStatus | null
  visibleIconLayout: DesktopIconLayout
  webIconDiscoveryProgress: WebIconDiscoveryProgress
  webviewSettings: WebviewSettings
  consumeSuppressedClick(key: string): boolean
  isClickSuppressed(): boolean
  onBeginContainerItemDrag(source: Extract<UnifiedDragSource, { surface: 'container' }>, event: React.PointerEvent<HTMLElement>): void
  onChangeContainerForm(form: ContainerFormState): void
  onChangeGroupForm(form: GroupFormState): void
  onChangeIdentityName(name: string): void
  onChangeItemForm(form: CollectionItemFormState): void
  onChangeItemIconDraft(icon: DesktopIcon | null): void
  onChangeItemSpace(spaceId: string): void
  onClearWallpaper(): void
  onCloseConfirm(): void
  onCloseContainerDialog(): void
  onCloseContainerView(): void
  onCloseContextMenu(): void
  onCloseGroupDialog(): void
  onCloseIdentityDialog(): void
  onCloseItemDialog(): void
  onCloseSettings(): void
  onCloseSpaceEditor(): void
  onContainerSurfaceReady(containerId: string, handle: ContainerGridSurfaceHandle | null): void
  onCopyItemToGroup(item: CollectionItem, targetGroupId: string): void
  onCreateContainer(): void
  onCreateGroup(): void
  onCreateItemFromContextMenu(menu: BlankContextMenuState): void
  onFetchWebIcons(): void
  onMoveGroup(groupOrder: string[]): void
  onMoveItemToContainer(item: CollectionItem, containerId: string): void
  onMoveItemToGroup(item: CollectionItem, targetGroupId: string): void
  onOpenAddIdentity(item: CollectionItem): void
  onOpenContainerBlankContextMenu(container: CollectionContainer, x: number, y: number): void
  onOpenContainerItemContextMenu(container: CollectionContainer | null, item: CollectionItem, x: number, y: number): void
  onOpenDesktopEntry(entry: DesktopGridEntry): void
  onOpenDownloadDir(): void
  onOpenEditContainer(container: CollectionContainer): void
  onOpenEditItem(item: CollectionItem): void
  onOpenItem(item: CollectionItem): void
  onPasteIconImage(): void
  onPickDataDir(): void
  onPickDownloadDir(): void
  onPickIconImage(): void
  onPickWallpaper(): void
  onPreviewIconLayout(layout: DesktopIconLayout): void
  onRemoveContainer(container: CollectionContainer): void
  onRemoveFromContainer(item: CollectionItem): void
  onRemoveGroup(group: CollectionGroup): void
  onRemoveIdentity(spaceId: string): void
  onRemoveItem(item: CollectionItem, deleteBrowserSpace: boolean): void
  onRemoveWallpaperPreset(id: string): void
  onRenameContainer(container: CollectionContainer, name: string): Promise<void>
  onRequestConfirm(state: ConfirmState): void
  onResetDownloadDir(): void
  onRestart(): void
  onSaveContainer(): void
  onSaveGroup(): void
  onSaveIconLayout(layout: DesktopIconLayout): void
  onSaveIdentity(): void
  onSaveItem(): void
  onSaveSpace(name: string, description: string): Promise<void>
  onSaveWallpaperPresetView(id: string, view: DesktopWallpaperView): void
  onSaveWebviewSettings(settings: WebviewSettings): Promise<WebviewSettings>
  onSelectIconCandidate(candidate: IconAppearanceCandidate): void
  onSelectWallpaperPreset(id: string): void
  onSetSpaceEditor(editor: IdentityEditor | null): void
}

export function CollectionsOverlays(props: CollectionsOverlaysProps) {
  const {
    activeDrag,
    assetUrl,
    busy,
    confirm,
    containerEditorOpen,
    containerForm,
    containerHiddenItemId,
    containerSoftClosed,
    containerView,
    contextMenu,
    doc,
    downloadSettings,
    editing,
    editingContainer,
    form,
    groupEditorOpen,
    groupForm,
    identities,
    identityDialog,
    identityName,
    itemSpace,
    phase,
    selectedGroup,
    settingsOpen,
    spaceEditor,
    status,
    visibleIconLayout,
    webIconDiscoveryProgress,
    webviewSettings,
  } = props

  const containerDropTargetActive = Boolean(
    activeDrag &&
    containerView &&
    activeDrag.activeSurface === 'container' &&
    activeDrag.activeContainerId === containerView.id,
  )

  return (
    <>
      <CollectionContextMenu
        busy={busy}
        canCreateContainer={Boolean(selectedGroup)}
        canEdit={phase === 'ready'}
        menu={contextMenu}
        groups={doc.groups}
        doc={doc}
        onAddIdentity={props.onOpenAddIdentity}
        onClose={props.onCloseContextMenu}
        onCreateContainer={props.onCreateContainer}
        onCreateGroup={props.onCreateGroup}
        onCreateItem={props.onCreateItemFromContextMenu}
        onOpen={props.onOpenDesktopEntry}
        onEdit={props.onOpenEditItem}
        onEditContainer={props.onOpenEditContainer}
        onMoveToContainer={props.onMoveItemToContainer}
        onCopyToGroup={props.onCopyItemToGroup}
        onMoveToGroup={props.onMoveItemToGroup}
        onOpenItem={props.onOpenItem}
        onRemoveFromContainer={props.onRemoveFromContainer}
        onDelete={entry => props.onRequestConfirm({ kind: entry.kind, id: entry.id, label: entry.name })}
      />

      <ItemDialog
        busy={busy}
        doc={doc}
        editing={editing}
        form={form}
        webIconDiscovery={webIconDiscoveryProgress}
        assetUrl={assetUrl}
        onChange={props.onChangeItemForm}
        onChangeIconDraft={props.onChangeItemIconDraft}
        onClose={props.onCloseItemDialog}
        onFetchWebIcons={props.onFetchWebIcons}
        onPasteIconImage={props.onPasteIconImage}
        onPickIconImage={props.onPickIconImage}
        onResetIcon={() => props.onChangeItemIconDraft(null)}
        onSave={props.onSaveItem}
        onSelectIconCandidate={props.onSelectIconCandidate}
        identities={identities}
        identityValue={itemSpace}
        onChangeIdentity={props.onChangeItemSpace}
        onIdentityEditor={props.onSetSpaceEditor}
      />

      <GroupDialog
        busy={busy}
        doc={doc}
        editableGroups={doc.groups}
        open={groupEditorOpen}
        form={groupForm}
        onChange={props.onChangeGroupForm}
        onClose={props.onCloseGroupDialog}
        onDelete={group => props.onRequestConfirm({ kind: 'group', id: group.id, label: group.name })}
        onMoveGroup={props.onMoveGroup}
        onNew={() => props.onChangeGroupForm(EMPTY_GROUP_FORM)}
        onSave={props.onSaveGroup}
      />

      <IdentityCreateDialog
        busy={busy}
        open={Boolean(identityDialog)}
        sourceName={identityDialog?.source.name || ''}
        name={identityName}
        onChange={props.onChangeIdentityName}
        onClose={props.onCloseIdentityDialog}
        onSave={props.onSaveIdentity}
      />

      {spaceEditor ? (
        <IdentityDetailDialog
          busy={busy}
          editor={spaceEditor}
          onClose={props.onCloseSpaceEditor}
          onSave={props.onSaveSpace}
        />
      ) : null}

      <SettingsDialog
        busy={busy}
        doc={doc}
        downloadSettings={downloadSettings}
        identities={identities}
        open={settingsOpen}
        status={status}
        webviewSettings={webviewSettings}
        iconLayout={visibleIconLayout}
        assetUrl={assetUrl}
        onClearWallpaper={props.onClearWallpaper}
        onClose={props.onCloseSettings}
        onDeleteIdentity={identity => props.onRequestConfirm({ kind: 'identity', id: identity.spaceId, label: identityDisplayName(identity) })}
        onIdentityEditor={props.onSetSpaceEditor}
        onOpenDownloadDir={props.onOpenDownloadDir}
        onPickDataDir={props.onPickDataDir}
        onPickDownloadDir={props.onPickDownloadDir}
        onPickWallpaper={props.onPickWallpaper}
        onPreviewIconLayout={layout => props.onPreviewIconLayout(normalizeDesktopIconLayout(layout))}
        onRemoveWallpaperPreset={props.onRemoveWallpaperPreset}
        onResetDownloadDir={props.onResetDownloadDir}
        onRestart={props.onRestart}
        onSaveIconLayout={props.onSaveIconLayout}
        onSaveWallpaperPresetView={props.onSaveWallpaperPresetView}
        onSaveWebviewSettings={props.onSaveWebviewSettings}
        onSelectWallpaperPreset={props.onSelectWallpaperPreset}
      />

      <ContainerDialog
        busy={busy}
        open={containerEditorOpen}
        form={containerForm}
        editing={editingContainer}
        onChange={props.onChangeContainerForm}
        onClose={props.onCloseContainerDialog}
        onSave={props.onSaveContainer}
      />

      <ContainerOverlay
        activeDrag={activeDrag}
        assetUrl={assetUrl}
        closeDisabled={Boolean(activeDrag)}
        consumeSuppressedClick={props.consumeSuppressedClick}
        container={containerView}
        dropTargetActive={containerDropTargetActive}
        doc={doc}
        hiddenItemId={containerHiddenItemId}
        isClickSuppressed={props.isClickSuppressed}
        onBeginItemDrag={props.onBeginContainerItemDrag}
        onClose={props.onCloseContainerView}
        onDismissContextMenu={props.onCloseContextMenu}
        onSurfaceReady={props.onContainerSurfaceReady}
        onBlankContextMenu={props.onOpenContainerBlankContextMenu}
        onContextMenu={(item, x, y) => props.onOpenContainerItemContextMenu(containerView, item, x, y)}
        onOpenItem={props.onOpenItem}
        onRemoveItem={props.onRemoveFromContainer}
        onRename={props.onRenameContainer}
        softClosed={containerSoftClosed}
      />

      <ConfirmDialog
        busy={busy}
        confirm={confirm}
        identities={identities}
        doc={doc}
        onClose={props.onCloseConfirm}
        onConfirm={deleteBrowserSpace => {
          if (!confirm) return
          const item = doc.items.find(current => current.id === confirm.id)
          const container = doc.containers.find(current => current.id === confirm.id)
          if (confirm.kind === 'group') props.onRemoveGroup({ id: confirm.id, name: confirm.label })
          else if (confirm.kind === 'container' && container) props.onRemoveContainer(container)
          else if (confirm.kind === 'item' && item) props.onRemoveItem(item, deleteBrowserSpace)
          else if (confirm.kind === 'identity') props.onRemoveIdentity(confirm.id)
          else props.onCloseConfirm()
        }}
      />
    </>
  )
}
