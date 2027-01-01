import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { devServerPort } from './scripts/lib/launch-config.mjs'
import { createDevCollectionsBridge } from './scripts/lib/dev-collections-bridge.mjs'

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url))
const DEV_ENDPOINT_PATH = '/__webview_dev_endpoint'
const DEV_COLLECTIONS_PATH = '/__webview_dev_collections'
const DEV_ASSETS_PREFIX = '/__webview_dev_assets/'
const DEV_ASSET_PATH_PATTERN = /^(icons|wallpapers)\/([0-9a-f]{40})\.(png|jpg|jpeg|webp|gif|ico|svg)$/u
const ASSET_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
}

// 开发期只读桥接：仅在 dev-web-harness 注入环境变量时生效，
// `apply: 'serve'` 保证它绝不进入 `vite build` 正式产物。
function devHarnessPlugin() {
  const backendUrl = process.env.WEBVIEW_DEV_BACKEND_URL
  const backendToken = process.env.WEBVIEW_DEV_BACKEND_TOKEN
  const dataDir = process.env.WEBVIEW_DEV_DATA_DIR

  return {
    name: 'webview-dev-harness',
    apply: 'serve' as const,
    configureServer(server) {
      if (!backendUrl || !backendToken || !dataDir) return
      const collectionsBridge = createDevCollectionsBridge({ dataDir })
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0]
        if (pathname === DEV_ENDPOINT_PATH) {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.end('Method Not Allowed')
            return
          }
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify({ url: backendUrl, token: backendToken, dataDir }))
          return
        }
        if (pathname === DEV_COLLECTIONS_PATH) {
          void collectionsBridge(req, res)
          return
        }
        if (pathname.startsWith(DEV_ASSETS_PREFIX)) {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.end('Method Not Allowed')
            return
          }
          const relativeId = pathname.slice(DEV_ASSETS_PREFIX.length)
          const match = DEV_ASSET_PATH_PATTERN.exec(relativeId)
          if (!match) {
            res.statusCode = 404
            res.end('Not Found')
            return
          }
          const assetFile = path.join(dataDir, 'assets', match[1], `${match[2]}.${match[3]}`)
          if (!fs.existsSync(assetFile) || !fs.statSync(assetFile).isFile()) {
            res.statusCode = 404
            res.end('Not Found')
            return
          }
          res.statusCode = 200
          res.setHeader('Content-Type', ASSET_MIME_TYPES[match[3]] || 'application/octet-stream')
          res.setHeader('Cache-Control', 'public, max-age=3600')
          res.end(fs.readFileSync(assetFile))
          return
        }
        next()
      })
    },
  }
}

export default defineConfig({
  cacheDir: process.env.WEBVIEW_VITE_CACHE_DIR || path.join(ROOT_DIR, 'node_modules/.vite'),
  clearScreen: false,
  plugins: [react(), devHarnessPlugin()],
  server: {
    host: '127.0.0.1',
    // 端口取自环境变量 WEBVIEW_DEV_SERVER_PORT 或启动配置（launch/launch.local.json 的 devServerPort），缺省 1440；
    // 隔离验收时由 dev-web-harness 以 --port 覆盖为隔离端口。
    port: devServerPort(),
    strictPort: true,
    watch: {
      // 构建产物与桌面/侧车源码不参与前端热更新扫描，避免首屏被无谓遍历拖慢。
      ignored: ['**/src-tauri/**', '**/backend-go/**', '**/dist/**', '**/dist-app/**', '**/.tmp/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: process.env.TAURI_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: !process.env.TAURI_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_DEBUG,
  },
})
