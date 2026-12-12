import assert from 'node:assert/strict'
import test from 'node:test'
import { clearUnusedSite, createLoginSpace, listLoginSpaces, removeLoginSpace, resolveLoginSpace, saveLoginSpace } from '../lib/dev-login-spaces.mjs'

const item = (id, url, browserSpaceId) => ({ id, name: id, target: { url }, browserSpaceId })

test('预览：独立全局空间跨网站复用、重载与引用保护', () => {
  const doc = { workspace: { items: [] } }
  const id = createLoginSpace(doc, { name: '空间一', scope: 'global' })
  const other = createLoginSpace(doc, { name: '空间二', scope: 'global' })
  assert.notEqual(id, other)
  for (const icon of [item('a', 'https://a.example', id), item('b', 'https://b.example', id)]) {
    assert.equal(resolveLoginSpace(doc, icon, icon), id)
    doc.workspace.items.push(icon)
  }
  assert.throws(() => removeLoginSpace(doc, id), /仍有图标/)
  saveLoginSpace(doc, { spaceId: id, name: '工作', description: '备注' })
  const [space] = listLoginSpaces(JSON.parse(JSON.stringify(doc)))
  assert.equal(space.scope, 'global')
  assert.equal(space.name, '工作')
  assert.equal(space.usedBy.length, 2)
  doc.workspace.items = []
  clearUnusedSite(doc, id)
  assert.equal(listLoginSpaces(doc).length, 2)
  removeLoginSpace(doc, id)
  assert.equal(listLoginSpaces(doc)[0].spaceId, other)
  assert.throws(() => removeLoginSpace(doc, ''))
})

test('预览：右键创建站点空间，限制跨站换绑，支持解绑与最后一个图标清理', () => {
  const doc = { workspace: { items: [] } }
  const source = item('a', 'https://site.example/a')
  const id = resolveLoginSpace(doc, { independentBrowserSpace: true }, source)
  const current = { ...source, browserSpaceId: id }
  const sameSite = item('b', 'https://SITE.example/b', id)
  assert.equal(resolveLoginSpace(doc, sameSite, sameSite), id)
  assert.equal(resolveLoginSpace(doc, { browserSpaceId: '' }, current, current), '')
  assert.throws(() => resolveLoginSpace(doc, current, item('a', 'https://other.example'), current), /不匹配/)
  clearUnusedSite(doc, id)
  assert.deepEqual(listLoginSpaces(doc), [])
})
