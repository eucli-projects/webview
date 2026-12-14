export type WebviewVideoSpeedPreset = {
  label: string
  rate: number
  shortcut?: string | null
}

export type WebviewSettings = {
  video: {
    defaultRate: number
    maxRate: number
    presets: WebviewVideoSpeedPreset[]
  }
}

export type WebviewSettingsValidation =
  | { ok: true; settings: WebviewSettings }
  | { ok: false; error: string }

export const WEBVIEW_SETTINGS_UPDATED_EVENT = 'webview:settings-updated'

export const MIN_VIDEO_RATE = 0.25
export const MAX_VIDEO_RATE = 16
export const MAX_VIDEO_PRESETS = 64

export function emptyWebviewSettings(): WebviewSettings {
  return {
    video: {
      defaultRate: 1,
      maxRate: MAX_VIDEO_RATE,
      presets: [],
    },
  }
}

export function clampVideoRate(rate: number, maxRate: number): number {
  const max = Math.min(MAX_VIDEO_RATE, Math.max(MIN_VIDEO_RATE, Number.isFinite(maxRate) ? maxRate : MAX_VIDEO_RATE))
  const value = Number.isFinite(rate) ? rate : 1
  return Math.min(max, Math.max(MIN_VIDEO_RATE, value))
}

export function formatVideoRate(rate: number): string {
  return String(Number.isFinite(rate) ? rate : 1).replace(/\.00$/, '')
}

function normalizeShortcutStrict(raw: string): string | null {
  const parts: string[] = []
  for (const segment of raw.split('+')) {
    const trimmed = segment.trim()
    if (!trimmed) return null
    parts.push(trimmed)
  }
  return parts.length ? parts.join('+') : null
}

export function normalizeWebviewSettings(raw: Partial<WebviewSettings> | null | undefined): WebviewSettings {
  const video = raw?.video
  const maxRate = clampVideoRate(Number(video?.maxRate ?? MAX_VIDEO_RATE), MAX_VIDEO_RATE)
  const defaultRate = clampVideoRate(Number(video?.defaultRate ?? 1), maxRate)
  const seenShortcuts = new Set<string>()
  const rawPresets = Array.isArray(video?.presets) ? video.presets.slice(0, MAX_VIDEO_PRESETS) : []
  const presets: WebviewVideoSpeedPreset[] = rawPresets.map(preset => {
    const rate = clampVideoRate(Number(preset?.rate ?? 1), maxRate)
    const trimmedLabel = String(preset?.label ?? '').trim()
    const label = trimmedLabel || `${formatVideoRate(rate)}x`
    const rawShortcut = typeof preset?.shortcut === 'string' ? preset.shortcut.trim() : ''
    let shortcut: string | null = null
    if (rawShortcut) {
      const normalized = normalizeShortcutStrict(rawShortcut)
      if (normalized && !seenShortcuts.has(normalized)) {
        seenShortcuts.add(normalized)
        shortcut = normalized
      }
    }
    return { label, rate, shortcut }
  })
  return {
    video: {
      defaultRate,
      maxRate,
      presets,
    },
  }
}

export function validateWebviewSettings(settings: WebviewSettings): WebviewSettingsValidation {
  const maxRate = clampVideoRate(settings.video.maxRate, MAX_VIDEO_RATE)
  const defaultRate = clampVideoRate(settings.video.defaultRate, maxRate)
  const seenShortcuts = new Set<string>()
  const presets: WebviewVideoSpeedPreset[] = []

  for (const preset of settings.video.presets.slice(0, MAX_VIDEO_PRESETS)) {
    const rate = clampVideoRate(preset.rate, maxRate)
    const trimmedLabel = String(preset.label ?? '').trim()
    const label = trimmedLabel || `${formatVideoRate(rate)}x`
    const rawShortcut = typeof preset.shortcut === 'string' ? preset.shortcut.trim() : ''
    let shortcut: string | null = null
    if (rawShortcut) {
      const normalized = normalizeShortcutStrict(rawShortcut)
      if (!normalized) {
        return { ok: false, error: '预设快捷键格式不合法' }
      }
      if (seenShortcuts.has(normalized)) {
        return { ok: false, error: `快捷键重复: ${normalized}` }
      }
      seenShortcuts.add(normalized)
      shortcut = normalized
    }
    presets.push({ label, rate, shortcut })
  }

  return {
    ok: true,
    settings: {
      video: {
        defaultRate,
        maxRate,
        presets,
      },
    },
  }
}

