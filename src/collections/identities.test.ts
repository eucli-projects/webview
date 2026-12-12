import { describe, expect, it } from 'vitest'
import { defaultIdentity, identityOptionsForUrl, identitySelection } from './identities'
import type { CollectionItem, IdentityInfo } from './types'

const builtin = defaultIdentity([])
const work: IdentityInfo = { ...builtin, name: '工作', spaceId: 'work' }
const site: IdentityInfo = { ...work, scope: 'site', name: '账号 B', url: 'https://a.example:443/path', spaceId: 'site' }
const spaces = [builtin, work, site]
const icon: CollectionItem = {
  id: 'a', name: 'A', groupId: 'g', pageOrder: 0, target: { kind: 'url', url: 'https://a.example' },
  createdAt: '', updatedAt: '', createdAtMs: 0, updatedAtMs: 0, browserSpaceId: 'site',
}

describe('登录空间选择', () => {
  it('新建默认选中内置空间；默认使用关系统计兼容缺省和空标识', () => {
    expect(identitySelection(spaces, '', '', null).selected).toBe(builtin)
    const items = [icon, { ...icon, id: 'b', browserSpaceId: '' }, { ...icon, id: 'c', browserSpaceId: undefined }]
    expect(defaultIdentity(items).usedBy.map(usage => usage.id)).toEqual(['b', 'c'])
  })

  it('按主机及非默认端口过滤，网址未填时可以选择全局空间', () => {
    expect(identityOptionsForUrl(spaces, 'http://A.example/page')).toEqual(spaces)
    for (const url of ['', 'invalid', 'https://b.example', 'https://sub.a.example', 'https://a.example:8443']) {
      expect(identityOptionsForUrl(spaces, url)).toEqual([builtin, work])
    }
  })

  it('改成另一站点需要重新选择，不静默切换到默认账号', () => {
    const invalid = identitySelection(spaces, 'https://b.example', 'site', icon)
    expect(invalid.valid).toBe(false)
    expect(invalid.options).not.toContain(site)
    expect(identitySelection(spaces, 'https://b.example', 'work', icon).valid).toBe(true)
    expect(identitySelection(spaces, 'https://b.example', '', icon).valid).toBe(true)
  })

  it('旧站点清空登录数据后只保留原图标身份，不供新图标复用', () => {
    const url = 'https://a.example/new'
    expect(identitySelection([builtin], url, 'site', icon).valid).toBe(true)
    expect(identitySelection([builtin], url, 'site', null).valid).toBe(false)
  })
})
