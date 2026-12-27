import type * as React from 'react'
import type { BrowserDownloadSettings } from '../browserDownloads'
import type { WebviewSettings } from '../webviewSettings'
import { URL_CATEGORY } from './categoryRegistry'
import { parseClipboardTextTarget } from './clipboardTextTarget'
import {
  openBrowserDownloadDir,
  pickBrowserDownloadDir,
  resetBrowserDownloadDir,
  saveWebviewSettings,
} from './collectionsClient'
import { applyContainerItemDesktopExtractionView } from './containerExtractDragState'
import { upsertDesktopWallpaperPresetView } from './desktopWallpaperPresets'
import type { ContainerGridPlacement } from './folder-grid/ContainerGridCanvas'
import type { DesktopGridLayoutPatch } from './folder-grid/FolderGridCanvas'
import { normalizeDesktopIconLayout } from './folder-grid/iconLayout'
import { groupIdForPage } from './groupMembership'
import { resolveGroupSelection } from './groupSelection'
import { assertItemCreationTarget } from './itemCreationTarget'
import type {
  CollectionContainer,
  CollectionGroup,
  CollectionItem,
  CollectionItemFormState,
  ConfirmState,
  ContainerFormState,
  ContextMenuState,
  DesktopAsset,
  DesktopIcon,
  DesktopIconLayout,
  DesktopWallpaper,
  DesktopWallpaperView,
  DirectClient,
  GroupFormState,
  WebIconDiscoveryResult,
  WorkspaceView,
} from './types'
import { createGroupID, createID, deriveNameFromTarget, errorMessage } from './utils'

type ToastSeverity = 'success' | 'info' | 'warning' | 'error'

export type CollectionsMutationsArgs = {
  client: DirectClient | null
  doc: WorkspaceView
  groupId: string
  editing: CollectionItem | null
  form: CollectionItemFormState
  itemSpace: string
  groupForm: GroupFormState
  containerForm: ContainerFormState
  editingContainer: CollectionContainer | null
  containerView: CollectionContainer | null
  containerDropViewRef: React.MutableRefObject<CollectionContainer | null>
  identityDialog: { source: CollectionItem } | null
  identityName: string
  setBusy: React.Dispatch<React.SetStateAction<boolean>>
  setDoc: React.Dispatch<React.SetStateAction<WorkspaceView>>
  setEditing: React.Dispatch<React.SetStateAction<CollectionItem | null>>
  setSearch: React.Dispatch<React.SetStateAction<string>>
  setConfirm: React.Dispatch<React.SetStateAction<ConfirmState>>
  setContextMenu: React.Dispatch<React.SetStateAction<ContextMenuState>>
  setGroupEditorOpen: React.Dispatch<React.SetStateAction<boolean>>
  setContainerEditorOpen: React.Dispatch<React.SetStateAction<boolean>>
  setEditingContainer: React.Dispatch<React.SetStateAction<CollectionContainer | null>>
  setContainerView: React.Dispatch<React.SetStateAction<CollectionContainer | null>>
  setContainerDropViewState: (next: CollectionContainer | null) => void
  setIconLayoutDraft: React.Dispatch<React.SetStateAction<DesktopIconLayout | null>>
  setIdentityDialog: React.Dispatch<React.SetStateAction<{ source: CollectionItem } | null>>
  setIdentityName: React.Dispatch<React.SetStateAction<string>>
  setDownloadSettings: React.Dispatch<React.SetStateAction<BrowserDownloadSettings | null>>
  setWebviewSettings: React.Dispatch<React.SetStateAction<WebviewSettings>>
  cancelWebIconDiscovery: () => void
  refreshIdentities: () => Promise<void>
  selectResolvedGroup: (resolvedGroupId: string) => void
  showToast: (message: string, severity?: ToastSeverity) => void
}