export function updateDefaultRate(settings: WebviewSettings, rawRate: number): WebviewSettings {
  const defaultRate = clampVideoRate(rawRate, settings.video.maxRate)
  return {
    ...settings,
    video: {
      ...settings.video,
      defaultRate,
    },
  }
}

export function updateMaxRate(settings: WebviewSettings, rawMaxRate: number): WebviewSettings {
  const maxRate = clampVideoRate(rawMaxRate, MAX_VIDEO_RATE)
  return {
    ...settings,
    video: {
      maxRate,
      defaultRate: clampVideoRate(settings.video.defaultRate, maxRate),
      presets: settings.video.presets.map(preset => ({
        ...preset,
        rate: clampVideoRate(preset.rate, maxRate),
      })),
    },
  }
}

export function addSpeedPreset(settings: WebviewSettings): WebviewSettings {
  const maxRate = settings.video.maxRate
  const rate = clampVideoRate(settings.video.defaultRate === 1 ? 1.5 : settings.video.defaultRate, maxRate)
  return {
    ...settings,
    video: {
      ...settings.video,
      presets: [...settings.video.presets, { label: '', rate, shortcut: null }],
    },
  }
}

export function removeSpeedPreset(settings: WebviewSettings, index: number): WebviewSettings {
  return {
    ...settings,
    video: {
      ...settings.video,
      presets: settings.video.presets.filter((_, i) => i !== index),
    },
  }
}

export function updateSpeedPresetLabel(
  settings: WebviewSettings,
  index: number,
  label: string,
): WebviewSettings {
  return {
    ...settings,
    video: {
      ...settings.video,
      presets: settings.video.presets.map((preset, i) => (i === index ? { ...preset, label } : preset)),
    },
  }
}

export function updateSpeedPresetRate(
  settings: WebviewSettings,
  index: number,
  rawRate: number,
): WebviewSettings {
  const rate = clampVideoRate(rawRate, settings.video.maxRate)
  return {
    ...settings,
    video: {
      ...settings.video,
      presets: settings.video.presets.map((preset, i) => (i === index ? { ...preset, rate } : preset)),
    },
  }
}

export function setSpeedPresetShortcut(
  settings: WebviewSettings,
  index: number,
  shortcut: string | null,
): WebviewSettingsValidation {
  if (index < 0 || index >= settings.video.presets.length) {
    return { ok: false, error: '目标倍速预设不存在' }
  }
  const trimmed = typeof shortcut === 'string' ? shortcut.trim() : ''
  let normalized: string | null = null
  if (trimmed) {
    normalized = normalizeShortcutStrict(trimmed)
    if (!normalized) {
      return { ok: false, error: '预设快捷键格式不合法' }
    }
    const conflictIndex = settings.video.presets.findIndex((preset, i) => {
      if (i === index) return false
      const existing = typeof preset.shortcut === 'string' ? normalizeShortcutStrict(preset.shortcut.trim()) : null
      return existing === normalized
    })
    if (conflictIndex >= 0) {
      return { ok: false, error: `快捷键重复: ${normalized}` }
    }
  }

  return {
    ok: true,
    settings: {
      ...settings,
      video: {
        ...settings.video,
        presets: settings.video.presets.map((preset, i) => (
          i === index ? { ...preset, shortcut: normalized } : preset
        )),
      },
    },
  }
}

export function areWebviewSettingsEqual(a: WebviewSettings, b: WebviewSettings): boolean {
  if (a.video.defaultRate !== b.video.defaultRate || a.video.maxRate !== b.video.maxRate) {
    return false
  }
  if (a.video.presets.length !== b.video.presets.length) {
    return false
  }
  for (let i = 0; i < a.video.presets.length; i += 1) {
    const left = a.video.presets[i]
    const right = b.video.presets[i]
    if (
      left.label !== right.label ||
      left.rate !== right.rate ||
      (left.shortcut || null) !== (right.shortcut || null)
    ) {
      return false
    }
  }
  return true
}
