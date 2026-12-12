import type { CollectionItem, IdentityInfo, IdentityScope } from './types'

export type IdentityEditor =
  | { kind: 'create'; scope: IdentityScope; url: string; onCreated?(spaceId: string): void }
  | { kind: 'details'; identity: IdentityInfo }

export function defaultIdentity(items: CollectionItem[]): IdentityInfo {
  return {
    scope: 'global', spaceId: '', name: '默认空间', url: '', description: '', createdAtMs: 0,
    usedBy: items.filter(item => !item.browserSpaceId).map(({ id, name }) => ({ id, name })),
  }
}

/** host 包含非默认端口；路径、查询参数和协议不参与站点匹配。 */
export function identityHost(url: string): string {
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.host.toLowerCase() : ''
  } catch {
    return ''
  }
}

export function identityDisplayName(identity: IdentityInfo): string {
  return identity.name || identity.spaceId
}

export function identityScopeLabel(scope: IdentityScope): string {
  return scope === 'global' ? '全局空间' : '站点空间'
}

/** 改网址后，原选择不能放宽新网址的可选范围。 */
export function identityOptionsForUrl(identities: IdentityInfo[], url: string): IdentityInfo[] {
  const host = identityHost(url)
  return identities.filter(identity => identity.scope === 'global' || (host !== '' && identityHost(identity.url) === host))
}

export function identitySelection(identities: IdentityInfo[], url: string, spaceId: string, editing: CollectionItem | null) {
  const options = identityOptionsForUrl(identities, url)
  const selected = identities.find(identity => identity.spaceId === spaceId)
  // 保留旧版已清空站点数据、仍带身份的原图标；不能把该身份选给其他站点。
  const unchanged = editing?.browserSpaceId === spaceId && identityHost(editing.target.url) === identityHost(url)
  const selectable = options.some(identity => identity.spaceId === spaceId)
  return { options, selected, valid: selectable || unchanged, selectable }
}

/** 创建时间的展示文本。 */
export function formatIdentityCreatedAt(createdAtMs: number): string {
  if (!createdAtMs) return '未知'
  const date = new Date(createdAtMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
