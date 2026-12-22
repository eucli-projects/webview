// 启动配置（环境变量与 launch/launch.local.json）的读取：开发期脚本与 vite 配置共用。
// 优先级：环境变量（WEBVIEW_DEV_SERVER_PORT） > launch/launch.local.json > 默认值。
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const LAUNCH_CONFIG_FILE = 'launch.local.json'
export const launchConfigPath = path.join(appDir, 'launch', LAUNCH_CONFIG_FILE)
export const DEFAULT_DEV_SERVER_PORT = 1440
export const ENV_DEV_SERVER_PORT = 'WEBVIEW_DEV_SERVER_PORT'

export function readLaunchConfig() {
  if (!fs.existsSync(launchConfigPath)) return null
  const text = fs.readFileSync(launchConfigPath, 'utf8')
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`启动配置 ${launchConfigPath} 不是合法 JSON：${error.message}`)
  }
}

export function devServerPort() {
  const envRaw = process.env[ENV_DEV_SERVER_PORT]
  if (envRaw !== undefined && String(envRaw).trim() !== '') {
    const envPort = Number(String(envRaw).trim())
    if (!Number.isInteger(envPort) || envPort < 1 || envPort > 65535) {
      throw new Error(`环境变量 ${ENV_DEV_SERVER_PORT} 的 devServerPort 不合法：${envRaw}`)
    }
    return envPort
  }
  const port = readLaunchConfig()?.devServerPort
  if (port === undefined) return DEFAULT_DEV_SERVER_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`启动配置 ${launchConfigPath} 的 devServerPort 不合法：${port}`)
  }
  return port
}
