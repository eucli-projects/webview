import * as React from 'react'
import { defaultIdentity, type IdentityEditor } from './identities'
import { useToast } from './toast'
import type { CollectionItem, DirectClient, IdentityInfo } from './types'
import { errorMessage } from './utils'

/** 内置空间从图标派生；自定义空间由桌面端持久化，不依赖图标存活。 */
export function useIdentityRegistry(client: DirectClient | null, items: CollectionItem[], setBusy: (busy: boolean) => void) {
  const { showToast } = useToast()
  const [custom, setCustom] = React.useState<IdentityInfo[]>([])
  const [editor, setEditor] = React.useState<IdentityEditor | null>(null)
  const identities = React.useMemo(() => [defaultIdentity(items), ...custom], [custom, items])
  const revision = React.useRef(0)

  const refresh = React.useCallback(async () => {
    const request = ++revision.current
    if (!client) {
      setCustom([])
      return
    }
    try {
      const result = await client.request<IdentityInfo[]>('collections.identity.list')
      if (request === revision.current) setCustom(result)
    } catch (e) {
      if (request === revision.current) showToast(errorMessage(e, '读取登录空间失败'), 'error')
    }
  }, [client, showToast])

  React.useEffect(() => { void refresh() }, [refresh])

  async function save(name: string, description: string) {
    if (!client || !editor) return
    setBusy(true)
    try {
      if (editor.kind === 'create') {
        const spaceId = await client.request<string>('collections.identity.create', {
          scope: editor.scope, url: editor.url, name, description,
        })
        editor.onCreated?.(spaceId)
      } else {
        await client.request('collections.identity.save', { spaceId: editor.identity.spaceId, name, description })
      }
      setEditor(null)
      await refresh()
    } catch (e) {
      showToast(errorMessage(e, '保存登录空间失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  return { identities, editor, setEditor, save, refresh }
}
