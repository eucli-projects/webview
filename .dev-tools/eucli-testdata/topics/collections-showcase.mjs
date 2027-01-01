import {
  DEFAULT_GROUP_ID,
  ICON_COLORS,
  createDefaultCollectionsDoc,
  nextPageOrder,
  readOptionalCollections,
  repairUiStateSelection,
  writeCollections,
  writePngAsset,
} from '../engine/collections-io.mjs'
import { TestDataError } from '../engine/errors.mjs'
import {
  createSettingsDoc,
  writeSettings,
} from '../engine/go-io.mjs'
import { registerTopic } from '../engine/registry.mjs'

const IMAGE_ICON_COLORS = Object.freeze([
  [143, 169, 155],
  [167, 154, 180],
  [143, 166, 184],
])
const WALLPAPER_ASSETS = Object.freeze([
  { suffix: 'day', name: '壁纸-日间', color: [132, 114, 154, 255], view: { x: 50, y: 50, scale: 1 } },
  { suffix: 'night', name: '壁纸-夜间', color: [34, 41, 58, 255], view: { x: 45, y: 55, scale: 1.15 } },
])

function nextGroupRowBand(workspace, groupId) {
  let maxY = -1
  for (const item of workspace.items) {
    if (item.groupId === groupId && !item.containerId && item.layout && item.layout.y > maxY) {
      maxY = item.layout.y
    }
  }
  for (const container of workspace.containers) {
    if (container.groupId === groupId && container.layout && container.layout.y > maxY) {
      maxY = container.layout.y
    }
  }
  return maxY + 1
}

function itemTimestamps(context) {
  return {
    createdAt: context.baseTimeISO,
    updatedAt: context.baseTimeISO,
    createdAtMs: context.baseTimeMs,
    updatedAtMs: context.baseTimeMs,
  }
}

function buildShowcaseItem(context, options) {
  const item = {
    id: options.id,
    name: options.name,
    target: { kind: 'url', url: options.url },
    groupId: options.groupId,
    pageOrder: options.pageOrder,
    ...itemTimestamps(context),
  }
  if (options.containerId) item.containerId = options.containerId
  if (options.layout) item.layout = options.layout
  if (options.containerLayout) item.containerLayout = options.containerLayout
  if (options.icon) item.icon = options.icon
  if (options.browserSpaceId) item.browserSpaceId = options.browserSpaceId
  return item
}

function ensureShowcaseWallpaper(context, workspace, existingWallpaper) {
  const presets = existingWallpaper?.presets ? [...existingWallpaper.presets] : []
  const knownIds = new Set(presets.map((preset) => preset.id))
  const additions = []
  for (const asset of WALLPAPER_ASSETS) {
    const id = `wallpaper-${context.batchPrefix}-${asset.suffix}`
    if (knownIds.has(id)) continue
    const assetId = writePngAsset(context.outDir, 'wallpaper', {
      width: 1,
      height: 1,
      color: asset.color,
    })
    additions.push({
      id,
      name: `${asset.name} ${context.batchPrefix}`,
      assetId,
      view: { ...asset.view },
    })
  }
  presets.push(...additions)
  const preferredActive = existingWallpaper?.activeId
  const activeId = presets.some((preset) => preset.id === preferredActive)
    ? preferredActive
    : additions[0]?.id ?? presets[0]?.id
  workspace.desktop.wallpaper = { activeId, presets }
  return additions.length
}

