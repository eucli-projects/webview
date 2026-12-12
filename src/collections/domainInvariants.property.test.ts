import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { groupContainerCount, groupIdForPage, groupItemCount, itemHasGroup, itemMatchesGroup } from './groupMembership'
import {
  resolveAdjacentGroupId,
  resolveGroupSelection,
  type GroupNavigationBoundary,
  type GroupNavigationDirection,
} from './groupSelection'
import {
  DEFAULT_DESKTOP_ICON_LAYOUT,
  DESKTOP_ICON_GAP_MAX,
  DESKTOP_ICON_GAP_MIN,
  DESKTOP_ICON_GAP_STEP,
  DESKTOP_ICON_SCALE_MAX,
  DESKTOP_ICON_SCALE_MIN,
  DESKTOP_ICON_SCALE_STEP,
  createFolderGridMetrics,
  normalizeDesktopIconLayout,
} from './folder-grid/iconLayout'
import { parseClipboardTextTarget } from './clipboardTextTarget'
import { identityDisplayName, identityHost, identityOptionsForUrl } from './identities'
import {
  assertItemCreationTarget,
  containerItemCreationTarget,
  desktopItemCreationTarget,
  type ItemCreationTarget,
} from './itemCreationTarget'
import type { CollectionGroup, DesktopIconLayout, IdentityInfo, Workspace } from './types'

// 代码级属性测试：固定种子的确定性随机输入，验证域纯函数的数学与业务不变量。
//
// 复现方式：
//   pnpm run test:property
//   PROPERTY_SEED=20261211 pnpm run test:property
// 种子非法时立即抛错，绝不静默回落到默认值。

const DEFAULT_SEED = 20261210
const NUM_RUNS = 100

function resolvePropertySeed(): number {
  const raw = process.env.PROPERTY_SEED
  if (raw === undefined) return DEFAULT_SEED
  const value = raw.trim()
  if (!value || !/^-?\d+$/.test(value)) throw new Error(`PROPERTY_SEED 必须是安全整数，收到：${JSON.stringify(raw)}`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`PROPERTY_SEED 必须是安全整数，收到：${JSON.stringify(raw)}`)
  return parsed
}

const PROPERTY_SEED = resolvePropertySeed()

function assertProperty<Ts>(property: fc.IProperty<Ts>): void {
  fc.assert(property, { seed: PROPERTY_SEED, numRuns: NUM_RUNS })
}

// ---------------------------------------------------------------------------
// 测试用生成器：真实域类型的最小合法构造
// ---------------------------------------------------------------------------

// 分组 ID 保持两侧无空白，便于验证“合法首选 ID 原样返回”的固定点性质。
const groupIdArb = fc.string({ minLength: 1, maxLength: 6 }).filter(value => value.trim() === value)
const groupArb: fc.Arbitrary<CollectionGroup> = fc.record({ id: groupIdArb, name: fc.string({ maxLength: 8 }) })

function buildWorkspace(
  groups: CollectionGroup[],
  itemGroupIds: string[],
  containerGroupIds: string[],
): Workspace {
  return {
    groups,
    items: itemGroupIds.map((groupId, index) => ({
      id: `item-${index}`,
      name: `item-${index}`,
      target: { kind: 'url', url: `https://example.com/${index}` },
      groupId,
      pageOrder: index,
      createdAt: '',
      updatedAt: '',
      createdAtMs: index,
      updatedAtMs: index,
    })),
    containers: containerGroupIds.map((groupId, index) => ({
      id: `container-${index}`,
      name: `container-${index}`,
      groupId,
      pageOrder: index,
      createdAt: '',
      updatedAt: '',
      createdAtMs: index,
      updatedAtMs: index,
    })),
    desktop: { iconLayout: DEFAULT_DESKTOP_ICON_LAYOUT },
  }
}

const workspaceArb: fc.Arbitrary<Workspace> = fc.record({
  groups: fc.uniqueArray(groupArb, { selector: group => group.id, maxLength: 6 }),
  itemGroupIds: fc.array(fc.string({ maxLength: 6 }), { maxLength: 8 }),
  containerGroupIds: fc.array(fc.string({ maxLength: 6 }), { maxLength: 8 }),
}).map(({ groups, itemGroupIds, containerGroupIds }) => buildWorkspace(groups, itemGroupIds, containerGroupIds))

