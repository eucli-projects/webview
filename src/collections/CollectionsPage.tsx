import * as React from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Box } from '@mui/material'
import { BROWSER_PAGES_UPDATED_EVENT, type BrowserPagesPayload } from '../browserPages'
import type { BrowserDownloadSettings } from '../browserDownloads'
import { emptyWebviewSettings, type WebviewSettings } from '../webviewSettings'
import { URL_CATEGORY } from './categoryRegistry'
import { clipboardImageDataUrlFromPasteEvent } from './clipboardImage'
import { CollectionsOverlays } from './CollectionsOverlays'
import { DesktopDragHint } from './DesktopDragHint'
import { DesktopWallpaper } from './DesktopWallpaper'
import { MainTopbar } from './MainTopbar'
import { StatusNotice } from './StatusNotice'
import { useToast } from './toast'
import { useCollectionsDrag } from './useCollectionsDrag'
import { useCollectionsMutations } from './useCollectionsMutations'
import { useIdentityRegistry } from './useIdentityRegistry'
import { useItemIconDraft } from './useItemIconDraft'
import {
  createCollectionsClient,
  resolveBrowserDownloadSettings,
  resolveDataDirStatus,
  resolveWebviewSettings,
} from './collectionsClient'
import { isTauriRuntime } from '../tauriRuntime'
import { importedIconCandidateId, upsertIconCandidate } from './iconAppearanceModel'
import type { ContainerExtractDragState } from './containerExtractDragState'
import { extractedItemIdForContainerView, isContainerSoftClosedForExtractDrag } from './containerExtractDragState'
import type { DesktopDragState } from './desktopDragState'
import { createDesktopWallpaperPreset } from './desktopWallpaperPresets'
import type { ContainerGridApi } from './folder-grid/ContainerGridCanvas'
import { FolderGridCanvas, type DesktopGridApi } from './folder-grid/FolderGridCanvas'
import { buildDesktopGridEntries, filterDesktopGridEntries } from './folder-grid/desktopEntries'
import { resolveGroupSelection } from './groupSelection'
import { containerItemCreationTarget, desktopItemCreationTarget, type ItemCreationTarget } from './itemCreationTarget'
import { useCollectionShortcutNavigation } from './useCollectionShortcutNavigation'
import { useWebIconDiscoverySession } from './webIconDiscoverySession'
import type {
  BlankContextMenuState,
  CollectionContainer,
  CollectionGroup,
  CollectionItem,
  CollectionItemFormState,
  CollectionsHealth,
  ConfirmState,
  ContainerFormState,
  ContextMenuState,
  DataDirStatus,
  DesktopAsset,
  DesktopGridEntry,
  DesktopIcon,
  DesktopIconLayout,
  DirectClient,
  FwLaunchInfo,
  GroupFormState,
  Phase,
  WorkspaceUiState,
  WorkspaceView,
} from './types'
import {
  DEFAULT_GROUP_ID,
  DEFAULT_LAUNCH_INFO,
  DEFAULT_WORKSPACE_VIEW,
  EMPTY_CONTAINER_FORM,
  EMPTY_GROUP_FORM,
  EMPTY_ITEM_FORM,
  createEmptyItemForm,
  createID,
  deriveNameFromTarget,
  errorMessage,
  isInteractiveTarget,
  itemFormFromItem,
  itemTemplate,
} from './utils'

const CONTAINER_HOVER_OPEN_MS = 520

export type CollectionsPageHandle = { handleHostCommand(command: string): void }

