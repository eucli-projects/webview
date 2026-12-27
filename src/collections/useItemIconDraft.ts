import type * as React from 'react'
import { URL_CATEGORY } from './categoryRegistry'
import { clipboardImageDataUrlFromClipboard } from './clipboardImage'
import {
  iconAppearanceCandidateFromWebIcon,
  importedIconCandidateId,
  upsertIconCandidate,
  upsertIconCandidates,
} from './iconAppearanceModel'
import type {
  CollectionItem,
  CollectionItemFormState,
  DesktopAsset,
  DesktopIcon,
  DirectClient,
  IconAppearanceCandidate,
  WebIconDiscoveryProgress,
  WebIconDiscoveryResult,
} from './types'
import { errorMessage } from './utils'
import type { WebIconDiscoverySession } from './webIconDiscoverySession'

type WebIconDiscoveryHandle = {
  progress: WebIconDiscoveryProgress
  start(): WebIconDiscoverySession
  isCurrent(session: WebIconDiscoverySession): boolean
  reportCandidate(session: WebIconDiscoverySession): void
  finish(session: WebIconDiscoverySession): boolean
  cancel(): void
}

type ToastSeverity = 'success' | 'info' | 'warning' | 'error'

export type ItemIconDraftArgs = {
  client: DirectClient | null
  editing: CollectionItem | null
  form: CollectionItemFormState
  webIconDiscovery: WebIconDiscoveryHandle
  webIconAutoSelectRef: React.MutableRefObject<boolean>
  setBusy: React.Dispatch<React.SetStateAction<boolean>>
  setForm: React.Dispatch<React.SetStateAction<CollectionItemFormState>>
  showToast: (message: string, severity?: ToastSeverity) => void
}

export function useItemIconDraft(args: ItemIconDraftArgs) {
  const {
    client,
    editing,
    form,
    webIconDiscovery,
    webIconAutoSelectRef,
    setBusy,
    setForm,
    showToast,
  } = args

  function updateFormIconDraft(icon: DesktopIcon | null) {
    webIconAutoSelectRef.current = false
    setForm(current => ({
      ...current,
      icon: { ...current.icon, draftIcon: icon, draftCandidateId: undefined, draftDataUrl: undefined },
    }))
  }

  function selectFormIconCandidate(candidate: IconAppearanceCandidate) {
    webIconAutoSelectRef.current = false
    setForm(current => ({
      ...current,
      icon: {
        ...current.icon,
        draftIcon: candidate.icon || null,
        draftCandidateId: candidate.id,
        draftDataUrl: candidate.dataUrl,
      },
    }))
  }

  async function importIconDataUrl(dataUrl: string, label: string) {
    if (!client || !editing) return
    webIconAutoSelectRef.current = false
    const asset = await client.request<DesktopAsset>('collections.assets.import', { kind: 'icon', dataUrl })
    const icon: DesktopIcon = { kind: 'image', assetId: asset.id }
    setForm(current => ({
      ...current,
      icon: {
        draftIcon: icon,
        candidates: upsertIconCandidate(current.icon.candidates, { id: importedIconCandidateId(asset.id), label, icon }),
      },
    }))
  }

  async function pasteFormIconImage() {
    if (!client || !editing) return
    setBusy(true)
    try {
      const dataUrl = await clipboardImageDataUrlFromClipboard()
      await importIconDataUrl(dataUrl, '剪贴板图片')
    } catch (e) { showToast(errorMessage(e, '粘贴剪贴板图片失败'), 'error') }
    finally { setBusy(false) }
  }

  async function fetchFormWebIcons() {
    if (!client || !editing) return
    const target = form.target.trim()
    const targetError = URL_CATEGORY.validateTarget(target)
    if (targetError) { showToast(targetError, 'error'); return }
    const session = webIconDiscovery.start()
    webIconAutoSelectRef.current = true
    try {
      const result = await client.request<WebIconDiscoveryResult>('collections.web-icons.discover', { url: target }, {
        signal: session.abortController.signal,
        onProgress: (event, payload) => {
          if (event !== 'candidate') throw new Error(`未知网页图标进度事件: ${event}`)
          if (!webIconDiscovery.isCurrent(session)) return
          const iconCandidate = iconAppearanceCandidateFromWebIcon(payload)
          setForm(current => {
            const candidates = upsertIconCandidate(current.icon.candidates, iconCandidate)
            const shouldSelectCandidate = webIconAutoSelectRef.current
            if (shouldSelectCandidate) webIconAutoSelectRef.current = false
            return {
              ...current,
              icon: {
                ...current.icon,
                draftIcon: shouldSelectCandidate ? iconCandidate.icon || null : current.icon.draftIcon,
                draftCandidateId: shouldSelectCandidate ? iconCandidate.id : current.icon.draftCandidateId,
                draftDataUrl: shouldSelectCandidate ? iconCandidate.dataUrl : current.icon.draftDataUrl,
                candidates,
              },
            }
          })
          webIconDiscovery.reportCandidate(session)
        },
      })
      if (!webIconDiscovery.isCurrent(session)) return
      if (!result.candidates.length) throw new Error('未发现可用网页图标')
      const iconCandidates = result.candidates.map(iconAppearanceCandidateFromWebIcon)
      setForm(current => {
        const candidates = upsertIconCandidates(current.icon.candidates, iconCandidates)
        const selectedCandidate = iconCandidates.find(candidate => candidate.id === current.icon.draftCandidateId) || (webIconAutoSelectRef.current ? iconCandidates[0] : null)
        if (selectedCandidate && webIconAutoSelectRef.current) webIconAutoSelectRef.current = false
        if (!selectedCandidate) return { ...current, icon: { ...current.icon, candidates } }
        return { ...current, icon: { ...current.icon, draftIcon: selectedCandidate.icon || null, draftCandidateId: selectedCandidate.id, draftDataUrl: selectedCandidate.dataUrl, candidates } }
      })
    } catch (e) {
      if (webIconDiscovery.isCurrent(session)) showToast(errorMessage(e, '获取网页图标失败'), 'error')
    } finally {
      if (webIconDiscovery.finish(session)) webIconAutoSelectRef.current = false
    }
  }

  return {
    updateFormIconDraft,
    selectFormIconCandidate,
    importIconDataUrl,
    pasteFormIconImage,
    fetchFormWebIcons,
  }
}