// 数值生成器显式覆盖 NaN 与正负无穷，不依赖 arb 的默认取值策略。
const extremeNumberArb: fc.Arbitrary<number> = fc.oneof(
  fc.double(),
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY),
  fc.constant(Number.MAX_VALUE),
  fc.constant(-Number.MAX_VALUE),
  fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
)

const layoutInputArb: fc.Arbitrary<Partial<DesktopIconLayout> | null | undefined> = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.constant({}),
  fc.dictionary(fc.constantFrom('rowGap', 'columnGap', 'iconScale'), extremeNumberArb) as fc.Arbitrary<Partial<DesktopIconLayout>>,
)

const clipboardTextArb: fc.Arbitrary<string> = fc.oneof(
  fc.string(),
  fc.string({ unit: 'binary' }),
  fc.constantFrom(
    '',
    '   ',
    '"https://example.com"',
    "'http://example.com/path'",
    'https://example.com\nhttps://example.org',
    'not-a-url',
    '\0https://example.com\0',
  ),
)

const identityArb: fc.Arbitrary<IdentityInfo> = fc.record({
  scope: fc.constantFrom('global' as const, 'site' as const),
  spaceId: fc.string({ maxLength: 8 }),
  name: fc.string({ maxLength: 8 }),
  url: fc.oneof(fc.webUrl({ validSchemes: ['http', 'https'] }), fc.string({ maxLength: 20 })),
  description: fc.string({ maxLength: 12 }),
  createdAtMs: fc.integer(),
  usedBy: fc.constant([]),
})

function creationTargetPasses(workspace: Workspace, target: ItemCreationTarget): boolean {
  try {
    assertItemCreationTarget(workspace, target)
    return true
  } catch {
    return false
  }
}

function rotate<T>(values: T[], offset: number): T[] {
  if (values.length === 0) return []
  const shift = offset % values.length
  return [...values.slice(shift), ...values.slice(0, shift)]
}

// ---------------------------------------------------------------------------
// 1. 分组归属：计数与过滤结果严格一致
// ---------------------------------------------------------------------------

describe('属性·分组归属', () => {
  it('分组计数永不为负且与过滤后长度严格一致', () => {
    assertProperty(fc.property(workspaceArb, fc.string({ maxLength: 6 }), (workspace, groupId) => {
      const trimmed = groupId.trim()
      const itemCount = groupItemCount(workspace, groupId)
      const containerCount = groupContainerCount(workspace, groupId)
      expect(itemCount).toBeGreaterThanOrEqual(0)
      expect(containerCount).toBeGreaterThanOrEqual(0)
      expect(itemCount).toBe(workspace.items.filter(item => item.groupId === groupId).length)
      expect(containerCount).toBe(workspace.containers.filter(container => container.groupId === groupId).length)
      expect(groupItemCount(workspace, trimmed)).toBe(workspace.items.filter(item => item.groupId === trimmed).length)
      return true
    }))
  })

  it('成员判定与归属集合完全一致', () => {
    assertProperty(fc.property(workspaceArb, fc.string({ maxLength: 6 }), (workspace, groupId) => {
      const trimmed = groupId.trim()
      const expectedIds = workspace.items.filter(item => item.groupId === trimmed).map(item => item.id)
      const matchedIds = workspace.items.filter(item => itemMatchesGroup(item, groupId)).map(item => item.id)
      expect(matchedIds).toEqual(expectedIds)
      for (const item of workspace.items) {
        expect(itemHasGroup(item, trimmed)).toBe(item.groupId === trimmed)
        expect(itemMatchesGroup(item, groupId)).toBe(item.groupId === trimmed)
      }
      expect(groupIdForPage(groupId)).toBe(trimmed)
      expect(groupIdForPage(groupIdForPage(groupId))).toBe(groupIdForPage(groupId))
      return true
    }))
  })

  it('项目与收纳夹的排列顺序不影响归属计数与成员判定', () => {
    assertProperty(fc.property(workspaceArb, fc.string({ maxLength: 6 }), fc.nat(), (workspace, groupId, offset) => {
      const permuted: Workspace = {
        ...workspace,
        items: rotate(workspace.items, offset),
        containers: rotate(workspace.containers, offset),
      }
      expect(groupItemCount(permuted, groupId)).toBe(groupItemCount(workspace, groupId))
      expect(groupContainerCount(permuted, groupId)).toBe(groupContainerCount(workspace, groupId))
      const matchedIds = (current: Workspace) => current.items
        .filter(item => itemMatchesGroup(item, groupId))
        .map(item => item.id)
        .sort()
      expect(matchedIds(permuted)).toEqual(matchedIds(workspace))
      return true
    }))
  })
})

