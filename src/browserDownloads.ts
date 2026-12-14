export type DownloadStatus = 'inProgress' | 'paused' | 'completed' | 'failed'

export type BrowserDownloadItem = {
  id: string
  fileName: string
  filePath: string
  url: string
  status: DownloadStatus
  bytesSize?: number | null
  bytesReceived?: number | null
  totalBytes?: number | null
  speedBytesPerSec?: number | null
  startedAtMs: number
  finishedAtMs?: number | null
  error?: string | null
  fileExists: boolean
}

export type BrowserDownloadsPayload = {
  items: BrowserDownloadItem[]
  activeCount: number
  downloadDir: string
}

export type BrowserDownloadSettings = {
  downloadDir: string
  defaultDownloadDir: string
  customDownloadDir?: string | null
  isCustom: boolean
}

export const BROWSER_DOWNLOADS_UPDATED_EVENT = 'browser:downloads-updated'
export const BROWSER_DOWNLOAD_SETTINGS_UPDATED_EVENT = 'browser:download-settings-updated'

const DOWNLOAD_PANEL_HEADER_HEIGHT = 44
const DOWNLOAD_PANEL_PADDING = 16
const DOWNLOAD_PANEL_EMPTY_HEIGHT = 86
const DOWNLOAD_PANEL_NOTICE_HEIGHT = 34
const DOWNLOAD_ITEM_HEIGHT = 64
const DOWNLOAD_PANEL_MAX_VISIBLE = 6
const DOWNLOAD_PANEL_MAX_HEIGHT = 440

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function normalizeDownloadsPayload(
  payload: Partial<BrowserDownloadsPayload> | null | undefined,
): BrowserDownloadsPayload {
  const rawItems = Array.isArray(payload?.items) ? payload.items : []
  const items: BrowserDownloadItem[] = rawItems.map(item => ({
    id: String(item?.id || ''),
    fileName: String(item?.fileName || 'download'),
    filePath: String(item?.filePath || ''),
    url: String(item?.url || ''),
    status:
      item?.status === 'inProgress' ||
      item?.status === 'paused' ||
      item?.status === 'completed' ||
      item?.status === 'failed'
        ? item.status
        : 'failed',
    bytesSize: finiteNonNegative(item?.bytesSize),
    bytesReceived: finiteNonNegative(item?.bytesReceived),
    totalBytes: finiteNonNegative(item?.totalBytes),
    speedBytesPerSec: finiteNonNegative(item?.speedBytesPerSec),
    startedAtMs: finiteNonNegative(item?.startedAtMs) ?? 0,
    finishedAtMs: finiteNonNegative(item?.finishedAtMs),
    error: typeof item?.error === 'string' && item.error.trim() ? item.error.trim() : null,
    fileExists: Boolean(item?.fileExists),
  })).filter(item => Boolean(item.id))

  const activeCount = items.filter(item => item.status === 'inProgress').length
  return {
    items,
    activeCount,
    downloadDir: String(payload?.downloadDir || ''),
  }
}

export function formatDownloadBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const fixed = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)
  return `${fixed.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')} ${units[unitIndex]}`
}

export function formatDownloadSpeed(bytesPerSec: number | null | undefined): string {
  if (typeof bytesPerSec !== 'number' || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return ''
  return `${formatDownloadBytes(bytesPerSec)}/s`
}

export function computeDownloadPercent(item: BrowserDownloadItem): number | null {
  if (item.status !== 'inProgress' && item.status !== 'paused') return null
  const total = item.totalBytes
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return null
  const received = Math.max(0, item.bytesReceived ?? 0)
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)))
}

export function computeAggregateProgress(items: BrowserDownloadItem[]): number | null {
  let receivedSum = 0
  let totalSum = 0
  for (const item of items) {
    if (item.status !== 'inProgress' && item.status !== 'paused') continue
    if (typeof item.totalBytes === 'number' && Number.isFinite(item.totalBytes) && item.totalBytes > 0) {
      totalSum += item.totalBytes
      receivedSum += Math.min(item.totalBytes, Math.max(0, item.bytesReceived ?? 0))
    }
  }
  if (totalSum <= 0) return null
  return Math.max(0, Math.min(100, Math.round((receivedSum / totalSum) * 100)))
}

