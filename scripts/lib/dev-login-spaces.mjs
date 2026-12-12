// 预览只模拟登录空间的资料与引用关系，随隔离工作区持久化，不访问桌面浏览数据。
function siteUrl(url) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('站点空间需要 HTTP 或 HTTPS 网址')
  return parsed
}

function details(input) {
  const name = String(input.name ?? '').trim().slice(0, 80)
  if (!name) throw new Error('登录空间名称不能为空')
  return { name, description: String(input.description ?? '').trim().slice(0, 200) }
}

export function listLoginSpaces(doc) {
  return (doc.identities ?? []).map(space => ({
    ...space,
    usedBy: doc.workspace.items.filter(item => item.browserSpaceId === space.spaceId).map(({ id, name }) => ({ id, name })),
  }))
}

export function createLoginSpace(doc, input) {
  const { scope } = input
  if (scope !== 'site' && scope !== 'global') throw new Error('请选择登录空间类型')
  const url = scope === 'global' ? '' : siteUrl(input.url).origin
  const createdAtMs = Date.now()
  const spaces = doc.identities ??= []
  let id = createdAtMs
  while (spaces.some(space => space.spaceId === `space-${id}`) || doc.workspace.items.some(item => item.browserSpaceId === `space-${id}`)) id++
  const spaceId = `space-${id}`
  spaces.push({ spaceId, scope, url, createdAtMs, ...details(input) })
  return spaceId
}

function findSpace(doc, id) {
  const space = doc.identities?.find(space => space.spaceId === id)
  if (!space || !id) throw new Error('登录空间不存在，请重新选择')
  return space
}

export function saveLoginSpace(doc, input) {
  Object.assign(findSpace(doc, input.spaceId), details(input))
}

export function removeLoginSpace(doc, spaceId) {
  const space = findSpace(doc, spaceId)
  if (space.scope === 'global' && doc.workspace.items.some(item => item.browserSpaceId === spaceId)) {
    throw new Error('仍有图标使用这个全局空间，请更改这些图标的登录空间后重试')
  }
  doc.identities = doc.identities.filter(current => current.spaceId !== spaceId)
}

export function resolveLoginSpace(doc, input, item, previous) {
  const id = String(input.browserSpaceId ?? previous?.browserSpaceId ?? '').trim()
  if (!id) return input.independentBrowserSpace ? createLoginSpace(doc, { scope: 'site', name: item.name, url: item.target.url }) : ''
  const target = siteUrl(item.target.url)
  if (id === previous?.browserSpaceId && siteUrl(previous.target.url).host === target.host) return id
  const space = findSpace(doc, id)
  if (space.scope === 'site' && siteUrl(space.url).host !== target.host) throw new Error('所选站点空间与网址不匹配，请重新选择登录空间')
  return id
}

export function clearUnusedSite(doc, spaceId) {
  if (!spaceId || doc.workspace.items.some(item => item.browserSpaceId === spaceId)) return
  if (doc.identities?.some(space => space.spaceId === spaceId && space.scope === 'site')) removeLoginSpace(doc, spaceId)
}
