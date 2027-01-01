import { Channel, invoke } from '@tauri-apps/api/core'
import { dataDirAssetUrl } from '../assetUrl'
import type { BrowserDownloadSettings } from '../browserDownloads'
import { isTauriRuntime } from '../tauriRuntime'
import {
  emptyWebviewSettings,
  normalizeWebviewSettings,
  validateWebviewSettings,
  type WebviewSettings,
} from '../webviewSettings'
import type { DataDirStatus, DirectClient, RequestOptions } from './types'

type ProgressFrame = { event?: string; payload?: unknown }

type DevEndpointPayload = { url?: string; token?: string; dataDir?: string }

type DevRpcResponse<T> = {
  ok?: boolean
  result?: T
  error?: { message?: string }
}

const DEV_ENDPOINT_PATH = '/__webview_dev_endpoint'
const DEV_COLLECTIONS_PATH = '/__webview_dev_collections'

function abortError(): Error {
  return new Error('请求已取消')
}

/** 开发期浏览器：Vite 开发服务器托管、但不在 Tauri 桌面外壳内。 */
export function isDevBrowserRuntime(): boolean {
  return import.meta.env.DEV && !isTauriRuntime()
}

async function requestDevEndpoint(): Promise<DevEndpointPayload> {
  const response = await fetch(DEV_ENDPOINT_PATH, { cache: 'no-store' })
  if (!response.ok) throw new Error(`开发隔离端点不可用（HTTP ${response.status}）`)
  const payload = (await response.json()) as DevEndpointPayload
  const dataDir = String(payload?.dataDir || '')
  const url = String(payload?.url || '')
  const token = String(payload?.token || '')
  if (!dataDir || !url || !token) throw new Error('开发隔离端点返回的数据不完整')
  return { dataDir, url, token }
}

/**
 * 数据目录状态：Tauri 运行时走既有原生命令；开发期浏览器从
 * `/__webview_dev_endpoint` 读取可写的租约隔离目录。
 */
export async function resolveDataDirStatus(): Promise<DataDirStatus> {
  if (isDevBrowserRuntime()) {
    const payload = await requestDevEndpoint()
    const dataDir = String(payload.dataDir)
    return {
      dataDir,
      defaultDataDir: dataDir,
      configuredDataDir: dataDir,
      writable: true,
      error: null,
    }
  }
  return invoke<DataDirStatus>('data_dir_status')
}

function defaultBrowserDownloadDirFrom(dataDir: string): string {
  const trimmed = dataDir.replace(/[\\/]+$/, '')
  const sep = trimmed.includes('\\') ? '\\' : '/'
  return trimmed ? `${trimmed}${sep}browser-downloads` : 'browser-downloads'
}

export async function resolveBrowserDownloadSettings(
  fallbackDataDir?: string | null,
): Promise<BrowserDownloadSettings> {
  if (isDevBrowserRuntime()) {
    const base = fallbackDataDir || (await requestDevEndpoint()).dataDir || ''
    const defaultDir = defaultBrowserDownloadDirFrom(base)
    return {
      downloadDir: defaultDir,
      defaultDownloadDir: defaultDir,
      customDownloadDir: null,
      isCustom: false,
    }
  }
  return invoke<BrowserDownloadSettings>('get_browser_download_settings')
}

export async function pickBrowserDownloadDir(): Promise<BrowserDownloadSettings | null> {
  if (isDevBrowserRuntime()) {
    throw new Error('开发浏览器预览模式不支持打开系统目录选择器')
  }
  return invoke<BrowserDownloadSettings | null>('pick_browser_download_dir')
}

export async function resetBrowserDownloadDir(): Promise<BrowserDownloadSettings> {
  if (isDevBrowserRuntime()) {
    return resolveBrowserDownloadSettings()
  }
  return invoke<BrowserDownloadSettings>('reset_browser_download_dir')
}

export async function openBrowserDownloadDir(): Promise<void> {
  if (isDevBrowserRuntime()) {
    throw new Error('开发浏览器预览模式不支持打开系统文件夹')
  }
  await invoke('open_browser_download_dir')
}

export async function resolveWebviewSettings(): Promise<WebviewSettings> {
  if (isDevBrowserRuntime()) {
    return emptyWebviewSettings()
  }
  const raw = await invoke<WebviewSettings>('get_webview_settings')
  return normalizeWebviewSettings(raw)
}

export async function saveWebviewSettings(settings: WebviewSettings): Promise<WebviewSettings> {
  const checked = validateWebviewSettings(settings)
  if (!checked.ok) {
    throw new Error(checked.error)
  }
  if (isDevBrowserRuntime()) {
    return checked.settings
  }
  const saved = await invoke<WebviewSettings>('set_webview_settings', { settings: checked.settings })
  return normalizeWebviewSettings(saved)
}

async function requestDevCollections<T>(method: string, params?: unknown): Promise<T> {
  const response = await fetch(DEV_COLLECTIONS_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params: params ?? {} }),
  })
  const payload = (await response.json().catch(() => null)) as DevRpcResponse<T> | null
  if (!response.ok || !payload?.ok) {
    throw new Error(String(payload?.error?.message || `开发收藏桥接请求失败（HTTP ${response.status}）`))
  }
  return payload.result as T
}

class CollectionsDirectClient implements DirectClient {
  private dataDir: string | null = null
  private closed = false

  async open(): Promise<void> {
    const status = await resolveDataDirStatus()
    if (!status?.writable) throw new Error(String(status?.error || '数据目录不可写'))
    this.dataDir = status.dataDir
  }

  request = async <T,>(method: string, params?: unknown, options?: RequestOptions): Promise<T> => {
    if (this.closed) throw new Error('收藏数据通道已关闭')
    if (options?.signal?.aborted) throw abortError()

    if (isDevBrowserRuntime()) {
      const result = await requestDevCollections<T>(method, params)
      if (options?.signal?.aborted) throw abortError()
      return result
    }

    const onProgress = options?.onProgress
    const channel = new Channel<ProgressFrame>()
    if (onProgress) {
      channel.onmessage = frame => {
        try {
          onProgress(String(frame?.event || ''), frame?.payload)
        } catch {
          // 进度处理异常不影响最终结果。
        }
      }
    }

    const result = await invoke<T>('collections_request', {
      method,
      params: params ?? {},
      onProgress: channel,
    })
    if (options?.signal?.aborted) throw abortError()
    return result
  }

  assetUrl = (assetId: string): string => {
    if (isDevBrowserRuntime()) return `/__webview_dev_assets/${assetId}`
    if (!this.dataDir) throw new Error('数据目录尚未就绪')
    return dataDirAssetUrl(this.dataDir, assetId)
  }

  close = () => {
    this.closed = true
  }
}

export async function createCollectionsClient(): Promise<DirectClient> {
  const client = new CollectionsDirectClient()
  try {
    await client.open()
    return client
  } catch (error) {
    client.close()
    throw error
  }
}