export function formatDownloadTime(timestampMs: number | null | undefined, nowMs = Date.now()): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs) || timestampMs <= 0) return ''
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date(nowMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return hm
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`
}

export function isDeletedDownload(item: BrowserDownloadItem): boolean {
  return item.status === 'completed' && !item.fileExists
}

export function describeDownloadMeta(item: BrowserDownloadItem, nowMs = Date.now()): string {
  if (item.status === 'inProgress') {
    const percent = computeDownloadPercent(item)
    const receivedText = formatDownloadBytes(item.bytesReceived ?? 0)
    const totalText = formatDownloadBytes(item.totalBytes)
    const speedText = formatDownloadSpeed(item.speedBytesPerSec)
    const parts: string[] = []
    if (percent !== null && totalText) {
      parts.push(`${percent}%`)
      parts.push(`${receivedText || '0 B'} / ${totalText}`)
    } else if ((item.bytesReceived ?? 0) > 0 && receivedText) {
      parts.push(`已下载 ${receivedText}`)
    } else {
      parts.push('正在下载…')
    }
    if (speedText) parts.push(speedText)
    return parts.join(' · ')
  }

  if (item.status === 'paused') {
    const percent = computeDownloadPercent(item)
    const receivedText = formatDownloadBytes(item.bytesReceived ?? 0)
    const totalText = formatDownloadBytes(item.totalBytes)
    const parts: string[] = ['已暂停']
    if (percent !== null && totalText) {
      parts.push(`${percent}%`)
      parts.push(`${receivedText || '0 B'} / ${totalText}`)
    } else if ((item.bytesReceived ?? 0) > 0 && receivedText) {
      parts.push(receivedText)
    }
    return parts.join(' · ')
  }

  if (isDeletedDownload(item)) {
    return '已删除'
  }

  const timeText = formatDownloadTime(item.finishedAtMs ?? item.startedAtMs, nowMs)
  if (item.status === 'failed') {
    const base = item.error === '已取消'
      ? '已取消'
      : item.error
        ? `下载失败 · ${item.error}`
        : '下载失败'
    return timeText ? `${base} · ${timeText}` : base
  }

  const parts: string[] = ['已完成']
  const sizeText = formatDownloadBytes(item.bytesSize)
  if (sizeText) parts.push(sizeText)
  if (timeText) parts.push(timeText)
  return parts.join(' · ')
}

export function canOpenDownloadFile(item: BrowserDownloadItem): boolean {
  return item.status === 'completed' && item.fileExists
}

export function canRevealDownloadFile(item: BrowserDownloadItem): boolean {
  return item.status === 'completed' && item.fileExists && Boolean(item.filePath)
}

export function canPauseDownload(item: BrowserDownloadItem): boolean {
  return item.status === 'inProgress'
}

export function canResumeDownload(item: BrowserDownloadItem): boolean {
  return item.status === 'paused'
}

export function canCancelDownload(item: BrowserDownloadItem): boolean {
  return item.status === 'inProgress' || item.status === 'paused'
}

export function canRemoveDownloadRecord(item: BrowserDownloadItem): boolean {
  return item.status !== 'inProgress' && item.status !== 'paused'
}

export function hasClearableDownloads(items: BrowserDownloadItem[]): boolean {
  return items.some(canRemoveDownloadRecord)
}

export function downloadButtonLabel(
  activeCount: number,
  aggregatePercent: number | null = null,
  pausedCount = 0,
): string {
  if (activeCount > 0) {
    if (aggregatePercent !== null) return `下载 ${aggregatePercent}%`
    return `下载中 (${activeCount})`
  }
  if (pausedCount > 0) return '已暂停'
  return '下载'
}

export function downloadPanelHeightFor(itemCount: number, hasNotice = false): number {
  const notice = hasNotice ? DOWNLOAD_PANEL_NOTICE_HEIGHT : 0
  if (itemCount <= 0) {
    return DOWNLOAD_PANEL_HEADER_HEIGHT + DOWNLOAD_PANEL_EMPTY_HEIGHT + DOWNLOAD_PANEL_PADDING + notice
  }
  const visible = Math.max(1, Math.min(itemCount, DOWNLOAD_PANEL_MAX_VISIBLE))
  const raw = DOWNLOAD_PANEL_HEADER_HEIGHT + visible * DOWNLOAD_ITEM_HEIGHT + DOWNLOAD_PANEL_PADDING + notice
  return Math.min(raw, DOWNLOAD_PANEL_MAX_HEIGHT)
}