// ---------------------------------------------------------------------------
// 2. 分组选择：合法 ID、固定点与相邻切换
// ---------------------------------------------------------------------------

describe('属性·分组选择', () => {
  it('空列表返回空串，非空列表返回列表内合法 ID 且满足幂等性', () => {
    assertProperty(fc.property(workspaceArb, fc.string({ maxLength: 6 }), fc.nat(), (workspace, preferred, index) => {
      const resolved = resolveGroupSelection(workspace, preferred)
      if (workspace.groups.length === 0) {
        expect(resolved).toBe('')
        return true
      }
      const ids = workspace.groups.map(group => group.id)
      expect(ids).toContain(resolved)
      expect(resolveGroupSelection(workspace, resolved)).toBe(resolved)
      const validPreferred = ids[index % ids.length]
      expect(resolveGroupSelection(workspace, `  ${validPreferred}  `)).toBe(validPreferred)
      return true
    }))
  })

  it('相邻切换永不抛出且结果始终来自分组列表', () => {
    assertProperty(fc.property(
      workspaceArb,
      fc.string({ maxLength: 6 }),
      fc.constantFrom<GroupNavigationDirection>('previous', 'next'),
      fc.constantFrom<GroupNavigationBoundary>('wrap', 'stop'),
      (workspace, current, direction, boundary) => {
        const resolve = () => resolveAdjacentGroupId(workspace, current, direction, boundary)
        expect(resolve).not.toThrow()
        const result = resolve()
        const ids = workspace.groups.map(group => group.id)
        if (result !== null) expect(ids).toContain(result)
        if (ids.length < 2) expect(result).toBeNull()
        if (ids.length >= 2 && !ids.includes(current.trim())) expect(result).toBeNull()
        return true
      },
    ))
  })

  it('单元素与首尾位置的相邻切换不越界', () => {
    assertProperty(fc.property(
      workspaceArb,
      fc.constantFrom<GroupNavigationDirection>('previous', 'next'),
      (workspace, direction) => {
        const ids = workspace.groups.map(group => group.id)
        if (ids.length === 0) {
          expect(resolveAdjacentGroupId(workspace, '', direction, 'stop')).toBeNull()
          return true
        }
        const first = ids[0]
        const last = ids[ids.length - 1]
        if (ids.length === 1) {
          expect(resolveAdjacentGroupId(workspace, first, direction, 'stop')).toBeNull()
          expect(resolveAdjacentGroupId(workspace, first, direction, 'wrap')).toBeNull()
          return true
        }
        expect(resolveAdjacentGroupId(workspace, first, 'previous', 'stop')).toBeNull()
        expect(resolveAdjacentGroupId(workspace, last, 'next', 'stop')).toBeNull()
        expect(resolveAdjacentGroupId(workspace, first, 'previous', 'wrap')).toBe(last)
        expect(resolveAdjacentGroupId(workspace, last, 'next', 'wrap')).toBe(first)
        return true
      },
    ))
  })
})

// ---------------------------------------------------------------------------
// 3. 图标布局：闭合范围、步长栅格与派生尺寸
// ---------------------------------------------------------------------------