export const CollectionsPage = React.forwardRef<CollectionsPageHandle, object>(function CollectionsPage(_props, ref) {
  const { showToast } = useToast()
  const [launchInfo, setLaunchInfo] = React.useState<FwLaunchInfo>(DEFAULT_LAUNCH_INFO)
  const [browserPageCount, setBrowserPageCount] = React.useState(0)
  const [status, setStatus] = React.useState<DataDirStatus | null>(null)
  const [downloadSettings, setDownloadSettings] = React.useState<BrowserDownloadSettings | null>(null)
  const [webviewSettings, setWebviewSettings] = React.useState<WebviewSettings>(emptyWebviewSettings)
  const [client, setClient] = React.useState<DirectClient | null>(null)
  const [doc, setDoc] = React.useState<WorkspaceView>(DEFAULT_WORKSPACE_VIEW)
  const [phase, setPhase] = React.useState<Phase>('starting')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [search, setSearch] = React.useState('')
  const [groupId, setGroupId] = React.useState(DEFAULT_GROUP_ID)
  const [editing, setEditing] = React.useState<CollectionItem | null>(null)
  const [form, setForm] = React.useState<CollectionItemFormState>(EMPTY_ITEM_FORM)
  const webIconDiscovery = useWebIconDiscoverySession()
  const webIconAutoSelectRef = React.useRef(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [groupEditorOpen, setGroupEditorOpen] = React.useState(false)
  const [groupForm, setGroupForm] = React.useState<GroupFormState>(EMPTY_GROUP_FORM)
  const [containerEditorOpen, setContainerEditorOpen] = React.useState(false)
  const [containerForm, setContainerForm] = React.useState<ContainerFormState>(EMPTY_CONTAINER_FORM)
  const [editingContainer, setEditingContainer] = React.useState<CollectionContainer | null>(null)
  const [containerView, setContainerView] = React.useState<CollectionContainer | null>(null)
  const [containerDropView, setContainerDropView] = React.useState<CollectionContainer | null>(null)
  const [iconLayoutDraft, setIconLayoutDraft] = React.useState<DesktopIconLayout | null>(null)
  const [confirm, setConfirm] = React.useState<ConfirmState>(null)
  const [identityDialog, setIdentityDialog] = React.useState<{ source: CollectionItem } | null>(null)
  const [identityName, setIdentityName] = React.useState('')
  const { identities, editor: spaceEditor, setEditor: setSpaceEditor, save: saveSpace, refresh: refreshIdentities } = useIdentityRegistry(client, doc.items, setBusy)
  const [itemSpace, setItemSpace] = React.useState('')
  const [contextMenu, setContextMenu] = React.useState<ContextMenuState>(null)
  const [pendingHostCommand, setPendingHostCommand] = React.useState<{ id: string; seq: number } | null>(null)
  const hostCommandSeqRef = React.useRef(0)
  const [desktopDrag, setDesktopDrag] = React.useState<DesktopDragState>(null)
  const [containerExtractDrag, setContainerExtractDrag] = React.useState<ContainerExtractDragState>(null)
  const desktopDragRef = React.useRef<DesktopDragState>(null)
  const containerGridApiByIdRef = React.useRef<Map<string, Map<string, ContainerGridApi>>>(new Map())
  const desktopGridApiRef = React.useRef<DesktopGridApi | null>(null)
  const containerExtractDragRef = React.useRef<ContainerExtractDragState>(null)
  const containerDropViewRef = React.useRef<CollectionContainer | null>(null)
  const hoverOpenTimerRef = React.useRef<number | null>(null)
  const hoverOpenTargetIdRef = React.useRef<string | null>(null)

  React.useImperativeHandle(ref, () => ({
    handleHostCommand: (command: string) => {
      // seq 让重复命令也触发状态更新（同一条目可反复打开多个页面）。
      hostCommandSeqRef.current += 1
      setPendingHostCommand({ id: command, seq: hostCommandSeqRef.current })
    },
  }), [])

  const cancelWebIconDiscovery = React.useCallback(() => {
    webIconAutoSelectRef.current = false
    webIconDiscovery.cancel()
  }, [webIconDiscovery])

  const refreshDownloadSettings = React.useCallback(async (fallbackDataDir?: string | null) => {
    const next = await resolveBrowserDownloadSettings(fallbackDataDir).catch(() => null)
    setDownloadSettings(next)
    return next
  }, [])

  const refreshStatus = React.useCallback(async () => {
    const next = await resolveDataDirStatus().catch(() => null)
    setStatus(next)
    const [, nextWebview] = await Promise.all([
      refreshDownloadSettings(next?.dataDir),
      resolveWebviewSettings().catch(() => emptyWebviewSettings()),
    ])
    setWebviewSettings(nextWebview)
    return next
  }, [refreshDownloadSettings])

  const connect = React.useCallback(async () => {
    cancelWebIconDiscovery()
    setBusy(true); setError(null); setPhase('starting'); client?.close(); setClient(null)
    try {
      const nextClient = await createCollectionsClient()
      const health = await nextClient.request<CollectionsHealth>('collections.health')
      if (!health.data.ok) {
        setClient(nextClient); setPhase('data-error'); setError(health.data.error || '数据文件无法升级到此版本'); await refreshStatus()
        return
      }
      const uiState = await nextClient.request<WorkspaceUiState>('collections.ui-state.get')
      const nextDoc = await nextClient.request<WorkspaceView>('collections.workspace.get')
      const initialGroupId = resolveGroupSelection(nextDoc, uiState.groupId)
      setClient(nextClient); setDoc(nextDoc); setGroupId(initialGroupId); setPhase('ready'); await refreshStatus()
    } catch (e) {
      setPhase('failed'); setError(errorMessage(e, '加载收藏数据失败')); await refreshStatus()
    } finally { setBusy(false) }
  }, [cancelWebIconDiscovery, client, refreshStatus])

  function setContainerDropViewState(next: CollectionContainer | null) {
    containerDropViewRef.current = next
    setContainerDropView(next)
  }

  function selectGroup(nextGroupId: string) {
    const resolvedGroupId = resolveGroupSelection(doc, nextGroupId)
    setGroupId(resolvedGroupId)
    void client?.request('collections.ui-state.save', { uiState: { groupId: resolvedGroupId } }).catch(e => showToast(errorMessage(e, '保存上次分组失败'), 'error'))
  }

  function selectResolvedGroup(resolvedGroupId: string) {
    setGroupId(resolvedGroupId)
    void client?.request('collections.ui-state.save', { uiState: { groupId: resolvedGroupId } }).catch(e => showToast(errorMessage(e, '保存上次分组失败'), 'error'))
  }

  const mutations = useCollectionsMutations({
    client,
    doc,
    groupId,
    editing,
    form,
    itemSpace,
    groupForm,
    containerForm,
    editingContainer,
    containerView,
    containerDropViewRef,
    identityDialog,
    identityName,
    setBusy,
    setDoc,
    setEditing,
    setSearch,
    setConfirm,
    setContextMenu,
    setGroupEditorOpen,
    setContainerEditorOpen,
    setEditingContainer,
    setContainerView,
    setContainerDropViewState,
    setIconLayoutDraft,
    setIdentityDialog,
    setIdentityName,
    setDownloadSettings,
    setWebviewSettings,
    cancelWebIconDiscovery,
    refreshIdentities,
    selectResolvedGroup,
    showToast,
  })

  const iconDraft = useItemIconDraft({
    client,
    editing,
    form,
    webIconDiscovery,
    webIconAutoSelectRef,
    setBusy,
    setForm,
    showToast,
  })

  React.useEffect(() => {
    let cancelled = false
    void (async () => {
      if (isTauriRuntime()) {
        const nextLaunchInfo = await invoke<FwLaunchInfo>('fw_launch_info').catch(() => DEFAULT_LAUNCH_INFO)
        if (!cancelled) setLaunchInfo(nextLaunchInfo)
      }
      await connect()
    })()
    return () => { cancelled = true }
  }, [])

  React.useEffect(() => () => client?.close(), [client])
  React.useEffect(() => {
    if (!isTauriRuntime()) return
    let unlisten: (() => void) | null = null
    let cancelled = false
    const apply = (payload: BrowserPagesPayload | null | undefined) => {
      const list = Array.isArray(payload?.pages) ? payload.pages : []
      setBrowserPageCount(list.length)
    }
    void invoke<BrowserPagesPayload>('browser_stack_pages')
      .then(payload => {
        if (!cancelled) apply(payload)
      })
      .catch(() => {})
    void listen<BrowserPagesPayload>(BROWSER_PAGES_UPDATED_EVENT, event => apply(event.payload))
      .then(nextUnlisten => {
        if (cancelled) nextUnlisten()
        else unlisten = nextUnlisten
      })
      .catch(() => {})
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])
  React.useEffect(() => {
    if (!settingsOpen) setIconLayoutDraft(null)
  }, [settingsOpen])
  React.useEffect(() => {
    const resolvedGroupId = resolveGroupSelection(doc, groupId)
    if (resolvedGroupId === groupId) return
    setGroupId(resolvedGroupId)
    void client?.request('collections.ui-state.save', { uiState: { groupId: resolvedGroupId } }).catch(e => showToast(errorMessage(e, '保存上次分组失败'), 'error'))
  }, [client, doc, groupId])
  React.useEffect(() => {
    if (!editing || !client) return
    const onPaste = (event: ClipboardEvent) => {
      void (async () => {
        const dataUrl = await clipboardImageDataUrlFromPasteEvent(event)
        if (!dataUrl) return
        event.preventDefault()
        setBusy(true)
        try { await iconDraft.importIconDataUrl(dataUrl, '剪贴板图片') }
        catch (e) { showToast(errorMessage(e, '粘贴剪贴板图片失败'), 'error') }
        finally { setBusy(false) }
      })()
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [client, editing])
  React.useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || phase !== 'ready' || busy || !client) return
      if (editing || settingsOpen || groupEditorOpen || containerEditorOpen || identityDialog || spaceEditor || confirm || containerView || containerDropView || desktopDrag || containerExtractDrag) return
      if (isInteractiveTarget(event.target)) return
      const text = event.clipboardData?.getData('text/plain') || ''
      if (!text.trim()) return
      event.preventDefault()
      void mutations.createItemFromClipboardText(text)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [busy, client, confirm, containerDropView, containerEditorOpen, containerExtractDrag, containerView, desktopDrag, doc, editing, groupEditorOpen, groupId, identityDialog, spaceEditor, phase, settingsOpen])
  React.useEffect(() => {
    const close = () => setContextMenu(null)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => { window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true) }
  }, [])
  React.useEffect(() => () => clearHoverOpenTimer(), [])

  // 宿主快捷命令 = 打开对应收藏图标；页面就绪前到达的命令先暂存。
  React.useEffect(() => {
    if (!pendingHostCommand) return
    if (phase !== 'ready' || !client) return
    setPendingHostCommand(null)
    const item = doc.items.find(current => current.id === pendingHostCommand.id)
    if (!item) {
      showToast(`快捷图标不存在（${pendingHostCommand.id}），可能已被删除`, 'error')
      return
    }
    void mutations.openItem(item)
  }, [pendingHostCommand, phase, client, doc])

  useCollectionShortcutNavigation({
    enabled: phase === 'ready',
    workspace: doc,
    groupId,
    onSelectGroup: selectGroup,
  })

  function closeItemDialog() {
    cancelWebIconDiscovery()
    setEditing(null)
  }

  function updateItemForm(nextForm: CollectionItemFormState) {
    if (nextForm.target !== form.target) cancelWebIconDiscovery()
    setForm(nextForm)
  }

  function openAdd() {
    openAddFromTarget(() => desktopItemCreationTarget(doc, resolveGroupSelection(doc, groupId)))
  }

  function openAddInContainer(container: CollectionContainer) {
    openAddFromTarget(() => containerItemCreationTarget(doc, container))
  }

  function openAddFromTarget(resolveTarget: () => ItemCreationTarget) {
    cancelWebIconDiscovery()
    try {
      const target = resolveTarget()
      setEditing(itemTemplate(target.groupId, target.containerId))
      setForm(createEmptyItemForm(target.groupId))
      setItemSpace('')
    } catch (e) {
      showToast(errorMessage(e, '请先创建分组，再添加收藏项'), 'error')
    }
  }

  function openEdit(item: CollectionItem) {
    cancelWebIconDiscovery()
    setEditing(item); setForm(itemFormFromItem(item)); setContextMenu(null)
    setItemSpace(item.browserSpaceId || '')
  }

  function openAddIdentity(item: CollectionItem) {
    setContextMenu(null)
    setIdentityDialog({ source: item })
    setIdentityName('')
  }

  function openAddContainer() {
    if (!resolveGroupSelection(doc, groupId)) { showToast('请先创建分组，再添加收纳夹', 'error'); return }
    setEditingContainer(null)
    setContainerForm({ ...EMPTY_CONTAINER_FORM })
    setContainerEditorOpen(true)
  }

  function openEditContainer(container: CollectionContainer) {
    setEditingContainer(container)
    setContainerForm({ id: container.id, name: container.name })
    setContainerEditorOpen(true)
    setContextMenu(null)
  }

  function openDesktopEntry(entry: DesktopGridEntry) {
    if (entry.kind === 'item' && entry.item) void mutations.openItem(entry.item)
    if (entry.kind === 'container' && entry.container) { setContainerDropViewState(null); setContainerView(entry.container); setContextMenu(null) }
  }

  function closeContextMenu() {
    setContextMenu(null)
  }

  function openContainerItemContextMenu(container: CollectionContainer | null, item: CollectionItem, x: number, y: number) {
    if (!container) throw new Error(`container context menu missing container for item: ${item.id}`)
    setContextMenu({ kind: 'container-item', container, item, x, y })
  }

  function openContainerBlankContextMenu(container: CollectionContainer | null, x: number, y: number) {
    if (!container) throw new Error('container blank context menu missing container')
    setContextMenu({ kind: 'container-blank', container, x, y })
  }

  function createItemFromContextMenu(menu: BlankContextMenuState) {
    if (menu.kind === 'container-blank') openAddInContainer(menu.container)
    else openAdd()
  }

  function clearHoverOpenTimer() {
    if (hoverOpenTimerRef.current == null) return
    window.clearTimeout(hoverOpenTimerRef.current)
    hoverOpenTimerRef.current = null
    hoverOpenTargetIdRef.current = null
  }

  function scheduleHoverOpen(containerId: string, onTrigger: () => void) {
    if (hoverOpenTargetIdRef.current === containerId) return
    clearHoverOpenTimer()
    hoverOpenTargetIdRef.current = containerId
    hoverOpenTimerRef.current = window.setTimeout(() => {
      hoverOpenTimerRef.current = null
      hoverOpenTargetIdRef.current = null
      onTrigger()
    }, CONTAINER_HOVER_OPEN_MS)
  }

  const drag = useCollectionsDrag({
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
    createContainerFromItems: mutations.createContainerFromItems,
    saveDesktopLayouts: mutations.saveDesktopLayouts,
    saveItemContainer: mutations.saveItemContainer,
    placeContainerItems: mutations.placeContainerItems,
    extractContainerItemToDesktop: mutations.extractContainerItemToDesktop,
    showToast,
  })

  function openGroupEditor(group?: CollectionGroup) {
    setGroupForm(group ? { id: group.id, name: group.name } : EMPTY_GROUP_FORM); setGroupEditorOpen(true)
  }

  async function pickFormIconImage() {
    if (!client || !editing) return
    setBusy(true)
    try {
      const sourcePath = await invoke<string | null>('pick_image_path')
      if (!sourcePath) return
      const asset = await client.request<DesktopAsset>('collections.assets.import', { kind: 'icon', sourcePath })
      const icon: DesktopIcon = { kind: 'image', assetId: asset.id }
      setForm(current => ({
        ...current,
        icon: {
          draftIcon: icon,
          candidates: upsertIconCandidate(current.icon.candidates, { id: importedIconCandidateId(asset.id), label: '导入图片', icon }),
        },
      }))
    } catch (e) { showToast(errorMessage(e, '导入图标图片失败'), 'error') }
    finally { setBusy(false) }
  }

  async function pickWallpaperImage() {
    if (!client) return
    setBusy(true)
    try {
      const sourcePath = await invoke<string | null>('pick_image_path')
      if (!sourcePath) return
      const asset = await client.request<DesktopAsset>('collections.assets.import', { kind: 'wallpaper', sourcePath })
      const preset = createDesktopWallpaperPreset({ id: createID(), name: deriveNameFromTarget(sourcePath), assetId: asset.id })
      const presets = [...(doc.desktop.wallpaper?.presets || []), preset]
      setDoc(await client.request<WorkspaceView>('collections.desktop.wallpaper.save', { wallpaper: { activeId: preset.id, presets } }))
    } catch (e) { showToast(errorMessage(e, '导入壁纸失败'), 'error') }
    finally { setBusy(false) }
  }

  async function pickDataDir() {
    setBusy(true); setError(null)
    try { const next = await invoke<DataDirStatus | null>('pick_data_dir'); if (next) setStatus(next); await connect() }
    catch (e) { setPhase('failed'); setError(errorMessage(e, '切换数据目录失败')); await refreshStatus() }
    finally { setBusy(false) }
  }

  const allDesktopEntries = React.useMemo(() => buildDesktopGridEntries(doc, groupId), [doc, groupId])
  const filteredEntries = React.useMemo(() => filterDesktopGridEntries(doc, allDesktopEntries, groupId, search), [allDesktopEntries, doc, groupId, search])
  const visibleIconLayout = iconLayoutDraft || doc.desktop.iconLayout
  const externalDesktopDragPreview = containerExtractDrag?.mode === 'desktop' ? containerExtractDrag.desktopDrag : null
  const containerSoftClosed = isContainerSoftClosedForExtractDrag(containerExtractDrag, containerView)
  const dropContainerHiddenItemId = extractedItemIdForContainerView(containerExtractDrag, containerDropView)
  const selectedGroup = doc.groups.find(group => group.id === groupId)

  return (
    <Box
      component="main"
      onClick={closeContextMenu}
      sx={{
        position: 'relative',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        bgcolor: 'background.default',
      }}
    >
      <DesktopWallpaper assetUrl={client?.assetUrl} wallpaper={doc.desktop.wallpaper} />
      <Box sx={{ position: 'relative', zIndex: 1, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
        <MainTopbar
          busy={busy}
          browserPageCount={browserPageCount}
          doc={doc}
          groupId={groupId}
          launchInfo={launchInfo}
          phase={phase}
          search={search}
          selectedGroup={selectedGroup}
          onAdd={openAdd}
          onAddContainer={openAddContainer}
          onGroupChange={selectGroup}
          onOpenGroupEditor={() => openGroupEditor(selectedGroup)}
          onOpenSettings={() => { setSettingsOpen(true); void refreshIdentities(); void refreshDownloadSettings(status?.dataDir) }}
          onReturnToBrowser={() => { void invoke('browser_stack_show_active').catch(() => {}) }}
          onSearchChange={setSearch}
        />

        <StatusNotice
          busy={busy}
          error={error}
          phase={phase}
          status={status}
          onPickDataDir={() => void pickDataDir()}
          onRestart={() => void connect()}
        />

        <FolderGridCanvas
          category={URL_CATEGORY}
          workspace={doc}
          allEntries={allDesktopEntries}
          assetUrl={client?.assetUrl}
          iconLayout={visibleIconLayout}
          entries={filteredEntries}
          externalDragPreview={externalDesktopDragPreview}
          externalDragState={desktopDrag}
          openContainer={drag.activeDropContainer()}
          phase={phase}
          search={search}
          onAdd={openAdd}
          onOpen={openDesktopEntry}
          onContextMenu={setContextMenu}
          onLayoutCommit={patches => void mutations.saveDesktopLayouts(patches)}
          onDragCancel={drag.handleDesktopDragCancel}
          onDragEnd={drag.handleDesktopDragEnd}
          onDragMove={drag.handleDesktopDragMove}
          onDragStart={drag.handleDesktopDragStart}
          onReady={drag.handleDesktopGridReady}
        />

        <DesktopDragHint containerExtractDrag={containerExtractDrag} drag={desktopDrag} />

        <CollectionsOverlays
          assetUrl={client?.assetUrl}
          busy={busy}
          confirm={confirm}
          containerDropView={containerDropView}
          containerEditorOpen={containerEditorOpen}
          containerExtractDrag={containerExtractDrag}
          containerForm={containerForm}
          containerSoftClosed={containerSoftClosed}
          containerView={containerView}
          contextMenu={contextMenu}
          desktopDrag={desktopDrag}
          doc={doc}
          downloadSettings={downloadSettings}
          dropContainerHiddenItemId={dropContainerHiddenItemId}
          editing={editing}
          editingContainer={editingContainer}
          form={form}
          groupEditorOpen={groupEditorOpen}
          groupForm={groupForm}
          identities={identities}
          identityDialog={identityDialog}
          identityName={identityName}
          itemSpace={itemSpace}
          phase={phase}
          selectedGroup={selectedGroup}
          settingsOpen={settingsOpen}
          spaceEditor={spaceEditor}
          status={status}
          visibleIconLayout={visibleIconLayout}
          webIconDiscoveryProgress={webIconDiscovery.progress}
          webviewSettings={webviewSettings}
          onChangeContainerForm={setContainerForm}
          onChangeGroupForm={setGroupForm}
          onChangeIdentityName={setIdentityName}
          onChangeItemForm={updateItemForm}
          onChangeItemIconDraft={iconDraft.updateFormIconDraft}
          onChangeItemSpace={setItemSpace}
          onClearWallpaper={() => void mutations.saveDesktopWallpaper(null)}
          onCloseConfirm={() => setConfirm(null)}
          onCloseContainerDialog={() => { setContainerEditorOpen(false); setEditingContainer(null) }}
          onCloseContainerDropView={() => setContainerDropViewState(null)}
          onCloseContainerView={() => setContainerView(null)}
          onCloseContextMenu={closeContextMenu}
          onCloseGroupDialog={() => setGroupEditorOpen(false)}
          onCloseIdentityDialog={() => setIdentityDialog(null)}
          onCloseItemDialog={closeItemDialog}
          onCloseSettings={() => setSettingsOpen(false)}
          onCloseSpaceEditor={() => setSpaceEditor(null)}
          onContainerGridReady={drag.handleContainerGridReady}
          onContainerItemDragCancel={drag.handleContainerItemDragCancel}
          onContainerItemDragEnd={drag.handleContainerItemDragEnd}
          onContainerItemDragMove={drag.handleContainerItemDragMove}
          onContainerItemDragStart={drag.handleContainerItemDragStart}
          onCopyItemToGroup={(item, targetGroupId) => void mutations.copyItemToGroup(item, targetGroupId)}
          onCreateContainer={openAddContainer}
          onCreateGroup={() => openGroupEditor()}
          onCreateItemFromContextMenu={createItemFromContextMenu}
          onFetchWebIcons={() => void iconDraft.fetchFormWebIcons()}
          onMoveGroup={groupOrder => void mutations.saveGroupOrder(groupOrder)}
          onMoveItemToContainer={(item, containerId) => void mutations.saveItemContainer([item.id], containerId)}
          onMoveItemToGroup={(item, targetGroupId) => void mutations.moveItemToGroup(item, targetGroupId)}
          onOpenAddIdentity={openAddIdentity}
          onOpenContainerBlankContextMenu={openContainerBlankContextMenu}
          onOpenContainerItemContextMenu={openContainerItemContextMenu}
          onOpenDesktopEntry={openDesktopEntry}
          onOpenDownloadDir={() => void mutations.openDownloadDir()}
          onOpenEditContainer={openEditContainer}
          onOpenEditItem={openEdit}
          onOpenItem={item => void mutations.openItem(item)}
          onPasteIconImage={() => void iconDraft.pasteFormIconImage()}
          onPickDataDir={() => void pickDataDir()}
          onPickDownloadDir={() => void mutations.pickDownloadDir()}
          onPickIconImage={() => void pickFormIconImage()}
          onPickWallpaper={() => void pickWallpaperImage()}
          onPlaceContainerItems={(containerId, patches) => void mutations.placeContainerItems(containerId, null, patches)}
          onPreviewIconLayout={setIconLayoutDraft}
          onRemoveContainer={container => void mutations.removeContainer(container)}
          onRemoveFromContainer={item => void mutations.saveItemContainer([item.id], '')}
          onRemoveGroup={group => void mutations.removeGroup(group)}
          onRemoveIdentity={spaceId => void mutations.removeIdentity(spaceId)}
          onRemoveItem={(item, deleteBrowserSpace) => void mutations.removeItem(item, deleteBrowserSpace)}
          onRemoveWallpaperPreset={id => void mutations.removeDesktopWallpaperPreset(id)}
          onRenameContainer={mutations.renameContainer}
          onRequestConfirm={setConfirm}
          onResetDownloadDir={() => void mutations.resetDownloadDir()}
          onRestart={() => void connect()}
          onSaveContainer={() => void mutations.saveContainer()}
          onSaveGroup={() => void mutations.saveGroup()}
          onSaveIconLayout={layout => void mutations.saveDesktopIconLayout(layout)}
          onSaveIdentity={() => void mutations.saveIdentity()}
          onSaveItem={() => void mutations.saveItem()}
          onSaveSpace={saveSpace}
          onSaveWallpaperPresetView={(id, view) => void mutations.saveDesktopWallpaperPresetView(id, view)}
          onSaveWebviewSettings={mutations.saveVideoSpeedSettings}
          onSelectIconCandidate={iconDraft.selectFormIconCandidate}
          onSelectWallpaperPreset={id => void mutations.selectDesktopWallpaperPreset(id)}
          onSetSpaceEditor={setSpaceEditor}
        />
      </Box>
    </Box>
  )
})