export function useCollectionsMutations(args: CollectionsMutationsArgs) {
  const {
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
  } = args

  async function resolveFormDraftIcon(): Promise<DesktopIcon | null> {
    if (!form.icon.draftDataUrl) return form.icon.draftIcon
    if (!client) throw new Error('收藏数据通道未连接，无法保存图标')
    const asset = await client.request<DesktopAsset>('collections.assets.import', { kind: 'icon', dataUrl: form.icon.draftDataUrl })
    return { kind: 'image', assetId: asset.id }
  }

  async function saveIdentity() {
    if (!client || !identityDialog) return
    setBusy(true)
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.items.add-identity', {
        id: identityDialog.source.id,
        name: identityName.trim(),
      })
      setDoc(nextDoc)
      setIdentityDialog(null)
      setIdentityName('')
      await refreshIdentities()
    } catch (e) {
      showToast(errorMessage(e, '创建账号身份失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function removeIdentity(spaceId: string) {
    if (!client) return
    setBusy(true)
    try {
      await client.request('collections.identity.remove', { spaceId })
      setConfirm(null)
      await refreshIdentities()
      showToast('登录空间已删除', 'success')
    } catch (e) {
      showToast(errorMessage(e, '删除登录空间失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function saveItem() {
    if (!client || !editing) return
    const category = URL_CATEGORY
    const targetValue = form.target.trim()
    const targetError = category.validateTarget(targetValue)
    if (targetError) { showToast(targetError, 'error'); return }
    const name = (form.name.trim() || deriveNameFromTarget(targetValue)).trim()
    if (!name) { showToast('名称不能为空', 'error'); return }
    cancelWebIconDiscovery()
    setBusy(true)
    try {
      let targetGroupId = groupIdForPage(form.groupId)
      const newGroupName = form.newGroupName.trim()
      if (editing.containerId) {
        if (newGroupName) { showToast('收纳夹内项目跟随收纳夹分组，不能新建分组', 'error'); return }
        try { assertItemCreationTarget(doc, { groupId: targetGroupId, containerId: editing.containerId }) }
        catch (e) { showToast(errorMessage(e, '收纳夹内项目必须属于收纳夹所在分组'), 'error'); return }
      }
      let targetDoc = doc
      if (newGroupName) {
        const newGroupId = createGroupID()
        const afterGroupAdd = await client.request<WorkspaceView>('collections.groups.add', { group: { id: newGroupId, name: newGroupName } })
        setDoc(afterGroupAdd)
        targetDoc = afterGroupAdd
        targetGroupId = newGroupId
      }
      if (!newGroupName && !doc.groups.some(group => group.id === targetGroupId)) { showToast('请选择有效分组', 'error'); return }
      assertItemCreationTarget(targetDoc, { groupId: targetGroupId, containerId: editing.containerId })
      const now = Date.now()
      const nowText = new Date(now).toISOString()
      const draftIcon = await resolveFormDraftIcon()
      const payload = {
        id: editing.id || createID(),
        name,
        target: category.buildTarget(targetValue),
        groupId: targetGroupId,
        pageOrder: editing.pageOrder,
        containerId: editing.containerId,
        createdAt: editing.createdAt || nowText,
        updatedAt: nowText,
        createdAtMs: editing.createdAtMs || now,
        updatedAtMs: now,
        layout: editing.layout,
        icon: draftIcon,
        browserSpaceId: itemSpace,
      }
      const nextDoc = await client.request<WorkspaceView>(editing.id ? 'collections.items.update' : 'collections.items.add', { item: payload })
      setDoc(nextDoc); setEditing(null)
      await refreshIdentities()
      if (newGroupName) selectResolvedGroup(targetGroupId)
    } catch (e) { showToast(errorMessage(e, `保存${category.singularLabel}失败`), 'error') } finally { setBusy(false) }
  }

  async function firstClipboardIcon(url: string): Promise<DesktopIcon> {
    if (!client) throw new Error('收藏数据通道未连接')
    const result = await client.request<WebIconDiscoveryResult>('collections.web-icons.discover', { url })
    const candidate = result.candidates[0]
    if (!candidate?.assetId) throw new Error('未发现可用网页图标')
    return { kind: 'image', assetId: candidate.assetId }
  }

  async function createItemFromClipboardText(text: string) {
    if (!client) return
    const parsed = parseClipboardTextTarget(text)
    if (!parsed) {
      showToast('不支持此粘贴内容：仅支持 http/https 网址', 'warning')
      return
    }
    setBusy(true); setContextMenu(null)
    try {
      const targetGroupId = resolveGroupSelection(doc, groupId)
      if (!targetGroupId) throw new Error('请先创建分组，再粘贴创建图标')
      const now = Date.now()
      const itemId = createID()
      let nextDoc = await client.request<WorkspaceView>('collections.items.add', { item: {
        id: itemId,
        name: parsed.name.trim() || deriveNameFromTarget(parsed.target),
        target: URL_CATEGORY.buildTarget(parsed.target),
        groupId: targetGroupId,
        pageOrder: 0,
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
        createdAtMs: now,
        updatedAtMs: now,
        icon: null,
      } })
      let warning: string | undefined
      try {
        const icon = await firstClipboardIcon(parsed.target)
        nextDoc = await client.request<WorkspaceView>('collections.icon.save', { id: itemId, icon })
      } catch (e) {
        warning = `自动图标获取失败：${errorMessage(e, '未知错误')}`
      }
      setDoc(nextDoc)
      setSearch('')
      showToast(warning ? `已创建网址：${parsed.name}；${warning}` : `已创建网址并应用图标：${parsed.name}`, warning ? 'warning' : 'success')
    } catch (e) {
      showToast(errorMessage(e, '粘贴内容不支持创建图标'), 'warning')
    } finally { setBusy(false) }
  }

  async function removeItem(item: CollectionItem, deleteBrowserSpace: boolean) {
    if (!client) return
    setBusy(true)
    try { setDoc(await client.request<WorkspaceView>('collections.items.remove', { id: item.id, deleteBrowserSpace })); setConfirm(null); setContextMenu(null); await refreshIdentities() }
    catch (e) { showToast(errorMessage(e, `删除${URL_CATEGORY.singularLabel}失败`), 'error') }
    finally { setBusy(false) }
  }

  async function openItem(item: CollectionItem) {
    if (!client) return
    setBusy(true); setContextMenu(null)
    try { await client.request('collections.items.open', { id: item.id }) }
    catch (e) { showToast(errorMessage(e, URL_CATEGORY.openError), 'error') }
    finally { setBusy(false) }
  }

  async function moveItemToGroup(item: CollectionItem, targetGroupId: string) {
    if (!client || item.groupId === targetGroupId) return
    setBusy(true)
    try { setDoc(await client.request<WorkspaceView>('collections.items.move-to-group', { id: item.id, groupId: targetGroupId })); setContextMenu(null) }
    catch (e) { showToast(errorMessage(e, '移动到分组失败'), 'error') }
    finally { setBusy(false) }
  }

  async function copyItemToGroup(item: CollectionItem, targetGroupId: string) {
    if (!client || item.groupId === targetGroupId) return
    setBusy(true)
    try { setDoc(await client.request<WorkspaceView>('collections.items.copy-to-group', { id: item.id, groupId: targetGroupId })); setContextMenu(null); await refreshIdentities() }
    catch (e) { showToast(errorMessage(e, '复制到分组失败'), 'error') }
    finally { setBusy(false) }
  }

  async function saveItemContainer(ids: string[], containerId: string) {
    if (!client || !ids.length) return
    setBusy(true)
    try { setDoc(await client.request<WorkspaceView>('collections.items.container.save', { ids, containerId })); setContextMenu(null) }
    catch (e) { showToast(errorMessage(e, '移动到收纳夹失败'), 'error') }
    finally { setBusy(false) }
  }

  async function createContainerFromItems(sourceItemId: string, targetItemId: string, layout: NonNullable<CollectionItem['layout']>) {
    if (!client) return
    setBusy(true)
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.containers.create-from-items', { sourceItemId, targetItemId, layout })
      setDoc(nextDoc)
      const movedItem = nextDoc.items.find(item => item.id === sourceItemId)
      const nextContainer = movedItem?.containerId ? nextDoc.containers.find(container => container.id === movedItem.containerId) : null
      setContainerDropViewState(null)
      if (nextContainer) setContainerView(nextContainer)
    } catch (e) { showToast(errorMessage(e, '自动创建收纳夹失败'), 'error') }
    finally { setBusy(false) }
  }

  async function placeContainerItems(containerId: string, movedId: string | null, placements: ContainerGridPlacement[]) {
    if (!client || !placements.length) return
    const previousDoc = doc
    setDoc(current => ({
      ...current,
      items: current.items.map(item => {
        const placement = placements.find(currentPlacement => currentPlacement.id === item.id)
        if (!placement && item.id !== movedId) return item
        return {
          ...item,
          containerId: item.id === movedId ? containerId : item.containerId,
          containerLayout: placement?.layout ?? item.containerLayout,
        }
      }),
    }))
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.container.items.place', { containerId, movedId: movedId || undefined, items: placements })
      setDoc(nextDoc)
    } catch (e) {
      setDoc(previousDoc)
      showToast(errorMessage(e, '保存收纳夹布局失败'), 'error')
    }
  }

  async function saveDesktopLayouts(patches: DesktopGridLayoutPatch[]) {
    if (!client || patches.length === 0) return
    const previousDoc = doc
    setDoc(current => ({
      ...current,
      items: current.items.map(item => {
        const patch = patches.find(currentPatch => currentPatch.kind === 'item' && currentPatch.id === item.id)
        return patch ? { ...item, layout: patch.layout } : item
      }),
      containers: current.containers.map(container => {
        const patch = patches.find(currentPatch => currentPatch.kind === 'container' && currentPatch.id === container.id)
        return patch ? { ...container, layout: patch.layout } : container
      }),
    }))
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.desktop.layout.save', { groupId, items: patches })
      setDoc(nextDoc)
    } catch (e) {
      setDoc(previousDoc)
      showToast(errorMessage(e, '保存桌面布局失败'), 'error')
    }
  }

  async function extractContainerItemToDesktop(containerId: string, itemId: string, patches: DesktopGridLayoutPatch[]) {
    if (!client || patches.length === 0) return
    const previousDoc = doc
    const previousContainerView = containerView
    let optimisticDoc: WorkspaceView
    try {
      optimisticDoc = applyContainerItemDesktopExtractionView(doc, containerId, itemId, patches)
    } catch (e) {
      showToast(errorMessage(e, '移出到桌面失败'), 'error')
      return
    }
    setContainerDropViewState(null)
    setContainerView(null)
    setDoc(optimisticDoc)
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.container.item.extract-to-desktop', { containerId, itemId, items: patches })
      setDoc(nextDoc)
    } catch (e) {
      setDoc(previousDoc)
      setContainerView(previousContainerView)
      showToast(errorMessage(e, '移出到桌面失败'), 'error')
    }
  }

  async function saveGroup() {
    if (!client) return
    const name = groupForm.name.trim()
    if (!name) { showToast('分组名称不能为空', 'error'); return }
    const id = groupForm.id || createGroupID()
    setBusy(true)
    try {
      const method = groupForm.id ? 'collections.groups.update' : 'collections.groups.add'
      setDoc(await client.request<WorkspaceView>(method, { group: { id, name } }))
      setGroupEditorOpen(false)
    } catch (e) { showToast(errorMessage(e, '保存分组失败'), 'error') } finally { setBusy(false) }
  }

  async function removeGroup(group: CollectionGroup) {
    if (!client) return
    setBusy(true)
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.groups.remove', { id: group.id })
      setDoc(nextDoc); setConfirm(null); setGroupEditorOpen(false)
      if (groupId === group.id) selectResolvedGroup(resolveGroupSelection(nextDoc, ''))
    } catch (e) { showToast(errorMessage(e, '删除分组失败'), 'error') } finally { setBusy(false) }
  }

  async function saveGroupOrder(groupOrder: string[]) {
    if (!client) return
    setBusy(true)
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.groups.order.save', { groupOrder })
      setDoc(nextDoc)
      selectResolvedGroup(resolveGroupSelection(nextDoc, groupId))
    } catch (e) { showToast(errorMessage(e, '保存分组顺序失败'), 'error') } finally { setBusy(false) }
  }

  async function saveContainer() {
    if (!client) return
    const name = containerForm.name.trim()
    if (!name) { showToast('收纳夹名称不能为空', 'error'); return }
    setBusy(true)
    try {
      const id = editingContainer?.id || createID()
      const now = Date.now()
      const nowText = new Date(now).toISOString()
      const targetGroupId = editingContainer?.groupId || resolveGroupSelection(doc, groupId)
      if (!targetGroupId) { showToast('请先创建分组，再添加收纳夹', 'error'); return }
      const payload: CollectionContainer = {
        id,
        name,
        groupId: targetGroupId,
        pageOrder: editingContainer?.pageOrder || 0,
        createdAt: editingContainer?.createdAt || nowText,
        updatedAt: nowText,
        createdAtMs: editingContainer?.createdAtMs || now,
        updatedAtMs: now,
        layout: editingContainer?.layout,
      }
      const nextDoc = await client.request<WorkspaceView>(editingContainer ? 'collections.containers.update' : 'collections.containers.add', { container: payload })
      setDoc(nextDoc); setContainerEditorOpen(false); setEditingContainer(null)
    } catch (e) { showToast(errorMessage(e, '保存收纳夹失败'), 'error') } finally { setBusy(false) }
  }

  async function renameContainer(container: CollectionContainer, name: string) {
    if (!client) throw new Error('收藏数据通道未连接')
    const nextName = name.trim()
    if (!nextName) throw new Error('收纳夹名称不能为空')
    if (nextName === container.name) return
    setBusy(true)
    try {
      const now = Date.now()
      const nextDoc = await client.request<WorkspaceView>('collections.containers.update', { container: {
        ...container,
        name: nextName,
        updatedAt: new Date(now).toISOString(),
        updatedAtMs: now,
      } })
      setDoc(nextDoc)
      setContainerView(current => current?.id === container.id ? nextDoc.containers.find(item => item.id === container.id) || null : current)
      setContainerDropViewState(containerDropViewRef.current?.id === container.id ? nextDoc.containers.find(item => item.id === container.id) || null : containerDropViewRef.current)
    } catch (e) {
      const message = errorMessage(e, '重命名收纳夹失败')
      showToast(message, 'error')
      throw new Error(message)
    } finally { setBusy(false) }
  }

  async function removeContainer(container: CollectionContainer) {
    if (!client) return
    setBusy(true)
    try { setDoc(await client.request<WorkspaceView>('collections.containers.remove', { id: container.id })); setConfirm(null); setContainerView(null); setContextMenu(null) }
    catch (e) { showToast(errorMessage(e, '删除收纳夹失败'), 'error') }
    finally { setBusy(false) }
  }

  async function saveDesktopWallpaper(wallpaper: DesktopWallpaper | null) {
    if (!client) return
    setBusy(true)
    try { setDoc(await client.request<WorkspaceView>('collections.desktop.wallpaper.save', { wallpaper })) }
    catch (e) { showToast(errorMessage(e, '保存壁纸失败'), 'error') }
    finally { setBusy(false) }
  }

  async function selectDesktopWallpaperPreset(presetId: string) {
    if (!doc.desktop.wallpaper || doc.desktop.wallpaper.activeId === presetId) return
    await saveDesktopWallpaper({ ...doc.desktop.wallpaper, activeId: presetId })
  }

  async function removeDesktopWallpaperPreset(presetId: string) {
    const wallpaper = doc.desktop.wallpaper
    if (!wallpaper) return
    const presets = wallpaper.presets.filter(preset => preset.id !== presetId)
    const activeId = wallpaper.activeId === presetId ? presets[0]?.id || '' : wallpaper.activeId
    await saveDesktopWallpaper(presets.length ? { activeId, presets } : null)
  }

  async function saveDesktopWallpaperPresetView(presetId: string, view: DesktopWallpaperView) {
    const wallpaper = doc.desktop.wallpaper
    if (!wallpaper) return
    await saveDesktopWallpaper(upsertDesktopWallpaperPresetView(wallpaper, presetId, view))
  }

  async function saveDesktopIconLayout(iconLayout: DesktopIconLayout) {
    if (!client) return
    setBusy(true)
    try {
      const nextDoc = await client.request<WorkspaceView>('collections.desktop.icon-layout.save', { iconLayout: normalizeDesktopIconLayout(iconLayout) })
      setDoc(nextDoc)
      setIconLayoutDraft(nextDoc.desktop.iconLayout)
    }
    catch (e) { setIconLayoutDraft(null); showToast(errorMessage(e, '保存图标布局失败'), 'error') }
    finally { setBusy(false) }
  }

  async function pickDownloadDir() {
    setBusy(true)
    try {
      const next = await pickBrowserDownloadDir()
      if (next) {
        setDownloadSettings(next)
        showToast('已更新浏览器下载目录', 'success')
      }
    } catch (e) {
      showToast(errorMessage(e, '更改浏览器下载目录失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function resetDownloadDir() {
    setBusy(true)
    try {
      const next = await resetBrowserDownloadDir()
      setDownloadSettings(next)
      showToast('已恢复默认下载目录', 'success')
    } catch (e) {
      showToast(errorMessage(e, '恢复默认下载目录失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function openDownloadDir() {
    try {
      await openBrowserDownloadDir()
    } catch (e) {
      showToast(errorMessage(e, '打开下载目录失败'), 'error')
    }
  }

  async function saveVideoSpeedSettings(nextSettings: WebviewSettings): Promise<WebviewSettings> {
    const saved = await saveWebviewSettings(nextSettings)
    setWebviewSettings(saved)
    return saved
  }

  return {
    saveIdentity,
    removeIdentity,
    saveItem,
    createItemFromClipboardText,
    removeItem,
    openItem,
    moveItemToGroup,
    copyItemToGroup,
    saveItemContainer,
    createContainerFromItems,
    placeContainerItems,
    saveDesktopLayouts,
    extractContainerItemToDesktop,
    saveGroup,
    removeGroup,
    saveGroupOrder,
    saveContainer,
    renameContainer,
    removeContainer,
    saveDesktopWallpaper,
    selectDesktopWallpaperPreset,
    removeDesktopWallpaperPreset,
    saveDesktopWallpaperPresetView,
    saveDesktopIconLayout,
    pickDownloadDir,
    resetDownloadDir,
    openDownloadDir,
    saveVideoSpeedSettings,
  }
}
