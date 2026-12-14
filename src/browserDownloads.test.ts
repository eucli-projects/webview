import { describe, expect, it } from 'vitest'
import {
  canCancelDownload,
  canOpenDownloadFile,
  canPauseDownload,
  canRemoveDownloadRecord,
  canResumeDownload,
  canRevealDownloadFile,
  computeAggregateProgress,
  computeDownloadPercent,
  describeDownloadMeta,
  downloadButtonLabel,
  downloadPanelHeightFor,
  formatDownloadBytes,
  formatDownloadSpeed,
  formatDownloadTime,
  hasClearableDownloads,
  isDeletedDownload,
  normalizeDownloadsPayload,
  type BrowserDownloadItem,
} from './browserDownloads'

function makeItem(patch: Partial<BrowserDownloadItem> = {}): BrowserDownloadItem {
  return {
    id: 'dl-1',
    fileName: 'report.pdf',
    filePath: 'E:\\data\\browser-downloads\\report.pdf',
    url: 'https://example.com/report.pdf',
    status: 'completed',
    bytesSize: 2048,
    bytesReceived: null,
    totalBytes: null,
    speedBytesPerSec: null,
    startedAtMs: 1_700_000_000_000,
    finishedAtMs: 1_700_000_005_000,
    error: null,
    fileExists: true,
    ...patch,
  }
}