describe('属性·图标布局', () => {
  it('任意数值归一化后落入闭合范围并满足幂等性', () => {
    assertProperty(fc.property(layoutInputArb, layout => {
      const normalized = normalizeDesktopIconLayout(layout)
      expect(Number.isInteger(normalized.rowGap)).toBe(true)
      expect(Number.isInteger(normalized.columnGap)).toBe(true)
      expect(normalized.rowGap).toBeGreaterThanOrEqual(DESKTOP_ICON_GAP_MIN)
      expect(normalized.rowGap).toBeLessThanOrEqual(DESKTOP_ICON_GAP_MAX)
      expect(normalized.columnGap).toBeGreaterThanOrEqual(DESKTOP_ICON_GAP_MIN)
      expect(normalized.columnGap).toBeLessThanOrEqual(DESKTOP_ICON_GAP_MAX)
      expect(normalized.iconScale).toBeGreaterThanOrEqual(DESKTOP_ICON_SCALE_MIN)
      expect(normalized.iconScale).toBeLessThanOrEqual(DESKTOP_ICON_SCALE_MAX)
      expect(Math.round(normalized.iconScale * 100) / 100).toBeCloseTo(normalized.iconScale, 10)
      expect(normalizeDesktopIconLayout(normalized)).toEqual(normalized)
      return true
    }))
  })

  it('声明步长栅格上的取值经归一化保持不变', () => {
    assertProperty(fc.property(
      fc.integer({ min: 0, max: (DESKTOP_ICON_GAP_MAX - DESKTOP_ICON_GAP_MIN) / DESKTOP_ICON_GAP_STEP }),
      fc.integer({ min: 0, max: Math.round((DESKTOP_ICON_SCALE_MAX - DESKTOP_ICON_SCALE_MIN) / DESKTOP_ICON_SCALE_STEP) }),
      (gapIndex, scaleIndex) => {
        const layout: DesktopIconLayout = {
          rowGap: DESKTOP_ICON_GAP_MIN + gapIndex * DESKTOP_ICON_GAP_STEP,
          columnGap: DESKTOP_ICON_GAP_MIN + gapIndex * DESKTOP_ICON_GAP_STEP,
          iconScale: DESKTOP_ICON_SCALE_MIN + scaleIndex * DESKTOP_ICON_SCALE_STEP,
        }
        const normalized = normalizeDesktopIconLayout(layout)
        expect(normalized.rowGap).toBe(layout.rowGap)
        expect(normalized.columnGap).toBe(layout.columnGap)
        expect(normalized.iconScale).toBeCloseTo(layout.iconScale, 10)
        return true
      },
    ))
  })

  it('派生网格尺寸全部为有限正数且签名稳定', () => {
    assertProperty(fc.property(layoutInputArb, layout => {
      const metrics = createFolderGridMetrics(layout)
      const normalized = normalizeDesktopIconLayout(layout)
      const positiveKeys = [
        'cellHeight',
        'cellWidth',
        'containerPreviewGap',
        'containerPreviewPadding',
        'containerPreviewSize',
        'containerSurfaceRadius',
        'containerSurfaceSize',
        'contentWidth',
        'detailFontSize',
        'iconRadius',
        'iconSize',
        'itemHeight',
        'itemWidth',
        'minHeight',
        'padding',
        'titleFontSize',
      ] as const
      for (const key of positiveKeys) {
        expect(Number.isFinite(metrics[key])).toBe(true)
        expect(metrics[key]).toBeGreaterThan(0)
      }
      expect(Number.isFinite(metrics.iconScale)).toBe(true)
      expect(metrics.iconScale).toBeGreaterThan(0)
      expect(metrics.rowGap).toBe(normalized.rowGap)
      expect(metrics.columnGap).toBe(normalized.columnGap)
      expect(metrics.iconScale).toBe(normalized.iconScale)
      expect(createFolderGridMetrics(normalized)).toEqual(metrics)
      return true
    }))
  })
})

// ---------------------------------------------------------------------------
// 4. 剪贴板目标与登录信息来源：任意文本永不抛错
// ---------------------------------------------------------------------------

