import {
  nextPageOrder,
  readOptionalCollections,
  writeCollections,
} from '../engine/collections-io.mjs'
import { TestDataError } from '../engine/errors.mjs'
import { registerTopic } from '../engine/registry.mjs'

const GROUPS_PER_SCALE = 2
const ITEMS_PER_GROUP = 6

function padded(index) {
  return String(index).padStart(3, '0')
}

function paddedItem(index) {
  return String(index).padStart(2, '0')
}

export const bulkBookmarksTopic = {
  name: 'bulk-bookmarks',
  category: 'synthetic',
  description: '确定性大规模 Web 收藏：按 --scale 线性放缩的分组与书签条目',
  standaloneRaw: false,
  generate(context) {
    const doc = readOptionalCollections(context.outDir)
    if (doc === null) {
      throw new TestDataError('bulk-bookmarks 要求基底收藏文档已存在，请先运行 base 主题')
    }
    const scale = Math.max(1, context.scale)
    const workspace = doc.workspace
    const groupCount = scale * GROUPS_PER_SCALE
    const itemCount = groupCount * ITEMS_PER_GROUP

    for (let groupIndex = 1; groupIndex <= groupCount; groupIndex += 1) {
      const suffix = padded(groupIndex)
      const groupId = `group-${context.batchPrefix}-bulk-${suffix}`
      workspace.groups.push({
        id: groupId,
        name: `批量分组 ${context.batchPrefix}-${suffix}`,
      })
      for (let itemIndex = 1; itemIndex <= ITEMS_PER_GROUP; itemIndex += 1) {
        const itemSuffix = paddedItem(itemIndex)
        workspace.items.push({
          id: `item-${context.batchPrefix}-bulk-${suffix}-${itemSuffix}`,
          name: `批量收藏 ${context.batchPrefix}-${suffix}-${itemSuffix}`,
          target: {
            kind: 'url',
            url: `https://bulk-${context.batchPrefix}-${suffix}-${itemSuffix}.example/`,
          },
          groupId,
          pageOrder: itemIndex - 1,
          createdAt: context.baseTimeISO,
          updatedAt: context.baseTimeISO,
          createdAtMs: context.baseTimeMs,
          updatedAtMs: context.baseTimeMs,
          layout: {
            x: (itemIndex - 1) % 6,
            y: Math.floor((itemIndex - 1) / 6),
          },
        })
      }
      if (nextPageOrder(workspace, groupId) !== ITEMS_PER_GROUP) {
        throw new TestDataError(`批量分组 ${groupId} 的排序号推进异常`)
      }
    }

    doc.updatedAt = context.baseTimeISO
    writeCollections(context.outDir, doc, context.contract)

    return {
      counts: { groups: groupCount, items: itemCount },
      notes: [
        `按 scale=${scale} 生成确定性批量收藏批次 ${context.batchPrefix}`,
      ],
    }
  },
}

registerTopic(bulkBookmarksTopic)
