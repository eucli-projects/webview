import { describe, expect, it } from 'vitest'
import {
  adjacentBrowserPageLabel,
  reorderBrowserPages,
  type BrowserPageInfo,
} from './browserPages'

function samplePages(): BrowserPageInfo[] {
  return [
    { label: 'browser-1', name: '哔哩哔哩', icon: { kind: 'color', color: '#8FA99B' }, rate: 1.5 },
    { label: 'browser-2', name: '抖音', icon: { kind: 'image', assetId: 'icons/a.png' }, rate: 2 },
    { label: 'browser-3', name: 'GitHub', rate: 1 },
  ]
}

describe('browserPages 页面拖拽排序与相邻切换规则', () => {
  it('能向下与向上拖拽重排页面并完整保留每页元数据且不修改原数组', () => {
    const initial = samplePages()
    const snapshot = structuredClone(initial)

    const movedDown = reorderBrowserPages(initial, 'browser-1', 'browser-3')
    expect(movedDown).not.toBeNull()
    expect(movedDown?.map(p => p.label)).toEqual(['browser-2', 'browser-3', 'browser-1'])
    expect(movedDown?.[2]).toEqual(snapshot[0])
    expect(initial).toEqual(snapshot)

    const movedUp = reorderBrowserPages(movedDown!, 'browser-1', 'browser-2')
    expect(movedUp?.map(p => p.label)).toEqual(['browser-1', 'browser-2', 'browser-3'])
    expect(movedUp?.[0].rate).toBe(1.5)
    expect(movedUp?.[1].icon).toEqual({ kind: 'image', assetId: 'icons/a.png' })
  })

  it('无效目标、原地放下或少于两页时返回 null', () => {
    const pages = samplePages()
    expect(reorderBrowserPages(pages, 'browser-2', 'browser-2')).toBeNull()
    expect(reorderBrowserPages(pages, 'missing', 'browser-1')).toBeNull()
    expect(reorderBrowserPages(pages, 'browser-1', 'missing')).toBeNull()
    expect(reorderBrowserPages([pages[0]], 'browser-1', 'browser-1')).toBeNull()
    expect(reorderBrowserPages([], 'browser-1', 'browser-2')).toBeNull()
  })

  it('重排后上一页与下一页循环切换严格遵循最新顺序', () => {
    const reordered = reorderBrowserPages(samplePages(), 'browser-3', 'browser-1')!
    expect(reordered.map(p => p.label)).toEqual(['browser-3', 'browser-1', 'browser-2'])

    expect(adjacentBrowserPageLabel(reordered, 'browser-3', 1)).toBe('browser-1')
    expect(adjacentBrowserPageLabel(reordered, 'browser-3', -1)).toBe('browser-2')
    expect(adjacentBrowserPageLabel(reordered, 'browser-2', 1)).toBe('browser-3')
    expect(adjacentBrowserPageLabel(reordered, 'missing', 1)).toBeNull()
    expect(adjacentBrowserPageLabel([reordered[0]], 'browser-3', 1)).toBeNull()
  })
})