describe('属性·剪贴板目标与登录信息来源', () => {
  it('任意剪贴板文本永不抛错，解析结果自洽且可再次解析', () => {
    assertProperty(fc.property(clipboardTextArb, text => {
      const parsed = parseClipboardTextTarget(text)
      if (parsed === null) return true
      expect(parsed.kind).toBe('url')
      const url = new URL(parsed.target)
      expect(['http:', 'https:']).toContain(url.protocol)
      expect(parsed.target).toBe(url.toString())
      expect(parsed.name.length).toBeGreaterThan(0)
      expect(parseClipboardTextTarget(parsed.target)).toEqual(parsed)
      return true
    }))
  })

  it('合法 HTTP 网址始终解析为网址目标', () => {
    assertProperty(fc.property(fc.webUrl({ validSchemes: ['http', 'https'] }), url => {
      const parsed = parseClipboardTextTarget(url)
      expect(parsed).not.toBeNull()
      expect(parsed?.kind).toBe('url')
      return true
    }))
  })

  it('任意文本取主机永不抛错，相同主机的规范化结果一致', () => {
    assertProperty(fc.property(fc.string(), fc.webUrl({ validSchemes: ['http', 'https'] }), (text, url) => {
      expect(() => identityHost(text)).not.toThrow()
      expect(identityHost(text)).toBe(identityHost(text).toLowerCase())
      expect(identityHost(`  ${url}  `)).toBe(identityHost(url))
      const parsed = new URL(url)
      const upperHostUrl = `${parsed.protocol}//${parsed.host.toUpperCase()}${parsed.pathname}`
      expect(identityHost(upperHostUrl)).toBe(identityHost(url))
      return true
    }))
  })

  it('所有全局空间始终可选，站点空间只在 host 一致时出现', () => {
    const targets = fc.oneof(fc.webUrl({ validSchemes: ['http', 'https'] }), fc.string({ maxLength: 20 }))
    assertProperty(fc.property(fc.array(identityArb, { maxLength: 6 }), targets, (identities, url) => {
      const options = identityOptionsForUrl(identities, url)
      const host = identityHost(url)
      const globals = identities.filter(identity => identity.scope === 'global')
      const sites = identities.filter(identity => identity.scope === 'site' && host && identityHost(identity.url) === host)
      expect(options.filter(space => space.scope === 'global')).toEqual(globals)
      expect(options.filter(space => space.scope === 'site')).toEqual(sites)
      for (const identity of options) {
        expect(identityDisplayName(identity)).toBe(identity.name || identity.spaceId)
      }
      return true
    }))
  })
})

// ---------------------------------------------------------------------------
// 5. 创建目标：桌面与收纳夹互斥、合法目标恒通过断言
// ---------------------------------------------------------------------------

describe('属性·创建目标', () => {
  it('桌面创建目标仅在分组存在时合法且永远不带收纳夹', () => {
    assertProperty(fc.property(workspaceArb, fc.string({ maxLength: 6 }), (workspace, preferred) => {
      const trimmed = preferred.trim()
      const groupExists = workspace.groups.some(group => group.id === trimmed)
      const create = () => desktopItemCreationTarget(workspace, preferred)
      if (!groupExists) {
        expect(create).toThrow()
        return true
      }
      const target = create()
      expect(target.groupId).toBe(trimmed)
      expect(target.containerId).toBeUndefined()
      expect(creationTargetPasses(workspace, target)).toBe(true)
      return true
    }))
  })

  it('收纳夹创建目标与桌面目标互斥且合法目标通过断言', () => {
    assertProperty(fc.property(workspaceArb, fc.nat(), (workspace, index) => {
      if (workspace.containers.length === 0) return true
      const container = workspace.containers[index % workspace.containers.length]
      const groupExists = workspace.groups.some(group => group.id === container.groupId)
      const create = () => containerItemCreationTarget(workspace, container)
      if (!groupExists) {
        expect(create).toThrow()
        return true
      }
      const target = create()
      expect(target.groupId).toBe(container.groupId)
      expect(target.containerId).toBe(container.id)
      expect(target.containerId).toBeDefined()
      expect(creationTargetPasses(workspace, target)).toBe(true)
      return true
    }))
  })

  it('断言结果与目标引用的真实存在性完全一致', () => {
    assertProperty(fc.property(
      workspaceArb,
      fc.option(fc.nat(), { nil: undefined }),
      fc.string({ maxLength: 6 }),
      fc.boolean(),
      (workspace, groupIndex, rawGroupId, withContainerId) => {
        const groupId = groupIndex !== undefined && workspace.groups.length > 0
          ? workspace.groups[groupIndex % workspace.groups.length].id
          : rawGroupId
        const containerId = withContainerId && workspace.containers.length > 0
          ? workspace.containers[groupIndex === undefined ? 0 : groupIndex % workspace.containers.length].id
          : undefined
        const target: ItemCreationTarget = containerId === undefined ? { groupId } : { groupId, containerId }
        const groupExists = workspace.groups.some(group => group.id === groupId)
        const container = containerId === undefined
          ? undefined
          : workspace.containers.find(current => current.id === containerId)
        const expected = groupExists && (containerId === undefined || (container !== undefined && container.groupId === groupId))
        expect(creationTargetPasses(workspace, target)).toBe(expected)
        return true
      },
    ))
  })
})