export const collectionsShowcaseTopic = {
  name: 'collections-showcase',
  category: 'curated',
  description: '展示态收藏：多分组、多收纳夹、丰富 Web 收藏、紧凑桌面网格与壁纸/图标资产',
  standaloneRaw: false,
  generate(context) {
    const existing = readOptionalCollections(context.outDir)
    const doc = existing ?? createDefaultCollectionsDoc(context.contract, context.baseTimeISO)
    const workspace = doc.workspace
    const isFirstBatch =
      workspace.groups.length === 1 && workspace.groups[0].id === DEFAULT_GROUP_ID
    const prefix = context.batchPrefix

    const workGroupId = `group-${prefix}-work`
    const studyGroupId = `group-${prefix}-study`
    const linksContainerId = `container-${prefix}-links`
    const toolsContainerId = `container-${prefix}-tools`
    const coursesContainerId = `container-${prefix}-courses`

    workspace.groups.push(
      { id: workGroupId, name: `工作收藏 ${prefix}` },
      { id: studyGroupId, name: `学习收藏 ${prefix}` },
    )

    const workBand = nextGroupRowBand(workspace, workGroupId)
    const studyBand = nextGroupRowBand(workspace, studyGroupId)
    const defaultBand = nextGroupRowBand(workspace, DEFAULT_GROUP_ID)

    workspace.containers.push(
      {
        id: linksContainerId,
        name: `链接收纳 ${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId),
        ...itemTimestamps(context),
        layout: { x: 0, y: workBand },
      },
      {
        id: toolsContainerId,
        name: `常用工具 ${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId) + 1,
        ...itemTimestamps(context),
        layout: { x: 1, y: workBand },
      },
      {
        id: coursesContainerId,
        name: `学习资料 ${prefix}`,
        groupId: studyGroupId,
        pageOrder: nextPageOrder(workspace, studyGroupId),
        ...itemTimestamps(context),
        layout: { x: 0, y: studyBand },
      },
    )

    const iconAssets = IMAGE_ICON_COLORS.map((color) =>
      writePngAsset(context.outDir, 'icon', { width: 1, height: 1, color }),
    )
    const pickColor = (index) => ICON_COLORS[index % ICON_COLORS.length]

    const createdItems = [
      // 工作收藏：桌面 6 项（与 2 个收纳夹组成 2 行整齐网格）
      buildShowcaseItem(context, {
        id: `item-${prefix}-docs`,
        name: `团队文档 ${prefix}`,
        url: `https://docs.example.com/${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId),
        layout: { x: 2, y: workBand },
        icon: { kind: 'color', color: pickColor(0) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-design`,
        name: `设计规范 ${prefix}`,
        url: `https://design.example.com/${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId) + 1,
        layout: { x: 3, y: workBand },
        icon: { kind: 'color', color: pickColor(1) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-board`,
        name: `发布看板 ${prefix}`,
        url: `https://board.example.com/${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId) + 2,
        layout: { x: 4, y: workBand },
        icon: { kind: 'image', assetId: iconAssets[2] },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-logs`,
        name: `日志中心 ${prefix}`,
        url: `https://logs.example.com/${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId) + 3,
        layout: { x: 0, y: workBand + 1 },
        icon: { kind: 'color', color: pickColor(2) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-wiki`,
        name: `研发知识库 ${prefix}`,
        url: `https://wiki.example.com/${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId) + 4,
        layout: { x: 1, y: workBand + 1 },
        icon: { kind: 'color', color: pickColor(3) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-metrics`,
        name: `性能监控 ${prefix}`,
        url: `https://metrics.example.com/${prefix}`,
        groupId: workGroupId,
        pageOrder: nextPageOrder(workspace, workGroupId) + 5,
        layout: { x: 2, y: workBand + 1 },
        icon: { kind: 'color', color: pickColor(4) },
      }),
      // 工作收藏：链接收纳夹内 3 项
      buildShowcaseItem(context, {
        id: `item-${prefix}-portal`,
        name: `入口门户 ${prefix}`,
        url: `https://portal.example.com/${prefix}`,
        groupId: workGroupId,
        containerId: linksContainerId,
        pageOrder: 0,
        containerLayout: { x: 0, y: 0 },
        icon: { kind: 'image', assetId: iconAssets[0] },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-prototype`,
        name: `产品原型 ${prefix}`,
        url: `https://proto.example.com/${prefix}`,
        groupId: workGroupId,
        containerId: linksContainerId,
        pageOrder: 1,
        containerLayout: { x: 1, y: 0 },
        icon: { kind: 'color', color: pickColor(5) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-status`,
        name: `服务状态 ${prefix}`,
        url: `https://status.example.com/${prefix}`,
        groupId: workGroupId,
        containerId: linksContainerId,
        pageOrder: 2,
        containerLayout: { x: 2, y: 0 },
        icon: { kind: 'color', color: pickColor(6) },
      }),
      // 工作收藏：常用工具夹内 2 项
      buildShowcaseItem(context, {
        id: `item-${prefix}-repo`,
        name: `代码仓库 ${prefix}`,
        url: `https://git.example.com/${prefix}`,
        groupId: workGroupId,
        containerId: toolsContainerId,
        pageOrder: 0,
        containerLayout: { x: 0, y: 0 },
        icon: { kind: 'image', assetId: iconAssets[1] },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-api`,
        name: `接口调试 ${prefix}`,
        url: `https://api.example.com/${prefix}`,
        groupId: workGroupId,
        containerId: toolsContainerId,
        pageOrder: 1,
        containerLayout: { x: 1, y: 0 },
        icon: { kind: 'color', color: pickColor(7) },
      }),
      // 学习收藏：桌面 3 项 + 收纳夹内 2 项
      buildShowcaseItem(context, {
        id: `item-${prefix}-news`,
        name: `行业资讯 ${prefix}`,
        url: `https://news.example.com/${prefix}`,
        groupId: studyGroupId,
        pageOrder: nextPageOrder(workspace, studyGroupId),
        layout: { x: 1, y: studyBand },
        icon: { kind: 'color', color: pickColor(1) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-weekly`,
        name: `技术周刊 ${prefix}`,
        url: `https://weekly.example.com/${prefix}`,
        groupId: studyGroupId,
        pageOrder: nextPageOrder(workspace, studyGroupId) + 1,
        layout: { x: 2, y: studyBand },
        icon: { kind: 'color', color: pickColor(2) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-papers`,
        name: `论文检索 ${prefix}`,
        url: `https://papers.example.com/${prefix}`,
        groupId: studyGroupId,
        pageOrder: nextPageOrder(workspace, studyGroupId) + 2,
        layout: { x: 3, y: studyBand },
        icon: { kind: 'color', color: pickColor(3) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-notes`,
        name: `架构笔记 ${prefix}`,
        url: `https://notes.example.com/${prefix}`,
        groupId: studyGroupId,
        containerId: coursesContainerId,
        pageOrder: 0,
        containerLayout: { x: 0, y: 0 },
        icon: { kind: 'color', color: pickColor(4) },
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-column`,
        name: `前端专栏 ${prefix}`,
        url: `https://column.example.com/${prefix}`,
        groupId: studyGroupId,
        containerId: coursesContainerId,
        pageOrder: 1,
        containerLayout: { x: 1, y: 0 },
        icon: { kind: 'color', color: pickColor(5) },
      }),
      // 默认分组：桌面 2 项
      buildShowcaseItem(context, {
        id: `item-${prefix}-example`,
        name: `示例站点 ${prefix}`,
        url: `https://example.com/${prefix}`,
        groupId: DEFAULT_GROUP_ID,
        pageOrder: nextPageOrder(workspace, DEFAULT_GROUP_ID),
        layout: { x: 0, y: defaultBand },
        icon: { kind: 'color', color: context.rng.pick(ICON_COLORS) },
        browserSpaceId: `space-${context.baseTimeMs}`,
      }),
      buildShowcaseItem(context, {
        id: `item-${prefix}-quick`,
        name: `快速入口 ${prefix}`,
        url: `https://quick.example.com/${prefix}`,
        groupId: DEFAULT_GROUP_ID,
        pageOrder: nextPageOrder(workspace, DEFAULT_GROUP_ID) + 1,
        layout: { x: 1, y: defaultBand },
        icon: { kind: 'color', color: pickColor(6) },
      }),
    ]
    workspace.items.push(...createdItems)

    const wallpaperCount = ensureShowcaseWallpaper(context, workspace, workspace.desktop.wallpaper)
    workspace.desktop.iconLayout = {
      rowGap: 10,
      columnGap: 12,
      iconScale: 0.9,
    }

    if (isFirstBatch) {
      doc.uiState.groupId = workGroupId
    } else {
      repairUiStateSelection(doc)
    }
    doc.updatedAt = context.baseTimeISO
    writeCollections(context.outDir, doc, context.contract)

    writeSettings(
      context.outDir,
      createSettingsDoc(
        context.contract,
        `webview 展示数据（${prefix}）`,
        context.baseTimeISO,
      ),
    )

    if (!workspace.groups.some((group) => group.id === DEFAULT_GROUP_ID)) {
      throw new TestDataError('展示态收藏必须保留默认分组')
    }

    return {
      counts: {
        groups: 2,
        containers: 3,
        items: createdItems.length,
        wallpapers: wallpaperCount,
        icons: iconAssets.length,
      },
      notes: [
        `已写入 2 个分组、3 个收纳夹、${createdItems.length} 个 Web 收藏与 ${wallpaperCount} 张壁纸资产`,
        '图片图标与壁纸均为内容哈希寻址的 1×1 PNG 资产，网格坐标紧凑可见无越界',
      ],
    }
  },
}

registerTopic(collectionsShowcaseTopic)