describe('browserDownloads', () => {
  it('normalizes partial payloads and preserves live progress telemetry', () => {
    const normalized = normalizeDownloadsPayload({
      downloadDir: 'E:\\data\\browser-downloads',
      activeCount: 99,
      items: [
        makeItem({
          id: 'dl-1',
          status: 'inProgress',
          bytesReceived: 512_000,
          totalBytes: 1_024_000,
          speedBytesPerSec: 256_000,
          fileExists: false,
        }),
        makeItem({ id: 'dl-2', status: 'completed', fileExists: true }),
        makeItem({ id: '', status: 'completed' }),
      ],
    })
    expect(normalized.items).toHaveLength(2)
    expect(normalized.activeCount).toBe(1)
    expect(normalized.items[0].bytesReceived).toBe(512_000)
    expect(normalized.items[0].totalBytes).toBe(1_024_000)
    expect(normalized.items[0].speedBytesPerSec).toBe(256_000)
  })

  it('formats byte sizes and transfer speeds cleanly across units', () => {
    expect(formatDownloadBytes(null)).toBe('')
    expect(formatDownloadBytes(0)).toBe('0 B')
    expect(formatDownloadBytes(512)).toBe('512 B')
    expect(formatDownloadBytes(1536)).toBe('1.5 KB')
    expect(formatDownloadBytes(2.5 * 1024 * 1024)).toBe('2.5 MB')
    expect(formatDownloadSpeed(0)).toBe('')
    expect(formatDownloadSpeed(512 * 1024)).toBe('512 KB/s')
    expect(formatDownloadSpeed(4.5 * 1024 * 1024)).toBe('4.5 MB/s')
  })

  it('computes per-item and aggregate percentages accurately', () => {
    const activeKnown = makeItem({
      id: 'dl-a',
      status: 'inProgress',
      bytesReceived: 250,
      totalBytes: 1000,
      fileExists: false,
    })
    const activeKnown2 = makeItem({
      id: 'dl-b',
      status: 'inProgress',
      bytesReceived: 750,
      totalBytes: 1000,
      fileExists: false,
    })
    const activeUnknown = makeItem({
      id: 'dl-c',
      status: 'inProgress',
      bytesReceived: 1024,
      totalBytes: null,
      fileExists: false,
    })

    expect(computeDownloadPercent(activeKnown)).toBe(25)
    expect(computeDownloadPercent(activeUnknown)).toBeNull()
    expect(computeAggregateProgress([activeKnown, activeKnown2])).toBe(50)
    expect(computeAggregateProgress([activeUnknown])).toBeNull()
  })

  it('formats same-day and cross-day timestamps consistently', () => {
    const base = new Date(2026, 11, 14, 16, 5, 0).getTime()
    const earlierToday = new Date(2026, 11, 14, 9, 8, 0).getTime()
    const yesterday = new Date(2026, 11, 13, 21, 30, 0).getTime()
    expect(formatDownloadTime(earlierToday, base)).toBe('09:08')
    expect(formatDownloadTime(yesterday, base)).toBe('12-13 21:30')
  })

  it('describes live progress, deleted-file state, canceled state, and action availability', () => {
    const now = new Date(2026, 11, 14, 16, 10, 0).getTime()
    const inProgress = makeItem({
      status: 'inProgress',
      fileExists: false,
      bytesSize: null,
      bytesReceived: 512 * 1024,
      totalBytes: 1024 * 1024,
      speedBytesPerSec: 2 * 1024 * 1024,
    })
    const completed = makeItem({ status: 'completed', fileExists: true, finishedAtMs: now })
    const deleted = makeItem({ status: 'completed', fileExists: false, finishedAtMs: now })
    const canceled = makeItem({ status: 'failed', fileExists: false, error: '已取消', finishedAtMs: now })
    const failed = makeItem({ status: 'failed', fileExists: false, error: '网络中断', finishedAtMs: now })
    const paused = makeItem({
      status: 'paused',
      fileExists: false,
      bytesSize: null,
      bytesReceived: 512 * 1024,
      totalBytes: 1024 * 1024,
      speedBytesPerSec: null,
    })

    expect(describeDownloadMeta(inProgress, now)).toBe('50% · 512 KB / 1 MB · 2 MB/s')
    expect(describeDownloadMeta(paused, now)).toBe('已暂停 · 50% · 512 KB / 1 MB')
    expect(describeDownloadMeta(completed, now)).toContain('已完成 · 2 KB')
    expect(isDeletedDownload(deleted)).toBe(true)
    expect(describeDownloadMeta(deleted, now)).toBe('已删除')
    expect(describeDownloadMeta(canceled, now)).toContain('已取消')
    expect(describeDownloadMeta(failed, now)).toContain('下载失败 · 网络中断')

    expect(canPauseDownload(inProgress)).toBe(true)
    expect(canPauseDownload(paused)).toBe(false)
    expect(canResumeDownload(paused)).toBe(true)
    expect(canResumeDownload(inProgress)).toBe(false)
    expect(canCancelDownload(inProgress)).toBe(true)
    expect(canCancelDownload(paused)).toBe(true)
    expect(canCancelDownload(completed)).toBe(false)
    expect(canOpenDownloadFile(completed)).toBe(true)
    expect(canOpenDownloadFile(deleted)).toBe(false)
    expect(canRevealDownloadFile(completed)).toBe(true)
    expect(canRevealDownloadFile(deleted)).toBe(false)

    expect(canRemoveDownloadRecord(inProgress)).toBe(false)
    expect(canRemoveDownloadRecord(paused)).toBe(false)
    expect(canRemoveDownloadRecord(deleted)).toBe(true)
    expect(hasClearableDownloads([inProgress, paused])).toBe(false)
    expect(hasClearableDownloads([inProgress, deleted])).toBe(true)
  })

  it('computes button label with progress percentage and bounded dropdown height', () => {
    expect(downloadButtonLabel(0, null)).toBe('下载')
    expect(downloadButtonLabel(1, 42)).toBe('下载 42%')
    expect(downloadButtonLabel(2, null)).toBe('下载中 (2)')
    expect(downloadButtonLabel(0, 42, 1)).toBe('已暂停')
    expect(downloadPanelHeightFor(0, false)).toBeGreaterThan(100)
    expect(downloadPanelHeightFor(3, false)).toBeLessThan(downloadPanelHeightFor(6, false))
    expect(downloadPanelHeightFor(50, true)).toBeLessThanOrEqual(440)
  })
})
